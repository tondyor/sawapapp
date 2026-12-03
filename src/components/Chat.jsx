import React, { useEffect, useRef, useState } from "react";
import {
  AgentIcon,
  IconSend,
  TypingDots,
  IconCopy,
  IconPencil,
  IconRefresh,
} from "./icons.jsx";
import { markdownToHtml } from "../lib/format.js";
import { haptic } from "../lib/tg.js";

const ACCENT = "#7C8CF8";

const SUGGESTIONS = [
  "Расскажи что-нибудь удивительное",
  "Помоги составить план на день",
  "Объясни квантовую запутанность просто",
];

function Message({
  m,
  editing,
  editContent,
  onChange,
  onSave,
  onCancel,
  onCopy,
  onEdit,
  onRegenerate,
}) {
  const isUser = m.role === "user";
  const isTmp = String(m.id).startsWith("tmp-");
  if (editing) {
    return (
      <div className="row edit-row">
        <div className="bubble editor">
          <textarea
            value={editContent}
            onChange={(e) => onChange(e.target.value)}
            rows={4}
            autoFocus
            placeholder="Редактируйте сообщение…"
          />
        </div>
        <div className="edit-controls">
          <button className="edit-cancel" onClick={onCancel}>
            Отмена
          </button>
          <button className="edit-save" onClick={onSave}>
            Отправить
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className={`row ${isUser ? "user" : "bot"}`}>
      {!isUser && (
        <div className="avatar">
          <AgentIcon agentId="chat" color={ACCENT} size={30} idp={"m-" + m.id} />
        </div>
      )}
      <div className="bubble-wrap">
        {isUser ? (
          <div className="bubble user">{m.content}</div>
        ) : (
          <div
            className="bubble bot md"
            dangerouslySetInnerHTML={{ __html: markdownToHtml(m.content) }}
          />
        )}
        {!isTmp && (
          <div className="actions">
            <button
              className="act"
              title="Скопировать"
              onClick={() => {
                haptic();
                onCopy(m.content);
              }}
            >
              <IconCopy size={15} />
            </button>
            {isUser && (
              <button
                className="act"
                title="Редактировать"
                onClick={() => {
                  haptic();
                  onEdit(m.id);
                }}
              >
                <IconPencil size={15} />
              </button>
            )}
            {isUser && onRegenerate && (
              <button
                className="act"
                title="Сгенерировать ответ заново с этого сообщения"
                onClick={() => {
                  haptic();
                  onRegenerate(m.id);
                }}
              >
                <IconRefresh size={15} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ThinkingBlock({ thinking, open, onToggle }) {
  if (!thinking) return null;
  return (
    <div className="thinking">
      <button className="thinking-toggle" onClick={onToggle}>
        <span className="thinking-caret">{open ? "▾" : "▸"}</span>
        Размышления
      </button>
      {open && <div className="thinking-body">{thinking}</div>}
    </div>
  );
}

export default function Chat({
  messages,
  sending,
  error,
  onSend,
  onRetry,
  editingId,
  editContent,
  onEditChange,
  onEditSave,
  onEditCancel,
  onCopy,
  onEditMessage,
  onRegenerate,
  onNotice,
  liveTurn,
  onStopTurn,
}) {
  const [text, setText] = useState("");
  const taRef = useRef(null);
  const endRef = useRef(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, sending, liveTurn?.answerText]);
  const autosize = () => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 132) + "px";
  };
  const submit = () => {
    const t = text.trim();
    if (!t || sending) return;
    haptic();
    setText("");
    requestAnimationFrame(autosize);
    onSend(t);
  };
  const isEmpty = messages.length === 0 && !sending;
  const liveText = liveTurn?.answerText ?? "";
  const liveThinking = liveTurn?.thinking ?? "";
  const [thinkOpen, setThinkOpen] = useState(false);
  return (
    <>
      <div className="chat-scroll">
        {isEmpty && (
          <div className="empty">
            <div className="empty-icon" style={{ "--accent": ACCENT }}>
              <AgentIcon agentId="chat" color={ACCENT} size={92} idp="empty" />
            </div>
            <div className="empty-name">SAWAP</div>
            <div className="empty-tagline">Просто спроси</div>
            <div className="chips">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  className="chip"
                  onClick={() => {
                    haptic();
                    onSend(s);
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) => (
          <Message
            key={m.id}
            m={m}
            editing={m.id === editingId}
            editContent={editContent}
            onChange={onEditChange}
            onSave={() => onEditSave(m.id, editContent)}
            onCancel={onEditCancel}
            onCopy={onCopy}
            onEdit={onEditMessage}
            onRegenerate={onRegenerate}
          />
        ))}
        {sending && (
          <div className="row bot">
            <div className="avatar">
              <AgentIcon agentId="chat" color={ACCENT} size={30} idp="typing" />
            </div>
            <div className="bubble-wrap">
              <ThinkingBlock
                thinking={liveThinking}
                open={thinkOpen}
                onToggle={() => setThinkOpen((v) => !v)}
              />
              {liveText ? (
                <div
                  className="bubble bot md"
                  dangerouslySetInnerHTML={{ __html: markdownToHtml(liveText) }}
                />
              ) : (
                <div className="bubble bot typing-bubble">
                  <TypingDots color={ACCENT} />
                </div>
              )}
              {onStopTurn && liveTurn?.turnId && (
                <button
                  className="stop-turn"
                  onClick={() => {
                    haptic();
                    onStopTurn();
                  }}
                >
                  ⏹ Остановить
                </button>
              )}
            </div>
          </div>
        )}
        {error && (
          <div className="row bot">
            <div className="bubble error">
              {error}
              <button className="retry" onClick={onRetry}>
                Повторить
              </button>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <div className="composer-stack" style={{ "--accent": ACCENT }}>
        <div className="composer">
          <textarea
            ref={taRef}
            value={text}
            rows={1}
            placeholder="Сообщение…"
            onChange={(e) => {
              setText(e.target.value);
              autosize();
            }}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button
            className="send"
            onClick={submit}
            disabled={!text.trim() || sending}
            aria-label="Отправить"
          >
            <IconSend size={20} />
          </button>
        </div>
      </div>
    </>
  );
}
