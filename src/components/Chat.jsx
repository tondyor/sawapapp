import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AgentIcon,
  IconSend,
  TypingDots,
  IconCopy,
  IconPencil,
  IconRefresh,
  IconPlusGlyph,
  IconSawapS,
} from "./icons.jsx";
import { markdownToHtml } from "../lib/format.js";
import { haptic } from "../lib/tg.js";
import { DOC_ACCEPT, MAX_ATTACHMENTS, toAttachment } from "../lib/attach.js";
import { shortModelName, fmtTokens, contextWindowOf } from "../lib/models.js";
import { saveUserTools } from "../lib/api.js";

const ACCENT = "#7C8CF8";

const SUGGESTIONS = [
  "Расскажи что-нибудь удивительное",
  "Помоги составить план на день",
  "Объясни квантовую запутанность просто",
];

function Attachments({ items }) {
  if (!items?.length) return null;
  return (
    <div className="attach-row">
      {items.map((a, i) =>
        a.kind === "image" && a.dataUrl ? (
          <img
            key={i}
            className="attach-img"
            src={a.dataUrl}
            alt={a.name ?? "изображение"}
          />
        ) : (
          <div key={i} className="attach-file">
            <span className="attach-file-name">{a.name ?? "файл"}</span>
            {a.size ? (
              <span className="attach-file-size">
                {(a.size / 1024).toFixed(0)} КБ
              </span>
            ) : null}
          </div>
        ),
      )}
    </div>
  );
}

// Камера устройства: живой предпросмотр, снимок -> webp. Если окружение
// не даёт доступ к камере — предлагаем выбор через файлы.
function CameraCapture({ onShot, onClose }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("no api");
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (dead) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
      } catch (_) {
        if (!dead) setFailed(true);
      }
    })();
    return () => {
      dead = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  const shoot = async () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext("2d").drawImage(v, 0, 0);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/webp", 0.9));
    if (!blob) return;
    onShot(new File([blob], "camera.webp", { type: "image/webp" }));
  };
  // Портал в body: композер с backdrop-filter становится содержащим
  // блоком для position:fixed потомков — оверлей внутри него схлопывается
  // до размера композера. Через портал fixed снова работает от экрана.
  return createPortal(
    <div className="camera-overlay">
      {failed ? (
        <div className="camera-failed">
          <p>Камера недоступна здесь.</p>
          <button
            onClick={() => {
              onClose();
              document.getElementById("sawap-camera-fallback")?.click();
            }}
          >
            Выбрать фото из файлов
          </button>
          <button onClick={onClose}>Закрыть</button>
        </div>
      ) : (
        <>
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="camera-video"
          />
          <div className="camera-controls">
            <button
              className="camera-shot"
              onClick={shoot}
              aria-label="Сделать снимок"
            />
          </div>
          <button className="camera-close" onClick={onClose}>
            Закрыть
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}

// Шторка выбора модели и уровня рассуждений. Портал в body по той же
// причине, что и камера: композер с backdrop-filter становится содержащим
// блоком для position:fixed — оверлей внутри него схлопнулся бы.
function ModelSheet({ options, model, effort, onPick, onClose, ctxInfo }) {
  const current =
    options.find((m) => m.id === model) ??
    options[0] ??
    null;
  // Пока пользователь не выбрал уровень — подсвечиваем дефолт модели
  // (сервер применит его же: resolveSelection -> defaultEffort).
  const activeEffort = effort ?? current?.defaultEffort ?? null;
  const ctxWindow = contextWindowOf(options, current?.id);
  return createPortal(
    <div className="model-sheet-overlay" onClick={onClose}>
      <div className="model-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="model-sheet-head">
          <span className="model-sheet-title">Модель</span>
          <button
            className="model-sheet-close"
            onClick={onClose}
            aria-label="Закрыть"
          >
            ×
          </button>
        </div>
        <div className="model-list">
          {options.map((m) => (
            <button
              key={m.id}
              className={"model-item" + (m.id === current?.id ? " active" : "")}
              onClick={() => {
                haptic();
                // Уровень приводится к набору новой модели: у GLM нет medium.
                const eff = m.efforts.includes(effort)
                  ? effort
                  : m.defaultEffort;
                onPick(m.id, eff);
              }}
            >
              <span className="model-item-title">{m.title}</span>
              <span className="model-item-check">
                {m.id === current?.id ? "✓" : ""}
              </span>
            </button>
          ))}
        </div>
        <div className="effort-row">
          {(current?.efforts ?? []).map((e) => (
            <button
              key={e}
              className={"effort-chip" + (e === activeEffort ? " active" : "")}
              title={e}
              onClick={() => {
                haptic();
                if (current) onPick(current.id, e);
              }}
            >
              {e}
            </button>
          ))}
        </div>
        {ctxInfo && (
          <div className="model-sheet-ctx">
            Контекст: {fmtTokens(ctxInfo.tokens)}
            {ctxInfo.isEstimate ? " ≈" : ""} из {fmtTokens(ctxWindow)}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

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
  modelOptions,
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
  const atts = Array.isArray(m.meta?.attachments) ? m.meta.attachments : null;
  return (
    <div className={`row ${isUser ? "user" : "bot"}`}>
      {!isUser && (
        <div className="avatar">
          <AgentIcon agentId="chat" color={ACCENT} size={30} idp={"m-" + m.id} />
        </div>
      )}
      <div className="bubble-wrap">
        <Attachments items={atts} />
        {isUser ? (
          <div className="bubble user">{m.content}</div>
        ) : (
          <div
            className="bubble bot md"
            dangerouslySetInnerHTML={{ __html: markdownToHtml(m.content) }}
          />
        )}
        {!isUser && !isTmp && (
          <div className="model-label">
            {[
              shortModelName(modelOptions, m.meta?.model),
              m.meta?.reasoningEffort ?? null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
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
  serverBusy,
  modelOptions,
  modelSel,
  onPickModel,
  ctxInfo,
  userTools,
  onUserTools,
}) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState([]);
  const [menuOpen, setMenuOpen] = useState(false);
  // Попап настроек MCP-инструментов (меню «+»): hover на десктопе + тап.
  const [mcpOpen, setMcpOpen] = useState(false);
  const [mcpSaving, setMcpSaving] = useState(false);
  const [localTools, setLocalTools] = useState(null);
  // Ховер есть только на устройствах с мышью: на мобильном pointerleave
  // срабатывает сразу после тапа и схлопнул бы попап.
  const hoverCapable = useRef(
    typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(hover: hover)").matches,
  );
  const [attachBusy, setAttachBusy] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const taRef = useRef(null);
  const endRef = useRef(null);
  const photoInputRef = useRef(null);
  const cameraInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const attachWrapRef = useRef(null);
  // Клик/тап вне меню плюсика закрывает его. Слушатель на document, потому
  // что fixed-подложка внутри композера не работает: backdrop-filter
  // композера делает его содержащим блоком для position:fixed.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e) => {
      if (!attachWrapRef.current?.contains(e.target)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [menuOpen]);
  // При открытии меню — снимок настроек инструментов; при закрытии — попап тоже.
  useEffect(() => {
    if (menuOpen) setLocalTools(userTools ?? { web_search: true, open_url: true });
    else setMcpOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuOpen]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, sending, liveTurn?.answerText, liveTurn?.thinking]);
  const autosize = () => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 132) + "px";
  };
  // При вводе текста поле уходит на верхнюю строку пилюли, снизу остаются
  // «+» и отправка/стоп. Пересчёт высоты — ширина поля меняется.
  const expanded = text.length > 0;
  useEffect(() => {
    autosize();
  }, [expanded]);
  const submit = () => {
    const t = text.trim();
    if ((!t && !pending.length) || sending) return;
    haptic();
    setText("");
    const atts = pending;
    setPending([]);
    setMenuOpen(false);
    requestAnimationFrame(autosize);
    onSend(t, atts.length ? atts : null);
  };
  const addFiles = async (fileList) => {
    setMenuOpen(false);
    const files = Array.from(fileList ?? []);
    if (!files.length) return;
    setAttachBusy(true);
    try {
      const next = [];
      for (const f of files) {
        if (pending.length + next.length >= MAX_ATTACHMENTS) break;
        next.push(await toAttachment(f));
      }
      if (next.length) {
        haptic();
        setPending((p) => [...p, ...next].slice(0, MAX_ATTACHMENTS));
      }
    } catch (_) {
      onNotice?.("Не удалось прикрепить: файл слишком большой");
    } finally {
      setAttachBusy(false);
    }
  };
  const isEmpty = messages.length === 0 && !sending;
  // Строка контекста над композером: полоска + подпись (тап — шторка модели).
  const ctxWindow = contextWindowOf(modelOptions, modelSel?.model);
  const ctxTokens = ctxInfo?.tokens ?? 0;
  const ctxPct = Math.min(100, (ctxTokens / ctxWindow) * 100);
  const ctxCls = ctxPct >= 98 ? " crit" : ctxPct >= 90 ? " warn" : "";
  const ctxLabel =
    (ctxInfo?.isEstimate ? "≈" : "") +
    fmtTokens(ctxTokens) +
    " · " +
    (ctxPct > 0 && ctxPct < 1 ? "<1%" : Math.round(ctxPct) + "%");
  const liveText = liveTurn?.answerText ?? "";
  const liveThinking = liveTurn?.thinking ?? "";
  const [thinkOpen, setThinkOpen] = useState(false);
  return (
    <>
      <div className="chat-scroll">
        {isEmpty && (
          <div className="empty">
            <div className="empty-center">
              <div className="empty-icon" style={{ "--accent": ACCENT }}>
                <AgentIcon agentId="chat" color={ACCENT} size={92} idp="empty" />
              </div>
              <div className="empty-tagline">Просто спроси</div>
            </div>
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
            modelOptions={modelOptions}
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
              ) : serverBusy ? (
                <div className="bubble bot server-busy">
                  Ответ задерживается. Попробуйте ещё раз немного позже.
                </div>
              ) : (
                <div className="bubble bot typing-bubble">
                  <TypingDots color={ACCENT} />
                </div>
              )}
              {serverBusy && liveText ? (
                <div className="server-busy-line">
                  Ответ задерживается. Попробуйте ещё раз немного позже.
                </div>
              ) : null}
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
        {ctxInfo && (
          <button
            className="ctx-row"
            onClick={() => {
              haptic();
              setSheetOpen(true);
            }}
            aria-label="Контекст диалога — открыть выбор модели"
          >
            <span className="ctx-row-bar">
              <span
                className={"ctx-row-fill" + ctxCls}
                style={{ width: `${ctxPct}%` }}
              />
            </span>
            <span className="ctx-row-label">
              Контекст: {ctxLabel}
            </span>
          </button>
        )}
        {pending.length > 0 && (
          <div className="pending-row">
            {pending.map((a, i) => (
              <div key={i} className="pending-chip">
                {a.kind === "image" && a.dataUrl ? (
                  <img src={a.dataUrl} alt="" className="pending-thumb" />
                ) : (
                  <span className="pending-file">{a.name ?? "файл"}</span>
                )}
                <button
                  className="pending-x"
                  onClick={() => setPending((p) => p.filter((_, j) => j !== i))}
                  aria-label="Убрать вложение"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        <div className={"composer" + (expanded ? " open" : "")}>
          <button
            className="model-btn"
            onClick={() => {
              haptic();
              setSheetOpen(true);
            }}
            aria-label="Модель и уровень рассуждений"
            title="Модель и уровень рассуждений"
          >
            <IconSawapS size={20} />
          </button>
          <div className="attach-wrap" ref={attachWrapRef}>
            <button
              className="plus"
              onClick={() => setMenuOpen((v) => !v)}
              disabled={sending || attachBusy}
              aria-label="Прикрепить"
            >
              <IconPlusGlyph size={20} />
            </button>
            {menuOpen && (
              <div className="attach-menu">
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    photoInputRef.current?.click();
                  }}
                >
                  Фото с устройства
                </button>
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    setCameraOpen(true);
                  }}
                >
                  Сделать фото
                </button>
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    fileInputRef.current?.click();
                  }}
                >
                  Файл
                </button>
                <div
                  className={"mcp-item" + (mcpOpen ? " open" : "")}
                  onPointerEnter={() => {
                    if (hoverCapable.current) setMcpOpen(true);
                  }}
                  onPointerLeave={() => {
                    if (hoverCapable.current) setMcpOpen(false);
                  }}
                >
                  <button
                    className="mcp-item-btn"
                    onClick={() => setMcpOpen((v) => (hoverCapable.current ? true : !v))}
                  >
                    MCP
                    <span className="mcp-item-hint">›</span>
                  </button>
                  {mcpOpen && (
                    <div className="mcp-pop" onClick={(e) => e.stopPropagation()}>
                      <div className="mcp-pop-title">Инструменты интернета</div>
                      <label className="mcp-row">
                        <span className="mcp-row-text">
                          <span className="mcp-row-title">Веб-поиск</span>
                          <span className="mcp-row-desc">
                            Свежие факты из интернета
                          </span>
                        </span>
                        <input
                          type="checkbox"
                          className="mcp-switch"
                          checked={localTools?.web_search !== false}
                          onChange={(e) =>
                            setLocalTools((p) => ({
                              ...(p ?? {}),
                              web_search: e.target.checked,
                            }))
                          }
                        />
                      </label>
                      <label className="mcp-row">
                        <span className="mcp-row-text">
                          <span className="mcp-row-title">Чтение страниц</span>
                          <span className="mcp-row-desc">
                            Открыть ссылку и прочитать
                          </span>
                        </span>
                        <input
                          type="checkbox"
                          className="mcp-switch"
                          checked={localTools?.open_url !== false}
                          onChange={(e) =>
                            setLocalTools((p) => ({
                              ...(p ?? {}),
                              open_url: e.target.checked,
                            }))
                          }
                        />
                      </label>
                      <button
                        className="mcp-save"
                        disabled={mcpSaving}
                        onClick={async () => {
                          haptic();
                          setMcpSaving(true);
                          try {
                            const r = await saveUserTools(localTools);
                            onUserTools?.(r?.tools ?? localTools);
                            onNotice?.("Сохранено");
                            setMcpOpen(false);
                            setMenuOpen(false);
                          } catch (_) {
                            onNotice?.("Не удалось сохранить. Попробуйте ещё раз.");
                          } finally {
                            setMcpSaving(false);
                          }
                        }}
                      >
                        {mcpSaving ? "Сохраняю…" : "Сохранить"}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
          <textarea
            ref={taRef}
            value={text}
            rows={1}
            placeholder="Спросить Sawap"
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
          {sending ? (
            <button
              className="stop-send"
              onClick={() => {
                haptic();
                onStopTurn?.();
              }}
              disabled={!liveTurn?.turnId}
              aria-label="Остановить"
            >
              <span className="stop-square" />
            </button>
          ) : (
            <button
              className="send"
              onClick={submit}
              disabled={!text.trim() && !pending.length}
              aria-label="Отправить"
            >
              <IconSend size={20} />
            </button>
          )}
        </div>
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <input
          ref={cameraInputRef}
          id="sawap-camera-fallback"
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept={DOC_ACCEPT}
          hidden
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        {cameraOpen && (
          <CameraCapture
            onShot={(file) => {
              setCameraOpen(false);
              addFiles([file]);
            }}
            onClose={() => setCameraOpen(false)}
          />
        )}
        {sheetOpen && (
          <ModelSheet
            options={modelOptions}
            model={modelSel?.model}
            effort={modelSel?.effort}
            onPick={onPickModel}
            onClose={() => setSheetOpen(false)}
            ctxInfo={ctxInfo}
          />
        )}
      </div>
    </>
  );
}
