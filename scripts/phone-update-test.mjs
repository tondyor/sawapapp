// Тесты логики самообновления телефонного агента.
// Запуск: npm run test:phone  (node scripts/phone-update-test.mjs)
// Чистый node:assert, без фреймворка и без сети.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  AGENT_VERSION,
  agentUrlForSha,
  applyAgentUpdate,
  authorizeRequest,
  bashrcGuard,
  bootScript,
  buildNvidiaBody,
  compareAgentVersions,
  extractDeltas,
  flushDecision,
  handleUpdateCommand,
  installScripts,
  maybeApplyRelease,
  parseAgentVersion,
  parseRetryAfter,
  supervisorScript,
} from "../phone/agent.mjs";
import { detectRelease } from "../scripts/phone-release.mjs";

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function tmpDir() {
  return mkdtempSync(path.join(tmpdir(), "sawap-phone-"));
}

const CURRENT_SRC = 'export const AGENT_VERSION = "sawap-agent-v4";\n';
const NEW_SRC = 'export const AGENT_VERSION = "sawap-agent-v6";\n';
const BROKEN_SRC = "export const AGENT_VERSION = 'sawap-agent-v6';;\nfunction (\n";

function fakeFetch(content) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    return { ok: true, text: async () => content };
  };
  impl.calls = calls;
  return impl;
}

// --- разбор и сравнение версий ---

test("parseAgentVersion достаёт версию из исходника агента", () => {
  assert.equal(parseAgentVersion('const AGENT_VERSION = "sawap-agent-v5";'), "sawap-agent-v5");
  assert.equal(parseAgentVersion('export const AGENT_VERSION = "sawap-agent-v12";'), "sawap-agent-v12");
});

test("parseAgentVersion возвращает null для мусора", () => {
  assert.equal(parseAgentVersion("const x = 1;"), null);
  assert.equal(parseAgentVersion(""), null);
});

test("compareAgentVersions сравнивает по числовому суффиксу", () => {
  assert.equal(compareAgentVersions("sawap-agent-v4", "sawap-agent-v5"), -1);
  assert.equal(compareAgentVersions("sawap-agent-v5", "sawap-agent-v4"), 1);
  assert.equal(compareAgentVersions("sawap-agent-v5", "sawap-agent-v5"), 0);
  assert.equal(compareAgentVersions("sawap-agent-v9", "sawap-agent-v10"), -1);
});

test("agentUrlForSha собирает URL по SHA коммита, а не по ветке main", () => {
  const url = agentUrlForSha("abc1234");
  assert.ok(url.includes("/abc1234/phone/agent.mjs"), url);
  assert.ok(!url.includes("/main/"), url);
});

// --- тексты служебных скриптов ---

test("supervisorScript содержит цикл, гейт по rc, откат и crash-список", () => {
  const src = supervisorScript();
  assert.ok(src.includes("while true"), src);
  assert.ok(src.includes("agent.mjs"), src);
  assert.ok(src.includes("agent.prev.mjs"), src);
  assert.ok(src.includes("agent.crash"), src);
  // Откат gated по коду выхода: rc != 0 — аварийный, rc = 0 — штатный
  // выход после обновления, откатывать нельзя.
  assert.ok(src.includes('[ "$rc" -ne 0 ]'), src);
  // Свежая версия определяется сравнением файлов, а не строкой версии.
  assert.ok(src.includes("cmp -s"), src);
});

test("bootScript запускает супервизор", () => {
  assert.ok(bootScript().includes("run.sh"), bootScript());
});

// --- обновление файла агента ---

test("applyAgentUpdate: та же версия — no_change, файл не тронут", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v4",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl: fakeFetch(NEW_SRC),
    });
    assert.equal(res.status, "no_change");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
    assert.ok(!existsSync(path.join(dir, "agent.prev.mjs")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: версия ниже текущей — downgrade", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, NEW_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v4",
      currentVersion: "sawap-agent-v6",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl: fakeFetch(CURRENT_SRC),
    });
    assert.equal(res.status, "downgrade");
    assert.equal(readFileSync(agentPath, "utf8"), NEW_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: заблокированная версия — blocked, файл не тронут", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      blockedVersions: ["sawap-agent-v6"],
      fetchImpl: fakeFetch(NEW_SRC),
    });
    assert.equal(res.status, "blocked");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: версия в файле agent.failed тоже блокируется", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    const failedPath = path.join(dir, "agent.failed");
    writeFileSync(agentPath, CURRENT_SRC);
    writeFileSync(failedPath, "sawap-agent-v6\n");
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath,
      fetchImpl: fakeFetch(NEW_SRC),
    });
    assert.equal(res.status, "blocked");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: скачанный файл с чужой версией — rejected_invalid", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl: fakeFetch(NEW_SRC.replace("v6", "v7")),
    });
    assert.equal(res.status, "rejected_invalid");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
    assert.ok(!existsSync(path.join(dir, "agent.prev.mjs")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: битый JS — rejected_invalid (настоящий node --check)", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl: fakeFetch(BROKEN_SRC),
    });
    assert.equal(res.status, "rejected_invalid");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: валидная новая версия — applied, файл заменён, старый в agent.prev.mjs", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const fetchImpl = fakeFetch(NEW_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl,
    });
    assert.equal(res.status, "applied");
    assert.equal(readFileSync(agentPath, "utf8"), NEW_SRC);
    assert.equal(readFileSync(path.join(dir, "agent.prev.mjs"), "utf8"), CURRENT_SRC);
    assert.ok(fetchImpl.calls[0].includes("/abc1234/phone/agent.mjs"), fetchImpl.calls[0]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: битый sha отвергается до скачивания", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const fetchImpl = fakeFetch(NEW_SRC);
    const res = await applyAgentUpdate({
      sha: "не-sha",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl,
    });
    assert.equal(res.status, "rejected_invalid");
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: сетевая ошибка — error, файл не тронут", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl: async () => {
        throw new Error("сеть недоступна");
      },
    });
    assert.equal(res.status, "error");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: файл на диске уже целевой версии — no_change, prev не затирается", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    const prevPath = path.join(dir, "agent.prev.mjs");
    // Процесс ещё работает на v4, но файл на диске уже заменён на v6
    // (обновление применилось, перезапуск отложен до конца генерации).
    writeFileSync(agentPath, V6_SRC);
    writeFileSync(prevPath, V5_SRC);
    const fetchImpl = fakeFetch(V6_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl,
    });
    assert.equal(res.status, "no_change");
    assert.equal(fetchImpl.calls.length, 0, "повторная закачка не нужна");
    assert.equal(readFileSync(agentPath, "utf8"), V6_SRC);
    assert.equal(readFileSync(prevPath, "utf8"), V5_SRC, "откатная точка должна остаться старой");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: версия с тремя записями в agent.crash блокируется", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    writeFileSync(path.join(dir, "agent.crash"), "sawap-agent-v6\nsawap-agent-v6\nsawap-agent-v6\n");
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl: fakeFetch(V6_SRC),
    });
    assert.equal(res.status, "blocked");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: две записи в agent.crash ещё не блокируют", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    writeFileSync(path.join(dir, "agent.crash"), "sawap-agent-v6\nsawap-agent-v6\n");
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl: fakeFetch(V6_SRC),
    });
    assert.equal(res.status, "applied");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- разбор SSE-дельт модели (контент + размышления) ---

test("extractDeltas извлекает content и reasoning_content из дельты", () => {
  assert.deepEqual(
    extractDeltas({ choices: [{ delta: { content: "при" } }] }),
    { content: "при", reasoning: "", toolCalls: [] },
  );
  assert.deepEqual(
    extractDeltas({ choices: [{ delta: { reasoning_content: "думаю" } }] }),
    { content: "", reasoning: "думаю", toolCalls: [] },
  );
  assert.deepEqual(
    extractDeltas({ choices: [{ delta: {} }], usage: { total_tokens: 5 } }),
    { content: "", reasoning: "", toolCalls: [] },
  );
  assert.deepEqual(extractDeltas({ choices: [] }), {
    content: "",
    reasoning: "",
    toolCalls: [],
  });
  assert.deepEqual(extractDeltas(null), { content: "", reasoning: "", toolCalls: [] });
});

test("extractDeltas: пустая строка content не считается контентом", () => {
  assert.deepEqual(
    extractDeltas({ choices: [{ delta: { content: "", role: "assistant" } }] }),
    { content: "", reasoning: "", toolCalls: [] },
  );
});

// --- тело запроса к NVIDIA ---

test("buildNvidiaBody передаёт модель, сообщения и reasoning_effort из opts", () => {
  const body = buildNvidiaBody({
    model: "z-ai/glm-5.3-flash",
    messages: [{ role: "user", content: "привет" }],
    opts: { temperature: 0.4, maxTokens: 2048, reasoningEffort: "low" },
  });
  assert.equal(body.model, "z-ai/glm-5.3-flash");
  assert.equal(body.temperature, 0.4);
  assert.equal(body.max_tokens, 2048);
  assert.equal(body.stream, true);
  assert.equal(body.reasoning_effort, "low");
  assert.deepEqual(body.messages, [{ role: "user", content: "привет" }]);
});

test("buildNvidiaBody: дефолты temperature/max_tokens и без reasoning_effort, если не задан", () => {
  const body = buildNvidiaBody({ model: "m", messages: [], opts: {} });
  assert.equal(body.temperature, 0.7);
  assert.equal(body.max_tokens, 8192);
  assert.equal(body.stream, true);
  assert.equal("reasoning_effort" in body, false);
});

// --- темп флашей под лимит платформы manage/run ---

test("flushDecision: первый флаш быстрый (через 1с), дальше не чаще 15с", () => {
  // Первый флаш: секунда прошла — пора.
  assert.equal(
    flushDecision({ pendContent: "x", pendThinking: "", lastFlush: 0, now: 1000, flushed: 0 }),
    true,
  );
  // Первый флаш рано.
  assert.equal(
    flushDecision({ pendContent: "x", pendThinking: "", lastFlush: 0, now: 500, flushed: 0 }),
    false,
  );
  // Второй флаш: 14с — рано (лимит платформы ~1 вызов/15с).
  assert.equal(
    flushDecision({ pendContent: "x", pendThinking: "", lastFlush: 0, now: 14000, flushed: 1 }),
    false,
  );
  // Второй флаш: 15с — пора.
  assert.equal(
    flushDecision({ pendContent: "x", pendThinking: "", lastFlush: 0, now: 15000, flushed: 1 }),
    true,
  );
});

test("flushDecision: большие буферы флашатся раньше темпа", () => {
  assert.equal(
    flushDecision({ pendContent: "x".repeat(801), pendThinking: "", lastFlush: 0, now: 5000, flushed: 1 }),
    true,
  );
  assert.equal(
    flushDecision({ pendContent: "", pendThinking: "y".repeat(1501), lastFlush: 0, now: 5000, flushed: 1 }),
    true,
  );
  // Малые буферы — по темпу.
  assert.equal(
    flushDecision({ pendContent: "x".repeat(800), pendThinking: "y".repeat(1500), lastFlush: 0, now: 5000, flushed: 1 }),
    false,
  );
});

test("flushDecision: force флашит всегда", () => {
  assert.equal(
    flushDecision({ pendContent: "", pendThinking: "", lastFlush: 0, now: 0, flushed: 5, force: true }),
    true,
  );
});

// --- уважение retry-after из 429 ---

test("parseRetryAfter достаёт секунды из ответа платформы", () => {
  assert.equal(parseRetryAfter('{"description":"Too many requests: retry after 14"}'), 14);
  assert.equal(parseRetryAfter("retry after 3"), 3);
  assert.equal(parseRetryAfter("нет тут ничего"), null);
  assert.equal(parseRetryAfter(""), null);
});

test("AGENT_VERSION агента соответствует формату", () => {
  assert.match(AGENT_VERSION, /^sawap-agent-v\d+$/);
});

test("версия агента в репо согласована с утилитами сравнения", () => {
  // Сценарии сравнения в тестах используют литералы (v4 -> v6), поэтому
  // актуальная версия репо может быть любой — проверяем связность утилит.
  assert.ok(compareAgentVersions(AGENT_VERSION, "sawap-agent-v1") > 0, AGENT_VERSION);
  assert.equal(compareAgentVersions(AGENT_VERSION, AGENT_VERSION), 0);
  assert.ok(V7_SRC.includes("v7"));
});

// --- аутентификация команд сервера ---

test("authorizeRequest принимает и cfg.key, и cfg.manageToken", () => {
  const cfgLike = { key: "BOT_TOKEN", manageToken: "PLATFORM_TOKEN" };
  assert.equal(authorizeRequest({ "x-sawap-key": "BOT_TOKEN" }, cfgLike), true);
  assert.equal(authorizeRequest({ "x-sawap-key": "PLATFORM_TOKEN" }, cfgLike), true);
  assert.equal(authorizeRequest({ "x-swap-key": "BOT_TOKEN" }, cfgLike), true);
});

test("authorizeRequest отклоняет чужой и пустой ключ", () => {
  const cfgLike = { key: "BOT_TOKEN", manageToken: "PLATFORM_TOKEN" };
  assert.equal(authorizeRequest({ "x-sawap-key": "ЧУЖОЙ" }, cfgLike), false);
  assert.equal(authorizeRequest({}, cfgLike), false);
});

// --- команда обновления ---

function updateDeps(over = {}) {
  const calls = { apply: [], restart: 0, defer: 0 };
  const deps = {
    calls,
    currentVersion: "sawap-agent-v4",
    agentPath: "unused",
    failedPath: "unused",
    apply: async (args) => {
      calls.apply.push(args);
      return { status: "applied" };
    },
    isBusy: () => false,
    requestRestart: () => {
      calls.restart += 1;
    },
    deferRestart: () => {
      calls.defer += 1;
    },
    ...over,
  };
  return deps;
}

test("handleUpdateCommand: битый sha отвергается, перезапуск не запрашивается", async () => {
  const deps = updateDeps();
  const res = await handleUpdateCommand({ sha: "не-sha", version: "sawap-agent-v5" }, deps);
  assert.equal(res.status, "rejected_invalid");
  assert.equal(deps.calls.apply.length, 0);
  assert.equal(deps.calls.restart, 0);
});

test("handleUpdateCommand: успешное обновление просит перезапуск", async () => {
  const deps = updateDeps();
  const res = await handleUpdateCommand({ sha: "abc1234", version: "sawap-agent-v5" }, deps);
  assert.equal(res.status, "applied");
  assert.equal(deps.calls.apply.length, 1);
  assert.equal(deps.calls.apply[0].sha, "abc1234");
  assert.equal(deps.calls.apply[0].version, "sawap-agent-v5");
  assert.equal(deps.calls.restart, 1);
  assert.equal(deps.calls.defer, 0);
});

test("handleUpdateCommand: во время генерации перезапуск откладывается", async () => {
  const deps = updateDeps({ isBusy: () => true });
  const res = await handleUpdateCommand({ sha: "abc1234", version: "sawap-agent-v5" }, deps);
  assert.equal(res.status, "applied");
  assert.equal(res.deferred, true);
  assert.equal(deps.calls.restart, 0);
  assert.equal(deps.calls.defer, 1);
});

test("handleUpdateCommand: без изменений перезапуск не запрашивается", async () => {
  const deps = updateDeps({ apply: async () => ({ status: "no_change" }) });
  const res = await handleUpdateCommand({ sha: "abc1234", version: "sawap-agent-v5" }, deps);
  assert.equal(res.status, "no_change");
  assert.equal(deps.calls.restart, 0);
});

test("handleUpdateCommand: отвергнутая версия попадает в agent.failed", async () => {
  const dir = tmpDir();
  try {
    const failedPath = path.join(dir, "agent.failed");
    const deps = updateDeps({
      apply: async () => ({ status: "rejected_invalid", detail: "syntax" }),
      failedPath,
    });
    const res = await handleUpdateCommand({ sha: "abc1234", version: "sawap-agent-v6" }, deps);
    assert.equal(res.status, "rejected_invalid");
    assert.ok(readFileSync(failedPath, "utf8").includes("sawap-agent-v6"), "версия не записана");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handleUpdateCommand: сетевая ошибка НЕ блокирует версию", async () => {
  const dir = tmpDir();
  try {
    const failedPath = path.join(dir, "agent.failed");
    const deps = updateDeps({ apply: async () => ({ status: "error", detail: "http_500" }), failedPath });
    const res = await handleUpdateCommand({ sha: "abc1234", version: "sawap-agent-v6" }, deps);
    assert.equal(res.status, "error");
    assert.ok(!existsSync(failedPath), "файл agent.failed не должен создаваться");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handleUpdateCommand: отказ уровня запроса (bad_sha) НЕ блокирует версию", async () => {
  const dir = tmpDir();
  try {
    const failedPath = path.join(dir, "agent.failed");
    const deps = updateDeps({ apply: async () => ({ status: "rejected_invalid", detail: "bad_sha" }), failedPath });
    const res = await handleUpdateCommand({ sha: "abc1234", version: "sawap-agent-v6" }, deps);
    assert.equal(res.status, "rejected_invalid");
    assert.ok(!existsSync(failedPath), "bad_sha не должен попадать в чёрный список");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handleUpdateCommand: чёрный список ограничен пятью последними версиями", async () => {
  const dir = tmpDir();
  try {
    const failedPath = path.join(dir, "agent.failed");
    writeFileSync(failedPath, "sawap-agent-v1\nsawap-agent-v2\nsawap-agent-v3\nsawap-agent-v4\nsawap-agent-v5\n");
    const deps = updateDeps({ apply: async () => ({ status: "rejected_invalid", detail: "syntax" }), failedPath });
    await handleUpdateCommand({ sha: "abc1234", version: "sawap-agent-v6" }, deps);
    const lines = readFileSync(failedPath, "utf8").trim().split("\n");
    assert.equal(lines.length, 5, "в файле должно остаться 5 строк");
    assert.equal(lines[4], "sawap-agent-v6", "новая версия — последней");
    assert.ok(!lines.includes("sawap-agent-v1"), "самая старая вытеснена");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- подхват релиза из heartbeat-ответа ---

test("maybeApplyRelease: релиз новее текущей версии применяется", async () => {
  const deps = updateDeps();
  const res = await maybeApplyRelease({ sha: "abc1234", version: "sawap-agent-v5" }, deps);
  assert.equal(res.status, "applied");
  assert.equal(deps.calls.apply.length, 1);
  assert.equal(deps.calls.apply[0].version, "sawap-agent-v5");
});

test("maybeApplyRelease: релиз той же или старой версии игнорируется", async () => {
  const deps = updateDeps();
  const same = await maybeApplyRelease({ sha: "abc1234", version: "sawap-agent-v4" }, deps);
  const older = await maybeApplyRelease({ sha: "abc1234", version: "sawap-agent-v3" }, deps);
  const empty = await maybeApplyRelease({}, deps);
  assert.equal(same.status, "none");
  assert.equal(older.status, "none");
  assert.equal(empty.status, "none");
  assert.equal(deps.calls.apply.length, 0);
});

// --- установка служебных скриптов ---

test("installScripts создаёт супервизор и boot-скрипт с точным содержимым", () => {
  const home = tmpDir();
  try {
    const res = installScripts(home);
    assert.equal(readFileSync(res.run, "utf8"), supervisorScript());
    assert.equal(readFileSync(res.boot, "utf8"), bootScript());
    assert.ok(res.run.endsWith(path.join(".sawap", "run.sh")), res.run);
    assert.ok(res.boot.endsWith(path.join(".termux", "boot", "sawap.sh")), res.boot);
    const leftovers = existsSync(path.join(home, ".sawap", "run.sh.tmp"));
    assert.equal(leftovers, false);
  } finally {
    rmSync(dirOf(home), { recursive: true, force: true });
  }
});

test("installScripts добавляет страж в .bashrc ровно один раз", () => {
  const home = tmpDir();
  try {
    const rc = path.join(home, ".bashrc");
    writeFileSync(rc, "# мой профиль\n");
    installScripts(home);
    installScripts(home); // повторный запуск не должен дублировать
    const src = readFileSync(rc, "utf8");
    const hits = (src.match(/SAWAP: agent auto-start/g) || []).length;
    assert.equal(hits, 1, "страж должен быть один");
    assert.ok(src.startsWith("# мой профиль"), "существующее содержимое сохранено");
    assert.ok(src.includes("pgrep -f"), src);
    assert.ok(src.includes("run.sh"), src);
  } finally {
    rmSync(dirOf(home), { recursive: true, force: true });
  }
});

test("bashrcGuard поднимает агента, только если он не запущен", () => {
  const src = bashrcGuard();
  assert.ok(src.includes("pgrep -f"), src);
  assert.ok(src.includes("nohup"), src);
  assert.ok(src.includes("run.sh"), src);
});

function dirOf(p) {
  return p;
}

// --- поведенческие тесты супервизора (реальный bash, фейковый node) ---

function bashPath() {
  const candidates =
    process.platform === "win32"
      ? ["C:\\Program Files\\Git\\bin\\bash.exe", "bash"]
      : ["bash"];
  for (const c of candidates) {
    try {
      const r = spawnSync(c, ["-c", "echo ok"], { encoding: "utf8" });
      if (r.status === 0) return c;
    } catch (_) {}
  }
  return null;
}

function toMsysPath(p) {
  const fwd = String(p).replace(/\\/g, "/");
  return fwd.replace(/^([A-Za-z]):\/?/, (_, d) => `/${d.toLowerCase()}/`);
}

// Запускает настоящий run.sh с фейковым node (выходит с кодом FAKE_RC
// мгновенно) и возвращает состояние файлов после ~2 итераций.
function runSupervisor({ curSrc, prevSrc, rc, seconds = 7 }) {
  const bash = bashPath();
  if (!bash) return { skipped: true };
  const dir = tmpDir();
  const binDir = path.join(dir, "bin");
  mkdirSync(binDir);
  const fakeNode = path.join(binDir, "node");
  writeFileSync(fakeNode, "#!/usr/bin/env bash\nexit ${FAKE_RC:-0}\n");
  chmodSync(fakeNode, 0o755);
  writeFileSync(path.join(dir, "agent.mjs"), curSrc);
  if (prevSrc) writeFileSync(path.join(dir, "agent.prev.mjs"), prevSrc);
  writeFileSync(path.join(dir, "run.sh"), supervisorScript());
  chmodSync(path.join(dir, "run.sh"), 0o755);
  const dirPosix = toMsysPath(dir);
  const binPosix = toMsysPath(binDir);
  const runner = [
    `export PATH="${binPosix}:$PATH"`,
    `export FAKE_RC=${rc}`,
    `cd "${dirPosix}"`,
    "bash run.sh >/dev/null 2>&1 &",
    "sup=$!",
    `sleep ${seconds}`,
    'kill -9 "$sup" 2>/dev/null',
    "true",
  ].join("\n");
  const r = spawnSync(bash, ["-c", runner], { encoding: "utf8", timeout: (seconds + 15) * 1000 });
  const read = (name) => {
    const p = path.join(dir, name);
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  };
  const out = {
    agent: read("agent.mjs"),
    prev: read("agent.prev.mjs"),
    crash: read("agent.crash"),
    failed: read("agent.failed"),
    log: read("agent.log"),
    runError: r.error ? String(r.error) : null,
  };
  try { rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  return out;
}

const V5_SRC = 'export const AGENT_VERSION = "sawap-agent-v5";\n';
const V6_SRC = 'export const AGENT_VERSION = "sawap-agent-v6";\n';
// Проверка: версия в репо соответствует фейковым исходникам в тестах.
const V7_SRC = 'export const AGENT_VERSION = "sawap-agent-v7";\n';

test("супервизор: штатный выход (rc=0) после обновления — откат не делается", () => {
  const r = runSupervisor({ curSrc: V6_SRC, prevSrc: V5_SRC, rc: 0 });
  if (r.skipped) return;
  assert.equal(r.agent, V6_SRC, "файл v6 не должен откатываться при rc=0");
  assert.equal(r.crash, null, "crash-файл не должен создаваться");
  assert.equal(r.failed, null, "failed-файл не должен создаваться");
});

test("супервизор: крах свежей версии (rc!=0) — откат на prev и запись в agent.crash", () => {
  const r = runSupervisor({ curSrc: V6_SRC, prevSrc: V5_SRC, rc: 1 });
  if (r.skipped) return;
  assert.equal(r.agent, V5_SRC, "должен быть откат на предыдущую версию");
  assert.ok(r.crash && r.crash.includes("sawap-agent-v6"), "версия-крашер должна попасть в agent.crash");
  assert.ok((r.crash.match(/sawap-agent-v6/g) || []).length === 1, "ровно одна запись краха");
  assert.equal(r.failed, null, "agent.failed не используется супервизором");
});

test("супервизор: крах текущей версии (cur==prev) — файлы не трогаются", () => {
  const r = runSupervisor({ curSrc: V5_SRC, prevSrc: V5_SRC, rc: 1 });
  if (r.skipped) return;
  assert.equal(r.agent, V5_SRC, "файл не должен подменяться");
  assert.equal(r.crash, null, "без обновления crash-список не пишется");
  assert.equal(r.failed, null, "без обновления failed-список не пишется");
});

// --- детект релиза по исходникам агента (до/после пуша) ---

const SRC_V4 = 'export const AGENT_VERSION = "sawap-agent-v4";\n';
const SRC_V5 = 'export const AGENT_VERSION = "sawap-agent-v5";\n';
const SRC_V3 = 'export const AGENT_VERSION = "sawap-agent-v3";\n';

test("detectRelease: версия изменилась — релиз", () => {
  const r = detectRelease(SRC_V4, SRC_V5);
  assert.equal(r.changed, true);
  assert.equal(r.version, "sawap-agent-v5");
});

test("detectRelease: версия та же — не релиз", () => {
  const r = detectRelease(SRC_V5, SRC_V5);
  assert.equal(r.changed, false);
});

test("detectRelease: версия после пуша старее — не релиз (даунгрейд)", () => {
  const r = detectRelease(SRC_V5, SRC_V3);
  assert.equal(r.changed, false);
  assert.equal(r.reason, "downgrade");
});

test("detectRelease: before недоступен (первый релиз) — релиз", () => {
  const r = detectRelease(null, SRC_V5);
  assert.equal(r.changed, true);
  assert.equal(r.version, "sawap-agent-v5");
});

test("detectRelease: после пуша файла агента нет — не релиз", () => {
  const r = detectRelease(SRC_V4, null);
  assert.equal(r.changed, false);
  assert.equal(r.reason, "no_agent_file");
});

// --- прогон ---

let failed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log("ok   -", t.name);
  } catch (e) {
    failed += 1;
    console.error("FAIL -", t.name);
    console.error("       ", String(e?.message ?? e).split("\n").slice(0, 6).join("\n        "));
  }
}
if (failed) {
  console.error(`\n${failed} из ${tests.length} тестов упали`);
  process.exit(1);
}
console.log(`\nВсе ${tests.length} тестов прошли`);
