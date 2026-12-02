#!/data/data/com.termux/files/usr/bin/bash
# Установка SAWAP телефон-сервера в Termux. Два режима:
#   bash install.sh http://<IP-ПК>:8777   — скачать файлы по LAN с ПК
#   bash /sdcard/sawap_phone/install.sh   — из папки на /sdcard (через adb push)
# Ключи (config.json) кладутся в ~/.sawap с правами 600; исходная копия удаляется.
set -e

BASE="${1:-}"
SRCDIR="/sdcard/sawap_phone"
if [ -n "$BASE" ]; then
  SRCDIR="$(mktemp -d)"
  curl -fsSL "$BASE/agent.mjs" -o "$SRCDIR/agent.mjs"
  curl -fsSL "$BASE/config.json" -o "$SRCDIR/config.json"
  curl -fsSL "$BASE/sources.json" -o "$SRCDIR/sources.json"
fi

command -v node >/dev/null 2>&1 || pkg install -y nodejs
if ! command -v cloudflared >/dev/null 2>&1; then
  pkg install -y cloudflared 2>/dev/null || {
    pkg install -y tur-repo
    pkg install -y cloudflared
  }
fi

mkdir -p "$HOME/.sawap"
cp "$SRCDIR/agent.mjs" "$HOME/.sawap/agent.mjs"
cp "$SRCDIR/config.json" "$HOME/.sawap/config.json"
cp "$SRCDIR/sources.json" "$HOME/.sawap/sources.json"
chmod 600 "$HOME/.sawap/config.json"
chmod 700 "$HOME/.sawap"

termux-wake-lock 2>/dev/null || true

# остановить прежний экземпляр и старый туннель (надёжно даже без pkill)
pkill -9 -f "\.sawap/agent\.mjs" 2>/dev/null || true
pkill -9 -f cloudflared 2>/dev/null || true
for d in /proc/[0-9]*; do
  if grep -qa "sawap/agent" "$d/cmdline" 2>/dev/null || grep -qa "cloudflared" "$d/cmdline" 2>/dev/null; then
    kill -9 "${d#/proc/}" 2>/dev/null || true
  fi
done
sleep 1

# автозапуск при загрузке телефона (если стоит Termux:Boot)
mkdir -p "$HOME/.termux/boot"
cat > "$HOME/.termux/boot/sawap.sh" <<'BOOT'
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock
node "$HOME/.sawap/agent.mjs" >> "$HOME/.sawap/agent.log" 2>&1 &
BOOT
chmod +x "$HOME/.termux/boot/sawap.sh"

nohup node "$HOME/.sawap/agent.mjs" >> "$HOME/.sawap/agent.log" 2>&1 &
sleep 4
grep "СТАРТ" "$HOME/.sawap/agent.log" | tail -n 1
curl -s http://127.0.0.1:8787/health && echo ""
tail -n 15 "$HOME/.sawap/agent.log"

# ключи не остаются ни на /sdcard, ни во временной папке
rm -rf "$SRCDIR"
echo "SAWAP-PHONE-OK"
