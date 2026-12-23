// Заставка: крупные надписи SAWAP (над глазами совы) и ТВОЙ / БЕСПЛАТНЫЙ /
// АГЕНТ (под глазами, каждое слово отдельной строкой по центру). Проверяем
// разметку компонента и ключевые правила стилей, которые держат слова на
// тёмных полях кадра и не дают им наехать на глаза.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CSS = fs
  .readFileSync(path.join(ROOT, "src/intro.css"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");
const block = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(escaped + "\\s*\\{").exec(CSS);
  assert.ok(m, `в intro.css нет правила ${selector}`);
  const open = CSS.indexOf("{", m.index);
  const close = CSS.indexOf("}", open);
  return CSS.slice(open + 1, close);
};

test("заставка показывает SAWAP над глазами и три слова под глазами", async () => {
  const server = await createServer({
    root: ROOT,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
  });
  try {
    globalThis.window = { location: { search: "" } };
    const { default: Intro } = await server.ssrLoadModule(
      "/src/components/Intro.jsx",
    );
    const html = renderToStaticMarkup(React.createElement(Intro));

    const frameAt = html.indexOf('class="si-frame"');
    assert.ok(frameAt >= 0, "нет слоя надписей .si-frame");
    // SAWAP крупно над тремя словами; каждое слово — отдельный span.
    const brandAt = html.indexOf('<div class="si-brand">SAWAP</div>');
    assert.ok(brandAt > frameAt, "нет надписи SAWAP в .si-frame");
    const taglineAt = html.indexOf(
      '<div class="si-tagline"><span>ТВОЙ</span><span>БЕСПЛАТНЫЙ</span><span>АГЕНТ</span></div>',
    );
    assert.ok(taglineAt > brandAt, "слова под SAWAP не найдены");

    // Служебная заставка открытия чата переиспользует Intro без надписей.
    const plain = renderToStaticMarkup(
      React.createElement(Intro, { branding: false }),
    );
    assert.equal(plain.includes("si-frame"), false);
    assert.equal(plain.includes("si-brand"), false);
    assert.equal(plain.includes("si-tagline"), false);
  } finally {
    delete globalThis.window;
    await server.close();
  }
});

test("стили надписей: строгий шрифт без засечек, капс, по центру, отдельные строки", () => {
  const frame = block(".si-frame");
  assert.match(frame, /font-family:[^;]*Manrope/);
  assert.match(frame, /font-family:[^;]*sans-serif/);
  assert.match(frame, /font-weight:\s*800/);
  assert.match(frame, /text-transform:\s*uppercase/);
  assert.match(frame, /text-align:\s*center/);
  assert.match(frame, /z-index:\s*1/);

  // Кадр совы показывается целиком: надписи привязаны к процентам кадра.
  const media = block(".intro-si--brand .si-media");
  assert.match(media, /object-fit:\s*contain/);

  const brand = block(".si-brand");
  assert.match(brand, /top:\s*8\.2%/);
  assert.match(brand, /font-size:\s*calc\(var\(--fw\) \* 0\.155\)/);

  const tagline = block(".si-tagline");
  assert.match(tagline, /top:\s*65\.5%/);
  assert.match(tagline, /display:\s*flex/);
  assert.match(tagline, /flex-direction:\s*column/);
  assert.match(tagline, /align-items:\s*center/);
  assert.match(tagline, /font-size:\s*calc\(var\(--fw\) \* 0\.1\)/);

  const word = block(".si-tagline > span");
  assert.match(word, /display:\s*block/);
  assert.match(word, /white-space:\s*nowrap/);
});
