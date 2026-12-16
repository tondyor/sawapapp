#!/usr/bin/env node
// Состояние телефона-сервера из settings: агент раз в 10 минут присылает
// снимок (PHONE_STATE): run.sh, boot-скрипт, ~/.bashrc, ~/.bash_profile,
// наличие Termux:Boot, node/cloudflared, хвосты логов. Отдельного доступа
// к телефону (USB-отладка) не нужно.
//
//   node scripts/phone-state.mjs            — сводка и снимок в консоль
//   node scripts/phone-state.mjs --json     — только JSON снимка
//   node scripts/phone-state.mjs --out f.json — сохранить снимок в файл
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MANAGE_BASE = "https://cloud.telegram.org";
const WANT = [
  "PHONE_RELAY_URL",
  "RELAY_LAST_SEEN",
  "PHONE_AGENT_VERSION",
  "PHONE_AGENT_SHA",
  "PHONE_RELEASE_AT",
  "PHONE_STATE",
  "PHONE_STATE_AT",
];

const STATE_MODULE = [
  'import { db } from "sdk";',
  'import { table, text } from "sdk/db";',
  'const settings = table("settings", { key: text("key").primaryKey(), value: text("value") });',
  "export default async function () {",
  "  const rows = await db.select().from(settings).all();",
  `  const want = ${JSON.stringify(WANT)};`,
  "  return Object.fromEntries(rows.filter((r) => want.includes(r.key)).map((r) => [r.key, r.value]));",
  "}",
].join("\n");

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

async function fetchSettings(token) {
  const appId = String(token).split(":")[0];
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${MANAGE_BASE}/${appId}/manage/run`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        module: "endpoints/phoneStateRead",
        sources: { "endpoints/phoneStateRead": STATE_MODULE },
        args: {},
      }),
    });
    const text = await res.text();
    if (res.status === 429 && attempt < 4) {
      const m = /retry after (\d+)/i.exec(text);
      const wait = Math.min(Number(m?.[1] ?? 5), 20) + 1;
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    if (!res.ok) throw new Error(`manage/run ${res.status}: ${text.slice(0, 300)}`);
    const j = JSON.parse(text);
    return j?.result?.result ?? {};
  }
}

function ageText(ms) {
  if (!ms) return "нет данных";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 120) return `${s} с назад`;
  if (s < 7200) return `${Math.round(s / 60)} мин назад`;
  return `${Math.round(s / 3600)} ч назад`;
}

async function main() {
  const token = readToken();
  if (!token) throw new Error("TGCLOUD_TOKEN не найден (env или .env)");
  const s = await fetchSettings(token);
  const argv = process.argv.slice(2);
  const wantJson = argv.includes("--json");
  const outIdx = argv.indexOf("--out");
  const outPath = outIdx >= 0 ? argv[outIdx + 1] : null;

  let state = null;
  try {
    state = s.PHONE_STATE ? JSON.parse(s.PHONE_STATE) : null;
  } catch (_) {}

  if (outPath && state) writeFileSync(outPath, JSON.stringify(state, null, 2));
  if (wantJson) {
    console.log(JSON.stringify(state, null, 2));
    return;
  }

  const seen = Number(s.RELAY_LAST_SEEN || 0);
  console.log("PHONE_RELAY_URL:   " + (s.PHONE_RELAY_URL || "нет"));
  console.log("HEARTBEAT:         " + ageText(seen));
  console.log("АННОНС РЕЛИЗА:     " + (s.PHONE_AGENT_VERSION || "нет"));
  console.log("СНИМОК СОСТОЯНИЯ:  " + ageText(Number(s.PHONE_STATE_AT || 0)));
  if (!state) {
    console.log("PHONE_STATE пуст: агент ещё не присылал снимок (версия < v24).");
    return;
  }
  console.log("АГЕНТ:             " + state.agentVersion + " (pid " + state.pid + ")");
  console.log("СУПЕРВИЗОР:        " + (state.underSupervisor ? "да" : "НЕТ"));
  console.log("Termux:Boot:       " + (state.termuxBootInstalled ? "установлен" : "НЕ установлен"));
  console.log("node / cloudflared:" + " " + state.node + " / " + (state.cloudflared || "?"));
  console.log(
    "СТРАЖИ:            bashrc=" + (state.guards?.bashrc ? "да" : "НЕТ") +
      ", bash_profile=" + (state.guards?.bashProfile ? "да" : "НЕТ") +
      ", boot-скрипт=" + (state.guards?.bootScript ? "да" : "НЕТ") +
      ", run.sh wake-lock=" + (state.guards?.runShHasWakeLock ? "да" : "НЕТ"),
  );
  if (outPath) console.log("Снимок сохранён: " + outPath);
}

main().catch((e) => {
  console.error("PHONE-STATE-FAIL:", String(e?.message ?? e).slice(0, 400));
  process.exit(1);
});
