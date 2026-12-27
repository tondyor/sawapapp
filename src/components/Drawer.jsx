import React from "react";
import { IconCompose } from "./icons.jsx";
import { haptic } from "../lib/tg.js";

function formatTime(ms) {
  if (!ms) return "—";
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return sameDay
    ? `${hh}:${mm}`
    : `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export default function Drawer({
  open,
  conversations,
  currentId,
  onOpen,
  onDelete,
  onNewChat,
  onClose,
}) {
  if (!open) return null;
  return (
    <div className="drawer-overlay" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-list">
          {conversations.length === 0 && (
            <div className="drawer-empty">Пока нет диалогов</div>
          )}
          {conversations.map((c) => (
            <div className="conv-row" key={c.id}>
              <button
                className={"conv-item" + (c.id === currentId ? " active" : "")}
                onClick={() => {
                  haptic();
                  onOpen(c.id);
                }}
              >
                <span className="conv-title">
                  {c.title ?? "Без названия"}
                </span>
                <span className="conv-time">{formatTime(c.updatedAt)}</span>
              </button>
              <button
                className="conv-act danger"
                title="Удалить"
                onClick={() => {
                  haptic();
                  onDelete(c.id);
                }}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </div>
          ))}
        </div>
        <div className="drawer-actions">
          <button className="drawer-close" onClick={onClose}>
            НАЗАД
          </button>
          <button
            className="drawer-new"
            aria-label="Новый диалог"
            onClick={() => {
              onNewChat();
              onClose();
            }}
          >
            <IconCompose size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}
