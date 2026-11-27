"""gpu.py against a fake Vultr API and a fake llama-server, both on loopback, with a fake clock: no instance is ever
created on the real account. The failure cases matter most: a double create, a lost state file, the watch's instance,
API errors, a GPU that never boots, the caps and the kill switch.

Run: python3 test/gpu_test.py   (stdlib only; GPU_TEST_IP=<llama-server host> sends the health checks to a real server,
e.g. the Jev CPU box from the demos VM)
"""
import json
import os
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import gpu  # noqa: E402

IP = os.environ.get("GPU_TEST_IP", "127.0.0.1")


class Api(BaseHTTPRequestHandler):
    """The few /v2 routes gpu.py uses. `fail` = the status every call answers with (0 = normal), `full` = regions that
    refuse a create like the fee limit does, `broken` = answer HTML instead of JSON."""
    instances, calls, fail, full, broken, auth = {}, [], 0, set(), False, []

    def _send(self, code, body=b""):
        self.send_response(code)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        A = type(self)
        A.calls.append(("GET", self.path)); A.auth.append(self.headers.get("Authorization"))
        if A.fail:
            return self._send(A.fail, b'{"error":"down"}')
        if A.broken:
            return self._send(200, b"<html>")
        self._send(200, json.dumps({"instances": list(A.instances.values())}).encode())

    def do_POST(self):
        A = type(self)
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        A.calls.append(("POST", body["region"])); A.auth.append(self.headers.get("Authorization"))
        if A.fail or body["region"] in A.full:
            return self._send(A.fail or 400, b'{"error":"You have reached the maximum monthly fee limit"}')
        iid = f"i{len(A.calls):07d}-0000"
        A.instances[iid] = {"id": iid, "main_ip": "0.0.0.0", "tags": body["tags"], "date_created": "2026-11-27T20:00:00+00:00", "user_data": body["user_data"]}
        self._send(202, json.dumps({"instance": A.instances[iid]}).encode())

    def do_DELETE(self):
        A = type(self)
        iid = self.path.rsplit("/", 1)[1]
        A.calls.append(("DELETE", iid)); A.auth.append(self.headers.get("Authorization"))
        if A.fail:
            return self._send(A.fail)
        self._send(204 if A.instances.pop(iid, None) else 404)

    def log_message(self, *a):
        pass


class Health(BaseHTTPRequestHandler):
    up = False

    def do_GET(self):
        self.send_response(200 if type(self).up else 503)
        self.end_headers()

    def log_message(self, *a):
        pass


api = ThreadingHTTPServer(("127.0.0.1", 0), Api)
threading.Thread(target=api.serve_forever, daemon=True).start()
if IP == "127.0.0.1":   # the fake llama-server listens on 8080 like the real one
    threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", 8080), Health).serve_forever, daemon=True).start()

tmp = Path(tempfile.mkdtemp())
key = tmp / "key"
key.write_text("test-key\n")
now = [1_800_000_000.0]
failed = 0


def ok(name, cond, extra=""):
    global failed
    failed += not cond
    print(("ok  " if cond else "FAIL") + " " + name + ("" if cond else f"  {extra}"))


def fresh(**kw):
    Api.instances.clear(); Api.calls.clear(); Api.auth.clear()
    Api.fail, Api.full, Api.broken = 0, set(), False
    Health.up = False
    for f in ("state", "log", "off"):
        (tmp / f).unlink(missing_ok=True)
    return gpu.Gpu(**{"api": f"http://127.0.0.1:{api.server_port}", "key_file": key, "state": tmp / "state", "log": tmp / "log",
                      "off_file": tmp / "off", "allow": "70.34.215.60", "clock": lambda: now[0], **kw})


def boot(g, live=True):
    """The fake instance gets its address; the fake server answers."""
    for i in Api.instances.values():
        i["main_ip"] = IP
    Health.up = live


def creates():
    return sum(c[0] == "POST" for c in Api.calls)


def log():
    return (tmp / "log").read_text() if (tmp / "log").exists() else ""


g = fresh()
ok("nobody in the city: nothing created", g.tick(False) == "idle" and creates() == 0)
ok("a player: one create, warming, key on the call", g.tick(True) == "warming" and creates() == 1 and Api.auth[-1] == "Bearer test-key")
ud = __import__("base64").b64decode(next(iter(Api.instances.values()))["user_data"]).decode()
ok("cloud-init: Q8_0 model, the instance's own key, port open only to this VM, host network", "imajev-4b-Q8_0.gguf" in ud and g.st["token"] in ud
   and "ufw allow from 70.34.215.60 to any port 8080" in ud and "--network host" in ud and "{" not in ud.replace("{ apt", ""))
now[0] += 30
ok("still booting: no second create", g.tick(True) == "warming" and creates() == 1 and g.url() is None)
boot(g)
now[0] += 240
ok("healthy: ready, the URL and key for the game", g.tick(True) == "ready" and g.url() == (f"http://{IP}:8080", g.st["token"]) and "ready" in log())
g2 = gpu.Gpu(api=g.api, key_file=key, state=tmp / "state", log=tmp / "log", off_file=tmp / "off", clock=lambda: now[0])
ok("a restart (deploy) finds its own instance in the state file, creates nothing", g2.tick(True) == "ready" and creates() == 1 and len(Api.instances) == 1)
g = g2
now[0] += gpu.IDLE_S - 60
ok("quiet for under 20 min: kept", g.tick(False) == "ready" and len(Api.instances) == 1)
now[0] += 120
ok("quiet for 20 min: destroyed, cost logged", g.tick(False) == "idle" and not Api.instances and "nobody in the city" in log() and "~ $" in log())
used = g.view()["today_h"]
ok("its time booked to the day", 0.3 < used < 0.5, used)

g = fresh()
Api.instances["watch-1"] = {"id": "watch-1", "main_ip": "1.2.3.4", "tags": ["hackathon", "george", "jev-gpu"], "date_created": "2026-11-27T19:00:00+00:00"}
Api.instances["other-1"] = {"id": "other-1", "main_ip": "5.6.7.8", "tags": ["hackathon"]}
g.tick(True)
ok("the VPS watch's instance (tagged, not ours) is destroyed and nothing created in that tick", "watch-1" not in Api.instances and creates() == 0 and "not this server's" in log())
ok("an untagged instance is never touched", "other-1" in Api.instances)
g.tick(True)
ok("next tick: our own create", creates() == 1 and len([i for i in Api.instances.values() if "jev-gpu" in i["tags"]]) == 1)

g = fresh()
g.tick(True)
(tmp / "state").write_text("{broken")
g = gpu.Gpu(api=g.api, key_file=key, state=tmp / "state", log=tmp / "log", off_file=tmp / "off", clock=lambda: now[0])
g.tick(True)
ok("state file broken: the running instance is destroyed, not doubled", len(Api.instances) == 0 and creates() == 1)
g.tick(True)
ok("then exactly one new one", len(Api.instances) == 1 and creates() == 2)

g = fresh()
Api.full = {"fra", "lhr"}
ok("fee limit in two regions: the third takes it", g.tick(True) == "warming" and [c[1] for c in Api.calls if c[0] == "POST"] == ["fra", "lhr", "ewr"])
g = fresh()
Api.full = set(gpu.REGIONS)
t0 = now[0]
ok("every region refuses: back off 30 min", g.tick(True) == "backoff" and g.st["backoff"] == t0 + gpu.BACKOFF_S and "no region took" in log())
n = len(Api.calls)
now[0] += 60
ok("inside the back-off: no API call at all", g.tick(True) == "backoff" and len(Api.calls) == n)
now[0] += gpu.BACKOFF_S
Api.full = set()
ok("after it: tries again", g.tick(True) == "warming")

g = fresh()
Api.fail = 500
ok("API 500 on the list: back off, no create", g.tick(True) == "backoff" and creates() == 0)
g = fresh()
Api.broken = True
ok("API answers HTML: back off, no create", g.tick(True) == "backoff" and creates() == 0 and "JSONDecodeError" in log())
g = fresh()
g.tick(True)
Api.fail = 503
now[0] += gpu.IDLE_S + 60
ok("destroy refused by the API: back off, instance kept in the state file for the retry", g.tick(False) == "backoff" and g.st.get("id"))
Api.fail = 0
now[0] += gpu.BACKOFF_S + 1
ok("retried after the back-off: destroyed", g.tick(False) == "idle" and not Api.instances)

g = fresh()
g.tick(True)
now[0] += gpu.BOOT_S + 1
ok("never healthy in 20 min: destroyed, back off", g.tick(True) == "backoff" and not Api.instances and "not healthy" in log())

if IP == "127.0.0.1":   # needs a server that can be switched off
    g = fresh()
    g.tick(True); boot(g); now[0] += 60; g.tick(True)
    Health.up = False
    now[0] += 60
    ok("server stops answering: game told at once (no URL), instance kept for now", g.tick(True) == "sick" and g.url() is None and Api.instances)
    now[0] += gpu.SICK_S
    ok("down for 5 min: replaced after a back-off", g.tick(True) == "backoff" and not Api.instances and "stopped answering" in log())

g = fresh()
g.tick(True); boot(g)
now[0] += gpu.DAY_CAP_S
ok("6 h a day: destroyed at the cap", g.tick(True) == "idle" and not Api.instances and "daily cap" in log())
ok("and not created again that day", g.tick(True) == "idle" and creates() == 1)

g = fresh()
g.tick(True)
(tmp / "off").touch()
ok("kill switch: destroyed, nothing new", g.tick(True) == "off" and not Api.instances and g.tick(True) == "off" and creates() == 1)
g = fresh(key_file=tmp / "missing")
ok("no key file: off, no call", g.tick(True) == "off" and not Api.calls)
key.chmod(0)
g = fresh()
ok("unreadable key file: off, no call", os.geteuid() == 0 or (g.tick(True) == "off" and not Api.calls))
key.chmod(0o600)
g = fresh()
g.tick(True)
del Api.instances[g.st["id"]]
ok("instance destroyed elsewhere (George, the panel): forgotten, booked, not an error", g.tick(False) == "idle" and "gone from the account" in log() and not g.st.get("id"))

print("all passed" if not failed else f"{failed} FAILED")
sys.exit(1 if failed else 0)
