#!/data/data/com.termux/files/usr/bin/bash
# РАЗОВАЯ установка SAWAP-агента из GitHub. После неё телефон обновляется сам:
# релиз объявляет GitHub Actions, телефон скачивает агента по SHA, проверяет
# и перезапускается под супервизором. Ключи не трогает: config.json в ~/.sawap
# остаётся как есть. Одна строка в Termux (SHA подставляется при выпуске):
#   curl -fsSL https://raw.githubusercontent.com/tondyor/sawapapp/<SHA>/phone/install-raw.sh | bash
set -e
SHA="5f87c754c315ea9f7fad01d761369d818488879b"
BASE="https://raw.githubusercontent.com/tondyor/sawapapp/$SHA/phone"
mkdir -p "$HOME/.sawap"
chmod 700 "$HOME/.sawap"
echo "[1/6] скачиваю agent.mjs (SHA $SHA)..."
curl -fsSL "$BASE/agent.mjs" -o "$HOME/.sawap/agent.mjs"
grep -q "sawap-agent-v" "$HOME/.sawap/agent.mjs" || { echo "ОШИБКА: скачался не тот файл"; exit 1; }
node --check "$HOME/.sawap/agent.mjs" || { echo "ОШИБКА: agent.mjs не является валидным JS"; exit 1; }
echo "[2/6] служебные скрипты (супервизор + автозапуск)..."
node "$HOME/.sawap/agent.mjs" --install
echo "[3/6] останавливаю старые процессы (агент, супервизор, туннель)..."
pkill -9 -f "\.sawap/agent\.mjs" 2>/dev/null || true
pkill -9 -f "sawap/run\.sh" 2>/dev/null || true
pkill -9 -f cloudflared 2>/dev/null || true
for d in /proc/[0-9]*; do
  if grep -qa "sawap/agent" "$d/cmdline" 2>/dev/null || grep -qa "sawap/run.sh" "$d/cmdline" 2>/dev/null || grep -qa "cloudflared" "$d/cmdline" 2>/dev/null; then
    kill -9 "${d#/proc/}" 2>/dev/null || true
  fi
done
sleep 2
echo "[4/6] wake-lock..."
termux-wake-lock 2>/dev/null || true
echo "[5/6] запуск супервизора..."
: > "$HOME/.sawap/agent.log"
nohup "$HOME/.sawap/run.sh" >> "$HOME/.sawap/supervisor.log" 2>&1 </dev/null &
sleep 6
echo "[6/6] проверка..."
curl -s http://127.0.0.1:8787/health && echo ""
grep "СТАРТ" "$HOME/.sawap/agent.log" | tail -n 1
tail -n 5 "$HOME/.sawap/agent.log"
echo "SAWAP-PHONE-OK"
