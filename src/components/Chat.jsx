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
import { haptic, tg } from "../lib/tg.js";
import { DOC_ACCEPT, MAX_ATTACHMENTS, toAttachment } from "../lib/attach.js";
import { shortModelName, fmtTokens, contextWindowOf } from "../lib/models.js";
import {
  saveUserTools,
  fetchMcpStatus,
  oauthStart,
  oauthDisconnect,
  adminOauthSetup,
} from "../lib/api.js";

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
function ModelSheet({ options, model, effort, onPick, onClose }) {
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
  const title = view === "agents" ? "Агенты" : "Модель";
  return createPortal(
    <div className="model-sheet-overlay" onClick={onClose}>
      <div className="model-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="model-sheet-head">
          {view !== "root" && (
            <button
              className="model-sheet-back"
              onClick={() => {
                haptic();
                setView("root");
              }}
              aria-label="Назад"
            >
              ‹
            </button>
          )}
          <span className="model-sheet-title">{title}</span>
          <button
            className="model-sheet-close"
            onClick={onClose}
            aria-label="Закрыть"
          >
            ×
          </button>
        </div>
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
  const [localTools, setLocalTools] = useState(null);
  // MCP-сервисы (GitHub, Gmail): статусы подключений, окно настройки,
  // занятость соединения и одноразовое уведомление.
  const [mcpStatuses, setMcpStatuses] = useState(null);
  const [connBusy, setConnBusy] = useState({});
  const [svcNotice, setSvcNotice] = useState(null);
  const [svcSettings, setSvcSettings] = useState(null);
  // Однократная настройка приложения владельцем (OAuth-креденшелы провайдера):
  // ввод прямо в приложении, шифротекстом в app_secrets, агент их не видит.
  const [adminDraft, setAdminDraft] = useState({});
  const [adminSaved, setAdminSaved] = useState(null);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const statusTimers = useRef([]);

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

  // Открыть внешний URL (OAuth-провайдер, страница установки репозиториев):
  // в Telegram — openLink, вне — новая вкладка.
  const openExternal = (url) => {
    try {
      if (tg?.openLink) tg.openLink(url);
      else window.open(url, "_blank", "noopener");
    } catch (_) {
      window.open(url, "_blank", "noopener");
    }
  };

  // Username бота для моста OAuth-колбэка (публичное значение).
  const stashBotUsername = (botUsername) => {
    try {
      if (botUsername) window.localStorage.setItem("sawap_oauth_bot", botUsername);
    } catch (_) {}
  };

  const refreshMcpStatuses = async () => {
    try {
      const r = await fetchMcpStatus();
      setMcpStatuses(r ?? { services: {}, configured: false });
    } catch (_) {
      setMcpStatuses((p) => p ?? { services: {}, configured: false });
    }
  };

  // Статусы подключений — при каждом открытии списка MCP; после открытия
  // окна OAuth — пара отложенных перепроверок (пользователь вернётся).
  useEffect(() => {
    if (!mcpOpen) {
      setSvcSettings(null);
      return;
    }
    refreshMcpStatuses();
    for (const t of statusTimers.current) clearTimeout(t);
    statusTimers.current = [
      setTimeout(refreshMcpStatuses, 6000),
      setTimeout(refreshMcpStatuses, 20000),
    ];
    return () => {
      for (const t of statusTimers.current) clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mcpOpen]);

  useEffect(() => {
    if (!svcNotice) return;
    const t = setTimeout(() => setSvcNotice(null), 5000);
    return () => clearTimeout(t);
  }, [svcNotice]);

  const svcConnected = (svc) =>
    Boolean(mcpStatuses?.services?.[svc]?.connected);

  // Тумблер сервиса: ON у неподключенного → сразу окно авторизации платформы;
  // OFF у подключенного — просто выключение (соединение сохраняется).
  // GitHub у владельца до настройки приложения: тумблер запускает Manifest
  // flow — GitHub сам создаёт App и сам доставляет креденшелы, без ввода.
  const toggleService = async (svc, checked) => {
    haptic();
    setSvcSettings(null);
    if (!checked) {
      await toggleTool(svc, false);
      return;
    }
    const next = { ...(localTools ?? {}), [svc]: true };
    setLocalTools(next);
    if (svcConnected(svc)) {
      await toggleTool(svc, true);
      return;
    }
    setConnBusy((p) => ({ ...p, [svc]: true }));
    try {
      const r = await oauthStart(svc);
      if (r?.url) {
        saveUserTools(next)
          .then((rr) => onUserTools?.(rr?.tools ?? next))
          .catch(() => {});
        stashBotUsername(r.botUsername);
        openExternal(r.url);
        setSvcNotice({ svc, text: "Завершите подключение в открывшемся окне" });
      } else if (r?.setupUrl) {
        stashBotUsername(r.botUsername);
        openExternal(r.setupUrl);
        setSvcNotice({
          svc,
          text: "Подтвердите создание приложения на GitHub — это один раз",
        });
        setLocalTools((p) => ({ ...(p ?? {}), [svc]: false }));
        saveUserTools({ ...(localTools ?? {}), [svc]: false })
          .then((rr) => onUserTools?.(rr?.tools ?? {}))
          .catch(() => {});
      } else {
        // Откат: и в UI, и на сервере (иначе сервер оставил бы «включено»).
        const reverted = { ...(localTools ?? {}), [svc]: false };
        setLocalTools(reverted);
        saveUserTools(reverted)
          .then((rr) => onUserTools?.(rr?.tools ?? reverted))
          .catch(() => {});
        setSvcNotice({
          svc,
          text:
            r?.error === "not_configured"
              ? "Сервис ещё не настроен"
              : "Не удалось открыть окно подключения",
        });
      }
    } catch (_) {
      const reverted = { ...(localTools ?? {}), [svc]: false };
      setLocalTools(reverted);
      saveUserTools(reverted)
        .then((rr) => onUserTools?.(rr?.tools ?? reverted))
        .catch(() => {});
      setSvcNotice({ svc, text: "Нет связи с сервером" });
    } finally {
      setConnBusy((p) => ({ ...p, [svc]: false }));
    }
  };

  const disconnectService = async (svc) => {
    haptic();
    setSvcSettings(null);
    try {
      await oauthDisconnect(svc);
    } catch (_) {}
    setLocalTools((p) => ({ ...(p ?? {}), [svc]: false }));
    await toggleTool(svc, false);
    refreshMcpStatuses();
  };

  const connectAgain = async (svc) => {
    haptic();
    try {
      const r = await oauthStart(svc);
      if (r?.url) {
        stashBotUsername(r.botUsername);
        openExternal(r.url);
      } else if (r?.setupUrl) {
        stashBotUsername(r.botUsername);
        openExternal(r.setupUrl);
      } else setSvcNotice({ svc, text: "Сервис ещё не настроен" });
    } catch (_) {
      setSvcNotice({ svc, text: "Нет связи с сервером" });
    }
  };

  // Однократное сохранение OAuth-креденшелов приложения владельцем
  // (шифруются на сервере, наружу не возвращаются). Автосохранение по уходу
  // из поля. После этого пользователи только подтверждают авторизацию.
  const saveAdminSecret = async (svc) => {
    const clientId = (adminDraft[`${svc}.clientId`] ?? "").trim();
    const clientSecret = (adminDraft[`${svc}.clientSecret`] ?? "").trim();
    const slug = (adminDraft[`${svc}.slug`] ?? "").trim();
    if (!clientId || !clientSecret) return;
    try {
      await adminOauthSetup(svc, { clientId, clientSecret, slug });
      setAdminSaved(svc);
      setTimeout(() => setAdminSaved((p) => (p === svc ? null : p)), 2500);
      refreshMcpStatuses();
    } catch (_) {
      setSvcNotice({ svc, text: "Не удалось сохранить ключи" });
    }
  };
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
    else {
      setMcpOpen(false);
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
  const [thinkOpen, setThinkOpen] = useState(false);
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
                <div className={"mcp-item" + (mcpOpen ? " open" : "")}>
                  <button
                    className="mcp-item-btn"
                    aria-expanded={mcpOpen}
                    onClick={() => {
                      setSkillsOpen(false);
                      setMcpOpen((v) => !v);
                    }}
                  >
                    MCP
                    <span className="mcp-item-hint">›</span>
                  </button>
                  {mcpOpen && (
                    <div className="mcp-pop" onClick={(e) => e.stopPropagation()}>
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
                          onChange={(e) => toggleTool("web_search", e.target.checked)}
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
                          onChange={(e) => toggleTool("open_url", e.target.checked)}
                        />
                      </label>
                      {["github", "gmail"].map((svc) => {
                        const st = mcpStatuses?.services?.[svc] ?? null;
                        const connected = svcConnected(svc);
                        const title = svc === "github" ? "GitHub" : "Gmail";
                        const desc = !connected
                          ? st?.configured
                            ? svc === "github"
                              ? "Репозитории, код, issues"
                              : "Поиск и отправка писем"
                            : mcpStatuses?.admin
                              ? "Настройте приложение (шестерёнка)"
                              : "Сервис ещё не настроен"
                          : st?.status === "needs_reauth"
                            ? "Требует переподключения"
                            : st?.accountLabel || "Подключено";
                        return (
                          <div key={svc} className="mcp-row">
                            <span className="mcp-row-text">
                              <span className="mcp-row-title">{title}</span>
                              <span className="mcp-row-desc">{desc}</span>
                            </span>
                            {(connected || mcpStatuses?.admin) && (
                              <button
                                className="mcp-gear"
                                aria-label={`Настройки ${title}`}
                                onClick={() => {
                                  haptic();
                                  setSvcSettings(svcSettings === svc ? null : svc);
                                }}
                              >
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                                  <path
                                    d="M12 15.5A3.5 3.5 0 1 0 12 8.5a3.5 3.5 0 0 0 0 7Zm7.4-3.5c0 .5-.05 1-.14 1.44l2.02 1.58-1.9 3.3-2.4-.96a7.4 7.4 0 0 1-2.48 1.44L14.1 21.6h-3.8l-.4-2.6a7.4 7.4 0 0 1-2.48-1.44l-2.4.96-1.9-3.3 2.02-1.58a7.8 7.8 0 0 1 0-2.88L3.12 11.2l1.9-3.3 2.4.96A7.4 7.4 0 0 1 9.9 7.42l.4-2.6h3.8l.4 2.6c.9.34 1.74.83 2.48 1.44l2.4-.96 1.9 3.3-2.02 1.58c.09.45.14.93.14 1.42Z"
                                    stroke="currentColor"
                                    strokeWidth="1.6"
                                    strokeLinejoin="round"
                                  />
                                </svg>
                              </button>
                            )}
                            <input
                              type="checkbox"
                              className="mcp-switch"
                              checked={localTools?.[svc] === true}
                              disabled={connBusy?.[svc]}
                              onChange={(e) => toggleService(svc, e.target.checked)}
                            />
                          </div>
                        );
                      })}
                      {svcNotice && (
                        <div className="mcp-notice">{svcNotice.text}</div>
                      )}
                      {svcSettings && (
                        <div className="mcp-svc-panel">
                          {(() => {
                            const st = mcpStatuses?.services?.[svcSettings] ?? {};
                            const title = svcSettings === "github" ? "GitHub" : "Gmail";
                            const isAdmin = Boolean(mcpStatuses?.admin);
                            return (
                              <>
                                <div className="mcp-svc-row">
                                  {st.connected
                                    ? `Подключено${st.accountLabel ? `: ${st.accountLabel}` : ""}`
                                    : st.configured
                                      ? "Не подключено"
                                      : "Требуется однократная настройка"}
                                </div>
                                {isAdmin && (
                                  <div className="mcp-admin">
                                    <input
                                      className="mcp-admin-input"
                                      placeholder="Client ID"
                                      value={adminDraft[`${svcSettings}.clientId`] ?? ""}
                                      onChange={(e) =>
                                        setAdminDraft((p) => ({
                                          ...p,
                                          [`${svcSettings}.clientId`]: e.target.value,
                                        }))
                                      }
                                      onBlur={() => saveAdminSecret(svcSettings)}
                                    />
                                    <input
                                      className="mcp-admin-input"
                                      placeholder="Client Secret"
                                      type="password"
                                      value={adminDraft[`${svcSettings}.clientSecret`] ?? ""}
                                      onChange={(e) =>
                                        setAdminDraft((p) => ({
                                          ...p,
                                          [`${svcSettings}.clientSecret`]: e.target.value,
                                        }))
                                      }
                                      onBlur={() => saveAdminSecret(svcSettings)}
                                    />
                                    {svcSettings === "github" && (
                                      <input
                                        className="mcp-admin-input"
                                        placeholder="App slug (для ссылки на репозитории)"
                                        value={adminDraft[`${svcSettings}.slug`] ?? ""}
                                        onChange={(e) =>
                                          setAdminDraft((p) => ({
                                            ...p,
                                            [`${svcSettings}.slug`]: e.target.value,
                                          }))
                                        }
                                        onBlur={() => saveAdminSecret(svcSettings)}
                                      />
                                    )}
                                    {adminSaved === svcSettings && (
                                      <div className="mcp-admin-saved">Сохранено</div>
                                    )}
                                  </div>
                                )}
                                {st.status === "needs_reauth" && (
                                  <button
                                    className="mcp-svc-btn"
                                    onClick={() => connectAgain(svcSettings)}
                                  >
                                    Переподключить
                                  </button>
                                )}
                                {svcSettings === "github" &&
                                  st.connected &&
                                  st.installed === false &&
                                  st.installUrl && (
                                    <button
                                      className="mcp-svc-btn"
                                      onClick={() => {
                                        haptic();
                                        openExternal(st.installUrl);
                                      }}
                                    >
                                      Выбрать репозитории
                                    </button>
                                  )}
                                {st.connected && (
                                  <button
                                    className="mcp-svc-btn danger"
                                    onClick={() => disconnectService(svcSettings)}
                                  >
                                    Отключить {title}
                                  </button>
                                )}
                              </>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <div className={"mcp-item" + (skillsOpen ? " open" : "")}>
                  <button
                    className="mcp-item-btn"
                    aria-expanded={skillsOpen}
                    onClick={() => {
                      setMcpOpen(false);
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
          />
        )}
      </div>
    </>
  );
}
