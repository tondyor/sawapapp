import React from "react";
import { createPortal } from "react-dom";

// Инициалы для фолбэка, когда фото нет или не загрузилось.
export function userInitials(user) {
  const a = (user?.name ?? "").trim();
  const b = (user?.lastName ?? "").trim();
  return (a[0] ?? "") + (b[0] ?? "") || "S";
}

function fmtDate(ms) {
  if (!ms) return "—";
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(
    d.getHours(),
  )}:${p(d.getMinutes())}`;
}

// Шторка профиля: аватар + все данные пользователя из таблицы users.
// Портал в body и общие классы шторки моделей — та же нижняя панель.
export default function ProfileSheet({ user, onClose }) {
  const tools = user?.tools ?? null;
  const rows = [
    ["Имя", [user?.name, user?.lastName].filter(Boolean).join(" ") || "—"],
    ["Username", user?.username ? "@" + user.username : "—"],
    ["Telegram ID", user?.tgId != null ? String(user.tgId) : "—"],
    ["Язык", user?.languageCode ?? "—"],
    ["Telegram Premium", user?.isPremium ? "Да" : "Нет"],
    ["Веб-поиск", tools?.web_search === false ? "Выкл" : "Вкл"],
    ["Чтение страниц", tools?.open_url === false ? "Выкл" : "Вкл"],
    ["В приложении с", fmtDate(user?.createdAt)],
    ["Последний визит", fmtDate(user?.lastSeenAt)],
  ];
  return createPortal(
    <div className="model-sheet-overlay" onClick={onClose}>
      <div className="model-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="model-sheet-head">
          <span className="model-sheet-title">Профиль</span>
          <button
            className="model-sheet-close"
            onClick={onClose}
            aria-label="Закрыть"
          >
            ×
          </button>
        </div>
        {user?.photoUrl ? (
          <img
            className="profile-avatar"
            src={user.photoUrl}
            alt=""
            onError={(e) => {
              e.currentTarget.style.display = "none";
              const f = document.createElement("div");
              f.className = "profile-avatar-fallback";
              f.textContent = userInitials(user);
              e.currentTarget.after(f);
            }}
          />
        ) : (
          <div className="profile-avatar-fallback">{userInitials(user)}</div>
        )}
        <div className="profile-name">
          {[user?.name, user?.lastName].filter(Boolean).join(" ") || "SAWAP"}
        </div>
        <div className="profile-rows">
          {rows.map(([label, value]) => (
            <div className="profile-row" key={label}>
              <span className="profile-row-label">{label}</span>
              <span className="profile-row-value">{value}</span>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
