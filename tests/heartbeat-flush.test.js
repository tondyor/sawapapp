// Этап B — устойчивость к квоте manage/run:
// 1) пороги флаша подняты (реже manage/run при стриме);
// 2) heartbeat слит с ingest: недавний удачный ingest пропускает heartbeat;
// 3) STALE-пороги с запасом на 429: живой ход не перевыдаётся и не
//    закрывается из-за quota-задержек heartbeat (150с → больше).
import test, { after } from "node:test";
import assert from "node:assert/strict";
import {
  createSandbox,
  reset,
  rowsOf,
  fetchCalls,
} from "./helpers/tgcloud-sandbox.js";

const phone = await import("../phone/agent.mjs");
const { flushDecision } = phone;
const shouldSkipHeartbeat = phone.shouldSkipHeartbeat; // может отсутствовать — тест честно упадёт

const sandbox = await createSandbox();
after(() => sandbox.cleanup());

const { sweepTurns } = await sandbox.import("lib/agent/turn.js");
const { advanceTurn } = await sandbox.import("lib/agent/chain.js");
const { relayUnavailable } = await sandbox.import("lib/relay.js");

const NOW = Date.now();
const TG = 42;
const TID = "turn-stale";

function seed(tables) {
  return reset(tables);
}

function staleTurn(ageMs, over = {}) {
  return {
    turnId: TID,
    conversationId: 1,
    tgId: TG,
    status: "generating",
    question: "Привет",
    answerText: "",
    answerDone: false,
    answerMessageId: null,
    llmPending: "chat",
    llmCtx: { nonce: "n1", kind: "chat", startedAt: NOW - ageMs },
    llmSentAt: NOW - ageMs,
    updatedAt: NOW - ageMs,
    createdAt: NOW - ageMs,
    ...over,
  };
}

const CONVS = [{ id: 1, tgId: TG, title: "Тест" }];
const FRESH_RELAY = [
  { key: "PHONE_RELAY_URL", value: "https://phone.trycloudflare.com" },
  { key: "RELAY_LAST_SEEN", value: String(NOW) },
  { key: "PHONE_TUNNEL_OK", value: "1" },
];

// --- 1. пороги флаша ---

test("флаш не чаще квоты: 900 символов контента не пробивают флаш (было >800)", () => {
  assert.equal(
    flushDecision({ pendContent: "x".repeat(900), pendThinking: "", lastFlush: 0, now: 5000, flushed: 1 }),
    false,
  );
});

test("1600 символов размышлений не пробивают флаш (было >1500)", () => {
  assert.equal(
    flushDecision({ pendContent: "", pendThinking: "y".repeat(1600), lastFlush: 0, now: 5000, flushed: 1 }),
    false,
  );
});

test("большой буфер (2000+ контента) пробивает флаш вне расписания", () => {
  assert.equal(
    flushDecision({ pendContent: "x".repeat(2001), pendThinking: "", lastFlush: 0, now: 5000, flushed: 1 }),
    true,
  );
  assert.equal(
    flushDecision({ pendContent: "", pendThinking: "y".repeat(4001), lastFlush: 0, now: 5000, flushed: 1 }),
    true,
  );
});

test("первый флаш не раньше 1.5с: gap 1000мс молчит (было >=1000)", () => {
  assert.equal(
    flushDecision({ pendContent: "abc", pendThinking: "", lastFlush: 0, now: 1000, flushed: 0 }),
    false,
  );
  assert.equal(
    flushDecision({ pendContent: "abc", pendThinking: "", lastFlush: 0, now: 1500, flushed: 0 }),
    true,
  );
});

test("штатный интервал флаша больше 16с (было >=15000): 16с молчит, 20с флашит", () => {
  assert.equal(
    flushDecision({ pendContent: "abc", pendThinking: "", lastFlush: 0, now: 16000, flushed: 1 }),
    false,
  );
  assert.equal(
    flushDecision({ pendContent: "abc", pendThinking: "", lastFlush: 0, now: 20000, flushed: 1 }),
    true,
  );
});

test("force всегда флашит", () => {
  assert.equal(
    flushDecision({ pendContent: "", pendThinking: "", lastFlush: 0, now: 0, flushed: 1, force: true }),
    true,
  );
});

// --- 2. heartbeat слит с ingest ---

test("недавний удачный ingest (30с) пропускает heartbeat-вызов", () => {
  assert.equal(shouldSkipHeartbeat({ now: NOW, lastIngestOkAt: NOW - 30000 }), true);
});

test("давний ingest (50с+) не мешает heartbeat", () => {
  assert.equal(shouldSkipHeartbeat({ now: NOW, lastIngestOkAt: NOW - 50000 }), false);
  assert.equal(shouldSkipHeartbeat({ now: NOW, lastIngestOkAt: 0 }), false);
});

// --- 3. STALE-запасы на 429 ---

test("relayUnavailable: 160с тишины ещё НЕ считается недоступным релеем (было 150с)", async () => {
  const state = seed({
    settings: [
      { key: "RELAY_LAST_SEEN", value: String(NOW - 160000) },
      { key: "PHONE_TUNNEL_OK", value: "1" },
    ],
  });
  assert.equal(await relayUnavailable(), false);
});

test("relayUnavailable: 230с тишины ещё живой (запас на два пропущенных heartbeat)", async () => {
  seed({
    settings: [
      { key: "RELAY_LAST_SEEN", value: String(NOW - 230000) },
      { key: "PHONE_TUNNEL_OK", value: "1" },
    ],
  });
  assert.equal(await relayUnavailable(), false);
});

test("relayUnavailable: 245с тишины — релей недоступен", async () => {
  seed({
    settings: [
      { key: "RELAY_LAST_SEEN", value: String(NOW - 245000) },
      { key: "PHONE_TUNNEL_OK", value: "1" },
    ],
  });
  assert.equal(await relayUnavailable(), true);
});

test("relayUnavailable: туннель умер — недоступен независимо от свежести", async () => {
  seed({
    settings: [
      { key: "RELAY_LAST_SEEN", value: String(NOW) },
      { key: "PHONE_TUNNEL_OK", value: "0" },
    ],
  });
  assert.equal(await relayUnavailable(), true);
});

test("ход с 130с тишины НЕ перевыдаётся (был бы при STALE 120с)", async () => {
  const state = seed({
    conversations: CONVS,
    settings: FRESH_RELAY,
    turns: [staleTurn(130000)],
  });
  await sweepTurns({ tgId: TG });
  const turn = rowsOf(state, "turns")[0];
  assert.equal(turn.llmCtx.nonce, "n1", "nonce изменился — лишняя перевыдача");
  assert.equal(turn.llmCtx.resent, undefined);
  assert.equal(fetchCalls(state, "/task").length, 0, "задание ушло на телефон вопреки запасу");
});

test("ход с 190с тишины не перевыдаётся и принимает поздний результат с прежним nonce", async () => {
  const state = seed({
    conversations: CONVS,
    settings: FRESH_RELAY,
    turns: [staleTurn(190000)],
  });
  await sweepTurns({ tgId: TG });
  const turn = rowsOf(state, "turns")[0];
  assert.equal(turn.llmCtx.nonce, "n1");
  assert.equal(turn.llmCtx.resent, undefined);
  assert.equal(turn.status, "generating");
  assert.equal(fetchCalls(state, "/task").length, 0);
  const result = await advanceTurn({ turnId: TID, tgId: TG, nonce: "n1", kind: "chat",
    result: { content: "Поздний ответ" }, error: null });
  assert.equal(result.done, true);
  assert.equal(rowsOf(state, "turns")[0].status, "done");
  assert.equal(rowsOf(state, "messages")[0].content, "Поздний ответ");
  assert.equal(fetchCalls(state, "/task").length, 0);
});
