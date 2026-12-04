// OAuth-клиент провайдеров (GitHub App, Google) — чистые функции без sdk.
// Архитектура (решение владельца): ПРИЛОЖЕНИЕ регистрируется один раз
// (владелец, см. adminOauthSetup — креденшелы шифротекстом в app_secrets,
// агент их не видит); ПОЛЬЗОВАТЕЛИ только подтверждают авторизацию на
// платформе — как в ChatGPT/Claude, где у разработчика заранее зарегистрирован
// свой клиент. DCR у GitHub/Google отсутствует (проверено живыми метаданными).
// Вся сеть через deps.fetch; токены в логи не пишутся, ошибки HTTP — без тел.

export const MINIAPP_URL = "https://app8872967138.tgcloud.ai/";

// Официальные удалённые MCP-серверы (Streamable HTTP + Bearer-токен).
export const MCP_SERVERS = {
  github: "https://api.githubcopilot.com/mcp/",
  gmail: "https://gmailmcp.googleapis.com/mcp/v1",
};

const GITHUB = {
  authorize: "https://github.com/login/oauth/authorize",
  token: "https://github.com/login/oauth/access_token",
  api: "https://api.github.com",
};

const GOOGLE = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  userinfo: "https://www.googleapis.com/oauth2/v3/userinfo",
};

// Скоупы Gmail: чтение + черновики (compose) + отправка. Изменение меток
// писем не входит (решение спеки: скоупы минимальные).
export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.send",
];

function assertService(service) {
  if (service !== "github" && service !== "gmail") {
    throw new Error(`unknown service: ${service}`);
  }
}

export function buildAuthorizeUrl(service, { clientId, redirectUri, state }) {
  assertService(service);
  const u = new URL(service === "github" ? GITHUB.authorize : GOOGLE.authorize);
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("state", state);
  if (service === "gmail") {
    u.searchParams.set("scope", GMAIL_SCOPES.join(" "));
    u.searchParams.set("access_type", "offline");
    u.searchParams.set("prompt", "consent");
  }
  return u.toString();
}

async function postJson(deps, url, body, headers) {
  const res = await deps.fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function postForm(deps, url, params) {
  const res = await deps.fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  if (!res.ok) {
    // Тело читаем ТОЛЬКО ради поля error (invalid_grant → needs_reauth);
    // текст ошибки не пробрасываем — он может содержать токены.
    let grantInvalid = false;
    try {
      const j = await res.json();
      grantInvalid = j?.error === "invalid_grant";
    } catch (_) {}
    const e = new Error(`HTTP ${res.status}`);
    e.grantInvalid = grantInvalid;
    throw e;
  }
  return res.json();
}

// Обмен кода на токены. GitHub Apps: JSON + Accept: application/json.
// Google: form-encoded на /token.
export async function exchangeCode(deps, service, { code, clientId, clientSecret, redirectUri }) {
  assertService(service);
  const j =
    service === "github"
      ? await postJson(
          { fetch: deps.fetch },
          GITHUB.token,
          { code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri },
          { Accept: "application/json" },
        )
      : await postForm(deps, GOOGLE.token, {
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        });
  if (j.error || !j.access_token) {
    const e = new Error("HTTP 400");
    e.grantInvalid = j.error === "invalid_grant";
    throw e;
  }
  return {
    accessToken: String(j.access_token),
    refreshToken: j.refresh_token ? String(j.refresh_token) : null,
    expiresIn: Number(j.expires_in) || (service === "github" ? 28800 : 3600),
    scope: typeof j.scope === "string" ? j.scope : "",
  };
}

// Обновление пары токенов по refresh-токену. Google может не вернуть новый
// refresh — тогда refreshToken: null (старый остаётся действительным).
export async function refreshTokens(deps, service, { refreshToken, clientId, clientSecret }) {
  assertService(service);
  const j =
    service === "github"
      ? await postJson(
          { fetch: deps.fetch },
          GITHUB.token,
          {
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            client_id: clientId,
            client_secret: clientSecret,
          },
          { Accept: "application/json" },
        )
      : await postForm(deps, GOOGLE.token, {
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: clientId,
          client_secret: clientSecret,
        });
  if (j.error || !j.access_token) {
    const e = new Error("HTTP 400");
    e.grantInvalid = j.error === "invalid_grant";
    throw e;
  }
  return {
    accessToken: String(j.access_token),
    refreshToken: j.refresh_token ? String(j.refresh_token) : null,
    expiresIn: Number(j.expires_in) || (service === "github" ? 28800 : 3600),
    scope: typeof j.scope === "string" ? j.scope : "",
  };
}

// Отзыв токена — best-effort: любые ошибки (включая сеть) глотаются.
export async function revokeToken(deps, service, { token, clientId, clientSecret }) {
  assertService(service);
  try {
    if (service === "github") {
      const basic = btoa(`${clientId}:${clientSecret}`);
      await deps.fetch(`${GITHUB.api}/applications/${encodeURIComponent(clientId)}/token`, {
        method: "DELETE",
        headers: { Authorization: `Basic ${basic}`, Accept: "application/vnd.github+json" },
        body: JSON.stringify({ access_token: token }),
      });
    } else {
      await deps.fetch(GOOGLE.revoke, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }).toString(),
      });
    }
  } catch (_) {
    // best-effort: локально удаляем в любом случае
  }
}

// Метка аккаунта для UI (НЕ секрет): GitHub → login, Google → email.
export async function fetchAccountLabel(deps, service, accessToken) {
  assertService(service);
  if (service === "github") {
    const res = await deps.fetch(`${GITHUB.api}/user`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/vnd.github+json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    return String(j?.login ?? "");
  }
  const res = await deps.fetch(GOOGLE.userinfo, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  return String(j?.email ?? "");
}

// Установки GitHub App (пользователь выбрал репозитории при установке).
// Для gmail установок нет — пустой список.
export async function fetchInstallations(deps, accessToken, service = "github") {
  assertService(service);
  if (service !== "github") return [];
  const res = await deps.fetch(`${GITHUB.api}/user/installations`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  return (Array.isArray(j?.installations) ? j.installations : []).map((i) => ({
    id: i?.id,
    accountLogin: String(i?.account?.login ?? ""),
  }));
}

// Username бота для моста OAuth (публичное значение): getMe с BOT_TOKEN.
export async function fetchBotUsername(deps, botToken) {
  const res = await deps.fetch(`https://api.telegram.org/bot${botToken}/getMe`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  const username = String(j?.result?.username ?? "").trim();
  if (!username) throw new Error("getMe: пустой username");
  return username;
}

// --- Автоматическая настройка GitHub App (Manifest flow) ---
// Решение владельца: НИКТО не вводит ключи. Админ кликает ссылку → GitHub
// показывает готовую форму → подтверждение → GitHub сам создаёт App и
// сам доставляет креденшелы кодом в redirect_url (мост в Mini App) →
// сервер сохраняет их шифротекстом в app_secrets. После этого все
// пользователи просто подтверждают авторизацию на платформе.

export function buildGithubSetupUrl({ redirectUrl, callbackUrl, name = "SAWAP MCP" }) {
  const manifest = {
    name,
    url: MINIAPP_URL,
    hook_attributes: { url: MINIAPP_URL, active: false },
    redirect_url: redirectUrl,
    callback_urls: [callbackUrl],
    setup_url: MINIAPP_URL,
    description: "MCP для SAWAP: репозитории, код, issues",
    public: true,
    default_permissions: {
      contents: "write",
      issues: "write",
      metadata: "read",
      email_addresses: "read",
      pull_requests: "read",
    },
    default_events: [],
  };
  return `https://github.com/settings/apps/new?manifest=${encodeURIComponent(
    JSON.stringify(manifest),
  )}`;
}

// Обмен manifest-кода на креденшелы App (без авторизации — код одноразовый).
// pem/webhook_secret не возвращаем: webhooks и JWT не используются.
export async function convertManifest(deps, code) {
  const res = await deps.fetch(
    `https://api.github.com/app_manifest/${encodeURIComponent(code)}/conversions`,
    { method: "POST", headers: { Accept: "application/vnd.github+json" } },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  return {
    clientId: String(j?.client_id ?? ""),
    clientSecret: String(j?.client_secret ?? ""),
    slug: String(j?.slug ?? ""),
  };
}
