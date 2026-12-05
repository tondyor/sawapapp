import React, {
  useEffect,
  useRef,
  useState,
  useCallback,
  useLayoutEffect,
} from "react";
import "../intro.css";
// Общая длительность заставки 2.8 с: появление (rise) без изменений,
// hold короче, dive — те же 0.5 с фейд-аута перед передачей в чат.
// FADE — проявление из черного в начале и растворение в темноте в конце.
const T = { END: 2.8e3, DIVE: 2.3e3, SKIP: 180, FADE: 300 };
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
const RISE = bezier(0.22, 1, 0.36, 1);
const EASE = bezier(0.25, 0.1, 0.25, 1);
export default function Intro({ onDone, onExit }) {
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
  const doneRef = useRef(false);
  const exitFiredRef = useRef(false);
  const skipTimer = useRef(null);
  const t0Ref = useRef(0);
  const skipAtRef = useRef(null);
  const rootRef = useRef(null);
  const elsRef = useRef(null);
  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone();
  }, [onDone]);
  const finishRef = useRef(finish);
  useEffect(() => {
    finishRef.current = finish;
  }, [finish]);
  const fireExit = useCallback(() => {
    if (exitFiredRef.current) return;
    exitFiredRef.current = true;
    if (onExit) onExit();
  }, [onExit]);
  useEffect(() => {
    if (frozen != null) return void 0;
    const t = setTimeout(() => finishRef.current(), T.END);
    return () => clearTimeout(t);
  }, [frozen]);
  useEffect(() => {
    if (frozen != null) return void 0;
    const t = setTimeout(() => {
      if (skipAtRef.current != null) return;
      setPhase("dive");
      fireExit();
    }, T.DIVE);
    return () => clearTimeout(t);
  }, [frozen, fireExit]);
  useEffect(
    () => () => {
      if (skipTimer.current) clearTimeout(skipTimer.current);
    },
    [],
  );
  const applyFrame = useCallback((tMs) => {
    const els = elsRef.current;
    if (!els) return;
    const skipAt = skipAtRef.current;
    if (skipAt != null) {
      els.root.style.opacity = String(1 - clamp01((tMs - skipAt) / T.SKIP));
      return;
    }
    // Фон-изображение: сквозь черный экран проявляется за первые FADE мс
    // и в него же растворяется за последние FADE мс анимации.
    const bgO =
      tMs <= T.FADE
        ? smooth(clamp01(tMs / T.FADE))
        : tMs >= T.END - T.FADE
          ? 1 - smooth(clamp01((tMs - (T.END - T.FADE)) / T.FADE))
          : 1;
    els.bg.style.opacity = String(bgO);
    if (tMs >= T.DIVE) {
      const p = clamp01((tMs - T.DIVE) / (T.END - T.DIVE));
      const dim = String(1 - clamp01(p / 0.15));
      if (els.tag) els.tag.style.opacity = dim;
      els.hint.style.opacity = dim;
      els.word.style.opacity = String(1 - smooth((p - 0.5) / 0.5));
      els.word.style.transform = `scale(${(1 + 25 * p * p).toFixed(3)})`;
      els.halo.style.opacity = String(
        p < 0.4 ? smooth(p / 0.4) : 1 - smooth((p - 0.4) / 0.6),
      );
      els.halo.style.transform = `scale(${(0.2 + 15.8 * (1 - (1 - p) * (1 - p))).toFixed(3)})`;
      return;
    }
    const rise = RISE((tMs - 120) / 560);
    els.word.style.opacity = String(rise);
    els.word.style.transform = `translate3d(0, ${(14 * (1 - rise)).toFixed(2)}px, 0)`;
    const tagP = RISE((tMs - 280) / 560);
    if (els.tag) {
      els.tag.style.opacity = String(tagP);
      els.tag.style.transform = `translate3d(0, ${(14 * (1 - tagP)).toFixed(2)}px, 0)`;
    }
    els.hint.style.opacity = String(EASE((tMs - 1100) / 420));
  }, []);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    elsRef.current = {
      root,
      bg: root.querySelector(".si-bg"),
      word: root.querySelector(".si-word"),
      tag: root.querySelector(".si-tag"),
      hint: root.querySelector(".si-hint"),
      halo: root.querySelector(".si-halo"),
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
    if (frozen != null) return void 0;
    let raf;
    t0Ref.current = performance.now();
    const tick = () => {
      const t = performance.now() - t0Ref.current;
      applyFrame(t);
      if (t < T.END + 150) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [frozen, applyFrame]);
  const handleSkip = useCallback(() => {
    if (doneRef.current || phase !== "idle") return;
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
      <div className="si-bg" aria-hidden="true" />
      <div className="si-anchor">
        <h1 className="si-word">SAWAP</h1>
      </div>


      <div className="si-hint">нажми, чтобы пропустить</div>

      <div className="si-halo" aria-hidden="true" />
    </div>
  );
}
