#!/bin/sh
# One-command install of Vultr City on a fresh Vultr VM (Ubuntu 24.04 / Debian 12), as root:
#   VULTR_INFERENCE_KEY=... sh install.sh            (serves on port 80)
#   VULTR_INFERENCE_KEY=... CITY_HOST=127.0.0.1 CITY_PORT=8620 sh install.sh   (behind a reverse proxy)
# Re-running is safe: it updates the code and restarts the service; runs/city.db is kept.
set -eu
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
: "${VULTR_INFERENCE_KEY:?set VULTR_INFERENCE_KEY (Vultr Serverless Inference API key)}"
PORT="${CITY_PORT:-80}"
HOST="${CITY_HOST:-0.0.0.0}"
SRC="$(cd "$(dirname "$0")" && pwd)"
DEST=/opt/vultr-city

apt-get update -qq
apt-get install -y -qq python3-venv rsync curl >/dev/null
id city >/dev/null 2>&1 || useradd --system --home "$DEST" --shell /usr/sbin/nologin city
mkdir -p "$DEST"
rsync -a --delete --exclude .venv --exclude runs --exclude .git --exclude shots --exclude test "$SRC"/ "$DEST"/
python3 -m venv "$DEST/.venv"
"$DEST/.venv/bin/pip" install -q -r "$DEST/requirements.txt"
mkdir -p "$DEST/runs"
chown -R city:city "$DEST"

# The key lives only here and in the backend process; browsers never see it.
umask 077
printf 'VULTR_INFERENCE_KEY=%s\nCITY_HOST=%s\nCITY_PORT=%s\n' "$VULTR_INFERENCE_KEY" "$HOST" "$PORT" > /etc/vultr-city.env
umask 022

cat > /etc/systemd/system/vultr-city.service <<UNIT
[Unit]
Description=Vultr City backend
After=network-online.target

[Service]
User=city
Group=city
EnvironmentFile=/etc/vultr-city.env
WorkingDirectory=$DEST
ExecStart=$DEST/.venv/bin/python app.py
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=always
MemoryMax=1G

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable vultr-city >/dev/null
systemctl restart vultr-city
[ "$HOST" = 0.0.0.0 ] && command -v ufw >/dev/null && ufw status | grep -q active && ufw allow "$PORT/tcp" >/dev/null || true
sleep 2
curl -fsS "http://127.0.0.1:$PORT/health" && echo && echo "Vultr City is up on port $PORT"
