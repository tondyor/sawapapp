import React, {
  useEffect,
  useRef,
  useState,
  useCallback,
  useLayoutEffect,
} from "react";
import "../intro.css";
// Таймлайн заставки (отсчет от готовности первого кадра, img.decode):
//  0..FADE_IN         фон проявляется из темноты;
//  0..DIVE            подсказка «нажми, чтобы пропустить» видна целиком;
//  DIVE (1.95 с)      подсказка исчезает мгновенно, без угасания;
//  END (2.0 с)        весь интерфейс приложения появляется: снимается черная
//                     подложка, заставка перестает ловить нажатия;
//  OWL_FADE_START     анимация, оставшаяся поверх интерфейса, начинает плавно
//                     растворяться (2.3 с) и полностью исчезает через
//                     OWL_FADE мс (3.5 с), после чего заставка снимается.
// Сама анимация — 60 WebP-кадров (public/intro), снятые из видео 30 fps с
// удалением каждого третьего кадра: кадр в момент t = floor(t / 1000 * 20),
// играет 0..3 с, дальше держится последний.
const T = {
  END: 2e3,
  // Подсказка «нажми, чтобы пропустить» исчезает мгновенно (без угасания)
  // на 1.95 с — за 50 мс до появления интерфейса. С этого же момента
  // заставка перестает ловить нажатия (класс .intro-si--dive).
  DIVE: 1.95e3,
  SKIP: 180,
  FADE_IN: 450,
  OWL_FADE_START: 2.3e3,
  OWL_FADE: 1.2e3,
};
// Анимация заставки: 60 WebP-кадров (public/intro/frame_0001..0060) — каждый
// третий кадр исходного видео 30 fps удалён для веса, поэтому кадр для момента
// t: floor(t/1000*20) (20 fps, те же 3 с), последний держится после конца.
const INTRO_FRAMES = 60;
const INTRO_FPS = 20;
const frameSrc = (n) =>
  `/intro/frame_${String(n).padStart(4, "0")}.webp`;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (x) => {
  const u = clamp01(x);
  return u * u * (3 - 2 * u);
};
function bezier(p1x, p1y, p2x, p2y) {
  const cx = 3 * p1x;
  const bx = 3 * (p2x - p1x) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * p1y;
  const by = 3 * (p2y - p1y) - cy;
  const ay = 1 - cy - by;
  const sx = (t) => ((ax * t + bx) * t + cx) * t;
  const sy = (t) => ((ay * t + by) * t + cy) * t;
  const dx = (t) => (3 * ax * t + 2 * bx) * t + cx;
  return (x) => {
    const u = clamp01(x);
    let t = u;
    for (let i = 0; i < 8; i++) {
      const e = sx(t) - u;
      if (Math.abs(e) < 1e-4) break;
      const d = dx(t);
      if (Math.abs(d) < 1e-6) break;
      t -= e / d;
    }
    return sy(t);
  };
}
const EASE = bezier(0.25, 0.1, 0.25, 1);
export default function Intro({ onGone, onExit }) {
  const params = React.useMemo(
    () => new URLSearchParams(window.location.search),
    [],
  );
  const frozen = (() => {
    const raw = params.get("introAt");
    if (raw == null || raw === "" || Number.isNaN(+raw)) return null;
    return Math.max(0, +raw);
  })();
  const [phase, setPhase] = useState(() =>
    frozen != null && frozen >= T.DIVE ? "dive" : "idle",
  );
  // Битмап фона готов (img.decode()): таймлайн стартует только после него,
  // иначе проявление уйдет в пустой слой и сова «вспыхнет» по приходе файла.
  const [bgReady, setBgReady] = useState(false);
  const goneRef = useRef(false);
  const exitFiredRef = useRef(false);
  const skipTimer = useRef(null);
  const t0Ref = useRef(0);
  const skipAtRef = useRef(null);
  const rootRef = useRef(null);
  const bgImgRef = useRef(null);
  const elsRef = useRef(null);
  const frameIdxRef = useRef(-1);
  // Конец всей жизни заставки: растворение совы завершено.
  const tailEnd = T.OWL_FADE_START + T.OWL_FADE;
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
  // Ждем decode() первого кадра анимации, чтобы таймлайн стартовал по
  // готовому битмапу; остальные 89 кадров догружаются в фоне и подхватываются
  // по мере готовности (если кадр не успел — держится предыдущий).
  // Страховка 1.2 с: даже если файл не пришел, приложение не блокируем.
  // В застывшем режиме кадра (?introAt=) ожидание не нужно.
  useEffect(() => {
    if (frozen != null) {
      setBgReady(true);
      return void 0;
    }
    let cancelled = false;
    let started = false;
    const go = () => {
      if (!cancelled && !started) {
        started = true;
        setBgReady(true);
      }
    };
    const fallback = setTimeout(go, 1200);
    const frames = [];
    for (let n = 1; n <= INTRO_FRAMES; n++) {
      const im = new Image();
      im.src = frameSrc(n);
      frames.push(im);
    }
    const first = frames[0];
    if (first && typeof first.decode === "function") {
      first.decode().then(go, go);
    } else {
      go();
    }
    return () => {
      cancelled = true;
      clearTimeout(fallback);
    };
  }, [frozen]);
  useEffect(() => {
    if (frozen != null || !bgReady) return void 0;
    // Снимаем заставку после растворения совы (+ кадр запаса на последний rAF).
    const t = setTimeout(() => finishRef.current(), tailEnd + 60);
    return () => clearTimeout(t);
  }, [frozen, bgReady, tailEnd]);
  useEffect(() => {
    if (frozen != null || !bgReady) return void 0;
    const t = setTimeout(() => {
      if (skipAtRef.current != null) return;
      setPhase("dive");
      fireExit();
    }, T.DIVE);
    return () => clearTimeout(t);
  }, [frozen, bgReady, fireExit]);
  useEffect(
    () => () => {
      if (skipTimer.current) clearTimeout(skipTimer.current);
    },
    [],
  );
  const applyFrame = useCallback((tMs) => {
    const els = elsRef.current;
    if (!els) return;
    // Кадр анимации по времени: 30 fps, после конца держится последний.
    // Если кадр ещё не догрузился, <img> оставляет предыдущий.
    const frameIdx = Math.min(
      INTRO_FRAMES - 1,
      Math.max(0, Math.floor((tMs / 1000) * INTRO_FPS)),
    );
    if (frameIdx !== frameIdxRef.current) {
      frameIdxRef.current = frameIdx;
      els.bg.src = frameSrc(frameIdx + 1);
    }
    const skipAt = skipAtRef.current;
    if (skipAt != null) {
      els.root.style.opacity = String(1 - clamp01((tMs - skipAt) / T.SKIP));
      return;
    }
    // После END интерфейс уже показан: черная подложка снята, нажатия
    // проходят сквозь заставку, а поверх видна только сова.
    if (tMs >= T.END) {
      els.root.style.background = "transparent";
      els.root.style.pointerEvents = "none";
    }
    // Слой анимации: проявляется из темноты за FADE_IN мс, держится до
    // OWL_FADE_START, затем плавно растворяется за OWL_FADE к 3.5 с.
    const bgO =
      tMs <= T.FADE_IN
        ? smooth(clamp01(tMs / T.FADE_IN))
        : tMs >= T.OWL_FADE_START
          ? 1 - smooth(clamp01((tMs - T.OWL_FADE_START) / T.OWL_FADE))
          : 1;
    els.bg.style.opacity = String(bgO);
    if (tMs >= T.END) {
      els.hint.style.opacity = "0";
      return;
    }
    if (tMs >= T.DIVE) {
      // Подсказка исчезает мгновенно, без угасания: с DIVE до END её нет.
      els.hint.style.opacity = "0";
      return;
    }
    // Подсказка видна сразу и целиком с первого кадра.
    els.hint.style.opacity = "1";
  }, []);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    elsRef.current = {
      root,
      bg: root.querySelector(".si-bg"),
      hint: root.querySelector(".si-hint"),
    };
    applyFrame(frozen != null ? frozen : 0);
  }, [applyFrame, frozen]);
  useEffect(() => {
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        applyFrame(frozen != null ? frozen : 0);
      });
    }
  }, [applyFrame, frozen]);
  useEffect(() => {
    if (frozen != null || !bgReady) return void 0;
    let raf;
    t0Ref.current = performance.now();
    const tick = () => {
      const t = performance.now() - t0Ref.current;
      applyFrame(t);
      if (t < tailEnd + 150) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [frozen, bgReady, applyFrame]);
  const handleSkip = useCallback(() => {
    if (goneRef.current || phase !== "idle") return;
    setPhase("skip");
    fireExit();
    if (frozen != null) {
      finish();
      return;
    }
    skipAtRef.current = performance.now() - t0Ref.current;
    if (skipTimer.current) return;
    skipTimer.current = setTimeout(() => finish(), T.SKIP);
  }, [phase, finish, frozen, fireExit]);
  const rootClass = [
    "intro-si",
    phase === "dive" ? "intro-si--dive" : "",
    phase === "skip" ? "intro-si--skip" : "",
    frozen != null ? "intro-si--frozen" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div ref={rootRef} className={rootClass} onPointerDown={handleSkip}>
      <img
        ref={bgImgRef}
        className="si-bg"
        alt=""
        aria-hidden="true"
        draggable={false}
      />
      <div className="si-hint">нажми, чтобы пропустить</div>
    </div>
  );
}
