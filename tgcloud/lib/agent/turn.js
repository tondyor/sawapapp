// Ход: память и состояния. Модель НИКОГДА не стримится в изолят — телефон
// держит стрим целиком, сервер получает токены короткими колбэками
// (phoneIngest) и финалы шагов (phoneAdvance -> chain.advanceTurn).
// Нарезки размышлений и «продолжай с места обрыва» больше не существует.
import { db } from "sdk";
import { eq, and, desc } from "sdk/db";
import { turns, files, messages } from "../../schema.js";
import { MAX_MESSAGE_CHARS } from "../config.js";
import {
  sanitizeTurnId,
  createRecorder,
  cleanupConversationTurns,
} from "../turnEvents.js";
import {
  prepareTurn,
  getHistory,
  getConversationById,
  deleteMessagesAfter,
  finishTurn,
  buildMeta,
} from "../chat.js";
import { sendFinal } from "../chatDraft.js";
import { getAgentOrDefault } from "../agents.js";
import { lastUserImages, resendStalled, firstTaskForTurn, advanceTurn } from "./chain.js";
import { sendThinkingDraft } from "../chatDraft.js";
import { sendTaskAsync, sendCancel } from "../relay.js";

const TERMINAL = ["done", "error", "stopped"];
const STALE_MS = 120e3;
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
export async function startTurn({
  tgUser,
  agentId,
  text,
  conversationId,
  attachmentIds,
  fromMessageId,
  turnId: requestedTurnId,
}) {
  let prepared, question;
  if (fromMessageId) {
    const conv0 = await getConversationById(
      Number(conversationId) || 0,
      tgUser.id,
    );
    if (!conv0) {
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
          eq(messages.conversationId, conv0.id),
        ),
      )
      .get();
    if (!msg || msg.role !== "user") {
      const e = new Error("Сообщение не найдено");
      e.code = "MESSAGE_NOT_FOUND";
      throw e;
    }
    await deleteMessagesAfter(conv0.id, msg.id);
    prepared = {
      agent: getAgentOrDefault(agentId ?? conv0.agentId),
      conv: conv0,
      history: await getHistory(conv0.id),
    };
    question =
      String(msg.content ?? "").trim() || "изображение";
  } else {
    if (
      (!text || !String(text).trim()) &&
      !(attachmentIds && attachmentIds.length)
    ) {
      const e = new Error("Пустое сообщение");
      e.code = "EMPTY_MESSAGE";
      throw e;
    }
    if (String(text ?? "").length > MAX_MESSAGE_CHARS) {
      const e = new Error(
        `Сообщение слишком длинное (максимум ${MAX_MESSAGE_CHARS} символов)`,
      );
      e.code = "TOO_LONG";
      throw e;
    }
    prepared = await prepareTurn({
      tgUser,
      agentId,
      text,
      conversationId,
      attachments: attachmentIds
        ? await resolveAttachments(tgUser.id, attachmentIds)
        : null,
      reuseLastUser: true,
      forceNewConversation: !conversationId,
    });
    question =
      String(text ?? "").trim() || (attachmentIds?.length ? "изображение" : "");
  }
  const { agent, conv, history } = prepared;
  const turnId =
    sanitizeTurnId(requestedTurnId) ?? genTurnId();
  const recorder = createRecorder({
    turnId,
    conversationId: conv.id,
    tgId: conv.tgId,
  });
  await cleanupConversationTurns(conv.id, turnId);
  await recorder.event("start", {
    model: null,
    agentId: agent.id,
    agentName: agent.name,
    pipeline: true,
  });
  const [row] = await db
    .insert(turns)
    .values({
      turnId,
      conversationId: conv.id,
      tgId: conv.tgId,
      agentId: agent.id,
      status: "planning",
      question,
      plan: null,
      currentStep: 0,
      findings: [],
      stepText: "",
      stepDone: false,
      stepAttempts: 0,
    })
    .returning();
  const hasImages = lastUserImages(history).length > 0;
  await recorder.event("plan_wait", { hasImages });
  await sendThinkingDraft({ tgId: conv.tgId, turnId, recorder });
  return {
    turnId: row.turnId,
    conversationId: conv.id,
    agentId: agent.id,
    agentName: agent.name,
    status: row.status,
    plan: row.plan,
    planMeta: { ok: true, pending: true },
  };
}
async function resolveAttachments(tgId, ids) {
  const out = [];
  for (const fid of ids.slice(0, 4).map(Number).filter(Boolean)) {
    const row = await db.select().from(files).where(eq(files.id, fid)).get();
    if (!row || row.tgId !== tgId) {
      const e = new Error("Вложение не найдено");
      e.code = "FILE_NOT_FOUND";
      throw e;
    }
    out.push({
      fileId: row.id,
      name: row.name,
      mime: row.mime,
      size: row.size,
    });
  }
  return out;
}
// Диспетчер: состояние хода; при пустом pending — запуск цепочки на телефоне;
// при зависшем задании (телефон недоступен) — перевыдача.
export async function runTurnStep({ turnId, tgId }) {
  const tid = sanitizeTurnId(turnId);
  if (!tid) {
    const e = new Error("Некорректный turnId");
    e.code = "BAD_TURN";
    throw e;
  }
  const turn = await loadOwnedTurn(tid, tgId);
  if (!turn) {
    const e = new Error("Ход не найден");
    e.code = "TURN_NOT_FOUND";
    throw e;
  }
  if (TERMINAL.includes(turn.status)) {
    if (turn.status === "done") return await donePayload(turn);
    return {
      status: turn.status,
      currentStep: turn.currentStep,
      plan: turn.plan,
      findings: turn.findings,
      ...(turn.status === "error" ? { error: turn.error } : {}),
    };
  }
  const conv = await getConversationById(turn.conversationId, tgId);
  if (!conv) {
    const e = new Error("Диалог не найден");
    e.code = "CONV_NOT_FOUND";
    throw e;
  }
  if (turn.status === "planning" && !turn.llmPending) {
    const first = await firstTaskForTurn({ turnId: tid, tgId });
    if (first) {
      try {
        await sendTaskAsync(first);
      } catch (e) {
        const err = String(e?.message ?? e).slice(0, 200);
        await touch(tid, { llmPending: null });
        const recorder = createRecorder({
          turnId: tid,
          conversationId: turn.conversationId,
          tgId,
        });
        await recorder.event("relay_fail", { message: err });
        return {
          status: "planning",
          planMeta: { ok: false, pending: true, error: err },
        };
      }
    }
    return {
      status: "planning",
      planMeta: { ok: true, pending: true },
    };
  }
  if (turn.status === "executing" || turn.status === "synthesizing") {
    if (turn.llmPending && turn.llmCtx?.stage === "result_ready") {
      // Телефон закончил стрим: результат уже в ходе — продвигаем ход
      // коротким серверным вызовом и отправляем следующее задание.
      const r = await advanceTurn({
        turnId: tid,
        tgId,
        nonce: turn.llmCtx.nonce,
        kind: turn.llmCtx.kind,
        result: turn.llmCtx.result ?? null,
        error: turn.llmCtx.resultError ?? null,
      });
      const fresh = await loadOwnedTurn(tid, tgId);
      if (r?.next) {
        try {
          await sendTaskAsync(r.next);
        } catch (_) {}
      }
      if (fresh && TERMINAL.includes(fresh.status)) {
        if (fresh.status === "done") return await donePayload(fresh);
        return { status: fresh.status, error: fresh.error ?? undefined };
      }
      if (fresh?.status === "synthesizing") {
        return {
          status: "synthesizing",
          currentStep: fresh.currentStep,
          plan: fresh.plan,
          findings: fresh.findings,
          partial: true,
          appended: 0,
          totalChars: (fresh.answerText ?? "").length,
        };
      }
      return {
        status: "executing",
        currentStep: fresh?.currentStep ?? turn.currentStep,
        plan: fresh?.plan ?? turn.plan,
        findings: fresh?.findings ?? turn.findings,
        waiting: true,
      };
    }
    if (!turn.llmPending) {
      // Восстановление после сбоя: pending потерян — перевыдача задания.
      const payload = await resendStalled({ turnId: tid, tgId });
      if (payload) {
        try {
          await sendTaskAsync(payload);
        } catch (_) {}
      }
    } else {
      const sentAt = turn.llmSentAt
        ? new Date(turn.llmSentAt).getTime()
        : 0;
      if (sentAt && Date.now() - sentAt > STALE_MS) {
        // Телефон молчит — перевыдача того же задания с новым nonce.
        const payload = await resendStalled({ turnId: tid, tgId });
        if (payload) {
          try {
            await sendTaskAsync(payload);
          } catch (_) {}
        }
      }
    }
    if (turn.status === "synthesizing") {
      return {
        status: "synthesizing",
        currentStep: turn.currentStep,
        plan: turn.plan,
        findings: turn.findings,
        partial: true,
        appended: 0,
        totalChars: (turn.answerText ?? "").length,
      };
    }
    return {
      status: "executing",
      currentStep: turn.currentStep,
      plan: turn.plan,
      findings: turn.findings,
      waiting: true,
    };
  }
  return {
    status: turn.status,
    currentStep: turn.currentStep,
    plan: turn.plan,
    findings: turn.findings,
  };
}
// Совместимость с клиентом: синтез выполняет телефон, здесь только состояние.
export async function finishTurnSynthesis({ turnId, tgId }) {
  const tid = sanitizeTurnId(turnId);
  if (!tid) {
    const e = new Error("Некорректный turnId");
    e.code = "BAD_TURN";
    throw e;
  }
  const turn = await loadOwnedTurn(tid, tgId);
  if (!turn) {
    const e = new Error("Ход не найден");
    e.code = "TURN_NOT_FOUND";
    throw e;
  }
  if (turn.status === "done") return await donePayload(turn);
  if (turn.status === "stopped") return { status: "stopped" };
  if (turn.status === "error") return { status: "error", error: turn.error };
  if (turn.status === "synthesizing") {
    return {
      status: "synthesizing",
      partial: true,
      appended: 0,
      totalChars: (turn.answerText ?? "").length,
    };
  }
  return {
    status: turn.status,
    currentStep: turn.currentStep,
    plan: turn.plan,
    findings: turn.findings,
  };
}
export async function stopTurn({ turnId, tgId }) {
  const tid = sanitizeTurnId(turnId);
  if (!tid) {
    const e = new Error("Некорректный turnId");
    e.code = "BAD_TURN";
    throw e;
  }
  const turn = await loadOwnedTurn(tid, tgId);
  if (!turn) {
    const e = new Error("Ход не найден");
    e.code = "TURN_NOT_FOUND";
    throw e;
  }
  if (TERMINAL.includes(turn.status)) return { status: turn.status };
  const conv = await getConversationById(turn.conversationId, tgId);
  const findings = Array.isArray(turn.findings) ? turn.findings : [];
  const done = findings.filter((f) => f.ok);
  const failed = findings.filter((f) => !f.ok);
  const lines = ["⏹ Ход остановлен."];
  if (findings.length) {
    lines.push(
      `Шагов выполнено: ${done.length}${failed.length ? `, не удалось: ${failed.length}` : ""}.`,
    );
    lines.push(...done.slice(0, 6).map((f) => `• ${f.title || f.type}`));
    if (failed.length)
      lines.push(...failed.slice(0, 3).map((f) => `✕ ${f.title || f.type}`));
    if (done.some((f) => f.text)) {
      lines.push("");
      lines.push("Найдено к моменту остановки:");
      for (const f of done.filter((x) => x.text).slice(0, 4))
        lines.push(`— ${String(f.text).slice(0, 300)}`);
    }
  } else {
    lines.push("Ход остановлен до завершения шагов.");
  }
  if (conv) {
    try {
      await finishTurn(
        conv,
        lines.join("\n"),
        buildMeta({
          started: Date.now(),
          steps: findings.map((f) => ({
            type: f.type,
            title: f.title,
            ms: f.ms,
            ok: f.ok,
          })),
          error: "stopped by user",
        }),
      );
    } catch (_) {}
  }
  await touch(tid, { status: "stopped", llmPending: null });
  await sendCancel(tid);
  const recorder = createRecorder({
    turnId: tid,
    conversationId: turn.conversationId,
    tgId,
  });
  await recorder.event("stop", { steps: done.length });
  await sendFinal({ tgId: turn.tgId, turnId: tid, text: lines.join("\n"), recorder });
  return {
    status: "stopped",
    stepsDone: done.length,
    summary: lines.join("\n"),
  };
}
export async function getTurn({ turnId, conversationId, tgId }) {
  if (turnId) {
    const row = await loadOwnedTurn(sanitizeTurnId(turnId) ?? "", tgId);
    return row ? turnView(row) : null;
  }
  const rows = await db
    .select()
    .from(turns)
    .where(
      and(
        eq(turns.conversationId, Number(conversationId) || 0),
        eq(turns.tgId, tgId),
      ),
    )
    .orderBy(desc(turns.createdAt))
    .limit(10)
    .all();
  const active = rows.find((r) => !TERMINAL.includes(r.status));
  return active ? turnView(active) : null;
}
function turnView(row) {
  return {
    turnId: row.turnId,
    conversationId: row.conversationId,
    status: row.status,
    question: row.question,
    plan: row.plan,
    currentStep: row.currentStep,
    findings: row.findings,
    error: row.error,
    createdAt: row.createdAt,
  };
}
