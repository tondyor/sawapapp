# Приёмка восстановления чатов — перечень возможностей и сопоставление

План: `docs/superpowers/plans/2026-12-30-chat-restoration.md`. Диапазон: `0b06e12..9541916`.
Прогоны: `npm test` → 202 pass / 2 fail (преждесуществующие intro-branding, вне скоупа); `npm run build` ✓; esbuild-парсинг изменённых серверных файлов ✓; `node --check phone/agent.mjs` ✓.

## База (новая защищённая очередь)

| Возможность | Реализация | Тест |
|---|---|---|
| Заявка хранится при заполненной квоте (waitingCapacity) и продвигается при освобождении | `jobReservation.reserveWaitingJob/promoteWaitingJob`, `jobRecover` (доводит вход всех, продвигает одну) | jobs-waiting-capacity (6) |
| Одно активное задание на диалог | `uidx_jobs_active_conversation` | integration-queue, jobs-reservation |
| Идемпотентный повтор по requestId | `uidx_jobs_owner_request` + REQUEST_CONFLICT | integration-queue, jobs-waiting-capacity |
| Защищённый обмен с телефоном, динамическая квота | relay.js AES-GCM, PHONE_CAPACITY/lease/pull | relay-security, phone-security, dispatch-policy |

## Этап 1. Единый механизм сохранения сообщений

| Возможность | Реализация | Тест |
|---|---|---|
| Активность диалога при каждой записи | `conversationActivity.touchConversation` в jobPrepare/jobFinalize/jobStop | queue-conversation-activity (6) |
| Автоназвание по первому сообщению | TOUCH_CONVERSATION_SQL (`title IS NULL OR 'Новый диалог'`) | queue-conversation-activity |
| Пользовательские названия не перезаписываются | тот же SQL + follow-edit по совпадению со старым текстом | queue-conversation-activity |
| Правка двигает название за текстом | `touchTitleOnEdit` в edit-ветке resumePreparingJob | queue-conversation-activity |
| Нет пустых чатов при отказе очереди | waitingCapacity + `discardEmptyConversation` в jobStart (guard: нет сообщений и заданий) | queue-empty-chat (4) |

## Этап 2. Метаданные (buildMeta)

| Возможность | Реализация | Тест |
|---|---|---|
| Модель, уровень, токены, длительность | finalizeJob строит meta при meta==null (model/effort из payload, usage из result, latency из created_at) | queue-final-meta (5) |
| Размышления | buildMeta→capThinking (30k) | queue-final-meta |
| Вопросы и ответы | ingest вливает answered-вопрос в result.ask → meta.ask | queue-final-meta |
| Точный счётчик токенов панели | meta.tokens.prompt → ctxInfo (getHistory/sweep) | queue-final-meta + getHistory |

## Этап 3. Поток генерации

| Возможность | Реализация | Тест |
|---|---|---|
| Текст без дублирования больших данных | телефон: финал/ошибка несут только недостримленный хвост; result без content/thinking | phone-runtime (15) |
| Лимиты телефон/сервер согласованы | событие журнала ≤ maxEventBytes(1МБ); сервер принимает text/thinking=null и хранит стрим | phone-runtime + queue-final-meta |
| Частичный результат при обрыве | progress-события + TRACE_FAILURE_SQL/SAVE_STOPPED_SQL с meta | queue-trace (5) |
| Пустой ответ — ошибка, не пустое сообщение | EMPTY_ANSWER_SQL + INSERT_FINAL `length(trim)>0` | queue-final-meta |
| Черновики Telegram | телефон шлёт draftIdFor(turnId) для заданий; can_stop → stopped_message_generation → stopTurn | handlers/stopped_message_generation (без изменений) |

## Этап 4. Список и открытие чатов

| Возможность | Реализация | Тест |
|---|---|---|
| Сортировка по последней активности | updated_at поддерживается очередью (Этап 1) → listConversations ORDER BY updated_at | queue-conversation-activity |
| Независимая загрузка истории | `openChat.openConversationHistory`: история применяется при любом исходе опроса | open-chat (8) |
| Анти-устаревший снимок | `mergeFinalIntoHistory` + finalMessagesRef | open-chat |
| Активная генерация после переоткрытия | sweepTurns возвращает активные задания → turnMap | integration-queue |
| Черновики на диалог | draftsRef keyed by activeKey (без изменений) | — |

## Этап 5. Повторная отправка и остановка

| Возможность | Реализация | Тест |
|---|---|---|
| Разделение повторов | потерянный запрос — same requestId + meta.failed/«Повторить» (`failedSend.markFailedSend`); сознательная регенерация — regenerate (новый ход) | failed-send (3) |
| «Стоп» не зависает | `turnControl.applyStopResponse`: stopPending → статус «stopping», UI «Останавливаю…», кнопка задизейблена | open-chat (3) |
| Повтор файлов без текста | startTurn/queue принимают attachments-only; повтор — тот же requestId | integration-queue |
| Частичный ответ + метаданные при остановке | SAVE_STOPPED_SQL пишет meta (model/effort/thinking/ask, trace='stopped') | queue-trace |
| Один незавершённый ход на диалог | uidx_jobs_active_conversation | jobs-reservation |

## Этап 6. Вопросы и действия модели

| Возможность | Реализация | Тест |
|---|---|---|
| Обработка вопросов на новой очереди | answerQuestion → findJobQuestion/saveJobAnswer (было) + cancelAsk → cancelJobQuestionByTurn/ByConversation | jobs-question (4) |
| Отмена вопросов | вопрос → cancelled, задание → stopJob | jobs-question |
| Вопросы в истории | user-сообщение meta.ask (jobPrepare), assistant meta.ask (finalize/trace) | queue-final-meta, queue-trace |
| Истечение ожидания | expireQuestions (10 мин) → QUESTION_TIMEOUT → трасса с meta.ask expired | queue-trace |
| Настройки инструментов | chain.userAllowedTools(users.tools) → payload.tools → filterAllowedTools | chain-tools (3) |

## Этап 7. Память и контекст

| Возможность | Реализация | Тест |
|---|---|---|
| Автосжатие в очереди | resumePreparingJob → compactIfNeeded (порог 600k токенов) | queue-compaction (2) |
| Точный счётчик | meta.tokens.prompt (Этап 2) | queue-final-meta |
| Ручное/авто сжатие согласованы | оба пишут checkpoint+checkpoint_upto; resolveCheckpoint гасит устаревшее | compaction.test, queue-compaction |
| Сброс контекста при правке/регенерации | RESET_JOB_HISTORY_SQL + rewindHistory | jobs-rewind, integration-rewind |
| Удалённые сообщения не в ответах | DELETE_JOB_TAIL_SQL + resolveCheckpoint staleness | jobs-rewind |

## Этап 8. Восстановление существующих данных

| Возможность | Реализация | Тест |
|---|---|---|
| Недостающие автоназвания | adminRepairChats REPAIR_TITLES_SQL | admin-repair (2) |
| Время активности по сообщениям | REPAIR_ACTIVITY_SQL | admin-repair |
| Метаданные из результатов заданий | REPAIR_META_SQL (связь done+answer_message_id+владелец+диалог) | admin-repair |
| Пользовательские названия и переписка целы | guard'ы title/только UPDATE | admin-repair |
| Удалённые при перегенерации не возвращаются | нет INSERT | admin-repair |

## Этап 9. Изоляция и надёжность

| Возможность | Реализация | Тест |
|---|---|---|
| Фильтрация владелец+диалог во всех обращениях | матрица 16 операторов | queue-ownership-sql (3), ownership (6) |
| Согласованное удаление сообщений, файлов, заданий | deleteConversation (без изменений) | ownership |
| Нет повторного появления старых результатов | uidx_job_delivery + dedupe на клиенте | jobs-finalize |
| Нет лишних записей при опросе остановленных | saveStoppedJobThinking ранний выход; recoverStoppedProjection адресный | queue-trace (5) |
| Защищённая связь с телефоном и динамическая очередь | без изменений (relay crypto + capacity) | relay-security, phone-security |

## Этап 10. Итоговый прогон — ЖДЁТ РАЗРЕШЕНИЯ ВЛАДЕЛЬЦА

1. `npm run deploy` (секреты из .env → tgcloud push; schema-миграций нет).
2. Вызов `adminRepairChats` (владелец из Mini App или manage/run).
3. `git push origin main` — серверные коммиты.
4. **Отдельное подтверждение**: push `phone/agent.mjs` выпускает релиз v47 на телефон (GitHub Actions → manage/run → телефон скачает по SHA).
5. Живой прогон: отправка сообщения в Mini App → стрим → финал → проверка метаданных/названия/активности; остановка; повтор; вопросы.
6. После деплоя убедиться, что git чист; недокоммиченные артефакты докоммитить.
