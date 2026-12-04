# План: видимый контекст + настройки MCP-инструментов

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Контекст диалога виден всегда (строка с полоской над композером), инструментами web_search/open_url можно управлять из меню «+» (попап с тумблерами, per-user, применяется с сервера к телефону).

**Architecture:** Фронтенд читает уже существующий `ctxInfo` и рисует строку над композером; настройки инструментов хранятся в `users.tools` (json), отдаются/принимаются эндпоинтом `userTools`; сервер кладёт включённые имена в задание (`task.tools`); телефон v13 фильтрует `OPENAI_TOOLS` по списку.

**Tech:** React (Mini App, vite), Telegram Serverless (sdk/db, миграция), телефон — однофайловый agent.mjs (Node, без зависимостей).

**Spec:** docs/superpowers/specs/2026-12-04-ui-context-mcp-design.md

## Global Constraints
- Деплой прод-изменений: `npx tgcloud migrate --local --yes` (схема) → `npm run deploy` → git add/commit/push без задержки (закон AGENTS.md).
- Телефон: без npm-зависимостей, релиз = push (GitHub Actions phone-release), `AGENT_VERSION = sawap-agent-v13`.
- Секреты: не трогаем; `.env` не изменяем.
- Имена инструментов — точно `web_search` и `open_url` (совпадают со схемами OPENAI_TOOLS).

## Review Focus
1. Оба инструмента выключены → в задании телефона нет `tools` и нет `[TOOLS]`-патча system (модель не должна звать недоступное). Тест: phone-tools-test «task.tools=[] → без tools и без [TOOLS]».
2. Старое задание без `task.tools` → все инструменты, поведение v12 не ломается. Тест: существующие тесты (tools.length===2) остаются зелёными.
3. `userTools` отдаёт валидные значения при null/битой json-колонке (дефолт: оба true). Тест: прогон endpoint-логики на мигрированной схеме — либо юнит-эквивалент (валидация ключей).
4. Полоска контекста не ломает вёрстку композера при 0% и 100% (width clamp), не отображается как NaN при `ctxInfo=null`.
5. Миграция добавляет колонку без потери данных (migrate --local --yes; push БД не меняет).

---

### Task 1: Фронтенд-полировка (SAWAP, чипы, строка контекста)

**Files:**
- Modify: `src/App.jsx` (удалить `<div className="header-title">SAWAP</div>`)
- Modify: `src/styles.css` (удалить блок `.header-title`; `.chip` padding `11px 16px` → `6px 8px`; добавить `.ctx-row*`)
- Modify: `src/components/Chat.jsx` (строка контекста над композером)

**Interfaces:**
- Consumes: `ctxInfo` (уже в props Chat), `modelOptions`, `modelSel`, `contextWindowOf`, `fmtTokens` (models.js).
- Produces: кнопка `.ctx-row` в `composer-stack`; тап открывает существующую `sheetOpen`.

- [ ] Шаг 1: App.jsx — удалить header-title; Chat.jsx — над `composer-stack` (первым элементом) кнопка `.ctx-row`: полоска (`.ctx-row-bar` > `.ctx-row-fill` + warn/crit по pct≥90/98) + подпись `Контекст: {≈}{fmtTokens} · {pct}%` (pct = min(100, tokens/contextWindowOf(modelOptions, modelSel?.model)*100), отображение `<1%` при 0<pct<1; рендер только если `ctxInfo`); тап → `haptic(); setSheetOpen(true)`.
- [ ] Шаг 2: styles.css — правки выше.
- [ ] Шаг 3: `npm run build` — сборка без ошибок.
- [ ] Шаг 4: Commit `git add -A; git commit -m "UI: строка контекста над композером, шапка без SAWAP, компактные чипы"` (пуш — в Task 5 единым релизом; закон «деплой→push» применяется к моменту выката, см. Task 5).

### Task 2: Сервер: users.tools + эндпоинт userTools + tools в задании

**Files:**
- Modify: `tgcloud/schema.js` (users: `tools: json("tools")`)
- Create: `tgcloud/endpoints/userTools.js`
- Modify: `tgcloud/lib/agent/chain.js` (chatTask → `tools`, dispatch → payload)

**Interfaces:**
- Produces: `userTools` endpoint — `{ tools?: { web_search?: boolean, open_url?: boolean } }` input; output `{ tools: { web_search: boolean, open_url: boolean } }` (null-колонка = оба true; неизвестные ключи отбрасываются).
- Produces: payload телефона получает `tools: string[]` (подмножество ["web_search","open_url"], порядок константный); отсутствующее поле = «все включены».

- [ ] Шаг 1: schema.js — колонка.
- [ ] Шаг 2: userTools.js — ensureUser → при input.tools: валидация (только ALLOWED-ключи, boolean) → `db.update(users).set({ tools })` → вернуть свежие (дефолт true при null/битом).
- [ ] Шаг 3: chain.js — в `chatTask` прочитать `users` по `ctx.turn.tgId`, `enabled = ["web_search","open_url"].filter(n => prefs?.[n] !== false)`; в объект task → `tools: enabled`; в `dispatch` payload → `...(task.tools ? { tools: task.tools } : {})`.
- [ ] Шаг 4: `node --check tgcloud/...` (нет сборки esbuild для tgcloud — синтаксис) + `git add -A; git commit -m "Сервер: per-user настройки MCP-инструментов (users.tools, userTools, tools в задании)"`.

### Task 3: Телефон v13: фильтрация tools по task.tools (TDD)

**Files:**
- Modify: `phone/agent.mjs` (runTask; AGENT_VERSION → v13)
- Test: `scripts/phone-tools-test.mjs`

**Interfaces:**
- Consumes: payload `task.tools: string[] | undefined` (Task 2).
- Produces: `useTools` учитывает список; `OPENAI_TOOLS` фильтруется; пустой список → без tools и без `[TOOLS]`-патча.

- [ ] Шаг 1 (RED): два теста — «task.tools=[\"open_url\"] → в запросе ровно open_url» и «task.tools=[] → tools отсутствуют и system не патчится» (mock NVIDIA + mock keenable по образцу существующих).
- [ ] Шаг 2: запуск `node scripts/phone-tools-test.mjs` — ожидание FAIL по отсутствию фильтрации.
- [ ] Шаг 3: runTask — `allowedTools = Array.isArray(task.tools) ? OPENAI_TOOLS.filter(t => task.tools.includes(t.function.name)) : OPENAI_TOOLS;` `toolsReady = chatMode && allowedTools.length > 0`; messages/patch только при toolsReady; `useTools = toolsReady && !noToolsModels.has(...) && !lastRound`; в buildNvidiaBody → `allowedTools`.
- [ ] Шаг 4: `node scripts/phone-tools-test.mjs` — PASS 35+/35+; `npm run test:phone` — 51/51; `node --check`; esbuild.
- [ ] Шаг 5: AGENT_VERSION → `sawap-agent-v13`; commit `git add -A; git commit -m "Телефон-агент v13: tools задания фильтруются по списку с сервера"`.

### Task 4: Фронтенд MCP-меню (тумблеры)

**Files:**
- Modify: `src/lib/api.js` (`fetchUserTools`, `saveUserTools`)
- Modify: `src/App.jsx` (загрузить tools после intro, прокинуть в Chat)
- Modify: `src/components/Chat.jsx` (пункт MCP в attach-menu + попап тумблеров)
- Modify: `src/styles.css` (`.mcp-item`, `.mcp-pop`, тумблеры)

**Interfaces:**
- Consumes: endpoint `userTools` (Task 2).
- Produces: попап: заголовок «Инструменты интернета», тумблеры «Веб-поиск»/«Чтение страниц» (подписи-описания), кнопка «Сохранить» → `saveUserTools` → notice «Сохранено» → закрыть попап и меню. Открытие: hover (десктоп) и тап (мобильный); закрытие — вместе с меню.

- [ ] Шаг 1: api.js — две функции (callEndpoint, как существующие).
- [ ] Шаг 2: App.jsx — state `userTools` (дефолт {web_search:true, open_url:true}), загрузка после intro; prop в Chat.
- [ ] Шаг 3: Chat.jsx — пункт «MCP» в attach-menu (после «Файл»): иконка/текст + popup (внутри attachWrapRef, чтобы не закрывался внешним pointerdown); hover через onPointerEnter/Leave, тап — toggle; тумблеры меняют локальный state; «Сохранить» → haptic, await saveUserTools, onNotice("Сохранено"), закрыть.
- [ ] Шаг 4: styles.css — попап справа от пункта (absolute), тумблер-переключатель (40×22, accent), тёмная панель как attach-menu.
- [ ] Шаг 5: `npm run build`; commit `git add -A; git commit -m "UI: настройки MCP-инструментов в меню плюс (тумблеры, per-user)"`.

### Task 5: Деплой, релиз, визуальная проверка

- [ ] Шаг 1: финальное ревью ветки свежим ревьюером (base = 51a4c45); Critical/Important → fix-pass.
- [ ] Шаг 2: `npx tgcloud migrate --local --yes` (схема: users.tools).
- [ ] Шаг 3: `npm run deploy` (секреты + vite build + push платформы).
- [ ] Шаг 4: `git push origin main` (= релиз v13, Actions phone-release); проверить success.
- [ ] Шаг 5: встроенный браузер OpenCode на проде (`?r=timestamp`): строка контекста видна и растёт после хода; шапка без SAWAP; чипы компактные; меню «+» → MCP → попап открывается тапом, сохранение работает; ход с выключенным инструментом не зовёт его.
