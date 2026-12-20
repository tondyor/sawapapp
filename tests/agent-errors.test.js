// humanizeResultError: техническая причина от телефона (llmCtx.resultError)
// превращается в честный человеческий текст для пользователя. Никаких
// обезличенных «Ответ не получен», когда причина известна.
import test from "node:test";
import assert from "node:assert/strict";

const { humanizeResultError } = await import("../tgcloud/lib/agentErrors.js");

test("503 content safety screening — прямо о скрининге и совете", () => {
  const t = humanizeResultError(
    'NVIDIA API 503: {"error":{"message":"content safety screening is temporarily unavailable"}}',
  );
  assert.match(t, /скрининг|screening/i);
  assert.match(t, /NVIDIA/);
  assert.doesNotMatch(t, /^Ответ не получен\. Попробуйте отправить сообщение ещё раз\.$/);
});

test("504 gateway timeout — честно про отсутствие ответа модели", () => {
  const t = humanizeResultError("NVIDIA API 504: ");
  assert.match(t, /504/);
  assert.match(t, /не ответила|нет ответа/i);
});

test("fetch failed — про обрыв соединения", () => {
  const t = humanizeResultError("fetch failed");
  assert.match(t, /Соединение|связь/i);
  assert.match(t, /модел/i);
});

test("nvidia headers timeout — про таймаут ожидания", () => {
  const t = humanizeResultError("nvidia: нет ответа за 90 с (headers timeout)");
  assert.match(t, /90 с/);
  assert.match(t, /не ответила|таймаут/i);
});

test("неизвестная причина — прежний нейтральный текст", () => {
  assert.equal(
    humanizeResultError(null),
    "Ответ не получен. Попробуйте отправить сообщение ещё раз.",
  );
  assert.equal(
    humanizeResultError("что-то невнятное"),
    "Ответ не получен. Попробуйте отправить сообщение ещё раз.",
  );
});
