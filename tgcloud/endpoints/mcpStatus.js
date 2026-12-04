// Статусы MCP-сервисов пользователя (GitHub, Gmail) для UI настроек.
// Токены наружу не отдаются никогда — только статусы и метки аккаунтов.
import { ensureUser } from "../lib/chat.js";
import { oauthDepsOrNull, githubInstallUrl } from "../lib/oauthDeps.js";
import { loadEntry, getAccessToken } from "../lib/oauthStore.js";
import { fetchInstallations } from "../lib/oauth.js";

const SERVICES = ["github", "gmail"];

export default async function (input, ctx) {
  const userRow = await ensureUser(ctx.initData.user);
  const deps = await oauthDepsOrNull();
  const services = {};
  for (const service of SERVICES) {
    let entry = null;
    try {
      entry = deps ? await loadEntry(deps, { tgId: userRow.tgId, service }) : null;
    } catch (_) {
      entry = null;
    }
    services[service] = {
      connected: Boolean(entry?.enc),
      status: entry?.status ?? "ok",
      accountLabel: entry?.accountLabel ?? "",
      installed: null,
      installUrl: service === "github" ? githubInstallUrl() : "",
    };
  }
  // GitHub: установлен ли App хотя бы на один репозиторий (проверка живым
  // токеном; при истёкшем токене/ошибке сети — null, UI покажет шестерёнку).
  if (deps && services.github.connected) {
    try {
      const token = await getAccessToken(deps, { tgId: userRow.tgId, service: "github" });
      if (token) {
        const installs = await fetchInstallations(deps, token);
        services.github.installed = installs.length > 0;
      }
    } catch (_) {
      services.github.installed = null;
    }
  }
  return { services, configured: Boolean(deps) };
}
