// Отключение сервиса: best-effort отзыв токена (RFC 7009, если AS объявил
// revocation_endpoint), затем физическое удаление строки (шифротокены
// исчезают из БД полностью).
import { ensureUser } from "../lib/chat.js";
import { oauthDepsOrNull } from "../lib/oauthDeps.js";
import { loadEntry, getAccessToken, deleteEntry } from "../lib/oauthStore.js";
import { revokeMcpToken } from "../lib/mcpAuth.js";

const SERVICES = ["github", "gmail"];

export default async function (input, ctx) {
  const userRow = await ensureUser(ctx.initData.user);
  const service = String(input?.service ?? "");
  if (!SERVICES.includes(service)) return { error: "bad_service" };
  const deps = await oauthDepsOrNull();
  if (deps) {
    try {
      const entry = await loadEntry(deps, { tgId: userRow.tgId, service });
      if (entry?.enc) {
        const ids = deps.clientIds?.[service];
        const token = await getAccessToken(deps, { tgId: userRow.tgId, service });
        if (token && ids) {
          await revokeMcpToken(deps, ids.revocationEndpoint ?? "", {
            token,
            clientId: ids.clientId,
          });
        }
      }
    } catch (_) {
      // Отзыв — best-effort: локальное удаление важнее.
    }
    try {
      await deleteEntry(deps, { tgId: userRow.tgId, service });
    } catch (_) {}
  }
  return { ok: true };
}
