# Откат к сообщению до точки сжатия — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** При откате (повторная генерация / правка) к сообщению раньше точки сжатия — сбрасывать сжатую версию (чекпоинт), чтобы модель не видела информацию отброшенной ветки.

**Architecture:** Чекпоинт лежит в `conversations.checkpoint` + `checkpoint_upto` вне списка сообщений и подмешивается в контекст в `chain.chatTask` → `buildLlmMessages`. Откат удаляет только строки `messages`, поэтому сводка «переживает» откат. Добавляем чистое правило границы, helper'ы `resolveCheckpoint` / `rewindHistory` в `chat.js`, флаг `compactionInvalidated` в ответах регенерации/правки, снятие блока «Сжатие сессии» на клиенте.

**Tech Stack:** Telegram Serverless (изолят V8, drizzle-подобный `sdk/db`), React 19 + Vite, `node:test`.

**Spec:** беседа с владельцем 18.12.2026 (план в чате); решение владельца — «Сбросить сжатие» (вариант 1: без пересборки сводки фоном, телефон не трогаем).

## Global Constraints

- Телефон (`phone/agent.mjs`, `AGENT_VERSION`) не менять — релиз телефона не срабатывает.
- Схему БД не менять — миграция не нужна.
- Воркеры `digestChats`/`digestProfile` не трогать.
- `AGENTS.md`, `phone/check-scripts.mjs`, удаление `public/bu.webp` — не коммитить (чужие WIP).
- Порядок выката (AGENTS.md): esbuild-парсинг изменённых файлов → `npm run build` → `npm run deploy` → commit → push в `origin/main`.
- Проверка «починили» — только прогоном хода до done в живом интерфейсе (встроенный браузер, localhost:4173).
- Формулы/тексты интерфейса не менять; новые строки — только «Сжатие сессии»-логика (блок исчезает).

## Review Focus

- Откат ровно по границе (`M == checkpoint_upto`): сжатие валидно, блок остаётся — тест `compaction.test.js` pin'ит.
- Поздняя запись чекпоинта телефоном после отката (гонка): якорь удалён → `resolveCheckpoint` гасит — живая проверка №2.
- Блок «Сжатие сессии» в ленте после отката: не должен рендериться в конце обрезанной ленты — живая проверка №1.
- Правка сообщения (не только регенерация): тот же откат — живая проверка негативного кейса.
- Панель контекста после отката: реальный prompt нового ответа, не старое число — живая проверка №1.

---

### Task 1: Правило границы (TDD)

**Files:**
- Create: `tgcloud/lib/compaction.js`
- Create: `tests/compaction.test.js`
- Modify: `package.json` (скрипт `"test": "node --test tests/"`)

**Interfaces:**
- Produces: `shouldInvalidateCompaction({ checkpointUpto, compactionUpto }, messageId) -> boolean` — чистая функция без импортов `sdk`.

- [ ] **Step 1: написать падающий тест** `tests/compaction.test.js` (node:test + assert): `M = checkpoint_upto - 1 → true`; `M = checkpoint_upto → false`; `M = checkpoint_upto + 1 → false`; `compactionUpto > M → true`; без сжатия → `false`.
- [ ] **Step 2: запустить** `npm test` — Expected: FAIL (модуля нет).
- [ ] **Step 3: реализовать** `shouldInvalidateCompaction` в `tgcloud/lib/compaction.js`.
- [ ] **Step 4: запустить** `npm test` — Expected: PASS 5/5.

### Task 2: Сервер — сброс сжатия при откате

**Files:**
- Modify: `tgcloud/lib/chat.js` (`resolveCheckpoint`, `rewindHistory`; применение в `requestCheckpoint` :78, `compactIfNeeded` :212, `describeCompaction` :173; `deleteMessagesAfter` :721 → внутренняя)
- Modify: `tgcloud/lib/agent/chain.js` (`chatTask` :96)
- Modify: `tgcloud/lib/agent/turn.js` (`startTurn` ветка `fromMessageId` :129, возврат :190)
- Modify: `tgcloud/endpoints/editMessage.js` (:50, ответ :64)

**Interfaces:**
- Consumes: `shouldInvalidateCompaction` (Task 1).
- Produces: `resolveCheckpoint(conv) -> { checkpoint, checkpointUpto, stale }`; `rewindHistory(conv, messageId) -> { compactionInvalidated }`; `startTurn(...)`/`editMessage` ответ с полем `compactionInvalidated`.

- [ ] **Step 1: `resolveCheckpoint(conv)`** — нет checkpoint → `{null, null, false}`; якорь (messages.id = checkpoint_upto, conversationId, tgId) существует → как есть; якоря нет → `UPDATE conversations SET checkpoint=NULL, checkpoint_upto=NULL, compaction=NULL` → `{null, null, stale: true}`.
- [ ] **Step 2: `rewindHistory(conv, messageId)`** — `deleteMessagesAfter(conv.id, conv.tgId, messageId)`; при `shouldInvalidateCompaction({ checkpointUpto: conv.checkpointUpto, compactionUpto: conv.compaction?.upto }, messageId)` → тот же UPDATE → `{compactionInvalidated: true}`.
- [ ] **Step 3: применить** в `requestCheckpoint` (база+курсор из разрешённого состояния), `compactIfNeeded` (порог по разрешённому курсору), `describeCompaction` (`stale` → `null`; `done` по разрешённому `checkpointUpto`).
- [ ] **Step 4: `chain.chatTask`** — `buildLlmMessages(history, { checkpoint: ck.checkpoint })`, `ck = await resolveCheckpoint(conv)`.
- [ ] **Step 5: `startTurn` / `editMessage`** — `rewindHistory` вместо `deleteMessagesAfter`, флаг `compactionInvalidated` в ответах. `regenerate.js` без изменений.
- [ ] **Step 6: esbuild** изменённых модулей — Expected: без ошибок.

### Task 3: Клиент — блок «Сжатие сессии» исчезает

**Files:**
- Modify: `src/App.jsx` (`handleRegenerate` :637, `handleEditSave` :580)

**Interfaces:**
- Consumes: `compactionInvalidated` из Task 2.

- [ ] **Step 1:** после `apiRegenerateFrom` / `editMsg` → `if (res?.compactionInvalidated) setCompaction(null);`
- [ ] **Step 2:** `npm run build` — Expected: без ошибок.

### Task 4: Проверки, выкатка, коммит

- [ ] **Step 1:** `npm test` → PASS; `npm run build` → OK.
- [ ] **Step 2:** `npm run deploy` → Expected: `DEPLOY-OK` (без миграции).
- [ ] **Step 3: живая проверка** (встроенный браузер, localhost:4173): тестовый чат, 3 сообщения (в последнем маркер «код 4711») → «Сжать диалог» → дождаться «Было → стало» → «Ещё раз» на первом сообщении → блок «Сжатие сессии» исчез, ответ без «4711», панель обновилась; reload → блока нет. Негативный кейс (другой чат): сжать → новое сообщение → «Ещё раз» на нём → блок остаётся.
- [ ] **Step 4:** commit (включая правку владельца в `tgcloud/lib/chat.js` — она уедет в прод этим деплоем) + push в `origin/main`; `phone/*` и `public/bu.webp` не включать.
