// Проверка служебных скриптов телефона без Android: тексты run.sh/boot/стражей
// и идемпотентность installScripts. Запуск: node phone/check-scripts.mjs
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import path from "node:path";
import {
  AGENT_VERSION,
  supervisorScript,
  bootScript,
  bashrcGuard,
  installScripts,
  parseAgentVersion,
  REGISTER_MODULE,
  INGEST_MODULE,
} from "./agent.mjs";

const run = supervisorScript(8787);
assert.match(run, /termux-wake-lock/, "run.sh обязан брать wake-lock");
assert.match(run, /while true/, "run.sh — цикл супервизора");
assert.match(run, /SAWAP-SUPERVISOR: 2/, "маркер версии супервизора");
assert.match(run, /agent\.prev\.mjs/, "откат на предыдущую версию");
assert.match(run, /127\.0\.0\.1:\$SAWAP_PORT/, "чужой cloudflared не трогаем");

const boot = bootScript();
assert.match(boot, /termux-wake-lock/, "boot-скрипт берёт wake-lock");
assert.match(boot, /exec "\$HOME\/\.sawap\/run\.sh"/, "boot-скрипт запускает супервизор");

const guard = bashrcGuard();
assert.match(guard, /# SAWAP: agent auto-start/, "маркер стража");
assert.match(guard, /pgrep -f "sawap\/agent\.mjs"/, "проверка живого агента");
assert.match(guard, /termux-wake-lock/, "страж берёт wake-lock");
assert.match(guard, /\.sawap\/run\.sh/, "страж запускает супервизор");
assert.match(guard, /agent\.mjs/, "запасной запуск агента, если run.sh нет");

// installScripts: стражи в оба файла, повторный вызов ничего не дублирует.
const home = mkdtempSync(path.join(tmpdir(), "sawap-home-"));
try {
  mkdirSync(path.join(home), { recursive: true });
  writeFileSync(path.join(home, ".bashrc"), "export PS1='$ '\n");
  const paths = installScripts(home, 8787);
  assert.ok(existsSync(paths.run));
  assert.ok(existsSync(paths.boot));
  const bashrc1 = readFileSync(path.join(home, ".bashrc"), "utf8");
  const profile1 = readFileSync(path.join(home, ".bash_profile"), "utf8");
  assert.ok(bashrc1.includes("# SAWAP: agent auto-start"), "страж в .bashrc");
  assert.ok(profile1.includes("# SAWAP: agent auto-start"), "страж в .bash_profile");
  assert.ok(bashrc1.startsWith("export PS1"), "чужой .bashrc не затёрт");

  installScripts(home, 8787);
  const bashrc2 = readFileSync(path.join(home, ".bashrc"), "utf8");
  const profile2 = readFileSync(path.join(home, ".bash_profile"), "utf8");
  assert.equal(bashrc2.match(/# SAWAP: agent auto-start/g).length, 1, "страж не дублируется");
  assert.equal(profile2.match(/# SAWAP: agent auto-start/g).length, 1, "страж не дублируется");
} finally {
  rmSync(home, { recursive: true, force: true });
}

assert.equal(parseAgentVersion(`export const AGENT_VERSION = "${AGENT_VERSION}";`), AGENT_VERSION);
assert.match(AGENT_VERSION, /^sawap-agent-v\d+$/);

// Исходник агента: сторож туннеля и снимок состояния реально в коде.
const src = readFileSync(new URL("./agent.mjs", import.meta.url), "utf8");
assert.match(src, /startTunnelHealthWatch/, "сторож туннеля вызывается");
assert.match(src, /tunnel health failed/, "проверка публичного адреса изнутри телефона");
assert.match(src, /PHONE_STATE/, "снимок состояния телефона уходит в settings");
assert.match(src, /SAWAP_SUPERVISOR_REEXEC/, "замена старого супервизора при обновлении");
assert.match(src, /cloudflared output:/, "причина падения cloudflared попадает в лог");
assert.match(src, /--protocol.*http2|"http2"/, "fallback на HTTP/2 при недоступном QUIC");
assert.match(src, /lastCloudflaredOutput/, "последний вывод cloudflared виден в снимке состояния");
assert.match(src, /TUNNEL_BACKOFF_MAX_MS/, "пауза между попытками туннеля ограничена");
assert.match(src, /tunnelBackoffMs \* 2/, "пауза растёт экспоненциально");
assert.match(src, /tunnelBackoffMs = 5000/, "после успешного туннеля пауза сбрасывается");
assert.match(src, /PHONE_TUNNEL_OK/, "heartbeat сообщает серверу, жив ли туннель");
assert.match(src, /tunnel: state\.tunnelUrl \? 1 : 0/, "флаг туннеля в каждом heartbeat");
assert.match(src, /startLocaltunnel/, "резервный туннель localtunnel в коде");
assert.match(src, /localtunnel\/localtunnel\.js|localtunnel\.js/, "путь к библиотеке localtunnel");
assert.doesNotMatch(src, /bin\/lt\.js/, "CLI localtunnel не используется (openurl падает на Android)");
assert.match(src, /LT_WRAPPER/, "библиотека запускается через обёртку без openurl");
assert.match(src, /\^\(api\|www\|metrics\)\\\.\/i/, "служебные поддомены trycloudflare не принимаются за туннель");
assert.match(src, /no such host\|dial tcp/, "строки сетевых ошибок cloudflared не дают ложный адрес туннеля");
assert.match(src, /activeTunnel/, "агент знает, какой туннель сейчас основной");
assert.match(src, /localtunnel restart:/, "перезапуск резервного туннеля логируется");
assert.match(src, /localtunnelInstalled/, "снимок показывает, установлен ли резервный клиент");
assert.match(src, /pmCache/, "проверка пакетов кэшируется");

// Модуль heartbeat (исполняется в изоляте платформы) обязан быть валидным JS.
const modDir = mkdtempSync(path.join(tmpdir(), "sawap-mod-"));
try {
  const modPath = path.join(modDir, "register.mjs");
  writeFileSync(modPath, REGISTER_MODULE);
  const check = spawnSync(process.execPath, ["--check", modPath], { encoding: "utf8" });
  assert.equal(check.status, 0, "REGISTER_MODULE не парсится: " + String(check.stderr ?? "").slice(0, 300));

  // Приёмник колбэков телефона: служебные ветки резюме чата и портрета
  // пользователя пишут в conversations.summary / users.portrait.
  assert.match(INGEST_MODULE, /input\.kind === "summary"/, "ветка резюме чата в phoneIngest");
  assert.match(INGEST_MODULE, /input\.kind === "portrait"/, "ветка портрета пользователя в phoneIngest");
  assert.match(INGEST_MODULE, /summary: text\("summary"\)/, "колонка summary объявлена");
  assert.match(INGEST_MODULE, /portrait: text\("portrait"\)/, "колонка portrait объявлена");
  const ingestPath = path.join(modDir, "ingest.mjs");
  writeFileSync(ingestPath, INGEST_MODULE);
  const ingestCheck = spawnSync(process.execPath, ["--check", ingestPath], { encoding: "utf8" });
  assert.equal(ingestCheck.status, 0, "INGEST_MODULE не парсится: " + String(ingestCheck.stderr ?? "").slice(0, 300));
} finally {
  rmSync(modDir, { recursive: true, force: true });
}

console.log("OK:", AGENT_VERSION, "— run.sh, boot-скрипт, стражи и installScripts согласованы");
