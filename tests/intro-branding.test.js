// Заставка: крупное SAWAP (над глазами совы) и ТВОЙ / БЕСПЛАТНЫЙ / АГЕНТ
// (под глазами, каждое слово отдельной строкой по центру). Проверяем разметку
// компонента и ключевые правила стилей: жирное название 800-м начертанием,
// слоган 500-м (тот же Inter Tight, легче названия), слова в масках для
// подъёма, луч и линейка для входа;
// шрифты заставки собраны локально (Inter Tight для заголовков, Manrope для
// интерфейса) и не зависят от внешних Google Fonts.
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
    // SAWAP крупно над слоганом; каждая буква — отдельный span (луч зажигает
    // их по очереди), для скринридера — aria-label.
    const brandAt = html.indexOf('<div class="si-brand" aria-label="SAWAP">');
    assert.ok(brandAt > frameAt, "нет надписи SAWAP в .si-frame");
    const letters = [
      ...html.matchAll(/<span class="si-brand-l"[^>]*>([A-Z])<\/span>/g),
    ].map((m) => m[1]);
    assert.deepEqual(letters, ["S", "A", "W", "A", "P"]);

    // Луч и линейка — отдельные слои внутри кадра.
    const beamAt = html.indexOf('class="si-beam"');
    const ruleAt = html.indexOf('class="si-rule"');
    assert.ok(beamAt > brandAt && ruleAt > beamAt, "нет слоя луча/линейки");

    // Слоган: слова в масках .si-word > .si-word-i, в правильном порядке.
    const taglineAt = html.indexOf(
      '<div class="si-tagline" aria-label="ТВОЙ БЕСПЛАТНЫЙ АГЕНТ">',
    );
    assert.ok(taglineAt > ruleAt, "слоган под SAWAP не найден");
    const words = [
      ...html.matchAll(
        /<span class="si-word"[^>]*><span class="si-word-i">([^<]+)<\/span><\/span>/g,
      ),
    ].map((m) => m[1]);
    assert.deepEqual(words, ["ТВОЙ", "БЕСПЛАТНЫЙ", "АГЕНТ"]);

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

test("стили надписей: Inter Tight, SAWAP 800 и слоган 500 тем же шрифтом", () => {
  const frame = block(".si-frame");
  assert.match(frame, /font-family:[^;]*Inter Tight/);
  assert.match(frame, /font-family:[^;]*sans-serif/);
  assert.match(frame, /--brand-top:\s*7\.38%/);
  assert.match(frame, /--brand-size:\s*calc\(var\(--fw\) \* 0\.18\)/);
  assert.match(frame, /text-transform:\s*uppercase/);
  assert.match(frame, /text-align:\s*center/);
  assert.match(frame, /z-index:\s*1/);

  // Кадр совы показывается целиком: надписи привязаны к процентам кадра.
  const media = block(".intro-si--brand .si-media");
  assert.match(media, /object-fit:\s*contain/);

  const brand = block(".si-brand");
  assert.match(brand, /top:\s*var\(--brand-top\)/);
  assert.match(brand, /display:\s*flex/);
  assert.match(brand, /justify-content:\s*center/);
  assert.match(brand, /font-size:\s*var\(--brand-size\)/);
  assert.match(brand, /font-weight:\s*800/);

  // Буквы до старта анимации скрыты (вход ведёт таймлайн Intro.jsx).
  const letter = block(".si-brand-l");
  assert.match(letter, /display:\s*inline-block/);
  assert.match(letter, /opacity:\s*0/);

  // Луч и линейка до старта невидимы.
  assert.match(block(".si-beam"), /opacity:\s*0/);
  const rule = block(".si-rule");
  assert.match(rule, /opacity:\s*0/);
  assert.match(rule, /scaleX\(0\)/);

  const tagline = block(".si-tagline");
  assert.match(tagline, /top:\s*65\.5%/);
  assert.match(tagline, /display:\s*flex/);
  assert.match(tagline, /flex-direction:\s*column/);
  assert.match(tagline, /align-items:\s*center/);
  assert.match(tagline, /font-size:\s*calc\(var\(--fw\) \* 0\.088\)/);
  assert.match(tagline, /font-weight:\s*500/);
  assert.match(tagline, /letter-spacing:\s*0\.16em/);

  // Слова скрыты под маской (overflow: hidden), внутренний span поднимается.
  const word = block(".si-word");
  assert.match(word, /display:\s*block/);
  assert.match(word, /overflow:\s*hidden/);
  assert.match(word, /white-space:\s*nowrap/);
  assert.match(word, /opacity:\s*0/);
  const inner = block(".si-word-i");
  assert.match(inner, /display:\s*block/);
  assert.match(inner, /transform:\s*translate3d\(0,\s*115%,\s*0\)/);

  // С выключенной анимацией надписи стоят в финальном состоянии.
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)/);
  const reduced = CSS.slice(
    CSS.indexOf("@media (prefers-reduced-motion: reduce)"),
  );
  assert.match(reduced, /\.si-brand-l\s*\{[^}]*opacity:\s*1/);
  assert.match(reduced, /\.si-beam\s*\{\s*display:\s*none/);
  // В стоп-кадре (?introAt=) луч остаётся видимым даже при reduced-motion.
  assert.match(
    reduced,
    /\.intro-si--frozen\s+\.si-beam\s*\{\s*display:\s*block/,
  );
  assert.match(reduced, /\.si-rule\s*\{[^}]*scaleX\(1\)/);
  assert.match(reduced, /\.si-word\s*\{\s*opacity:\s*1/);
  assert.match(reduced, /\.si-word-i\s*\{[^}]*transform:\s*none/);
});

test("шрифты заставки и интерфейса лежат локально, без внешних Google Fonts", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.equal(
    html.includes("fonts.googleapis.com") || html.includes("fonts.gstatic.com"),
    false,
    "внешние Google Fonts снова подключены в index.html",
  );
  assert.match(html, /inter-tight-cyrillic\.woff2/);
  assert.match(html, /inter-tight-latin\.woff2/);
  const fonts = fs.readFileSync(path.join(ROOT, "src/fonts.css"), "utf8");
  assert.match(fonts, /font-family:\s*"Inter Tight"/);
  assert.match(fonts, /font-family:\s*"Manrope"/);
  assert.match(fonts, /inter-tight-cyrillic\.woff2/);
  assert.match(fonts, /inter-tight-latin\.woff2/);
  assert.match(fonts, /manrope-cyrillic\.woff2/);
  assert.match(fonts, /manrope-latin\.woff2/);
  for (const name of [
    "inter-tight-cyrillic.woff2",
    "inter-tight-latin.woff2",
    "manrope-cyrillic.woff2",
    "manrope-latin.woff2",
  ]) {
    const p = path.join(ROOT, "src/assets/fonts", name);
    assert.ok(fs.existsSync(p) && fs.statSync(p).size > 1000, `нет файла ${name}`);
  }
});
