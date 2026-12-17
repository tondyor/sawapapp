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
  upsertGuardBlock,
  GUARD_MARKER,
  installScripts,
  parseAgentVersion,
  REGISTER_MODULE,
  INGEST_MODULE,
} from "./agent.mjs";

const run = supervisorScript(8787);
assert.match(run, /termux-wake-lock/, "run.sh обязан брать wake-lock");
assert.match(run, /while true/, "run.sh — цикл супервизора");
assert.match(run, /SAWAP-SUPERVISOR: 3/, "маркер версии супервизора");
assert.match(run, /agent\.prev\.mjs/, "откат на предыдущую версию");
assert.match(run, /127\.0\.0\.1:\$SAWAP_PORT/, "чужой cloudflared не трогаем");
// v3: единственность надзора и лечение зависшего агента.
assert.match(run, /\.run\.lock/, "lock-каталог супервизора (единственность)");
assert.match(run, /kill_other_supervisors/, "чужие супервизоры гасятся (нет войны rc=137)");
assert.match(run, /agent_running\(\)/, "цикл стартует агента только если его нет");
assert.match(run, /SAWAP_ADOPT/, "режим adopt: живой агент принимается без убийства");
assert.match(run, /health_ok/, "контроль зависшего агента по /health");
assert.match(run, /127\.0\.0\.1:\$SAWAP_PORT\/health/, "health-проба бьёт в локальный порт агента");

const boot = bootScript();
assert.match(boot, /termux-wake-lock/, "boot-скрипт берёт wake-lock");
assert.match(boot, /exec "\$HOME\/\.sawap\/run\.sh"/, "boot-скрипт запускает супервизор");

const guard = bashrcGuard();
assert.match(guard, /# SAWAP: agent auto-start v3/, "маркер версии стража");
assert.match(guard, /sup_alive/, "проверка живого супервизора по lock");
assert.match(guard, /\/proc\/\$SUP_PID\/cmdline/, "держатель lock проверяется по /proc");
assert.match(guard, /termux-wake-lock/, "страж берёт wake-lock");
assert.match(guard, /\.sawap\/run\.sh/, "страж запускает супервизор");
assert.match(guard, /chmod \+x/, "страж чинит бит исполнения run.sh");
assert.doesNotMatch(guard, /nohup node/, "запуск агента без супервизора запрещён");
assert.doesNotMatch(guard, /pgrep/, "pgrep не используется (ненадёжен в Termux)");

// Замена блока стража: старый блок вырезается целиком (включая вложенные if/fi),
// чужой контент до и после блока сохраняется, повтор не дублирует.
const OLD_BASHRC_GUARD = [
  "# SAWAP: agent auto-start",
  'if ! pgrep -f "sawap/agent.mjs" >/dev/null 2>&1; then',
  '  nohup "$HOME/.sawap/run.sh" >/dev/null 2>&1 &',
  "fi",
].join("\n");
const OLD_PROFILE_GUARD = [
  "# SAWAP: agent auto-start",
  'if ! pgrep -f "sawap/agent.mjs" >/dev/null 2>&1; then',
  "  termux-wake-lock >/dev/null 2>&1 || true",
  '  if [ -x "$HOME/.sawap/run.sh" ]; then',
  '    nohup "$HOME/.sawap/run.sh" >/dev/null 2>&1 &',
  "  else",
  '    nohup node "$HOME/.sawap/agent.mjs" >>"$HOME/.sawap/agent.log" 2>&1 &',
  "  fi",
  "fi",
].join("\n");
const freshGuard = bashrcGuard();

{
  const replaced = upsertGuardBlock("export PS1='$ '\n" + OLD_BASHRC_GUARD + "\n", freshGuard);
  assert.equal(replaced.match(new RegExp(GUARD_MARKER.replace(/[/\\]/g, "\\$&"), "g")).length, 1, "старый страж .bashrc заменён, не задублирован");
  assert.ok(replaced.startsWith("export PS1='$ '\n"), "чужой контент до блока сохранён");
  assert.doesNotMatch(replaced, /pgrep/, "старый страж .bashrc вырезан целиком");
  assert.ok(replaced.trimEnd().endsWith("fi"), "новый блок закрыт");
}
{
  const replaced = upsertGuardBlock("export FOO=1\n" + OLD_PROFILE_GUARD + "\nexport BAR=2\n", freshGuard);
  assert.equal(replaced.match(/# SAWAP: agent auto-start/g).length, 1, "старый страж .bash_profile (двойной if) заменён целиком");
  assert.ok(replaced.includes("export FOO=1") && replaced.includes("export BAR=2"), "чужой контент вокруг блока сохранён");
  assert.doesNotMatch(replaced, /nohup node/, "фолбэк запуска без супервизора удалён");
  assert.equal((replaced.match(/\bfi\b/g) || []).length, (freshGuard.match(/\bfi\b/g) || []).length, "не осталось висячих fi от старого блока");
}
{
  const appended = upsertGuardBlock("export PS1='$ '\n", freshGuard);
  assert.ok(appended.startsWith("export PS1='$ '\n"), "добавление в файл без стража");
  assert.equal(appended.match(/# SAWAP: agent auto-start/g).length, 1, "страж добавлен один раз");
  assert.equal(upsertGuardBlock(appended, freshGuard), appended, "повторный upsert идемпотентен");
}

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
// Живучесть: агент не умирает на обновлении без супервизора и сам чинит надзор.
assert.match(src, /startSupervisorWatchdog/, "watchdog супервизора запускается");
assert.match(src, /supervisorLockAlive/, "живой надзор проверяется по lock-файлу");
assert.match(src, /SAWAP_ADOPT/, "adopt-режим: агент принимается живым");
assert.match(src, /spawnSupervisor\(\{ adopt: false, why: "update" \}\)/, "обновление без супервизора — замена без собственного exit");
assert.match(src, /requestRestart\(\);/, "отложенный перезапуск идёт через requestRestart");
assert.match(src, /if \(fails < 2\) return;/, "туннель гасится только после двух подряд сбоев");
assert.match(src, /termux-wake-lock/, "агент берёт собственный wake-lock");
// Туннель без «мёртвых окон»: замена поднимается параллельно, старый гасится
// после регистрации нового адреса.
assert.match(src, /startLocaltunnel\(\{ refresh: true \}\)/, "health-watch поднимает замену, а не убивает туннель");
assert.match(src, /if \(ltProc && !refresh\) return/, "без refresh живой туннель не пересоздаётся");
assert.match(src, /old\.kill\("SIGKILL"\)/, "старый туннель гасится после регистрации нового");
assert.doesNotMatch(src, /— через 30 с/, "30-секундная пауза без туннеля удалена");
assert.match(src, /startLocaltunnel\(\)\.catch\(\(\) => \{\}\), 5000\)/, "рестарт умершего туннеля через 5 с");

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
