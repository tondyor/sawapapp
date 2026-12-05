import React from "react";
import { createPortal } from "react-dom";

// Инициалы для фолбэка, когда фото нет или не загрузилось.
export function userInitials(user) {
  const a = (user?.name ?? "").trim();
  const b = (user?.lastName ?? "").trim();
  return (a[0] ?? "") + (b[0] ?? "") || "S";
}

// Шторка профиля: аватар, имя (+бейдж Prem у премиум-аккаунтов), username
// без подписи и Telegram ID. Портал в body и общие классы шторки моделей.
export default function ProfileSheet({ user, onClose }) {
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
        <div className="profile-head">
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
          <div className="profile-info">
            <div className="profile-name">
              <span>
                {[user?.name, user?.lastName].filter(Boolean).join(" ") ||
                  "SAWAP"}
              </span>
              {user?.isPremium ? (
                <span className="prem-badge">Prem</span>
              ) : null}
            </div>
            {user?.username ? (
              <div className="profile-username">@{user.username}</div>
            ) : null}
            {user?.tgId != null ? (
              <div className="profile-tgid">{String(user.tgId)}</div>
            ) : null}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
