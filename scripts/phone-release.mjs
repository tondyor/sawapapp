#!/usr/bin/env node
// Релиз телефонного агента: детект смены версии и объявление релиза серверу.
//
// Запуск в GitHub Actions (на push в main):
//   node scripts/phone-release.mjs --before <sha> --after <sha>
// TGCLOUD_TOKEN берётся из окружения (секрет репозитория) или из .env локально.
//
// Что делает при релизе:
//   1) пишет в settings телефона-сервера PHONE_AGENT_SHA / PHONE_AGENT_VERSION /
//      PHONE_RELEASE_AT (страховка: телефон заберёт релиз по heartbeat, даже
//      если был выключен в момент пуша);
//   2) сразу POST <туннель>/update с X-SAWAP-KEY — телефон скачивает агента
//      по SHA, проверяет и перезапускается.
// Без смены версии скрипт выходит молча — обычный коммит телефон не трогает.
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AGENT_FILE = "phone/agent.mjs";
const MANAGE_BASE = "https://cloud.telegram.org";

// Самодостаточный модуль для manage/run: изолят видит только переданные
// sources, поэтому импортов из репозитория здесь быть не должно.
const RELEASE_MODULE_SRC = [
  'import { db, fetch } from "sdk";',
  'import { table, text, integer, sql } from "sdk/db";',
  'import { eq } from "sdk/db";',
  'const settings = table("settings", {',
  '  key: text("key").primaryKey(),',
  '  value: text("value").notNull(),',
  '  updatedAt: integer("updated_at", { mode: "timestamp" }).default(sql`(unixepoch())`),',
  "});",
  "export default async function (input) {",
  "  const sha = String(input?.sha ?? '');",
  "  const version = String(input?.version ?? '');",
  "  if (!/^[0-9a-f]{7,40}$/.test(sha) || !/^sawap-agent-v\\d+$/.test(version)) {",
  "    return { ok: false, error: 'bad_release' };",
  "  }",
  '  const cur = await db.select().from(settings).where(eq(settings.key, "PHONE_AGENT_VERSION")).get();',
  "  const curV = String(cur?.value ?? '');",
  "  const num = (v) => Number(String(v).match(/v(\\d+)$/)?.[1]);",
  "  if (curV && Number.isFinite(num(curV)) && Number.isFinite(num(version)) && num(version) <= num(curV)) {",
  "    return { ok: true, recorded: false, pushed: false, reason: 'not_newer', current: curV };",
  "  }",
  "  const now = new Date();",
  "  const rows = [",
  "    ['PHONE_AGENT_SHA', sha],",
  "    ['PHONE_AGENT_VERSION', version],",
  "    ['PHONE_RELEASE_AT', String(Date.now())],",
  "  ];",
  "  for (const kv of rows) {",
  "    await db.insert(settings).values({ key: kv[0], value: String(kv[1] ?? '') })",
  "      .onConflictDoUpdate({ target: settings.key, set: { value: String(kv[1] ?? ''), updatedAt: now } }).run();",
  "  }",
  '  const rel = await db.select().from(settings).where(eq(settings.key, "PHONE_RELAY_URL")).get();',
  "  const url = String(rel?.value ?? '').replace(/\\/+$/, '');",
  "  const phoneToken = String(input?.phoneToken ?? '');",
  "  if (!url) return { ok: true, recorded: true, pushed: false, reason: 'no_tunnel_url' };",
  "  if (!phoneToken) return { ok: true, recorded: true, pushed: false, reason: 'no_phone_token' };",
  "  const res = await fetch(url + '/update', {",
  "    method: 'POST',",
  "    headers: { 'Content-Type': 'application/json', 'X-SAWAP-KEY': phoneToken },",
  "    body: JSON.stringify({ sha, version }),",
  "  });",
  "  const text = await res.text();",
  "  return { ok: true, recorded: true, pushed: true, phoneStatus: res.status, phone: text.slice(0, 300) };",
  "}",
].join("\n");

// Чистая функция детекта релиза (тестируется без сети).
export function detectRelease(beforeSrc, afterSrc) {
  const before = parseAgentVersionSafe(beforeSrc);
  const after = parseAgentVersionSafe(afterSrc);
  if (!after) return { changed: false, version: null, reason: "no_agent_file" };
  if (!before) return { changed: true, version: after, reason: "first_or_missing" };
  const cmp = compareNum(before, after);
  if (cmp === 0) return { changed: false, version: after, reason: "same_version" };
  if (cmp > 0) return { changed: false, version: after, reason: "downgrade" };
  return { changed: true, version: after, reason: "version_bump" };
}

function parseAgentVersionSafe(src) {
  if (src == null) return null;
  const m = String(src).match(/AGENT_VERSION\s*=\s*["']([^"']+)["']/);
  return m ? m[1] : null;
}

function compareNum(a, b) {
  const na = Number(a.match(/v(\d+)$/)?.[1]);
  const nb = Number(b.match(/v(\d+)$/)?.[1]);
  if (!Number.isFinite(na) || !Number.isFinite(nb)) return 0;
  if (na < nb) return -1;
  if (na > nb) return 1;
  return 0;
}

function gitShow(sha, filePath) {
  if (!sha || /^0+$/.test(sha)) return null;
  try {
    return execFileSync("git", ["show", `${sha}:${filePath}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (_) {
    return null;
  }
}

function readToken() {
  if (process.env.TGCLOUD_TOKEN) return process.env.TGCLOUD_TOKEN;
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const envPath = path.join(root, ".env");
  if (!existsSync(envPath)) return null;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0 && line.slice(0, i).trim() === "TGCLOUD_TOKEN") {
      return line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    }
  }
  return null;
}

async function announceRelease({ token, sha, version }) {
  const appId = String(token).split(":")[0];
  const res = await fetch(`${MANAGE_BASE}/${appId}/manage/run`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      module: "endpoints/phoneRelease",
      sources: { "endpoints/phoneRelease": RELEASE_MODULE_SRC },
      args: { sha, version, phoneToken: token },
    }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`manage/run ${res.status}: ${text.slice(0, 300)}`);
  }
  const j = JSON.parse(text);
  return j?.result?.result ?? j;
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  } catch (_) {
    return false;
  }
}

async function runCli() {
  const argv = process.argv.slice(2);
  const get = (name) => {
    const i = argv.indexOf(name);
    if (i < 0) return null;
    const v = argv[i + 1];
    // Пустой before (создание ветки) рендерится как "--before --after <sha>".
    if (!v || v.startsWith("--")) return null;
    return v;
  };
  const beforeSha = get("--before");
  const afterSha = get("--after") ?? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const decision = detectRelease(gitShow(beforeSha, AGENT_FILE), gitShow(afterSha, AGENT_FILE));
  if (!decision.changed) {
    console.log(JSON.stringify({ changed: false, reason: decision.reason }));
    return;
  }
  const token = readToken();
  if (!token) throw new Error("TGCLOUD_TOKEN не найден (env или .env)");
  const result = await announceRelease({ token, sha: afterSha, version: decision.version });
  console.log(
    JSON.stringify({ changed: true, version: decision.version, sha: afterSha, ...result }),
  );
}

if (isDirectRun()) {
  runCli().catch((e) => {
    console.error("RELEASE-FAIL:", String(e?.message ?? e).slice(0, 300));
    process.exit(1);
  });
}
