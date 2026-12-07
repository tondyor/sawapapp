import React, {
  useEffect,
  useRef,
  useState,
  useCallback,
  useLayoutEffect,
} from "react";
import "../intro.css";
// Таймлайн заставки (отсчет от готовности картинки, img.decode):
//  0..FADE_IN         фон проявляется из темноты;
//  DIVE..END          финальная хореография (подсказка гаснет, вспышка);
//  END                интерфейс освобождается: снимается черная подложка,
//                     заставка перестает ловить нажатия;
//  END+HOLD..конец    сова, оставшаяся поверх интерфейса, плавно
//                     растворяется за OWL_FADE, затем заставка снимается.
const T = {
  END: 2.5e3,
  DIVE: 2e3,
  SKIP: 180,
  FADE_IN: 450,
  HOLD: 500,
  OWL_FADE: 500,
};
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
  // Конец всей жизни заставки: основная хореография + пауза + растворение.
  const tailEnd = T.END + T.HOLD + T.OWL_FADE;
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
  // Ждем decode() фоновой картинки, чтобы проявление шло по готовому битмапу.
  // Страховка 1.2 с: даже если файл не пришел, приложение не блокируем.
  // В застывшем режиме кадра (?introAt=) ожидание не нужно.
  useEffect(() => {
    if (frozen != null) {
      setBgReady(true);
      return void 0;
    }
    let cancelled = false;
    const go = () => {
      if (!cancelled) setBgReady(true);
    };
    const fallback = setTimeout(go, 1200);
    const img = bgImgRef.current;
    if (img && typeof img.decode === "function") {
      img.decode().then(go, go);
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
    // Фон-изображение: проявляется из темноты за FADE_IN мс, держится всю
    // основную анимацию, затем (с END+HOLD) плавно растворяется за OWL_FADE.
    const tailStart = T.END + T.HOLD;
    const bgO =
      tMs <= T.FADE_IN
        ? smooth(clamp01(tMs / T.FADE_IN))
        : tMs >= tailStart
          ? 1 - smooth(clamp01((tMs - tailStart) / T.OWL_FADE))
          : 1;
    els.bg.style.opacity = String(bgO);
    if (tMs >= T.END) {
      els.hint.style.opacity = "0";
      els.halo.style.opacity = "0";
      return;
    }
    if (tMs >= T.DIVE) {
      const p = clamp01((tMs - T.DIVE) / (T.END - T.DIVE));
      els.hint.style.opacity = String(1 - clamp01(p / 0.15));
      els.halo.style.opacity = String(
        p < 0.4 ? smooth(p / 0.4) : 1 - smooth((p - 0.4) / 0.6),
      );
      els.halo.style.transform = `scale(${(0.2 + 15.8 * (1 - (1 - p) * (1 - p))).toFixed(3)})`;
      return;
    }
    // Подсказка появляется вдвое быстрее: старт 550 мс, фейд 210 мс.
    els.hint.style.opacity = String(EASE((tMs - 550) / 210));
  }, []);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    elsRef.current = {
      root,
      bg: root.querySelector(".si-bg"),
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
        src="/bu.webp"
        alt=""
        aria-hidden="true"
        draggable={false}
      />
      <div className="si-hint">нажми, чтобы пропустить</div>

      <div className="si-halo" aria-hidden="true" />
    </div>
  );
}
