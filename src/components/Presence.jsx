import React, { useId } from "react";

// Ядро — единственная «сущность» интерфейса. Оно живёт в каждом ответе
// и в каждом состоянии хода, поэтому движение одно и то же, а меняется
// только состояние: подключаюсь -> думаю -> работаю с инструментом ->
// пишу -> готово / задержка / ошибка. Никаких отдельных фоновых эффектов:
// аура вокруг ленты — это его увеличенное дыхание.
export const CORE_COLOR = {
  idle: "#7C8CF8",
  connecting: "#98A1B8",
  thinking: "#7C8CF8",
  tool: "#34D399",
  writing: "#8FA0FF",
  delay: "#F5B34C",
  error: "#FF6B7A",
  done: "#34D399",
  stopped: "#8B93A8",
};

export function PresenceCore({ state = "idle", size = 40, className = "" }) {
  // id градиента уникален для каждого экземпляра: в ленте десятки ядер.
  const gid = "core-" + useId().replace(/[:]/g, "");
  const color = CORE_COLOR[state] ?? CORE_COLOR.idle;
  return (
    <span
      className={"core core--" + state + (className ? " " + className : "")}
      style={{ width: size, height: size, "--core-color": color }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 48 48" width={size} height={size} fill="none">
        <defs>
          <radialGradient id={gid} cx="50%" cy="45%" r="60%">
            <stop offset="0" stopColor="#ffffff" stopOpacity="0.9" />
            <stop offset="0.34" stopColor={color} stopOpacity="0.9" />
            <stop offset="1" stopColor={color} stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle
          className="core-halo"
          cx="24"
          cy="24"
          r="21"
          fill={`url(#${gid})`}
          opacity="0.4"
        />
        <circle className="core-ring" cx="24" cy="24" r="21.4" />
        <circle className="core-arc" cx="24" cy="24" r="16.6" />
        <circle className="core-dot" cx="24" cy="24" r="7.4" fill={`url(#${gid})`} />
        {state === "done" && (
          <path className="core-check" d="M16.6 24.7l4.9 4.9 9.9-10.4" />
        )}      </svg>
    </span>
  );
}
