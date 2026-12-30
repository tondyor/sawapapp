import React, { useEffect, useState, useRef, useCallback } from "react";
import { IconCompose } from "./components/icons.jsx";
import Chat from "./components/Chat.jsx";
import Intro from "./components/Intro.jsx";
import { initTelegram, haptic } from "./lib/tg.js";
import {
  fetchHistory,
  fetchConversations,
  deleteConversation,
  renameConversation,
  compactConversation,
  editMessage as editMsg,
  errorText,
  fetchUserTools,
  fetchMe,
  retryAmbiguous,
} from "./lib/api.js";
import {
  loadCachedOptions,
  refreshModelOptions,
  loadSelection,
  saveSelection,
  clearSelection,
  clampEffort,
  fmtTokens,
  contextWindowOf,
} from "./lib/models.js";
import { openConversationHistory, mergeFinalIntoHistory } from "./lib/openChat.js";
import { markFailedSend } from "./lib/failedSend.js";
import { applyStopResponse } from "./lib/turnControl.js";
import Drawer from "./components/Drawer.jsx";
import ProfileSheet, { userInitials } from "./components/ProfileSheet.jsx";
import Avatar from "./components/Avatar.jsx";
import {
  startTurn as apiStartTurn,
  regenerateFrom as apiRegenerateFrom,
  sweepTurns as apiSweepTurns,
  stopTurn as apiStopTurn,
  answerQuestion as apiAnswerQuestion,
  dismissAsk as apiDismissAsk,
} from "./lib/api.js";

// Вопрос, который пользователь отменил на карточке (optimistic hide):
// sweep не должен воскрешать его, пока сервер не подтвердил cancelled.
const isDismissedAsk = (dismissed, cidKey, ask) =>
  Boolean(
    ask &&
      dismissed &&
      String(dismissed.convId) === String(cidKey) &&
      Number(dismissed.askedAt) === Number(ask.askedAt),
  );

function newTurnId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return (
    "t-" +
    Date.now().toString(36) +
    "-" +
    Math.random().toString(36).slice(2, 10)
  );
}

// Контент ещё грузится, видео-заставка уже проиграла: кольцо в центре экрана.
function ChatLoading() {
  return (
    <div className="chat-loading" role="status" aria-label="Загрузка диалога">
      <svg className="chat-loading-ring" viewBox="0 0 48 48" aria-hidden="true">
        <circle className="chat-loading-track" cx="24" cy="24" r="20" />
        <circle className="chat-loading-arc" cx="24" cy="24" r="20" />
      </svg>
    </div>
  );
}

// Шкала контекста в шапке: кольцо заполнения, число токенов и процент.
function CtxMeter({ tokens, windowTokens, pct, estimate }) {
  const safePct = Math.max(0, Math.min(100, Number(pct) || 0));
  const tone = safePct >= 98 ? " crit" : safePct >= 90 ? " warn" : "";
  const circumference = 2 * Math.PI * 9;
  const dash = (safePct / 100) * circumference;
  const pctLabel =
    safePct > 0 && safePct < 1 ? "<1%" : Math.round(safePct) + "%";
  const tokensLabel = fmtTokens(tokens);
  const windowLabel = fmtTokens(windowTokens);
  const aria =
    "Контекст диалога: " +
    (estimate ? "примерно " : "") +
    tokensLabel +
    " из " +
    windowLabel +
    " токенов, " +
    pctLabel;
  return (
    <span className="ctx-meter" role="status" aria-label={aria} title={aria}>
      <svg className="ctx-meter-ring" viewBox="0 0 24 24" aria-hidden="true">
        <circle className="ctx-meter-track" cx="12" cy="12" r="9" />
        <circle
          className={"ctx-meter-arc" + tone}
          cx="12"
          cy="12"
          r="9"
          style={{
            strokeDasharray: dash + " " + circumference,
            opacity: safePct > 0 ? 1 : 0,
          }}
        />
      </svg>
      <span className="ctx-meter-line">
        <span className="ctx-meter-used">
          {estimate ? "≈" : ""}
          {tokensLabel}
        </span>
        <span className="ctx-meter-dot" aria-hidden="true">·</span>
        <span className={"ctx-meter-pct" + tone}>{pctLabel}</span>
      </span>
    </span>
  );
}

export default function App() {
  const [conversationId, setConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  // Ход хранится по чату: параллельные диалоги не делят состояние.
  // Продвижение идёт на сервере (sweepTurns), а не в UI открытого чата.
  const [turnMap, setTurnMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [conversations, setConversations] = useState([]);
  const [editingId, setEditingId] = useState(null);
  const [editContent, setEditContent] = useState("");
  // Доставка ответа временно не идёт: сервер не может достучаться до
  // исполнителя. Показываем спокойный статус вместо немых точек.
  const [serverBusy, setServerBusy] = useState(false);
  // Пользователь остановил ход: показываем след остановки, пока он не
  // отправит следующее сообщение или не сменит чат.
  const [stoppedAt, setStoppedAt] = useState(null);
  // Карточка вопросов ask_user: пока ход ждёт ответа живёт над композером;
  // после остановки хода остаётся активной, пока на неё не ответят.
  const [askCard, setAskCard] = useState(null);
  const [askBusy, setAskBusy] = useState(false);
  // Ручная компактизация («Сжать диалог»): событие для блока «Сжатие сессии»
  // текущего чата. Источник истины — context.compaction из getHistory;
  // sweepTurns приносит живые смены статуса (pending → done).
  const [compaction, setCompaction] = useState(null);
  // Чат открывается оптимистично: сразу видео-заставка, история
  // подгружается следом. opening — пока данные чата в пути.
  const [opening, setOpening] = useState(false);
  const [restoreFailed, setRestoreFailed] = useState(false);
  // Начальная заставка: играет при каждом открытии приложения, тап — пропуск.
  const [introGone, setIntroGone] = useState(false);
  // Видео-заставка при каждом открытии чата (новый или из истории):
  // проигрывается полностью, затем — кольцо, пока контент не готов.
  const [chatSplash, setChatSplash] = useState(null);
  const splashSeq = useRef(0);
  // Модель и уровень рассуждений (значок «S»): список с сервера + выбор
  // пользователя, применяется к следующему сообщению, живёт в localStorage.
  const [modelOptions, setModelOptions] = useState(() => loadCachedOptions());
  const [modelSel, setModelSel] = useState(() => loadSelection());
  // Подтверждение удаления диалога: { id, title } | null
  const [confirmDelete, setConfirmDelete] = useState(null);
  // Текущий размер контекста открытого диалога: реальный prompt последнего
  // ответа (meta.tokens.prompt) либо серверная оценка (isEstimate).
  const [ctxInfo, setCtxInfo] = useState(null);
  // Ручное переименование диалога из шапки и плагин «Сжать диалог»:
  // подтверждение вызывается только после тапа по строке контекста.
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [compactHint, setCompactHint] = useState(false);
  const [confirmCompact, setConfirmCompact] = useState(false);
  const [compactBusy, setCompactBusy] = useState(false);
  // Инструменты модели (меню «+» → tools): все включены по умолчанию;
  // сервер хранит per-user выбор, null-колонка = все включены.
  const [userTools, setUserTools] = useState(null);
  const userToolsTouched = useRef(false);
  // Профиль текущего пользователя (строка users) для кнопки-аватара
  // в шапке и шторки профиля.
  const [me, setMe] = useState(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const lastSent = useRef({});
  const retryAbort = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    retryAbort.current = controller;
    return () => controller.abort();
  }, []);
  // Монотонный номер последнего запроса открытия чата — защита от гонки
  // быстрых кликов по разным чатам.
  const openRequestRef = useRef(0);
  const turnMapRef = useRef({});
  const convIdRef = useRef(null);
  const activeKeyRef = useRef("new-" + newTurnId());
  // Неудачные подряд вызовы sweepTurns: 5 подряд — интерфейс честно говорит,
  // что связи с сервером нет, вместо бесконечных точек.
  const sweepFails = useRef(0);
  const sweepSequence = useRef(0);
  const draftsRef = useRef(new Map());
  // Компактизация, по которой refetch истории уже сделан (upto) — защита
  // от повторных перезагрузок ленты на каждом sweep.
  const compactionRefetched = useRef(null);
  // Прогресс активных ходов: turnId -> { sig, at }. Если текст/размышления
  // не меняются дольше минуты, показываем «задерживается».
  const progressRef = useRef(new Map());
  // Финалы ходов, уже обработанные клиентом: сервер дублирует свежие
  // финалы несколько минут (защита от потерянного ответа), повторная
  // обработка должна быть бесплатной.
  const finalizedTurns = useRef(new Set());
  // Последние финалы ходов (turnId → сообщение): открытие чата применяет
  // снимок истории, а финал, пришедший во время загрузки, не должен
  // исчезнуть вместе со снимком (mergeFinalIntoHistory).
  const finalMessagesRef = useRef(new Map());
  // Карточка, которую только что отменили: { convId, askedAt } — её не
  // показываем до подтверждения сервера (и до нового сообщения/чата).
  const askDismissedRef = useRef(null);

  useEffect(() => {
    initTelegram();
    // Стартовое состояние: заставка нового чата; последний чат сам не
    // открываем, новый диалог создаётся только первым сообщением.
    setConversationId(null);
    setMessages([]);
    setLoading(false);
    refreshConversations();
    refreshModelOptions().then(setModelOptions).catch(() => {});
    // Настройки инструментов: поздний ответ не перезаписывает только что
    // сохранённое пользователем (гонка mount-fetch и save).
    fetchUserTools()
      .then((r) => {
        if (!userToolsTouched.current) setUserTools(r?.tools ?? null);
      })
      .catch(() => {});
    // Данные пользователя для аватара в шапке и шторки профиля.
    fetchMe()
      .then((r) => setMe(r?.user ?? null))
      .catch(() => {});
  }, []);

  // Список моделей обновился: сбрасываем сохранённый выбор, модели которого
  // больше нет в списке (ранее выбранные MiniMax M3.1 Flash / Inkling 2 Small /
  // Kimi K3.1 Pro удалены из каталога). Иначе шторка показывает дефолт, а в
  // ходах уезжает устаревший id — сервер подменит его глобальными настройками,
  // но сохранённый выбор остаётся мусорным.
  useEffect(() => {
    if (!modelSel) return;
    if (modelOptions.some((m) => m.id === modelSel.model)) return;
    clearSelection();
    setModelSel(null);
  }, [modelOptions, modelSel]);

  const refreshConversations = useCallback(async () => {
    try {
      const res = await fetchConversations();
      setConversations(res.conversations ?? []);
    } catch (_) {}
  }, []);

  // Сохранение инструментов из меню «+»: поздний mount-fetch не должен
  // затереть только что сохранённое состояние.
  const handleUserTools = useCallback((t) => {
    userToolsTouched.current = true;
    setUserTools(t);
  }, []);

  const updateTurnMap = useCallback((fn) => {
    const next = fn(turnMapRef.current);
    turnMapRef.current = next;
    setTurnMap(next);
  }, []);

  useEffect(() => {
    convIdRef.current = conversationId;
  }, [conversationId]);

  // Один фоновый цикл на все чаты: сервер продвигает ВСЕ ходы пользователя,
  // UI показывает живой текст открытого чата и забирает готовые ответы.
  useEffect(() => {
    let alive = true;
    let wake;
    let wakePending = false;
    const wait = (ms) => new Promise((resolve) => {
      const timer = setTimeout(() => { wake = null; resolve(); }, ms);
      wake = () => { clearTimeout(timer); wake = null; resolve(); };
    });
    const resume = () => {
      if (document.hidden) return;
      if (wake) wake();
      else wakePending = true;
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("sawap:refresh-turns", resume);
    (async () => {
      while (alive) {
        if (document.hidden) { await wait(60000); continue; }
        const sequence = ++sweepSequence.current;
        try {
          const res = await apiSweepTurns();
          if (!alive) break;
          sweepFails.current = 0;
          const list = Array.isArray(res?.turns) ? res.turns : [];
          // «Задерживается» ставим по фактам: релей вернул ошибку, открытый
          // ход не меняется дольше минуты или сам sweep падает подряд.
          const now = Date.now();
          for (const t of list) {
            if (
              t.status === "done" ||
              t.status === "error" ||
              t.status === "stopped"
            ) {
              progressRef.current.delete(t.turnId);
              continue;
            }
            const sig = `${t.status}|${String(t.answerText ?? "").length}|${String(t.thinking ?? "").length}`;
            const prev = progressRef.current.get(t.turnId);
            if (!prev || prev.sig !== sig) {
              progressRef.current.set(t.turnId, { sig, at: now });
            }
          }
          const openActive = list.find(
            (t) =>
              String(t.conversationId) === String(convIdRef.current) &&
              !["done", "error", "stopped"].includes(t.status),
          );
          const openProgress = openActive
            ? progressRef.current.get(openActive.turnId)
            : null;
          const stalled = Boolean(openProgress && now - openProgress.at > 60000);
          // «Задерживается» относится к открытому чату: ошибка релея в
          // другом (фоновом) диалоге не должна пугать в текущем.
          const busy = Boolean(openActive?.relayError) || stalled || sweepFails.current >= 5;
          setServerBusy((prev) => (prev === busy ? prev : busy));
          for (const t of list) {
            const cidKey = String(t.conversationId);
            const current = turnMapRef.current[cidKey];
            // Старый снимок не должен перезаписать новый ход того же чата.
            if (current?.turnId && current.turnId !== t.turnId) continue;
            if (
              t.status === "done" ||
              t.status === "error" ||
              t.status === "stopped"
            ) {
              // Финал этого хода уже обработан — сервер дублирует его
              // несколько минут, повторная обработка не нужна.
              if (finalizedTurns.current.has(t.turnId)) continue;
              finalizedTurns.current.add(t.turnId);
              if (finalizedTurns.current.size > 200)
                finalizedTurns.current.clear();
              if (t.message?.id)
                finalMessagesRef.current.set(t.turnId, { ...t.message, turnId: t.turnId, conversationId: t.conversationId });
              updateTurnMap((m) => {
                const next = { ...m };
                if (next[cidKey]?.turnId === t.turnId) delete next[cidKey];
                return next;
              });
              if (String(convIdRef.current) === cidKey) {
                // Вопрос ask_user переживает остановку хода: карточка
                // остаётся в чате, пока на неё не ответят.
                if (
                  t.askUser &&
                  !["answered", "cancelled"].includes(t.askUser.state) &&
                  !isDismissedAsk(askDismissedRef.current, cidKey, t.askUser)
                )
                  setAskCard(t.askUser);
                if (t.status === "done" && t.message?.id) {
                  setMessages((prev) =>
                    prev.some((x) => String(x.id) === String(t.message.id))
                      ? prev
                      : [
                          ...prev,
                          {
                            id: t.message.id,
                            role: "assistant",
                            content: t.message.content,
                            meta: t.message.meta ?? null,
                            createdAt: Date.now(),
                          },
                        ],
                  );
                  // Индикатор контекста — реальный usage завершённого ответа.
                  const p = t.message?.meta?.tokens?.prompt;
                  if (typeof p === "number" && p > 0) {
                    setCtxInfo((prev) => ({
                      ...(prev ?? {}),
                      tokens: p,
                      isEstimate: false,
                    }));
                  }
                } else if (t.status === "stopped") {
                  // Частичный ответ мог сохраниться — подтягиваем историю.
                  try {
                    const hist = await fetchHistory(Number(cidKey));
                    if (String(convIdRef.current) === cidKey) {
                      setMessages(hist.messages ?? []);
                      setCtxInfo(hist.context ?? null);
                      setCompaction(hist.context?.compaction ?? null);
                    }
                  } catch (_) {}
                }
                if (t.status === "error")
                  setError(t.error ?? "Ответ не получен. Попробуйте ещё раз.");
              }
              refreshConversations();
            } else if (!current) {
              // Ход из прошлой сессии — подхватываем в открытом чате.
              updateTurnMap((m) => ({
                ...m,
                [cidKey]: {
                  turnId: t.turnId,
                  status: t.status,
                  jobStatus: t.jobStatus,
                  answerText: t.answerText ?? "",
                  thinking: t.thinking ?? "",
                  stage: t.stage ?? null,
                  resent: t.resent ?? null,
                  // Состояние ask храним как есть (asked/answered/cancelled):
                  // карточку показывает только asked, answered/cancelled
                  // уходят трассой внутрь «Хода размышлений».
                  askUser: isDismissedAsk(askDismissedRef.current, cidKey, t.askUser)
                    ? null
                    : t.askUser ?? null,
                  relayError: Boolean(t.relayError),
                  startedAt: Date.now(),
                },
              }));
            } else if (current) {
              updateTurnMap((m) => ({
                ...m,
                [cidKey]: {
                  ...current,
                  status: t.status,
                  jobStatus: t.jobStatus,
                  turnId: t.turnId,
                  answerText: t.answerText ?? current.answerText ?? "",
                  thinking: t.thinking ?? current.thinking ?? "",
                  stage: t.stage ?? null,
                  resent: t.resent ?? null,
                  askUser: isDismissedAsk(askDismissedRef.current, cidKey, t.askUser)
                    ? current.askUser ?? null
                    : t.askUser !== undefined
                      ? t.askUser ?? null
                      : current.askUser ?? null,
                  relayError: Boolean(t.relayError),
                },
              }));
            }
          }
          window.dispatchEvent(new CustomEvent("sawap:sweep-result", { detail: { sequence, ok: true } }));
          // Ручная компактизация («Сжать диалог»): живой статус блока
          // «Сжатие сессии» для открытого чата. sweep несёт только свежие
          // события (10 минут); при pending → done — один refetch истории:
          // подтягивает текст чекпоинта и новое число панели.
          const mine = (
            Array.isArray(res?.compactions) ? res.compactions : []
          ).find(
            (c) => String(c.conversationId) === String(convIdRef.current),
          );
          if (mine) {
            setCompaction((prev) =>
              prev &&
              prev.upto === mine.upto &&
              prev.text &&
              mine.status === "done"
                ? prev
                : mine,
            );
            if (
              mine.status === "done" &&
              compactionRefetched.current !== String(mine.upto)
            ) {
              compactionRefetched.current = String(mine.upto);
              try {
                const hist = await fetchHistory(Number(convIdRef.current));
                if (!alive) break;
                if (String(convIdRef.current) === String(mine.conversationId)) {
                  setMessages(hist.messages ?? []);
                  setCtxInfo(hist.context ?? null);
                  setCompaction(hist.context?.compaction ?? mine);
                }
              } catch (_) {
                // refetch не прошёл — панель всё равно покажет новый размер.
                if (typeof mine.after === "number")
                  setCtxInfo((prev) => ({
                    ...(prev ?? {}),
                    tokens: mine.after,
                    isEstimate: true,
                  }));
              }
            }
          }
        } catch (_) {
          // Сервер/сеть не ответили: после пяти подряд сбоев показываем
          // спокойный статус вместо немых точек.
          window.dispatchEvent(new CustomEvent("sawap:sweep-result", { detail: { sequence, ok: false } }));
          sweepFails.current += 1;
          if (sweepFails.current >= 5) setServerBusy(true);
        }
        if (alive && wakePending) { wakePending = false; continue; }
        if (alive) {
          const active = turnMapRef.current[activeKeyRef.current];
          await wait(active ? 1500 : Object.keys(turnMapRef.current).length ? 5000 : 15000);
        }
      }
    })();
    return () => {
      alive = false;
      wake?.();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("sawap:refresh-turns", resume);
    };
  }, [updateTurnMap, refreshConversations]);

  const handleSend = useCallback(
    async (text, attachments = null, ask = null, previous = null) => {
      const key = activeKeyRef.current;
      if (opening || restoreFailed) return false; // история ещё грузится — ответ не должен её затереть
      if ((!previous && turnMapRef.current[key]) || (askCard && !ask)) return false; // этот чат уже считает
      const requestId = previous?.requestId ?? newTurnId();
      const tmpId = `tmp-${requestId}`;
      const request = previous ? { ...previous, requestId } : { text, conversationId, attachments, model: modelSel?.model, effort: modelSel?.effort, ask, requestId };
      lastSent.current[key] = { kind: "send", ...request };
      // Повторная отправка после сбоя: прежняя «не отправлено» уходит,
      // чтобы в ленте не осталось двух одинаковых сообщений.
      setMessages((prev) => [
        ...prev.filter((m) => !m.meta?.failed && m.id !== tmpId),
        {
          id: tmpId,
          role: "user",
          content: text,
          meta: attachments?.length ? { attachments } : null,
          createdAt: Date.now(),
        },
      ]);
      setError(null);
      setStoppedAt(null);
      askDismissedRef.current = null;
      setAskCard(null);
      updateTurnMap((m) => ({
        ...m,
        [key]: {
          turnId: null,
          status: "generating",
          answerText: "",
          thinking: "",
          stage: null,
          resent: null,
          startedAt: Date.now(),
        },
      }));
      try {
        const st = await retryAmbiguous(() => apiStartTurn(request), () => setServerBusy(true), undefined, retryAbort.current?.signal);
        updateTurnMap((m) => {
          const e = m[key] ?? {
            turnId: null,
            status: "generating",
            answerText: "",
            startedAt: Date.now(),
          };
          const next = { ...m };
          delete next[key];
          return {
            ...next,
            [String(st.conversationId)]: {
              ...e,
              turnId: st.turnId,
              status: st.status ?? "generating",
            },
          };
        });
        if (st.conversationId != null && lastSent.current[key]) {
          lastSent.current[String(st.conversationId)] = lastSent.current[key];
          if (key !== String(st.conversationId)) delete lastSent.current[key];
        }
        if (activeKeyRef.current === key) {
          setConversationId(st.conversationId ?? conversationId);
          convIdRef.current = st.conversationId ?? conversationId;
          activeKeyRef.current = String(st.conversationId ?? conversationId);
        }
        // Новый диалог получает серверное название сразу после первого
        // сообщения — подтягиваем его в шапку, не дожидаясь финала ответа.
        refreshConversations();
        if (String(convIdRef.current) === String(st.conversationId)) setMessages((prev) =>
          prev.map((m) => m.id === tmpId ? { ...m, id: st.userMessageId ?? `u-${st.turnId}` } : m),
        );
        window.dispatchEvent(new Event("sawap:refresh-turns"));
        return true;
      } catch (e) {
        if (e?.type === "ABORTED") return false;
        if (e?.type === "DELIVERY_UNKNOWN") {
          // Доставка не подтверждена: сообщение остаётся «Не отправлено»,
          // повтор шлёт тот же requestId (сервер отвечает идемпотентно).
          updateTurnMap((m) => {
            const next = { ...m };
            delete next[key];
            return next;
          });
          if (activeKeyRef.current === key) {
            setMessages((prev) => markFailedSend(prev, tmpId, "Не удалось подтвердить отправку. Повторите проверку соединения."));
            setError("Не удалось подтвердить отправку. Повторите проверку соединения.");
          }
          return false;
        }
        updateTurnMap((m) => {
          const next = { ...m };
          delete next[key];
          return next;
        });
        if (activeKeyRef.current === key) {
          setMessages((prev) => markFailedSend(prev, tmpId, errorText(e)));
          setError(errorText(e));
        }
        return false;
      }
    },
    [conversationId, updateTurnMap, modelSel, opening, restoreFailed, askCard],
  );

  const handleStopTurn = useCallback(async () => {
    const key = activeKeyRef.current;
    const tid = turnMapRef.current[key]?.turnId;
    if (!tid) return;
    try {
      const resp = await apiStopTurn(tid);
      // stopPending (задание ещё готовится) не удаляет ход: он честно
      // переходит в «Останавливаю…» до терминального статуса от sweep.
      const { turnMap: next, confirmed } = applyStopResponse(turnMapRef.current, key, resp);
      updateTurnMap(() => next);
      if (!confirmed) return;
      setStoppedAt(Date.now());
      const cid = convIdRef.current;
      if (cid) {
        const hist = await fetchHistory(cid);
        if (String(convIdRef.current) === String(cid)) {
          setMessages(hist.messages ?? []);
          setCtxInfo(hist.context ?? null);
          setCompaction(hist.context?.compaction ?? null);
          setAskCard(hist.ask ?? null);
        }
      }
    } catch (_) {}
  }, [updateTurnMap]);

  // Ответ на живую карточку ask_user: сервер доставит его телефону вебхуком,
  // ход продолжится сам. Карточку прячем сразу (optimistic answered — вопрос
  // уходит трассой в «Ход размышлений»); при ошибке возвращаем карточку.
  const handleAnswerAsk = useCallback(async (turnId, nonce, answers) => {
    if (!turnId) return;
    const key = activeKeyRef.current;
    setAskBusy(true);
    try {
      const result = await apiAnswerQuestion({ turnId, nonce, answers });
      if (result?.ok === false) {
        if (activeKeyRef.current === key) setError("Этот вопрос уже изменился. Обновляем состояние диалога.");
        window.dispatchEvent(new Event("sawap:refresh-turns"));
        return;
      }
      updateTurnMap((m) => {
        const cur = m[key];
        if (cur?.turnId !== turnId || cur.askUser?.nonce !== nonce) return m;
        return { ...m, [key]: { ...cur, askUser: { ...cur.askUser, state: "answered", answers, answeredAt: Date.now() } } };
      });
      window.dispatchEvent(new Event("sawap:refresh-turns"));
    } catch (e) {
      if (activeKeyRef.current === key) setError(errorText(e));
    } finally {
      if (activeKeyRef.current === key) setAskBusy(false);
    }
  }, [updateTurnMap]);

  // «Отмена» на карточке вопросов: прячем карточку сразу (optimistic — и
  // idle-карточку, и live-вопрос в turnMap помечаем cancelled, чтобы он
  // ушёл трассой в «Ход размышлений»), сервер останавливает ход и помечает
  // вопрос cancelled до следующего сообщения пользователя.
  // Серверу достаточно conversationId; если запрос не прошёл — откатываем
  // optimistic и показываем ошибку.
  const handleDismissAsk = useCallback(
    async (turnId, askedAt) => {
      const conversationId = convIdRef.current;
      const key = activeKeyRef.current;
      const prevAsk = turnMapRef.current[key]?.askUser ?? null;
      askDismissedRef.current = { convId: key, askedAt: Number(askedAt) || 0 };
      setAskCard(null);
      updateTurnMap((m) => {
        const cur = m[key];
        if (!cur?.askUser) return m;
        return {
          ...m,
          [key]: {
            ...cur,
            askUser: { ...cur.askUser, state: "cancelled" },
          },
        };
      });
      setAskBusy(true);
      try {
        await apiDismissAsk({ turnId: turnId || undefined, conversationId });
      } catch (e) {
        askDismissedRef.current = null;
        if (askCard) setAskCard(askCard);
        if (prevAsk) {
          updateTurnMap((m) => {
            const cur = m[key];
            if (!cur) return m;
            return { ...m, [key]: { ...cur, askUser: prevAsk } };
          });
        }
        setError(errorText(e));
      } finally {
        setAskBusy(false);
      }
    },
    [askCard, updateTurnMap],
  );

  // Видео-заставка чата: новый key перезапускает ролик с начала.
  const startChatSplash = useCallback(() => {
    // Пока играет начальная заставка приложения, второй ролик не нужен.
    if (!introGone) return;
    splashSeq.current += 1;
    setChatSplash({ key: splashSeq.current, videoDone: false });
  }, [introGone]);

  const markChatSplashDone = useCallback((key) => {
    setChatSplash((s) =>
      s && s.key === key ? { ...s, videoDone: true } : s,
    );
  }, []);

  // Ролик проигран и контент готов — заставка уходит. Пока контент в пути,
  // остаётся кольцо загрузки.
  useEffect(() => {
    if (chatSplash?.videoDone && !opening) setChatSplash(null);
  }, [chatSplash, opening]);

  const handleNewChat = useCallback(() => {
    haptic();
    startChatSplash();
    openRequestRef.current += 1; // отменить «загрузку» открывающегося чата
    setOpening(false);
    setRestoreFailed(false);
    setMessages([]);
    setError(null);
    setStoppedAt(null);
    askDismissedRef.current = null;
    setAskCard(null);
    delete lastSent.current[activeKeyRef.current];
    setCtxInfo({ tokens: 0, isEstimate: false });
    setCompaction(null);
    setConversationId(null);
    convIdRef.current = null;
    activeKeyRef.current = "new-" + newTurnId();
    // Фоновые ходы других чатов продолжаются.
  }, [updateTurnMap, startChatSplash]);

  const handleOpenConversation = useCallback(async (id) => {
    startChatSplash();
    setDrawerOpen(false);
    setError(null);
    setStoppedAt(null);
    askDismissedRef.current = null;
    setAskCard(null);
    setAskBusy(false);
    const req = ++openRequestRef.current;
    // Открываем чат сразу: видео-заставка, лента догружается следом.
    // Если ролик кончился раньше истории — в центре кольцо загрузки.
    setConversationId(id);
    convIdRef.current = id;
    activeKeyRef.current = String(id);
    window.dispatchEvent(new Event("sawap:refresh-turns"));
    setMessages([]);
    setCtxInfo(null);
    setCompaction(null);
    setOpening(true);
    setRestoreFailed(false);
    // История грузится независимо от фонового опроса: сбой sweepTurns
    // не роняет открытие, синхронизацию хода продолжит фоновый цикл.
    const result = await openConversationHistory({
      conversationId: id,
      fetchHistory,
      isStale: () => openRequestRef.current !== req,
      onApply: (hist) => {
        setConversationId(hist.conversationId ?? id);
        setMessages(mergeFinalIntoHistory(hist.messages ?? [], finalMessagesRef.current, hist.conversationId ?? id));
        setCtxInfo(hist.context ?? null);
        setCompaction(hist.context?.compaction ?? null);
        setAskCard(hist.ask ?? null);
      },
      onError: (e) => {
        // История не загрузилась — честно говорим об этом в открытом чате,
        // кнопка «Повторить» в ленте переоткроет диалог.
        setMessages([]);
        setRestoreFailed(true);
        setError(errorText(e));
      },
    });
    if (!result.applied) return;
    if (openRequestRef.current === req) setOpening(false);
  }, [startChatSplash]);

  const handleDeleteConversation = useCallback(
    (id) => {
      // Подтверждение — свой диалог с заголовком чата: системный confirm
      // показывает в заголовке адрес сайта, а не название диалога.
      const conv = conversations.find((c) => c.id === id);
      setConfirmDelete({ id, title: conv?.title ?? null });
    },
    [conversations],
  );

  // Ручное переименование: сохраняем в БД и сразу обновляем шапку/историю.
  const handleRenameConversation = useCallback(async () => {
    if (!conversationId || renameBusy) return;
    const title = renameValue.trim();
    if (!title) return;
    setRenameBusy(true);
    try {
      const r = await renameConversation(conversationId, title);
      const saved = String(r?.title ?? title);
      setConversations((prev) =>
        prev.map((c) =>
          String(c.id) === String(conversationId) ? { ...c, title: saved } : c,
        ),
      );
      setRenameOpen(false);
      setRenameValue("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRenameBusy(false);
    }
  }, [conversationId, renameValue, renameBusy]);

  // Ручная компактизация из шапки: сервер ставит фоновую задачу, живой
  // статус показывает существующий блок «Сжатие сессии».
  const handleCompactConversation = useCallback(async () => {
    if (!conversationId || compactBusy) return;
    setCompactBusy(true);
    setConfirmCompact(false);
    setCompactHint(false);
    try {
      const r = await compactConversation(conversationId);
      if (r?.queued) {
        setCompaction({
          status: "pending",
          before: ctxInfo?.tokens ?? Number(r.before) ?? 0,
          upto: r.upto,
          at: Date.now(),
        });
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setCompactBusy(false);
    }
  }, [conversationId, compactBusy, ctxInfo]);

  const confirmDeleteConversation = useCallback(async () => {
    const { id } = confirmDelete ?? {};
    if (!id) return;
    setConfirmDelete(null);
    try {
      await deleteConversation(id);
      setConversations((prev) => prev.filter((c) => c.id !== id));
      updateTurnMap((m) => {
        const next = { ...m };
        delete next[String(id)];
        return next;
      });
      if (conversationId === id) {
        openRequestRef.current += 1; // отменить «загрузку» удалённого чата
        setOpening(false);
        setConversationId(null);
        setMessages([]);
        setError(null);
        delete lastSent.current[activeKeyRef.current];
      }
    } catch (_) {}
  }, [confirmDelete, conversationId, updateTurnMap]);

  const handleEditSave = useCallback(
    async (messageId, content, previous = null) => {
      const key = activeKeyRef.current;
      if (!previous && turnMapRef.current[key]) return;
      setError(null);
      askDismissedRef.current = null;
      setAskCard(null);
      updateTurnMap((m) => ({
        ...m,
        [key]: {
          turnId: null,
          status: "generating",
          answerText: "",
          startedAt: Date.now(),
        },
      }));
      try {
        const requestId = newTurnId();
        const editRequest = previous ? { ...previous, requestId: previous.requestId ?? requestId } : {
          messageId,
          content,
          requestId,
          turnId: newTurnId(),
          model: modelSel?.model,
          effort: modelSel?.effort,
        };
        lastSent.current[key] = { kind: "edit", messageId, content, conversationId, request: editRequest };
        const res = await retryAmbiguous(() => editMsg(editRequest), () => setServerBusy(true), undefined, retryAbort.current?.signal);
        // Откат пересёк точку сжатия — сжатой версии больше нет, блок
        // «Сжатие сессии» исчезает (его якорь удалён вместе с хвостом).
        if (res?.compactionInvalidated) setCompaction(null);
        const cid = String(res.conversationId ?? conversationId);
        updateTurnMap((m) => {
          const e = m[key] ?? {
            turnId: null,
            status: "generating",
            answerText: "",
            startedAt: Date.now(),
          };
          const next = { ...m };
          delete next[key];
          if (res.turnId)
            next[cid] = { ...e, turnId: res.turnId, status: "generating" };
          return next;
        });
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, content } : m)),
        );
        setEditingId(null);
        setEditContent("");
        refreshConversations();
      } catch (e) {
        if (e?.type === "ABORTED") return;
        if (e?.type === "DELIVERY_UNKNOWN") {
          if (activeKeyRef.current === key) setError("Не удалось подтвердить отправку. Повторите проверку соединения.");
          return;
        }
        updateTurnMap((m) => {
          const next = { ...m };
          delete next[key];
          return next;
        });
        setError(errorText(e));
      }
    },
    [conversationId, updateTurnMap, refreshConversations, modelSel],
  );

  const handleRegenerate = useCallback(
    async (messageId, previous = null) => {
      const key = activeKeyRef.current;
      if (!conversationId || (!previous && turnMapRef.current[key])) return;
      lastSent.current[key] = { kind: "regenerate", messageId, conversationId };
      setError(null);
      setStoppedAt(null);
      askDismissedRef.current = null;
      setAskCard(null);
      updateTurnMap((m) => ({
        ...m,
        [key]: {
          turnId: null,
          status: "generating",
          answerText: "",
          startedAt: Date.now(),
        },
      }));
      try {
        const regenRequest = previous ? { ...previous, requestId: previous.requestId ?? newTurnId() } : {
          requestId: newTurnId(),
          conversationId,
          messageId,
          model: modelSel?.model,
          effort: modelSel?.effort,
        };
        lastSent.current[key] = { kind: "regenerate", messageId, conversationId, request: regenRequest };
        const st = await retryAmbiguous(() => apiRegenerateFrom(regenRequest), () => setServerBusy(true), undefined, retryAbort.current?.signal);
        // Откат пересёк точку сжатия — сжатой версии больше нет, блок
        // «Сжатие сессии» исчезает (его якорь удалён вместе с хвостом).
        if (st?.compactionInvalidated) setCompaction(null);
        const cid = String(st.conversationId ?? conversationId);
        updateTurnMap((m) => {
          const e = m[key] ?? {
            turnId: null,
            status: "generating",
            answerText: "",
            startedAt: Date.now(),
          };
          const next = { ...m };
          delete next[key];
          if (st.turnId)
            next[cid] = { ...e, turnId: st.turnId, status: "generating" };
          return next;
        });
        setMessages((prev) => {
          const cut = prev.findIndex((m) => String(m.id) === String(messageId));
          return cut >= 0 ? prev.slice(0, cut + 1) : prev;
        });
        refreshConversations();
      } catch (e) {
        if (e?.type === "ABORTED") return;
        if (e?.type === "DELIVERY_UNKNOWN") {
          if (activeKeyRef.current === key) setError("Не удалось подтвердить отправку. Повторите проверку соединения.");
          return;
        }
        updateTurnMap((m) => {
          const next = { ...m };
          delete next[key];
          return next;
        });
        setError(errorText(e));
      }
    },
    [conversationId, updateTurnMap, refreshConversations, modelSel],
  );

  // «Повторить» у ошибки: повторяет последнее действие (отправку или
  // перегенерацию), а не всегда шлёт текст заново.
  const handleRetry = useCallback(() => {
    const last = lastSent.current[activeKeyRef.current];
    if (last?.kind === "edit" && String(last.conversationId) === String(conversationId)) {
      handleEditSave(last.messageId, last.content, last.request);
      return;
    }
    if (last?.kind === "regenerate") {
      if (conversationId && String(last.conversationId) === String(conversationId)) {
        handleRegenerate(last.messageId, last.request);
      } else {
        setError(null);
      }
      return;
    }
    if (last?.text) {
      handleSend(last.text, last.attachments ?? null, last.ask ?? null, last);
      return;
    }
    // Не было отправки (ошибка загрузки истории) — переоткрываем чат.
    if (conversationId) handleOpenConversation(conversationId);
    else setError(null);
  }, [handleSend, handleEditSave, handleRegenerate, handleOpenConversation, conversationId]);

  // Выбор из шторки значка «S»: приводится к набору модели и запоминается.
  const handlePickModel = useCallback(
    (model, effort) => {
      const next = { model, effort: clampEffort(modelOptions, model, effort) };
      saveSelection(next.model, next.effort);
      setModelSel(next);
    },
    [modelOptions],
  );

  const openTurn = turnMap[conversationId == null ? activeKeyRef.current : String(conversationId)] ?? null;
  // Название открытого диалога для первой строки шапки.
  const currentTitle =
    conversations.find((c) => String(c.id) === String(conversationId))?.title ??
    (conversationId ? "Диалог" : "Новый диалог");
  // Контекст диалога для шкалы в шапке: использовано / окно модели.
  const ctxWindow = contextWindowOf(modelOptions, modelSel?.model);
  const ctxTokens = ctxInfo?.tokens ?? 0;
  const ctxPct = Math.min(100, (ctxTokens / ctxWindow) * 100);
  // Смена чата прячет «Сжать диалог» и редактор названия.
  useEffect(() => {
    setCompactHint(false);
    setConfirmCompact(false);
    setRenameOpen(false);
    setRenameValue("");
  }, [conversationId]);
  return (
    <div className="app" style={{ "--accent": "#7C8CF8" }}>
      <>
        <header className="header">
          <button
            className="icon-btn"
            onClick={() => {
              haptic();
              setDrawerOpen(true);
            }}
            aria-label="История чатов"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M3 6h18M3 12h18M3 18h18"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
          <div className="header-main">
            <button
              className="header-title"
              disabled={!conversationId}
              onClick={() => {
                if (!conversationId) return;
                haptic();
                setRenameValue(currentTitle);
                setRenameOpen(true);
              }}
              title={
                conversationId ? "Переименовать диалог" : "Новый диалог"
              }
            >
              {currentTitle}
            </button>
            <div className="header-ctx">
              {ctxInfo && (
                <button
                  className="ctx-meter-btn"
                  disabled={!conversationId}
                  aria-expanded={compactHint}
                  onClick={() => {
                    if (!conversationId) return;
                    haptic();
                    setCompactHint((v) => !v);
                  }}
                  title="Заполненность контекста"
                >
                  <CtxMeter
                    tokens={ctxTokens}
                    windowTokens={ctxWindow}
                    pct={ctxPct}
                    estimate={Boolean(ctxInfo.isEstimate)}
                  />
                </button>
              )}
            </div>
            {compactHint && conversationId && (
              <button
                className="compact-header-btn"
                disabled={compactBusy}
                onClick={() => {
                  haptic();
                  setConfirmCompact(true);
                }}
              >
                Сжать диалог
              </button>
            )}
          </div>
          <div className="header-right">
            <button
              className="icon-btn"
              onClick={handleNewChat}
              aria-label="Новый диалог"
            >
              <IconCompose size={18} />
            </button>
            <button
              className="avatar-btn"
              onClick={() => {
                haptic();
                setProfileOpen(true);
                // Свежие данные профиля (последний визит обновился только что).
                fetchMe()
                  .then((r) => setMe(r?.user ?? null))
                  .catch(() => {});
              }}
              aria-label="Профиль"
            >
              <Avatar
                url={me?.photoUrl ?? null}
                initials={userInitials(me)}
                imgClass="avatar-img"
                fallbackClass="avatar-fallback"
              />
            </button>
          </div>
        </header>

        {loading ? (
          <div className="loader">Загрузка…</div>
        ) : (
          <Chat
            key={activeKeyRef.current}
            draftKey={activeKeyRef.current}
            drafts={draftsRef.current}
            conversationId={conversationId}
            messages={messages}
            opening={opening || restoreFailed}
            sending={Boolean(openTurn)}
            error={error}
            onSend={handleSend}
            onRetry={handleRetry}
            editingId={editingId}
            editContent={editContent}
            onEditChange={setEditContent}
            onEditSave={handleEditSave}
            onEditCancel={() => {
              setEditingId(null);
              setEditContent("");
            }}
            onCopy={(t) => {
              // Нажал — текст в буфере: Clipboard API, а если среда его режет
              // (NotAllowedError в WebView/iframe) — textarea + execCommand.
              const text = String(t ?? "");
              const fallback = () => {
                const ta = document.createElement("textarea");
                ta.value = text;
                ta.setAttribute("readonly", "");
                ta.style.position = "fixed";
                ta.style.left = "-9999px";
                ta.style.opacity = "0";
                document.body.appendChild(ta);
                ta.select();
                ta.setSelectionRange(0, ta.value.length);
                try { document.execCommand("copy"); } catch (_) {}
                ta.remove();
              };
              if (navigator.clipboard?.writeText) {
                navigator.clipboard
                  .writeText(text)
                  .then(() => haptic())
                  .catch(() => {
                    fallback();
                    haptic();
                  });
              } else {
                fallback();
                haptic();
              }
            }}
            onEditMessage={(id) => {
              // Редактор открывается с ТЕКСТОМ сообщения, а не пустым.
              const msg = messages.find((m) => String(m.id) === String(id));
              setEditContent(msg?.content ?? "");
              setEditingId(id);
            }}
            onRegenerate={handleRegenerate}
            liveTurn={openTurn}
            onStopTurn={handleStopTurn}
            askCard={askCard}
            askBusy={askBusy}
            onAnswerAsk={handleAnswerAsk}
            onDismissAsk={handleDismissAsk}
            serverBusy={serverBusy}
            stoppedAt={stoppedAt}
            modelOptions={modelOptions}
            modelSel={modelSel}
            onPickModel={handlePickModel}
            ctxInfo={ctxInfo}
            compaction={compaction}
            onCompaction={setCompaction}
            userTools={userTools}
            onUserTools={handleUserTools}
            visible={introGone && !chatSplash}
          />
        )}

        <Drawer
          open={drawerOpen}
          conversations={conversations}
          currentId={conversationId}
          onOpen={handleOpenConversation}
          onDelete={handleDeleteConversation}
          onNewChat={handleNewChat}
          onClose={() => setDrawerOpen(false)}
        />

        {profileOpen && (
          <ProfileSheet
            user={me}
            onSaved={(patch) => setMe((m) => (m ? { ...m, ...patch } : m))}
            onClose={() => setProfileOpen(false)}
          />
        )}

        {renameOpen && (
          <div
            className="confirm-overlay"
            onClick={() => {
              if (!renameBusy) setRenameOpen(false);
            }}
          >
            <div
              className="confirm-box"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
            >
              <div className="confirm-text">Название диалога</div>
              <input
                className="rename-input"
                value={renameValue}
                maxLength={80}
                autoFocus
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    handleRenameConversation();
                  }
                }}
                placeholder="Введите название"
              />
              <div className="confirm-actions">
                <button
                  className="confirm-cancel"
                  disabled={renameBusy}
                  onClick={() => setRenameOpen(false)}
                >
                  Отмена
                </button>
                <button
                  className="confirm-ok rename-ok"
                  disabled={renameBusy || !renameValue.trim()}
                  onClick={handleRenameConversation}
                >
                  Сохранить
                </button>
              </div>
            </div>
          </div>
        )}

        {confirmCompact && (
          <div
            className="confirm-overlay"
            onClick={() => setConfirmCompact(false)}
          >
            <div
              className="confirm-box"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
            >
              <div className="confirm-text">Вы хотите сжать диалог?</div>
              <div className="confirm-actions">
                <button
                  className="confirm-cancel"
                  onClick={() => setConfirmCompact(false)}
                >
                  Назад
                </button>
                <button
                  className="confirm-ok"
                  disabled={compactBusy}
                  onClick={handleCompactConversation}
                >
                  Да
                </button>
              </div>
            </div>
          </div>
        )}

        {confirmDelete && (
          <div
            className="confirm-overlay"
            onClick={() => setConfirmDelete(null)}
          >
            <div
              className="confirm-box"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
            >
              <div className="confirm-text">
                {confirmDelete.title
                  ? `Удалить диалог «${confirmDelete.title}»?`
                  : "Удалить этот диалог?"}
              </div>
              <div className="confirm-actions">
                <button
                  className="confirm-cancel"
                  onClick={() => setConfirmDelete(null)}
                >
                  Отмена
                </button>
                <button
                  className="confirm-ok"
                  onClick={confirmDeleteConversation}
                >
                  Удалить
                </button>
              </div>
            </div>
          </div>
        )}

        {chatSplash && !chatSplash.videoDone && (
          <Intro
            key={chatSplash.key}
            className="intro-si--chat"
            skippable={false}
            hint={false}
            branding={false}
            onGone={() => markChatSplashDone(chatSplash.key)}
          />
        )}
        {/* Кольцо — только после окончания ролика и пока контент в пути.
            Загрузка истории при этом идёт параллельно видео с самого начала. */}
        {chatSplash?.videoDone && opening && <ChatLoading />}

        {!introGone && <Intro onGone={() => setIntroGone(true)} />}
      </>
    </div>
  );
}
