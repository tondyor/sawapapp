# Phone Auto-Update Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Релиз телефонного агента выкатывается автоматически: пуш в `main`, в котором изменилась версия агента, → GitHub Actions → наш сервер → телефон сам скачивает, проверяет и перезапускается с новой версией.

**Architecture:** GitHub Actions workflow на `push` в `main` сравнивает `AGENT_VERSION` в `phone/agent.mjs` между `github.event.before` и `github.event.after`. Если версия изменилась (явный выпуск) — вызывает `https://cloud.telegram.org/<appId>/manage/run` с самодостаточным модулем: модуль пишет релиз в `settings` (`PHONE_AGENT_SHA`, `PHONE_AGENT_VERSION`, `PHONE_RELEASE_AT`) и сразу `POST /update` на туннель телефона. Телефон скачивает агента по SHA (не по `main` — CDN кэширует), валидирует (`node --check` + сверка версии), делает бэкап, заменяет файл и перезапускается через супервизор. Если телефон офлайн, релиз остаётся в `settings`, и heartbeat телефона (раз в 60 с) забирает его — страховка.

**Tech Stack:** Node.js (ESM, без зависимостей), Telegram Serverless (`manage/run`, `sdk`, `sdk/db`), GitHub Actions, shell (Termux).

**Spec:** этот документ (дизайн утверждён в чате: push-only, триггер = явный bump версии, без Vercel и прочих внешних сервисов).

## Global Constraints

- Все вызовы LLM остаются на телефоне; сервер к NVIDIA не ходит (закон владельца, `AGENTS.md`).
- Секреты: `.env` в корне — единственное хранилище. `TGCLOUD_TOKEN` не попадает в код и не коммитится; в GitHub — только как Actions secret.
- `phone/config.json` (ключи телефона) в git не отслеживается; агент никогда его не перезаписывает.
- Версия агента: единственный маркер релиза — `AGENT_VERSION` в `phone/agent.mjs` (`sawap-agent-v<N>`).
- Скачивание агента — только по SHA коммита: `https://raw.githubusercontent.com/tondyor/sawapapp/<sha>/phone/agent.mjs`.
- Телефон принимает `X-SAWAP-KEY`, равный `cfg.key` (BOT_TOKEN) **или** `cfg.manageToken` (TGCLOUD_TOKEN).
- Репозиторий публичный; секреты в GitHub Actions недоступны посторонним и не попадают в логи.
- Прод-изменение телефона фиксируется в GitHub сразу: push = релиз телефона.

## Review Focus

- Телефон офлайн в момент релиза → релиз долетает при следующем heartbeat, а не теряется (тест: релиз в `settings` без телефона).
- GitHub отдаёт по SHA старый/битый файл → телефон отвергает файл и остаётся на рабочей версии (тест: несовпадение версии и битый JS).
- Новая версия агента падает сразу после старта → супервизор откатывается на `agent.prev.mjs` и не повторяет попытку по кругу (тест: блок версии в `agent.failed`).
- Пушится серия коммитов, bump версии не в последнем → детект по `before`/`after` из payload пуша, а не по `HEAD^` (тест: сравнение версий на двух SHA).
- Релиз с версией ниже текущей на телефоне → игнорируется (тест: анти-даунгрейд).

---

### Task 1: Чистая логика обновления в `phone/agent.mjs` (TDD)

**Files:**
- Create: `scripts/phone-update-test.mjs`
- Modify: `phone/agent.mjs` (добавить экспортируемые функции, `AGENT_VERSION = "sawap-agent-v5"`)
- Modify: `package.json` (скрипт `"test:phone": "node scripts/phone-update-test.mjs"`)

**Interfaces:**
- Produces:
  - `export const AGENT_VERSION: string`
  - `export function parseAgentVersion(src: string): string | null` — достаёт `sawap-agent-v<N>` из исходника агента
  - `export function compareAgentVersions(a: string, b: string): number` — `-1` если a<b, `0` если равны, `1` если a>b (по числовому суффиксу)
  - `export function agentUrlForSha(sha: string): string` — `https://raw.githubusercontent.com/tondyor/sawapapp/<sha>/phone/agent.mjs`
  - `export function supervisorScript(): string` — текст `~/.sawap/run.sh`
  - `export function bootScript(): string` — текст `~/.termux/boot/sawap.sh`
  - `export async function applyAgentUpdate(args): Promise<{status: string, detail?: string}>` — `status` ∈ `no_change` | `downgrade` | `blocked` | `rejected_invalid` | `applied` | `error`
    - args: `{ sha, version, currentVersion, agentPath, failedPath, blockedVersions?: string[], fetchImpl?, checkImpl? }`
    - `fetchImpl(url)` → `{ ok: boolean, text(): Promise<string> }` (по умолчанию глобальный `fetch`)
    - `checkImpl(filePath)` → Promise<boolean> (по умолчанию реальный `node --check`)

- [ ] **Step 1: Написать падающий тест** `scripts/phone-update-test.mjs` на чистом `node:assert`:
  - `parseAgentVersion('const AGENT_VERSION = "sawap-agent-v5";')` → `"sawap-agent-v5"`; для мусора → `null`
  - `compareAgentVersions("sawap-agent-v4", "sawap-agent-v5")` → `-1`; обратный → `1`; равные → `0`
  - `agentUrlForSha("abc1234")` содержит `/abc1234/phone/agent.mjs` и не содержит `/main/`
  - `supervisorScript()` содержит `while true`, `agent.mjs`, `agent.prev.mjs`
  - `bootScript()` содержит `run.sh`
  - `applyAgentUpdate` на tmp-файлах:
    - версия равна текущей → `no_change`, файл не изменён
    - версия ниже текущей → `downgrade`
    - версия в `blockedVersions` → `blocked`
    - скачанный файл с чужой версией → `rejected_invalid`, текущий файл не тронут
    - скачанный битый JS (проверка через настоящий `node --check`) → `rejected_invalid`
    - валидный файл новой версии → `applied`, файл заменён, рядом создан `agent.prev.mjs` со старым содержимым
- [ ] **Step 2: Прогнать тест — должен упасть** (`node scripts/phone-update-test.mjs` → падение на отсутствующем экспорте).
- [ ] **Step 3: Реализовать функции** в `phone/agent.mjs`: парсинг версии, сравнение, URL по SHA, тексты супервизора и boot-скрипта, `applyAgentUpdate` (скачивание → `node --check` → сверка версии → бэкап → атомарная замена через rename).
- [ ] **Step 4: Прогнать тест — должен пройти** (`npm run test:phone` → OK).
- [ ] **Step 5: Коммит** `git add phone/agent.mjs scripts/phone-update-test.mjs package.json && git commit -m "Телефон: чистая логика самообновления агента + тесты"`.

### Task 2: Живой апдейт на телефоне (`/update`, heartbeat, супервизор)

**Files:**
- Modify: `phone/agent.mjs`

**Interfaces:**
- Consumes: функции Task 1 (`applyAgentUpdate`, `compareAgentVersions`, `supervisorScript`, `bootScript`, `agentUrlForSha`).
- Produces:
  - `POST /update` на телефоне: заголовок `X-SAWAP-KEY` (принимается `cfg.key` или `cfg.manageToken`), тело `{sha, version}` → ответ `{ok, status}`.
  - Heartbeat телефона читает ответ `manage/run` и берёт оттуда `agentSha`/`agentVersion` → при расхождении применяет обновление.
  - `node agent.mjs --install` — пишет `~/.sawap/run.sh` и `~/.termux/boot/sawap.sh` (атомарно, через rename) и выходит.

- [ ] **Step 1: Вынести чтение конфига и запуск в `main()`**, добавить guard запуска (файл исполняется как main) и `--install` режим; экспортируемые функции Task 1 остаются на верхнем уровне.
- [ ] **Step 2: Реализовать `POST /update`**: аутентификация, валидация `sha` (`/^[0-9a-f]{7,40}$/`) и `version`, анти-даунгрейд через `compareAgentVersions`, проверка `agent.failed`, вызов `applyAgentUpdate`, при `applied` — отложенный перезапуск (если идёт генерация — дождаться завершения задач, максимум 60 с), затем `process.exit(0)`.
- [ ] **Step 3: Heartbeat**: модуль регистрации (`REGISTER_MODULE`) дополнительно читает `PHONE_AGENT_SHA`/`PHONE_AGENT_VERSION` из `settings` и возвращает их; телефон при расхождении версий применяет обновление.
- [ ] **Step 4: Супервизор**: `node agent.mjs --install` пишет `run.sh` (цикл `while true; do node agent.mjs; sleep 2; done`, гашение прошлых процессов через `/proc`, откат на `agent.prev.mjs` при падении быстрее 20 с, запись неудачной версии в `agent.failed`) и `boot.sh` (`exec run.sh`).
- [ ] **Step 5: Гигиена процесса**: при выходе агент гасит свой `cloudflared`; `agent.failed` читается при старте и блокирует повтор той же версии.
- [ ] **Step 6: Проверка**: `node --check phone/agent.mjs` + `npm run test:phone` (зелёные) + ручной сценарий в tmp: `--install` создаёт файлы, содержимое соответствует `supervisorScript()`/`bootScript()`.
- [ ] **Step 7: Коммит** `git commit -m "Телефон: эндпоинт /update, heartbeat-релиз, супервизор и boot-скрипт"`.

### Task 3: Серверная часть релиза — `scripts/phone-release.mjs`

**Files:**
- Create: `scripts/phone-release.mjs`
- Modify: `package.json` (скрипт `"phone:release": "node scripts/phone-release.mjs"`)

**Interfaces:**
- Consumes: `TGCLOUD_TOKEN` из `process.env` или `.env` (в CI — из secrets); SHA из аргументов `--before`/`--after`.
- Produces:
  - `export function detectRelease(beforeSrc: string | null, afterSrc: string | null): { changed: boolean, version: string | null, reason: string }` — сравнение маркеров версии.
  - CLI: `node scripts/phone-release.mjs --before <sha> --after <sha>` → печатает JSON `{changed, version, pushed, phone}`; при `changed: false` — выходит без обращения к серверу.

- [ ] **Step 1: Написать падающий тест** в `scripts/phone-update-test.mjs` (тот же файл, второй блок): `detectRelease` — одинаковые версии → `changed: false`; новая версия → `changed: true` и `version` = новая; более старая версия в `after` → `changed: false`, `reason: "downgrade"`.
- [ ] **Step 2: Прогнать — падает.**
- [ ] **Step 3: Реализовать** `scripts/phone-release.mjs`: чтение версий через `git show <sha>:phone/agent.mjs`, `detectRelease`, при `changed` — вызов `manage/run` с самодостаточным модулем (своё описание таблицы `settings` через `sdk/db`, без импортов репозитория): запись `PHONE_AGENT_SHA`/`PHONE_AGENT_VERSION`/`PHONE_RELEASE_AT`, чтение `PHONE_RELAY_URL`, `POST <tunnel>/update` с `X-SAWAP-KEY: <TGCLOUD_TOKEN>` и телом `{sha, version}`; вывод результата.
- [ ] **Step 4: Прогнать тест — зелёный.**
- [ ] **Step 5: Коммит** `git commit -m "Релиз телефона: детект смены версии и вызов сервера"`.

### Task 4: GitHub Actions workflow + секрет

**Files:**
- Create: `.github/workflows/phone-release.yml`

**Interfaces:**
- Consumes: `scripts/phone-release.mjs` (Task 3), секрет `TGCLOUD_TOKEN`.

- [ ] **Step 1: Создать workflow**: триггер `on: push: branches: [main]`; шаги: `actions/checkout@v4` с `fetch-depth: 0`; `node scripts/phone-release.mjs --before ${{ github.event.before }} --after ${{ github.sha }}` с `env: TGCLOUD_TOKEN: ${{ secrets.TGCLOUD_TOKEN }}`.
- [ ] **Step 2: Задать секрет**: `gh secret set TGCLOUD_TOKEN` (значение берётся из `.env`, в вывод не попадает).
- [ ] **Step 3: Проверка**: `gh workflow list` показывает workflow; `gh secret list` показывает `TGCLOUD_TOKEN`; YAML валиден (парсинг через `node -e` + `js-yaml` недоступен — проверить структуру глазами и через `gh workflow view`).
- [ ] **Step 4: Коммит** `git commit -m "GitHub Actions: авторелиз телефонного агента при смене версии"`.

### Task 5: Разовый установщик на телефоне

**Files:**
- Modify: `phone/install-raw.sh`

**Interfaces:**
- Consumes: `node agent.mjs --install` (Task 2), `run.sh` (Task 2).

- [ ] **Step 1: Переписать установщик**: скачать агента по SHA (SHA подставляется при выпуске), проверки `grep -q "sawap-agent-v"` и `node --check`, `node ~/.sawap/agent.mjs --install`, гашение старых процессов через `/proc`, запуск `run.sh` через `nohup`, печать `/health` и хвоста `agent.log`.
- [ ] **Step 2: Проверка**: `bash -n phone/install-raw.sh` (если bash доступен в Windows — иначе прочитать глазами), содержимое соответствует ожидаемому порядку шагов; `node --check phone/agent.mjs` зелёный.
- [ ] **Step 3: Коммит** `git commit -m "Установщик телефона: супервизор + самообновляющийся агент"`.

### Task 6: Правила проекта

**Files:**
- Modify: `AGENTS.md`

- [ ] **Step 1:** Дописать в раздел «Модель/релиз»: маркер релиза — `AGENT_VERSION` в `phone/agent.mjs`; порядок для правок телефона — `commit + push` в `origin/main` (push = выпуск; workflow сам объявляет SHA и пушит обновление на телефон), для серверного кода порядок прежний (деплой → commit → push).
- [ ] **Step 2:** Дописать про `agent.failed`/`agent.prev.mjs` и про то, что `config.json` телефон не перезаписывает.
- [ ] **Step 3: Коммит** `git commit -m "AGENTS.md: порядок релиза телефона и автообновление"`.

### Task 7: Сквозная проверка

**Files:** нет.

- [ ] **Step 1: Локальные проверки**: `npm run test:phone` — все тесты зелёные; `node --check phone/agent.mjs` — OK.
- [ ] **Step 2: Bootstrap (делает владелец, один раз)**: владелец выполняет команду с SHA этого релиза; агент на телефоне поднимается, `/health` показывает `sawap-agent-v5`.
- [ ] **Step 3: Проверка через сервер**: опросить `PHONE_RELAY_URL` и `GET /health` → версия v5.
- [ ] **Step 4: Сквозной релиз без участия владельца**: поднять версию до `sawap-agent-v6` (тестовая), `git push` → workflow → сервер → телефон; дождаться обновления и проверить `/health` → v6.
- [ ] **Step 5: Откат**: выпустить заведомо битый агент, объявить релиз, убедиться, что телефон остался на рабочей версии.
- [ ] **Step 6:** Зафиксировать результаты в чате и в `AGENTS.md` (раздел «Обновление агента на телефоне»).
