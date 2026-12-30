// Единственный путь секретов: .env (один файл) → генерация tgcloud/lib/secrets.js
// → vite build → tgcloud push → артефакт удаляется. На диске после деплоя копий нет.
// Запуск: npm run deploy            (полный деплой)
//         npm run secrets:gen       (только сгенерировать артефакт для локального tgcloud run)
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { rollout } from "./rollout.mjs";
import { pathToFileURL } from "node:url";

const GEN_ONLY = process.argv.includes("--gen-only");
const CHECK_ONLY = process.argv.includes("--check-config");
// Ключ NVIDIA остаётся на телефоне. Для релея используется отдельный секрет.
const REQUIRED = ["BOT_TOKEN", "RELAY_SECRET"];
const EXPORTS = ["BOT_TOKEN", "RELAY_SECRET"];
// TGCLOUD_TOKEN — платформенный токен деплоя: живёт только в .env, CLI-процессу
// передаётся через окружение, на диск и в код не попадает.
const PLATFORM_TOKEN = "TGCLOUD_TOKEN";
const root = process.cwd();
const envPath = path.join(root, ".env");
const secretsPath = path.join(root, "tgcloud", "lib", "secrets.js");

function die(msg) {
  console.error("DEPLOY-STOP: " + msg);
  process.exit(1);
}

// Любой неизвестный или лишний параметр останавливает выполнение до чтения .env.
const argv = process.argv.slice(2);
const rolloutModes = ["--prod-status", "--enable-queue", "--pause-queue", "--smoke-start", "--smoke-status", "--relay-diagnose", "--inspect-recovery", "--repair-chats"];
const migrationModes = ["--migrate-preview", "--migrate-apply"];
const oneArgumentModes = ["--smoke-status", "--relay-diagnose", "--inspect-recovery"];
const standaloneModes = ["--gen-only", "--probe-runtime", "--check-config", "--keep-bu"];
const mode = argv[0];
const known = [...rolloutModes, ...migrationModes, ...standaloneModes];
if (argv.length && (!known.includes(mode) || argv.length !== (oneArgumentModes.includes(mode) ? 2 : 1) || (oneArgumentModes.includes(mode) && (!argv[1] || argv[1].startsWith("-"))))) {
  die("Неизвестный параметр или неверное число аргументов");
}

if (!existsSync(envPath)) {
  die(".env не найден в корне проекта — это единственный файл секретов. Создайте его и повторите.");
}

const values = {};
for (const raw of readFileSync(envPath, "utf8").split(/\r?\n/)) {
  const line = raw.trim();
  if (!line || line.startsWith("#")) continue;
  const eq = line.indexOf("=");
  if (eq <= 0) continue;
  const k = line.slice(0, eq).trim();
  const v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
  values[k] = v;
}
// Управляющие режимы не генерируют secrets.js и не запускают сборку.
const requested = argv.filter(x => rolloutModes.includes(x) || ["--migrate-preview", "--migrate-apply"].includes(x));
if (requested.length) {
  if (requested.length !== 1 || argv.length !== (["--smoke-status", "--relay-diagnose", "--inspect-recovery"].includes(requested[0]) ? 2 : 1) || argv[0] !== requested[0]) die("Некорректные параметры режима");
  const mode = requested[0];
  const token = values.TGCLOUD_TOKEN || process.env.TGCLOUD_TOKEN || "";
  if (!/^app\d+:[A-Za-z0-9_-]+$/.test(token)) die("нет корректного TGCLOUD_TOKEN");
  if (mode.startsWith("--migrate-")) {
    const env = { ...process.env, TGCLOUD_TOKEN: token, SAWAP_MIGRATE_GUARD: "1" };
    for (const key of ["TG_CLOUD_API_URL", "TGCLOUD_BETA", "TGCLOUD_DEBUG", "NODE_OPTIONS"]) delete env[key];
    const cli = path.join(root, "node_modules", "@tgcloud", "cli", "bin", "tgcloud.js");
    const guard = path.join(root, "scripts", "rollout.mjs");
    const result = spawnSync(process.execPath, ["--import", pathToFileURL(guard).href, cli, "migrate", "--local", mode === "--migrate-preview" ? "--dry-run" : "--yes"], { stdio: "inherit", env });
    if (result.status !== 0) die("миграция завершилась с ошибкой");
  } else {
    try { console.log(JSON.stringify(await rollout(mode, token, argv[1], values.RELAY_SECRET), null, 2)); }
    catch (error) { die(String(error?.message || "Ошибка операции")); }
  }
} else {
// Одноразовая диагностика возможностей изолятора. Никакие данные БД не читаются.
if (process.argv.includes("--probe-runtime")) {
  const token = values.TGCLOUD_TOKEN || process.env.TGCLOUD_TOKEN || "";
  if (!token || !/^app\d+:[A-Za-z0-9_-]+$/.test(token)) die("нет корректного TGCLOUD_TOKEN");
  const source = `import { sealRequest, openResponse } from "../lib/relayCrypto.js";
  export default async function () {
    const result = { crypto: false, random: false, subtle: false, encoder: typeof TextEncoder !== "undefined", decoder: typeof TextDecoder !== "undefined", url: typeof URL !== "undefined", sha256: false, hmac: false, hkdf: false, aesImport: false, aesGcm: false, aead: false, relayModule: false, relayTamperRejected: false };
    result.crypto = typeof crypto !== "undefined";
    result.random = result.crypto && typeof crypto.getRandomValues === "function";
    result.subtle = result.crypto && !!crypto.subtle;
    if (result.random && result.subtle && result.encoder && result.decoder) {
      const enc = new TextEncoder();
      try { const hash = await crypto.subtle.digest("SHA-256", enc.encode("test-only")); result.sha256 = hash.byteLength === 32; } catch (_) {}
      try {
        const hmacKey = await crypto.subtle.importKey("raw", enc.encode("test-only"), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
        const sig = await crypto.subtle.sign("HMAC", hmacKey, enc.encode("test-only"));
        result.hmac = await crypto.subtle.verify("HMAC", hmacKey, sig, enc.encode("test-only"));
      } catch (_) {}
      try {
        const base = await crypto.subtle.importKey("raw", enc.encode("test-only"), "HKDF", false, ["deriveKey"]);
        const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode("sawap-relay-v1"), info: enc.encode("sawap-relay-aes-256-gcm") }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        result.hkdf = !!key;
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const aad = enc.encode("test-only-aad");
        const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: 128 }, key, enc.encode("test-only"));
        const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: 128 }, key, cipher);
        result.aead = new TextDecoder().decode(plain) === "test-only";
      } catch (_) {}
      try {
        const raw = crypto.getRandomValues(new Uint8Array(32));
        const key = await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
        result.aesImport = !!key;
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const aad = enc.encode("test-only-aad");
        const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: 128 }, key, enc.encode("test-only"));
        const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: 128 }, key, cipher);
        result.aesGcm = new TextDecoder().decode(plain) === "test-only";
      } catch (_) {}
    }
    if (result.aesGcm) {
      try {
        const secret = "a".repeat(64);
        const req = await sealRequest(secret, "/task", { text: "test-only" });
        const bytes = (hex) => Uint8Array.from(hex.match(/../g), (x) => parseInt(x, 16));
        const key = await crypto.subtle.importKey("raw", bytes(secret), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
        const reqAad = new TextEncoder().encode("v1\\nrequest\\nPOST\\n/task\\n" + req.id + "\\n" + req.ts);
        const decoded = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(req.iv), additionalData: reqAad, tagLength: 128 }, key, bytes(req.data));
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const aad = new TextEncoder().encode("v1\\nresponse\\nPOST\\n/task\\n" + req.id + "\\n" + req.ts + "\\n200");
        const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: 128 }, key, new TextEncoder().encode("test-only"));
        const toHex = (value) => Array.from(new Uint8Array(value), (x) => x.toString(16).padStart(2, "0")).join("");
        const response = { v: 1, id: req.id, ts: req.ts, iv: toHex(iv), data: toHex(cipher) };
        result.relayModule = JSON.parse(new TextDecoder().decode(decoded)).text === "test-only" && await openResponse(secret, "/task", req, 200, response) === "test-only";
        try { await openResponse(secret, "/task", req, 201, response); } catch (_) { result.relayTamperRejected = true; }
      } catch (_) {}
    }
    return result;
  }`;
  try {
    const response = await fetch(`https://cloud.telegram.org/${token.split(":")[0]}/manage/run`, {
      method: "POST", redirect: "error", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ module: "endpoints/runtimeProbe", sources: { "endpoints/runtimeProbe": source, "lib/relayCrypto": readFileSync(path.join(root, "tgcloud", "lib", "relayCrypto.js"), "utf8") }, args: {} }),
    });
    if (!response.ok) die(`диагностика недоступна: HTTP ${response.status}`);
    const payload = await response.json();
    const result = payload?.result?.result;
    if (!result || typeof result !== "object") die("диагностика вернула некорректный ответ");
    console.log(JSON.stringify(Object.fromEntries(["crypto", "random", "subtle", "encoder", "decoder", "url", "sha256", "hmac", "hkdf", "aesImport", "aesGcm", "aead", "relayModule", "relayTamperRejected"].map((k) => [k, result[k] === true]))));
  } catch (_) { die("диагностика изолятора недоступна"); }
  process.exit(0);
}
for (const k of REQUIRED) {
  if (!values[k]) die(`в .env нет ${k}`);
}
if (!/^[0-9a-f]{64}$/.test(values.RELAY_SECRET)) {
  die("RELAY_SECRET должен содержать 64 строчных шестнадцатеричных символа");
}
if (["BOT_TOKEN", "TGCLOUD_TOKEN", "NVIDIA_API_KEY"].some((k) => values[k] && values[k] === values.RELAY_SECRET)) {
  die("RELAY_SECRET должен отличаться от других ключей");
}
if (CHECK_ONLY) {
  console.log("CONFIG-OK: обязательные значения присутствуют");
  process.exit(0);
}
// TGCLOUD_TOKEN в .env опционален: если задан — передаётся CLI; иначе используется
// .tgcloud/credentials (tgcloud login) или уже установленный TGCLOUD_TOKEN.

const body =
  "// GENERATED by scripts/deploy.mjs из .env — единственного файла секретов.\n" +
  "// Не коммитится, не редактируется руками; живёт только на время деплоя.\n" +
  EXPORTS.map((k) => `export const ${k} = ${JSON.stringify(values[k] || "")};`).join("\n") +
  "\n";

function run(cmd, args, extraEnv) {
  const env = { ...process.env, ...(extraEnv || {}) };
  for (const key of ["TG_CLOUD_API_URL", "TGCLOUD_BETA", "TGCLOUD_DEBUG"]) delete env[key];
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: true, env });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} завершился с ошибкой`);
}

let keepArtifact = false;
try {
  writeFileSync(secretsPath, body);
  console.log("secrets: tgcloud/lib/secrets.js сгенерирован из .env");
  if (GEN_ONLY) {
    keepArtifact = true;
    console.log("GEN-ONLY: артефакт оставлен для локальных прогонов");
  } else {
  const tgEnv = values[PLATFORM_TOKEN]
    ? { [PLATFORM_TOKEN]: values[PLATFORM_TOKEN] }
    : undefined;
  // WebView Telegram кэширует index.html; если старые ассеты удалить,
  // закэшированный index.html укажет на 404 и откроется пустой экран.
  // Предыдущее поколение ассетов хранится локально и возвращается в dist,
  // чтобы закэшированный index.html всегда находил свои файлы.
  const prevAssets = path.join(root, ".deploy-prev", "assets");
  try {
    if (existsSync(path.join(root, "dist", "assets"))) {
      mkdirSync(prevAssets, { recursive: true });
      for (const f of readdirSync(path.join(root, "dist", "assets")))
        copyFileSync(
          path.join(root, "dist", "assets", f),
          path.join(prevAssets, f),
        );
    }
  } catch {}
  run("npx", ["vite", "build"]);
  try {
    mkdirSync(path.join(root, "dist", "assets"), { recursive: true });
    for (const f of readdirSync(prevAssets)) {
      const dest = path.join(root, "dist", "assets", f);
      if (!existsSync(dest)) {
        copyFileSync(path.join(prevAssets, f), dest);
        console.log("assets: предыдущий возвращён —", f);
      }
    }
  } catch (e) {
    console.log(
      "assets: предыдущие не восстановлены (" +
        String(e?.message ?? e).slice(0, 120) +
        ")",
    );
  }
  if (process.argv.includes("--keep-bu") && !existsSync(path.join(root, "public", "bu.webp")) && !existsSync(path.join(root, "dist", "bu.webp"))) {
    const previous = spawnSync("git", ["show", "HEAD:public/bu.webp"], { cwd: root, maxBuffer: 32 * 1024 * 1024 });
    if (previous.status !== 0 || !previous.stdout?.length) throw new Error("Не удалось восстановить public/bu.webp из HEAD");
    writeFileSync(path.join(root, "dist", "bu.webp"), previous.stdout);
    console.log("dist/bu.webp восстановлен из HEAD");
  }
  const cliEnv = { ...process.env, ...(tgEnv || {}), SAWAP_MIGRATE_GUARD: "1" };
  for (const key of ["TG_CLOUD_API_URL", "TGCLOUD_BETA", "TGCLOUD_DEBUG", "NODE_OPTIONS"]) delete cliEnv[key];
  const cliPath = path.join(root, "node_modules", "@tgcloud", "cli", "bin", "tgcloud.js");
  const guardUrl = pathToFileURL(path.join(root, "scripts", "rollout.mjs")).href;
  const push = spawnSync(process.execPath, ["--import", guardUrl, cliPath, "push"], { stdio: "inherit", env: cliEnv });
  if (push.status !== 0) throw new Error("tgcloud push завершился с ошибкой");
  console.log("DEPLOY-OK");
  }
} finally {
  // CLI сохраняет снимок развёрнутых модулей. Секретный файл из него удаляется.
  try { rmSync(path.join(root, ".tgcloud", "remote", "lib", "secrets.js"), { force: true }); } catch { console.error("DEPLOY-STOP: не удалось удалить копию секрета из снимка CLI"); process.exitCode = 1; }
  if (!keepArtifact) try {
    unlinkSync(secretsPath);
    console.log("secrets: артефакт удалён — на диске только .env");
  } catch {}
}

}
