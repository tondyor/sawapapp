#!/data/data/com.termux/files/usr/bin/bash
# Установка SAWAP-агента прямо из GitHub (ключи не трогает — config.json
# в ~/.sawap остаётся как есть). Одна строка в Termux:
#   curl -fsSL https://raw.githubusercontent.com/tondyor/sawapapp/main/phone/install-raw.sh | bash
set -e
BASE="https://raw.githubusercontent.com/tondyor/sawapapp/main/phone"
mkdir -p "$HOME/.sawap"
echo "[1/5] скачиваю agent.mjs из репозитория..."
curl -fsSL "$BASE/agent.mjs" -o "$HOME/.sawap/agent.mjs"
chmod 700 "$HOME/.sawap"
if ! grep -q "sawap-agent-v" "$HOME/.sawap/agent.mjs"; then
  echo "ОШИБКА: скачался не тот файл (нет метки sawap-agent-v)"; exit 1
fi
if ! node --check "$HOME/.sawap/agent.mjs"; then
  echo "ОШИБКА: скачанный agent.mjs не является валидным JS"; exit 1
fi
echo "[2/5] останавливаю старый агент и туннель..."
pkill -9 -f "\.sawap/agent\.mjs" 2>/dev/null || true
pkill -9 -f cloudflared 2>/dev/null || true
for d in /proc/[0-9]*; do
  if grep -qa "sawap/agent" "$d/cmdline" 2>/dev/null || grep -qa "cloudflared" "$d/cmdline" 2>/dev/null; then
    kill -9 "${d#/proc/}" 2>/dev/null || true
  fi
done
sleep 2
echo "[3/5] wake-lock + автозапуск..."
termux-wake-lock 2>/dev/null || true
mkdir -p "$HOME/.termux/boot"
printf '#!/data/data/com.termux/files/usr/bin/bash\ntermux-wake-lock\nnode "$HOME/.sawap/agent.mjs" >> "$HOME/.sawap/agent.log" 2>&1 &\n' > "$HOME/.termux/boot/sawap.sh"
chmod +x "$HOME/.termux/boot/sawap.sh"
echo "[4/5] запуск..."
: > "$HOME/.sawap/agent.log"
nohup node "$HOME/.sawap/agent.mjs" >> "$HOME/.sawap/agent.log" 2>&1 &
sleep 6
echo "[5/5] проверка версии..."
grep "СТАРТ" "$HOME/.sawap/agent.log" | tail -n 1
curl -s http://127.0.0.1:8787/health && echo ""
tail -n 6 "$HOME/.sawap/agent.log"
echo "SAWAP-PHONE-OK"
