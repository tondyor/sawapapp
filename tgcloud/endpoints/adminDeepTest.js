import { EndpointError } from "sdk";
import { ADMIN_TG_IDS } from "../lib/config.js";
import { completeChat } from "../lib/nvidia.js";

export default async function (input, ctx) {
  const uid = ctx.initData?.user?.id;
  if (!ADMIN_TG_IDS.includes(uid))
    throw new EndpointError("Forbidden", { code: "FORBIDDEN" });

  const model = "mistralai/mistral-large-4-1t-a52b";
  const t0 = Date.now();
  try {
    const r = await completeChat(
      [
        { role: "user", content: "Привет! Скажи одно слово: 'Работает'." },
      ],
      { model, maxTokens: 32 },
    );
    return {
      ok: true,
      status: 200,
      ms: Date.now() - t0,
      model,
      content: r.content,
      path: "phone-relay",
    };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      ms: Date.now() - t0,
      model,
      raw: String(e?.message ?? e).slice(0, 300),
    };
  }
}
