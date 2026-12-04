// Статусы MCP-сервисов пользователя (GitHub, Gmail) для UI настроек.
// Токены наружу не отдаются никогда — только статусы. Секретов нет вообще:
// клиенты саморегистрируются (DCR) на authorization server'ах сервисов;
// configured = клиент сервиса зарегистрирован.
import { ensureUser } from "../lib/chat.js";
import { oauthDepsOrNull, oauthServicesConfigured } from "../lib/oauthDeps.js";
import { loadEntry } from "../lib/oauthStore.js";

const SERVICES = ["github", "gmail"];

export default async function (input, ctx) {
  const userRow = await ensureUser(ctx.initData.user);
  const deps = await oauthDepsOrNull();
  const configured = await oauthServicesConfigured();
  const services = {};
  for (const service of SERVICES) {
    let entry = null;
    try {
      entry = await loadEntry(deps, { tgId: userRow.tgId, service });
    } catch (_) {
      entry = null;
    }
    services[service] = {
      connected: Boolean(entry?.enc),
      status: entry?.status ?? "ok",
      accountLabel: entry?.accountLabel ?? "",
      configured: Boolean(deps?.clientIds?.[service]),
    };
  }
  return { services, configured };
}
