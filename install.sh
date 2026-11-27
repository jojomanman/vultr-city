#!/bin/sh
# One-command install and redeploy of Vultr City on a Vultr VM (Ubuntu 24.04 / Debian 12), as root:
#   VULTR_INFERENCE_KEY=... sh install.sh              (serves on 127.0.0.1:8620 for a reverse proxy on the VM)
#   CITY_HOST=0.0.0.0 CITY_PORT=80 sh install.sh       (serves directly)
# Re-running is safe: it updates the code and restarts the service. The key is only needed the first time.
set -eu
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
ENV=/etc/vultr-city.env
[ -f "$ENV" ] || : "${VULTR_INFERENCE_KEY:?set VULTR_INFERENCE_KEY (Vultr Serverless Inference API key)}"
SRC="$(cd "$(dirname "$0")" && pwd)"
DEST=/opt/vultr-city

command -v rsync >/dev/null && python3 -c 'import venv, ensurepip' 2>/dev/null || { apt-get update -qq; apt-get install -y -qq python3-venv rsync >/dev/null; }
id city >/dev/null 2>&1 || useradd --system --home "$DEST" --shell /usr/sbin/nologin city
mkdir -p "$DEST"
rsync -a --delete --exclude .venv --exclude runs --exclude .git --exclude shots --exclude test --exclude __pycache__ "$SRC"/ "$DEST"/
[ -x "$DEST/.venv/bin/python" ] || python3 -m venv "$DEST/.venv"
"$DEST/.venv/bin/pip" install -q -r "$DEST/requirements.txt"
mkdir -p "$DEST/runs"
chown -R city:city "$DEST"

# The key lives only here and in the backend process; browsers never see it.
if [ -n "${VULTR_INFERENCE_KEY:-}" ]; then
  umask 077
  # CITY_JEV_URL: the llama-server with the Jev controller model; empty = the Vultr flash model holds the pad, labelled "Jev offline".
  # CITY_GPU_ALLOW: this VM's public IPv4, the only address the on-demand GPU (gpu.py) lets in.
  printf 'VULTR_INFERENCE_KEY=%s\nCITY_HOST=%s\nCITY_PORT=%s\nCITY_JEV_URL=%s\nCITY_GPU_ALLOW=%s\n' "$VULTR_INFERENCE_KEY" "${CITY_HOST:-127.0.0.1}" "${CITY_PORT:-8620}" "${CITY_JEV_URL:-}" "${CITY_GPU_ALLOW:-}" > "$ENV"
  umask 022
fi

# The Vultr account key for the on-demand GPU stays root-only; systemd hands the service a copy. No file = no GPU.
GPU_KEY=/etc/vultr-city-gpu.key
CRED=$([ -f $GPU_KEY ] && echo "LoadCredential=vultr-api:$GPU_KEY" || true)

cat > /etc/systemd/system/vultr-city.service <<UNIT
[Unit]
Description=Vultr City backend
After=network-online.target

[Service]
User=city
Group=city
EnvironmentFile=$ENV
WorkingDirectory=$DEST
ExecStart=$DEST/.venv/bin/python app.py
$CRED
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=always
MemoryMax=800M

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable vultr-city >/dev/null
systemctl restart vultr-city
sleep 2
systemctl is-active vultr-city
