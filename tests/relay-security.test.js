import test from "node:test";
import assert from "node:assert/strict";
import { sealRequest, openResponse } from "../tgcloud/lib/relayCrypto.js";
import { createRequestAuthorizer } from "../phone/agent.mjs";
import { isSafePreviewRequest } from "../scripts/local-api.mjs";

const secret = "a".repeat(64);
test("реальные модули телефона и сервера защищают запрос и ответ, отклоняют повтор и подмену", async () => {
  const authorize = createRequestAuthorizer();
  const request = await sealRequest(secret, "/task", { text: "приватный текст" });
  assert.equal(JSON.stringify(request).includes("приватный"), false);
  const raw = Buffer.from(JSON.stringify(request));
  const accepted = authorize({ relaySecret: secret }, "POST", "/task", raw);
  assert.equal(JSON.parse(accepted.body).text, "приватный текст");
  assert.equal(authorize({ relaySecret: secret }, "POST", "/task", raw), null);
  const response = JSON.parse(accepted.encryptResponse(200, Buffer.from('{"ok":true,"accepted":true}')));
  assert.equal(JSON.parse(await openResponse(secret, "/task", request, 200, response)).accepted, true);
  await assert.rejects(openResponse(secret, "/task", request, 201, response));
  await assert.rejects(openResponse(secret, "/cancel", request, 200, response));
  await assert.rejects(openResponse("b".repeat(64), "/task", request, 200, response));
});

test("крупное вложение проходит через реальные модули", { timeout: 30000 }, async () => {
  const value = "z".repeat(4 * 1024 * 1024);
  const request = await sealRequest(secret, "/task", { attachment: value });
  const result = createRequestAuthorizer()({ relaySecret: secret }, "POST", "/task", Buffer.from(JSON.stringify(request)));
  assert.equal(JSON.parse(result.body).attachment, value);
});

test("без ключа и при превышении лимита отправка блокируется", async () => {
  await assert.rejects(sealRequest("", "/task", {}));
  await assert.rejects(sealRequest(secret, "/task", { attachment: "x".repeat(20 * 1024 * 1024) }), /too large/);
});

test("локальное превью принимает только запросы своего источника с петлевого интерфейса", () => {
  const req = { socket: { remoteAddress: "127.0.0.1" }, method: "POST", headers: { host: "localhost:4173", origin: "http://localhost:4173", "content-type": "application/json" } };
  assert.equal(isSafePreviewRequest(req), true);
  assert.equal(isSafePreviewRequest({ ...req, socket: { remoteAddress: "192.168.1.2" } }), false);
  assert.equal(isSafePreviewRequest({ ...req, headers: { ...req.headers, origin: "https://attacker.example" } }), false);
  assert.equal(isSafePreviewRequest({ ...req, headers: { ...req.headers, host: "attacker.example:4173" } }), false);
});
