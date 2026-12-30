import test from "node:test";
import assert from "node:assert/strict";
import { markFailedSend } from "../src/lib/failedSend.js";

// Этап 5: потерянный сетевой запрос остаётся в ленте как «Не отправлено»
// с кнопкой Повторить; повтор использует тот же requestId (идемпотентность
// uidx_jobs_owner_request) и не плодит дубли; успешная отправка убирает
// failed-сообщения.

test("неудачная отправка помечает сообщение failed вместо удаления", () => {
  const messages = [
    { id: 1, role: "assistant", content: "старый ответ" },
    { id: "tmp-r1", role: "user", content: "новый вопрос", meta: null },
  ];
  const out = markFailedSend(messages, "tmp-r1", "Нет связи. Проверьте интернет и попробуйте ещё раз.");
  assert.equal(out.length, 2);
  const failed = out.find(m => m.id === "tmp-r1");
  assert.equal(failed.meta.failed, true);
  assert.equal(failed.meta.failReason, "Нет связи. Проверьте интернет и попробуйте ещё раз.");
  // Остальные сообщения не тронуты.
  assert.equal(out.find(m => m.id === 1).meta ?? null, null);
});

test("повторная отправка не создаёт второй failed-копии", () => {
  const failed = { id: "tmp-r1", role: "user", content: "вопрос", meta: { failed: true, failReason: "нет связи" } };
  const out = markFailedSend([failed], "tmp-r2", "снова сбой", { requestId: "r2" });
  // Старое failed-сообщение убирается (повтор заменяет его новой tmp-записью).
  assert.equal(out.find(m => m.id === "tmp-r1"), undefined);
});

test("чужие сообщения не помечаются", () => {
  const out = markFailedSend([{ id: 5, role: "user", content: "x" }], "tmp-none", "сбой");
  assert.equal(out[0].meta ?? null, null);
});
