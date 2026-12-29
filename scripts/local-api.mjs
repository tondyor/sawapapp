// Локальное превью без Telegram: настоящий API для Mini App на localhost.
// Плагин vite preview перехватывает POST /api/<name> и выполняет ДЕПЛОЙНЫЙ
// эндпоинт в облаке через POST /manage/run с ctx.initData пользователя
// @Aispin (1707415385) — без подделки данных: настройки, чаты и сообщения
// читаются и пишутся в настоящую БД. Секреты берутся из .env в память
// процесса превью-сервера и никогда не попадают в браузер или в вывод.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const MANAGE_BASE = "https://cloud.telegram.org";
const LOCAL_TG_ID = 1707415385;

function readEnv(root) {
  const out = {};
  try {
    for (const line of readFileSync(path.join(root, ".env"), "utf8").split(/\r?\n/)) {
      const i = line.indexOf("=");
      if (i > 0 && !line.trim().startsWith("#")) {
        out[line.slice(0, i).trim()] = line
          .slice(i + 1)
          .trim()
          .replace(/^["']|["']$/g, "");
      }
    }
  } catch (_) {}
  return out;
}

function collectSources(tgcloudDir, botToken, relaySecret) {
  const sources = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!name.endsWith(".js")) continue;
      const rel = path.relative(tgcloudDir, full).split(path.sep).join("/");
      if (rel === "lib/secrets.js") continue;
      sources[rel.slice(0, -3)] = readFileSync(full, "utf8");
    }
  };
  walk(tgcloudDir);
  // Секрет живёт только в памяти превью-сервера.
  sources["lib/secrets"] = `export const BOT_TOKEN = ${JSON.stringify(botToken)};\nexport const RELAY_SECRET = ${JSON.stringify(relaySecret)};\n`;
  return sources;
}

async function runInCloud(token, moduleName, sources, args, ctx) {
  const appId = String(token).split(":")[0];
  const res = await fetch(`${MANAGE_BASE}/${appId}/manage/run`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ module: moduleName, sources, args, ctx }),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch (_) {}
  if (!res.ok || !data || data.ok === false) {
    const err = new Error(
      data?.description || `run HTTP ${res.status}: ${text.slice(0, 200)}`,
    );
    err.code = data?.error_code ?? res.status;
    err.type = data?.error_type ?? "PLATFORM_ERROR";
    throw err;
  }
  return data?.result?.result;
}

const USER_SRC = [
  'import { db } from "sdk";',
  'import { table, integer, text, boolean } from "sdk/db";',
  'import { eq } from "sdk/db";',
  'const users = table("users", {',
  '  id: integer("id").primaryKey({ autoIncrement: true }),',
  '  tgId: integer("tg_id"),',
  '  name: text("name"),',
  '  lastName: text("last_name"),',
  '  username: text("username"),',
  '  languageCode: text("language_code"),',
  '  photoUrl: text("photo_url"),',
  '  isPremium: boolean("is_premium"),',
  "});",
  "export default async function (input) {",
  "  return (await db.select().from(users).where(eq(users.tgId, Number(input.tgId))).get()) ?? null;",
  "}",
].join("\n");

// initData строго из реальной строки пользователя: ensureUser сравнивает поля
// и не перезапишет настоящие имя/username/фото заглушками.
function initDataUser(row) {
  return {
    id: Number(row.tgId),
    ...(row.name != null ? { first_name: row.name } : {}),
    ...(row.lastName != null ? { last_name: row.lastName } : {}),
    ...(row.username != null ? { username: row.username } : {}),
    ...(row.languageCode != null ? { language_code: row.languageCode } : {}),
    ...(row.photoUrl != null ? { photo_url: row.photoUrl } : {}),
    is_premium: Boolean(row.isPremium),
  };
}

// Платформа лимитирует manage/run (~1 вызов/15с после всплеска): фоновый
// опрос sweepTurns идёт каждые 1.5с, поэтому повторяемые вызовы в пределах
// окна получают последний результат, а не жгут квоту.
const lastRun = new Map();
const inFlight = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Кэш чтений переживает перезапуск превью: файл в node_modules/.cache
// (не в git), чтобы интерфейс не пустел после рестарта при исчерпанной квоте.
function cacheFile(root) {
  return path.join(root, "node_modules", ".cache", "sawap-local-api.json");
}
function loadCache(root) {
  try {
    const j = JSON.parse(readFileSync(cacheFile(root), "utf8"));
    for (const [k, v] of Object.entries(j)) lastRun.set(k, v);
  } catch (_) {}
}
function saveCache(root) {
  try {
    mkdirSync(path.dirname(cacheFile(root)), { recursive: true });
    writeFileSync(cacheFile(root), JSON.stringify(Object.fromEntries(lastRun)));
  } catch (_) {}
}

// Лимит платформы: ждём ровно столько, сколько велел сервер, и повторяем
// (до 3 попыток, пока укладываемся в таймаут клиента ~15 с).
async function withRetry(fn) {
  const t0 = Date.now();
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const m = /retry after (\d+)/i.exec(String(e?.message ?? ""));
      if (Number(e?.code) !== 429 || !m || attempt >= 3 || Date.now() - t0 > 10000)
        throw e;
      await sleep((Math.min(Number(m[1]), 8) + 1) * 1000);
    }
  }
}
async function throttled(name, minMs, fn) {
  const prev = lastRun.get(name);
  if (prev && Date.now() - prev.at < minMs) return prev.result;
  if (inFlight.has(name)) return inFlight.get(name);
  const p = fn()
    .then((result) => {
      lastRun.set(name, { at: Date.now(), result });
      saveCache(process.cwd());
      return result;
    })
    .catch((e) => {
      // Лимит платформы: отдаём последний успешный ответ, а не пустой экран.
      const stale = lastRun.get(name);
      if (stale) return stale.result;
      throw e;
    })
    .finally(() => inFlight.delete(name));
  inFlight.set(name, p);
  return p;
}

const ALLOWED_ENDPOINTS = new Set([
  "answerQuestion", "deleteConversation", "getHistory", "listConversations", "listSkills", "me", "modelOptions", "newConversation", "renameConversation", "stopTurn", "sweepTurns", "userSettings", "userTools", "startTurn", "dismissAsk", "regenerate", "editMessage", "compactConversation",
]);
export function isSafePreviewRequest(req) {
  const remote = req.socket?.remoteAddress;
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote)) return false;
  const host = String(req.headers.host || "").toLowerCase();
  if (!/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(host)) return false;
  if (req.method !== "POST" || String(req.headers.origin || "").toLowerCase() !== `http://${host}`) return false;
  return /^application\/json(?:\s*;|$)/i.test(String(req.headers["content-type"] || ""));
}

export function localApiPlugin() {
  return {
    name: "sawap-local-api",
    async configurePreviewServer(server) {
      const root = process.cwd();
      const tgcloudDir = path.join(root, "tgcloud");
      loadCache(root);
      const env = readEnv(root);
      const token = env.TGCLOUD_TOKEN ?? "";
      const botToken = env.BOT_TOKEN ?? "";
      const relaySecret = env.RELAY_SECRET ?? "";
      let user = null;
      let userError = "";
      if (token) {
        try {
          const row = await withRetry(() =>
            runInCloud(
              token,
              "endpoints/localUser",
              { "endpoints/localUser": USER_SRC },
              { tgId: LOCAL_TG_ID },
              {},
            ),
          );
          if (row) user = initDataUser(row);
          else userError = `пользователь ${LOCAL_TG_ID} не найден в users`;
        } catch (e) {
          userError = String(e?.message ?? e).slice(0, 200);
        }
      } else {
        userError = "в .env нет TGCLOUD_TOKEN";
      }

      server.middlewares.use(async (req, res, next) => {
        const m = /^\/api\/([A-Za-z_][A-Za-z0-9_]*)\/?$/.exec(
          (req.url ?? "").split("?")[0],
        );
        if (!m) return next();
        if (!isSafePreviewRequest(req) || !ALLOWED_ENDPOINTS.has(m[1])) {
          res.statusCode = 403;
          return res.end();
        }
        const chunks = [];
        for await (const c of req) chunks.push(c);
        let input = {};
        try {
          input = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        } catch (_) {}
        const send = (status, body) => {
          res.statusCode = status;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(body));
        };
        if (!user) return send(503, { ok: false, description: userError, error_code: 503, error_type: "LOCAL_API_UNAVAILABLE" });
        try {
          const call = () =>
            withRetry(() =>
              runInCloud(
                token,
                `endpoints/${m[1]}`,
                collectSources(tgcloudDir, botToken, relaySecret),
                input,
                {
                  initData: {
                    user,
                    auth_date: String(Math.floor(Date.now() / 1000)),
                    chat_type: "private",
                  },
                },
              ),
            );
          // Только чтения кэшируются: записи всегда идут в облако и
          // сбрасывают кэш, чтобы интерфейс сразу видел изменения.
          const ttl = {
            me: 300000,
            modelOptions: 600000,
            listConversations: 60000,
            sweepTurns: 30000,
            getHistory: 20000,
          }[m[1]];
          const key =
            m[1] === "getHistory" ? `${LOCAL_TG_ID}:getHistory:${input?.conversationId ?? "latest"}` : `${LOCAL_TG_ID}:${m[1]}`;
          const result = ttl ? await throttled(key, ttl, call) : await call();
          if (!ttl) lastRun.clear();
          send(200, { ok: true, result });
        } catch (e) {
          const code = Number(e?.code);
          send(Number.isFinite(code) && code >= 400 ? code : 500, {
            ok: false,
            description: String(e?.message ?? e),
            error_code: Number.isFinite(code) ? code : 500,
            error_type: e?.type ?? "PLATFORM_ERROR",
          });
        }
      });
    },
  };
}
