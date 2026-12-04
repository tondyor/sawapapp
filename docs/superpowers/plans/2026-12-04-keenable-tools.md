# План: keenable без MCP — телефон-агент v12

**Дата:** 2026-12-04
**Статус:** утверждён владельцем (обсуждение в чате, выбор «Удалить полностью»)
**Предыстория:** v11 дала агенту web_search/open_url через MCP-клиент и дефолтные серверы Tavily/Exa (free-tier с лимитами). Владелец потребовал убрать это и дать бесплатные инструменты того же класса, что использует его плагин qwen-mm-plugins-search. Разбор плагина показал: единственный безключевой бэкенд — keenable.ai (keyless-маршруты `/v1/search/public`, `/v1/fetch/public`, заголовок `X-Keenable-Title: Qwen-MM-Plugins`). Оба маршрута проверены живыми вызовами 04.12.2026 — работают без ключа. Планируется полное удаление MCP-слоя из агента (выбор владельца) и прямые HTTP-вызовы keenable.

## Цель

`phone/agent.mjs`: инструменты `web_search`/`open_url` исполняются прямыми HTTP-вызовами keenable keyless. MCP-клиент (JSON-RPC, handshake, кэш, биндинг, прогрев) удалён полностью. Сервер `tgcloud/` не меняется, деплой не нужен, выпуск = push в `origin/main`.

## Контракты (не менять)

- Инструменты для модели: те же схемы `MCP_OPENAI_TOOLS` → переименовать в `OPENAI_TOOLS` (имена `web_search`, `open_url`, параметры без изменений).
- Результат инструмента: `wrapToolResult(ok, source, text)` c `untrusted: true`.
- Лимиты: один результат ≤ 12 000 симв., сумма за ход ≤ 40 000 (при исчерпании — ok:false + «budget exhausted»), ≤ 5 раундов, 5-й раунд без tools с user-подсказкой «answer using the tool results already received».
- Статусы в thinking-канале: `toolStatusText` («Ищу в интернете: …»).
- 400-фолбэк per-model (`noToolsModels`), суммарный usage, финальный контракт `{content, thinking, usage, model, finish}`.
- Обычный ход никогда не ждёт сеть инструментов дольше таймаута вызова; при ошибке keenable — `ok:false`, ход финиширует честно.
- Секреты: keenable не требует ключа; ничего в `.env`, ничего в `settings`, ничего на сервере.

## keenable API (проверено живьём 04.12.2026)

- Поиск: `POST https://api.keenable.ai/v1/search/public`, JSON `{query, max_results}`, заголовок `X-Keenable-Title: Qwen-MM-Plugins` → `{query, mode, results:[{title, url, description, snippet, published_at?, acquired_at?}]}`.
- Чтение страницы: `GET https://api.keenable.ai/v1/fetch/public?url=<url>`, тот же заголовок → `{url, title, content, description, truncated, total_chars}`.
- Таймаут вызова: 25 с (как было у tools/call в v11).
- Нормализация поиска (как в плагине): `{link: url, title, snippet: snippet[:1000], date: published_at ?? "N/A"}`; текст результата — нумерованный список «N. title — url — snippet».

## Задачи

### Task 1 (RED): новый тест-сьют keenable-инструментов
`scripts/phone-mcp-test.mjs` → новый файл `scripts/phone-tools-test.mjs` (старый удаляется в Task 3). Мок keenable на `node:http`. HOME изолируется temp-каталогом до импорта агента. Тесты:
1. `keenableSearch`: мок-сервер search/public → нормализованный текст-список в tool-сообщении модели (roles: assistant.tool_calls → role:"tool").
2. `keenableFetch`: мок fetch/public → `content` страницы в tool-сообщении.
3. Ошибка keenable (HTTP 500) → `ok:false` в tool-результате, ход финиширует `done`.
4. Таймаут (мок спит > 25 с) → `ok:false`, ход не падает (в тесте таймаут укорачивается через test hooks/env).
5. Лимит 12 000 на один результат + маркер усечения.
6. Бюджет 40 000 на ход: 3×12000 + остаток; 5-й раунд без tools и с user-подсказкой; финал = content.
7. 400-фолбэк: NVIDIA 400 на `tools` → повтор без tools, модель в `noToolsModels`.
8. Отмена во время вызова инструмента → done-ingest не уходит.
9. Битый JSON аргументов → tool-результат `ok:false`, ход финиширует.
10. `OPENAI_TOOLS`: ровно 2 инструмента, имена/required как в v11.
**Expected:** запуск `node scripts/phone-tools-test.mjs` падает (экспортов keenable в агенте нет) — это и есть RED по отсутствующей фиче.
**Commit:** тест-сьют.

### Task 2 (GREEN): keenable в агенте, MCP-слой удалён
`phone/agent.mjs`:
- Удалить: `mcpFetchJsonRpc`, `mcpHandshake`, `parseMcpResponses`, `extractSessionId` (если больше никем не нужен), `mcpDefaultServers`, `readMcpServers`, `mcpCache`, `MCP_CACHE_TTL_MS`, `refreshMcpCache`, `getMcpBinding`, `mcpCacheStale`, `warmUpMcp` + `mcpInflight`/`mcpFailAt`/`MCP_FAIL_COOLDOWN_MS`, `mcpCallTool`. `timeoutSignal` оставить (нужен keenable и, возможно, NVIDIA).
- Добавить: `KEENABLE_BASE`, `KEENABLE_TITLE`, `keenableSearch(query, maxResults, {signal})`, `keenableFetch(url, {signal})` (fetch c таймаутом 25 с через `timeoutSignal`), диспетчер `runToolCall(call, args, {signal, budget})` по имени инструмента.
- `runTask`: убрать прогрев/биндинг/`mcpCacheStale`; `useTools = !noToolsModels.has(task.model)`; исполнение инструментов через диспетчер; статусы/лимиты/5-й раунд/400-фолбэк — как в v11.
- `MCP_OPENAI_TOOLS` → `OPENAI_TOOLS`.
- `AGENT_VERSION` не трогаем в этом задании (bump в Task 5).
**Expected:** `node scripts/phone-tools-test.mjs` — все тесты зелёные; `npm run test:phone` зелёный (ожидания `toolCalls: []` уже в силе); `node --check` + esbuild OK.
**Commit:** реализация.

### Task 3: чистка тестовой обвязки
- Удалить `scripts/phone-mcp-test.mjs`.
- `package.json`: `test:mcp` → `test:tools` (`node scripts/phone-tools-test.mjs`).
- Прогнать оба сьюта.
**Commit:** чистка.

### Task 4: документация
`AGENTS.md`: разделы про телефон-агент — заменить упоминания MCP/Tavily/Exa на keenable direct (публичные keyless-маршруты, без ключей и без MCP). Конфигурационные файлы — TDD-исключение.
**Commit:** документация.

### Task 5: релиз
- Bump `AGENT_VERSION` → `sawap-agent-v12`.
- Финальное ревью ветки свежим ревьюером (диапазон от BASE) до push.
- Critical/Important → один fix-pass (TDD), Minor → ledger.
- Push `origin/main` (push = релиз; GitHub Actions `phone-release` объявит v12, телефон обновится по SHA). Прод-проверки LLM — только владелец.
**Commit:** bump + (если будут) фиксы.

## Review Focus (для финального ревьюера)

1. Полное отсутствие ссылок на удалённый MCP-слой (ничего мёртвого, ни одного импорта).
2. Обычный ход при недоступном keenable: не ждёт дольше таймаута вызова, финиширует честно, не ломает no-tools путь.
3. Параллельные/последовательные tool-вызовы в одном ходе: бюджет 40k не превышается, каждый результат ≤12k.
4. Отмена хода прерывает и HTTP-вызов keenable (abort доходит до fetch).
5. `untrusted: true` в каждом tool-результате; статусы в thinking-канале не содержат технического жаргона.
6. Прод-совместимость: `node --check`, esbuild, отсутствие новых npm-зависимостей, одна модель финального контракта `{content, thinking, usage, model, finish}`.
