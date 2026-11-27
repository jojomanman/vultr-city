"""The Jev GPU on demand: one Vultr A16 exists only while people are in the city (Jonas 27 Nov 20:15 "The instance
could boot up when players enter?"). An A16 costs $0.471/h, so idle hours are the cost to avoid.

`Gpu.tick(active)` runs every TICK_S from app.py. With players present and no instance it creates one; cloud-init
(USER_DATA) puts Imajev-4B Q8_0 behind llama.cpp's CUDA server on :8080, open only to this VM and gated by a
per-instance key. The game sends controller calls there once /health answers. After IDLE_S with nobody in the city
the instance is destroyed, which stops the billing.

The safety rules sit here, not in the caller:
- At most one instance. Before every create the account is listed by TAG, and any tagged instance that is not the one
  in the state file gets destroyed. That covers a lost state file, and the creates from bin/vultr_gpu_watch.sh on the
  VPS (that one only signals that the support ticket went through).
- DAY_CAP_S of instance time a day (Stockholm date), counted from create to destroy, so boot time counts as well.
- A kill switch, OFF_FILE: while it exists the instance is destroyed and nothing is created. With no API key the
  manager is off too.
- On any API error, boot timeout or failing health: back off for BACKOFF_S.
Every create and destroy goes to runs/gpu.log with a cost estimate. The VPS copies new lines from there into
fields/vultr-drift.md.

Off: `touch /etc/vultr-city-gpu.off` on the VM (the next tick, within TICK_S, destroys the instance); on again: remove it.
`python3 gpu.py status` prints the state file and the last log lines.
"""
import base64
import datetime
import http.client
import json
import os
import secrets
import socket
import ssl
import sys
import time
import urllib.parse
import urllib.request
import zoneinfo
from pathlib import Path

HERE = Path(__file__).resolve().parent
API = os.environ.get("CITY_GPU_API", "https://api.vultr.com/v2")
VIA = os.environ.get("CITY_GPU_VIA", "")   # host:port that carries the TLS to the API instead of its own address (an ssh tunnel out of an allowed IP)
KEY_FILE = Path(os.environ.get("CREDENTIALS_DIRECTORY", "/nonexistent")) / "vultr-api"   # systemd LoadCredential= from a root-only file
STATE = HERE / "runs" / "gpu.json"
LOG = HERE / "runs" / "gpu.log"
OFF_FILE = Path(os.environ.get("CITY_GPU_OFF", "/etc/vultr-city-gpu.off"))
ALLOW = os.environ.get("CITY_GPU_ALLOW", "")   # this VM's public IPv4: the only address the GPU's port 8080 accepts
PLAN, PRICE_H = "vcg-a16-6c-60g-16vram", 0.471   # A16 slice, 16 GB, public /v2/plans 27 Nov
REGIONS = ("fra", "lhr", "ewr")   # nearest A16 regions to the Stockholm VM (ams has no A16)
OS_ID, SSH_KEY = 1743, "c0c5e09e-e514-4a34-8587-3fc4bbc9ce36"   # Ubuntu 22.04 (Vultr preinstalls the vGPU driver), George's key
TAG = "jev-gpu"
TICK_S, IDLE_S, DAY_CAP_S, BACKOFF_S = 30, 20 * 60, 6 * 3600, 30 * 60
BOOT_S = 20 * 60          # create -> llama-server healthy; measured target ~5 min (HUD says so), 20 is the give-up
SICK_S = 5 * 60           # a ready server that stops answering for this long is replaced, after the back-off
TZ = zoneinfo.ZoneInfo("Europe/Stockholm")

USER_DATA = """#!/bin/sh
# jev-gpu: Imajev-4B Q8_0 on llama.cpp server-cuda, port 8080 for the Vultr City server only (vultr-city gpu.py)
exec >/var/log/jev-gpu.log 2>&1
set -eux
ufw default deny incoming
ufw allow 22/tcp
ufw allow from {allow} to any port 8080 proto tcp
ufw --force enable
nvidia-smi
command -v docker || {{ apt-get update -q; apt-get install -y -q docker.io; }}
if ! docker info 2>/dev/null | grep -qi nvidia; then
  curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | gpg --dearmor -o /usr/share/keyrings/nvidia-ctk.gpg
  curl -fsSL https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list |
    sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-ctk.gpg] https://#' > /etc/apt/sources.list.d/nvidia-ctk.list
  apt-get update -q; apt-get install -y -q nvidia-container-toolkit
  nvidia-ctk runtime configure --runtime=docker; systemctl restart docker
fi
mkdir -p /models
curl -fsSL -o /models/imajev-4b-Q8_0.gguf https://huggingface.co/mindchain/imajev-4b-GGUF/resolve/main/imajev-4b-Q8_0.gguf &
docker pull -q ghcr.io/ggml-org/llama.cpp:server-cuda
wait
# host network, not -p: a published docker port skips ufw. 8 slots of 16k tokens: the full controller prompt fits.
docker run -d --restart unless-stopped --gpus all --network host -v /models:/models ghcr.io/ggml-org/llama.cpp:server-cuda \\
  -m /models/imajev-4b-Q8_0.gguf --alias imajev-4b -ngl 99 -c 131072 -np 8 --host 0.0.0.0 --port 8080 --api-key {token}
"""


class ApiError(Exception):
    def __init__(self, code, body):
        super().__init__(f"{code} {body[:120]!r}")
        self.code = code


class _V4(http.client.HTTPSConnection):
    """The key's access list holds IPv4 addresses only, and urllib prefers IPv6 where the box has it (401 'Unauthorized
    IP address: 2a05:...' from the demos VM, 27 Nov)."""
    def connect(self):
        host, port = VIA.rsplit(":", 1) if VIA else (socket.getaddrinfo(self.host, self.port, socket.AF_INET, socket.SOCK_STREAM)[0][4][0], self.port)
        self.sock = self._context.wrap_socket(socket.create_connection((host, int(port)), self.timeout), server_hostname=self.host)


def _day(t):
    return datetime.datetime.fromtimestamp(t, TZ).date().isoformat()


class Gpu:
    def __init__(self, api=API, key_file=KEY_FILE, state=STATE, log=LOG, off_file=OFF_FILE, allow=ALLOW, clock=time.time):
        self.api, self.key_file, self.state, self.log, self.off_file, self.allow, self.clock = api, Path(key_file), Path(state), Path(log), Path(off_file), allow, clock
        try:
            self.st = json.loads(self.state.read_text())
            assert isinstance(self.st, dict)
        except (OSError, ValueError, AssertionError):   # missing or broken: start clean; a running instance is found by its tag and destroyed
            self.st = {}
        self.status = "off"

    # ---- what the game reads ----
    def url(self):
        """The llama-server base URL and its key while the GPU answers, else None."""
        return (f"http://{self.st['ip']}:8080", self.st["token"]) if self.status == "ready" else None

    def view(self):
        st, now = self.st, self.clock()
        return {"status": self.status, "since": round(now - st.get("created", now)), "today_h": round(self._used(now) / 3600, 2),
                "backoff_s": max(0, round(st.get("backoff", 0) - now)), "region": st.get("region")}

    # ---- the loop ----
    def tick(self, active):
        now = self.clock()
        st = self.st
        if active:
            st["seen"] = now
        try:
            key = self.key_file.read_text().strip()
        except OSError:
            key = ""
        try:
            if not key or self.off_file.exists():
                if st.get("id"):
                    self._destroy(key, st["id"], "kill switch" if key else "no API key")
                self.status = "off"
            elif now < st.get("backoff", 0):
                self.status = "backoff"
            else:
                self._step(key, now, active)
        except Exception as e:   # any API or network surprise: hands off for BACKOFF_S; the instance stays booked in the state file
            st["backoff"] = now + BACKOFF_S
            self.status = "backoff"
            self._note(f"error, backing off {BACKOFF_S // 60} min: {type(e).__name__}: {str(e)[:120]}")
        self._save()
        return self.status

    def _step(self, key, now, active):
        st = self.st
        tagged = [i for i in self._call(key, "GET", f"/instances?tag={TAG}&per_page=100")["instances"] if TAG in (i.get("tags") or [])]
        for i in tagged:
            if i["id"] != st.get("id"):
                self._destroy(key, i["id"], "not this server's instance (lost state or the VPS watch)", since=_stamp(i.get("date_created")))
        if st.get("id") and st["id"] not in {i["id"] for i in tagged}:
            self._close(now, "gone from the account")
        used = self._used(now)
        if st.get("id"):
            mine = next(i for i in tagged if i["id"] == st["id"])
            if used >= DAY_CAP_S:
                self._destroy(key, st["id"], f"{DAY_CAP_S // 3600} h daily cap")
            elif now - st.get("seen", 0) > IDLE_S:
                self._destroy(key, st["id"], f"nobody in the city for {IDLE_S // 60} min")
            else:
                st["ip"] = mine.get("main_ip") or ""
                if st["ip"] not in ("", "0.0.0.0") and self._healthy():
                    st["ready_at"] = st.get("ready_at") or now
                    if self.status != "ready":
                        self._note(f"ready {st['id'][:8]} after {round((now - st['created']) / 60, 1)} min")
                    st["ok"], self.status = now, "ready"
                elif not st.get("ready_at") and now - st["created"] > BOOT_S:
                    self._destroy(key, st["id"], f"not healthy {BOOT_S // 60} min after create")
                    st["backoff"] = now + BACKOFF_S
                elif st.get("ready_at") and now - st.get("ok", now) > SICK_S:
                    self._destroy(key, st["id"], f"stopped answering for {SICK_S // 60} min")
                    st["backoff"] = now + BACKOFF_S
                else:
                    self.status = "warming" if not st.get("ready_at") else "sick"
        if not st.get("id"):
            self.status = "backoff" if now < st.get("backoff", 0) else "idle"
            if active and used < DAY_CAP_S and not tagged and self.status == "idle":
                self._create(key, now)

    def _create(self, key, now):
        token, err = secrets.token_hex(16), ""
        data = base64.b64encode(USER_DATA.format(allow=self.allow, token=token).encode()).decode()
        for rg in REGIONS:
            try:
                i = self._call(key, "POST", "/instances", {"region": rg, "plan": PLAN, "os_id": OS_ID, "label": TAG, "hostname": TAG,
                                                           "sshkey_id": [SSH_KEY], "tags": ["hackathon", "george", TAG], "user_data": data})["instance"]
            except ApiError as e:   # 400 = no stock or the fee limit in this region: the next one
                err = f"{rg} {e}"
                continue
            self.st.update(id=i["id"], region=rg, token=token, created=now, ip="", ready_at=0, ok=0)
            self.status = "warming"
            self._note(f"create {i['id'][:8]} {rg} {PLAN}: ${PRICE_H}/h, today {self._used(now) / 3600:.1f} h of {DAY_CAP_S // 3600}")
            return
        raise RuntimeError(f"no region took the create: {err}")

    def _destroy(self, key, iid, why, since=None):
        try:
            self._call(key, "DELETE", f"/instances/{iid}")
        except ApiError as e:
            if e.code != 404:
                raise
        mine = iid == self.st.get("id")
        start = self.st.get("created") if mine else since
        up = (self.clock() - start) / 3600 if start else None
        self._note(f"destroy {iid[:8]} ({why}): " + (f"up {up:.2f} h ~ ${up * PRICE_H:.2f}" if up is not None else "uptime unknown"))
        if mine:
            self._close(self.clock(), None)

    def _close(self, now, why):
        """Books the instance's time to the day it ran and forgets it."""
        st = self.st
        if why:
            self._note(f"{st['id'][:8]} {why}")
        days = st.setdefault("days", {})
        days[_day(now)] = days.get(_day(now), 0) + now - st["created"]
        st["days"] = {d: s for d, s in days.items() if d >= _day(now - 7 * 86400)}
        for k in ("id", "ip", "token", "created", "ready_at", "ok", "region"):
            st.pop(k, None)
        self.status = "idle"

    def _used(self, now):
        return self.st.get("days", {}).get(_day(now), 0) + (now - self.st["created"] if self.st.get("id") else 0)

    def _healthy(self):
        try:
            with urllib.request.urlopen(urllib.request.Request(f"http://{self.st['ip']}:8080/health", headers={"Authorization": f"Bearer {self.st['token']}"}), timeout=3) as r:
                return r.status == 200
        except (OSError, ValueError):
            return False

    def _call(self, key, method, path, body=None):
        u = urllib.parse.urlsplit(self.api + path)
        c = _V4(u.hostname, u.port or 443, timeout=20, context=ssl.create_default_context()) if u.scheme == "https" else http.client.HTTPConnection(u.hostname, u.port, timeout=20)
        try:
            c.request(method, u.path + ("?" + u.query if u.query else ""), json.dumps(body) if body else None,
                      {"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
            r = c.getresponse()
            data = r.read()
        finally:
            c.close()
        if r.status >= 400:
            raise ApiError(r.status, data)
        return json.loads(data) if data else {}

    def _note(self, line):
        self.log.parent.mkdir(parents=True, exist_ok=True)
        with self.log.open("a") as f:
            f.write(f"{datetime.datetime.now(TZ):%Y-%m-%d %H:%M} jev-gpu {line}\n")
        print(f"gpu: {line}", file=sys.stderr, flush=True)

    def _save(self):
        tmp = self.state.with_suffix(".tmp")
        tmp.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_text(json.dumps(self.st))
        tmp.replace(self.state)


def _stamp(s):
    try:
        return datetime.datetime.fromisoformat(s).timestamp()
    except (TypeError, ValueError):
        return None


if __name__ == "__main__":
    if sys.argv[1:] != ["status"]:
        sys.exit("usage: gpu.py status")
    g = Gpu()
    print(json.dumps({"off": g.off_file.exists(), "id": g.st.get("id"), "region": g.st.get("region"), "today_h": g.view()["today_h"],
                      "backoff_s": g.view()["backoff_s"], "log": LOG.read_text().splitlines()[-5:] if LOG.exists() else []}, indent=1))
