# Дизайн: MCP-подключения GitHub и Gmail + хранение ключей + скиллы

Дата: 2026-12-05. Статус: на утверждении владельца.
Решения владельца: полноценный MCP-клиент на телефоне (Streamable HTTP к официальным
серверам), чтение + действия (issues/комментарии в GitHub, отправка писем Gmail),
GitHub App с гранулярными правами; фича для ВСЕХ пользователей бота;
еженедельное переподключение Gmail принято на старте (без верификации Google).

## Зачем это

Пользователи SAWAP подключают свои GitHub и Gmail, и агенты работают с ними
напрямую: читают репозитории и код, создают issues и комментарии, ищут и
отправляют письма. Токены пользователей хранятся так, чтобы утечка БД не давала
нигде ничего. Настройки и использование — на уровне мировых агентских харнесов:
подключение сервисов, статус, отключение, плюс раздел скиллов, обучающих модель
работе с этими инструментами.

## Цели / не-цели / анти-цели

**Цели:**
- OAuth-подключение GitHub (GitHub App, гранулярные права, выбор репозиториев
  при установке) и Gmail (Google OAuth) из Mini App.
- MCP-клиент на телефоне: Streamable HTTP к официальным серверам
  `https://api.githubcopilot.com/mcp/` (GitHub) и
  `https://gmailmcp.googleapis.com/mcp/v1` (Gmail), Bearer-токен пользователя.
- Шифрование токенов в SQLite (AES-256-GCM), никакие токены не покидают сервер
  в открытом виде (кроме краткоживущего access-токена в задании телефону).
- Настройки в Mini App: раздел «MCP-сервисы» (подключение/статус/отключение)
  и под ним раздел «Скиллы».
- Скиллы: официальный скилл-формат (frontmatter + инструкция), составлены из
  официальных документаций серверов; включенные скиллы попадают в системный
  промпт хода.

**Не-цели (сейчас):** другие MCP-сервисы (Supabase/Vercel/Яндекс — архитектура
готова, подключение позже); команды/организации GitHub; вложения в письмах;
календарь; общий store скиллов со стороны пользователей.

**Анти-цели (что считаем провалом даже при работающей фиче):**
- токены открытым текстом в БД/логах/фронтенде;
- секреты в таблице `settings`;
- клиентские OAuth-секреты в бандле Mini App;
- передача refresh-токенов на телефон.

## Constraints (реальность платформы)

- Telegram Serverless: изолят V8, исходящий HTTP только через SDK `fetch`;
  файлы не читаются; npm-зависимости серверных модулей отсутствуют.
- Платформа проверяет Telegram initData до вызова любого эндпоинта — публичных
  HTTP-колбэков не существует.
- Изолят никогда не ждёт модель >30 с; задания телефону асинхронные
  (`sendTaskAsync`), стрим на телефоне, продвижение — `sweepTurns`.
- Единственный вход телефона: вебхук `POST <phone>/task` с `X-SAWAP-KEY`.
- Секреты сервера — только `.env` → `secrets.js` (вшивается при деплое,
  в бандл фронтенда не попадает, после деплоя с диска удаляется).
- Телефон: один файл без npm-зависимостей; релиз = push с bump `AGENT_VERSION`.
- `startapp` deep-link: `A-Za-z0-9_-`, ≤ 512 символов (Bot API 6.8+); Mini App
  запускается с initData и `start_param`.

## Подходы (рассмотренные)

### A. Канал возврата OAuth-кода (критическая развилка)

1. **Публичный callback-эндпоинт на сервере** — отклонён: платформа проверяет
   initData на каждом эндпоинте, публичных путей нет.
2. **Device Flow** — отклонён: GitHub Apps device flow не поддерживают
   (только классические OAuth Apps); у Google device flow недоступен для
   произвольных веб-клиентов.
3. **Loopback-сервер OAuth на телефоне** — отклонён: все токены всех
   пользователей проходили бы через память телефона владельца и обмен секретами
   пришлось бы дублировать на телефоне; phone offline = подключение невозможно.
4. **Возврат через t.me deep-link (выбрано).** redirect_uri = адрес Mini App
   (`https://app8872967138.tgcloud.ai/`), регистрируется в GitHub App и
   Google-клиенте. OAuth-страница открывается в браузере (`tg.openLink`);
   после авторизации браузер попадает на Mini App URL с `?code&state`; SPA в
   режиме колбэка (без initData) мгновенно перенаправляет на
   `https://t.me/<bot>?startapp=cb_<base64url(state|code)>` — Telegram запускает
   Mini App с initData и start_param (512 символов хватает с запасом), SPA
   парсит payload и вызывает initData-эндпоинт `oauthCallback`. Обмен кода на
   токены делает сервер (client_secret в secrets.js). State одноразовый,
   HMAC-подписанный, привязан к tg_id+service, TTL 10 минут — CSRF и подмена
   исключены; initData-пользователь обязан совпасть с tg_id в state.

### B. Хранение токенов

1. Открытый текст — отклонено (анти-цель).
2. **AES-256-GCM с ключом в secrets.js (выбрано).** Ключ `OAUTH_ENC_KEY`
   (32 байта, base64) в `.env`; шифрование через WebCrypto `crypto.subtle`
   (проверяется живым пробником; при отсутствии — компактный pure-JS AES-GCM
   без npm). Случайный 12-байтный IV на каждую запись; AAD привязывает
   шифротекст к `tg_id|service|field` — перенесённый в чужую строку шифротекст
   не расшифруется. Дамп БД без задеплоенного кода бесполезен.
3. Envelope/KMS — невозможно в изоляте.

### C. Интеграция с агентом

Выбрано владельцем: полноценный MCP-клиент на телефоне (Streamable HTTP,
JSON-RPC: initialize → tools/list → tools/call). Основа — MCP-клиент из коммита
`6e7be88` (v11, удалён в v12), адаптируется: адреса серверов фиксированные,
токены приходят в задании (не из конфига телефона), кэш tools/list на время
задачи.

## Части решения (как решили)

### 1. БД (миграция `tgcloud/schema.js`)

- `user_oauth`: `tg_id`, `service` ('github'|'gmail'), `enc` (json: шифротексты
  access/refresh + IV), `scope`, `account_label` (НЕ секрет — логин/имя для UI),
  `status` ('ok'|'needs_reauth'), `expires_at`, `created_at`, `updated_at`;
  `UNIQUE(tg_id, service)`.
- `oauth_pending`: `state`, `tg_id`, `service`, `nonce`, `created_at`,
  `consumed_at` — одноразовые состояния OAuth (TTL 10 мин, чистятся лениво).
- `users.skills` (json): массив id включенных скиллов; null = дефолт.
- Секреты в `settings` по-прежнему отклоняются whitelist'ом (`adminSetSetting`).

### 2. Шифрование (`tgcloud/lib/crypto.js`)

- WebCrypto AES-256-GCM; ключ из `secrets.js` (`OAUTH_ENC_KEY`).
- `encryptField(tgId, service, field, plaintext) → {iv, ct}` (base64);
  `decryptField(...)` c AAD `${tgId}|${service}|${field}`.
- HMAC-ключ для state выводится из `OAUTH_ENC_KEY` (HKDF-подобный вывод —
  отдельная ветка ключа), чтобы не плодить секреты в .env.
- Функции чистые и покрыты тестами (Node `crypto.webcrypto`).

### 3. Эндпоинты (сервер, все initData-защищены)

- `mcpStatus` → { services: { github: {status, accountLabel, scope, needsReauth},
  gmail: {...} }, skills: [{id, title, description, enabled, requiresService}] }.
- `oauthStart` {service} → создаёт pending-state, возвращает authorize URL
  (GitHub: `https://github.com/login/oauth/authorize?client_id&redirect_uri&state`;
  Google: `.../o/oauth2/v2/auth?client_id&redirect_uri&state&scope&access_type=offline&prompt=consent`).
- `oauthCallback` {payload} — проверка HMAC state + совпадение initData-пользователя,
  обмен кода (`client_secret` из secrets.js), шифрование, запись; state сгорает.
- `oauthDisconnect` {service} — удаление строки + best-effort revoke
  (GitHub: `DELETE /applications/{client_id}/token`; Google: `oauth2.googleapis.com/revoke`).
- `skillsToggle` {id, enabled}.

### 4. Токены: жизненный цикл

- GitHub App user access token: 8 ч + refresh_token (6 мес); обновление сервером
  (`grant_type=refresh_token`, client_id+client_secret), только зашифрованные
  значения перезаписываются.
- **Установка GitHub App — часть флоу подключения (решение агента).**
  User-to-server токен видит только репозитории, где App установлен. После
  OAuth-авторизации сервер проверяет `GET /user/installations` с токеном
  пользователя; если установок нет (или список репозиториев пуст) — `mcpStatus`
  возвращает `installed: false`, и UI показывает «Выбрать репозитории» со
  ссылкой на страницу установки App (slug приходит от владельца вместе с
  Client ID/Secret). Состояния: не подключено / подключено без установки /
  подключено и установлено.
- Gmail: access 1 ч + refresh_token; обновление сервером.
- При invalid_grant → `status='needs_reauth'`, в UI «Переподключить».
- В задание телефону (`chain.js` → payload) добавляется `mcp: { github: "<access>",
  gmail: "<access>" }` — только подключенные сервисы, только access-токены.
  Refresh-токены на телефон не едут никогда.

### 5. Телефон-агент v14 (`phone/agent.mjs`, bump версии = релиз)

- MCP-клиент Streamable HTTP (из `6e7be88`): initialize/tools/list/tools/call,
  JSON и SSE-ответы, `Mcp-Session-Id`.
- Серверы: фиксированный реестр `MCP_SERVERS = { github: url, gmail: url }`.
- Токены только из `task.mcp` — в памяти, не пишутся на диск, в логи не
  попадают (логи проходят через redact: любые `gho_`/`ya29.`-подобные
  последовательности и заголовки Authorization вырезаются).
- Инструменты с префиксами `mcp_github__*` / `mcp_gmail__*`; allowlist на
  телефон (curated, ~12–18 инструментов на сервис: репо/файлы/поиск/issues
  чтение+создание+комментарий, PR чтение; Gmail: поиск/чтение/отправка/ответ/
  черновик — изменение меток писем в allowlist не входит, чтение меток
  покрывается `gmail.readonly`). Скоупы Gmail: `gmail.readonly` +
  `gmail.compose` (черновики требуют compose, одного send мало) + `gmail.send`.
  Не вошедшее в allowlist модели не показывается (бюджет контекста).
- Elicitation (Gmail `/mcp/v1` может запрашивать подтверждение формы):
  клиент отвечает auto-accept на elicitation, привязанные к выполняемому
  вызову; живой пробник при внедрении решает, требуется ли elicitation для
  `send_message`; если Google требует интерактива — переход на `/mcp/v1self`
  (без отправки) фиксируется как деградация с отдельным решением владельца.
- Лимиты результатов как у keenable: ≤ 12 000 символов на результат,
  сумма ≤ 40 000, ≤ 5 раундов; 5-й раунд без tools. Контент результатов —
  `untrusted` (анти-инъекция уже в системе).
- Темп флашей стрима не меняется (лимит manage/run).

### 6. Настройки Mini App («уровень мировых харнесов»)

- Существующий попап «+» → MCP расширяется до шторки «MCP-сервисы»:
  - секция «Сервисы»: карточки GitHub и Gmail — статус (подключено/нет,
    аккаунт), кнопки «Подключить» (→ oauthStart → tg.openLink) и
    «Отключить» (→ oauthDisconnect);
  - секция «Скиллы» под сервисами: список скиллов с тумблерами; скилл,
    требующий неподключенный сервис, показывает подсказку.
- Токены в UI не показываются никогда — только статус и аккаунт.

### 7. Скиллы

- Формат: официальный Agent Skills (frontmatter name/description + тело).
- Источник: официальных скиллов «использования GitHub/Gmail MCP» не существует
  (в `anthropics/skills` — 19 скиллов про документы/разработку, mcp-builder —
  про создание серверов). Скиллы составляются из официальных документаций
  (`github/github-mcp-server` — инструменты и паттерны; Google Workspace MCP —
  скоупы и инструменты) и кладутся в репозиторий:
  - `github-work` — работа с репозиториями, кодом, issues;
  - `gmail-work` — поиск, чтение, отправка писем.
- Реестр: `tgcloud/lib/skills.js` (текст) + метаданные отдаются `mcpStatus`;
  сервер добавляет тела включенных скиллов в системный промпт хода
  (`buildLlmMessages`), бюджет суммарно ≤ 4 000 символов.
- Подключение сервиса автоматически включает его скилл (пользователь может
  выключить).

### 8. Что делает владелец (без этого фича не включается)

- GitHub: создать GitHub App (Homepage/Callback = Mini App URL; права:
  Contents RW, Issues RW, Pull requests R, Metadata R, Email addresses R;
  «Request user authorization (OAuth user access tokens)» + «Expire user
  authorization tokens»; webhooks выключены; «Where can this app be
  installed? Any account» — установка любым пользователем) → прислать Client
  ID, Client Secret и slug App (для ссылки «Выбрать репозитории»).
- Google Cloud: OAuth-клиент (Web application, флаг «AI-powered agent»,
  Personal mode onboarding без верификации), redirect = Mini App URL,
  scopes `gmail.readonly`, `gmail.compose`, `gmail.send` → прислать Client ID
  и Client Secret. ВАЖНО: в testing-статусе refresh-токены Google сгорают за
  7 дней — решение о публикации/верификации приложения влияет на UX
  (см. открытый вопрос №2).
- `.env` (только владелец): `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`,
  `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OAUTH_ENC_KEY` (значение
  генерирует агент и печатает для вставки).

## Что остаётся строителю

- Проверка живым пробником: `crypto.subtle` в изоляте; elicitation на
  `/mcp/v1`; фактический доступ user-to-server токена GitHub к приватным
  репозиториям установки (ожидание: требуется установка App на репозитории).
- Политика отката при отказе официального MCP-сервера принять токен
  (решает владелец — открытый вопрос №1): по умолчанию — стоп и вопрос
  владельцу, самовольный откат на REST/OAuth App запрещён.
- Разбивка на задачи, порядок и тесты — в плане (writing-plans).
- Точные формулировки скиллов — по официальным документациям при реализации.

## Решения владельца по открытым вопросам

1. **Фича для всех пользователей бота.** GitHub App создаётся публично
   устанавливаемым (любой пользователь выбирает свои репозитории при
   установке); Google-клиент рассчитан на произвольных пользователей
   (testing-режим, согласие по каждому). Пробники — на аккаунте владельца,
   перед открытием всем — контрольный прогон на втором аккаунте.
2. **Gmail без верификации Google на старте.** Refresh-токен в testing-режиме
   живёт 7 дней: переподключение Gmail раз в неделю — принятая норма;
   карточка Gmail в настройках честно показывает состояние
   «Требует переподключения» (ветка needs_reauth). Публикация/верификация
   приложения Google — отдельное будущее действие владельца.
