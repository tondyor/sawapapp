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
  IconChevron,
} from "./icons.jsx";
import { splitLinks } from "../lib/format.js";
import { RichText, plainTextFrom } from "./RichText.jsx";
import { splitDiagramBlocks } from "../diagrams/index.js";
import { haptic } from "../lib/tg.js";
import {
  DOC_ACCEPT,
  MAX_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_CHARS,
  toAttachment,
  totalAttachmentChars,
} from "../lib/attach.js";
import {
  effortLabel,
  effortLabelForModel,
  shortModelName,
} from "../lib/models.js";
import { compactConversation, errorText, fetchSkills } from "../lib/api.js";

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
  read_skill: "Изучить навык",
  ask_user: "Вопрос",
  visualize: "Диаграмма",
};

// Открыть ссылку вне Mini App: в Telegram — штатный openLink (внешний
// браузер), вне Telegram — обычное window.open.
export function openLink(url) {
  try {
    const tgw = window.Telegram?.WebApp;
    if (tgw?.openLink) {
      tgw.openLink(url);
      return;
    }
  } catch (_) {}
  window.open(url, "_blank", "noopener,noreferrer");
}

// Плоский текст с кликабельными URL — для сообщений пользователя и
// размышлений (там нет markdown-рендера). Ссылки открываются через openLink.
function LinkedText({ text }) {
  const parts = useMemo(() => splitLinks(text), [text]);
  return (
    <>
      {parts.map((p, i) =>
        typeof p === "string" ? (
          p
        ) : (
          <a
            key={i}
            className="chat-link"
            href={p.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              e.preventDefault();
              haptic();
              openLink(p.url);
            }}
          >
            {p.text}
          </a>
        ),
      )}
    </>
  );
}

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

// Список моделей и уровней рассуждений для пункта «Модели» в меню «+».
function ModelList({ options, model, effort, onPick }) {
  const current = options.find((m) => m.id === model) ?? options[0] ?? null;
  // Пока пользователь не выбрал уровень — подсвечиваем дефолт модели
  // (сервер применит его же: resolveSelection -> defaultEffort).
  const activeEffort = effort ?? current?.defaultEffort ?? null;
  // Отдельное меню на каждую модель: тап по модели раскрывает её уровни.
  const [expanded, setExpanded] = useState(current?.id ?? null);
  return (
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
                        title={effortLabel(m.efforts, e)}
                        onClick={() => {
                          haptic();
                          // Уровень приводится к набору выбранной модели.
                          const eff = m.efforts.includes(e)
                            ? e
                            : m.defaultEffort;
                          onPick(m.id, eff);
                        }}
                      >
                        {effortLabel(m.efforts, e)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
    </div>
  );
}

// Список агентов для пункта «Агенты» в меню «+». Пока доступен только
// «Помощник» — он выбран по умолчанию, остальные помечены как «скоро».
function AgentsList() {
  const AGENTS = [
    { name: "Помощник", active: true },
    { name: "Дизайнер", soon: true },
    { name: "Маркетолог", soon: true },
    { name: "Программист", soon: true },
  ];
  return (
    <div className="agents-row">
      {AGENTS.map((a) => (
        <button
          key={a.name}
          className={"agent-dummy" + (a.active ? " active" : "")}
          type="button"
          disabled={a.soon}
          aria-current={a.active ? "true" : undefined}
        >
          <span>{a.name}</span>
          {a.soon ? <span className="attach-soon">скоро</span> : null}
          {a.active ? <span className="agent-check">✓</span> : null}
        </button>
      ))}
    </div>
  );
}

// Шаг инструмента (или компактизации) в рассуждениях → { tool, rest } или null.
// Новый формат пишет имя инструмента сам ("web_search: …"); у старых
// сохранённых сообщений строка начинается временем "[09:12:01] Ищу…" —
// время убираем, инструмент определяем по тексту статуса.
function parseStepLine(line) {
  const known = /^(web_search|open_url|calculator|datetime|file_inspect|read_skill|ask_user|compact|visualize):\s?/.exec(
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
          {steps.map((s, i) => (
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
              <span className="trail-text">
                <LinkedText text={s.text} />
              </span>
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
  const parts = useMemo(
    () => (isUser ? [] : splitDiagramBlocks(m.content ?? "")),
    [isUser, m.content],
  );
  const hasContent =
    !isUser &&
    parts.some((p) =>
      p.kind === "diagram" ? true : p.content.replace(/<[^>]*>/g, " ").trim().length > 0,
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
    onCopy(plainTextFrom(m.content ?? ""));
  };
  if (isUser) {
    return (
      <div className={"msg-user" + (fresh ? " enter" : "")}>
        <div className="msg-user-col">
          <Attachments items={atts} />
          <div className="bubble user">
            <LinkedText text={m.content} />
          </div>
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
  const metaBits = [
    shortModelName(modelOptions, m.meta?.model),
    effortLabelForModel(
      modelOptions,
      m.meta?.model,
      m.meta?.reasoningEffort,
    ),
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
        <RichText text={m.content ?? ""} className="post-body md" />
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

// Состояние хода ТОЛЬКО по фактическим данным сервера: стадия телефона,
// номер перевыдачи, ошибка доставки, наличие токенов. Никаких выдумок.
function stageOf(turn, busy, hasText, lastTool) {
  if (turn?.status === "stopping" || turn?.stopPending)
    return {
      state: "stopping",
      label: "Останавливаю…",
      hint: "Ход остановлен — подтверждение придёт от сервера.",
    };
  if (turn?.askUser?.state === "asked")
    return {
      state: "tool",
      label: "Жду вашего ответа",
      hint: "Ответьте на вопросы над полем ввода.",
    };
  if (hasText)
    return {
      state: "writing",
      label: turn?.resent
        ? `Пишу ответ · перевыдача №${turn.resent}`
        : "Пишу ответ",
      hint: "",
    };
  if (turn?.stage === "advancing")
    return {
      state: "finishing",
      label: "Завершаю",
      hint: "Ответ получен от модели — сохраняется в чат.",
    };
  if (turn?.resent)
    return {
      state: "retry",
      label: `Перевыдача №${turn.resent}`,
      hint: "Сервер перезапустил задание: исполнитель молчал дольше лимита. Прежняя попытка отменяется.",
    };
  if (turn?.relayError)
    return {
      state: "delay",
      label: "Сервер не принял задание",
      hint: "Исполнитель недоступен — сервер повторит отправку автоматически.",
    };
  if (busy)
    return {
      state: "delay",
      label: "Ответ задерживается",
      hint: "Новых токенов нет больше минуты. Сервер сам повторит задание, если исполнитель молчит.",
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
  if (turn?.thinking)
    return {
      state: "thinking",
      label: "Размышляю",
      hint: "Модель обдумывает запрос. Размышления можно раскрыть.",
    };
  return {
    state: "thinking",
    label: "Запрос у модели",
    hint: "",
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
            disabled={stage.state === "stopping"}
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
        <RichText text={text.slice(0, shown)} className="post-body md live-md" />
      ) : stage.hint ? (
        <p className="wait-hint">{stage.hint}</p>
      ) : null}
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

// Первую секунду после появления чата карточки-подсказки некликабельны:
// тап, которым пользователь пролистывает/пропускает заставку, не должен
// случайно отправить вариант, оказавшийся под пальцем.
const SUGGESTIONS_LOCK_MS = 1000;

function Welcome({ onSend, visible = true }) {
  const [locked, setLocked] = useState(true);
  useEffect(() => {
    if (!visible) {
      setLocked(true);
      return undefined;
    }
    setLocked(true);
    const t = setTimeout(() => setLocked(false), SUGGESTIONS_LOCK_MS);
    return () => clearTimeout(t);
  }, [visible]);
  return (
    <div className="welcome">
      <div className="sugg">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            className="sugg-card"
            disabled={locked}
            aria-disabled={locked || undefined}
            onClick={() => {
              if (locked) return;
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
  const submit = async () => {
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
        <div className="ask-head-left">
          {mode === "idle" && (
            <span className="ask-kicker">Вопрос без ответа</span>
          )}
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
        </div>
        <span className="ask-count">
          {idx + 1} из {questions.length}
        </span>
      </div>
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
  draftKey = "default",
  drafts,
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
  visible = true,
}) {
  const [text, setText] = useState(() => drafts?.get(draftKey)?.text ?? "");
  const [pending, setPending] = useState(() => drafts?.get(draftKey)?.pending ?? []);
  const draftRef = useRef({ text, pending });
  draftRef.current = { text, pending };
  useEffect(() => () => {
    drafts?.set(draftKey, draftRef.current);
  }, [drafts, draftKey]);
  const [menuOpen, setMenuOpen] = useState(false);
  // Меню «+» остаётся в DOM ещё 0.5с после закрытия — доигрывает выезд вправо.
  const [menuMounted, setMenuMounted] = useState(false);
  // Плагины: заметка о результате (транзиентная) и флаг запроса сжатия.
  const [pluginNote, setPluginNote] = useState("");
  const [compactBusy, setCompactBusy] = useState(false);
  // Попап настроек MCP-инструментов (меню «+»): открывается и закрывается
  // ТОЛЬКО явным кликом/тапом по пункту — hover-логика на мобильных
  // схлопывала попап сразу после тапа (pointerleave после pointerup).
  const [toolsOpen, setToolsOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [skills, setSkills] = useState([]);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [attachBusy, setAttachBusy] = useState(false);

  const [attachError, setAttachError] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);
  // Заметка плагина гаснет сама — это не ошибка, а статус.
  useEffect(() => {
    if (!pluginNote) return;
    const t = setTimeout(() => setPluginNote(""), 3000);
    return () => clearTimeout(t);
  }, [pluginNote]);

  // Скиллы загружаем один раз при открытии композера; ошибки не мешают чату.
  useEffect(() => {
    let alive = true;
    fetchSkills()
      .then((r) => {
        if (!alive) return;
        setSkills(Array.isArray(r?.skills) ? r.skills : []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const taRef = useRef(null);
  const scrollRef = useRef(null);
  const cameraInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const attachWrapRef = useRef(null);

  // Лента не выдёргивает пользователя из истории: автопрокрутка работает,
  // только пока он у нижнего края. Иначе появляется чип «вниз».
  const pinnedRef = useRef(true);
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedRef.current = gap < 96;
  };
  // Ссылки в ответах агента приходят готовым HTML (markdown-рендер): клики
  // ловим делегированием и открываем через openLink, как в LinkedText.
  const onFeedClick = (e) => {
    const a = e.target?.closest?.("a[href]");
    if (!a) return;
    e.preventDefault();
    haptic();
    openLink(a.getAttribute("href"));
  };

  // Держим меню смонтированным на время анимации закрытия (0.5с).
  useEffect(() => {
    if (menuOpen) {
      setMenuMounted(true);
      return;
    }
    if (!menuMounted) return;
    const t = setTimeout(() => setMenuMounted(false), 500);
    return () => clearTimeout(t);
  }, [menuOpen, menuMounted]);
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
  // При закрытии меню «+» — закрываем и вложенные попапы.
  useEffect(() => {
    if (!menuOpen) {

      setToolsOpen(false);
      setSkillsOpen(false);
      setPluginsOpen(false);
      setModelsOpen(false);
      setAgentsOpen(false);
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
    ? `${askMode}:${askForCard.nonce ?? askForCard.askedAt}:${askForCard.questions?.length}`
    : null;

  useEffect(() => {
    if (sending) {
      pinnedRef.current = true;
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

  const submit = async () => {
    const t = text.trim();
    if ((!t && !pending.length) || sending || opening) return;
    haptic();
    setAttachError("");
    const atts = pending;
    setMenuOpen(false);
    requestAnimationFrame(autosize);
    pinnedRef.current = true;
    const accepted = await onSend(t, atts.length ? atts : null);
    if (accepted) {
      drafts?.delete(draftKey);
      draftRef.current = { text: "", pending: [] };
      setText((current) => current.trim() === t ? "" : current);
      setPending((current) => current === atts ? [] : current);
    }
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
        className="chat-scroll"
        ref={scrollRef}
        onScroll={onScroll}
        onClick={onFeedClick}
        role="log"
        aria-label="Диалог"
      >
        <div className="chat-inner">
          {isEmpty && <Welcome onSend={onSend} visible={visible} />}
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
              if (askMode === "live") onAnswerAsk?.(liveTurn?.turnId, askForCard.nonce, answers);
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
            {menuMounted && (
              <div className={"attach-menu" + (menuOpen ? "" : " closing")}>
                <button type="button" disabled>
                  <span>Сделать фото</span>
                  <span className="attach-soon">скоро</span>
                </button>
                <button type="button" disabled>
                  <span>Изображения и файлы</span>
                  <span className="attach-soon">скоро</span>
                </button>
                <div className="mcp-item">
                  {/* MCP пока пуст: без доступных инструментов пункт некликабелен. */}
                  <button className="mcp-item-btn" type="button" disabled>
                    MCP
                    <span className="attach-soon">скоро</span>
                  </button>
                </div>
                <div className={"mcp-item" + (toolsOpen ? " open" : "")}>
                  <button
                    className="mcp-item-btn"
                    aria-expanded={toolsOpen}
                    onClick={() => {

                      setSkillsOpen(false);
                      setModelsOpen(false);
                      setAgentsOpen(false);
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
                        "Изучить навык",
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

                      setToolsOpen(false);
                      setModelsOpen(false);
                      setAgentsOpen(false);
                      setSkillsOpen((v) => !v);
                    }}
                  >
                    Скиллы
                    <span className="mcp-item-hint">›</span>
                  </button>
                  {skillsOpen && (
                    <div className="mcp-pop" onClick={(e) => e.stopPropagation()}>
                      {skills.length ? (
                        skills.map((s) => (
                          <div className="mcp-row" key={s.slug}>
                            <span className="mcp-row-text">
                              <span className="mcp-row-title">{s.name}</span>
                            </span>
                          </div>
                        ))
                      ) : (
                        <div className="mcp-skills-empty">Пока нет скиллов</div>
                      )}
                    </div>
                  )}
                </div>
                <div className={"mcp-item" + (pluginsOpen ? " open" : "")}>
                  <button
                    className="mcp-item-btn"
                    aria-expanded={pluginsOpen}
                    onClick={() => {

                      setToolsOpen(false);
                      setSkillsOpen(false);
                      setModelsOpen(false);
                      setAgentsOpen(false);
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
                <div className={"mcp-item" + (modelsOpen ? " open" : "")}>
                  <button
                    className="mcp-item-btn"
                    aria-expanded={modelsOpen}
                    onClick={() => {

                      setToolsOpen(false);
                      setSkillsOpen(false);
                      setPluginsOpen(false);
                      setAgentsOpen(false);
                      setModelsOpen((v) => !v);
                    }}
                  >
                    Модели
                    <span className="mcp-item-hint">›</span>
                  </button>
                  {modelsOpen && (
                    <div
                      className="mcp-pop models-pop"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <ModelList
                        options={modelOptions}
                        model={modelSel?.model}
                        effort={modelSel?.effort}
                        onPick={onPickModel}
                      />
                    </div>
                  )}
                </div>
                <div className={"mcp-item" + (agentsOpen ? " open" : "")}>
                  <button
                    className="mcp-item-btn"
                    aria-expanded={agentsOpen}
                    onClick={() => {

                      setToolsOpen(false);
                      setSkillsOpen(false);
                      setPluginsOpen(false);
                      setModelsOpen(false);
                      setAgentsOpen((v) => !v);
                    }}
                  >
                    Агенты
                    <span className="mcp-item-hint">›</span>
                  </button>
                  {agentsOpen && (
                    <div className="mcp-pop" onClick={(e) => e.stopPropagation()}>
                      <AgentsList />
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
              disabled={!liveTurn?.turnId || liveTurn?.status === "stopping" || liveTurn?.stopPending}
              aria-label="Остановить"
              title={
                liveTurn?.status === "stopping" || liveTurn?.stopPending
                  ? "Останавливаю — ждём подтверждения сервера"
                  : liveTurn?.turnId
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
              disabled={opening || Boolean(askCard) || (!text.trim() && !pending.length)}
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
