// Ход обычного диалога: память и состояния. Модель НИКОГДА не стримится в
// изолят — телефон держит стрим целиком, сервер получает токены короткими
// колбэками (phoneIngest) и финал генерации (stage result_ready -> chain).
// Продвижение делает сервер по вызову sweepTurns: все незавершённые ходы
// пользователя идут параллельно, клиент ходы не двигает.
import { db } from "sdk";
import { eq, and, or, inArray, desc, notInArray, sql } from "sdk/db";
import { turns, messages, conversations, jobs } from "../../schema.js";
import { sanitizeTurnId } from "../util.js";
import {
  prepareTurn,
  getHistory,
  getConversationById,
  rewindHistory,
  finishTurn,
  buildMeta,
  describeCompaction,
  saveTurnTrace,
} from "../chat.js";
import { sendThinkingDraft, sendFinal } from "../chatDraft.js";
import {
  advanceTurn,
} from "./chain.js";
import {
  sendCancel,
  sendAskAnswer,
  relayUnavailable,
} from "../relay.js";
import { resolveSelection } from "../nvidia.js";
import { humanizeResultError } from "../agentErrors.js";
import { MAX_MESSAGE_CHARS } from "../config.js";
import { stopJob } from "../jobStop.js";
import { findJobQuestion, saveJobAnswer, cancelJobQuestionByTurn, cancelJobQuestionByConversation } from "../jobQuestion.js";
import { queueMode, startQueuedTurn } from "../jobStart.js";
import { startLegacyTurn, RELEASE_LEGACY_SQL, LEGACY_CLAIM_MS } from "../legacyRecovery.js";

const TERMINAL = ["done", "error", "stopped"];
// Запас на квоту manage/run (Этап B): 429 может задержать heartbeat/ingest
// на два цикла по минуте плюс ретраи. Три минуты полной тишины — уже
// реально зависший исполнитель, раньше закрывать/перевыдавать рано.
export const STALE_MS = 180e3;
// Сколько ход ждёт ответа на ask_user: после этого он останавливается, а
// карточка вопросов остаётся в чате и отвечается обычным сообщением.
export const ASK_TIMEOUT_MS = 10 * 60 * 1000;
// Человеческий статус, когда исполнитель недоступен по факту.
const UNAVAILABLE = "Сервер сейчас недоступен. Продолжим диалог немного позже.";

function genTurnId() {
  return (
    sanitizeTurnId(
      `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    ) ?? `a-${Date.now().toString(36)}x`
  );
}

async function touch(turnId, patch) {
  await db
    .update(turns)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(turns.turnId, turnId));
}

async function loadOwnedTurn(turnId, tgId) {
  const row = await db
    .select()
    .from(turns)
    .where(eq(turns.turnId, turnId))
    .get();
  if (!row || row.tgId !== tgId) return null;
  return row;
}

// Терминальный переход — compare-and-swap: обновляем только не-терминальный
// ход. Параллельный финализатор видит rowsAffected === 0 и не дублирует
// сообщение/трассу/статус.
async function claimTerminal(turnId, patch) {
  const res = await db
    .update(turns)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(turns.turnId, turnId), notInArray(turns.status, TERMINAL)));
  return Number(res?.rowsAffected ?? 0) > 0;
}

// Захват стадии генерации (CAS по stage внутри llmCtx): параллельный sweep
// не должен зафинализировать один и тот же result_ready второй раз.
async function claimStage(turnId, fromStage, toStage, ctx) {
  const res = await db
    .update(turns)
    .set({ llmCtx: { ...ctx, stage: toStage }, updatedAt: new Date() })
    .where(
      and(
        eq(turns.turnId, turnId),
        sql`json_extract(${turns.llmCtx}, '$.stage') = ${fromStage}`,
      ),
    );
  return Number(res?.rowsAffected ?? 0) > 0;
}

// Откат стадии — только если ход всё ещё в работе (не терминальный) и
// стадия не была перехвачена кем-то другим.
async function rollbackStage(turnId, ctx) {
  await db
    .update(turns)
    .set({ llmCtx: { ...ctx, stage: "result_ready" }, updatedAt: new Date() })
    .where(
      and(
        eq(turns.turnId, turnId),
        notInArray(turns.status, TERMINAL),
        sql`json_extract(${turns.llmCtx}, '$.stage') = 'advancing'`,
      ),
    );
}

// Статус хода на момент ответа: терминальный — с сообщением/ошибкой,
// живой — waiting. Используется, когда CAS проигран: победитель уже
// финализировал ход, дублировать его работу нельзя.
async function freshOutput(base, turnId, tgId) {
  const fresh = await loadOwnedTurn(turnId, tgId);
  if (!fresh || !TERMINAL.includes(fresh.status))
    return { ...base, status: fresh?.status ?? base.status, waiting: true };
  const out = { ...base, status: fresh.status };
  if (fresh.status === "done" && fresh.answerMessageId) {
    const m = await db
      .select()
      .from(messages)
      .where(eq(messages.id, fresh.answerMessageId))
      .get();
    if (m)
      out.message = { id: m.id, content: m.content, meta: m.meta ?? null };
  }
  if (fresh.status === "error")
    out.error = fresh.error ?? "Ответ не получен. Попробуйте ещё раз.";
  return out;
}

async function donePayload(turn) {
  if (!turn.answerMessageId) return { status: turn.status };
  const m = await db
    .select()
    .from(messages)
    .where(eq(messages.id, turn.answerMessageId))
    .get();
  if (!m) return { status: turn.status };
  return {
    status: turn.status,
    message: { id: m.id, content: m.content, meta: m.meta ?? null },
  };
}

// Остановленное задание может иметь только размышления, без текста ответа.
// Повтор после обрыва безопасен благодаря уникальной паре job_id/role.
// Опрос в sweepTurns идёт каждые 1.5–5 с: если meta уже записана (или её
// записал SAVE_STOPPED_SQL), повторные записи в БД не нужны.
export async function saveStoppedJobThinking(job, tgId) {
  const thinking = typeof job.result?.thinking === "string" ? job.result.thinking : "";
  if (job.status !== "stopped" || !thinking) return false;
  const existing = await db
    .select({ meta: messages.meta })
    .from(messages)
    .where(
      and(
        eq(messages.jobId, job.jobId),
        eq(messages.tgId, tgId),
        eq(messages.conversationId, job.conversationId),
        eq(messages.role, "assistant"),
      ),
    )
    .get();
  if (existing?.meta?.thinking || existing?.meta?.trace) return false;
  const meta = buildMeta({ thinking, error:"Ход остановлен.", trace:"stopped" });
  const p = { ":jobId":job.jobId, ":tgId":tgId, ":conversationId":job.conversationId };
  const guard = `EXISTS (SELECT 1 FROM jobs j JOIN conversations c ON c.id=j.conversation_id AND c.tg_id=j.tg_id
    WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId AND j.status='stopped'
      AND c.deleting_at IS NULL AND c.history_version=j.history_version
      AND EXISTS (SELECT 1 FROM messages u WHERE u.id=j.input_message_id AND u.tg_id=j.tg_id
        AND u.conversation_id=j.conversation_id AND u.role='user'))`;
  await db.run(`INSERT INTO messages(tg_id,conversation_id,role,content,meta,job_id,created_at)
    SELECT :tgId,:conversationId,'assistant','',:meta,:jobId,:now WHERE ${guard}
    ON CONFLICT(job_id,role) DO NOTHING`, { ...p, ":meta":JSON.stringify(meta), ":now":Date.now() });
  const updated = await db.run(`UPDATE messages SET meta=json_set(CASE WHEN json_valid(meta) THEN meta ELSE '{}' END,
    '$.thinking',:thinking,'$.trace','stopped') WHERE job_id=:jobId AND tg_id=:tgId
    AND conversation_id=:conversationId AND role='assistant' AND ${guard}`, { ...p, ":thinking":meta.thinking });
  await db.run(`UPDATE turns SET answer_message_id=(SELECT m.id FROM messages m WHERE m.job_id=:jobId
    AND m.tg_id=:tgId AND m.conversation_id=:conversationId AND m.role='assistant')
    WHERE tg_id=:tgId AND conversation_id=:conversationId AND turn_id=(SELECT j.turn_id FROM jobs j
      WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId) AND ${guard}`, p);
  return Number(updated?.rowsAffected ?? 0) === 1;
}

export async function startTurn({
  tgUser,
  text,
  conversationId,
  attachments = null,
  fromMessageId,
  editContent = null,
  turnId: requestedTurnId,
  // Выбор модели и уровня рассуждений из Mini App (значок «S»).
  // Валидируется по MODEL_OPTIONS; пусто/неверно — глобальные настройки.
  model,
  effort,
  // Ответы на карточку вопросов после остановки хода: хранятся в meta
  // user-сообщения и разворачиваются модели как контекст.
  ask = null,
  requestId,
}) {
  if ((await queueMode()).enabled) return startQueuedTurn({ tgUser,text,conversationId,attachments,
    fromMessageId,editContent,model,effort,ask,requestId });
  let conv, history, question;
  // Заметка о запущенной при подготовке хода компактизации: первая строка
  // размышлений этого хода (живой след и сохранённые размышления ответа).
  let compactionNote = null;
  // Реальный id user-сообщения хода: regenerate/edit приходят уже с ним,
  // обычный ход получает его из prepareTurn. Клиент подставляет его в UI
  // вместо временного u-<turnId>, чтобы кнопки на сообщении работали.
  let userMessageId = null;
  // Сжатие сброшено (откат пересёк точку сжатия): клиент по флагу гасит блок
  // «Сжатие сессии».
  let compactionInvalidated = false;
  if (fromMessageId) {
    if (editContent != null) {
      const prepared = await prepareTurn({ tgUser, conversationId, fromMessageId, editContent });
      conv = prepared.conv;
      history = prepared.history;
      question = prepared.question;
      userMessageId = prepared.userMessageId;
      compactionInvalidated = Boolean(prepared.compactionInvalidated);
    } else {
    conv = await getConversationById(Number(conversationId) || 0, tgUser.id);
    if (!conv) {
      const e = new Error("Диалог не найден");
      e.code = "CONV_NOT_FOUND";
      throw e;
    }
    const msg = await db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.id, Number(fromMessageId)),
          eq(messages.conversationId, conv.id),
          eq(messages.tgId, tgUser.id),
        ),
      )
      .get();
    if (!msg || msg.role !== "user") {
      const e = new Error("Сообщение не найдено");
      e.code = "MESSAGE_NOT_FOUND";
      throw e;
    }
    userMessageId = msg.id;
    const rewound = await rewindHistory(conv, msg.id);
    compactionInvalidated = rewound.compactionInvalidated;
    history = await getHistory(conv.id, tgUser.id);
    question = String(msg.content ?? "").trim();
    }
  } else {
    if ((!text || !String(text).trim()) && !(Array.isArray(attachments) && attachments.length)) {
      const e = new Error("Пустое сообщение");
      e.code = "EMPTY_MESSAGE";
      throw e;
    }
    if (String(text).length > MAX_MESSAGE_CHARS) {
      const e = new Error(
        `Сообщение слишком длинное (максимум ${MAX_MESSAGE_CHARS} символов)`,
      );
      e.code = "TOO_LONG";
      throw e;
    }
    const prepared = await prepareTurn({
      tgUser,
      text,
      conversationId,
      attachments,
      reuseLastUser: true,
      forceNewConversation: !conversationId,
      ask,
    });
    conv = prepared.conv;
    history = prepared.history;
    question = String(text).trim() || "(вложение)";
    userMessageId = prepared.userMessageId ?? null;
    compactionNote = prepared.compactionNote ?? null;
  }
  const turnId = sanitizeTurnId(requestedTurnId) ?? genTurnId();
  // Выбор хода пишется в llmCtx сразу при создании: chain.chatTask соберёт
  // задание по нему; dispatch сохранит те же значения в новом llmCtx, так что
  // перевыдача зависшего задания не потеряет выбор.
  const selection = await resolveSelection({ model, effort });
  const [row] = await db
    .insert(turns)
    .values({
      turnId,
      conversationId: conv.id,
      tgId: conv.tgId,
      status: "generating",
      question,
      answerText: "",
      answerDone: false,
      llmCtx: {
        model: selection.model,
        effort: selection.effort,
        // Переживает перезаписи llmCtx в chain.dispatch: заметку о
        // компактизации читают stepTurn и advanceTurn.
        ...(compactionNote ? { compaction: compactionNote } : {}),
      },
      llmPending: null,
    })
    .returning();
  // Черновик «Thinking…» — косметика в чате Telegram: не ждём его,
  // чтобы ответ на отправку уходил мгновенно (под лимитами платформы
  // попытки draft могут подвесить эндпоинт и клиент словит таймаут).
  // Через секунду телефон сам пошлёт черновик с первыми токенами.
  sendThinkingDraft({ tgId: conv.tgId, turnId }).catch(() => {});
  return {
    turnId: row.turnId,
    conversationId: conv.id,
    status: row.status,
    userMessageId,
    compactionInvalidated,
  };
}

// Один короткий шаг хода. Выполняется сервером по вызову sweeper'а:
// клиент не является обязательным условием продвижения.
// Закрытие хода с ошибкой: трасса (размышления, вопросы, частичный текст)
// сохраняется в ленту, если есть что показать; иначе ход исчезает тихо.
async function closeError(turn, reason) {
  // Терминальный переход — CAS: трассу сохраняет ровно один финализатор.
  const claimed = await claimTerminal(turn.turnId, {
    status: "error",
    error: reason,
    llmPending: null,
  });
  if (!claimed) return false;
  try {
    const conv = await getConversationById(turn.conversationId, turn.tgId);
    await saveTurnTrace(conv, turn, { status: "error", error: reason });
  } catch (_) {}
  return true;
}

// Размышления хода для клиента: заметка о компактизации — первой строкой,
// дальше стрим модели (llmCtx.thinking пишет phoneIngest).
function turnThinking(ctx) {
  const note = String(ctx.compaction ?? "");
  const thinking = String(ctx.thinking ?? "");
  return note && thinking ? `${note}\n${thinking}` : note || thinking;
}

async function stepTurn(turn) {
  const tid = turn.turnId;
  const tgId = turn.tgId;
  const ctx = turn.llmCtx ?? {};
  const base = {
    turnId: tid,
    conversationId: turn.conversationId,
    answerText: turn.answerText ?? "",
    // Размышления модели стримятся в llmCtx.thinking (пишет phoneIngest).
    thinking: turnThinking(ctx),
    // Реальный ход выполнения: стадия телефона (result_ready/advancing),
    // номер перевыдачи. UI показывает их как есть — без выдумок.
    stage: ctx.stage ?? null,
    resent: Number(ctx.resent ?? 0) || null,
    // Вопросы ask_user: живая карточка в Mini App (null, если их не было).
    askUser: ctx.askUser ?? null,
  };
  // Готовый результат генерации продвигается при любом статусе.
  if (turn.llmPending && ctx.stage === "result_ready") {
    // Атомарный захват результата (CAS по stage): параллельный sweep,
    // прочитавший тот же result_ready, уходит без повторной финализации.
    const claimed = await claimStage(tid, "result_ready", "advancing", ctx);
    if (!claimed) return await freshOutput(base, tid, tgId);
    let r = null;
    try {
      r = await advanceTurn({
        turnId: tid,
        tgId,
        nonce: ctx.nonce,
        kind: ctx.kind,
        result: ctx.result ?? null,
        error: ctx.resultError ?? null,
      });
    } catch (e) {
      await rollbackStage(tid, ctx);
      return { ...base, status: turn.status, waiting: true };
    }
    const fresh = await loadOwnedTurn(tid, tgId);
    if (r?.done && r?.failed && fresh && !TERMINAL.includes(fresh.status)) {
      const human = humanizeResultError(turn.llmCtx?.resultError);
      if (await closeError(turn, human))
        return { ...base, status: "error", error: human };
      return await freshOutput(base, tid, tgId);
    }
    if (fresh && TERMINAL.includes(fresh.status)) {
      const out = { ...base, status: fresh.status };
      if (fresh.status === "done" && fresh.answerMessageId) {
        const m = await db
          .select()
          .from(messages)
          .where(eq(messages.id, fresh.answerMessageId))
          .get();
        if (m)
          out.message = { id: m.id, content: m.content, meta: m.meta ?? null };
      }
      if (fresh.status === "error")
        out.error = fresh.error ?? "Ответ не получен. Попробуйте ещё раз.";
      return out;
    }
    return {
      ...base,
      status: fresh?.status ?? turn.status,
      waiting: true,
    };
  }
  if (turn.status === "generating" && !turn.llmPending) {
    await startLegacyTurn({ turnId: tid, tgId, conversationId: turn.conversationId });
    return { ...base, status: "generating", pending: true };
  }
  if (turn.llmPending === "legacy_claim") {
    // Освобождается только захват до записи nonce и до отправки телефону.
    if (ctx.legacyClaim && Number(ctx.legacyClaimAt) <= Date.now() - LEGACY_CLAIM_MS)
      await db.run(RELEASE_LEGACY_SQL, { ":turnId":tid, ":tgId":tgId,
        ":conversationId":turn.conversationId, ":claim":ctx.legacyClaim,
        ":now":Date.now(), ":cutoff":Date.now() - LEGACY_CLAIM_MS });
    return { ...base, status: turn.status, waiting: true };
  }
  // Ожидание ответа ask_user: задание живо на телефоне, ход не продвигается и
  // НЕ перевыдаётся (перевыдача потеряла бы ожидание в памяти задания).
  // 10 минут без ответа или недоступный релей закрывают ход остановкой;
  // карточка вопросов остаётся в чате для ответа следующим сообщением.
  const ask = ctx.askUser;
  if (turn.llmPending && ctx.stage !== "result_ready" && ask?.state === "asked") {
    const askedAt = Number(ask.askedAt) || 0;
    const expired = askedAt > 0 && Date.now() - askedAt > ASK_TIMEOUT_MS;
    if (expired || (await relayUnavailable())) {
      const nextAsk = { ...ask, state: "expired" };
      // Терминальный переход — CAS: трассу с вопросами пишет победитель.
      const claimed = await claimTerminal(tid, {
        status: "stopped",
        llmPending: null,
        llmCtx: { ...ctx, askUser: nextAsk },
      });
      if (!claimed) return await freshOutput(base, tid, tgId);
      // Трасса с вопросами сохраняется в ленту: пользователь увидит, что
      // модель спрашивала, даже после остановки хода по таймауту.
      try {
        const convT = await getConversationById(turn.conversationId, tgId);
        await saveTurnTrace(
          convT,
          { ...turn, llmCtx: { ...ctx, askUser: nextAsk } },
          {
            status: "expired",
            error: expired
              ? "Время ожидания ответа на вопросы вышло."
              : "Сервер был недоступен — ожидание ответа прервано.",
          },
        );
      } catch (_) {}
      return { ...base, askUser: nextAsk, status: "stopped" };
    }
    return { ...base, status: turn.status, waiting: true };
  }
  if (turn.llmPending) {
    const sentAt = turn.llmSentAt ? new Date(turn.llmSentAt).getTime() : 0;
    // Токены обновляют updatedAt: пока стрим идёт, перевыдача не нужна
    // и не должна менять nonce у работающего задания.
    const updatedAt = turn.updatedAt ? new Date(turn.updatedAt).getTime() : 0;
    const activeAt = Math.max(sentAt, updatedAt);
    if (activeAt && Date.now() - activeAt > STALE_MS) {
      // Исполнитель точно недоступен (нет туннеля / релей молчит дольше
      // запаса): не ждём шесть перевыдач, а закрываем ход честно.
      if (await relayUnavailable()) {
        if (await closeError(turn, UNAVAILABLE))
          return { ...base, status: "error", error: UNAVAILABLE };
        return await freshOutput(base, tid, tgId);
      }
      // Старый протокол не подтверждает приём долговечно: по таймауту нельзя
      // отличить потерянный запрос от работающей генерации, повтор создаёт дубль.
    }
    return { ...base, status: turn.status, waiting: true };
  }
  return { ...base, status: turn.status };
}

// Ограниченный фоновый шаг старых ходов, не связанных с новой очередью.
export async function recoverLegacyTurn() {
  const turn = await db.select().from(turns).where(and(eq(turns.status, "generating"),
    sql`NOT EXISTS (SELECT 1 FROM jobs j WHERE j.turn_id=${turns.turnId} AND j.tg_id=${turns.tgId} AND j.conversation_id=${turns.conversationId})`,
    sql`EXISTS (SELECT 1 FROM conversations c WHERE c.id=${turns.conversationId} AND c.tg_id=${turns.tgId} AND c.deleting_at IS NULL)`,
    sql`(${turns.llmPending} IS NULL OR ${turns.llmPending}='legacy_claim' OR CASE WHEN json_valid(${turns.llmCtx}) THEN json_extract(${turns.llmCtx}, '$.stage')='result_ready' ELSE 0 END)`))
    .orderBy(sql`CASE WHEN json_valid(${turns.llmCtx}) THEN CASE WHEN json_extract(${turns.llmCtx}, '$.stage')='result_ready' THEN 0 ELSE 1 END ELSE 1 END`, turns.updatedAt).limit(1).get();
  return turn ? stepTurn(turn) : null;
}

// Все незавершённые ходы пользователя за один вызов: параллельные чаты
// продвигаются вместе, Close/Resume не зависит от открытого экрана.
export async function sweepTurns({ tgId }) {
  const allTurns = await db
    .select()
    .from(turns)
    .where(eq(turns.tgId, tgId))
    .orderBy(desc(turns.createdAt))
    .limit(30)
    .all();
  const ids = allTurns.map(r => r.turnId);
  const jobFields = { jobId:jobs.jobId,turnId:jobs.turnId,conversationId:jobs.conversationId,
    status:jobs.status,answerText:jobs.answerText,answerMessageId:jobs.answerMessageId,result:jobs.result,
    question:jobs.question,error:jobs.error,updatedAt:jobs.updatedAt,createdAt:jobs.createdAt };
  const ownedJobs = await db.select(jobFields).from(jobs).where(and(eq(jobs.tgId,tgId),
    sql`EXISTS (SELECT 1 FROM conversations c WHERE c.id=${jobs.conversationId} AND c.tg_id=${jobs.tgId} AND c.deleting_at IS NULL)`,
    ids.length ? or(notInArray(jobs.status,TERMINAL),inArray(jobs.turnId,ids)) : notInArray(jobs.status,TERMINAL)))
    .orderBy(desc(jobs.createdAt)).all();
  // Даже скрытое из-за удаления задание не должно попасть в старый
  // исполнитель: изоляция определяется связью turn_id, а не видимостью чата.
  const linked = ids.length ? await db.select({turnId:jobs.turnId}).from(jobs)
    .where(and(eq(jobs.tgId,tgId),inArray(jobs.turnId,ids))).all() : [];
  const jobTurns = new Set(linked.map(j => j.turnId));
  const rows = allTurns.filter(r => !jobTurns.has(r.turnId));
  const active = rows.filter((r) => !TERMINAL.includes(r.status)).slice(0, 6);
  const out = [];
  const jobCutoff = Date.now() - 180e3;
  for (const job of ownedJobs) {
    if (TERMINAL.includes(job.status) && (!job.updatedAt || new Date(job.updatedAt).getTime() < jobCutoff)) continue;
    const status = TERMINAL.includes(job.status) ? job.status : "generating";
    if (job.status === "stopped") await saveStoppedJobThinking(job, tgId);
    const item = { turnId:job.turnId,conversationId:job.conversationId,status,jobStatus:job.status,
      answerText:job.answerText ?? "",thinking:typeof job.result?.thinking === "string" ? job.result.thinking : "",
      askUser:job.question ?? null };
    if (job.status === "error") item.error = humanizeResultError(job.error);
    if (job.status === "done" && job.answerMessageId) {
      const m = await db.select().from(messages).where(and(eq(messages.id,job.answerMessageId),
        eq(messages.tgId,tgId),eq(messages.conversationId,job.conversationId))).get();
      if (m) item.message = { id:m.id,content:m.content,meta:m.meta ?? null };
    }
    out.push(item);
  }
  for (const turn of active) {
    try {
      out.push(await stepTurn(turn));
    } catch (e) {
      out.push({
        turnId: turn.turnId,
        conversationId: turn.conversationId,
        status: turn.status,
        answerText: turn.answerText ?? "",
        thinking: String(turn.llmCtx?.thinking ?? ""),
        waiting: true,
        sweepError: String(e?.message ?? e).slice(0, 120),
      });
    }
  }
  // Финал хода доставляется клиенту один раз — тем опросом, который
  // завершил ход. Если этот ответ потерялся (таймаут, обрыв связи),
  // клиент не узнает об окончании и будет вечно показывать «стоп».
  // Поэтому свежие финалы дублируются в течение трёх минут: обработка
  // на клиенте идемпотентна (повторное сообщение отсечётся по id).
  const cutoff = Date.now() - 180e3;
  const recent = rows
    .filter(
      (r) =>
        TERMINAL.includes(r.status) &&
        r.updatedAt &&
        new Date(r.updatedAt).getTime() >= cutoff,
    )
    .slice(0, 8);
  for (const r of recent) {
    const payload = {
      turnId: r.turnId,
      conversationId: r.conversationId,
      status: r.status,
      answerText: r.answerText ?? "",
      thinking: String(r.llmCtx?.thinking ?? ""),
      askUser: r.llmCtx?.askUser ?? null,
    };
    if (r.status === "done" && r.answerMessageId) {
      const m = await db
        .select()
        .from(messages)
        .where(eq(messages.id, r.answerMessageId))
        .get();
      if (m)
        payload.message = { id: m.id, content: m.content, meta: m.meta ?? null };
    }
    if (r.status === "error") payload.error = r.error ?? null;
    out.push(payload);
  }
  // Ручные компактизации («Сжать диалог»): живой статус для блока
  // «Сжатие сессии». Только свежие события; текст чекпоинта не передаём —
  // клиент заберёт его одним refetch истории, когда статус станет done.
  const compactions = [];
  const convRows = await db
    .select()
    .from(conversations)
    .where(eq(conversations.tgId, tgId))
    .all();
  for (const conv of convRows) {
    if (!conv.compaction) continue;
    if (Date.now() - (Number(conv.compaction.at) || 0) > 10 * 60 * 1000)
      continue;
    const d = await describeCompaction(conv);
    if (!d) continue;
    compactions.push({
      conversationId: conv.id,
      status: d.status,
      before: d.before,
      after: d.after,
      upto: d.upto,
      at: d.at,
    });
  }
  return { turns: out, compactions };
}

function badAnswers(message) {
  const e = new Error(message);
  e.code = "BAD_ANSWERS";
  return e;
}

// Ответы пользователя: ровно по одному на каждый вопрос, выбранный готовый
// вариант либо собственный текст.
function normalizeAskAnswers(questions, answers) {
  const qs = Array.isArray(questions) ? questions : [];
  const list = Array.isArray(answers) ? answers : [];
  if (!qs.length || list.length !== qs.length)
    throw badAnswers("Ответьте на все вопросы");
  return qs.map((q, i) => {
    const a = list[i] ?? {};
    const selected = String(a?.selected ?? "").trim();
    const custom = String(a?.custom ?? "").trim();
    const labels = (Array.isArray(q?.options) ? q.options : []).map((o) =>
      String(o?.label ?? ""),
    );
    const header = q?.header ? String(q.header) : null;
    const question = String(q?.question ?? "");
    if (selected && labels.includes(selected))
      return { header, question, selected };
    if (custom) return { header, question, custom: custom.slice(0, 2000) };
    throw badAnswers("Ответьте на все вопросы");
  });
}

// Ответ на живой ask_user: сохраняет ответы в ход и доставляет их телефону
// вебхуком. Если телефон уже не ждёт (перезапуск) или время истекло, ход
// закрывается остановкой, а карточка остаётся в чате.
export async function answerQuestion({ turnId, tgId, answers, nonce = null }) {
  const tid = sanitizeTurnId(turnId);
  if (!tid) {
    const e = new Error("Не удалось отправить ответ. Попробуйте ещё раз.");
    e.code = "BAD_TURN";
    throw e;
  }
  const job = await findJobQuestion(tid, tgId);
  if (job) {
    if (!nonce || job.question?.nonce !== nonce || job.status !== "waiting_question")
      return { ok:false, stale:true, status:job.status };
    const clean = normalizeAskAnswers(job.question.questions, answers);
    return saveJobAnswer({ job, tgId, nonce, answers:clean });
  }
  const turn = await loadOwnedTurn(tid, tgId);
  if (!turn) {
    const e = new Error("Вопрос больше не актуален.");
    e.code = "TURN_NOT_FOUND";
    throw e;
  }
  const ctx = turn.llmCtx ?? {};
  const ask = ctx.askUser;
  if (TERMINAL.includes(turn.status) || !ask || ask.state !== "asked")
    return { ok: false, status: turn.status, stale: true };
  const askedAt = Number(ask.askedAt) || 0;
  if (!askedAt || Date.now() - askedAt > ASK_TIMEOUT_MS) {
    const nextAsk = { ...ask, state: "expired" };
    // Терминальный переход — CAS: параллельный sweep не дублирует трассу.
    const claimed = await claimTerminal(tid, {
      status: "stopped",
      llmPending: null,
      llmCtx: { ...ctx, askUser: nextAsk },
    });
    if (!claimed) {
      const fresh = await loadOwnedTurn(tid, tgId);
      return { ok: false, status: fresh?.status ?? turn.status, stale: true };
    }
    try {
      const convA = await getConversationById(turn.conversationId, tgId);
      await saveTurnTrace(
        convA,
        { ...turn, llmCtx: { ...ctx, askUser: nextAsk } },
        { status: "expired" },
      );
    } catch (_) {}
    return { ok: false, status: "stopped", stale: true };
  }
  const clean = normalizeAskAnswers(ask.questions, answers);
  const answered = { ...ask, state: "answered", answers: clean, answeredAt: Date.now() };
  await touch(tid, { llmCtx: { ...ctx, askUser: answered } });
  let r = null;
  try {
    r = await sendAskAnswer({ turnId: tid, nonce: ask.nonce, answers: clean });
  } catch (e) {
    // Релей не принял ответ: вопрос возвращается в ожидание, можно повторить.
    await touch(tid, { llmCtx: { ...ctx, askUser: ask } });
    throw e;
  }
  if (r && r.ok === false) {
    const nextAsk = { ...ask, state: "expired" };
    const claimed = await claimTerminal(tid, {
      status: "stopped",
      llmPending: null,
      llmCtx: { ...ctx, askUser: nextAsk },
    });
    if (!claimed) {
      const fresh = await loadOwnedTurn(tid, tgId);
      return { ok: false, status: fresh?.status ?? turn.status, stale: true };
    }
    try {
      const convA = await getConversationById(turn.conversationId, tgId);
      await saveTurnTrace(
        convA,
        { ...turn, llmCtx: { ...ctx, askUser: nextAsk } },
        { status: "expired", error: "Ответ не был доставлен." },
      );
    } catch (_) {}
    return { ok: false, status: "stopped", stale: true };
  }
  return { ok: true, status: "answered" };
}

// Отмена карточки вопросов («Отмена» на карточке): ход останавливается
// (если он ещё жив), вопрос помечается cancelled — карточка не возвращается,
// пока пользователь не напишет новое сообщение. Состояние живёт в
// llmCtx.askUser.state, поэтому переживает перезапуск приложения.
export async function cancelAsk({ turnId, tgId }) {
  const tid = sanitizeTurnId(turnId);
  if (!tid) {
    const e = new Error("Не удалось отменить вопрос. Попробуйте ещё раз.");
    e.code = "BAD_TURN";
    throw e;
  }
  const turn = await loadOwnedTurn(tid, tgId);
  // Живая карточка задания: помечаем вопрос отменённым и останавливаем задание.
  const jobResult = await cancelJobQuestionByTurn({ turnId: tid, tgId }).catch(() => null);
  if (jobResult) return jobResult;
  if (!turn) return { ok: true, status: "gone" }; // хода нет — карточки всё равно не должно быть
  return cancelAskTurn(turn, tgId);
}

// То же самое по conversationId: клиенту не обязательно знать turnId —
// сервер сам находит подлежащий отмене ход (последний в чате с открытым
// вопросом, тем же правилом, что getActiveAsk) и гасит его.
export async function cancelAskForConversation({ conversationId, tgId }) {
  const convId = Number(conversationId);
  if (!Number.isFinite(convId) || convId <= 0) return { ok: true, status: "gone" };
  // Живая карточка задания диалога имеет приоритет над трассами старых ходов.
  const jobResult = await cancelJobQuestionByConversation({ conversationId: convId, tgId }).catch(() => null);
  if (jobResult) return jobResult;
  const rows = await db
    .select()
    .from(turns)
    .where(and(eq(turns.conversationId, convId), eq(turns.tgId, tgId)))
    .orderBy(desc(turns.createdAt))
    .limit(8)
    .all();
  for (const r of rows) {
    const a = r?.llmCtx?.askUser;
    if (!a || !Array.isArray(a.questions) || !a.questions.length) continue;
    if (a.state === "answered" || a.state === "cancelled") {
      return { ok: true, status: "gone" };
    }
    return cancelAskTurn(r, tgId);
  }
  return { ok: true, status: "gone" };
}

// Общее ядро отмены ask_user: карточка гаснет, живой ход останавливается.
// turnId — строковый PRIMARY KEY таблицы turns (не число).
async function cancelAskTurn(turn, tgId) {
  const tid = turn.turnId;
  const ctx = turn.llmCtx ?? {};
  const ask = ctx.askUser;
  if (!ask || !Array.isArray(ask.questions) || !ask.questions.length) {
    return { ok: true, status: turn.status };
  }
  if (ask.state === "cancelled" || ask.state === "answered") {
    return { ok: true, status: turn.status };
  }
  const nextAsk = { ...ask, state: "cancelled", cancelledAt: Date.now() };
  const nextCtx = { ...ctx, askUser: nextAsk };
  const conv = await getConversationById(turn.conversationId, tgId);
  if (TERMINAL.includes(turn.status)) {
    // Ход уже завершён (таймаут/ручная остановка): просто гасим карточку.
    await touch(tid, { llmPending: null, llmCtx: nextCtx });
    return { ok: true, status: turn.status };
  }
  // Терминальный переход — CAS: параллельные «Отмена»/sweep не дублируют
  // сохранение текста или трассы.
  const claimed = await claimTerminal(tid, {
    status: "stopped",
    llmPending: null,
    llmCtx: nextCtx,
  });
  if (!claimed) {
    const fresh = await loadOwnedTurn(tid, tgId);
    return { ok: true, status: fresh?.status ?? turn.status };
  }
  const partial = String(turn.answerText ?? "").trim();
  if (partial && conv) {
    // Частичный ответ — настоящий контент: сохраняем с вопросами в meta.
    try {
      const m = await finishTurn(
        conv,
        partial,
        buildMeta({
          started: ctx?.startedAt ?? Date.now(),
          model: ctx?.model ?? null,
          reasoningEffort: ctx?.effort ?? null,
          thinking: turnThinking(ctx),
          error: "stopped by user",
          ask: nextAsk,
          trace: "stopped",
        }),
      );
      await touch(tid, { answerDone: true, answerMessageId: m.id });
      await sendCancel(tid, turn.llmCtx?.nonce);
      return { ok: true, status: "stopped", saved: true };
    } catch (_) {}
  }
  // Частичного текста нет: сохраняем трассу (размышления + вопросы).
  try {
    await saveTurnTrace(
      conv,
      { ...turn, llmCtx: nextCtx },
      { status: "stopped", error: "Вопросы отменены пользователем." },
    );
  } catch (_) {}
  await sendCancel(tid, turn.llmCtx?.nonce);
  return { ok: true, status: "stopped" };
}

export async function stopTurn({ turnId, tgId }) {
  const tid = sanitizeTurnId(turnId);
  if (!tid) {
    const e = new Error("Не удалось остановить. Попробуйте ещё раз.");
    e.code = "BAD_TURN";
    throw e;
  }
  const queued = await stopJob({ turnId: tid, tgId });
  if (queued) {
    if (queued.status === "stopped") {
      const job = await db.select().from(jobs).where(and(eq(jobs.turnId, tid), eq(jobs.tgId, tgId))).get();
      if (job && await saveStoppedJobThinking(job, tgId)) queued.saved = true;
    }
    return queued;
  }
  const turn = await loadOwnedTurn(tid, tgId);
  if (!turn) {
    const e = new Error("Не удалось остановить. Попробуйте ещё раз.");
    e.code = "TURN_NOT_FOUND";
    throw e;
  }
  if (TERMINAL.includes(turn.status)) return { status: turn.status };
  const partial = String(turn.answerText ?? "").trim();
  const conv = await getConversationById(turn.conversationId, tgId).catch(
    () => null,
  );
  // Терминальный переход — CAS: параллельные «Стоп»/sweep не дублируют
  // ответ в ленте; проигравший просто читает свежий статус.
  const claimed = await claimTerminal(tid, {
    status: "stopped",
    llmPending: null,
  });
  if (!claimed) {
    const fresh = await loadOwnedTurn(tid, tgId);
    return { status: fresh?.status ?? turn.status };
  }
  if (partial && conv) {
    // Частичный текст — настоящий контент: сохраняем его как ответ.
    try {
      const m = await finishTurn(
        conv,
        partial,
        buildMeta({
          started: turn.llmCtx?.startedAt ?? Date.now(),
          model: turn.llmCtx?.model ?? null,
          reasoningEffort: turn.llmCtx?.effort ?? null,
          thinking: turnThinking(turn.llmCtx ?? {}),
          error: "stopped by user",
          ask: turn.llmCtx?.askUser ?? null,
          trace: "stopped",
        }),
      );
      await touch(tid, { answerDone: true, answerMessageId: m.id });
      await sendFinal({ tgId: turn.tgId, turnId: tid, text: partial });
      // Генерация на телефоне гасится и в ветке с частичным текстом.
      await sendCancel(tid, turn.llmCtx?.nonce);
      return { status: "stopped", saved: true };
    } catch (_) {}
  }
  try {
    await saveTurnTrace(conv, turn, { status: "stopped" });
  } catch (_) {}
  await sendCancel(tid, turn.llmCtx?.nonce);
  return { status: "stopped", saved: false };
}
