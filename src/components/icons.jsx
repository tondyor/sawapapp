import React from "react";

// Логотип SAWAP (фирменный знак владельца): монограмма-X из двух
// перекрещивающихся лент с линзой в центре и акцентными штрихами
// на противоположных концах. Воспроизведён векторно по макету.
export function LogoMark({ size = 92, color = "#fff" }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      fill="none"
      aria-hidden="true"
    >
      <g fill={color}>
        {/* Лента 1: развилка сверху-слева → крест → остриё снизу-справа */}
        <path d="M112 152 L226 368 C330 470 430 505 520 522 L700 540 L846 912 L752 866 L608 552 L470 538 C372 522 296 468 240 394 L96 296 Z" />
        {/* Лента 2: остриё снизу-слева → изгиб → длинное прямое плечо вверх-вправо */}
        <path d="M150 790 L196 598 L706 526 L862 128 L782 152 L664 548 L214 646 Z" />
        {/* Акцентные штрихи на концах (в макете — чёрные, здесь в цвет знака) */}
        <path d="M38 272 L122 276 L120 300 L36 296 Z" />
        <path d="M826 924 L930 930 L928 946 L824 940 Z" />
      </g>
    </svg>
  );
}

export function Logo({ size = 30 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id="lg-logo"
          x1="6"
          y1="4"
          x2="42"
          y2="44"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#8B9BFF" />
          <stop offset="0.55" stopColor="#5F6DF6" />
          <stop offset="1" stopColor="#3D2ED6" />
        </linearGradient>
      </defs>
      <path
        d="M24 4C12.7 4 4 11.9 4 21.8c0 5.7 2.9 10.8 7.5 14.1-.3 2.6-1.3 5.4-3.4 7.4 3.9-.2 7.4-1.6 10-3.4 1.9.5 3.9.7 5.9.7 11.3 0 20-7.9 20-17.8S35.3 4 24 4z"
        fill="url(#lg-logo)"
      />
      <circle cx="16.5" cy="22" r="2.6" fill="#0A0D18" opacity="0.85" />
      <circle cx="24" cy="22" r="2.6" fill="#0A0D18" opacity="0.85" />
      <circle cx="31.5" cy="22" r="2.6" fill="#0A0D18" opacity="0.85" />
    </svg>
  );
}
function Emblem({ idp, c1, c2, children, size = 44 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id={`${idp}-g`}
          x1="8"
          y1="6"
          x2="40"
          y2="44"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor={c1} />
          <stop offset="1" stopColor={c2} />
        </linearGradient>
      </defs>
      <circle cx="24" cy="24" r="21" fill={`url(#${idp}-g)`} opacity="0.16" />
      <circle
        cx="24"
        cy="24"
        r="21"
        stroke={`url(#${idp}-g)`}
        strokeOpacity="0.35"
        strokeWidth="1.4"
      />
      {children}
    </svg>
  );
}
export function AgentIcon({
  agentId,
  color = "#7C8CF8",
  size = 44,
  idp = "a",
}) {
  const c = color;
  const c2 = "#FFFFFF";
  if (agentId === "chat") {
    return (
      <Emblem idp={idp} c1={c} c2={c2} size={size}>
        <path
          d="M16 15.5h16a4.5 4.5 0 014.5 4.5v7a4.5 4.5 0 01-4.5 4.5h-6.2l-5.1 4.2a.8.8 0 01-1.3-.62V31.5H16A4.5 4.5 0 0111.5 27v-7a4.5 4.5 0 014.5-4.5z"
          fill={`url(#${idp}-g)`}
        />
        <circle cx="19.5" cy="23.5" r="1.7" fill="#0B0F1A" />
        <circle cx="24" cy="23.5" r="1.7" fill="#0B0F1A" />
        <circle cx="28.5" cy="23.5" r="1.7" fill="#0B0F1A" />
      </Emblem>
    );
  }
  if (agentId === "lawyer") {
    return (
      <Emblem idp={idp} c1={c} c2={c2} size={size}>
        <path
          d="M24 10v26"
          stroke={`url(#${idp}-g)`}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <path
          d="M11 15h26"
          stroke={`url(#${idp}-g)`}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <circle cx="24" cy="10" r="2.4" fill={`url(#${idp}-g)`} />
        <path
          d="M11 15l-4.4 9.2a4.8 4.8 0 008.8 0L11 15z"
          fill={`url(#${idp}-g)`}
          opacity="0.9"
        />
        <path
          d="M37 15l-4.4 9.2a4.8 4.8 0 008.8 0L37 15z"
          fill={`url(#${idp}-g)`}
          opacity="0.9"
        />
        <path
          d="M18.5 37.5h11"
          stroke={`url(#${idp}-g)`}
          strokeWidth="2.6"
          strokeLinecap="round"
        />
      </Emblem>
    );
  }
  if (agentId === "marketer") {
    return (
      <Emblem idp={idp} c1={c} c2={c2} size={size}>
        <path
          d="M14 36V27"
          stroke={`url(#${idp}-g)`}
          strokeWidth="3.4"
          strokeLinecap="round"
        />
        <path
          d="M22 36v-13"
          stroke={`url(#${idp}-g)`}
          strokeWidth="3.4"
          strokeLinecap="round"
        />
        <path
          d="M30 36V18"
          stroke={`url(#${idp}-g)`}
          strokeWidth="3.4"
          strokeLinecap="round"
        />
        <path
          d="M12 20l8-6 6 4 10-9"
          stroke={`url(#${idp}-g)`}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.85"
        />
        <path
          d="M31 9h5v5"
          stroke={`url(#${idp}-g)`}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.85"
        />
      </Emblem>
    );
  }
  if (agentId === "designer") {
    return (
      <Emblem idp={idp} c1={c} c2={c2} size={size}>
        <path
          d="M24 9l12.5 9.8L24 39 11.5 18.8 24 9z"
          fill={`url(#${idp}-g)`}
          opacity="0.92"
        />
        <circle cx="24" cy="24" r="4.6" fill="#0B0F1A" opacity="0.9" />
        <path
          d="M24 19.4v9.2M19.4 24h9.2"
          stroke="#0B0F1A"
          strokeWidth="1.4"
          opacity="0.6"
        />
        <path
          d="M11.5 18.8L6 14m30.5 4.8L42 14"
          stroke={`url(#${idp}-g)`}
          strokeWidth="1.6"
          strokeLinecap="round"
          opacity="0.8"
        />
      </Emblem>
    );
  }
  return (
    <Emblem idp={idp} c1={c} c2={c2} size={size}>
      <path
        d="M33.5 11.5c-7.5.6-13.6 4-16.6 9.3-2.2 4-2.5 8.6-1.2 13.2l-3.2 3.5 2.6 2.4 3.2-3.5c4.6.6 9.1-.4 12.6-3.2 4.6-3.7 6.6-9.9 6.3-17.9a3.4 3.4 0 00-3.7-3.8z"
        fill={`url(#${idp}-g)`}
        opacity="0.92"
      />
      <path
        d="M14.5 34.5c4-8 10-13.5 17-16.5"
        stroke="#0B0F1A"
        strokeWidth="1.6"
        strokeLinecap="round"
        opacity="0.55"
      />
    </Emblem>
  );
}
export function IconSend({ color = "currentColor", size = 22 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M3.4 11.05L20.2 4.1c.8-.33 1.6.47 1.28 1.28l-6.96 16.8c-.35.85-1.6.78-1.86-.1l-2-6.87a1 1 0 00-.69-.69l-6.86-2c-.88-.26-.95-1.5-.11-1.86z"
        fill={color}
      />
    </svg>
  );
}
export function IconPlus({ size = 20 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M12 5v14M5 12h14"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
  );
}
export function IconChevron({ size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M8 10l4 4 4-4"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
const STARS = Array.from({ length: 46 }, (_, i) => {
  const x = ((i * 137.508) % 100).toFixed(2);
  const y = ((i * 61.803) % 100).toFixed(2);
  const r = (0.5 + ((i * 7) % 10) / 12).toFixed(2);
  const o = (0.12 + ((i * 13) % 10) / 22).toFixed(2);
  return { x, y, r, o };
});
export function Background() {
  return (
    <svg
      className="bg-svg"
      viewBox="0 0 100 100"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="bg-orb1" cx="0.5" cy="0.5" r="0.5">
          <stop stopColor="#4D5BF5" stopOpacity="0.5" />
          <stop offset="1" stopColor="#4D5BF5" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="bg-orb2" cx="0.5" cy="0.5" r="0.5">
          <stop stopColor="#8A3FF0" stopOpacity="0.36" />
          <stop offset="1" stopColor="#8A3FF0" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="bg-orb3" cx="0.5" cy="0.5" r="0.5">
          <stop stopColor="#1E9E8A" stopOpacity="0.22" />
          <stop offset="1" stopColor="#1E9E8A" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="100" height="100" fill="#070A12" />
      <ellipse cx="18" cy="8" rx="42" ry="30" fill="url(#bg-orb1)" />
      <ellipse cx="92" cy="26" rx="40" ry="32" fill="url(#bg-orb2)" />
      <ellipse cx="70" cy="98" rx="46" ry="30" fill="url(#bg-orb3)" />
      {STARS.map((s, i) => (
        <circle
          key={i}
          cx={s.x}
          cy={s.y}
          r={s.r * 0.14}
          fill="#DDE4FF"
          opacity={s.o}
        />
      ))}
    </svg>
  );
}
// Пара одинаковых кнопок композера: «S» (выбор модели) и «+» (вложения).
// Один viewBox, один размер 20px и одинаковый штрих 2 — кнопки выглядят
// идентично, в отличие от текстовых глифов (у «S» и «+» разная высота
// чернил в шрифте).
export function IconPlusGlyph({ size = 20, color = "currentColor" }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M12 3.5V20.5M3.5 12H20.5"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconSawapS({ size = 20, color = "currentColor" }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M18.5 6.3C18.5 4.4 15.9 3.2 12.6 3.2C9.1 3.2 6.4 5 6.4 7.7C6.4 10.5 9.5 11.3 12.3 11.9C15.1 12.5 18.2 13.3 18.2 16.1C18.2 18.9 15.5 20.6 12.1 20.6C8.9 20.6 6.3 19.1 6.3 17"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function TypingDots({ color = "#8B93FF" }) {
  return (
    <svg
      width="44"
      height="18"
      viewBox="0 0 44 18"
      fill="none"
      aria-hidden="true"
    >
      <circle className="dot dot1" cx="8" cy="9" r="3.2" fill={color} />
      <circle className="dot dot2" cx="22" cy="9" r="3.2" fill={color} />
      <circle className="dot dot3" cx="36" cy="9" r="3.2" fill={color} />
    </svg>
  );
}
export function IconCopy({ color = "currentColor", size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <rect
        x="9"
        y="9"
        width="12"
        height="12"
        rx="2"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M5 15V5a2 2 0 012-2h10"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
export function IconPencil({ color = "currentColor", size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M12 20h9"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4 12.5-12.5z"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
export function IconRefresh({ color = "currentColor", size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M21 4v6h-6"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3 20v-6h6"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M21 10a9 9 0 00-15-5.7L3 7M3 14a9 9 0 0015 5.7L21 17"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
export function IconFork({ color = "currentColor", size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="6" cy="4.5" r="2.1" stroke={color} strokeWidth="2" />
      <circle cx="6" cy="19.5" r="2.1" stroke={color} strokeWidth="2" />
      <circle cx="18" cy="9" r="2.1" stroke={color} strokeWidth="2" />
      <path
        d="M6 6.6v10.8"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M6.5 11.5c3.5 0 6-.5 9.2-2.2"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
export function IconClip({ color = "currentColor", size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M21 12.5l-8.5 8.5a6 6 0 01-8.5-8.5l9-9a4 4 0 015.7 5.7l-9 9a2 2 0 01-2.9-2.8l8-8"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
export function IconFile({ color = "currentColor", size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M14 2H7a2 2 0 00-2 2v16a2 2 0 002 2h10a2 2 0 002-2V7l-5-5z"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M14 2v5h5"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
export function IconX({ color = "currentColor", size = 14 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M18 6L6 18M6 6l12 12"
        stroke={color}
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
