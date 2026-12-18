import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  IconSend,
  IconCopy,
  IconPencil,
  IconRefresh,
  IconPlusGlyph,
  IconSawapS,
  IconChevron,
  IconArrowDown,
} from "./icons.jsx";
import { PresenceCore } from "./Presence.jsx";
import { markdownToHtml } from "../lib/format.js";
import { haptic } from "../lib/tg.js";
import {
  DOC_ACCEPT,
  MAX_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_CHARS,
  toAttachment,
  totalAttachmentChars,
} from "../lib/attach.js";
import { shortModelName, fmtTokens, contextWindowOf } from "../lib/models.js";
import { compactConversation, errorText } from "../lib/api.js";

const ACCENT = "#7C8CF8";

const SUGGESTIONS = [
  "Расскажи что-нибудь удивительное",
  "Помоги составить план на день",
  "Объясни квантовую запутанность просто",
];

const TOOL_TITLE = {
  web_search: "Поиск",
  open_url: "Страница",
  calculator: "Счёт",
  datetime: "Время",
  file_inspect: "Файл",
  ask_user: "Вопрос",
};

function timeHM(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return (
    String(d.getHours()).padStart(2, "0") +
    ":" +
    String(d.getMinutes()).padStart(2, "0")
  );
}

function fmtSec(total) {
  const s = Math.max(0, Math.floor(total));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

// Плавная выдача уже полученного текста: сервер присылает ответ порциями
// (до 15 с между флашами), а лента показывает его непрерывной речью.
// Обновляем не чаще ~15 раз в секунду, чтобы markdown не пересобирался
// каждый кадр.
function useReveal(text, active) {
  const [shown, setShown] = useState(() => (active ? 0 : (text ?? "").length));
  const st = useRef({ shown: active ? 0 : (text ?? "").length, raf: 0, last: 0 });
  useEffect(() => {
    const len = String(text ?? "").length;
    const s = st.current;
    if (!active) {
      cancelAnimationFrame(s.raf);
      s.shown = len;
      setShown(len);
      return;
    }
    if (len < s.shown) {
      // Новый раунд инструмента: answerText начался заново.
      s.shown = 0;
      setShown(0);
    }
    const from = s.shown;
    const gap = len - from;
    if (gap <= 0) return;
    const dur = Math.min(1500, Math.max(260, gap * 6));
    const start = performance.now();
    s.last = 0;
    cancelAnimationFrame(s.raf);
    const tick = (t) => {
      const p = Math.min(1, (t - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      const next = Math.min(len, from + Math.floor(gap * eased));
      if (p >= 1 || t - s.last >= 66) {
        s.last = t;
        if (next !== s.shown) {
          s.shown = next;
          setShown(next);
        }
      }
      if (p < 1) {
        s.raf = requestAnimationFrame(tick);
      } else if (s.shown !== len) {
        s.shown = len;
        setShown(len);
      }
    };
    s.raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(s.raf);
  }, [text, active]);
  return shown;
}

function useElapsed(start, active) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !start) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [active, start]);
  if (!active || !start) return 0;
  return Math.max(0, Math.floor((now - start) / 1000));
}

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
  const current = options.find((m) => m.id === model) ?? options[0] ?? null;
  // Пока пользователь не выбрал уровень — подсвечиваем дефолт модели
  // (сервер применит его же: resolveSelection -> defaultEffort).
  const activeEffort = effort ?? current?.defaultEffort ?? null;
  const [view, setView] = useState("root");
  // Отдельное меню на каждую модель: тап по модели раскрывает её уровни.
  const [expanded, setExpanded] = useState(current?.id ?? null);
  const AGENTS = ["Помощник", "Дизайнер", "Маркетолог", "Программист"];
  return (
    <div className="model-pop" onClick={(e) => e.stopPropagation()}>
      {view === "root" && (
        <div className="sheet-root">
          <button
            className="sheet-root-btn"
            onClick={() => {
              haptic();
              setView("models");
            }}
          >
            <span>Модели</span>
            <span className="sheet-root-hint">›</span>
          </button>
          <button
            className="sheet-root-btn"
            onClick={() => {
              haptic();
              setView("agents");
            }}
          >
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
                  className={
                    "model-item" + (m.id === current?.id ? " active" : "")
                  }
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

// Шаг инструмента (или компактизации) в рассуждениях → { tool, rest } или null.
// Новый формат пишет имя инструмента сам ("web_search: …"); у старых
// сохранённых сообщений строка начинается временем "[09:12:01] Ищу…" —
// время убираем, инструмент определяем по тексту статуса.
function parseStepLine(line) {
  const known = /^(web_search|open_url|calculator|datetime|file_inspect|ask_user|compact):\s?/.exec(
    line,
  );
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

function collectSteps(thinking) {
  const out = [];
  for (const raw of String(thinking ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const step = parseStepLine(line);
    if (step) {
      out.push({
        kind: step.tool === "compact" ? "compact" : "tool",
        tool: step.tool,
        text: step.rest.replace(/^:\s*/, ""),
      });
    } else {
      out.push({ kind: "text", text: line });
    }
  }
  return out;
}

// Размышления — раскрывающийся след хода. Живой след показывает реальные
// шаги инструментов (что именно ищет и какие страницы читает модель),
// у сохранённого ответа он свёрнут в одну строку и не мешает чтению.
function ThinkingBlock({
  thinking,
  open: openProp,
  onToggle,
  live = false,
  ask = null,
  trace = null,
}) {
  const [openLocal, setOpenLocal] = useState(false);
  const steps = useMemo(() => collectSteps(thinking), [thinking]);
  const hasAsk = Boolean(ask?.questions?.length);
  if (!steps.length && !hasAsk) return null;
  const open = openProp ?? openLocal;
  const toggle = onToggle ?? (() => setOpenLocal((v) => !v));
  const shownSteps = live ? steps.slice(-8) : steps;
  return (
    <div
      className={
        "trail" + (open ? " open" : "") + (live ? " trail--live" : "")
      }
    >
      <button
        type="button"
        className="trail-toggle"
        aria-expanded={open}
        onClick={() => {
          haptic();
          toggle();
        }}
      >
        <span className="trail-chev">
          <IconChevron size={13} />
        </span>
        <span>{live ? "Ход размышлений" : "Размышления"}</span>
        {steps.length > 0 && (
          <span className="trail-count">
            {steps.length}{" "}
            {plural(steps.length, "шаг", "шага", "шагов")}
          </span>
        )}
      </button>
      {open && (
        <ol className="trail-list">
          {shownSteps.map((s, i) => (
            <li
              className={
                "trail-step" +
                (s.kind === "tool" ? " trail-step--tool" : "") +
                (s.kind === "compact" ? " trail-step--compact" : "")
              }
              key={i}
            >
              {s.kind !== "text" && (
                <span className="trail-badge">
                  {s.kind === "compact"
                    ? "Компактизация"
                    : (TOOL_TITLE[s.tool] ?? s.tool)}
                </span>
              )}
              <span className="trail-text">{s.text}</span>
            </li>
          ))}
          {hasAsk && (
            <li className="trail-ask">
              <AskTrace ask={ask} trace={trace} />
            </li>
          )}
        </ol>
      )}
    </div>
  );
}

// Блок «Сжатие сессии» (плагин «Сжать диалог»): постоянная запись в ленте
// в стиле размышлений. Внутри — весь скомпактизированный контекст (текст
// чекпоинта) и размер сессии до/после; пока идёт — «Сжимаю…» и «было».
function CompactionBlock({ compaction }) {
  const [open, setOpen] = useState(false);
  const bodyRef = useRef(null);
  // Блок стоит в самом низу ленты: раскрытый текст (.compaction-body)
  // уходит ниже видимой области .chat-scroll, если чат прокручен не до
  // конца — подтягиваем его в вид, иначе кажется, что раскрывать нечего.
  useLayoutEffect(() => {
    if (!open) return;
    bodyRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [open]);
  if (!compaction || !compaction.upto) return null;
  // Зависшее сжатие (>15 минут без результата) — задание потерялось.
  const effective =
    compaction.status === "pending" &&
    compaction.at &&
    Date.now() - Number(compaction.at) > 15 * 60 * 1000
      ? "failed"
      : compaction.status;
  if (effective === "failed") return null;
  const fmt = (n) => `~${Math.max(1, Math.round((Number(n) || 0) / 1000))}k`;
  return (
    <div className={"trail trail--compact" + (open ? " open" : "")}>
      <button
        type="button"
        className="trail-toggle"
        aria-expanded={open}
        onClick={() => {
          haptic();
          setOpen((v) => !v);
        }}
      >
        <span className="trail-chev">
          <IconChevron size={13} />
        </span>
        <span>Сжатие сессии</span>
        {!open && effective === "pending" && (
          <span className="trail-count">Сжимаю…</span>
        )}
      </button>
      {open && (
        <div className="compaction-body" ref={bodyRef}>
          {effective === "pending" ? (
            <span className="compaction-live">
              <span className="compaction-live-dot" />
              Сжимаю…
            </span>
          ) : (
            <span className="compaction-text">{compaction.text}</span>
          )}
          <span className="compaction-size">
            {effective === "pending"
              ? `Было ${fmt(compaction.before)} токенов`
              : `Было ${fmt(compaction.before)} → стало ${fmt(compaction.after)} токенов`}
          </span>
        </div>
      )}
    </div>
  );
}

// Один ответ = один пост: шапка с ядром, документный текст, строка действий.
export function Message({
  m,
  editing,
  editContent,
  onChange,
  onSave,
  onCancel,
  onCopy,
  onEdit,
  onRegenerate,
  regenId,
  modelOptions,
  onRetry,
  fresh,
}) {
  const isUser = m.role === "user";
  const html = useMemo(
    () => (isUser ? "" : markdownToHtml(m.content ?? "")),
    [isUser, m.content],
  );
  if (editing) {
    return (
      <div className="edit-wrap">
        <div className="edit-card">
          <textarea
            value={editContent}
            onChange={(e) => onChange(e.target.value)}
            rows={4}
            autoFocus
            placeholder="Редактируйте сообщение…"
          />
          <div className="edit-actions">
            <button className="edit-cancel" onClick={onCancel}>
              Отмена
            </button>
            <button className="edit-save" onClick={onSave}>
              Отправить
            </button>
          </div>
        </div>
      </div>
    );
  }
  const atts = Array.isArray(m.meta?.attachments) ? m.meta.attachments : null;
  const failed = Boolean(m.meta?.failed);
  // Одна логика: нажал — текст в буфере (само копирование в onCopy).
  const copy = () => {
    haptic();
    onCopy(m.content);
  };
  if (isUser) {
    return (
      <div className={"msg-user" + (fresh ? " enter" : "")}>
        <div className="msg-user-col">
          <Attachments items={atts} />
          <div className="bubble user">{m.content}</div>
          <div className="msg-user-meta">
            {failed ? (
              <span className="msg-fail" title={m.meta?.failReason ?? ""}>
                Не отправлено
                {m.meta?.failReason ? " · " + m.meta.failReason : ""}
              </span>
            ) : (
              <span>{timeHM(m.createdAt)}</span>
            )}
            <div className="msg-user-actions">
              {failed ? (
                <button
                  className="mini-act mini-act--warn"
                  onClick={() => {
                    haptic();
                    onRetry?.();
                  }}
                >
                  <IconRefresh size={13} /> Повторить
                </button>
              ) : (
                <>
                  <button
                    className="mini-act"
                    title="Скопировать"
                    aria-label="Скопировать сообщение"
                    onClick={copy}
                  >
                    <IconCopy size={14} />
                  </button>
                  <button
                    className="mini-act"
                    title="Редактировать"
                    aria-label="Редактировать сообщение"
                    onClick={() => {
                      haptic();
                      onEdit(m.id);
                    }}
                  >
                    <IconPencil size={14} />
                  </button>
                  {onRegenerate && (
                    <button
                      className="mini-act"
                      title="Сгенерировать ответ заново с этого сообщения"
                      aria-label="Сгенерировать ответ заново"
                      onClick={() => {
                        haptic();
                        onRegenerate(m.id);
                      }}
                    >
                      <IconRefresh size={14} />
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }
  const hasAsk = Boolean(m.meta?.ask?.questions?.length);
  const hasContent = html.replace(/<[^>]*>/g, " ").trim().length > 0;
  const metaBits = [
    shortModelName(modelOptions, m.meta?.model),
    m.meta?.reasoningEffort ?? null,
    timeHM(m.createdAt),
  ].filter(Boolean);
  return (
    <article className={"post" + (fresh ? " post--enter" : "")}>
      <header className="post-head">
        <div className="post-id">
          <div className="post-name">SAWAP</div>
          <div className="post-sub">
            {metaBits.length ? metaBits.join(" · ") : "Ассистент"}
          </div>
        </div>
      </header>
      <Attachments items={atts} />
      {m.meta?.thinking || hasAsk ? (
        <ThinkingBlock
          thinking={String(m.meta?.thinking ?? "")}
          ask={hasAsk ? m.meta.ask : null}
          trace={m.meta?.trace ?? null}
        />
      ) : null}
      {hasContent ? (
        <div
          className="post-body md"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : m.meta?.trace && !hasAsk ? (
        <div className="trace-note">{m.meta?.error || "Ход не завершён."}</div>
      ) : null}
      <footer className="post-foot">
        {hasContent && (
          <button
            className="post-act"
            onClick={copy}
          >
            <IconCopy size={14} />
            Копировать
          </button>
        )}
        {onRegenerate && regenId ? (
          <button
            className="post-act"
            onClick={() => {
              haptic();
              onRegenerate(regenId);
            }}
          >
            <IconRefresh size={14} />
            Ещё раз
          </button>
        ) : null}
      </footer>
    </article>
  );
}

// Состояние хода по фактическим данным: подключаюсь, думаю, работаю
// с инструментом, пишу, задерживается. Никаких выдуманных процентов.
function stageOf(turn, busy, hasText, lastTool) {
  if (turn?.askUser?.state === "asked")
    return {
      state: "tool",
      label: "Жду вашего ответа",
      hint: "Ответьте на вопросы над полем ввода.",
    };
  if (hasText)
    return {
      state: "writing",
      label: busy ? "Пишу ответ · связь нестабильна" : "Пишу ответ",
      hint: "",
    };
  if (busy)
    return {
      state: "delay",
      label: "Ответ задерживается",
      hint: "Связь с сервером восстанавливается. Ответ придёт сюда, как только будет готов.",
    };
  if (!turn?.turnId)
    return {
      state: "connecting",
      label: "Подключаюсь",
      hint: "Сообщение уходит на сервер — обычно это мгновение.",
    };
  if (lastTool)
    return {
      state: "tool",
      label: lastTool.text || "Работаю с инструментом",
      hint: "Модель выполняет шаги — их видно ниже.",
    };
  if (turn.thinking)
    return {
      state: "thinking",
      label: "Размышляю",
      hint: "Модель обдумывает запрос. Размышления можно раскрыть.",
    };
  return {
    state: "thinking",
    label: "Думаю",
    hint: "Запрос получен — модель готовит ответ.",
  };
}

// Живой ход: статус этапа + бегущая полоса вместо ядра. Текст растёт
// непрерывно, след шагов сворачивается сам, когда начинается ответ.
export function TurnStage({ turn, stage, shown, elapsed, busy, onStop }) {
  const text = turn?.answerText ?? "";
  const thinking = turn?.thinking ?? "";
  const stepsLen = useMemo(() => collectSteps(thinking).length, [thinking]);
  // Вопрос, на который уже ответили/отменили, пока ход ещё жив: трасса
  // вопроса показывается внутри «Хода размышлений» (не в карточке).
  const liveAskTrace =
    turn?.askUser && turn.askUser.state !== "asked" ? turn.askUser : null;
  const [open, setOpen] = useState(true);
  const started = shown > 0;
  useEffect(() => {
    if (started) setOpen(false);
  }, [started]);
  const html = useMemo(
    () => markdownToHtml(text.slice(0, shown)),
    [text, shown],
  );
  return (
    <article className={"post post--live" + (busy ? " is-busy" : "")}>
      <header className="post-head">
        <div className="post-id">
          <div className="post-name">SAWAP</div>
          <div className="post-sub post-stage" role="status" aria-live="polite">
            <span className="stage-label">{stage.label}</span>
            {elapsed >= 2 && <span className="stage-time">{fmtSec(elapsed)}</span>}
          </div>
        </div>
        {turn?.turnId ? (
          <button
            className="stop-pill"
            onClick={() => {
              haptic();
              onStop?.();
            }}
          >
            <span className="stop-square" />
            Стоп
          </button>
        ) : null}
      </header>
      <div className="stage-rail" aria-hidden="true">
        <span />
      </div>
      {(stepsLen > 0 || liveAskTrace) && (
        <ThinkingBlock
          thinking={thinking}
          ask={liveAskTrace}
          trace={liveAskTrace?.state === "cancelled" ? "stopped" : null}
          open={open}
          onToggle={() => setOpen((v) => !v)}
          live
        />
      )}
      {started ? (
        <div className="post-body md live-md" aria-busy="true">
          <div dangerouslySetInnerHTML={{ __html: html }} />
        </div>
      ) : (
        <p className="wait-hint">{stage.hint}</p>
      )}
      {busy && stage.state !== "delay" && (
        <p className="post-note">
          Можно переключиться на другой чат — ход не остановится.
        </p>
      )}
    </article>
  );
}

// Остановка хода не должна исчезать бесследно: пользователь видит,
// что генерация прекращена, и что делать дальше.
function StoppedPost() {
  return (
    <article className="post post--stopped">
      <header className="post-head">
        <PresenceCore state="stopped" size={32} />
        <div className="post-id">
          <div className="post-name">SAWAP</div>
          <div className="post-sub">Остановлено</div>
        </div>
      </header>
      <p className="wait-hint">
        Генерация остановлена. Можно задать уточняющий вопрос или повторить
        запрос.
      </p>
    </article>
  );
}

export function ErrorPost({ error, onRetry }) {
  if (!error) return null;
  return (
    <article className="post post--error" role="alert">
      <header className="post-head">
        <PresenceCore state="error" size={36} />
        <div className="post-id">
          <div className="post-name">SAWAP</div>
          <div className="post-sub">Ответ не получен</div>
        </div>
      </header>
      <div className="post-body post-error-text">{error}</div>
      <footer className="post-foot">
        <button
          className="post-act post-act--accent"
          onClick={() => {
            haptic();
            onRetry?.();
          }}
        >
          <IconRefresh size={14} />
          Повторить
        </button>
      </footer>
    </article>
  );
}

function Welcome({ onSend }) {
  return (
    <div className="welcome">
      <p className="welcome-sub">Напиши и SAWAP со всем разберется</p>
      <div className="sugg">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            className="sugg-card"
            onClick={() => {
              haptic();
              onSend(s);
            }}
          >
            <span className="sugg-text">{s}</span>
            <span className="sugg-arrow">›</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// Текст, который уходит в чат, когда карточка вопросов отвечается после
// остановки хода: обычное сообщение пользователя + структура в meta.ask.
function askAnswerText(questions, answers) {
  const lines = (questions ?? []).map((q, i) => {
    const a = answers?.[i] ?? {};
    const v = a.selected ?? a.custom ?? "—";
    return `• ${String(q?.question ?? "")} → ${v}`;
  });
  return ["Ответы на вопросы:", ...lines].join("\n");
}

// Индикатор загрузки истории при открытии чата из истории.
function ChatOpening() {
  return (
    <div className="chat-opening" role="status" aria-label="Загрузка диалога">
      <span className="chat-opening-dot" />
      <span className="chat-opening-dot" />
      <span className="chat-opening-dot" />
    </div>
  );
}

// Карточка вопросов ask_user: по одному вопросу, готовые варианты с описаниями
// и всегда последним «Свой ответ» с полем ввода.
// mode "live" — ход ждёт ответа, ответ уходит на сервер (onSubmit → answerQuestion);
// mode "idle" — ход остановлен, ответ станет обычным сообщением в новом ходе.
// onCancel — полная отмена вопросов: ход останавливается, карточку больше не показываем.
export function AskCard({ ask, mode, busy, onSubmit, onCancel }) {
  const questions = Array.isArray(ask?.questions) ? ask.questions : [];
  const [idx, setIdx] = useState(0);
  const [answers, setAnswers] = useState(() =>
    questions.map(() => ({ selected: null, custom: "" })),
  );
  // Номер вопроса, где открыт «Свой ответ» (−1 — нигде).
  const [customAt, setCustomAt] = useState(-1);
  if (!questions.length) return null;
  const q = questions[idx] ?? {};
  const cur = answers[idx] ?? { selected: null, custom: "" };
  const answered = (a) => Boolean(a?.selected || String(a?.custom ?? "").trim());
  const canNext = answered(cur);
  const last = idx === questions.length - 1;
  const allDone = answers.every(answered);
  const showCustom = customAt === idx || Boolean(String(cur.custom).trim());
  const pick = (label) =>
    setAnswers((prev) =>
      prev.map((a, i) => (i === idx ? { selected: label, custom: "" } : a)),
    );
  const setCustom = (v) =>
    setAnswers((prev) =>
      prev.map((a, i) => (i === idx ? { selected: null, custom: v } : a)),
    );
  const build = () =>
    questions.map((qq, i) => {
      const a = answers[i] ?? {};
      return {
        header: qq?.header ?? null,
        question: String(qq?.question ?? ""),
        ...(a.selected
          ? { selected: a.selected }
          : { custom: String(a.custom ?? "").trim() }),
      };
    });
  const submit = () => {
    if (!last || !allDone || busy) return;
    haptic();
    onSubmit?.(build());
  };
  return (
    <section
      className={"ask-card" + (mode === "idle" ? " ask-card--idle" : "")}
      aria-label="Вопросы SAWAP"
    >
      <div className="ask-head">
        <span className="ask-kicker">
          {mode === "live" ? "SAWAP спрашивает" : "Вопрос без ответа"}
        </span>
        <span className="ask-count">
          {idx + 1} из {questions.length}
        </span>
      </div>
      {questions.length > 1 && (
        <div className="ask-dots" aria-hidden="true">
          {questions.map((_, i) => (
            <span
              key={i}
              className={
                "ask-dot" +
                (i === idx ? " on" : "") +
                (answered(answers[i]) ? " done" : "")
              }
            />
          ))}
        </div>
      )}
      {q.header ? <div className="ask-topic">{q.header}</div> : null}
      <div className="ask-q">{q.question}</div>
      <div className="ask-options" role="radiogroup" aria-label={q.question}>
        {(Array.isArray(q.options) ? q.options : []).map((o, i) => (
          <button
            key={i}
            type="button"
            className={"ask-opt" + (cur.selected === o.label ? " on" : "")}
            disabled={busy}
            onClick={() => {
              haptic();
              setCustomAt(-1);
              pick(o.label);
            }}
          >
            <span className="ask-radio" aria-hidden="true" />
            <span className="ask-opt-text">
              <span className="ask-opt-label">{o.label}</span>
              {o.description ? (
                <span className="ask-opt-desc">{o.description}</span>
              ) : null}
            </span>
          </button>
        ))}
        <div className={"ask-opt ask-opt--custom" + (showCustom ? " on" : "")}>
          <button
            type="button"
            className="ask-custom-row"
            disabled={busy}
            onClick={() => {
              haptic();
              setCustomAt(idx);
            }}
          >
            <span className="ask-radio" aria-hidden="true" />
            <span className="ask-opt-label">Свой ответ</span>
          </button>
          {showCustom && (
            <textarea
              className="ask-custom-input"
              rows={2}
              autoFocus
              value={cur.custom}
              disabled={busy}
              placeholder="Напишите свой вариант…"
              onChange={(e) => setCustom(e.target.value)}
            />
          )}
        </div>
      </div>
      <div className="ask-foot">
        <div className="ask-foot-left">
          <button
            type="button"
            className="ask-cancel"
            disabled={busy}
            onClick={() => {
              haptic();
              onCancel?.();
            }}
          >
            Отмена
          </button>
          {idx > 0 && (
            <button
              type="button"
              className="ask-back"
              onClick={() => {
                haptic();
                setIdx(idx - 1);
              }}
            >
              Назад
            </button>
          )}
        </div>
        <button
          type="button"
          className="ask-next"
          disabled={busy || (last ? !allDone : !canNext)}
          onClick={() => {
            if (last) submit();
            else {
              haptic();
              setIdx(idx + 1);
            }
          }}
        >
          {busy ? "Отправляю…" : last ? "Отправить" : "Далее"}
        </button>
      </div>
    </section>
  );
}

// Read-only блок вопросов в ленте: фиксирует, что модель спросила, даже
// если ход оборвался (остановка/таймаут/ошибка). Показывается ВСЕГДА
// внутри блока размышлений (ThinkingBlock): пока вопрос ждёт ответа,
// над композером живёт интерактивная карточка AskCard, а после ответа
// или отмены окно вопросов сворачивается в трассу «Хода размышлений».
export function AskTrace({ ask, trace }) {
  const questions = Array.isArray(ask?.questions) ? ask.questions : [];
  if (!questions.length) return null;
  const answers = Array.isArray(ask?.answers) ? ask.answers : [];
  const state = trace ?? ask?.state ?? null;
  const chip =
    state === "answered" || (!trace && ask?.answers?.length)
      ? "Ответ получен"
      : state === "expired"
        ? "Время вышло"
        : state === "stopped"
          ? "Остановлено"
          : "Ответ не получен";
  const chipCls =
    state === "answered" || (!trace && ask?.answers?.length)
      ? "ask-trace-chip ask-trace-chip--ok"
      : state === "stopped"
        ? "ask-trace-chip ask-trace-chip--warn"
        : "ask-trace-chip ask-trace-chip--bad";
  return (
    <div className="ask-trace">
      <div className="ask-trace-head">
        <span className="ask-trace-title">Вопросы SAWAP</span>
        <span className={chipCls}>{chip}</span>
      </div>
      {questions.map((q, i) => {
        const a = answers[i] ?? null;
        const chosen = a?.selected ?? null;
        const own = String(a?.custom ?? "").trim();
        const opts = Array.isArray(q?.options) ? q.options : [];
        return (
          <div key={i} className="ask-trace-item">
            <div className="ask-trace-q">
              <span className="ask-trace-num">{i + 1}</span>
              <span>{q?.question}</span>
            </div>
            {opts.length || own ? (
              <ul className="ask-trace-opts">
                {opts.map((o, j) => {
                  const label = String(o?.label ?? o);
                  const on = chosen != null && String(chosen) === label;
                  return (
                    <li key={j} className={on ? "on" : ""}>
                      {label}
                    </li>
                  );
                })}
                {own ? <li className="on custom">Свой ответ: {own}</li> : null}
              </ul>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export default function Chat({
  messages,
  conversationId,
  opening = false,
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
  askCard,
  askBusy,
  onAnswerAsk,
  onDismissAsk,
  serverBusy,
  stoppedAt,
  modelOptions,
  modelSel,
  onPickModel,
  ctxInfo,
  compaction,
  onCompaction,
}) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState([]);
  const [menuOpen, setMenuOpen] = useState(false);
  // Плагины: заметка о результате (транзиентная) и флаг запроса сжатия.
  const [pluginNote, setPluginNote] = useState("");
  const [compactBusy, setCompactBusy] = useState(false);
  // Попап настроек MCP-инструментов (меню «+»): открывается и закрывается
  // ТОЛЬКО явным кликом/тапом по пункту — hover-логика на мобильных
  // схлопывала попап сразу после тапа (pointerleave после pointerup).
  const [mcpOpen, setMcpOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [attachBusy, setAttachBusy] = useState(false);

  const [attachError, setAttachError] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  // Заметка плагина гаснет сама — это не ошибка, а статус.
  useEffect(() => {
    if (!pluginNote) return;
    const t = setTimeout(() => setPluginNote(""), 3000);
    return () => clearTimeout(t);
  }, [pluginNote]);
  const taRef = useRef(null);
  const scrollRef = useRef(null);
  const cameraInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const attachWrapRef = useRef(null);
  const modelWrapRef = useRef(null);

  // Лента не выдёргивает пользователя из истории: автопрокрутка работает,
  // только пока он у нижнего края. Иначе появляется чип «вниз».
  const pinnedRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    const pinned = gap < 96;
    pinnedRef.current = pinned;
    setShowJump(!pinned);
  };
  const jumpToBottom = () => {
    haptic();
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    pinnedRef.current = true;
    setShowJump(false);
  };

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
  // При закрытии меню «+» — закрываем и вложенные попапы.
  useEffect(() => {
    if (!menuOpen) {
      setMcpOpen(false);
      setToolsOpen(false);
      setSkillsOpen(false);
    }
  }, [menuOpen]);

  const liveText = liveTurn?.answerText ?? "";
  const liveThinking = liveTurn?.thinking ?? "";
  const liveSteps = useMemo(() => collectSteps(liveThinking), [liveThinking]);
  const liveLastTool = useMemo(
    () => [...liveSteps].reverse().find((s) => s.kind === "tool") ?? null,
    [liveSteps],
  );
  const stage = useMemo(
    () =>
      sending
        ? stageOf(liveTurn, serverBusy, liveText.length > 0, liveLastTool)
        : null,
    [sending, liveTurn, serverBusy, liveText.length, liveLastTool],
  );
  const shown = useReveal(liveText, Boolean(sending));
  const elapsed = useElapsed(liveTurn?.startedAt, Boolean(sending));

  // Карточка ask_user над композером: пока ход ждёт ответа — живая
  // (ответ уходит на сервер); после остановки хода — из истории, и ответ на
  // неё становится обычным сообщением нового хода.
  const liveAsk = sending ? liveTurn?.askUser : null;
  const liveAskActive = liveAsk?.state === "asked";
  const askForCard = liveAskActive ? liveAsk : !sending ? askCard : null;
  const askMode = liveAskActive ? "live" : "idle";
  const askKey = askForCard
    ? `${askMode}:${askForCard.askedAt}:${askForCard.questions?.length}`
    : null;

  useEffect(() => {
    if (sending) {
      pinnedRef.current = true;
      setShowJump(false);
    }
  }, [sending]);

  useLayoutEffect(() => {
    if (!pinnedRef.current) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, sending, shown, liveThinking.length, error]);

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
  // Плагин «Сжать диалог»: ручная компактизация истории текущего чата.
  // Подтверждение — сам блок «Сжатие сессии», он появляется сразу.
  const runCompact = async () => {
    if (compactBusy) return;
    haptic();
    if (!conversationId) {
      setPluginNote("Сначала отправьте сообщение");
      return;
    }
    setCompactBusy(true);
    try {
      const r = await compactConversation(conversationId);
      if (r?.queued) {
        onCompaction?.({
          status: "pending",
          before: ctxInfo?.tokens ?? Number(r.before) ?? 0,
          upto: r.upto,
          at: Date.now(),
        });
      } else {
        setPluginNote(
          r?.reason === "running"
            ? "Сжатие уже выполняется"
            : "Нечего сжимать",
        );
      }
    } catch (e) {
      setPluginNote(errorText(e));
    } finally {
      setCompactBusy(false);
      setMenuOpen(false);
      setPluginsOpen(false);
    }
  };

  const submit = () => {
    const t = text.trim();
    if ((!t && !pending.length) || sending || opening) return;
    haptic();
    setAttachError("");
    setText("");
    const atts = pending;
    setPending([]);
    setMenuOpen(false);
    requestAnimationFrame(autosize);
    pinnedRef.current = true;
    setShowJump(false);
    onSend(t, atts.length ? atts : null);
  };
  const addFiles = async (fileList) => {
    setMenuOpen(false);
    const files = Array.from(fileList ?? []);
    if (!files.length) return;
    setAttachBusy(true);
    setAttachError("");
    try {
      const next = [];
      let total = totalAttachmentChars(pending);
      for (const f of files) {
        if (pending.length + next.length >= MAX_ATTACHMENTS) break;
        try {
          const a = await toAttachment(f);
          const add = totalAttachmentChars([a]);
          if (total + add > MAX_TOTAL_ATTACHMENT_CHARS) {
            setAttachError("Вложения слишком большие");
            break;
          }
          total += add;
          next.push(a);
        } catch (e) {
          setAttachError(
            e?.message === "too-big"
              ? "Файл слишком большой"
              : "Такой файл прикрепить нельзя",
          );
        }
      }
      if (next.length) {
        haptic();
        setPending((p) => [...p, ...next].slice(0, MAX_ATTACHMENTS));
      }
    } finally {
      setAttachBusy(false);
    }
  };
  const isEmpty = messages.length === 0 && !sending && !opening;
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

  // Свежие сообщения: анимируются только они, история появляется сразу.
  const seenRef = useRef(null);
  if (seenRef.current === null) {
    seenRef.current = new Set(messages.map((m) => String(m.id)));
  }
  const isFresh = (id) => !seenRef.current.has(String(id));
  useEffect(() => {
    for (const m of messages) seenRef.current.add(String(m.id));
  }, [messages]);
  // Для «Ещё раз» у ответа нужен ближайший предшествующий вопрос.
  const regenFor = useMemo(() => {
    const map = new Map();
    let lastUser = null;
    for (const m of messages) {
      if (m.role === "user") lastUser = m.id;
      else map.set(String(m.id), lastUser);
    }
    return map;
  }, [messages]);

  return (
    <>
      <div
        className={"aurora aurora--" + (stage?.state ?? "idle")}
        aria-hidden="true"
      >
        <span className="a1" />
        <span className="a2" />
      </div>
      <div
        className="chat-scroll"
        ref={scrollRef}
        onScroll={onScroll}
        role="log"
        aria-label="Диалог"
      >
        <div className="chat-inner">
          {opening && <ChatOpening />}
          {isEmpty && <Welcome onSend={onSend} />}
          {messages.map((m) => (
            <React.Fragment key={m.id}>
              <Message
                m={m}
                editing={m.id === editingId}
                editContent={editContent}
                onChange={onEditChange}
                onSave={() => onEditSave(m.id, editContent)}
                onCancel={onEditCancel}
                onCopy={onCopy}
                onEdit={onEditMessage}
                onRegenerate={onRegenerate}
                regenId={regenFor.get(String(m.id)) ?? null}
                modelOptions={modelOptions}
                onRetry={onRetry}
                fresh={isFresh(m.id)}
              />
              {compaction && String(m.id) === String(compaction.upto) && (
                <CompactionBlock compaction={compaction} />
              )}
            </React.Fragment>
          ))}
          {compaction &&
            !messages.some((m) => String(m.id) === String(compaction.upto)) && (
              <CompactionBlock compaction={compaction} />
            )}
          {sending && stage && (
            <TurnStage
              turn={liveTurn}
              stage={stage}
              shown={shown}
              elapsed={elapsed}
              busy={Boolean(serverBusy)}
              onStop={onStopTurn}
            />
          )}
          {!sending && stoppedAt ? <StoppedPost /> : null}
          <ErrorPost error={error} onRetry={onRetry} />
        </div>
      </div>

      <div className="composer-stack" style={{ "--accent": ACCENT }}>
        <button
          className={"jump-chip" + (showJump ? " show" : "")}
          onClick={jumpToBottom}
          aria-label="К последнему сообщению"
        >
          <IconArrowDown size={14} />
          {sending ? "Новый текст" : "Вниз"}
        </button>
        {ctxInfo && (
          <div className="ctx-row" aria-label="Контекст диалога">
            <span className="ctx-row-bar">
              <span
                className={"ctx-row-fill" + ctxCls}
                style={{ width: `${ctxPct}%` }}
              />
            </span>
            <span className="ctx-row-label">Контекст: {ctxLabel}</span>
          </div>
        )}
        {(attachError || pluginNote) && (
          <div className="attach-error">{attachError || pluginNote}</div>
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
        {askForCard ? (
          <AskCard
            key={askKey}
            ask={askForCard}
            mode={askMode}
            busy={askMode === "live" ? Boolean(askBusy) : false}
            onSubmit={(answers) => {
              if (askMode === "live") onAnswerAsk?.(liveTurn?.turnId, answers);
              else
                onSend(askAnswerText(askForCard.questions, answers), null, {
                  questions: askForCard.questions,
                  answers,
                });
            }}
            // В live передаём turnId живого хода; в idle сервер сам находит ход по conversationId.
            // askedAt — ключ optimistic-скрытия (чтобы sweep не воскресил ту же карточку).
            onCancel={() =>
              onDismissAsk?.(
                askMode === "live" ? liveTurn?.turnId : undefined,
                askForCard?.askedAt,
              )
            }
          />
        ) : null}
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
              title={sending ? "Дождитесь ответа" : "Прикрепить"}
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
                      {[
                        "Веб-поиск",
                        "Чтение страниц",
                        "Калькулятор",
                        "Дата и время",
                        "Файлы",
                        "Вопросы",
                      ].map((title) => (
                        <div className="mcp-row" key={title}>
                          <span className="mcp-row-text">
                            <span className="mcp-row-title">{title}</span>
                          </span>
                        </div>
                      ))}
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
                <div className={"mcp-item" + (pluginsOpen ? " open" : "")}>
                  <button
                    className="mcp-item-btn"
                    aria-expanded={pluginsOpen}
                    onClick={() => {
                      setMcpOpen(false);
                      setToolsOpen(false);
                      setSkillsOpen(false);
                      setPluginsOpen((v) => !v);
                    }}
                  >
                    Плагины
                    <span className="mcp-item-hint">›</span>
                  </button>
                  {pluginsOpen && (
                    <div className="mcp-pop" onClick={(e) => e.stopPropagation()}>
                      <button
                        className="mcp-row mcp-row-btn"
                        disabled={compactBusy}
                        onClick={runCompact}
                      >
                        <span className="mcp-row-text">
                          <span className="mcp-row-title">Сжать диалог</span>
                        </span>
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
            aria-label="Сообщение"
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
              title={
                liveTurn?.turnId
                  ? "Остановить ответ"
                  : "Дождитесь подключения"
              }
            >
              <span className="stop-square" />
            </button>
          ) : (
            <button
              className="send"
              onClick={submit}
              disabled={opening || (!text.trim() && !pending.length)}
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
