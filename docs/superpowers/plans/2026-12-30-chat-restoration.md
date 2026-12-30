# Полное восстановление чатов поверх защищённой очереди — план внедрения

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Сохранить новую защищённую очередь (jobs) и вернуть на неё всю прежнюю функциональность чатов: названия и активность диалогов, метаданные ответов, частичные результаты, вопросы, автосжатие, надёжное открытие чатов, повтор отправки, восстановление существующих данных.

**Architecture:** Новая очередь (`jobs`/`job_attempts`/`job_deliveries`) остаётся единственным путём генерации (`JOB_QUEUE_ENABLED=1`); старый поток на `turns` остаётся как восстановление legacy-ходов. Правила записи сообщений (заголовок, активность, метаданные через `buildMeta`, трассы) унифицируются между путями; очередь дополняется недостающими шагами. Фронтенд чинится точечно в `src/App.jsx` (открытие/стоп/повтор), без смены модели данных.

**Tech Stack:** Telegram Serverless (изолят V8, sdk/db), phone/agent.mjs (Termux), React 19 + Vite Mini App, node:test + песочница tgcloud.

**Spec:** цель сессии «План полного восстановления чатов» (10 этапов, сформулирована владельцем 30.12.2026).

## Global Constraints

- Любое прод-изменение → деплой → commit → push в `origin/main` (AGENTS.md №1). Серверный код попадает в прод только через `npm run deploy`; push серверных файлов сам по себе прод не меняет. **Файл `phone/agent.mjs` при push выпускает релиз на телефон через GitHub Actions — его push только с явного разрешения владельца (Этап 10).**
- `.env` не читать/не менять (только чтение значений скриптами деплоя).
- Перед деплоем: esbuild-парсинг изменённых файлов (`node --check` / `npx esbuild --bundle`), `npm test`, `npm run build`.
- Ключ NVIDIA на сервер не вшивается; модель вызывается только телефоном.
- Все чтения сообщений — фильтр по `tg_id` + `conversation_id`.
- Ошибки пользователю — человеческим текстом; пустые трассы в ленту не пишутся.
- Оставить без изменений: `public/bu.webp` (удаление), `tmp-ref/`, `src/diagrams/world2.js` — чужая WIP из другой задачи, в коммиты этого плана не включать.
- Тесты: `npm test` (node --test, песочница копирует tgcloud и шимит sdk).
- Ветвление: работа в текущей ветке `main` (проект одноцветный, релиз по push).

## Review Focus

1. **Дубли сообщений при параллельном sweep/финализации** — ожидание: ровно одно assistant-сообщение на задание (`uidx_messages_job_role`, CAS-захваты). Тест: задачи 4–6 повторяют finalize/stop дважды.
2. **Затёртое пользовательское название** — ожидание: автоназвание ставится только при `title IS NULL OR title='Новый диалог'`. Тест: задача 2.
3. **Пустые сообщения в ленте** — ожидание: пустой финал = ошибка хода; пустые трассы не вставляются. Тест: задачи 5–6.
4. **Открытие чата при недоступном опросе** — ожидание: история грузится и показывается без sweep. Тест: задача 8.
5. **Чужие данные** — ожидание: каждый новый SQL-оператор фильтрует по владельцу/диалогу. Тест: задачи 16–17 + ownership.test.js.

---

### Task 1: Зафиксировать waitingCapacity очереди с тестами (Этап 1, база)

**Files:**
- Create: `tests/jobs-waiting-capacity.test.js`
- Commit (уже изменённые, без новых правок): `tgcloud/lib/jobPrepare.js`, `tgcloud/lib/jobReservation.js`, `tgcloud/lib/jobStart.js`, `tgcloud/lib/jobStop.js`, `tgcloud/tasks/jobRecover.js`

**Interfaces:**
- Consumes: `reserveWaitingJob({jobId,tgId,conversationId,requestId,turnId,inputBytes,finalReserveBytes,ownerByteLimit,globalByteLimit,inputSnapshot})`, `promoteWaitingJob({jobId,tgId,conversationId,capacity})`, `resumePreparingJob({jobId,tgId,conversationId})` (возвращает `{waitingCapacity:true,userMessageId}`), `jobRecover` (таск).
- Produces: зафиксированное поведение «заявка при заполненной очереди хранится в резерве и продвигается при освобождении места» — база для задач 2–3.

- [ ] **Шаг 1: тест `reserveWaitingJob` вставляет preparing-заявку с waitingCapacity и квотами (≤4 на владельца, ≤32 глобально)** — assertions: строка в jobs со статусом 'preparing', `json_extract(input_snapshot,'$.waitingCapacity')=1`, повтор с тем же requestId не создаёт вторую строку.
- [ ] **Шаг 2: тест `resumePreparingJob` на waiting-заявке сохраняет сообщение+файлы и остаётся preparing** — assertions: messages/`message_files` вставлены, статус 'preparing', возврат `{waitingCapacity:true,userMessageId}`.
- [ ] **Шаг 3: тест `promoteWaitingJob` переводит в queued только при свободной квоте и полной записи** — assertions: без input_message_id/promote не меняет; с input_message_id и свободным лимитом → 'queued', input_snapshot очищен.
- [ ] **Шаг 4: тест `jobRecover` продвигает одну ожидающую заявку и завершает ввод остальных** — assertions: после вызова ровно одна заявка активирована (или готова), остальные получили input_message_id.
- [ ] **Шаг 5: `npm test`** — Expected: новые тесты PASS (код уже написан, тесты фиксируют поведение).
- [ ] **Шаг 6: Commit только этих файлов** — `git add tgcloud/lib/jobPrepare.js tgcloud/lib/jobReservation.js tgcloud/lib/jobStart.js tgcloud/lib/jobStop.js tgcloud/tasks/jobRecover.js tests/jobs-waiting-capacity.test.js` → `git commit -m "Очередь: хранить заявки при заполненной квоте и продвигать при освобождении"`.

### Task 2: Активность и автоназвание диалога из очереди (Этап 1)

**Files:**
- Create: `tgcloud/lib/conversationActivity.js`
- Modify: `tgcloud/lib/jobPrepare.js` (после вставки user-сообщения/файлов и после EDIT), `tgcloud/lib/jobFinalize.js` (после INSERT_FINAL и трассы), `tgcloud/lib/jobStop.js` (после SAVE_STOPPED/PROJECT_STOPPED)
- Test: `tests/jobs-prepare.test.js` (расширить), `tests/jobs-finalize.test.js`, `tests/jobs-stop.test.js`

**Interfaces:**
- Produces: `TOUCH_CONVERSATION_SQL` + `touchConversation({tgId,conversationId,content})` из `lib/conversationActivity.js`; вызывается всеми точками записи сообщений очереди.

SQL (один оператор, защита владельцем):
```sql
UPDATE conversations SET updated_at=:now,
  title=CASE WHEN title IS NULL OR title='Новый диалог' THEN substr(:content,1,80) ELSE title END
WHERE id=:conversationId AND tg_id=:tgId AND deleting_at IS NULL
```
- [ ] **Шаг 1: тест** — после `resumePreparingJob` в песочнице: `conversations.updated_at` свежее, `title` = первые 80 символов первого сообщения; при заданном пользователем названии (`title='Мой чат'`) — название не изменилось, но `updated_at` обновился.
- [ ] **Шаг 2: запуск** — `npm test` → новый тест FAIL (функции нет).
- [ ] **Шаг 3: реализация** `lib/conversationActivity.js` + вызовы: jobPrepare (обычное сообщение: content = текст или '(вложение)'; ветка edit: обновить title только если текущий title === старый контент slice 80, иначе только activity), jobFinalize (content = answer_text), jobStop (content = job.answer_text).
- [ ] **Шаг 4: `npm test`** — PASS (включая старые).
- [ ] **Шаг 5: Commit** — `git commit -m "Очередь: активность и автоназвание диалога как в старом потоке"`.

### Task 3: Никаких пустых чатов при отказе очереди (Этап 1)

**Files:**
- Modify: `tgcloud/lib/jobStart.js` (startQueuedTurn)
- Test: `tests/queue-empty-chat.test.js` (новый)

- [ ] **Шаг 1: тест** — сид: квоты исчерпаны (active jobs на лимите), новый запрос без conversationId → ожидание: ошибка QUEUE_FULL, созданный `newConversationForRequest` диалог удалён (NOT EXISTS messages AND NOT EXISTS jobs); при существующем conversationId диалог НЕ удаляется; когда waiting-резерв сработал (Task 1) — диалог остаётся с сообщением.
- [ ] **Шаг 2: запуск** — FAIL.
- [ ] **Шаг 3: реализация** — в startQueuedTurn в ветках `throw error("QUEUE_FULL"...)` и `throw new Error("Не удалось сохранить сообщение...")`: если `created===true` — `DELETE FROM conversations WHERE id=:id AND tg_id=:tgId AND NOT EXISTS (SELECT 1 FROM messages ...) AND NOT EXISTS (SELECT 1 FROM jobs ...)`.
- [ ] **Шаг 4: `npm test`** — PASS.
- [ ] **Шаг 5: Commit** — `git commit -m "Очередь: пустой чат при отказе квоты не остаётся в списке"`.

### Task 4: Полные метаданные финала через buildMeta (Этап 2)

**Files:**
- Modify: `tgcloud/lib/jobFinalize.js` (finalizeJob строит meta, когда параметр null), `tgcloud/lib/jobIngestStandalone.js` (финал вливает answered-вопрос в result.ask)
- Test: `tests/jobs-finalize.test.js`, `tests/jobs-ingest.test.js` (расширить)

**Interfaces:**
- Consumes: `buildMeta({started, model, usage, reasoningEffort, thinking, error, ask, trace})` из `lib/chat.js`.
- Produces: meta финального assistant-сообщения: `model`, `reasoningEffort`, `latencyMs`, `thinking`, `tokens{prompt,completion,total}`, `ask{state,questions,answers,answeredAt}`.

- [ ] **Шаг 1: тест ingest** — финал при `row.question.state='answered'` сохраняет `result.ask={...question}` (state/answers/answeredAt), question очищается.
- [ ] **Шаг 2: тест finalize** — job `result_ready`, `input_snapshot='{"payload":{"model":"m1","opts":{"reasoningEffort":"high"}}}'`, `result={content:"ок",thinking:"мысли",usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15},ask:{state:"answered",questions:[...],answers:[...],answeredAt:123}}`, `created_at=now-5000` → вставленное сообщение имеет `meta.model='m1'`, `meta.reasoningEffort='high'`, `meta.tokens.prompt=10`, `meta.latencyMs>=5000`, `meta.thinking='мысли'`, `meta.ask.state='answered'`; повтор finalize не создаёт второе сообщение.
- [ ] **Шаг 3: запуск** — FAIL.
- [ ] **Шаг 4: реализация** — ingest: в ветке final, если `row.question?.state==='answered'`, `patch.result={...finalResult, ask: row.question}`; finalizeJob: `if (meta == null) meta = buildMeta({ started: Date(job.created_at)||Date.now(), model: job.inputSnapshot?.payload?.model ?? null, usage: job.result?.usage ?? null, reasoningEffort: job.inputSnapshot?.payload?.opts?.reasoningEffort ?? null, thinking: thinking, ask: job.result?.ask ?? null })` (thinking уже собирается).
- [ ] **Шаг 5: `npm test`** — PASS.
- [ ] **Шаг 6: Commit** — `git commit -m "Финал очереди: полные метаданные ответа через buildMeta"`.

### Task 5: Пустой финал — ошибка, не пустое сообщение (Этап 3)

**Files:**
- Modify: `tgcloud/lib/jobFinalize.js` (INSERT_FINAL_SQL guard + empty→error)
- Test: `tests/jobs-finalize.test.js` (расширить)

- [ ] **Шаг 1: тест** — job `result_ready`, `answer_text=''` (или из пробелов), `error IS NULL`, thinking пустой → finalize НЕ вставляет сообщение, job → `error`, turn → `status='error'`, `error='Ответ не получен. Попробуйте отправить сообщение ещё раз.'`; финал с thinking, но без текста — трассу пишет Task 6 (здесь достаточно: пустого сообщения нет).
- [ ] **Шаг 2: запуск** — FAIL.
- [ ] **Шаг 3: реализация** — `INSERT_FINAL_SQL`: добавить `AND length(trim(j.answer_text))>0`; в finalizeJob до INSERT: если `status='result_ready' AND error IS NULL AND length(trim(coalesce(answer_text,'')))=0` → `UPDATE jobs SET error='Ответ не получен. Попробуйте отправить сообщение ещё раз.' WHERE ...status='result_ready' AND error IS NULL` (далее MARK_FAILURE/PROJECT_FAILURE отработают).
- [ ] **Шаг 4: `npm test`** — PASS. **Шаг 5: Commit** — `git commit -m "Финал очереди: пустой ответ завершает ход ошибкой"`.

### Task 6: Трасса ошибки/остановки с метаданными и частичным текстом (Этап 2+3)

**Files:**
- Modify: `tgcloud/lib/jobFinalize.js` (TRACE_FAILURE_SQL + вызов), `tgcloud/lib/jobStop.js` (SAVE_STOPPED_SQL получает meta), `tgcloud/lib/agent/turn.js` (saveStoppedJobThinking — дешёвая идемпотентность)
- Test: `tests/jobs-finalize.test.js`, `tests/jobs-stop.test.js`, `tests/ownership.test.js` (расширить)

**Interfaces:**
- Produces: `traceFailureJob({job,tgId})` — вставка assistant-сообщения с `meta.trace='error'` (или 'stopped' в STOP-пути), meta = buildMeta({started, model, effort, thinking, error: humanizeResultError(job.error), ask, trace}); guard: владелец+диалог+history_version+входное сообщение+`ON CONFLICT(job_id,role) DO NOTHING`.

Правило записи (как старый saveTurnTrace): пишем ТОЛЬКО если есть частичный текст, thinking или вопросы; иначе ничего.
- [ ] **Шаг 1: тест ошибки** — job `error` с частичным `answer_text='часть'` и thinking → появляется одно assistant-сообщение content='часть', `meta.trace='error'`, `meta.error` человеческий, `meta.thinking` заполнен; повторный finalize — дубля нет; job error БЕЗ текста/thinking/вопросов — сообщение не создаётся; turn.answer_message_id проставлен.
- [ ] **Шаг 2: тест остановки** — SAVE_STOPPED_SQL вставляет сообщение с meta (trace='stopped', thinking, ask из question если есть); saveStoppedJobThinking при уже сохранённой meta не делает лишних UPDATE (rowsAffected=0 на второй вызов).
- [ ] **Шаг 3: тест изоляции** — trace-вставка с чужим tgId/conversation не проходит.
- [ ] **Шаг 4: запуск** — FAIL. **Шаг 5: реализация.** **Шаг 6: `npm test`** — PASS. **Шаг 7: Commit** — `git commit -m "Очередь: частичный результат и размышления сохраняются при ошибке и остановке"`.

### Task 7: Согласовать лимиты размера телефон/сервер (Этап 3)

**Files:**
- Modify: `phone/agent.mjs` (eventEmitter final/error), `AGENT_VERSION` bump
- Test: `tests/phone-runtime.test.js` (расширить), `tests/jobs-ingest.test.js` (финал без text сохраняет стрим)

**Правило (единое):** телефон НИКОГДА не создаёт событие журнала больше `maxEventBytes` (1 МБ); финал/ошибка несут только то, чего нет в стриме.
- Отслеживать в `acc`: `flushedContentLen`/`flushedThinkingLen` — длина content/thinking последнего УСПЕШНОГО ингеста.
- final-событие: `text = fullText.length > acc.flushedContentLen ? fullText : null` (аналогично thinking); `result` без дублирования: `{model, usage, thinking}` — content в result не дублируем (сервер берёт текст из стрима/поля text). Если fullText целиком не уходит в лимит (теоретически > 1 МБ хвост) — событие собирается так, чтобы уложиться: сначала text, остаток лимита — thinking.
- error-событие: text по тому же правилу; error ≤ 4000 (уже так).
- Сервер уже принимает `text/thinking == null` в финале (patch.answerText сохраняется) — покрыть тестом.
- [ ] **Шаг 1: тест телефона** — flushDecision/инжест-мок: после успешного стрима final-событие не содержит text/thinking (равны flushed), содержит result с usage/model; при неуспешном последнем флаше финал несёт полный текст; событие всегда ≤ maxEventBytes.
- [ ] **Шаг 2: тест сервера** — ingest final с `text:null, thinking:null, result:{usage,model}` → `answerText` остался от стрима, `result.thinking` не затёрт, status='result_ready'.
- [ ] **Шаг 3: запуск** — FAIL. **Шаг 4: реализация в phone/agent.mjs + bump `AGENT_VERSION` (v45→v46).** **Шаг 5: `npm test`** — PASS. **Шаг 6: Commit, БЕЗ push** — релиз телефона выпускается push'ем; push только на Этапе 10 с разрешения владельца.

### Task 8: Открытие чата не зависит от фонового опроса (Этап 4)

**Files:**
- Create: `src/lib/openChat.js`
- Modify: `src/App.jsx` (handleOpenConversation)
- Test: `tests/open-chat.test.js` (новый, чистые функции)

**Interfaces:**
- Produces: `resolveOpenSync({ synced, timedOut })` → `{ ok: true }` всегда для истории (sweep-fail не роняет открытие); `mergeFinalIntoHistory(messages, finals)` → лента с гарантированными финалами (Task 9).

- [ ] **Шаг 1: тест** — `resolveOpenSync` при `synced=false` возвращает ok (история применяется); при обрыве/чужом ответе — тоже; только транспортная ошибка `fetchHistory` даёт restoreFailed.
- [ ] **Шаг 2: запуск** — FAIL. **Шаг 3: реализация** — в App.jsx: `const hist = await fetchHistory(id)` отдельно; `synced = await Promise.race([sweepResult, delay(8000).then(()=>false)])`; при `!synced` — история всё равно применяется (без throw), серверBusy уже показывает статус.
- [ ] **Шаг 4: `npm test` + `npm run build`** — PASS. **Шаг 5: Commit** — `git commit -m "Mini App: история чата грузится независимо от фонового опроса"`.

### Task 9: Финал не теряется при открытии (анти-устаревший снимок) (Этап 4)

**Files:**
- Modify: `src/lib/openChat.js` (+mergeFinalIntoHistory), `src/App.jsx` (finalMessagesRef: turnId→message при обработке done; после setMessages(hist) — merge недостающих финалов)
- Test: `tests/open-chat.test.js`

- [ ] **Шаг 1: тест** — hist без финала + finals с сообщением того же turnId → merge добавляет сообщение (по id, без дублей); hist уже содержит финал → без изменений; чужой conversationId → не примешивается.
- [ ] **Шаг 2: запуск** — FAIL. **Шаг 3: реализация.** **Шаг 4: `npm test` + `npm run build`** — PASS. **Шаг 5: Commit** — `git commit -m "Mini App: финал хода не пропадает при перезагрузке ленты"`.

### Task 10: «Не отправлено» с повтором потерянного запроса (Этап 5)

**Files:**
- Create: `src/lib/failedSend.js` (чистый хелпер)
- Modify: `src/App.jsx` (handleSend catch — пометка вместо удаления)
- Test: `tests/open-chat.test.js` (или новый `tests/failed-send.test.js`)

**Interfaces:**
- Produces: `markFailedSend(messages, tmpId, reason)` — возвращает ленту, где tmp-сообщение получило `meta.failed=true, meta.failReason=reason`; повторная отправка (`handleSend(..., previous)`) использует тот же `requestId` (идемпотентность `uidx_jobs_owner_request`), успешный send убирает failed-сообщения (фильтр уже есть).

- [ ] **Шаг 1: тест** — ошибка после ретраев: сообщение остаётся с failed/failReason; DELIVERY_UNKNOWN — тоже; повтор с previous → тот же requestId; после успеха failed-сообщение исчезает.
- [ ] **Шаг 2: запуск** — FAIL. **Шаг 3: реализация** — в handleSend catch заменить `setMessages(prev.filter(...))` на `setMessages(prev => markFailedSend(prev, tmpId, errorText(e)))`; lastSent не удалять. **Шаг 4: `npm test` + `npm run build`** — PASS. **Шаг 5: Commit** — `git commit -m "Mini App: неотправленное сообщение остаётся с кнопкой Повторить"`.

### Task 11: Кнопка «Стоп» не зависает (stopPending) (Этап 5)

**Files:**
- Modify: `src/App.jsx` (handleStopTurn), `src/components/Chat.jsx` (stageOf — состояние stopping)
- Test: `tests/open-chat.test.js` (чистый хелпер `applyStopResponse`)

- [ ] **Шаг 1: тест** — ответ `{status:'generating',stopPending:true}` → ход остаётся в turnMap со статусом 'stopping' (UI: «Останавливаю…», кнопка Стоп неактивна); ответ `{status:'stopped'}` → ход удалён, stoppedAt; terminal от sweep снимает stopping.
- [ ] **Шаг 2: запуск** — FAIL. **Шаг 3: реализация.** **Шаг 4: `npm test` + `npm run build`** — PASS. **Шаг 5: Commit** — `git commit -m "Mini App: остановка хода показывает честное состояние до подтверждения"`.

### Task 12: Отмена вопросов живого задания (Этап 6)

**Files:**
- Modify: `tgcloud/lib/agent/turn.js` (cancelAsk/cancelAskForConversation — сначала задание), `tgcloud/lib/jobQuestion.js` (+`cancelJobQuestion`)
- Test: `tests/jobs-question.test.js` (расширить)

**Interfaces:**
- Produces: `cancelJobQuestion({turnId|conversationId, tgId})` — находит job (waiting_question, question.state='asked', связь владельца/диалога/turn), `json_set(question,'$.state','cancelled')` + `stopJob({turnId,tgId})`.

- [ ] **Шаг 1: тест** — cancelAsk по turnId задания: question → 'cancelled', job → stopped (частичный текст сохранён Task 6); cancelAskForConversation находит задание диалога; ответ наcancelled-карточку обычным сообщением не ломается; старый путь turns не регрессировал.
- [ ] **Шаг 2: запуск** — FAIL. **Шаг 3: реализация.** **Шаг 4: `npm test`** — PASS. **Шаг 5: Commit** — `git commit -m "Очередь: отмена карточки вопросов останавливает задание"`.

### Task 13: Вопрос переживает остановку задания (Этап 6)

**Files:**
- Modify: `tgcloud/lib/jobStop.js` (STOP_JOB_SQL — не обнулять question)
- Test: `tests/jobs-stop.test.js` (расширить), `tests/agent-errors.test.js` не трогать

- [ ] **Шаг 1: тест** — stop задания в waiting_question: `question` сохраняется (state остаётся 'asked'), sweep возвращает askUser → клиент показывает idle-карточку; done-путь по-прежнему обнуляет question (LINK_FINAL_SQL без изменений); expireQuestions по-прежнему переводит просроченный вопрос в expired.
- [ ] **Шаг 2: запуск** — FAIL. **Шаг 3: реализация** — STOP_JOB_SQL: убрать `question=NULL`. **Шаг 4: `npm test`** — PASS. **Шаг 5: Commit** — `git commit -m "Очередь: вопросы остаются доступными после остановки задания"`.

### Task 14: Пользовательские настройки инструментов (Этап 6)

**Files:**
- Modify: `tgcloud/lib/agent/chain.js` (chatTask — users.tools → task.tools), `tgcloud/lib/jobPrepare.js` (payload переносит task.tools), `tgcloud/lib/legacyRecovery.js` (payload переносит tools)
- Test: `tests/chain-tools.test.js` (новый), `tests/jobs-prepare.test.js` (расширить)

**Interfaces:**
- Produces: `task.tools: string[]` (подмножество `["web_search","open_url","calculator","datetime","file_inspect"]` по `users.tools`, `prefs?.[n] !== false`); телефон фильтрует (`filterAllowedTools`) — изменений на телефоне не требуется.

- [ ] **Шаг 1: тест** — `users.tools={web_search:false}` → chatTask.tools без web_search; `tools=null` → поля tools нет (всё включено); payload задания содержит tools; skills (read_skill/visualize/ask_user) фильтром users.tools не затрагиваются.
- [ ] **Шаг 2: запуск** — FAIL. **Шаг 3: реализация.** **Шаг 4: `npm test`** — PASS. **Шаг 5: Commit** — `git commit -m "Очередь: задание уважает пользовательские настройки инструментов"`.

### Task 15: Автосжатие истории в очереди (Этап 7)

**Files:**
- Modify: `tgcloud/lib/jobPrepare.js` (resumePreparingJob → compactIfNeeded перед сборкой payload)
- Test: `tests/jobs-prepare.test.js` (расширить)

- [ ] **Шаг 1: тест** — несжатая история > 600 000 токенов (по CHARS_PER_TOKEN) → при подготовке задания отправлен checkpoint-таск на телефон (fetch /task с kind=checkpoint), задание активируется; телефон недоступен (send падает) — подготовка не падает (compacted тихо пропущен); ручное сжатие (compaction.upto) не конфликтует: курсор/события согласованы (resolveCheckpoint staleness).
- [ ] **Шаг 2: запуск** — FAIL. **Шаг 3: реализация.** **Шаг 4: `npm test`** — PASS. **Шаг 5: Commit** — `git commit -m "Очередь: автосжатие длинной истории при подготовке задания"`.

### Task 16: Изоляция и дешёвые повторные записи (Этап 9)

**Files:**
- Modify: `tgcloud/lib/agent/turn.js` (saveStoppedJobThinking — ранний выход), `tgcloud/tasks/jobRecover.js` (recoverStoppedProjection уже адресный — проверить)
- Test: `tests/ownership.test.js` (расширить), `tests/jobs-stop.test.js`

- [ ] **Шаг 1: тест** — повторный sweep остановленного задания не пишет в БД (апдейты с rowsAffected=0; guard: message уже имеет meta.thinking/trace); все SQL-операторы задач 2–6/12–13 при чужом tgId/conversationId дают 0 изменений (матрица ownership).
- [ ] **Шаг 2: запуск** — FAIL (где не покрыто). **Шаг 3: реализация** — guard-условия в UPDATE (WHERE NOT EXISTS по meta), ранний SELECT. **Шаг 4: `npm test`** — PASS. **Шаг 5: Commit** — `git commit -m "Очередь: изоляция владельца во всех новых операторах и опрос без лишних записей"`.

### Task 17: Восстановление существующих данных (Этап 8)

**Files:**
- Create: `tgcloud/endpoints/adminRepairChats.js`
- Test: `tests/admin-repair.test.js` (новый, песочница)

**Interfaces:**
- Produces: эндпоинт `adminRepairChats` (guard `ADMIN_TG_IDS`, как adminSetSetting), идемпотентный, возвращает счётчики `{titles, activity, meta}`. Только UPDATE существующих записей; никаких INSERT удалённых ответов; только записи с подтверждённой связью (владелец+диалог+задание+сообщение).

- [ ] **Шаг 1: тест** — сид: диалог с сообщениями и `title=NULL` → title = первые 80 символов первого user-сообщения; `title='Мой чат'` → не тронуто; `title='Новый диалог'` → заменено; `updated_at` = max(messages.created_at)/1000 (сек); финальное assistant-сообщение с `meta IS NULL` и связанным done-заданием получает model/tokens/thinking из `jobs.input_snapshot.payload` и `jobs.result`; сообщение без связи с заданием (job_id=NULL) — не тронуто; regenerated-хвост (удалённые сообщения) не восстанавливается (нет INSERT); повторный вызов — счётчики 0.
- [ ] **Шаг 2: запуск** — FAIL. **Шаг 3: реализация** — три UPDATE (titles, activity, meta через `UPDATE messages ... FROM jobs j, conversations c` с полными guard'ами), not-admin → FORBIDDEN. **Шаг 4: `npm test`** — PASS. **Шаг 5: Commit** — `git commit -m "Админ: восстановление названий, активности и метаданных существующих чатов"`.

### Task 18: Единая финальная приёмка (Этап 10) — требует разрешения владельца

**Files:**
- Create: `docs/superpowers/plans/2026-12-30-chat-acceptance.md`

- [ ] **Шаг 1: составить перечень** всех прежних возможностей чатов (отправка/стрим/стоп/повтор/правка/регенерация/вопросы/сжатие/список/открытие/удаление/черновики Telegram/метаданные) и сопоставить с реализацией + тестом из задач 1–17.
- [ ] **Шаг 2: прогоны** — `node --check` всех изменённых файлов; `npm test` (весь набор); `npm run build`; `npm run preview` + встроенный браузер `http://localhost:4173/` — смоук: отправка сообщения, стрим, стоп, открытие списка/чата.
- [ ] **Шаг 3: СТОП-точка.** Деплой (`npm run deploy`), миграция (без изменений схемы — не требуется), push серверных файлов, вызов `adminRepairChats`, push `phone/agent.mjs` (релиз v46) и итоговый живой прогон хода до `done` — **только после прямого разрешения владельца.** После деплоя: убедиться, что git чист, при необходимости докоммитить артефакты правок.

## Self-Review

- **Spec coverage:** Этап 1 → задачи 1–3; Этап 2 → задачи 4, 6; Этап 3 → задачи 5–7; Этап 4 → задачи 2 (сортировка по updated_at), 8–9 (черновики диалогов уже per-key — сохранены); Этап 5 → задачи 10–11, 3 (одно активное задание — uidx сохранён); Этап 6 → задачи 12–14; Этап 7 → задачи 15, 4 (счётчик токенов), 5 (сброс контекста при правке/регенерации уже в RESET_JOB_HISTORY_SQL — покрыт тестами jobs-rewind); Этап 8 → задача 17; Этап 9 → задача 16; Этап 10 → задача 18. Гэпов нет.
- **Step scan:** каждый шаг — одно действие с проверяемым результатом; сигнатуры заданы; тел нет, кроме точных SQL/правил из спека.
- **Type consistency:** `touchConversation`, `traceFailureJob`, `cancelJobQuestion`, `resolveOpenSync`, `mergeFinalIntoHistory`, `markFailedSend`, `applyStopResponse` — имена едины между задачами.
- **Review Focus:** каждая строка имеет тест в своей задаче (дубли — задачи 4–6; названия — 2; пустые — 5–6; открытие — 8; изоляция — 16–17).
- **Proportion:** план короче объёма изменений; код не переписан в план.
