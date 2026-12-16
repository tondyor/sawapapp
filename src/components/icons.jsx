import React from "react";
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
// Значок «новое письмо» (лист с карандашом) для кнопки нового чата.
export function IconCompose({ size = 18 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4Z"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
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
// Галочка «готово»: подтверждение копирования и завершённый шаг.
export function IconCheck({ color = "currentColor", size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M4.5 12.6l4.9 4.9L19.5 6.9"
        stroke={color}
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
// Стрелка вниз: «новый текст» и возврат к концу ленты.
export function IconArrowDown({ color = "currentColor", size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M12 4.5v15M5.8 13.4L12 19.6l6.2-6.2"
        stroke={color}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
// Четырёхлучевая искра: значок размышлений.
export function IconSpark({ color = "currentColor", size = 14 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M12 3.2c.5 4.6 1.9 6.1 6.5 6.6-4.6.5-6 2-6.5 6.6-.5-4.6-1.9-6.1-6.5-6.6 4.6-.5 6-2 6.5-6.6z"
        fill={color}
      />
      <path
        d="M18.4 15.2c.25 2.1.9 2.8 3 3-2.1.25-2.75.9-3 3-.25-2.1-.9-2.75-3-3 2.1-.2 2.75-.9 3-3z"
        fill={color}
        opacity="0.7"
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
