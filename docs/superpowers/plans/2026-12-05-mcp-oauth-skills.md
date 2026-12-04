# MCP GitHub/Gmail: OAuth, шифрование токенов, настройки — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Пользователи подключают GitHub и Gmail через OAuth; агенты работают с ними через MCP-клиент на телефоне; токены шифруются AES-256-GCM в SQLite; в настройках Mini App — раздел сервисов и пустой раздел скиллов.

**Architecture:** Сервер (изолят) делает OAuth-обмен и хранит только шифротокены (`user_oauth`); access-токены едут в задании на телефон (`payload.mcp`); телефон v14 говорит Streamable HTTP JSON-RPC с официальными MCP-серверами. Возврат OAuth-кода — через `t.me/<bot>?startapp=cb_<payload>` (Mini App запускается с initData).

**Tech Stack:** React 19 + Vite (фронт), tgcloud isolate ESM без npm-зависимостей (сервер/телефон), Node `crypto.webcrypto` в тестах, jsdom уже в devDeps.

**Spec:** `docs/superpowers/specs/2026-12-05-mcp-oauth-skills-design.md` — план аргументируется от него, исполняющие читают оба. Правка владельца поверх спеки: раздел «Скиллы» выпускается **пустым** (без реестра и инъекций в промпт — позже).

## Global Constraints

- Секреты только в `.env`; агенту запрещено редактировать `.env` (только читать через `scripts/deploy.mjs`). `secrets.js` генерируется при деплое и удаляется.
- Серверные модули и телефон — **без npm-зависимостей**; файлы ESM.
- Платформа проверяет initData до вызова любого эндпоинта; публичных колбэков нет.
- Токены никогда: в `settings`, в ответах эндпоинтов, в логах, в бандле фронтенда, на диске телефона. Refresh-токены не покидают сервер.
- `settings` принимает только не-секретные ключи (whitelist в `adminSetSetting` не расширяем секретами).
- Каждое прод-изменение: деплой/миграция → commit → push `origin/main`. Bump `AGENT_VERSION` в `phone/agent.mjs` = релиз телефона (проверять `gh run list --workflow phone-release.yml`).
- Перед деплоем: `esbuild`-парсинг изменённых серверных файлов, `npm run test:phone` (51), `npm run test:tools` (35) — не ломать существующие.
- Деплой без ключей OAuth не должен падать: REQUIRED в `scripts/deploy.mjs` остаётся `["BOT_TOKEN"]`, новые ключи экспортируются пустыми строками, OAuth-фичи при отсутствии ключей честно отвечают «не настроено».
- MINIAPP_URL = `https://app8872967138.tgcloud.ai/` (redirect_uri, регистрируется владельцем точно в таком виде).
- Скоупы: GitHub App права Contents RW / Issues RW / Pull requests R / Metadata R / Email addresses R (задаются при создании App, в коде scope не передаётся); Google `https://www.googleapis.com/auth/gmail.readonly`, `gmail.compose`, `gmail.send`.
- Вопросы владельцу — на русском.

## Review Focus

1. **Шифротекст, скопированный в чужую строку/сервис** — `decryptField` обязан бросать (AAD `${tg}|${service}|${field}`); тест в Task 2.
2. **Просроченный/повторный state** — `consumePending` возвращает null после TTL 10 мин и повторного использования; тесты в Task 4.
3. **Чужой initData при чужом state** — tg-мэтчинг в `consumePending`; тест в Task 4.
4. **Токен в логах** — `log()` телефона режет `gho_/ghp_/ghu_/ghs_/ghr_/ya29.`-подобные последовательности и `Authorization:`; тест в Task 9. Сервер не логирует токены (код-ревью Task 5).
5. **Телефон офлайн/ошибка MCP-сервера** — ход финиширует честной ошибкой инструмента, стрим не падает; тест в Task 9 (mock 500).

---

### Task 1: Схема БД — `user_oauth` и `oauth_pending`

**Files:**
- Modify: `tgcloud/schema.js` (добавить таблицы в конец файла)

**Interfaces:**
- Produces: `user_oauth` (поля: `tgId int`, `service text`, `enc json`, `scope text`, `accountLabel text`, `status text` default 'ok', `expiresAt int timestamp_ms`, `createdAt/updatedAt`), `oauth_pending` (`state text primarykey`, `tgId int`, `service text`, `createdAt timestamp_ms`). Названия колонок в camelCase DSL, как в остальной схеме. `user_oauth`: `UNIQUE(tg_id, service)` через `unique` на паре (DSL: `index` с `unique: true` или `uniqueIndex` — как принято в DSL платформы, см. доки `sdk/db`).

- [ ] **Step 1:** Добавить обе таблицы в `tgcloud/schema.js` с комментарием «шифрованные токены OAuth-сервисов; открытым текстом токены нигде не хранятся».
- [ ] **Step 2:** Миграция (токен из `.env` не печатать):
  ```powershell
  $env:TGCLOUD_TOKEN = ((Get-Content .env) | Where-Object { $_ -match '^TGCLOUD_TOKEN=' }) -replace '^TGCLOUD_TOKEN=',''; npx tgcloud migrate --local --yes
  ```
  Expected: применение без ошибок, дифф = 2 новые таблицы.
- [ ] **Step 3:** Commit: `feat: схема user_oauth + oauth_pending (шифрованные токены OAuth)`.

### Task 2: `tgcloud/lib/crypto.js` — AES-256-GCM + HMAC-state (TDD)

**Files:**
- Create: `tgcloud/lib/crypto.js`
- Test: `scripts/server-crypto-test.mjs`
- Modify: `package.json` (скрипт `"test:server": "node scripts/server-crypto-test.mjs"`)

**Interfaces:**
- Produces:
  ```js
  export async function deriveKeys(encKeyB64)          // 32B base64 → { aesKey, hmacKey } (HKDF, info "sawap-oauth-v1:aes" / "sawap-oauth-v1:hmac")
  export async function encryptField(keys, aad, plaintext) // → { iv, ct } (base64; IV 12B случайный)
  export async function decryptField(keys, aad, box)       // → string; бросает при чужом AAD/ключе/битом IV
  export async function signState(keys, payload)           // payload {tg, service, nonce, ts} → "<b64payload>.<b64sig>" (HMAC-SHA256 по каноническому JSON)
  export async function verifyState(keys, signed, maxAgeMs = 600000) // → payload | null (битая подпись, чужой ключ, просрочка)
  export function base64urlEncode(str) / base64urlDecode(s) // без Buffer/btoa — таблица символов
  ```
- AAD-формат обязан быть единым: `buildAad(tgId, service, field)` = `${tgId}|${service}|${field}` (экспортировать).

- [ ] **Step 1:** failing tests: roundtrip encrypt→decrypt; чужой AAD → throw; чужой ключ → throw; повторный encrypt даёт другой IV; verifyState: валид → payload, подделанное тело → null, просрочка (maxAgeMs=1, sleep 5ms) → null, подпись от другого ключа → null.
- [ ] **Step 2:** `npm run test:server` → FAIL (модуля нет).
- [ ] **Step 3:** Реализовать через `globalThis.crypto.subtle` (в Node ≥19 и в изоляте webcrypto глобален; если в изоляте отсутствует — живой пробник Task 10 покажет, fallback не пишем без факта).
- [ ] **Step 4:** `npm run test:server` → PASS (все cases).
- [ ] **Step 5:** Commit: `feat: AES-256-GCM крипто-модуль с AAD-привязкой и HMAC-state`.

### Task 3: `tgcloud/lib/oauth.js` — чистые HTTP-функции провайдеров (TDD)

**Files:**
- Create: `tgcloud/lib/oauth.js` (без импорта sdk — чистая, вся сеть через `deps.fetch`, по умолчанию globalThis.fetch)
- Test: `scripts/server-oauth-test.mjs` (добавить в `test:server`)

**Interfaces:**
- Produces:
  ```js
  export const MINIAPP_URL = "https://app8872967138.tgcloud.ai/";
  export const MCP_SERVERS = { github: "https://api.githubcopilot.com/mcp/", gmail: "https://gmailmcp.googleapis.com/mcp/v1" };
  export function buildAuthorizeUrl(service, { clientId, redirectUri, state }) // github: github.com/login/oauth/authorize; google: accounts.google.com/o/oauth2/v2/auth + scope(3) + access_type=offline + prompt=consent
  export async function exchangeCode(deps, service, { code, clientId, clientSecret, redirectUri }) // → { accessToken, refreshToken, expiresIn, scope }; github POST .../access_token Accept: application/json
  export async function refreshTokens(deps, service, { refreshToken, clientId, clientSecret }) // github grant_type=refresh_token; google grant_type=refresh_token
  export async function revokeToken(deps, service, { token, clientId, clientSecret }) // github DELETE /applications/{client_id}/token (Basic); google POST oauth2.googleapis.com/revoke
  export async function fetchAccountLabel(deps, service, accessToken) // github GET /user → login; google GET oauth2/v3/userinfo → email
  export async function fetchInstallations(deps, accessToken) // github GET /user/installations → [{ id, accountLogin }] ; для gmail → []
  ```
- Все функции при не-2xx бросают `Error` с текстом `HTTP <code>` БЕЗ тела ответа (тело может содержать токены).

- [ ] **Step 1:** failing tests c mock-`deps.fetch`: точный URL/метод/заголовки каждого вызова (github exchange посылает `Accept: application/json`), парсинг успешных ответов, HTTP 401 → throw `HTTP 401`, `fetchInstallations` для gmail → `[]`.
- [ ] **Step 2:** запуск → FAIL. **Step 3:** реализация. **Step 4:** PASS. **Step 5:** Commit: `feat: oauth-клиент провайдеров github/google (чистые функции, deps.fetch)`.

### Task 4: `tgcloud/lib/oauthStore.js` — state и шифрованное хранение (TDD)

**Files:**
- Create: `tgcloud/lib/oauthStore.js` (импортирует sdk/db + schema + crypto + oauth)
- Test: `scripts/server-oauth-test.mjs` (секция store; db замокан: инъекция `dbLike` через параметр `deps`)

**Interfaces:**
- Consumes: `deriveKeys/encryptField/decryptField/signState/verifyState` (Task 2), `exchangeCode/fetchAccountLabel/fetchInstallations` (Task 3).
- Produces:
  ```js
  export function buildAad(tgId, service, field)
  export async function createPending(deps, { tgId, service })   // state=nonce(16 hex)+ts; → { state, signed }
  export async function consumePending(deps, { payload, initDataTgId, service }) // payload = сырой startapp-значение ("cb_" снят на фронте); внутри: base64url-decode → split по первому "|" → (signed, code); → { tgId, code } | null (HMAC, TTL 10 мин, consumed (state-строка удаляется), initDataTgId === payload.tg, payload.service === service)
  export async function saveTokens(deps, { tgId, service, bundle, scope, accountLabel }) // encrypt access/refresh с AAD, upsert user_oauth, expiresAt = now + expiresIn*1000
  export async function loadEntry(deps, { tgId, service })        // → { status, accountLabel, scope, expiresAt, installed? } — БЕЗ расшифровки
  export async function deleteEntry(deps, { tgId, service })
  export async function mcpTokensForTask(deps, { tgId })          // → { github?: accessToken, gmail?: accessToken } ; refresh при expiresAt < now+60s; invalid_grant → status 'needs_reauth', сервис пропущен
  ```
- `deps = { db, keys, fetch }` — инъекция для тестов; в эндпоинтах собирается из sdk + secrets.

- [ ] **Step 1:** failing tests (in-memory фейк `db` — map по таблицам): createPending→consumePending OK; повторный consume → null; чужой initDataTgId → null; чужой service → null; TTL → null; saveTokens→mcpTokensForTask отдаёт расшифрованный access; просроченный access → refresh вызван (считать вызовы mock-fetch), обновлён в БД, новый access отдан; refresh с invalid_grant → сервис отсутствует в результате, status='needs_reauth'. (`buildAad` импортируется из crypto.js — здесь не определяется.)
- [ ] **Step 2:** FAIL. **Step 3:** реализация. **Step 4:** PASS (`npm run test:server`). **Step 5:** Commit: `feat: oauthStore — одноразовый state, шифрованные токены, авто-refresh`.

### Task 5: Эндпоинты + подключение к chain.js

**Files:**
- Create: `tgcloud/endpoints/mcpStatus.js`, `oauthStart.js`, `oauthCallback.js`, `oauthDisconnect.js`
- Modify: `tgcloud/lib/agent/chain.js` (chatTask — добавить `mcp` в payload)

**Interfaces:**
- Consumes: oauthStore (Task 4), oauth (Task 3), secrets (`GITHUB_CLIENT_ID/SECRET`, `GOOGLE_CLIENT_ID/SECRET`, `OAUTH_ENC_KEY`).
- Produces (контракты для фронтенда):
  - `mcpStatus` → `{ services: { github: { connected, status, accountLabel, scope, installed, installUrl }, gmail: {...} }, configured: bool }` (`installed` только github: connected ? fetchInstallations.length>0 : null; ошибка сети → `installed: null`; `installUrl` = `https://github.com/apps/<GITHUB_APP_SLUG>/installations/new`, только если slug задан).
  - `oauthStart {service}` → `{ url }`; ключей нет → `{ error: "not_configured" }`.
  - `oauthCallback {payload}` → `{ ok: true, service, accountLabel } | { error: "invalid_state" | "not_configured" | "exchange_failed" }`; внутри consumePending (decode+split+HMAC+TTL+tg-match) → `exchangeCode` → `fetchAccountLabel` + `saveTokens`.
  - `oauthDisconnect {service}` → deleteEntry + revokeToken (best-effort, ошибка revoke игнорируется) → `{ ok: true }`.
  - chain payload: `...(mcp && Object.keys(mcp).length ? { mcp } : {})`; ошибки расшифровки не роняют ход — сервис просто пропускается.
- Все эндпоинты — по шаблону `userTools.js` (ensureUser(ctx.initData.user)); токены в консоль не логируются.

- [ ] **Step 1:** Реализовать 4 эндпоинта (тонкие: валидация service ∈ {github,gmail}, вызовы oauthStore).
- [ ] **Step 2:** chain.js: в `chatTask` после prefs — `const mcp = await mcpTokensForTask(depsFromSecrets, { tgId: ctx.turn.tgId })` (try/catch вокруг — сбой OAuth не должен ломать ход).
- [ ] **Step 3:** Проверка сборки: `npx esbuild tgcloud/endpoints/oauthCallback.js --bundle --platform=neutral --outfile=nul` (и для остальных) → без ошибок; `npm run test:server` → PASS.
- [ ] **Step 4:** Commit: `feat: эндпоинты oauth/mcpStatus + mcp-токены в задании телефона`.

### Task 6: Секреты деплоя

**Files:**
- Modify: `scripts/deploy.mjs:22-23` (EXPORTS)

- [ ] **Step 1:** `const EXPORTS = ["BOT_TOKEN", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GITHUB_APP_SLUG", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "OAUTH_ENC_KEY"];` REQUIRED не менять. Комментарий: ключи OAuth опциональны на этапе до подключения владельцем (slug — не секрет, но приходит от владельца).
- [ ] **Step 2:** `npm run secrets:gen` → сгенерированный файл содержит все 6 экспортов (пустые — пустыми строками); файл удалить после проверки.
- [ ] **Step 3:** Commit: `feat: секреты OAuth (github/google/enc-key) в deploy.mjs`.

### Task 7: `src/lib/oauthCb.js` — мостовая логика колбэка (TDD)

**Files:**
- Create: `src/lib/oauthCb.js`
- Test: `scripts/oauth-cb-test.mjs`; `package.json` → `"test:web": "node scripts/oauth-cb-test.mjs"`

**Interfaces:**
- Produces:
  ```js
  export const BOT_USERNAME = "SET_BY_OWNER"; // владелец присылает username бота при настройке; до этого bridge показывает ошибку
  export function parseCallbackParams(search)        // "?code=..&state=.." → { code, state } | null
  export function buildBridgePayload(signed, code)   // → "cb_" + base64url(`${signed}|${code}`) — разделитель | внутри base64url-тела
  export function buildTmeUrl(startapp)              // → `https://t.me/${BOT_USERNAME}?startapp=${startapp}`
  export function parseBridgePayload(startappValue)  // "cb_<b64>" → { signed, code } | null (для валидации на фронте и симметрии тестов)
  ```
- base64url — своя реализация без Buffer/btoa (в файле Task 2 экспортированы base64url-хелперы — переиспользовать логику, продублировать компактно во фронтовом файле, т.к. серверный файл не импортируется в бандл).

- [ ] **Step 1:** failing tests: parse/build симметричны (code с спецсимволами `/`, `+`), parse на мусоре → null, BOT_USERNAME-заглушка → buildTmeUrl возвращает корректный URL.
- [ ] **Step 2:** FAIL. **Step 3:** реализация. **Step 4:** PASS. **Step 5:** Commit: `feat: мостовая логика OAuth-колбэка (startapp payload)`.

### Task 8: Мост колбэка в UI — `OauthBridge.jsx` + App.jsx

**Files:**
- Create: `src/components/OauthBridge.jsx`
- Modify: `src/App.jsx` (mount-эффект + условный рендер), `src/lib/api.js` (4 функции: `fetchMcpStatus`, `oauthStart`, `oauthCallback`, `oauthDisconnect` — callEndpoint), `src/styles.css` (стили `.oauth-bridge*`)

**Interfaces:**
- Consumes: `parseCallbackParams/buildBridgePayload/buildTmeUrl/parseBridgePayload` (Task 7), `oauthCallback` (api.js).
- Produces: `OauthBridge({ mode, code, state, startParam })`; два режима:
  - `browser` (code+state в URL): useEffect → `location.replace(buildTmeUrl(buildBridgePayload(state, code)))`; UI: «Завершаем авторизацию…» + кнопка «Открыть SAWAP в Telegram» (тот же URL) + текст ошибки, если BOT_USERNAME не настроен.
  - `telegram` (start_param начинается с `cb_`): после initTelegram → валидация `parseBridgePayload` → `oauthCallback({ payload: startParam.slice(3) })` (сырое значение, сервер парсит сам) → «GitHub подключён» / «Gmail подключён» / человеческий текст ошибки → кнопка «Открыть SAWAP» = `location.replace(MINIAPP_URL без query)`.
- App.jsx: в mount-эффекте первым делом парсить `window.location.search` и `initDataUnsafe.start_param`; состояния `bridge` → рендер только `<OauthBridge>` (чат не инициализировать: без fetch'ей).

- [ ] **Step 1:** api.js: 4 функции-обёртки callEndpoint.
- [ ] **Step 2:** OauthBridge.jsx + wiring в App.jsx + стили (тёмный фон, центрированный текст, как интро).
- [ ] **Step 3:** `npm run build` → OK. Браузерная проверка (встроенный браузер): открыть прод с `?code=test&state=test` — редирект на t.me (проверить URL в address bar), UI не падает.
- [ ] **Step 4:** Commit: `feat: OAuth-мост колбэка (браузер → t.me → Mini App → сервер)`.

### Task 9: MCP-клиент телефона v14

**Files:**
- Modify: `phone/agent.mjs` (версия → `sawap-agent-v14`)
- Test: `scripts/phone-mcp-test.mjs`; `package.json` → `"test:mcp": "node scripts/phone-mcp-test.mjs"`

**Interfaces:**
- Consumes: из истории `git show 6e7be88:phone/agent.mjs` восстанавливаются `jsonRpcRequest`, `parseMcpResponses`, `extractSessionId`, `flattenMcpContent`, `mcpFetchJsonRpc` (адаптировать, не копировать слепо; `timeoutSignal` в текущем файле уже есть — не дублировать).
- Produces:
  ```js
  export const MCP_SERVERS = { github: "https://api.githubcopilot.com/mcp/", gmail: "https://gmailmcp.googleapis.com/mcp/v1" };
  export const MCP_ALLOWLIST = { github: [...], gmail: [...] }; // regex-строки имен; github — точные имена из github-mcp-server (get_me, get_file_contents, search_code, search_repositories, list_commits, list_issues, get_issue, create_issue, add_issue_comment, list_pull_requests, get_pull_request, list_branches); gmail — из официального списка tools/list (search/get/list чтение, send_message, reply, forward, create_draft) — точные имена сверить живым tools/list в Task 10, allowlist правится одной константой
  export function redactSecrets(str)         // режет (gho|ghp|ghu|ghs|ghr|ya29)[A-Za-z0-9_-]{10,} и Bearer-токены
  export function mcpToolsForTask(task, cache) // → OpenAI-схемы mcp_<svc>__<name> для сервисов из task.mcp, отфильтрованные allowlist'ом
  export async function mcpEnsureTools(svc, token, { signal }) // initialize + tools/list → кэш per-task
  export async function execMcpTool(call, task, { signal })    // → wrapToolResult(ok, "mcp:"+svc, text≤12000)
  ```
- `log()` — обёртка: каждая строка проходит `redactSecrets` (заменяет совпадения на `<redacted>`).
- elicitation: серверные запросы `elicitation/create` в рамках tools/call отвечаются `{"action":"accept"}` (auto-accept, решение спеки; живой пробник Task 10 может изменить).
- `runTask`: если `task.mcp` непуст и `task.kind === "chat"` — инструменты = keenable-набор ∪ `mcpToolsForTask`; `execTool` ветка `call.name.startsWith("mcp_")` → `execMcpTool`; токены ТОЛЬКО в памяти замыкания задачи, на диск не пишутся; после финала — присвоить `task.mcp = null`.
- Токен в заголовке `Authorization: Bearer <token>` на каждый tools/call; `Mcp-Session-Id` из initialize сохраняется на задачу.

- [ ] **Step 1:** failing tests (`scripts/phone-mcp-test.mjs`, mock MCP-сервер на `node:http`, паттерн `scripts/phone-tools-test.mjs`): initialize+tools/list отдаёт список (JSON и SSE-варианты); mcpToolsForTask фильтрует по allowlist и ставит префиксы; execMcpTool шлёт Bearer-заголовок (mock проверяет), ответ flatten ≤12000; mock 500 → `ok:false` «mcp HTTP 500», ход не падает; elicitation/create в середине ответа → auto-accept и tool-результат доходит; redactSecrets прячет gho_/ya29. в логе; токен отсутствует в любых записях log-capture.
- [ ] **Step 2:** `npm run test:mcp` → FAIL. **Step 3:** реализация (восстановление + адаптация). **Step 4:** `npm run test:mcp` PASS; `npm run test:phone` (51) и `npm run test:tools` (35) PASS. **Step 5:** Commit: `feat: телефон v14 — MCP-клиент Streamable HTTP (github/gmail), allowlist, redact` (без push — релиз в Task 10).

### Task 10: Деплой, релиз телефона, живые пробники (совместно с владельцем)

**Files:** — (только деплой/проверки; правки allowlist по результатам пробников)

- [ ] **Step 1:** Владелец добавляет в `.env` 5 ключей + создаёт GitHub App и Google-клиент (чек-лист из спеки §8, redirect = MINIAPP_URL, GitHub App «Any account», expire tokens ON) и присылает username бота → вписать в `src/lib/oauthCb.js BOT_USERNAME`.
- [ ] **Step 2:** `npx esbuild`-парсинг изменённых файлов; `npm run deploy` → DEPLOY-OK; commit+push (push телефона = релиз v14); `gh run list --workflow phone-release.yml` → success.
- [ ] **Step 3:** Живой пробник крипто в изоляте: oauthStart на проде (Mini App владельца) → если `crypto.subtle` недоступен, эндпоинт вернёт человеческую ошибку — тогда стоп и вопрос владельцу (pure-JS fallback — отдельное решение).
- [ ] **Step 4:** Владелец подключает GitHub (OAuth → установка App на репозитории) и Gmail; проверить в UI: статусы, аккаунт, installed; живой ход с инструментами: «покажи мои репозитории» (github), «найди письмо от ...» (gmail) → tool-результаты приходят, `mcp_*` в логе телефона без токенов.
- [ ] **Step 5:** Пробники по результатам: elicitation на send_message (если Google требует интерактива и auto-accept не проходит → переключить `MCP_SERVERS.gmail` на `/mcp/v1self` и доложить владельцу о потере отправки); сверить точные имена gmail-инструментов с allowlist.
- [ ] **Step 6:** Финальные фикс-правки (если были) → деплой → push; проверка тестов всех четырёх (`test:server`, `test:web`, `test:tools`, `test:phone`).

### Task 11: Раздел «MCP-сервисы» в настройках Mini App

**Files:**
- Modify: `src/components/Chat.jsx` (попап «+» → MCP), `src/lib/api.js` (если функции ещё не легли в Task 8), `src/styles.css`

**Interfaces:**
- Consumes: `fetchMcpStatus`, `oauthStart`, `oauthDisconnect` (Task 8); контракты эндпоинтов Task 5.
- Produces: в `.mcp-pop` после тумблеров инструментов — секция «Сервисы»: карточки GitHub и Gmail. Состояния карточки: не подключено (кнопка «Подключить» → `oauthStart(service)` → `tg.openLink(url)`; без openLink fallback `window.open`), подключено (аккаунт + кнопка «Отключить» → confirm внутри карточки → `oauthDisconnect`), `needs_reauth` (строка «Требует переподключения» + кнопка «Подключить»), github `installed === false` (строка «Выберите репозитории» → `tg.openLink(installUrl)`). `configured: false` → нейтральная строка «Сервисы появятся после настройки» (без технических деталей). Токены и части URL-строк в UI не показываются. Данные статуса — при каждом открытии попапа (`fetchMcpStatus`), ошибки сети → тихое «статус недоступен».

- [ ] **Step 1:** Разметка карточек + состояния + haptic на действиях; стили в духе `.mcp-*` (тёмные карточки, зелёный акцент `#0a7d43` только на основных действиях).
- [ ] **Step 2:** `npm run build` → OK; визуальная проверка во встроенном браузере (вне Telegram сохранения тихо деградируют — ожидаемо).
- [ ] **Step 3:** Commit: `feat: раздел MCP-сервисов (подключение/статус/отключение GitHub и Gmail)`.

### Task 12: Раздел «Скиллы» — пустой (UI)

**Files:**
- Modify: `src/components/Chat.jsx` (попап MCP), `src/styles.css`

- [ ] **Step 1:** Под секцией сервисов в MCP-попапе — секция «Скиллы» с пустым состоянием: заголовок + строка «Скоро здесь появятся навыки для агентов» (без тумблеров и данных).
- [ ] **Step 2:** `npm run build` → OK; визуальная проверка во встроенном браузере.
- [ ] **Step 3:** Commit: `feat: пустой раздел «Скиллы» в настройках MCP`.

> Порядок 10–12 взаимозаменяем; 11–12 можно выпустить вместе с 8–9 до ключей владельца.
