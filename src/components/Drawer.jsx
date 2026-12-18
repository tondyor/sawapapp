import React from "react";
import { AgentIcon, IconPlus, IconX } from "./icons.jsx";
import { haptic } from "../lib/tg.js";

const ACCENT = "#7C8CF8";

// Превью диалога — обычный текст: звёздочки разметки в списке чатов
// выглядят как мусор, поэтому markdown-маркеры снимаем.
function cleanPreview(text) {
  return String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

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
            <button
              key={c.id}
              className={"conv-item" + (c.id === currentId ? " active" : "")}
              onClick={() => {
                haptic();
                onOpen(c.id);
              }}
            >
              <div className="conv-avatar">
                <AgentIcon
                  agentId="chat"
                  color={ACCENT}
                  size={34}
                  idp={`d-${c.id}`}
                />
              </div>
              <div className="conv-body">
                <div className="conv-top">
                  <span className="conv-title">
                    {c.title ?? "Без названия"}
                  </span>
                  <span className="conv-time">{formatTime(c.updatedAt)}</span>
                </div>
                <div className="conv-preview">
                  {c.previewRole === "user" ? "Вы: " : ""}
                  {cleanPreview(c.preview) || "—"}
                </div>
              </div>
              <div className="conv-actions">
                <button
                  className="conv-act danger"
                  title="Удалить"
                  onClick={(e) => {
                    e.stopPropagation();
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
            </button>
          ))}
        </div>
        <div className="drawer-actions">
          <button
            className="drawer-close"
            aria-label="Закрыть"
            onClick={onClose}
          >
            <IconX size={20} />
          </button>
          <button
            className="drawer-new"
            aria-label="Новый диалог"
            onClick={() => {
              onNewChat();
              onClose();
            }}
          >
            <IconPlus size={22} />
          </button>
        </div>
      </div>
    </div>
  );
}
