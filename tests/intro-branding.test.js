// Заставка: крупные надписи SAWAP (над глазами совы) и ТВОЙ / БЕСПЛАТНЫЙ /
// АГЕНТ (под глазами, каждое слово отдельной строкой по центру). Проверяем
// разметку компонента и ключевые правила стилей, которые держат слова на
// тёмных полях кадра и не дают им наехать на глаза; шрифты заставки собраны
// локально (Unbounded для заголовков, Manrope для интерфейса) и не зависят
// от внешних Google Fonts.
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
    // SAWAP крупно над тремя словами; каждая буква — отдельный span
    // (динамический вход по одной букве), для скринридера — aria-label.
    const brandAt = html.indexOf('<div class="si-brand" aria-label="SAWAP">');
    assert.ok(brandAt > frameAt, "нет надписи SAWAP в .si-frame");
    const letters = [
      ...html.matchAll(/<span class="si-brand-l"[^>]*>([A-Z])<\/span>/g),
    ].map((m) => m[1]);
    assert.deepEqual(letters, ["S", "A", "W", "A", "P"]);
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

test("стили надписей: дисплейный Unbounded, капс, по центру, отдельные строки", () => {
  const frame = block(".si-frame");
  assert.match(frame, /font-family:[^;]*Unbounded/);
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
  assert.match(brand, /display:\s*flex/);
  assert.match(brand, /justify-content:\s*center/);
  assert.match(brand, /font-size:\s*calc\(var\(--fw\) \* 0\.145\)/);

  // Буквы до старта анимации скрыты (вход ведёт таймлайн Intro.jsx).
  const letter = block(".si-brand-l");
  assert.match(letter, /display:\s*inline-block/);
  assert.match(letter, /opacity:\s*0/);

  const tagline = block(".si-tagline");
  assert.match(tagline, /top:\s*65\.5%/);
  assert.match(tagline, /display:\s*flex/);
  assert.match(tagline, /flex-direction:\s*column/);
  assert.match(tagline, /align-items:\s*center/);
  assert.match(tagline, /font-size:\s*calc\(var\(--fw\) \* 0\.082\)/);

  const word = block(".si-tagline > span");
  assert.match(word, /display:\s*block/);
  assert.match(word, /white-space:\s*nowrap/);
  assert.match(word, /opacity:\s*0/);
});

test("шрифты заставки и интерфейса лежат локально, без внешних Google Fonts", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.equal(
    html.includes("fonts.googleapis.com") || html.includes("fonts.gstatic.com"),
    false,
    "внешние Google Fonts снова подключены в index.html",
  );
  const fonts = fs.readFileSync(path.join(ROOT, "src/fonts.css"), "utf8");
  assert.match(fonts, /font-family:\s*"Unbounded"/);
  assert.match(fonts, /font-family:\s*"Manrope"/);
  assert.match(fonts, /unbounded-cyrillic\.woff2/);
  assert.match(fonts, /unbounded-latin\.woff2/);
  assert.match(fonts, /manrope-cyrillic\.woff2/);
  assert.match(fonts, /manrope-latin\.woff2/);
  for (const name of [
    "unbounded-cyrillic.woff2",
    "unbounded-latin.woff2",
    "manrope-cyrillic.woff2",
    "manrope-latin.woff2",
  ]) {
    const p = path.join(ROOT, "src/assets/fonts", name);
    assert.ok(fs.existsSync(p) && fs.statSync(p).size > 1000, `нет файла ${name}`);
  }
  // Анимация входа уважает системное «уменьшить движение».
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)/);
});
