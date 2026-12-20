// Приём задания на телефоне: при перевыдаче хода (новый nonce) предыдущая
// задача обязана отменяться — иначе дубли висят параллельно, забивают
// очередь к NVIDIA (один ход = 3 «task accepted» в логе) и оттягивают
// завершение чужих запросов. Дубль с тем же nonce (повторная доставка
// вебхука) отменять нельзя.
import test from "node:test";
import assert from "node:assert/strict";

const { handleTaskAccept, controllers } = await import("../phone/agent.mjs");

test("первый приём: контроллер создан, ничего не отменяется", () => {
  controllers.clear();
  const ac = handleTaskAccept({ turnId: "t1", nonce: "n1" });
  assert.equal(ac.signal.aborted, false);
  assert.equal(controllers.get("t1").nonce, "n1");
});

test("новый nonce того же хода отменяет предыдущую задачу", () => {
  controllers.clear();
  const first = handleTaskAccept({ turnId: "t2", nonce: "n1" });
  const second = handleTaskAccept({ turnId: "t2", nonce: "n2" });
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, false);
  assert.equal(controllers.get("t2").nonce, "n2");
});

test("повторная доставка с тем же nonce не отменяет живую задачу", () => {
  controllers.clear();
  const first = handleTaskAccept({ turnId: "t3", nonce: "n1" });
  const dup = handleTaskAccept({ turnId: "t3", nonce: "n1" });
  assert.equal(first.signal.aborted, false);
  assert.equal(controllers.get("t3").nonce, "n1");
});
