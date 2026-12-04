import React, {
  useEffect,
  useRef,
  useState,
  useCallback,
  useLayoutEffect,
} from "react";
import "../intro.css";
const T = { END: 6e3, DIVE: 5500, SKIP: 180 };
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
  const factsRef = useRef(null);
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
    if (tMs >= T.DIVE) {
      const p = clamp01((tMs - T.DIVE) / (T.END - T.DIVE));
      els.root.style.opacity = String(1 - smooth((p - 0.08) / 0.92));
      const dim = String(1 - clamp01(p / 0.15));
      els.tag.style.opacity = dim;
      els.facts.style.opacity = dim;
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
    els.tag.style.opacity = String(tagP);
    els.tag.style.transform = `translate3d(0, ${(14 * (1 - tagP)).toFixed(2)}px, 0)`;
    els.facts.style.opacity = String(EASE((tMs - 420) / 420));
    els.hint.style.opacity = String(EASE((tMs - 1100) / 420));
  }, []);
  // УТП автоматически масштабируются: базовый кегль 39.6px (10% меньше
  // названия) сжимается ровно до того момента, когда каждая из трёх
  // строк помещается в одну строку без переноса.
  const fitFacts = useCallback(() => {
    const facts = factsRef.current;
    if (!facts) return;
    const items = facts.querySelectorAll(".si-fact");
    if (!items.length) return;
    const base = 39.6;
    facts.style.fontSize = base + "px";
    const available = facts.clientWidth;
    let widest = 0;
    items.forEach((el) => {
      widest = Math.max(widest, el.scrollWidth);
    });
    if (widest > available && widest > 0) {
      const scale = available / widest;
      facts.style.fontSize =
        (Math.floor(base * scale * 10) / 10).toFixed(1) + "px";
    }
  }, []);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    elsRef.current = {
      root,
      word: root.querySelector(".si-word"),
      tag: root.querySelector(".si-tag"),
      facts: root.querySelector(".si-facts"),
      hint: root.querySelector(".si-hint"),
      halo: root.querySelector(".si-halo"),
    };
    fitFacts();
    applyFrame(frozen != null ? frozen : 0);
  }, [applyFrame, frozen, fitFacts]);
  useEffect(() => {
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        fitFacts();
        applyFrame(frozen != null ? frozen : 0);
      });
    }
  }, [applyFrame, frozen, fitFacts]);
  useEffect(() => {
    window.addEventListener("resize", fitFacts);
    return () => window.removeEventListener("resize", fitFacts);
  }, [fitFacts]);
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
      <div className="si-anchor">
        <h1 className="si-word">SAWAP</h1>
        <p className="si-tag">Команда ИИ-агентов в чате</p>
        <div className="si-facts" ref={factsRef}>
          <span className="si-fact">Бесплатно</span>
          <span className="si-fact">Без регистрации</span>
          <span className="si-fact">Без VPN</span>
        </div>
      </div>


      <div className="si-hint">нажми, чтобы пропустить</div>

      <div className="si-halo" aria-hidden="true" />
    </div>
  );
}
