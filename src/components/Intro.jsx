import React, {
  useEffect,
  useRef,
  useState,
  useCallback,
  useLayoutEffect,
  useMemo,
} from "react";
import "../intro.css";
import owlMp4 from "../assets/owl.mp4";
import owlWebp from "../assets/owl.webp";
// Таймлайн заставки (отсчёт от реального начала воспроизведения совы):
//  0..FADE_IN         слой совы проявляется из темноты;
//  0..DIVE            подсказка «нажми, чтобы пропустить» видна целиком;
//  DIVE (1.95 с)      подсказка исчезает мгновенно, без угасания; заставка
//                     перестаёт ловить нажатия;
//  OWL_FADE_START     заставка целиком (чёрная подложка + сова + надписи)
//                     растворяется одним opacity корня (2.55 с, длится
//                     0.45 с — синхронно с собственным затуханием ролика:
//                     в кадрах mp4/webp сова гаснет 2.6→3.0 с, измерено по
//                     яркости; прежнее окно 2.3→3.5 с дважды гасило сову,
//                     оставляло полупрозрачный хвост и шов от прямоугольника
//                     видео поверх интерфейса);
//  TAIL_END (3.0 с)   заставка растворена, снимается полностью.
// Ассеты импортируются через Vite: имена получают контент-хэш и попадают под
// /assets/*, который хостинг отдаёт с Cache-Control: immutable. Благодаря
// этому заставка кешируется в WebView наравне с JS/CSS, а новый файл получает
// новое имя и подхватывается сразу. Сама анимация — 3.0 с (60 кадров 20 fps):
// видео owl-<hash>.mp4 (H.264, аппаратный декод, один файл) либо резервная
// анимированная WebP owl-<hash>.webp (играет без media-автовоспроизведения;
// последний кадр продублирован до 3.5 с — хвост файла заставка не показывает,
// снимаясь на 3.0 с). Оба файла собраны из кадров 1440×2552; в обоих сова
// сама гаснет к чёрному на 2.6→3.0 с — CSS-слой повторяет это окно.
const T = {
  DIVE: 1.95e3,
  SKIP: 180,
  FADE_IN: 450,
  OWL_FADE_START: 2.55e3,
  OWL_FADE: 450,
};
const OWL_DURATION = 3; // сек
const TAIL_END = T.OWL_FADE_START + T.OWL_FADE; // 3.0 с
const OWL_MP4 = owlMp4;
const OWL_ANIM = owlWebp;
// Страховки «без зависаний»: если видео не готово за это время — уходим на
// резервную анимированную WebP; если и она не загрузилась за отведённое
// время — повторяем (не более 2 раз) и затем честно снимаем заставку.
const VIDEO_TIMEOUT = 7000;
const FALLBACK_TIMEOUT = 5000;
const FALLBACK_RETRIES = 2;

// Вход надписей идёт от того же таймлайна, что и сова (0 → 3.0 с).
// Сценарий: по SAWAP слева направо проносится синий луч-комета и по очереди
// зажигает буквы (подъём + масштаб + вспышка свечения; трекинг в этот момент
// стягивается из разряженного в финальный), под названием раскрывается тонкая
// светящаяся линейка, из-под масок поднимаются слова слогана. На вспышке глаз
// совы (~1.0 с) по всем надписям проходит мягкая волна свечения, на паузе
// чтения — один короткий блик по буквам. К 1.6 с всё стоит; до растворения
// заставки (2.55–3.0 с) остаётся пауза на чтение.
const SWEEP = { t0: 150, dur: 550 }; // луч по слову, мс
const BRAND = {
  dur: 430,
  rise: 0.34, // em: насколько буква поднимается перед финалом
  scale: 0.86,
  overshoot: 1.2,
  spread: 0.16, // насколько буквы раздвинуты на старте (доля от offset от центра)
  spreadSettle: 900, // мс: стягивание трекинга
};
const RULE = { t0: 760, dur: 460 };
const WORDS = { t0: 800, stagger: 105, dur: 520 };
const BLOOM = { t0: 930, attack: 180, release: 640 }; // синхронно с глазами совы
const GLINT = { t0: 1560, dur: 640, amp: 0.4 };
const BEAM_HEAD = 0.92; // где в полосе луча его яркая голова

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (x) => {
  const u = clamp01(x);
  return u * u * (3 - 2 * u);
};
const easeOutCubic = (x) => 1 - Math.pow(1 - clamp01(x), 3);
const easeOutQuart = (x) => 1 - Math.pow(1 - clamp01(x), 4);
const easeOutQuint = (x) => 1 - Math.pow(1 - clamp01(x), 5);
const easeInOutSine = (x) => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(x));
const invEaseInOutSine = (y) => Math.acos(1 - 2 * clamp01(y)) / Math.PI;
// Мягкий перелёт: k=1.2 даёт ~5% overshoot в конце траектории.
const easeOutBack = (x, k) => {
  const u = clamp01(x) - 1;
  return 1 + (k + 1) * u * u * u + k * u * u;
};
// Вспышка: быстрый подъём за attack, затем плавное затухание за release.
const pulse = (t, start, attack, release) => {
  if (t <= start) return 0;
  const a = clamp01((t - start) / attack);
  const r = clamp01((t - start - attack) / release);
  return easeOutCubic(a) * (1 - smooth(r));
};

// Ждём медиа-событие (или ошибку/отмену): таймлайн стартует только когда
// данные действительно готовы, а не по таймеру «на удачу».
function waitForEvent(target, type, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const cleanup = () => {
      target.removeEventListener(type, onOk);
      if (type !== "error") target.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    const onOk = (e) => {
      cleanup();
      resolve(e);
    };
    const onError = () => {
      cleanup();
      reject(new Error("media error"));
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    target.addEventListener(type, onOk);
    if (type !== "error") target.addEventListener("error", onError);
    signal?.addEventListener("abort", onAbort);
  });
}

export default function Intro({
  onGone,
  onExit,
  skippable = true,
  hint = true,
  branding = true,
  className = "",
}) {
  const params = useMemo(
    () => new URLSearchParams(window.location.search),
    [],
  );
  const frozen = useMemo(() => {
    const raw = params.get("introAt");
    if (raw == null || raw === "" || Number.isNaN(+raw)) return null;
    return Math.max(0, +raw);
  }, [params]);

  const [phase, setPhase] = useState(() =>
    frozen != null && frozen >= T.DIVE ? "dive" : "idle",
  );
  const phaseRef = useRef(phase);
  // Резервная анимированная WebP: включается, только если видео не смогло
  // загрузиться или автовоспроизведение запрещено.
  const [fallbackSrc, setFallbackSrc] = useState(null);

  const rootRef = useRef(null);
  const layerRef = useRef(null);
  const frameRef = useRef(null);
  const hintRef = useRef(null);
  const videoRef = useRef(null);
  const imgRef = useRef(null);
  const elsRef = useRef(null);
  const geomRef = useRef(null);

  const goneRef = useRef(false);
  const exitFiredRef = useRef(false);
  const modeRef = useRef("video"); // "video" | "fallback"
  const startedRef = useRef(false);
  const diveRef = useRef(phase === "dive");
  const endedAtRef = useRef(null);
  const fallbackT0Ref = useRef(0);
  const hiddenAtRef = useRef(null);
  const fallbackAttemptsRef = useRef(0);
  const fallbackArmedRef = useRef(false);
  const fallbackKickRef = useRef(null);
  const stallRef = useRef({ t: -1, at: 0 });
  const rafRef = useRef(null);
  const skipTimer = useRef(null);
  const videoUrlRef = useRef(null);
  const reducedRef = useRef(
    typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  const finish = useCallback(() => {
    if (goneRef.current) return;
    goneRef.current = true;
    onGone();
  }, [onGone]);
  const finishRef = useRef(finish);
  useEffect(() => {
    finishRef.current = finish;
  }, [finish]);

  const fireExit = useCallback(() => {
    if (exitFiredRef.current) return;
    exitFiredRef.current = true;
    if (onExit) onExit();
  }, [onExit]);

  // Единая отрисовка оверлеев по времени таймлайна.
  const applyFrame = useCallback(
    (tMs) => {
      const els = elsRef.current;
      if (!els) return;
      // Пропуск (handleSkip) сам гасит root.style.opacity переходом — rAF-тик
      // не должен перетирать это значение кадром таймлайна.
      if (phaseRef.current === "skip") return;
      const fadeOut = smooth(
        clamp01((tMs - T.OWL_FADE_START) / T.OWL_FADE),
      );
      // Слой совы проявляется из черноты (FADE_IN) и дальше не гаснет сам:
      // растворяется заставка ЦЕЛИКОМ — чёрная подложка, сова и надписи —
      // одним opacity корня. Видео — непрозрачный прямоугольник object-fit:
      // contain, поэтому отдельное послойное растворение оставляло интерфейс
      // приложения видимым в полосах над/под кадром (шов и «зазор» внизу)
      // задолго до конца заставки.
      els.layer.style.opacity = String(
        tMs <= T.FADE_IN ? smooth(clamp01(tMs / T.FADE_IN)) : 1,
      );
      els.root.style.opacity = String(
        tMs >= T.OWL_FADE_START ? 1 - fadeOut : 1,
      );
      // Вход надписей идёт от того же таймлайна, что и сова: пауза,
      // стоп-кадр (?introAt=) и фолбэк WebP не рассинхронят анимацию.
      if (!els.reduced && geomRef.current) {
        const g = geomRef.current;
        // Волна свечения на вспышке глаз совы и короткий блик на паузе.
        const bloom = pulse(tMs, BLOOM.t0, BLOOM.attack, BLOOM.release);
        const glintActive = tMs >= GLINT.t0 && tMs <= GLINT.t0 + GLINT.dur;
        const glintU = clamp01((tMs - GLINT.t0) / GLINT.dur);
        const glintWave = -0.15 + 1.3 * glintU;
        const glintEnv = Math.sin(Math.PI * glintU);

        // SAWAP: трекинг стягивается к финальному, луч зажигает буквы.
        const settle = easeOutCubic(
          clamp01((tMs - SWEEP.t0) / BRAND.spreadSettle),
        );
        const spread = BRAND.spread * (1 - settle);
        for (let i = 0; i < els.brand.length; i++) {
          const el = els.brand[i];
          const p = clamp01((tMs - g.ignitions[i]) / BRAND.dur);
          const op = easeOutCubic(clamp01(p / 0.42));
          const rise = easeOutBack(p, BRAND.overshoot);
          const y = (1 - rise) * BRAND.rise;
          const sc = BRAND.scale + (1 - BRAND.scale) * rise;
          const tx = (g.centers[i] - g.mid) * spread;
          el.style.opacity = String(op);
          el.style.transform = `translate3d(${tx.toFixed(2)}px, ${y.toFixed(4)}em, 0) scale(${sc.toFixed(4)})`;
          const flash = pulse(tMs, g.ignitions[i], 55, 360);
          let glint = 0;
          if (glintActive) {
            const d = glintWave - g.centersNorm[i];
            glint = GLINT.amp * Math.exp(-(d * d) / 0.02) * glintEnv;
          }
          const glow = clamp01(flash + glint + bloom * 0.55);
          const r1 = (g.fs * (0.3 + 0.75 * glow)).toFixed(1);
          const a1 = (0.28 + 0.62 * glow).toFixed(3);
          const r2 = (g.fs * 0.03).toFixed(1);
          const a2 = (0.28 + 0.5 * glow).toFixed(3);
          el.style.textShadow = `0 0 ${r1}px rgba(126,146,255,${a1}), 0 0 ${r2}px rgba(255,255,255,${a2})`;
        }

        // Луч: яркая голова проходит по слову и гаснет за правым краем.
        if (els.beam) {
          const bu = clamp01((tMs - SWEEP.t0) / SWEEP.dur);
          const bop =
            tMs < SWEEP.t0 || tMs > SWEEP.t0 + SWEEP.dur
              ? 0
              : smooth(clamp01(bu / 0.1)) *
                (1 - smooth(clamp01((bu - 0.84) / 0.16)));
          const head =
            g.headStart + (g.headEnd - g.headStart) * easeInOutSine(bu);
          const xLeft = head - g.beamW * BEAM_HEAD;
          els.beam.style.opacity = String(bop);
          els.beam.style.transform = `translate3d(${xLeft.toFixed(1)}px, -50%, 0)`;
        }

        // Линейка под названием: раскрывается из центра, светится на вспышке.
        if (els.rule) {
          const rp = clamp01((tMs - RULE.t0) / RULE.dur);
          els.rule.style.opacity = String(
            easeOutCubic(clamp01(rp / 0.25)) * (0.85 + 0.15 * bloom),
          );
          els.rule.style.transform = `translateX(-50%) scaleX(${easeOutQuart(rp).toFixed(4)})`;
          const rr = (g.fwPx * (0.02 + bloom * 0.03)).toFixed(1);
          const ra = (0.35 + bloom * 0.4).toFixed(3);
          els.rule.style.boxShadow = `0 0 ${rr}px rgba(120,146,255,${ra})`;
        }

        // Слоган: слова поднимаются из-под масок, мягко светясь на подъёме.
        for (let i = 0; i < els.words.length; i++) {
          const wrap = els.words[i];
          const inner = els.wordInners[i];
          const p = clamp01(
            (tMs - (WORDS.t0 + i * WORDS.stagger)) / WORDS.dur,
          );
          const rise = easeOutQuint(p);
          wrap.style.opacity = String(easeOutCubic(clamp01(p / 0.18)));
          inner.style.transform = `translate3d(0, ${((1 - rise) * 114).toFixed(3)}%, 0)`;
          const wflash = Math.pow(Math.sin(Math.PI * clamp01(p)), 2);
          const wglow = clamp01(bloom * 0.5 + wflash * 0.32);
          const wr = (g.wordFs * (0.26 + 0.7 * wglow)).toFixed(1);
          const wa = (0.2 + 0.55 * wglow).toFixed(3);
          inner.style.textShadow = `0 0 ${wr}px rgba(126,146,255,${wa})`;
        }
      }
      const pastDive = tMs >= T.DIVE;
      if (els.hint) els.hint.style.opacity = pastDive ? "0" : "1";
      if (pastDive) {
        els.root.style.pointerEvents = "none";
        if (!diveRef.current) {
          diveRef.current = true;
          phaseRef.current = "dive";
          setPhase("dive");
          fireExit();
        }
      }
    },
    [fireExit],
  );

  // Геометрия надписей для луча и блика: ширины букв SAWAP, их центры и
  // моменты зажигания (когда голова луча доходит до центра буквы). Считается
  // по раскладке (offsetLeft/offsetWidth не зависят от transform-анимаций)
  // после загрузки шрифта и при изменении размера кадра.
  const measure = useCallback(() => {
    const els = elsRef.current;
    const frame = els?.frame;
    if (!frame || !els.brandWrap || els.brand.length !== 5) return;
    const fwPx = frame.clientWidth;
    if (!fwPx) return;
    const fs = parseFloat(getComputedStyle(els.brandWrap).fontSize) || 0;
    if (!fs) return;
    const widths = els.brand.map((el) => el.offsetWidth || fs * 0.6);
    const gap = 0.085 * fs; // финальный gap .si-brand
    const total =
      widths.reduce((sum, w) => sum + w, 0) + gap * (widths.length - 1);
    const leftEdge = (fwPx - total) / 2;
    const centers = [];
    let x = leftEdge;
    for (let i = 0; i < widths.length; i++) {
      centers.push(x + widths[i] / 2);
      x += widths[i] + gap;
    }
    const rightEdge = leftEdge + total;
    const beamW = fwPx * 0.34;
    const headStart = leftEdge;
    const headEnd = rightEdge + fwPx * 0.05;
    const span = Math.max(1, headEnd - headStart);
    const ignitions = centers.map((c) => {
      const u = clamp01((c - headStart) / span);
      return SWEEP.t0 + SWEEP.dur * invEaseInOutSine(u) + 20;
    });
    const wordFs =
      parseFloat(getComputedStyle(els.words[0] || els.brandWrap).fontSize) ||
      fs * 0.45;
    geomRef.current = {
      fs,
      fwPx,
      widths,
      centers,
      centersNorm: centers.map((c) => (c - leftEdge) / Math.max(1, total)),
      leftEdge,
      rightEdge,
      mid: (leftEdge + rightEdge) / 2,
      beamW,
      headStart,
      headEnd,
      ignitions,
      wordFs,
    };
  }, []);

  // Видео: позиция воспроизведения (оно само останавливается на паузе/
  // буферизации/скрытии) + хвост растворения после конца ролика.
  // Фолбэк: настенные часы от старта анимированной WebP.
  const currentT = useCallback(() => {
    if (modeRef.current === "video") {
      const v = videoRef.current;
      const vt = v
        ? Math.min(Math.max(v.currentTime || 0, 0), OWL_DURATION) * 1000
        : 0;
      return (
        vt +
        (endedAtRef.current != null
          ? performance.now() - endedAtRef.current
          : 0)
      );
    }
    if (modeRef.current === "fallback") {
      return performance.now() - fallbackT0Ref.current;
    }
    return 0;
  }, []);

  const startRaf = useCallback(() => {
    if (rafRef.current != null || goneRef.current) return;
    const tick = () => {
      rafRef.current = null;
      if (goneRef.current) return;
      // Страховка: если событие ended потерялось (бывает в WebView), а
      // воспроизведение фактически дошло до конца ролика — фиксируем момент
      // окончания от часов. Иначе таймлайн замрёт на последнем кадре: слой
      // навсегда останется полупрозрачным, а stall-детектор при v.ended
      // сознательно молчит.
      if (modeRef.current === "video" && endedAtRef.current == null) {
        const v0 = videoRef.current;
        if (v0 && (v0.ended || (v0.currentTime || 0) >= OWL_DURATION - 0.05)) {
          endedAtRef.current = performance.now();
        }
      }
      // Видео «замерло» на видимом экране (ошибка декодера/пауза без
      // возобновления) — не держим кадр вечно, переходим на резервную WebP
      // с той же точки таймлайна.
      if (
        modeRef.current === "video" &&
        startedRef.current &&
        document.visibilityState !== "hidden"
      ) {
        const v = videoRef.current;
        if (v && !v.ended) {
          const vt = v.currentTime;
          const now = performance.now();
          if (stallRef.current.t !== vt || !stallRef.current.at) {
            stallRef.current.t = vt;
            stallRef.current.at = now;
          } else if (now - stallRef.current.at > 2500) {
            stallRef.current.at = 0;
            fallbackKickRef.current?.();
          }
        } else if (v) {
          stallRef.current.at = 0;
        }
      }
      const t = currentT();
      applyFrame(t);
      if (t >= TAIL_END + 80) {
        finishRef.current();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [applyFrame, currentT]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const frame = frameRef.current;
    elsRef.current = {
      root,
      layer: layerRef.current,
      frame,
      hint: hintRef.current,
      brandWrap: frame ? frame.querySelector(".si-brand") : null,
      brand: frame ? Array.from(frame.querySelectorAll(".si-brand-l")) : [],
      words: frame ? Array.from(frame.querySelectorAll(".si-word")) : [],
      wordInners: frame
        ? Array.from(frame.querySelectorAll(".si-word-i"))
        : [],
      beam: frame ? frame.querySelector(".si-beam") : null,
      rule: frame ? frame.querySelector(".si-rule") : null,
      // В стоп-кадре (?introAt=) рисуем ровно запрошенный момент таймлайна
      // даже при системном «уменьшить движение» — иначе кадр не проверить.
      reduced: frozen == null && reducedRef.current,
    };
    if (frozen != null) applyFrame(frozen);
  }, [applyFrame, frozen]);

  // Шрифт заставки (локальный Inter Tight: 800 для SAWAP, 500 для слогана)
  // греем при монтировании; после загрузки пересчитываем геометрию для луча
  // и, если это стоп-кадр, перерисовываем его уже в финальном шрифте.
  useEffect(() => {
    if (typeof document !== "undefined" && document.fonts?.load) {
      Promise.all([
        document.fonts.load('800 40px "Inter Tight"', "SAWAP"),
        document.fonts.load('500 40px "Inter Tight"', "ТВОЙ БЕСПЛАТНЫЙ АГЕНТ"),
      ])
        .then(() => {
          measure();
          const els = elsRef.current;
          if (els && frozen != null) applyFrame(frozen);
        })
        .catch(() => {});
    }
  }, [applyFrame, frozen, measure]);

  // Системная настройка «уменьшить движение»: надписи сразу в финальном
  // состоянии (CSS-правило в intro.css), без каскада, луча и перелётов.
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return void 0;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      reducedRef.current = mq.matches;
      const els = elsRef.current;
      if (!els) return;
      els.reduced = frozen == null && mq.matches;
      if (frozen != null) {
        applyFrame(frozen);
        return;
      }
      if (els.reduced) {
        for (const el of [
          ...els.brand,
          ...els.words,
          ...els.wordInners,
          els.beam,
          els.rule,
        ]) {
          if (!el) continue;
          el.style.opacity = "";
          el.style.transform = "";
          el.style.textShadow = "";
          el.style.boxShadow = "";
        }
      }
    };
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, [applyFrame, frozen]);

  // Кадр совы на начальной заставке показывается целиком (object-fit: contain,
  // 1440×2552), поэтому .si-frame повторяет его точную геометрию — надписи
  // над/под глазами привязаны к процентам кадра и никогда не заезжают на глаза
  // на любом соотношении сторон экрана.
  useLayoutEffect(() => {
    if (!branding) return;
    const root = rootRef.current;
    if (!root) return;
    const VIDEO_W = 1440;
    const VIDEO_H = 2552;
    const update = () => {
      const vw = root.clientWidth;
      const vh = root.clientHeight;
      if (!vw || !vh) return;
      const fw = Math.min(vw, (vh * VIDEO_W) / VIDEO_H);
      root.style.setProperty("--si-fw", `${fw}px`);
    };
    update();
    const ro =
      typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    ro?.observe(root);
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
    };
  }, [branding]);

  // После раскладки (и при смене размера кадра) заново меряем геометрию
  // надписей: от неё зависят маршрут луча, моменты зажигания букв и блик.
  useLayoutEffect(() => {
    if (!branding) return void 0;
    const frame = frameRef.current;
    if (!frame) return void 0;
    const remeasure = () => {
      measure();
      const els = elsRef.current;
      if (els && frozen != null) applyFrame(frozen);
    };
    remeasure();
    const ro =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(remeasure)
        : null;
    ro?.observe(frame);
    return () => ro?.disconnect();
  }, [branding, applyFrame, frozen, measure]);

  useEffect(
    () => () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      if (skipTimer.current) clearTimeout(skipTimer.current);
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    },
    [],
  );

  // Скрытие/показ WebView не должно «съедать» заставку: видео на паузе,
  // таймлайн держится; после возврата продолжаем с того же места.
  useEffect(() => {
    const onVis = () => {
      if (goneRef.current) return;
      if (document.visibilityState === "hidden") {
        hiddenAtRef.current = performance.now();
        stallRef.current.at = 0;
        if (modeRef.current === "video") {
          const v = videoRef.current;
          if (v && startedRef.current && !v.paused) {
            try {
              v.pause();
            } catch (_) {}
          }
        }
        return;
      }
      if (hiddenAtRef.current != null) {
        const delta = performance.now() - hiddenAtRef.current;
        hiddenAtRef.current = null;
        if (modeRef.current === "fallback") fallbackT0Ref.current += delta;
      }
      stallRef.current.at = 0;
      if (modeRef.current === "video" && startedRef.current) {
        const v = videoRef.current;
        if (v && v.paused && !v.ended) {
          v.play().catch(() => {
            // Возобновить видео не удалось — уходим на резервную WebP с той
            // же точки таймлайна, чтобы заставка не замерла навсегда.
            fallbackKickRef.current?.();
          });
        }
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  // Загрузка видео (или застывший кадр ?introAt=).
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return void 0;
    v.muted = true;
    v.defaultMuted = true;
    v.playsInline = true;
    try {
      v.setAttribute("playsinline", "");
      v.setAttribute("webkit-playsinline", "");
      v.setAttribute("muted", "");
    } catch (_) {}

    const ctrl = new AbortController();
    const { signal } = ctrl;
    let disposed = false;
    let fellBack = false;
    let watchdog = null;

    const clearWatchdog = () => {
      if (watchdog) {
        clearTimeout(watchdog);
        watchdog = null;
      }
    };
    const goFallback = () => {
      if (frozen != null || fellBack || disposed || goneRef.current) return;
      // Если видео уже играло (например, не удалось возобновить после
      // скрытия), резервная WebP продолжает с того же места таймлайна.
      let fromMs = null;
      if (startedRef.current) {
        const vt = Math.min(
          OWL_DURATION,
          Math.max((videoRef.current?.currentTime || 0), 0),
        );
        fromMs = vt * 1000;
      }
      fellBack = true;
      clearWatchdog();
      modeRef.current = "fallback";
      if (fromMs != null) {
        fallbackT0Ref.current = performance.now() - fromMs;
        fallbackArmedRef.current = true;
      }
      ctrl.abort();
      try {
        v.pause();
      } catch (_) {}
      try {
        v.removeAttribute("src");
        v.load();
      } catch (_) {}
      setFallbackSrc(OWL_ANIM);
    };
    fallbackKickRef.current = goFallback;
    const armWatchdog = () => {
      if (frozen != null || fellBack || disposed || startedRef.current) return;
      clearWatchdog();
      watchdog = setTimeout(() => {
        watchdog = null;
        if (disposed || goneRef.current || fellBack || startedRef.current)
          return;
        // Пока WebView скрыт, старт и так отложен — не форсируем фолбэк.
        if (document.visibilityState === "hidden") {
          armWatchdog();
          return;
        }
        goFallback();
      }, VIDEO_TIMEOUT);
    };
    const markStarted = () => {
      if (startedRef.current) return;
      startedRef.current = true;
      clearWatchdog();
      startRaf();
    };

    const onPlaying = () => {
      if (disposed || goneRef.current || fellBack) return;
      markStarted();
    };
    const onEnded = () => {
      if (disposed || goneRef.current) return;
      if (endedAtRef.current == null) endedAtRef.current = performance.now();
    };
    v.addEventListener("playing", onPlaying);
    v.addEventListener("ended", onEnded);

    const loadBlobUrl = async () => {
      const res = await fetch(OWL_MP4, { signal });
      if (!res.ok) throw new Error("http " + res.status);
      const blob = await res.blob();
      if (signal.aborted || disposed) return null;
      const url = URL.createObjectURL(blob);
      videoUrlRef.current = url;
      v.src = url;
      v.preload = "auto";
      v.load();
      return url;
    };

    if (frozen != null) {
      // Застывший кадр для проверок: без воспроизведения и без автоснятия.
      (async () => {
        try {
          if (!(await loadBlobUrl())) return;
          if (v.readyState < 2) await waitForEvent(v, "loadeddata", signal);
          if (signal.aborted || disposed) return;
          const target = Math.min(
            OWL_DURATION,
            Math.max(0, frozen / 1000),
          );
          if (Math.abs((v.currentTime || 0) - target) > 0.001) {
            v.currentTime = target;
            await new Promise((res2) => {
              let done = false;
              const fin = () => {
                if (done) return;
                done = true;
                v.removeEventListener("seeked", fin);
                res2();
              };
              v.addEventListener("seeked", fin);
              setTimeout(fin, 400);
            });
          }
          if (signal.aborted || disposed) return;
          requestAnimationFrame(() => {
            if (!disposed) applyFrame(frozen);
          });
        } catch (_) {
          // В застывшем режиме просто остаёмся на чёрном фоне.
        }
      })();
    } else {
      armWatchdog();
      (async () => {
        try {
          if (!(await loadBlobUrl())) return;
          if (v.readyState < 2) {
            await waitForEvent(v, "loadeddata", signal);
          }
          if (signal.aborted || disposed || goneRef.current) return;
          // Стартуем только при видимом WebView и реально отрисованном кадре:
          // скрытый rAF не тикает, а таймлайн не должен уйти вперёд без совы.
          while (
            document.visibilityState === "hidden" &&
            !signal.aborted &&
            !disposed &&
            !goneRef.current
          ) {
            await waitForEvent(document, "visibilitychange", signal).catch(
              () => {},
            );
          }
          await new Promise((res2) => requestAnimationFrame(() => res2()));
          if (signal.aborted || disposed || goneRef.current || fellBack)
            return;
          // Шрифт надписей должен быть готов до старта таймлайна, иначе
          // вход начнётся в подменном шрифте и на середине «перескочит».
          if (typeof document !== "undefined" && document.fonts?.load) {
            try {
              await Promise.race([
                Promise.all([
                  document.fonts.load('800 40px "Inter Tight"', "SAWAP"),
                  document.fonts.load(
                    '500 40px "Inter Tight"',
                    "ТВОЙ БЕСПЛАТНЫЙ АГЕНТ",
                  ),
                ]),
                new Promise((res2) => setTimeout(res2, 600)),
              ]);
            } catch (_) {}
            measure();
            if (signal.aborted || disposed || goneRef.current || fellBack)
              return;
          }
          await v.play();
          if (
            !startedRef.current &&
            !signal.aborted &&
            !disposed &&
            !goneRef.current &&
            !fellBack
          ) {
            markStarted();
          }
        } catch (_) {
          if (
            signal.aborted ||
            disposed ||
            goneRef.current ||
            fellBack ||
            startedRef.current
          )
            return;
          // Автовоспроизведение запрещено или видео недоступно — резервная
          // анимированная WebP (играет без media-автовоспроизведения).
          goFallback();
        }
      })();
    }

    return () => {
      disposed = true;
      clearWatchdog();
      if (fallbackKickRef.current === goFallback)
        fallbackKickRef.current = null;
      ctrl.abort();
      v.removeEventListener("playing", onPlaying);
      v.removeEventListener("ended", onEnded);
    };
  }, [frozen, startRaf, applyFrame, measure]);

  // Резервный путь: анимированная WebP в <img>. Ждём загрузку и декод первого
  // кадра, затем запускаем общий таймлайн. При сбое — до двух повторов, чтобы
  // не держать приложение под чёрным экраном.
  useEffect(() => {
    if (!fallbackSrc || frozen != null) return void 0;
    const img = imgRef.current;
    if (!img) return void 0;
    let cancelled = false;
    let retryTimer = null;
    let loadTimer = null;

    const cleanup = () => {
      img.removeEventListener("load", onLoad);
      img.removeEventListener("error", onFail);
      if (loadTimer) {
        clearTimeout(loadTimer);
        loadTimer = null;
      }
    };
    const begin = () => {
      if (cancelled || goneRef.current) return;
      if (fallbackArmedRef.current) {
        // Продолжаем таймлайн, уже переданный из видео.
        fallbackArmedRef.current = false;
      } else {
        fallbackT0Ref.current = performance.now();
      }
      startedRef.current = true;
      startRaf();
    };
    const onLoad = () => {
      cleanup();
      if (cancelled || goneRef.current) return;
      let done = false;
      const fin = () => {
        if (done) return;
        done = true;
        if (!cancelled) begin();
      };
      if (typeof img.decode === "function") {
        const race = new Promise((res2) => setTimeout(res2, 1500));
        Promise.race([img.decode().catch(() => {}), race]).then(fin, fin);
      } else {
        fin();
      }
    };
    const onFail = () => {
      cleanup();
      if (cancelled || goneRef.current) return;
      fallbackAttemptsRef.current += 1;
      if (fallbackAttemptsRef.current <= FALLBACK_RETRIES) {
        retryTimer = setTimeout(() => {
          if (!cancelled) {
            setFallbackSrc(
              `${OWL_ANIM}?r=${fallbackAttemptsRef.current}_${Date.now()}`,
            );
          }
        }, 600);
      } else {
        finishRef.current();
      }
    };
    if (img.complete && img.naturalWidth > 0) {
      onLoad();
    } else {
      img.addEventListener("load", onLoad);
      img.addEventListener("error", onFail);
      loadTimer = setTimeout(onFail, FALLBACK_TIMEOUT);
    }
    return () => {
      cancelled = true;
      cleanup();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [fallbackSrc, frozen, startRaf]);

  const handleSkip = useCallback(() => {
    if (!skippable || goneRef.current || phaseRef.current !== "idle") return;
    fireExit();
    phaseRef.current = "skip";
    setPhase("skip");
    if (frozen != null) {
      finish();
      return;
    }
    const root = rootRef.current;
    if (root) {
      root.style.transition = `opacity ${T.SKIP}ms linear`;
      root.style.opacity = "0";
    }
    if (skipTimer.current) clearTimeout(skipTimer.current);
    skipTimer.current = setTimeout(() => finish(), T.SKIP);
  }, [finish, fireExit, frozen, skippable]);

  const rootClass = [
    "intro-si",
    className,
    branding ? "intro-si--brand" : "",
    phase === "dive" ? "intro-si--dive" : "",
    phase === "skip" ? "intro-si--skip" : "",
    frozen != null ? "intro-si--frozen" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div ref={rootRef} className={rootClass} onPointerDown={handleSkip}>
      <div ref={layerRef} className="si-layer">
        <video
          ref={videoRef}
          className={
            "si-media si-video" + (fallbackSrc ? " si-video--off" : "")
          }
          muted
          playsInline
          preload="auto"
          controls={false}
          disablePictureInPicture
          aria-hidden="true"
          tabIndex={-1}
        />
        {fallbackSrc ? (
          <img
            ref={imgRef}
            className="si-media si-fallback"
            src={fallbackSrc}
            alt=""
            aria-hidden="true"
            draggable={false}
          />
        ) : null}
      </div>
      {branding ? (
        <div ref={frameRef} className="si-frame">
          <div className="si-brand" aria-label="SAWAP">
            {["S", "A", "W", "A", "P"].map((ch, i) => (
              <span key={i} className="si-brand-l" aria-hidden="true">
                {ch}
              </span>
            ))}
          </div>
          <span className="si-beam" aria-hidden="true" />
          <span className="si-rule" aria-hidden="true" />
          <div className="si-tagline" aria-label="ТВОЙ БЕСПЛАТНЫЙ АГЕНТ">
            {["ТВОЙ", "БЕСПЛАТНЫЙ", "АГЕНТ"].map((word, i) => (
              <span key={i} className="si-word" aria-hidden="true">
                <span className="si-word-i">{word}</span>
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {hint ? (
        <div ref={hintRef} className="si-hint">
          нажми, чтобы пропустить
        </div>
      ) : null}
    </div>
  );
}
