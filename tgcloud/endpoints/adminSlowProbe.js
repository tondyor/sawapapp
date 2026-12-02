import { fetch, EndpointError } from "sdk";
import { ADMIN_TG_IDS } from "../lib/config.js";
import { relayJson } from "../lib/relay.js";

/**
 * Slow-probe: test tgcloud fetch with known-slow endpoints.
 * input.mode:
 *   "delay5"   — httpbin.org/delay/5 (5s delay)
 *   "delay15"  — httpbin.org/delay/15 (15s delay)
 *   "delay25"  — httpbin.org/delay/25 (25s delay)
 *   "ds_models"— GET /v1/models через телефон-релей
 */
export default async function (input, ctx) {
  const uid = ctx.initData?.user?.id;
  if (!ADMIN_TG_IDS.includes(uid))
    throw new EndpointError("Forbidden", { code: "FORBIDDEN" });

  const mode = input?.mode || "delay5";
  const t0 = Date.now();

  try {
    if (mode === "delay5" || mode === "delay15" || mode === "delay25") {
      const secs = mode === "delay5" ? 5 : mode === "delay15" ? 15 : 25;
      const res = await fetch(`https://httpbin.org/delay/${secs}`, {
        method: "GET",
      });
      const text = await res.text();
      return { ok: res.ok, status: res.status, ms: Date.now() - t0, mode, raw: text.slice(0, 200) };
    }

    if (mode === "ds_models") {
      const data = await relayJson("/models");
      return {
        ok: true,
        status: 200,
        ms: Date.now() - t0,
        mode,
        raw: `models: ${data?.data?.length ?? 0}`,
      };
    }

    return { error: "unknown mode", mode };
  } catch (err) {
    return { ok: false, ms: Date.now() - t0, mode, error: String(err?.message || err).slice(0, 400) };
  }
}
