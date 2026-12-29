import test from "node:test";
import assert from "node:assert/strict";
import { retryAmbiguous } from "../src/lib/api.js";

test("неоднозначная ошибка повторяет неизменный запрос", async () => {
  const request = { requestId: "request-1", text: "тест" };
  const seen = [];
  let notices = 0;
  const result = await retryAmbiguous(async () => {
    seen.push({ ...request });
    if (seen.length === 1) throw { type: "TIMEOUT" };
    return { turnId: "turn-1" };
  }, () => notices++, async () => {});
  assert.deepEqual(seen, [request, request]);
  assert.equal(result.turnId, "turn-1");
  assert.equal(notices, 1);
});

test("отказ занятого диалога или очереди не повторяется", async () => {
  for (const type of ["CONVERSATION_BUSY", "QUEUE_FULL"]) {
    let count = 0;
    await assert.rejects(retryAmbiguous(async () => { count++; throw { type }; }, () => {}, async () => {}), { type });
    assert.equal(count, 1);
  }
});

test("после трёх временных ошибок состояние доставки остаётся неизвестным", async () => {
  let count = 0;
  await assert.rejects(retryAmbiguous(async () => { count++; throw { type: "TIMEOUT" }; }, () => {}, async () => {}), { type: "DELIVERY_UNKNOWN" });
  assert.equal(count, 3);
});

test("отмена прекращает повтор", async () => {
  const controller = new AbortController();
  let count = 0;
  await assert.rejects(retryAmbiguous(async () => { count++; throw { type: "NETWORK" }; }, () => controller.abort(), async () => {}, controller.signal), { type: "ABORTED" });
  assert.equal(count, 1);
});

test("открытие не принимает опрос, начавшийся до открытия", async () => {
  const { waitForNewSweep } = await import("../src/lib/api.js");
  const target = new EventTarget();
  let wake = 0, done = false;
  target.addEventListener("sawap:refresh-turns", () => wake++);
  const result = waitForNewSweep(target, 3).then((value) => { done = true; return value; });
  target.dispatchEvent(new CustomEvent("sawap:sweep-result", { detail: { sequence: 3, ok: true } }));
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(wake, 1);
  target.dispatchEvent(new CustomEvent("sawap:sweep-result", { detail: { sequence: 4, ok: true } }));
  assert.equal(await result, true);
});
