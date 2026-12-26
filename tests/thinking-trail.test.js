// Живой след размышлений показывает ВЕСЬ ход, а не только последние строки:
// счётчик «N шагов» и список шагов совпадают, начало трассы не обрезается
// (раньше live-режим рендерил steps.slice(-8)).
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("живой ход показывает начало и все шаги размышлений", async () => {
  const server = await createServer({
    root: ROOT,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
  });
  try {
    const { TurnStage } = await server.ssrLoadModule("/src/components/Chat.jsx");
    const lines = [
      "НАЧАЛО РАЗМЫШЛЕНИЙ: 6. Эко-фабрика «Сибирский кедр»",
      ...Array.from(
        { length: 19 },
        (_, i) => `шаг ${i + 2}: проверка источника ${i + 2}`,
      ),
    ];
    const html = renderToStaticMarkup(
      React.createElement(TurnStage, {
        turn: {
          turnId: "t1",
          thinking: lines.join("\n"),
          answerText: "",
          stage: null,
        },
        stage: { state: "thinking", label: "Размышляю", hint: "" },
        shown: 0,
        elapsed: 3,
        busy: true,
      }),
    );
    assert.ok(html.includes("20 шагов"), "счётчик должен показывать все шаги");
    assert.ok(
      html.includes("НАЧАЛО РАЗМЫШЛЕНИЙ"),
      "начало размышлений должно быть в разметке",
    );
    assert.ok(html.includes("шаг 20"), "последний шаг должен быть в разметке");
    const steps = html.match(/class="trail-step/g) ?? [];
    assert.equal(steps.length, 20, "в списке должны быть все 20 шагов");
  } finally {
    await server.close();
  }
});
