import { api } from "sdk";
export function draftIdFor(turnId) {
  let h = 7;
  const s = String(turnId ?? "x");
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0;
  }
  return (h % 1e9) + 1;
}
// Диаграммы (```diagram ... ```) рендерит только Mini App: в Telegram сырой
// JSON не показываем. Закрытый блок заменяем коротким маркером, незакрытый
// хвост (стрим оборван / «Стоп») отбрасываем целиком.
export function stripDiagramBlocks(text) {
  const s = String(text ?? "");
  const fenceRe = /```diagram\s*\r?\n([\s\S]*?)```/g;
  let out = "";
  let last = 0;
  let m;
  let hadFence = false;
  while ((m = fenceRe.exec(s)) !== null) {
    hadFence = true;
    out += s.slice(last, m.index);
    let title = "";
    try {
      const j = JSON.parse(String(m[1]).trim());
      if (j && typeof j === "object" && !Array.isArray(j)) {
        title = String(j.title ?? j.type ?? "").trim();
      }
    } catch (_) {}
    const marker = title
      ? `[диаграмма: ${title.replace(/\s+/g, " ").slice(0, 120)}]`
      : "[диаграмма]";
    const before = out.trimEnd();
    out = before ? `${before}\n\n${marker}\n` : `${marker}\n`;
    last = m.index + m[0].length;
  }
  if (s.includes("```diagram")) hadFence = true;
  const tail = s.slice(last);
  const cut = tail.indexOf("```diagram");
  out += cut >= 0 ? tail.slice(0, cut) : tail;
  const stripped = out.replace(/\n{3,}/g, "\n\n").trim();
  if (stripped) return stripped;
  return hadFence ? "[диаграмма]" : "—";
}
function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
function richTruncate(text) {
  return String(text ?? "").slice(0, 32e3);
}
function textTruncate(text) {
  return String(text ?? "").slice(0, 4095);
}
export async function sendThinkingDraft({ tgId, turnId, recorder, thinking = "" }) {
  const draftId = draftIdFor(turnId);
  const thinkingHtml = thinking
    ? `<tg-thinking>${escapeHtml(thinking)}</tg-thinking>`
    : "<tg-thinking>Thinking...</tg-thinking>";
  for (const payload of [
    { rich_message: { html: thinkingHtml } },
    { rich_message: { markdown: "Thinking..." } },
    { text: "" },
  ]) {
    try {
      if (payload.text !== undefined) {
        await api.sendMessageDraft({
          chat_id: tgId,
          draft_id: draftId,
          text: payload.text,
          can_stop: true,
        });
      } else {
        await api.sendRichMessageDraft({
          chat_id: tgId,
          draft_id: draftId,
          ...payload,
          can_stop: true,
        });
      }
      recorder?.event("draft", { ok: true, phase: "thinking", chars: thinkingHtml.length });
      return true;
    } catch (_) {
      continue;
    }
  }
  recorder?.event("draft", { ok: false, phase: "thinking" });
  return false;
}
export async function sendDraft({ tgId, turnId, text, recorder }) {
  const draftId = draftIdFor(turnId);
  const safe = stripDiagramBlocks(text);
  const chars = String(safe).length;
  for (const payload of [
    { rich_message: { markdown: richTruncate(safe) } },
    { text: textTruncate(safe) },
  ]) {
    try {
      if (payload.text !== undefined) {
        await api.sendMessageDraft({
          chat_id: tgId,
          draft_id: draftId,
          text: payload.text,
          can_stop: true,
        });
      } else {
        await api.sendRichMessageDraft({
          chat_id: tgId,
          draft_id: draftId,
          ...payload,
          can_stop: true,
        });
      }
      recorder?.event("draft", { ok: true, phase: "stream", chars });
      return true;
    } catch (_) {
      continue;
    }
  }
  recorder?.event("draft", { ok: false, phase: "stream", chars });
  return false;
}
export async function sendFinal({ tgId, turnId, text, recorder }) {
  const safe = stripDiagramBlocks(text);
  const chars = String(safe).length;
  for (const attempt of [
    async () =>
      api
        .sendRichMessage({
          chat_id: tgId,
          rich_message: { markdown: richTruncate(safe) },
        })
        .then(() => "rich"),
    async () =>
      api.sendMessage({
        chat_id: tgId,
        text: textTruncate(safe),
      }).then(() => "text"),
  ]) {
    try {
      const method = await attempt();
      recorder?.event("draft", { ok: true, phase: "final", method, chars });
      return true;
    } catch (_) {
      continue;
    }
  }
  recorder?.event("draft", { ok: false, phase: "final", chars });
  return false;
}
