import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import React, { act } from "react";

await build({ configFile: false, plugins: [react()], build: { lib: { entry: "src/components/Chat.jsx", formats: ["es"], fileName: () => "miniapp-chat-test.mjs" }, outDir: "node_modules/.cache/miniapp-ui", emptyOutDir: true, rollupOptions: { external: ["react", "react/jsx-runtime", "react-dom"] } }, logLevel: "silent" });
const { default: Chat } = await import("../node_modules/.cache/miniapp-ui/miniapp-chat-test.mjs");

test("черновик остаётся в поле при отказе фиктивного сервера", async () => {
  const dom = new JSDOM("<div id='root'></div>", { url: "https://test.invalid" });
  globalThis.window = dom.window; globalThis.document = dom.window.document;
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = await import("react-dom/client");
  let sent;
  const root = createRoot(document.getElementById("root"));
  await act(async () => root.render(React.createElement(Chat, { messages: [], conversationId: 1, modelOptions: [], onSend: async (text) => { sent = text; return false; } })));
  const textarea = document.querySelector('textarea[aria-label="Сообщение"]');
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set;
  await act(async () => { setter.call(textarea, "Черновик"); textarea.dispatchEvent(new dom.window.Event("input", { bubbles: true })); textarea.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
  await act(async () => document.querySelector('button[aria-label="Отправить"]').click());
  assert.equal(sent, "Черновик");
  assert.equal(textarea.value, "Черновик");
  await act(async () => root.unmount());
  dom.window.close();
});

test("карточка сохраняет выбранный ответ после неуспешной отправки", async () => {
  const dom = new JSDOM("<div id='root'></div>", { url: "https://test.invalid" });
  globalThis.window = dom.window; globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = await import("react-dom/client");
  const { AskCard } = await import("../node_modules/.cache/miniapp-ui/miniapp-chat-test.mjs");
  const root = createRoot(document.getElementById("root"));
  const ask = { nonce: "question-1", questions: [{ question: "Выбор?", options: [{ label: "Да" }] }] };
  let sent;
  const props = { ask, mode: "live", onSubmit: (answers) => { sent = answers; } };
  await act(async () => root.render(React.createElement(AskCard, props)));
  await act(async () => document.querySelector(".ask-opt").click());
  await act(async () => document.querySelector(".ask-next").click());
  await act(async () => root.render(React.createElement(AskCard, { ...props, busy: true })));
  await act(async () => root.render(React.createElement(AskCard, { ...props, busy: false })));
  assert.equal(sent[0].selected, "Да");
  assert.ok(document.querySelector(".ask-opt.on"));
  await act(async () => root.unmount());
  dom.window.close();
});

test("текст и файл возвращаются в свой диалог после переключения", async () => {
  const dom = new JSDOM("<div id='root'></div>", { url: "https://test.invalid" });
  globalThis.window = dom.window; globalThis.document = dom.window.document;
  globalThis.FileReader = dom.window.FileReader;
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.getElementById("root"));
  const drafts = new Map();
  const render = (key) => React.createElement(Chat, { key, draftKey: key, drafts, messages: [], conversationId: key, modelOptions: [], onSend: async () => false });
  await act(async () => root.render(render("one")));
  const ta = document.querySelector('textarea[aria-label="Сообщение"]');
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set;
  await act(async () => { setter.call(ta, "Текст первого"); ta.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  const input = document.querySelector('input[type="file"][multiple]');
  Object.defineProperty(input, "files", { value: [new dom.window.File(["данные"], "пример.txt", { type: "text/plain" })] });
  await act(async () => { input.dispatchEvent(new dom.window.Event("change", { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 30)); });
  assert.match(document.body.textContent, /пример.txt/);
  await act(async () => root.render(render("two")));
  assert.equal(document.querySelector('textarea[aria-label="Сообщение"]').value, "");
  assert.doesNotMatch(document.body.textContent, /пример.txt/);
  await act(async () => root.render(render("one")));
  assert.equal(document.querySelector('textarea[aria-label="Сообщение"]').value, "Текст первого");
  assert.match(document.body.textContent, /пример.txt/);
  await act(async () => root.unmount()); dom.window.close();
});
