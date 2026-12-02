import { completeChat, streamChat } from "../lib/nvidia.js";
import { relayChat } from "../lib/relay.js";
import { ADMIN_TG_IDS, DEFAULT_MODEL } from "../lib/config.js";
import { EndpointError } from "sdk";
export default async function (input, ctx) {
  const uid = ctx.initData.user?.id;
  if (!ADMIN_TG_IDS.includes(uid)) {
    throw new EndpointError("Доступ запрещён", { code: "FORBIDDEN" });
  }
  if (input?.probe) {
    return probe(String(input.probe), input?.model ?? DEFAULT_MODEL);
  }
  const msgs = [
    { role: "system", content: "Отвечай ровно одним коротким предложением." },
    { role: "user", content: "Скажи, что связь работает." },
  ];
  const started = Date.now();
  const full = await completeChat(msgs, {
    model: input?.model ?? DEFAULT_MODEL,
    maxTokens: 128,
  });
  const completeMs = Date.now() - started;
  const streamStarted = Date.now();
  let streamed = "";
  let reasoningLen = 0;
  let chunks = 0;
  for await (const ev of streamChat(msgs, {
    model: input?.model ?? DEFAULT_MODEL,
    maxTokens: 128,
  })) {
    streamed += ev.delta;
    if (ev.reasoning) reasoningLen += ev.reasoning.length;
    chunks += 1;
  }
  const streamMs = Date.now() - streamStarted;
  return {
    ok: true,
    path: "phone-relay",
    model: input?.model ?? DEFAULT_MODEL,
    complete: { ms: completeMs, len: full.content.length },
    stream: {
      ms: streamMs,
      chunks,
      len: streamed.length,
      reasoningLen,
      sample: streamed.slice(0, 120),
    },
  };
}
// SSE-стрим (телефон всегда отвечает стримом) -> агрегированный результат.
function sseAggregate(text) {
  let content = "";
  let reasoning = "";
  let finish = null;
  let model = null;
  let usage = null;
  let toolAcc = null;
  for (const line of String(text).split("\n")) {
    const t = line.trim();
    if (!t.startsWith("data:")) continue;
    const payload = t.slice(5).trim();
    if (payload === "[DONE]") break;
    let j;
    try {
      j = JSON.parse(payload);
    } catch (_) {
      continue;
    }
    if (j?.usage) usage = j.usage;
    const ch = j?.choices?.[0];
    if (!ch) continue;
    const d = ch.delta ?? {};
    if (typeof d.content === "string") content += d.content;
    if (typeof d.reasoning_content === "string") reasoning += d.reasoning_content;
    if (ch.finish_reason) finish = ch.finish_reason;
    if (j?.model && !model) model = j.model;
    if (Array.isArray(d.tool_calls)) {
      toolAcc = toolAcc ?? new Map();
      for (const tc of d.tool_calls) {
        const idx = tc.index ?? 0;
        const prev = toolAcc.get(idx) ?? {
          id: tc.id ?? null,
          type: "function",
          function: { name: "", arguments: "" },
        };
        if (tc.id) prev.id = tc.id;
        if (tc.function?.name) prev.function.name = tc.function.name;
        if (tc.function?.arguments)
          prev.function.arguments += tc.function.arguments;
        toolAcc.set(idx, prev);
      }
    }
  }
  return {
    content,
    reasoning,
    finish,
    model,
    usage,
    toolCalls: toolAcc ? [...toolAcc.values()] : null,
  };
}
async function probe(kind, model) {
  const body = {
    model,
    messages: [
      { role: "user", content: "Сколько будет 17 * 23? Ответь коротко." },
    ],
    max_tokens: 1024,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (kind === "chat_template_on")
    body.chat_template_kwargs = { thinking: true };
  if (kind === "chat_template_off")
    body.chat_template_kwargs = { thinking: false };
  if (kind === "dump_on") {
    body.chat_template_kwargs = { thinking: true };
    body.max_tokens = 2048;
    body.messages = [
      {
        role: "user",
        content:
          "Рассуждай подробно: что тяжелее — килограмм пуха или килограмм железа?",
      },
    ];
  }
  if (kind === "dump_sys") {
    body.max_tokens = 2048;
    body.messages = [
      { role: "system", content: "detailed thinking on" },
      {
        role: "user",
        content:
          "Рассуждай подробно: что тяжелее — килограмм пуха или килограмм железа?",
      },
    ];
  }
  if (kind === "tool_required") {
    body.tools = [
      {
        type: "function",
        function: {
          name: "read_skill",
          description: "Читать инструкцию",
          parameters: {
            type: "object",
            properties: { skill: { type: "string", enum: ["a", "b"] } },
            required: ["skill"],
          },
        },
      },
    ];
    body.tool_choice = "required";
    body.messages = [{ role: "user", content: "Сколько будет 2 + 2?" }];
  }
  if (kind === "tool_auto") {
    body.tools = [
      {
        type: "function",
        function: {
          name: "read_skill",
          description:
            "Читать инструкцию по проверке договора. Вызывай для правовых вопросов.",
          parameters: {
            type: "object",
            properties: {
              skill: { type: "string", enum: ["rf-consult-protocol"] },
            },
            required: ["skill"],
          },
        },
      },
    ];
    body.tool_choice = "auto";
    body.messages = [
      {
        role: "system",
        content:
          "Доступные навыки: - rf-consult-protocol: Протокол юридической консультации. Вызывай read_skill для правовых вопросов.",
      },
      {
        role: "user",
        content:
          "Мне вернули бракованный товар, магазин не возвращает деньги. Как действовать?",
      },
    ];
  }
  const started = Date.now();
  let res;
  try {
    res = await relayChat(body);
  } catch (e) {
    return {
      kind,
      status: 0,
      ms: Date.now() - started,
      error: String(e?.message ?? e).slice(0, 300),
    };
  }
  const text = await res.text();
  const ms = Date.now() - started;
  if (!res.ok) {
    return { kind, status: res.status, ms, error: text.slice(0, 300) };
  }
  const agg = sseAggregate(text);
  if (kind === "tool_required" || kind === "tool_auto") {
    return {
      kind,
      status: res.status,
      ms,
      toolCalls: agg.toolCalls,
      content: String(agg.content ?? "").slice(0, 100),
      finish: agg.finish,
    };
  }
  if (kind === "dump_on" || kind === "dump_sys") {
    return {
      kind,
      status: res.status,
      ms,
      completionTokens: agg.usage?.completion_tokens ?? null,
      contentLen: agg.content.length,
      reasoningLen: agg.reasoning.length,
      reasoningSample: String(agg.reasoning ?? "").slice(0, 150),
      finish: agg.finish,
    };
  }
  return {
    kind,
    status: res.status,
    ms,
    model: agg.model,
    content: String(agg.content ?? "").slice(0, 120),
    reasoningLen: String(agg.reasoning ?? "").length,
    reasoningSample: String(agg.reasoning ?? "").slice(0, 150),
    completionTokens: agg.usage?.completion_tokens ?? null,
  };
}
