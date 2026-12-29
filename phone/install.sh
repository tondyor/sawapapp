#!/data/data/com.termux/files/usr/bin/bash
# Установка SAWAP телефон-сервера в Termux. Два режима:
#   bash install.sh http://<IP-ПК>:8777   — скачать файлы по LAN с ПК
#   bash /sdcard/sawap_phone/install.sh   — из папки на /sdcard (через adb push)
# Конфигурация берётся только из /sdcard/sawap_phone/config.json, никогда не скачивается.
# Копия кладётся в ~/.sawap с правами 600; исходник удаляется после успешной установки.
set -e

BASE="${1:-}"
SRCDIR="/sdcard/sawap_phone"
CONFIG_SOURCE="$SRCDIR/config.json"
TMPDIR_SAWAP=""
INSTALL_OK=0
cleanup() {
  if [ "$INSTALL_OK" = 1 ]; then rm -f -- "$CONFIG_SOURCE"; fi
  if [ -n "$TMPDIR_SAWAP" ]; then rm -rf -- "$TMPDIR_SAWAP"; fi
}
trap cleanup EXIT HUP INT TERM
umask 077
# Источник сохраняется при ошибке; доступ ограничивается, если файловая система позволяет.
chmod 600 "$CONFIG_SOURCE" 2>/dev/null || true
echo "ВНИМАНИЕ: устанавливается версия из указанного источника; она может быть устаревшей."
if [ -n "$BASE" ]; then
  TMPDIR_SAWAP="$(mktemp -d)"
  SRCDIR="$TMPDIR_SAWAP"
  curl -fsSL "$BASE/agent.mjs" -o "$SRCDIR/agent.mjs"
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
cp "$CONFIG_SOURCE" "$HOME/.sawap/config.json"
cp "$SRCDIR/sources.json" "$HOME/.sawap/sources.json"
chmod 600 "$HOME/.sawap/config.json"
chmod 700 "$HOME/.sawap"

termux-wake-lock 2>/dev/null || true

# остановить прежний экземпляр и старый туннель (надёжно даже без pkill)
pkill -9 -f "\.sawap/agent\.mjs" 2>/dev/null || true
pkill -9 -f "\.sawap/run\.sh" 2>/dev/null || true
pkill -9 -f cloudflared 2>/dev/null || true
for d in /proc/[0-9]*; do
  if grep -qa "sawap/agent" "$d/cmdline" 2>/dev/null || grep -qa "cloudflared" "$d/cmdline" 2>/dev/null; then
    kill -9 "${d#/proc/}" 2>/dev/null || true
  fi
done
sleep 1

# Служебные скрипты (супервизор с wake-lock, boot-скрипт, стражи в ~/.bashrc
# и ~/.bash_profile) ставит сам агент — единственный источник их текста.
node "$HOME/.sawap/agent.mjs" --install

: > "$HOME/.sawap/agent.log"
nohup "$HOME/.sawap/run.sh" >> "$HOME/.sawap/supervisor.log" 2>&1 </dev/null &
sleep 4
grep "СТАРТ" "$HOME/.sawap/agent.log" | tail -n 1
curl -s http://127.0.0.1:8787/health && echo ""
tail -n 15 "$HOME/.sawap/agent.log"

# ключи не остаются ни на /sdcard, ни во временной папке
INSTALL_OK=1
echo "SAWAP-PHONE-OK"
