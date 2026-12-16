# Телефон-сервер SAWAP (Android + Termux)

Единственный исполнитель запросов к нейросетям. Сервер Telegram шлёт задание
вебхуком `POST /task` на публичный адрес телефона; телефон стримит NVIDIA и
отдаёт токены обратно колбэками `manage/run`. Ключ NVIDIA живёт только на
телефоне (`~/.sawap/config.json`, chmod 600).

## Что лежит на телефоне

| Путь | Кто пишет | Назначение |
|---|---|---|
| `~/.sawap/agent.mjs` | установка + автообновление | сам агент, канонический код — `phone/agent.mjs` в репозитории |
| `~/.sawap/config.json` | `phone/install.sh` / владелец | секреты (`manageToken`, `key`, `nvidiaKey`) и `port`; в git НЕ попадает |
| `~/.sawap/run.sh` | агент при каждом старте (`installScripts`) | супервизор: цикл «запустить агента → перезапустить через 3 с», откат `agent.prev.mjs`, wake-lock |
| `~/.termux/boot/sawap.sh` | агент при каждом старте | автостарт после перезагрузки телефона (исполняет приложение Termux:Boot) |
| `~/.bashrc`, `~/.bash_profile` | агент добавляет страж по маркеру `# SAWAP: agent auto-start` | открытие Termux поднимает агента, если его нет |
| `~/.sawap/agent.log` | агент | журнал агента |
| `~/.sawap/supervisor.log` | `run.sh` | журнал супервизора |
| `~/.sawap/agent.prev.mjs` | автообновление | предыдущая версия для отката |
| `~/.sawap/agent.failed`, `agent.crash` | автообновление / супервизор | чёрный список битых версий |

Все служебные скрипты (`run.sh`, boot-скрипт, стражи) генерируются из
`phone/agent.mjs` (`supervisorScript`, `bootScript`, `bashrcGuard`) и
перезаписываются при каждом старте агента. Править их на телефоне бессмысленно —
источник истины в репозитории.

## Автозапуск (три слоя)

1. **После перезагрузки телефона** — `~/.termux/boot/sawap.sh`, исполняет
   приложение **Termux:Boot**. Условие: Termux:Boot установлен и Termux хотя бы
   раз открывали после его установки (иначе Android не регистрирует приёмник
   загрузки). Без Termux:Boot этот слой не работает — это ограничение Android.
   **Решение владельца (16.12.2026): новые приложения не устанавливать —
   Termux:Boot не ставится, слой считается необязательным.**
2. **При открытии Termux** (рабочий автозапуск) — стражи в `~/.bashrc` и
   `~/.bash_profile`: если процесса `sawap/agent.mjs` нет, берётся
   `termux-wake-lock` и запускается `~/.sawap/run.sh`. Так любое открытие
   Termux оживляет сервер.
3. **Внутри сессии** — `run.sh`: бесконечный цикл, перезапуск агента через 3 с
   после падения, откат свежей версии при аварийном выходе, пауза после пяти
   быстрых падений подряд.

`termux-wake-lock` берут и `run.sh`, и стражи, и boot-скрипт: без него Android
усыпляет Termux и убивает агента через несколько минут после старта.

Если обновление меняет `run.sh`, агент сам запускает новую копию скрипта и
гасит старый супервизор (флаг `SAWAP_SUPERVISOR_REEXEC`) — иначе работающий
процесс остался бы со старым текстом до перезагрузки Termux.

## Обновление (push = выпуск)

1. В `phone/agent.mjs` меняется `AGENT_VERSION` (`sawap-agent-vN`).
2. `git commit` + `git push` в `origin/main`.
3. GitHub Actions (`phone-release.yml` → `scripts/phone-release.mjs`) видит смену
   версии, пишет `PHONE_AGENT_SHA`/`PHONE_AGENT_VERSION`/`PHONE_RELEASE_AT` в
   `settings` и сразу шлёт `POST <туннель>/update`.
4. Телефон скачивает агента **по SHA коммита**, проверяет `node --check` и
   версию, делает бэкап `agent.prev.mjs`, заменяет файл и перезапускается.
5. Телефон офлайн — релиз остаётся в `settings` и применяется по heartbeat
   (раз в 60 с), как только агент заработает.

## Состояние телефона без USB-отладки

Агент в каждом heartbeat (раз в минуту) отправляет снимок в
`settings.PHONE_STATE` (см. `collectPhoneState()`): версия, pid, старт, режим
супервизора, активный туннель (cloudflared/localtunnel) и его последний вывод,
наличие Termux:Boot/Termux:API, node/cloudflared, содержимое `run.sh`,
boot-скрипта, `~/.bashrc`, `~/.bash_profile`, хвосты логов и `agent.crash`.

```bash
npm run phone:state             # сводка
npm run phone:state -- --json   # снимок целиком
npm run phone:state -- --out phone-state.json
```

Дополнительно `RELAY_LAST_SEEN` показывает возраст последнего heartbeat:
если он растёт больше пары минут — агент на телефоне не работает.

## Что можно и нельзя через USB

- **MTP (файловый режим)**: доступна только общая память (`/sdcard`).
  Скопировать туда файл можно, выполнить или положить в `~/.sawap` — нельзя.
- **ADB (USB-отладка)**: даёт шелл и доступ к `~/.sawap`, но владелец
  отладку запретил — не использовать.
- Всё остальное делается через каналы репозитория: push → GitHub Actions →
  `settings` → heartbeat телефона, и обратно — снимок `PHONE_STATE`.

## Ручное восстановление (на телефоне, в Termux)

```bash
# агент не поднялся — запустить супервизор вручную
~/.sawap/run.sh &        # или просто открыть новый шелл: страж сделает это сам

# проверить состояние
pgrep -af "sawap/agent.mjs"
tail -n 40 ~/.sawap/agent.log
curl -s http://127.0.0.1:8787/health

# переустановить агента из GitHub по SHA (если файл повреждён)
curl -fsSL https://raw.githubusercontent.com/tondyor/sawapapp/<SHA>/phone/install-raw.sh | bash
```
