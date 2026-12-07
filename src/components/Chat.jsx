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

// Меню выбора модели и уровня рассуждений: обычный попап у кнопки «S»,
// как меню «+» у плюса (absolute внутри .model-wrap, без оверлея).
function ModelSheet({ options, model, effort, onPick }) {
  const current =
    options.find((m) => m.id === model) ??
    options[0] ??
    null;
  // Пока пользователь не выбрал уровень — подсвечиваем дефолт модели
  // (сервер применит его же: resolveSelection -> defaultEffort).
  const activeEffort = effort ?? current?.defaultEffort ?? null;
  // Две кнопки в корне шторки: «Модели» и «Агенты» — каждое открывается
  // отдельным экраном шторки (по запросу владельца).
  const [view, setView] = useState("root");
  // Отдельное меню на каждую модель: тап по модели раскрывает её уровни.
  const [expanded, setExpanded] = useState(current?.id ?? null);
  // Агенты — 4 пустышки (функциональность будет позже).
  const AGENTS = ["Помощник", "Дизайнер", "Маркетолог", "Программист"];
  return (
    <div className="model-pop" onClick={(e) => e.stopPropagation()}>
        {view === "root" && (
          <div className="sheet-root">
            <button className="sheet-root-btn" onClick={() => { haptic(); setView("models"); }}>
              <span>Модели</span>
              <span className="sheet-root-hint">›</span>
            </button>
            <button className="sheet-root-btn" onClick={() => { haptic(); setView("agents"); }}>
              <span>Агенты</span>
              <span className="sheet-root-hint">›</span>
            </button>
          </div>
        )}
        {view === "models" && (
          <div className="model-list">
            {options.map((m) => {
              const isExpanded = expanded === m.id;
              return (
                <div key={m.id} className="model-entry">
                  <button
                    className={"model-item" + (m.id === current?.id ? " active" : "")}
                    aria-expanded={isExpanded}
                    onClick={() => {
                      haptic();
                      setExpanded(isExpanded ? null : m.id);
                    }}
                  >
                    <span className="model-item-title">{m.title}</span>
                    <span className="model-item-check">
                      {m.id === current?.id ? "✓" : isExpanded ? "›" : ""}
                    </span>
                  </button>
                  {isExpanded && (
                    <div className="effort-row">
                      {(m.efforts ?? []).map((e) => (
                        <button
                          key={e}
                          className={
                            "effort-chip" +
                            (e === activeEffort && m.id === current?.id
                              ? " active"
                              : "")
                          }
                          title={e}
                          onClick={() => {
                            haptic();
                            // Уровень приводится к набору выбранной модели.
                            const eff = m.efforts.includes(e)
                              ? e
                              : m.defaultEffort;
                            onPick(m.id, eff);
                          }}
                        >
                          {e}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {view === "agents" && (
          <div className="agents-row">
            {AGENTS.map((a) => (
              <button key={a} className="agent-dummy" type="button">
                {a}
              </button>
            ))}
          </div>
        )}
    </div>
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
        {!isUser && m.meta?.thinking ? (
          <ThinkingBlock thinking={String(m.meta.thinking)} />
        ) : null}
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

// Шаг инструмента в рассуждениях → { tool, rest } или null.
// Новый формат пишет имя инструмента сам ("web_search: …"); у старых
// сохранённых сообщений строка начинается временем "[09:12:01] Ищу…" —
// время убираем, инструмент определяем по тексту статуса.
function parseStepLine(line) {
  const known = /^(web_search|open_url|calculator|datetime):\s?/.exec(line);
  if (known) return { tool: known[1], rest: line.slice(known[1].length) };
  const old = /^\[\d{2}:\d{2}:\d{2}\]\s?(.*)$/.exec(line);
  if (!old) return null;
  const t = old[1];
  const tool = t.startsWith("Ищу в интернете")
    ? "web_search"
    : t.startsWith("Читаю страницу")
      ? "open_url"
      : t.startsWith("Считаю")
        ? "calculator"
        : null;
  return tool ? { tool, rest: ": " + t } : null;
}

// Управляемый (живой ход: open/onToggle снаружи) или самодостаточный
// (сохранённые размышления в сообщении: своё состояние, свёрнуто).
function ThinkingBlock({ thinking, open: openProp, onToggle }) {
  // Сохранённые размышления в сообщении свёрнуты: раскрыты они были только
  // пока шло размышление (живой блок хода), раскрыть можно тапом.
  const [openLocal, setOpenLocal] = useState(false);
  if (!thinking) return null;
  const open = openProp ?? openLocal;
  const toggle = onToggle ?? (() => setOpenLocal((v) => !v));
  return (
    <div className="thinking">
      <button className="thinking-toggle" onClick={toggle}>
        <span className="thinking-caret">{open ? "▾" : "▸"}</span>
        Размышления
      </button>
      {open && (
        <div className="thinking-body">
          {/* Шаг инструмента приходит строкой "имя: статус" (пишет телефон)
              — имя подписываем зелёным, остальной текст обычный. */}
          {String(thinking)
            .split("\n")
            .map((line, i) => {
              const step = parseStepLine(line);
              return (
                <div key={i}>
                  {step ? (
                    <>
                      <span className="tool-step-name">{step.tool}</span>
                      {step.rest}
                    </>
                  ) : (
                    line || "\u00a0"
                  )}
                </div>
              );
            })}
        </div>
      )}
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
  // Попап настроек MCP-инструментов (меню «+»): открывается и закрывается
  // ТОЛЬКО явным кликом/тапом по пункту — hover-логика на мобильных
  // схлопывала попап сразу после тапа (pointerleave после pointerup).
  // Тумблеры сохраняются автоматически; при сбое — тихий откат.
  const [mcpOpen, setMcpOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  // Локальный снимок тумблеров инструментов (меню «+» → MCP). Объявление
  // было удалено ревертом 5e0880c вместе с GitHub/Gmail, а использования
  // остались — тап по «+» падал с ReferenceError и гасил весь экран.
  const [localTools, setLocalTools] = useState(null);
  const [skillsOpen, setSkillsOpen] = useState(false);

  const toggleTool = async (key, checked) => {
    haptic();
    const next = {
      ...(localTools ?? { web_search: true, open_url: true }),
      [key]: checked,
    };
    setLocalTools(next); // оптимистично
    try {
      const r = await saveUserTools(next);
      onUserTools?.(r?.tools ?? next);
    } catch (_) {
      setLocalTools((p) => ({ ...(p ?? {}), [key]: !checked })); // откат
    }
  };
  const [attachBusy, setAttachBusy] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const taRef = useRef(null);
  const endRef = useRef(null);
  const cameraInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const attachWrapRef = useRef(null);
  const modelWrapRef = useRef(null);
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
  // Меню «S» закрывается тапом вне него — как меню «+».
  useEffect(() => {
    if (!sheetOpen) return;
    const onDown = (e) => {
      if (!modelWrapRef.current?.contains(e.target)) setSheetOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [sheetOpen]);
  // При открытии меню — снимок настроек инструментов; при закрытии — попап тоже.
  useEffect(() => {
    if (menuOpen) setLocalTools(userTools ?? { web_search: true, open_url: true });
    else {
      setMcpOpen(false);
      setToolsOpen(false);
      setSkillsOpen(false);
    }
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
  // Живой блок раскрыт только пока идёт размышление; как только пошёл
  // финальный ответ — автоматически сворачивается (тап раскрывает снова).
  const [thinkOpen, setThinkOpen] = useState(true);
  const answerStarted = liveText.length > 0;
  useEffect(() => {
    if (answerStarted) setThinkOpen(false);
  }, [answerStarted]);
  return (
    <>
      <div className="chat-scroll">
        {sending && !liveText && (
          <div className="thinking-fx" aria-hidden="true">
            <span className="fx-blob fx-a" />
            <span className="fx-blob fx-b" />
            <span className="fx-blob fx-c" />
            <span className="fx-blob fx-d" />
          </div>
        )}
        {isEmpty && (
          <div className="empty">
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
          <div className="ctx-row" aria-label="Контекст диалога">
            <span className="ctx-row-bar">
              <span
                className={"ctx-row-fill" + ctxCls}
                style={{ width: `${ctxPct}%` }}
              />
            </span>
            <span className="ctx-row-label">
              Контекст: {ctxLabel}
            </span>
          </div>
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
          <div className="model-wrap" ref={modelWrapRef}>
            <button
              className="model-btn"
              onClick={() => {
                haptic();
                setSheetOpen((v) => !v);
              }}
              aria-label="Модель и уровень рассуждений"
              title="Модель и уровень рассуждений"
            >
              <IconSawapS size={20} />
            </button>
            {sheetOpen && (
              <ModelSheet
                options={modelOptions}
                model={modelSel?.model}
                effort={modelSel?.effort}
                onPick={onPickModel}
              />
            )}
          </div>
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
                  Изображения и файлы
                </button>
                <div className={"mcp-item" + (mcpOpen ? " open" : "")}>
                  <button
                    className="mcp-item-btn"
                    aria-expanded={mcpOpen}
                    onClick={() => {
                      setSkillsOpen(false);
                      setToolsOpen(false);
                      setMcpOpen((v) => !v);
                    }}
                  >
                    MCP
                    <span className="mcp-item-hint">›</span>
                  </button>
                  {mcpOpen && (
                    <div className="mcp-pop" onClick={(e) => e.stopPropagation()}>
                      <div className="mcp-empty">Нет подключенных</div>
                    </div>
                  )}
                </div>
                <div className={"mcp-item" + (toolsOpen ? " open" : "")}>
                  <button
                    className="mcp-item-btn"
                    aria-expanded={toolsOpen}
                    onClick={() => {
                      setMcpOpen(false);
                      setSkillsOpen(false);
                      setToolsOpen((v) => !v);
                    }}
                  >
                    tools
                    <span className="mcp-item-hint">›</span>
                  </button>
                  {toolsOpen && (
                    <div className="mcp-pop" onClick={(e) => e.stopPropagation()}>
                      <label className="mcp-row">
                        <span className="mcp-row-text">
                          <span className="mcp-row-title">Веб-поиск</span>
                        </span>
                        <input
                          type="checkbox"
                          className="mcp-switch"
                          checked={localTools?.web_search !== false}
                          onChange={(e) => toggleTool("web_search", e.target.checked)}
                        />
                      </label>
                      <label className="mcp-row">
                        <span className="mcp-row-text">
                          <span className="mcp-row-title">Чтение страниц</span>
                        </span>
                        <input
                          type="checkbox"
                          className="mcp-switch"
                          checked={localTools?.open_url !== false}
                          onChange={(e) => toggleTool("open_url", e.target.checked)}
                        />
                      </label>
                      <label className="mcp-row">
                        <span className="mcp-row-text">
                          <span className="mcp-row-title">Калькулятор</span>
                        </span>
                        <input
                          type="checkbox"
                          className="mcp-switch"
                          checked={localTools?.calculator !== false}
                          onChange={(e) => toggleTool("calculator", e.target.checked)}
                        />
                      </label>
                      <label className="mcp-row">
                        <span className="mcp-row-text">
                          <span className="mcp-row-title">Дата и время</span>
                        </span>
                        <input
                          type="checkbox"
                          className="mcp-switch"
                          checked={localTools?.datetime !== false}
                          onChange={(e) => toggleTool("datetime", e.target.checked)}
                        />
                      </label>
                    </div>
                  )}
                </div>
                <div className={"mcp-item" + (skillsOpen ? " open" : "")}>
                  <button
                    className="mcp-item-btn"
                    aria-expanded={skillsOpen}
                    onClick={() => {
                      setMcpOpen(false);
                      setToolsOpen(false);
                      setSkillsOpen((v) => !v);
                    }}
                  >
                    Скиллы
                    <span className="mcp-item-hint">›</span>
                  </button>
                  {skillsOpen && (
                    <div className="mcp-pop" onClick={(e) => e.stopPropagation()}>
                      <div className="mcp-skills-empty">Пока нет скиллов</div>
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
          accept={"image/*," + DOC_ACCEPT}
          multiple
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
      </div>
    </>
  );
}
