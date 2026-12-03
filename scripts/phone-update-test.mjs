// Тесты логики самообновления телефонного агента.
// Запуск: npm run test:phone  (node scripts/phone-update-test.mjs)
// Чистый node:assert, без фреймворка и без сети.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  AGENT_VERSION,
  agentUrlForSha,
  applyAgentUpdate,
  authorizeRequest,
  bootScript,
  compareAgentVersions,
  handleUpdateCommand,
  installScripts,
  maybeApplyRelease,
  parseAgentVersion,
  supervisorScript,
} from "../phone/agent.mjs";
import { detectRelease } from "../scripts/phone-release.mjs";

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function tmpDir() {
  return mkdtempSync(path.join(tmpdir(), "sawap-phone-"));
}

const CURRENT_SRC = 'export const AGENT_VERSION = "sawap-agent-v4";\n';
const NEW_SRC = 'export const AGENT_VERSION = "sawap-agent-v6";\n';
const BROKEN_SRC = "export const AGENT_VERSION = 'sawap-agent-v6';;\nfunction (\n";

function fakeFetch(content) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    return { ok: true, text: async () => content };
  };
  impl.calls = calls;
  return impl;
}

// --- разбор и сравнение версий ---

test("parseAgentVersion достаёт версию из исходника агента", () => {
  assert.equal(parseAgentVersion('const AGENT_VERSION = "sawap-agent-v5";'), "sawap-agent-v5");
  assert.equal(parseAgentVersion('export const AGENT_VERSION = "sawap-agent-v12";'), "sawap-agent-v12");
});

test("parseAgentVersion возвращает null для мусора", () => {
  assert.equal(parseAgentVersion("const x = 1;"), null);
  assert.equal(parseAgentVersion(""), null);
});

test("compareAgentVersions сравнивает по числовому суффиксу", () => {
  assert.equal(compareAgentVersions("sawap-agent-v4", "sawap-agent-v5"), -1);
  assert.equal(compareAgentVersions("sawap-agent-v5", "sawap-agent-v4"), 1);
  assert.equal(compareAgentVersions("sawap-agent-v5", "sawap-agent-v5"), 0);
  assert.equal(compareAgentVersions("sawap-agent-v9", "sawap-agent-v10"), -1);
});

test("agentUrlForSha собирает URL по SHA коммита, а не по ветке main", () => {
  const url = agentUrlForSha("abc1234");
  assert.ok(url.includes("/abc1234/phone/agent.mjs"), url);
  assert.ok(!url.includes("/main/"), url);
});

// --- тексты служебных скриптов ---

test("supervisorScript содержит бесконечный цикл, запуск агента и откат", () => {
  const src = supervisorScript();
  assert.ok(src.includes("while true"), src);
  assert.ok(src.includes("agent.mjs"), src);
  assert.ok(src.includes("agent.prev.mjs"), src);
  assert.ok(src.includes("agent.failed"), src);
});

test("bootScript запускает супервизор", () => {
  assert.ok(bootScript().includes("run.sh"), bootScript());
});

// --- обновление файла агента ---

test("applyAgentUpdate: та же версия — no_change, файл не тронут", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v4",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl: fakeFetch(NEW_SRC),
    });
    assert.equal(res.status, "no_change");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
    assert.ok(!existsSync(path.join(dir, "agent.prev.mjs")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: версия ниже текущей — downgrade", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, NEW_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v4",
      currentVersion: "sawap-agent-v6",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl: fakeFetch(CURRENT_SRC),
    });
    assert.equal(res.status, "downgrade");
    assert.equal(readFileSync(agentPath, "utf8"), NEW_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: заблокированная версия — blocked, файл не тронут", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      blockedVersions: ["sawap-agent-v6"],
      fetchImpl: fakeFetch(NEW_SRC),
    });
    assert.equal(res.status, "blocked");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: версия в файле agent.failed тоже блокируется", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    const failedPath = path.join(dir, "agent.failed");
    writeFileSync(agentPath, CURRENT_SRC);
    writeFileSync(failedPath, "sawap-agent-v6\n");
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath,
      fetchImpl: fakeFetch(NEW_SRC),
    });
    assert.equal(res.status, "blocked");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: скачанный файл с чужой версией — rejected_invalid", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl: fakeFetch(NEW_SRC.replace("v6", "v7")),
    });
    assert.equal(res.status, "rejected_invalid");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
    assert.ok(!existsSync(path.join(dir, "agent.prev.mjs")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: битый JS — rejected_invalid (настоящий node --check)", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl: fakeFetch(BROKEN_SRC),
    });
    assert.equal(res.status, "rejected_invalid");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: валидная новая версия — applied, файл заменён, старый в agent.prev.mjs", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const fetchImpl = fakeFetch(NEW_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl,
    });
    assert.equal(res.status, "applied");
    assert.equal(readFileSync(agentPath, "utf8"), NEW_SRC);
    assert.equal(readFileSync(path.join(dir, "agent.prev.mjs"), "utf8"), CURRENT_SRC);
    assert.ok(fetchImpl.calls[0].includes("/abc1234/phone/agent.mjs"), fetchImpl.calls[0]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: битый sha отвергается до скачивания", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const fetchImpl = fakeFetch(NEW_SRC);
    const res = await applyAgentUpdate({
      sha: "не-sha",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl,
    });
    assert.equal(res.status, "rejected_invalid");
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyAgentUpdate: сетевая ошибка — error, файл не тронут", async () => {
  const dir = tmpDir();
  try {
    const agentPath = path.join(dir, "agent.mjs");
    writeFileSync(agentPath, CURRENT_SRC);
    const res = await applyAgentUpdate({
      sha: "abc1234",
      version: "sawap-agent-v6",
      currentVersion: "sawap-agent-v4",
      agentPath,
      failedPath: path.join(dir, "agent.failed"),
      fetchImpl: async () => {
        throw new Error("сеть недоступна");
      },
    });
    assert.equal(res.status, "error");
    assert.equal(readFileSync(agentPath, "utf8"), CURRENT_SRC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AGENT_VERSION агента соответствует формату", () => {
  assert.match(AGENT_VERSION, /^sawap-agent-v\d+$/);
});

// --- аутентификация команд сервера ---

test("authorizeRequest принимает и cfg.key, и cfg.manageToken", () => {
  const cfgLike = { key: "BOT_TOKEN", manageToken: "PLATFORM_TOKEN" };
  assert.equal(authorizeRequest({ "x-sawap-key": "BOT_TOKEN" }, cfgLike), true);
  assert.equal(authorizeRequest({ "x-sawap-key": "PLATFORM_TOKEN" }, cfgLike), true);
  assert.equal(authorizeRequest({ "x-swap-key": "BOT_TOKEN" }, cfgLike), true);
});

test("authorizeRequest отклоняет чужой и пустой ключ", () => {
  const cfgLike = { key: "BOT_TOKEN", manageToken: "PLATFORM_TOKEN" };
  assert.equal(authorizeRequest({ "x-sawap-key": "ЧУЖОЙ" }, cfgLike), false);
  assert.equal(authorizeRequest({}, cfgLike), false);
});

// --- команда обновления ---

function updateDeps(over = {}) {
  const calls = { apply: [], restart: 0, defer: 0 };
  const deps = {
    calls,
    currentVersion: "sawap-agent-v4",
    agentPath: "unused",
    failedPath: "unused",
    apply: async (args) => {
      calls.apply.push(args);
      return { status: "applied" };
    },
    isBusy: () => false,
    requestRestart: () => {
      calls.restart += 1;
    },
    deferRestart: () => {
      calls.defer += 1;
    },
    ...over,
  };
  return deps;
}

test("handleUpdateCommand: битый sha отвергается, перезапуск не запрашивается", async () => {
  const deps = updateDeps();
  const res = await handleUpdateCommand({ sha: "не-sha", version: "sawap-agent-v5" }, deps);
  assert.equal(res.status, "rejected_invalid");
  assert.equal(deps.calls.apply.length, 0);
  assert.equal(deps.calls.restart, 0);
});

test("handleUpdateCommand: успешное обновление просит перезапуск", async () => {
  const deps = updateDeps();
  const res = await handleUpdateCommand({ sha: "abc1234", version: "sawap-agent-v5" }, deps);
  assert.equal(res.status, "applied");
  assert.equal(deps.calls.apply.length, 1);
  assert.equal(deps.calls.apply[0].sha, "abc1234");
  assert.equal(deps.calls.apply[0].version, "sawap-agent-v5");
  assert.equal(deps.calls.restart, 1);
  assert.equal(deps.calls.defer, 0);
});

test("handleUpdateCommand: во время генерации перезапуск откладывается", async () => {
  const deps = updateDeps({ isBusy: () => true });
  const res = await handleUpdateCommand({ sha: "abc1234", version: "sawap-agent-v5" }, deps);
  assert.equal(res.status, "applied");
  assert.equal(res.deferred, true);
  assert.equal(deps.calls.restart, 0);
  assert.equal(deps.calls.defer, 1);
});

test("handleUpdateCommand: без изменений перезапуск не запрашивается", async () => {
  const deps = updateDeps({ apply: async () => ({ status: "no_change" }) });
  const res = await handleUpdateCommand({ sha: "abc1234", version: "sawap-agent-v5" }, deps);
  assert.equal(res.status, "no_change");
  assert.equal(deps.calls.restart, 0);
});

test("handleUpdateCommand: отвергнутая версия попадает в agent.failed", async () => {
  const dir = tmpDir();
  try {
    const failedPath = path.join(dir, "agent.failed");
    const deps = updateDeps({
      apply: async () => ({ status: "rejected_invalid", detail: "syntax" }),
      failedPath,
    });
    const res = await handleUpdateCommand({ sha: "abc1234", version: "sawap-agent-v6" }, deps);
    assert.equal(res.status, "rejected_invalid");
    assert.ok(readFileSync(failedPath, "utf8").includes("sawap-agent-v6"), "версия не записана");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handleUpdateCommand: сетевая ошибка НЕ блокирует версию", async () => {
  const dir = tmpDir();
  try {
    const failedPath = path.join(dir, "agent.failed");
    const deps = updateDeps({ apply: async () => ({ status: "error", detail: "http_500" }), failedPath });
    const res = await handleUpdateCommand({ sha: "abc1234", version: "sawap-agent-v6" }, deps);
    assert.equal(res.status, "error");
    assert.ok(!existsSync(failedPath), "файл agent.failed не должен создаваться");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- подхват релиза из heartbeat-ответа ---

test("maybeApplyRelease: релиз новее текущей версии применяется", async () => {
  const deps = updateDeps();
  const res = await maybeApplyRelease({ sha: "abc1234", version: "sawap-agent-v5" }, deps);
  assert.equal(res.status, "applied");
  assert.equal(deps.calls.apply.length, 1);
  assert.equal(deps.calls.apply[0].version, "sawap-agent-v5");
});

test("maybeApplyRelease: релиз той же или старой версии игнорируется", async () => {
  const deps = updateDeps();
  const same = await maybeApplyRelease({ sha: "abc1234", version: "sawap-agent-v4" }, deps);
  const older = await maybeApplyRelease({ sha: "abc1234", version: "sawap-agent-v3" }, deps);
  const empty = await maybeApplyRelease({}, deps);
  assert.equal(same.status, "none");
  assert.equal(older.status, "none");
  assert.equal(empty.status, "none");
  assert.equal(deps.calls.apply.length, 0);
});

// --- установка служебных скриптов ---

test("installScripts создаёт супервизор и boot-скрипт с точным содержимым", () => {
  const home = tmpDir();
  try {
    const res = installScripts(home);
    assert.equal(readFileSync(res.run, "utf8"), supervisorScript());
    assert.equal(readFileSync(res.boot, "utf8"), bootScript());
    assert.ok(res.run.endsWith(path.join(".sawap", "run.sh")), res.run);
    assert.ok(res.boot.endsWith(path.join(".termux", "boot", "sawap.sh")), res.boot);
    const leftovers = existsSync(path.join(home, ".sawap", "run.sh.tmp"));
    assert.equal(leftovers, false);
  } finally {
    rmSync(dirOf(home), { recursive: true, force: true });
  }
});

function dirOf(p) {
  return p;
}

// --- детект релиза по исходникам агента (до/после пуша) ---

const SRC_V4 = 'export const AGENT_VERSION = "sawap-agent-v4";\n';
const SRC_V5 = 'export const AGENT_VERSION = "sawap-agent-v5";\n';
const SRC_V3 = 'export const AGENT_VERSION = "sawap-agent-v3";\n';

test("detectRelease: версия изменилась — релиз", () => {
  const r = detectRelease(SRC_V4, SRC_V5);
  assert.equal(r.changed, true);
  assert.equal(r.version, "sawap-agent-v5");
});

test("detectRelease: версия та же — не релиз", () => {
  const r = detectRelease(SRC_V5, SRC_V5);
  assert.equal(r.changed, false);
});

test("detectRelease: версия после пуша старее — не релиз (даунгрейд)", () => {
  const r = detectRelease(SRC_V5, SRC_V3);
  assert.equal(r.changed, false);
  assert.equal(r.reason, "downgrade");
});

test("detectRelease: before недоступен (первый релиз) — релиз", () => {
  const r = detectRelease(null, SRC_V5);
  assert.equal(r.changed, true);
  assert.equal(r.version, "sawap-agent-v5");
});

test("detectRelease: после пуша файла агента нет — не релиз", () => {
  const r = detectRelease(SRC_V4, null);
  assert.equal(r.changed, false);
  assert.equal(r.reason, "no_agent_file");
});

// --- прогон ---

let failed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log("ok   -", t.name);
  } catch (e) {
    failed += 1;
    console.error("FAIL -", t.name);
    console.error("       ", String(e?.message ?? e).split("\n").slice(0, 6).join("\n        "));
  }
}
if (failed) {
  console.error(`\n${failed} из ${tests.length} тестов упали`);
  process.exit(1);
}
console.log(`\nВсе ${tests.length} тестов прошли`);
