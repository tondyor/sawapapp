// Цепочка хода без нарезки: телефон держит стрим модели целиком и в реальном
// времени отдаёт токены (phoneIngest -> память + черновики), финал шага
// приходит коротким колбэком phoneAdvance -> advanceTurn продвигает ход и
// возвращает следующее задание (телефон выполняет его сам). Изолят ни в одном
// месте не ждёт модель — обрывать нечего, «продолжай с места обрыва» удалено.
import { db } from "sdk";
import { eq, and } from "sdk/db";
import { turns, conversations, messages, files } from "../../schema.js";
import { createRecorder } from "../turnEvents.js";
import {
  buildLlmMessages,
  finishTurn,
  buildMeta,
  getHistory,
  getConversationById,
} from "../chat.js";
import { sendFinal, sendThinkingDraft } from "../chatDraft.js";
import {
  buildPlanTask,
  processPlanText,
  planKey,
  MAX_PLAN_STEPS,
  fallbackPlan,
  fastPathPlan,
} from "./pipeline.js";
import { EXECUTORS, hasExecutor, isFinalStep, historyWithoutTurnQuestion } from "./executors.js";
import {
  getAgentOrDefault,
} from "../agents.js";
import { MARKETER_AGENT_ID, ensureMarketerSkills, getMarketerSkillFile } from "../skills/mSkills.js";
import { skillsToolFor, getSkill } from "../skills/index.js";
import {
  getAnswerModel,
  getMathModel,
  getDeepReasonModel,
  getParseModel,
  getVisionModel,
  getCompressModel,
} from "../nvidia.js";
import { readFileBytes, bytesToBase64 } from "../files.js";
import { VISION_READER_PROMPT, MAX_IMAGE_BYTES } from "../config.js";

function genNonce() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
async function touch(turnId, patch) {
  await db
    .update(turns)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(turns.turnId, turnId));
}
export function lastUserImages(history) {
  const lastUser = [...(history ?? [])]
    .reverse()
    .find((m) => m.role === "user");
  return (lastUser?.attachments ?? []).filter((a) => {
    const mime = String(a.mime ?? "").toLowerCase();
    return mime.startsWith("image/") && mime !== "image/svg+xml";
  });
}
function stepsMeta(findings, finalStep) {
  return [
    ...findings.map((f) => ({
      type: f.type,
      title: f.title,
      ms: f.ms,
      ok: f.ok,
      finding: String(f.text ?? "").slice(0, 800),
    })),
    finalStep,
  ];
}
async function loadCtx(turnId, tgId) {
  const turn = await db
    .select()
    .from(turns)
    .where(eq(turns.turnId, String(turnId)))
    .get();
  if (!turn || turn.tgId !== tgId) return null;
  const conv = await getConversationById(turn.conversationId, tgId);
  if (!conv) return null;
  const history = await getHistory(conv.id);
  const agent = getAgentOrDefault(turn.agentId);
  const recorder = createRecorder({
    turnId: turn.turnId,
    conversationId: turn.conversationId,
    tgId,
  });
  return { turn, conv, history, agent, recorder, findings: Array.isArray(turn.findings) ? [...turn.findings] : [] };
}
// Диспетчер: фиксирует pending и возвращает полезную нагрузку для телефона.
async function dispatch(turn, task, extra = {}) {
  const nonce = genNonce();
  const llmCtx = {
    nonce,
    kind: task.kind,
    ...(task.ingest ? { ingest: task.ingest } : {}),
    ...extra,
  };
  await touch(turn.turnId, {
    llmPending: task.kind,
    llmCtx,
    llmSentAt: new Date(),
  });
  return {
    type: "llm",
    turnId: turn.turnId,
    tgId: turn.tgId,
    nonce,
    kind: task.kind,
    ingest: task.ingest ?? extra.ingest ?? "none",
    model: task.model,
    messages: task.messages,
    opts: task.opts ?? {},
  };
}
// Переход к синтезу (финальный ответ).
async function synthTransition(ctx, findings) {
  const { turn, conv, agent, history } = ctx;
  await touch(turn.turnId, { status: "synthesizing" });
  const base = await buildLlmMessages(
    agent,
    historyWithoutTurnQuestion(history, turn.question),
    {
      includeSkillTool: agent.id === MARKETER_AGENT_ID,
      checkpoint: conv?.checkpoint ?? null,
    },
  );
  const findingsText = findings.length
    ? findings
        .map(
          (f, i) =>
            `[${i + 1}] ${f.title} (${f.type}, ${f.ok ? "успешно" : "не удалось"}):\n${f.text}`,
        )
        .join("\n\n")
    : "(шаги не дали находок)";
  const acc = turn.answerText ?? "";
  base.push({
    role: "user",
    content: [
      `Вопрос пользователя: ${turn.question}`,
      "Результаты выполненных шагов хода:",
      findingsText,
      acc
        ? `Вот как ты уже писал ответ:\n${acc}\nИспользуй это как контекст. Пиши ответ дальше, не повторяя написанное.`
        : "Составь финальный ответ пользователю на основе находок. Если инструмент не сработал — скажи об этом честно и ответь тем, что есть. Отвечай на языке вопроса.",
    ].join("\n\n"),
  });
  const model = await getAnswerModel();
  const opts = { maxTokens: 8192 };
  if (agent.id === MARKETER_AGENT_ID) {
    const dbSkills = await ensureMarketerSkills();
    const tool = skillsToolFor(agent, dbSkills);
    if (tool) opts.tools = [tool];
  }
  return {
    task: {
      kind: "synth",
      ingest: "synth",
      model,
      messages: base,
      opts,
    },
    findings,
  };
}
// Построение задания для шага плана (или переход дальше/к синтезу).
async function taskForStep(ctx, idx) {
  const { turn, conv, agent, history, recorder } = ctx;
  let findings = ctx.findings;
  const plan = Array.isArray(turn.plan) ? turn.plan : [];
  const step = plan[idx];
  if (!step) return synthTransition(ctx, findings);
  if (step.duplicate) {
    findings.push({
      index: idx,
      type: step.type,
      title: step.title,
      ok: true,
      ms: 0,
      text: "Шаг с таким же запросом уже выполнялся ранее — пропущен.",
    });
    await recorder.event("step_done", {
      index: idx,
      type: step.type,
      title: step.title,
      ok: true,
      duplicate: true,
      ms: 0,
    });
    await touch(turn.turnId, { currentStep: idx + 1, findings });
    ctx.findings = findings;
    return taskForStep(ctx, idx + 1);
  }
  if (!hasExecutor(step.type)) {
    findings.push({
      index: idx,
      type: step.type,
      title: step.title,
      ok: false,
      ms: 0,
      text: `Неизвестный тип шага «${step.type}» — пропущен.`,
    });
    await recorder.event("step_done", {
      index: idx,
      type: step.type,
      title: step.title,
      ok: false,
      ms: 0,
    });
    await touch(turn.turnId, { currentStep: idx + 1, findings });
    ctx.findings = findings;
    return taskForStep(ctx, idx + 1);
  }
  if (isFinalStep(step.type)) return synthTransition(ctx, findings);
  // Синхронные шаги без LLM: поиск, чтение страницы, навык.
  if (["search", "read_url", "skill"].includes(step.type)) {
    const t0 = Date.now();
    try {
      const result = await EXECUTORS[step.type](step, {
        agent,
        conv,
        history,
        question: turn.question,
        findings,
        recorder,
        stepIndex: idx,
      });
      const raw = String(result.raw ?? "");
      const ms = Date.now() - t0;
      if (result.event) await recorder.event(step.type, result.event);
      await recorder.event("step_done", {
        index: idx,
        type: step.type,
        title: step.title,
        ok: true,
        ms,
      });
      if (result.finding != null) {
        findings.push({
          index: idx,
          type: step.type,
          title: step.title,
          ok: true,
          ms,
          text: result.finding,
        });
        await touch(turn.turnId, { currentStep: idx + 1, findings });
        ctx.findings = findings;
        return replanTask(ctx, idx);
      }
      if (raw.length <= 2000) {
        findings.push({
          index: idx,
          type: step.type,
          title: step.title,
          ok: true,
          ms,
          text: raw,
        });
        await touch(turn.turnId, { currentStep: idx + 1, findings });
        ctx.findings = findings;
        return replanTask(ctx, idx);
      }
      const compressModel = await getCompressModel();
      return {
        task: {
          kind: "compress",
          ingest: "none",
          model: compressModel,
          messages: [
            {
              role: "system",
              content:
                "Сожми отчёт шага AI-агента в находку для планировщика и финального ответа.\nСохрани все факты, числа, имена, надписи и ссылки ДОСЛОВНО. Убери воду и повторы.\nМаксимум 2000 знаков. Без вступлений и пояснений — только сжатый текст.",
            },
            { role: "user", content: raw },
          ],
          opts: { temperature: 0.2, maxTokens: 900 },
        },
        findings,
        extra: { stepIndex: idx, type: step.type, title: step.title, startedAt: t0, raw },
      };
    } catch (e) {
      const ms = Date.now() - t0;
      const errMsg = String(e?.message ?? e).slice(0, 300);
      findings.push({
        index: idx,
        type: step.type,
        title: step.title,
        ok: false,
        ms,
        text: `Инструмент «${step.type}» не сработал: ${errMsg}`,
      });
      await recorder.event("step_done", {
        index: idx,
        type: step.type,
        title: step.title,
        ok: false,
        ms,
        error: errMsg,
      });
      await touch(turn.turnId, { currentStep: idx + 1, findings });
      ctx.findings = findings;
      return taskForStep(ctx, idx + 1);
    }
  }
  if (step.type === "vision") {
    // Кэш: если у всех картинок уже есть описания — находка без LLM.
    const lastUser = [...history].reverse().find((m) => m.role === "user");
    if (!lastUser) {
      findings.push({
        index: idx,
        type: "vision",
        title: step.title,
        ok: true,
        ms: 0,
        text: "Изображений в последнем сообщении нет.",
      });
      await touch(turn.turnId, { currentStep: idx + 1, findings });
      ctx.findings = findings;
      return replanTask(ctx, idx);
    }
    const att = (lastUser.attachments ?? []).find(
      (a) =>
        String(a.mime ?? "").toLowerCase().startsWith("image/") &&
        a.mime !== "image/svg+xml" &&
        !a.vision,
    );
    if (!att) {
      const done = (lastUser.attachments ?? []).filter((a) => a.vision);
      const text = done.length
        ? done.map((a) => `${a.name}: ${a.vision}`).join("\n")
        : "Изображений для чтения нет.";
      findings.push({
        index: idx,
        type: "vision",
        title: step.title,
        ok: true,
        ms: 0,
        text: text.slice(0, 800),
      });
      await recorder.event("image", {
        index: idx,
        name: done.map((a) => a.name).join(", ") || null,
        description: text,
        cached: true,
      });
      await touch(turn.turnId, { currentStep: idx + 1, findings });
      ctx.findings = findings;
      return replanTask(ctx, idx);
    }
    const row = await db
      .select()
      .from(files)
      .where(eq(files.id, att.fileId))
      .get();
    if (!row || (row.size ?? 0) > MAX_IMAGE_BYTES) {
      findings.push({
        index: idx,
        type: "vision",
        title: step.title,
        ok: false,
        ms: 0,
        text: "Изображение слишком большое для анализа (максимум 3 МБ).",
      });
      await touch(turn.turnId, { currentStep: idx + 1, findings });
      ctx.findings = findings;
      return replanTask(ctx, idx);
    }
    const bytes = await readFileBytes(row);
    if (!bytes || !bytes.length) {
      findings.push({
        index: idx,
        type: "vision",
        title: step.title,
        ok: false,
        ms: 0,
        text: "Файл изображения недоступен.",
      });
      await touch(turn.turnId, { currentStep: idx + 1, findings });
      ctx.findings = findings;
      return replanTask(ctx, idx);
    }
    const dataUrl = `data:${row.mime};base64,${bytesToBase64(bytes)}`;
    const model = await getVisionModel();
    await recorder.event("step_start", {
      index: idx,
      type: "vision",
      title: step.title,
      rawTitle: step.title,
    });
    return {
      task: {
        kind: "step",
        ingest: "step",
        model,
        messages: [
          { role: "system", content: VISION_READER_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: "Прочитай изображение и дай описание." },
              { type: "image_url", image_url: { url: dataUrl } },
            ],
          },
        ],
        opts: { temperature: 0.2, maxTokens: 1024 },
      },
      findings,
      extra: { stepIndex: idx, type: "vision", title: step.title, startedAt: Date.now(), rounds: 0 },
    };
  }
  // LLM-шаги: reason, math, deep_reason, pdf_parse, direct_answer.
  const t0 = Date.now();
  let base;
  let model;
  const opts = { maxTokens: 8192 };
  if (step.type === "reason") {
    base = await buildLlmMessages(
      agent,
      historyWithoutTurnQuestion(history, turn.question),
      {
        includeSkillTool: agent.id === MARKETER_AGENT_ID,
        checkpoint: conv?.checkpoint ?? null,
      },
    );
    const findingsText = findings.length
      ? `Находки предыдущих шагов:\n${findings
          .map((f, i) => `${i + 1}. (${f.type}) ${f.title}: ${f.text}`)
          .join("\n")}`
      : "Находок пока нет.";
    const acc = turn.stepText ?? "";
    const task = String(step.params?.task ?? step.title ?? "проанализируй вопрос");
    base.push({
      role: "user",
      content: [
        "Ты — внутренний модуль анализа AI-агента. Это служебный шаг хода, не диалог с пользователем: не приветствуй и не обращайся к пользователю.",
        `Вопрос пользователя: ${turn.question}`,
        `Подзадача шага: ${task}`,
        findingsText,
        acc
          ? `Твой предыдущий текст анализа:\n${acc}\nИспользуй его как контекст. Продолжай результат анализа: выводы, факты, числа. Не повторяй написанное, не начинай заново — просто развивай выводы дальше.`
          : "Верни РЕЗУЛЬТАТ анализа: выводы, факты, числа. Он пойдёт планировщику и финальному ответу.",
      ].join("\n\n"),
    });
    model = await getAnswerModel();
  } else if (step.type === "math") {
    model = await getMathModel();
    const task = String(step.params?.task ?? step.title ?? "точные расчёты");
    base = [
      {
        role: "system",
        content:
          "Ты — модуль точных математических и финансовых расчётов. Проведи точные вычисления, расчёт юнит-экономики, конверсий или формул. Отвечай точными числами и обоснованием.",
      },
      {
        role: "user",
        content: `Задача: ${task}\nВопрос пользователя: ${turn.question}`,
      },
    ];
  } else if (step.type === "deep_reason") {
    model = await getDeepReasonModel();
    const task = String(step.params?.task ?? step.title ?? "глубокий анализ");
    base = [
      {
        role: "system",
        content:
          "Ты — модуль глубоких рассуждений AI-агента. Проведи всесторонний анализ задачи, проверь риски и альтернативы.",
      },
      {
        role: "user",
        content: `Задача: ${task}\nВопрос пользователя: ${turn.question}`,
      },
    ];
  } else if (step.type === "pdf_parse") {
    model = await getParseModel();
    const task = String(step.params?.task ?? step.title ?? "парсинг документа");
    base = [
      {
        role: "system",
        content:
          "Ты — модуль извлечения таблиц и структурированных данных из документов. Извлеки ключевые факты, таблицы, списки и числовые показатели.",
      },
      {
        role: "user",
        content: `Задача: ${task}\nКонтекст вопроса: ${turn.question}`,
      },
    ];
  } else if (step.type === "direct_answer") {
    base = await buildLlmMessages(agent, history, {
      includeSkillTool: agent.id === MARKETER_AGENT_ID,
      checkpoint: conv?.checkpoint ?? null,
    });
    model = await getAnswerModel();
    if (agent.id === MARKETER_AGENT_ID) {
      const dbSkills = await ensureMarketerSkills();
      const tool = skillsToolFor(agent, dbSkills);
      if (tool) opts.tools = [tool];
    }
  } else {
    findings.push({
      index: idx,
      type: step.type,
      title: step.title,
      ok: false,
      ms: 0,
      text: `Нет исполнителя для шага «${step.type}» — пропущен.`,
    });
    await touch(turn.turnId, { currentStep: idx + 1, findings });
    ctx.findings = findings;
    return taskForStep(ctx, idx + 1);
  }
  await recorder.event("step_start", {
    index: idx,
    type: step.type,
    title: step.title,
    rawTitle: step.title,
  });
  return {
    task: {
      kind: "step",
      ingest: "step",
      model,
      messages: base,
      opts,
    },
    findings,
    extra: {
      stepIndex: idx,
      type: step.type,
      title: step.title,
      startedAt: t0,
      rounds: 0,
      skills: [],
    },
  };
}
// После успешного шага — достройка плана (replan) телефоном.
async function replanTask(ctx, stepIndex) {
  const { turn, conv, agent, history } = ctx;
  const findings = ctx.findings;
  const hasImages = lastUserImages(history).length > 0;
  const skills =
    agent.id === MARKETER_AGENT_ID ? await ensureMarketerSkills() : [];
  const task = await buildPlanTask({
    question: turn.question,
    history,
    hasImages,
    skills,
    priorSteps: (Array.isArray(turn.plan) ? turn.plan : []).map((s, i) => ({
      ...s,
      executed: i <= stepIndex,
    })),
    findings: findings.map((f) => ({ type: f.type, title: f.title, text: f.text })),
    executedKeys: findings.map((f) =>
      planKey((Array.isArray(turn.plan) ? turn.plan : [])[f.index] ?? {}),
    ),
    checkpoint: conv?.checkpoint ?? null,
  });
  return {
    task,
    findings,
    extra: { stepIndex, startedAt: Date.now() },
  };
}
function extractReadSkill(toolCalls) {
  if (!Array.isArray(toolCalls)) return null;
  return toolCalls.find((c) => c?.function?.name === "read_skill") ?? null;
}
// Раунд read_skill: сборка продолжения с результатом навыка.
async function skillRoundTask(ctx, kind, call, roundAcc, rounds, skills) {
  const { turn, conv, agent, history, recorder } = ctx;
  let args = {};
  try {
    args = JSON.parse(call.function.arguments || "{}");
  } catch (_) {}
  const skillId = String(args.skill ?? "");
  const fileArg = String(args.file ?? "").trim();
  let body = null;
  let skillName = skillId;
  if (fileArg) {
    body = await getMarketerSkillFile(skillId, fileArg);
    if (body != null) skillName = `${skillId} · ${fileArg}`;
  } else {
    const dbSkills = agent.id === MARKETER_AGENT_ID ? await ensureMarketerSkills() : [];
    const skill = getSkill(skillId) ?? dbSkills.find((s) => s.id === skillId) ?? null;
    if (skill) {
      body = skill.content;
      skillName = skill.name;
    }
  }
  if (skillId && !fileArg && body != null)
    skills.push({ id: skillId, name: skillName });
  await recorder.event("skill", {
    id: skillId,
    name: skillName,
    ...(fileArg ? { file: fileArg } : {}),
  });
  const msgs = [
    ...kind === "synth"
      ? await buildSynthBase(ctx)
      : await buildStepBase(ctx),
  ];
  // База уже содержит промпт шага; добавляем ход раунда инструмента.
  msgs.push({
    role: "assistant",
    ...(roundAcc ? { content: roundAcc } : {}),
    tool_calls: [
      {
        id: call.id ?? `call_${rounds + 1}`,
        type: "function",
        function: {
          name: "read_skill",
          arguments: call.function.arguments ?? "{}",
        },
      },
    ],
  });
  msgs.push({
    role: "tool",
    tool_call_id: call.id ?? `call_${rounds + 1}`,
    content:
      body != null
        ? body
        : `Навык «${skillId}»${fileArg ? ` / файл «${fileArg}»` : ""} не найден. Отвечай без него, используя свои знания.`,
  });
  return {
    task: {
      kind,
      ingest: kind === "synth" ? "synth" : "step",
      model: kind === "synth" ? await getAnswerModel() : await getAnswerModel(),
      messages: msgs,
      opts: { maxTokens: 8192 },
    },
    extra: { rounds: rounds + 1, skills },
  };
}
// ГЛАВНЫЙ ВХОД: короткий колбэк «шаг модели завершён».
export async function advanceTurn({
  turnId,
  tgId,
  nonce,
  kind,
  result,
  error,
}) {
  const ctx = await loadCtx(turnId, tgId);
  if (!ctx) return { stop: true, skip: "no_turn" };
  const { turn, conv, agent, history, recorder } = ctx;
  let findings = ctx.findings;
  if (turn.status === "stopped") {
    await touch(turn.turnId, { llmPending: null });
    return { stop: true };
  }
  const ctxNonce = turn.llmCtx?.nonce;
  const chainKinds = ["plan", "replan", "step", "compress", "synth", "vision"];
  if (chainKinds.includes(kind)) {
    if (!ctxNonce || String(ctxNonce) !== String(nonce)) {
      return { stop: true, skip: "nonce" };
    }
  }
  const startedAt = turn.llmCtx?.startedAt ?? Date.now();
  if (kind === "status") {
    const text = String(result?.content ?? "").trim();
    if (text) await recorder.event("status", { text: text.replace(/^["'«»]|["'«»]$/g, "").replace(/\.$/, "") });
    return { ok: true };
  }
  if (kind === "checkpoint") {
    const content = String(result?.content ?? "").trim();
    if (content && turn.llmCtx?.convId) {
      await db
        .update(conversations)
        .set({ checkpoint: content })
        .where(eq(conversations.id, turn.llmCtx.convId));
    }
    return { ok: true };
  }
  if (kind === "plan") {
    const attempts = (turn.stepAttempts ?? 0) + 1;
    const hasImages = lastUserImages(history).length > 0;
    if (error && attempts < 3) {
      await touch(turn.turnId, { stepAttempts: attempts });
      const skills = agent.id === MARKETER_AGENT_ID ? await ensureMarketerSkills() : [];
      const task = await buildPlanTask({
        question: turn.question,
        history,
        hasImages,
        skills,
        checkpoint: conv?.checkpoint ?? null,
      });
      const next = await dispatch(turn, task, {
        startedAt: Date.now(),
        ingest: "reasoning-only",
      });
      return { next };
    }
    const planText = String(result?.content ?? "").trim() || String(result?.reasoning ?? "").trim();
    const { steps, repaired } = processPlanText(planText, {
      replan: false,
      hasImages,
      executedKeys: [],
    });
    const planRows = [
      ...steps,
      ...(steps.some((s) => s.type === "synthesize") ? [] : [{ type: "synthesize", title: "Финальный ответ", params: {} }]),
    ].map((s) => ({
      type: s.type,
      title: s.title,
      params: s.params,
      key: s.key,
      duplicate: s.duplicate,
    }));
    await touch(turn.turnId, {
      status: "executing",
      plan: planRows,
      currentStep: 0,
      stepAttempts: 0,
      llmPending: null,
    });
    await recorder.event("plan", {
      steps: planRows.map((s) => ({ type: s.type, title: s.title })),
      repaired,
      model: result?.model ?? null,
    });
    ctx.turn = { ...turn, plan: planRows, status: "executing", currentStep: 0 };
    const r = await taskForStep(ctx, 0);
    if (r.task) {
      const next = await dispatch(ctx.turn, r.task, r.extra ?? {});
      return { next };
    }
    return { ok: true };
  }
  if (kind === "step" || kind === "vision") {
    const llmCtx = turn.llmCtx ?? {};
    const idx = Number(llmCtx.stepIndex ?? 0);
    const plan = Array.isArray(turn.plan) ? turn.plan : [];
    const step = plan[idx] ?? { type: kind === "vision" ? "vision" : llmCtx.type, title: "" };
    const t0 = Number(startedAt) || Date.now();
    // Ошибка выполнения стрима на телефоне.
    if (error) {
      const ms = Date.now() - t0;
      const errMsg = String(error).slice(0, 300);
      if (isFinalStep(step.type)) {
        return finalizeError(ctx, findings, t0, errMsg);
      }
      findings.push({
        index: idx,
        type: step.type,
        title: step.title,
        ok: false,
        ms,
        text: `Инструмент «${step.type}» не сработал: ${errMsg}`,
      });
      await recorder.event("step_done", {
        index: idx,
        type: step.type,
        title: step.title,
        ok: false,
        ms,
        error: errMsg,
      });
      await touch(turn.turnId, { currentStep: idx + 1, findings, llmPending: null });
      ctx.findings = findings;
      const r = await taskForStep(ctx, idx + 1);
      if (r.task) {
        const next = await dispatch(ctx.turn, r.task, r.extra ?? {});
        return { next };
      }
      return { ok: true };
    }
    const content = String(result?.content ?? "");
    const toolCall = extractReadSkill(result?.toolCalls);
    const rounds = Number(llmCtx.rounds ?? 0);
    if (toolCall && rounds < 2 && !isFinalStep(step.type)) {
      const r = await skillRoundTask(ctx, "step", toolCall, content, rounds, llmCtx.skills ?? []);
      const next = await dispatch(turn, r.task, { ...llmCtx, ...(r.extra ?? {}) });
      return { next };
    }
    if (step.type === "vision") {
      const desc = content.trim();
      const lastUser = [...history].reverse().find((m) => m.role === "user");
      let name = null;
      if (lastUser && desc) {
        const att = (lastUser.attachments ?? []).find(
          (a) =>
            String(a.mime ?? "").toLowerCase().startsWith("image/") &&
            a.mime !== "image/svg+xml" &&
            !a.vision,
        );
        if (att) {
          name = att.name;
          att.vision = desc;
          await db
            .update(messages)
            .set({ attachments: lastUser.attachments ?? [] })
            .where(eq(messages.id, lastUser.id));
        }
      }
      const ms = Date.now() - t0;
      await recorder.event("image", { index: idx, name, description: desc, cached: false });
      await recorder.event("step_done", { index: idx, type: "vision", title: step.title, ok: true, ms });
      findings.push({
        index: idx,
        type: "vision",
        title: step.title,
        ok: true,
        ms,
        text: desc.slice(0, 800),
      });
      await touch(turn.turnId, { currentStep: idx + 1, findings, llmPending: null, stepText: "" });
      ctx.findings = findings;
      const r = await replanTask(ctx, idx);
      const next = await dispatch(ctx.turn, r.task, r.extra ?? {});
      return { next };
    }
    if (isFinalStep(step.type)) {
      // direct_answer — финальный ответ.
      const ms = Date.now() - t0;
      const meta = buildMeta({
        started: t0,
        model: result?.model ?? null,
        usage: result?.usage ?? null,
        steps: stepsMeta(findings, { type: step.type, title: step.title, ms, ok: true }),
        skills: llmCtx.skills ?? [],
        reasoningText: turn.stepText ?? null,
      });
      const message = await finishTurn(
        conv,
        content.trim() || "[пустой ответ]",
        meta,
      );
      await recorder.event("done", {
        messageId: message.id,
        content: message.content,
        meta,
      });
      await sendFinal({
        tgId: turn.tgId,
        turnId: turn.turnId,
        text: content.trim() || "[пустой ответ]",
        recorder,
      });
      await touch(turn.turnId, {
        status: "done",
        currentStep: idx + 1,
        answerDone: true,
        answerText: content,
        answerMessageId: message.id,
        llmPending: null,
      });
      return { done: true };
    }
    const ms = Date.now() - t0;
    if (result?.finish === "length") {
      // Лимит токенов модели (не время): продолжение тем же шагом.
      const r = await taskForStep(ctx, idx);
      const next = await dispatch(turn, r.task, { ...llmCtx, ...(r.extra ?? {}), startedAt: t0 });
      return { next };
    }
    if (step.type === "reason") {
      const acc = String(turn.stepText ?? "");
      if (!acc.trim()) {
        const attempts = (turn.stepAttempts ?? 0) + 1;
        if (attempts < 4) {
          await touch(turn.turnId, { stepAttempts: attempts });
          const r = await taskForStep(ctx, idx);
          const next = await dispatch(turn, r.task, { ...llmCtx, ...(r.extra ?? {}), startedAt: t0 });
          return { next };
        }
        findings.push({
          index: idx,
          type: step.type,
          title: step.title,
          ok: false,
          ms,
          text: "Шаг reason не дал результата за 4 попытки — продолжено без него.",
        });
        await recorder.event("step_done", {
          index: idx,
          type: step.type,
          title: step.title,
          ok: false,
          ms,
        });
        await touch(turn.turnId, {
          currentStep: idx + 1,
          findings,
          stepText: "",
          stepAttempts: 0,
          llmPending: null,
        });
        ctx.findings = findings;
        const r = await taskForStep(ctx, idx + 1);
        if (r.task) {
          const next = await dispatch(ctx.turn, r.task, r.extra ?? {});
          return { next };
        }
        return { ok: true };
      }
      findings.push({
        index: idx,
        type: step.type,
        title: step.title,
        ok: true,
        ms,
        text: acc.slice(0, 2000),
      });
      await recorder.event("step_done", {
        index: idx,
        type: step.type,
        title: step.title,
        ok: true,
        ms,
      });
      await touch(turn.turnId, {
        currentStep: idx + 1,
        findings,
        stepText: "",
        stepAttempts: 0,
        llmPending: null,
      });
      ctx.findings = findings;
      const r = await replanTask(ctx, idx);
      const next = await dispatch(ctx.turn, r.task, r.extra ?? {});
      return { next };
    }
    // math / deep_reason / pdf_parse: находка из контента, сжатие при необходимости.
    const raw = content;
    await recorder.event("step_done", {
      index: idx,
      type: step.type,
      title: step.title,
      ok: true,
      ms,
    });
    if (raw.length <= 2000) {
      findings.push({
        index: idx,
        type: step.type,
        title: step.title,
        ok: true,
        ms,
        text: raw,
      });
      await touch(turn.turnId, { currentStep: idx + 1, findings, llmPending: null, stepText: "" });
      ctx.findings = findings;
      const r = await replanTask(ctx, idx);
      const next = await dispatch(ctx.turn, r.task, r.extra ?? {});
      return { next };
    }
    const compressModel = await getCompressModel();
    const r = {
      task: {
        kind: "compress",
        ingest: "none",
        model: compressModel,
        messages: [
          {
            role: "system",
            content:
              "Сожми отчёт шага AI-агента в находку для планировщика и финального ответа.\nСохрани все факты, числа, имена, надписи и ссылки ДОСЛОВНО. Убери воду и повторы.\nМаксимум 2000 знаков. Без вступлений и пояснений — только сжатый текст.",
          },
          { role: "user", content: raw },
        ],
        opts: { temperature: 0.2, maxTokens: 900 },
      },
      extra: { stepIndex: idx, type: step.type, title: step.title, startedAt: t0, raw },
    };
    const next = await dispatch(turn, r.task, r.extra);
    return { next };
  }
  if (kind === "compress") {
    const llmCtx = turn.llmCtx ?? {};
    const idx = Number(llmCtx.stepIndex ?? 0);
    const t0 = Number(startedAt) || Date.now();
    const ms = Date.now() - t0;
    const content = String(result?.content ?? "").trim();
    const fallback = String(llmCtx.raw ?? "");
    const finding = content && content.length <= 3000 ? content : fallback.slice(0, 2000);
    const plan = Array.isArray(turn.plan) ? turn.plan : [];
    const step = plan[idx] ?? { type: llmCtx.type, title: llmCtx.title };
    findings.push({
      index: idx,
      type: step.type,
      title: step.title,
      ok: true,
      ms,
      text: finding.slice(0, 2000),
    });
    await touch(turn.turnId, { currentStep: idx + 1, findings, llmPending: null, stepText: "" });
    ctx.findings = findings;
    const r = await replanTask(ctx, idx);
    const next = await dispatch(ctx.turn, r.task, r.extra ?? {});
    return { next };
  }
  if (kind === "replan") {
    const llmCtx = turn.llmCtx ?? {};
    const idx = Number(llmCtx.stepIndex ?? 0);
    const hasImages = lastUserImages(history).length > 0;
    const plan = Array.isArray(turn.plan) ? turn.plan : [];
    const findingsForPlan = findings.map((f) => ({
      type: f.type,
      title: f.title,
      text: f.text,
    }));
    const executedKeys = findings.map((f) => planKey(plan[f.index] ?? {}));
    let inserted = [];
    if (!error) {
      const planText = String(result?.content ?? "").trim() || String(result?.reasoning ?? "").trim();
      const { steps } = processPlanText(planText, {
        replan: true,
        hasImages,
        executedKeys,
      });
      const cap = MAX_PLAN_STEPS + 1;
      inserted = steps
        .filter((s) => s.type !== "synthesize")
        .filter((s) => !plan.some((p, i) => i > idx && planKey(p) === s.key))
        .slice(0, Math.max(0, cap - plan.length));
      if (inserted.length) {
        const nextPlan = [...plan];
        const lastFinal =
          nextPlan.length && isFinalStep(nextPlan[nextPlan.length - 1].type) ? 1 : 0;
        const at = nextPlan.length - lastFinal;
        nextPlan.splice(
          at,
          0,
          ...inserted.map((s) => ({
            type: s.type,
            title: s.title,
            params: s.params,
            key: s.key,
            duplicate: s.duplicate,
          })),
        );
        await touch(turn.turnId, { plan: nextPlan, currentStep: idx + 1, llmPending: null });
        await recorder.event("plan_update", {
          steps: nextPlan.map((s) => ({ type: s.type, title: s.title })),
        });
        ctx.turn = { ...turn, plan: nextPlan };
        const r = await taskForStep(ctx, idx + 1);
        if (r.task) {
          const next = await dispatch(ctx.turn, r.task, r.extra ?? {});
          return { next };
        }
        return { ok: true };
      }
    }
    await touch(turn.turnId, { currentStep: idx + 1, llmPending: null });
    ctx.turn = { ...turn };
    const r = await taskForStep(ctx, idx + 1);
    if (r.task) {
      const next = await dispatch(ctx.turn, r.task, r.extra ?? {});
      return { next };
    }
    return { ok: true };
  }
  if (kind === "synth") {
    const llmCtx = turn.llmCtx ?? {};
    const t0 = Number(startedAt) || Date.now();
    const acc = String(turn.answerText ?? "");
    if (error) {
      if (acc.trim()) {
        const r = await buildSynthResend(ctx, llmCtx);
        const next = await dispatch(turn, r.task, { ...llmCtx, ...(r.extra ?? {}) });
        return { next };
      }
      return finalizeError(ctx, findings, t0, String(error).slice(0, 300));
    }
    const toolCall = extractReadSkill(result?.toolCalls);
    const rounds = Number(llmCtx.rounds ?? 0);
    if (toolCall && rounds < 2) {
      const r = await skillRoundTask(ctx, "synth", toolCall, String(result?.content ?? ""), rounds, llmCtx.skills ?? []);
      const next = await dispatch(turn, r.task, { ...llmCtx, ...(r.extra ?? {}) });
      return { next };
    }
    if (result?.finish === "length") {
      const r = await buildSynthResend(ctx, llmCtx);
      const next = await dispatch(turn, r.task, { ...llmCtx, ...(r.extra ?? {}) });
      return { next };
    }
    if (!acc.trim() && (turn.stepAttempts ?? 0) < 3) {
      await touch(turn.turnId, { stepAttempts: (turn.stepAttempts ?? 0) + 1 });
      const r = await buildSynthResend(ctx, llmCtx);
      const next = await dispatch(turn, r.task, { ...llmCtx, ...(r.extra ?? {}) });
      return { next };
    }
    const meta = buildMeta({
      started: t0,
      model: result?.model ?? null,
      usage: result?.usage ?? null,
      steps: findings.map((f) => ({
        type: f.type,
        title: f.title,
        ms: f.ms,
        ok: f.ok,
      })),
      skills: llmCtx.skills ?? [],
      reasoningText: turn.stepText ?? null,
    });
    const message = await finishTurn(
      conv,
      acc.trim() || "[пустой ответ]",
      meta,
    );
    await recorder.event("done", {
      messageId: message.id,
      content: message.content,
      meta,
    });
    await sendFinal({
      tgId: turn.tgId,
      turnId: turn.turnId,
      text: acc.trim() || "[пустой ответ]",
      recorder,
    });
    await touch(turn.turnId, {
      status: "done",
      answerDone: true,
      answerText: acc,
      answerMessageId: message.id,
      currentStep: findings.length + 1,
      llmPending: null,
    });
    return { done: true };
  }
  return { stop: true, skip: "unknown_kind" };
}
async function buildSynthResend(ctx, llmCtx) {
  const { turn, conv, agent, history } = ctx;
  const base = await buildLlmMessages(
    agent,
    historyWithoutTurnQuestion(history, turn.question),
    {
      includeSkillTool: agent.id === MARKETER_AGENT_ID,
      checkpoint: conv?.checkpoint ?? null,
    },
  );
  const findings = ctx.findings;
  const findingsText = findings.length
    ? findings
        .map(
          (f, i) =>
            `[${i + 1}] ${f.title} (${f.type}, ${f.ok ? "успешно" : "не удалось"}):\n${f.text}`,
        )
        .join("\n\n")
    : "(шаги не дали находок)";
  const acc = String(turn.answerText ?? "");
  base.push({
    role: "user",
    content: [
      `Вопрос пользователя: ${turn.question}`,
      "Результаты выполненных шагов хода:",
      findingsText,
      `Вот как ты уже писал ответ:\n${acc}\nИспользуй это как контекст. Пиши ответ дальше, не повторяя написанное.`,
    ].join("\n\n"),
  });
  const model = await getAnswerModel();
  return {
    task: {
      kind: "synth",
      ingest: "synth",
      model,
      messages: base,
      opts: { maxTokens: 8192 },
    },
  };
}
async function buildStepBase(ctx) {
  const { turn, conv, agent, history } = ctx;
  return buildLlmMessages(
    agent,
    historyWithoutTurnQuestion(history, turn.question),
    {
      includeSkillTool: agent.id === MARKETER_AGENT_ID,
      checkpoint: conv?.checkpoint ?? null,
    },
  );
}
async function buildSynthBase(ctx) {
  const { turn, conv, agent, history } = ctx;
  const base = await buildLlmMessages(
    agent,
    historyWithoutTurnQuestion(history, turn.question),
    {
      includeSkillTool: agent.id === MARKETER_AGENT_ID,
      checkpoint: conv?.checkpoint ?? null,
    },
  );
  const findings = ctx.findings;
  const findingsText = findings.length
    ? findings
        .map(
          (f, i) =>
            `[${i + 1}] ${f.title} (${f.type}, ${f.ok ? "успешно" : "не удалось"}):\n${f.text}`,
        )
        .join("\n\n")
    : "(шаги не дали находок)";
  base.push({
    role: "user",
    content: [
      `Вопрос пользователя: ${turn.question}`,
      "Результаты выполненных шагов хода:",
      findingsText,
      "Составь финальный ответ пользователю на основе находок. Отвечай на языке вопроса.",
    ].join("\n\n"),
  });
  return base;
}
async function finalizeError(ctx, findings, t0, errMsg) {
  const { turn, conv, recorder } = ctx;
  const meta = buildMeta({
    started: t0,
    steps: findings.map((f) => ({
      type: f.type,
      title: f.title,
      ms: f.ms,
      ok: f.ok,
    })),
    error: errMsg,
  });
  await recorder.event("error", { message: errMsg });
  try {
    await finishTurn(conv, "[ошибка: ответ не получен]", meta);
  } catch (_) {}
  await sendFinal({
    tgId: turn.tgId,
    turnId: turn.turnId,
    text: "[ошибка: ответ не получен]",
    recorder,
  });
  await touch(turn.turnId, { status: "error", error: errMsg, llmPending: null });
  return { done: true, failed: true };
}
// Перевыдача зависшего задания (телефон недоступен / процесс умер):
// перестраивается то же задание с новым nonce.
export async function resendStalled({ turnId, tgId }) {
  const ctx = await loadCtx(turnId, tgId);
  if (!ctx) return null;
  const { turn } = ctx;
  const kind = turn.llmPending;
  if (!kind) return null;
  const llmCtx = turn.llmCtx ?? {};
  if (kind === "plan") {
    const hasImages = lastUserImages(history0(ctx)).length > 0;
    const skills =
      turn.agentId === MARKETER_AGENT_ID ? await ensureMarketerSkills() : [];
    const task = await buildPlanTask({
      question: turn.question,
      history: history0(ctx),
      hasImages,
      skills,
      checkpoint: ctx.conv?.checkpoint ?? null,
    });
    return dispatch(turn, { ...task, ingest: "reasoning-only" }, { startedAt: Date.now() });
  }
  if (kind === "synth") {
    const r = await buildSynthResend(ctx, llmCtx);
    return dispatch(turn, r.task, { ...llmCtx, ...(r.extra ?? {}) });
  }
  if (kind === "step" || kind === "vision") {
    const r = await taskForStep(ctx, Number(llmCtx.stepIndex ?? 0));
    if (!r.task) return null;
    return dispatch(ctx.turn, r.task, { ...llmCtx, ...(r.extra ?? {}) });
  }
  if (kind === "compress") {
    const raw = String(llmCtx.raw ?? "");
    if (!raw) return null;
    const compressModel = await getCompressModel();
    return dispatch(
      ctx.turn,
      {
        kind: "compress",
        ingest: "none",
        model: compressModel,
        messages: [
          {
            role: "system",
            content:
              "Сожми отчёт шага AI-агента в находку для планировщика и финального ответа.\nСохрани все факты, числа, имена, надписи и ссылки ДОСЛОВНО. Убери воду и повторы.\nМаксимум 2000 знаков. Без вступлений и пояснений — только сжатый текст.",
          },
          { role: "user", content: raw },
        ],
        opts: { temperature: 0.2, maxTokens: 900 },
      },
      llmCtx,
    );
  }
  if (kind === "replan") {
    const idx = Number(llmCtx.stepIndex ?? 0);
    const r = await replanTask(ctx, idx);
    return dispatch(ctx.turn, r.task, { ...llmCtx, ...(r.extra ?? {}) });
  }
  return null;
}
function history0(ctx) {
  return ctx.history;
}
// Первое задание хода — вызывает runTurnStep, когда pending пуст.
export async function firstTaskForTurn({ turnId, tgId }) {
  const ctx = await loadCtx(turnId, tgId);
  if (!ctx) return null;
  const { turn, conv, agent, history, recorder } = ctx;
  const hasImages = lastUserImages(history).length > 0;
  const fast = fastPathPlan({
    question: turn.question,
    history,
    hasImages,
  });
  if (fast && fast.length) {
    const planRows = [
      ...fast,
      ...(fast.some((s) => s.type === "synthesize") ? [] : [{ type: "synthesize", title: "Финальный ответ", params: {} }]),
    ].map((s) => ({
      type: s.type,
      title: s.title,
      params: s.params,
      key: s.key,
      duplicate: s.duplicate,
    }));
    await touch(turn.turnId, {
      status: "executing",
      plan: planRows,
      currentStep: 0,
      stepAttempts: 0,
      llmPending: null,
    });
    await recorder.event("plan", {
      steps: planRows.map((s) => ({ type: s.type, title: s.title })),
      fastPath: true,
    });
    ctx.turn = { ...turn, plan: planRows, status: "executing", currentStep: 0 };
    const r = await taskForStep(ctx, 0);
    if (r.task) {
      return dispatch(ctx.turn, r.task, r.extra ?? {});
    }
    return null;
  }
  const skills =
    turn.agentId === MARKETER_AGENT_ID ? await ensureMarketerSkills() : [];
  const task = await buildPlanTask({
    question: turn.question,
    history,
    hasImages,
    skills,
    checkpoint: conv?.checkpoint ?? null,
  });
  return dispatch(turn, { ...task, ingest: "reasoning-only" }, { startedAt: Date.now() });
}
