#!/data/data/com.termux/files/usr/bin/bash
# Установка SAWAP телефон-сервера в Termux. Запуск:
#   bash /sdcard/sawap_phone/install.sh
# Ключи (config.json) копируются в ~/.sawap с правами 600 и удаляются с /sdcard.
set -e

command -v node >/dev/null 2>&1 || pkg install -y nodejs
if ! command -v cloudflared >/dev/null 2>&1; then
  pkg install -y cloudflared 2>/dev/null || {
    pkg install -y tur-repo
    pkg install -y cloudflared
  }
fi

mkdir -p "$HOME/.sawap"
cp /sdcard/sawap_phone/agent.mjs "$HOME/.sawap/agent.mjs"
cp /sdcard/sawap_phone/config.json "$HOME/.sawap/config.json"
chmod 600 "$HOME/.sawap/config.json"
chmod 700 "$HOME/.sawap"

termux-wake-lock 2>/dev/null || true

# остановить прежний экземпляр
pkill -f "\.sawap/agent\.mjs" 2>/dev/null || true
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
tail -n 15 "$HOME/.sawap/agent.log"

# ключи не остаются на общей памяти телефона
rm -rf /sdcard/sawap_phone
echo "SAWAP-PHONE-OK"
