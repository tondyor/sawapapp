import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { saveUserSettings } from "../lib/api.js";

// Инициалы для фолбэка, когда фото нет или не загрузилось.
export function userInitials(user) {
  const a = (user?.name ?? "").trim();
  const b = (user?.lastName ?? "").trim();
  return (a[0] ?? "") + (b[0] ?? "") || "S";
}

// Стиль общения и тон: РОВНО один из трёх вариантов; в колонку
// users.chat_style попадает только ключ из этого списка (whitelist
// дублируется на сервере — постороннее значение не сохранится).
const STYLE_OPTIONS = [
  { value: "friendly", label: "Дружелюбный" },
  { value: "pragmatic", label: "Прагматичный" },
  { value: "work", label: "Рабочий" },
];
const MAX_INSTRUCTIONS = 2000;

// Шторка профиля: аватар, имя (+бейдж Prem у премиум-аккаунтов), username
// и Telegram ID; ниже — личные настройки: стиль общения и тон,
// пользовательские инструкции. Портал в body и общие классы шторки моделей.
export default function ProfileSheet({ user, onSaved, onClose }) {
  // Локальное состояние = источник до ответа сервера; при ошибке
  // сохранения откатываемся к последнему сохранённому значению.
  const [chatStyle, setChatStyle] = useState(user?.chatStyle ?? null);
  const [instructions, setInstructions] = useState(
    user?.customInstructions ?? "",
  );
  const styleRef = useRef(user?.chatStyle ?? null);
  const instRef = useRef(user?.customInstructions ?? "");
  const instSavedRef = useRef(user?.customInstructions ?? "");

  const pickStyle = useCallback(
    async (value) => {
      if (value === styleRef.current) return;
      const prev = styleRef.current;
      styleRef.current = value;
      setChatStyle(value);
      try {
        const r = await saveUserSettings({ chatStyle: value });
        const saved = r?.chatStyle ?? null;
        styleRef.current = saved;
        setChatStyle(saved);
        onSaved?.({ chatStyle: saved });
      } catch (_) {
        styleRef.current = prev;
        setChatStyle(prev);
      }
    },
    [onSaved],
  );

  // Инструкции: сохраняем при потере фокуса, если текст изменился.
  const saveInstructions = useCallback(async () => {
    const cur = instRef.current;
    if (cur === instSavedRef.current) return;
    try {
      const r = await saveUserSettings({ customInstructions: cur });
      instSavedRef.current = r?.customInstructions ?? cur;
      onSaved?.({ customInstructions: instSavedRef.current });
    } catch (_) {
      instRef.current = instSavedRef.current;
      setInstText(instSavedRef.current);
    }
  }, [onSaved]);

  // Если шторку закрыли, не уводя фокус из textarea — сохраняем ввод.
  useEffect(
    () => () => {
      if (instRef.current !== instSavedRef.current) {
        saveUserSettings({ customInstructions: instRef.current }).catch(
          () => {},
        );
      }
    },
    [],
  );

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
            {(user?.username || user?.tgId != null) && (
              <div className="profile-meta">
                {user?.username ? (
                  <span className="profile-username">@{user.username}</span>
                ) : null}
                {user?.tgId != null ? (
                  <span className="profile-tgid">{String(user.tgId)}</span>
                ) : null}
              </div>
            )}
          </div>
        </div>
        <div className="profile-sections">
          <div className="profile-section">
            <div className="profile-section-title">Стиль общения и тон</div>
            <div className="style-opts">
              {STYLE_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  className={
                    "style-opt" +
                    (chatStyle === o.value ? " style-opt--on" : "")
                  }
                  onClick={() => pickStyle(o.value)}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          <div className="profile-section">
            <div className="profile-section-title">
              Пользовательские инструкции
            </div>
            <textarea
              className="profile-textarea"
              value={instructions}
              maxLength={MAX_INSTRUCTIONS}
              rows={4}
              placeholder="Например: отвечай кратко и без эмодзи"
              onChange={(e) => {
                instRef.current = e.target.value;
                setInstructions(e.target.value);
              }}
              onBlur={saveInstructions}
            />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
