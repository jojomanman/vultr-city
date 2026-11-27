"""Backend checks without a model call: bad input, the three spend limits, upstream failure, reply parsing.

Runs the real app on a spare loopback port in this process so the model call can be stubbed.
Run: .venv/bin/python test/app_test.py
"""
import base64
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

os.environ["CITY_DAILY_CAP"] = "3"
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import uvicorn  # noqa: E402

import app as A  # noqa: E402
import driver  # noqa: E402

PORT = 8629
server = uvicorn.Server(uvicorn.Config(A.app, host="127.0.0.1", port=PORT, log_level="error"))
threading.Thread(target=server.run, daemon=True).start()
while not server.started:
    time.sleep(0.05)
failed = 0


def req(path, body=None, raw=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", data=data), timeout=10) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()


def ok(name, cond, detail=""):
    global failed
    failed += not cond
    print(("ok    " if cond else "FAIL  ") + name, detail if not cond else "")


fr = base64.b64encode(b"x" * 100).decode()
ok("health", json.loads(req("/health")[1])["ok"])
ok("models list, deepseek default", json.loads(req("/api/models")[1])["default"].startswith("deepseek"))
ok("page served", "Vultr City" in req("/")[1])
ok("not json -> 400", req("/api/decide", raw=b"nope")[0] == 400)
ok("missing fields -> 400", req("/api/decide", {"session": "a"})[0] == 400)
ok("bad base64 -> 400", req("/api/decide", {"session": "a", "frame": "***", "state": {}})[0] == 400)
ok("oversized state -> 400", req("/api/decide", {"session": "a", "frame": fr, "state": {"x": "y" * 7000}})[0] == 400)
ok("oversized frame -> 400", req("/api/decide", {"session": "a", "frame": "A" * 200004, "state": {}})[0] == 400)

real_key, env_key = driver.KEY_FILE, os.environ.pop("VULTR_INFERENCE_KEY", None)
driver.KEY_FILE = real_key.with_name("no-such-key")
r = req("/api/decide", {"session": "k", "frame": fr, "state": {}})
ok("no key -> 502, no detail leaked", r[0] == 502 and "no-such-key" not in r[1], r)
driver.KEY_FILE = real_key

driver.call = lambda m, f, s, e: (driver.parse('{"motive":"greed","goal":"x — y","stick":"car3","press":"enter_exit","speed":999,"why":"w"}'), 5, 9)
r = req("/api/decide", {"session": "s1", "frame": fr, "state": {"t": 3, "cash": 10, "state": "on foot"}})
d = json.loads(r[1]).get("intent", {})
ok("intent returned, speed clamped, em-dash removed", r[0] == 200 and d.get("speed") == 140 and d.get("press") == "enter_exit" and "—" not in d.get("goal", "—"), r)
r = req("/api/decide", {"session": "s1", "frame": fr, "state": {}, "model": "evil"})
ok("unknown model -> default", r[0] == 200 and json.loads(r[1])["model"].startswith("deepseek"), r)
r = req("/api/decide", {"session": "s1", "frame": fr, "state": {}})
ok("third call in a second -> 429 slow down", r[0] == 429 and "slow" in r[1], r)
r = req("/api/decide", {"session": "s2", "frame": fr, "state": {}})
ok("daily cap -> 429", r[0] == 429 and "daily" in r[1], r)
A.sessions["old"] = {"first": time.time() - A.SESSION_AI_S - 1, "last": 0, "stamps": [], "calls": 0}
r = req("/api/decide", {"session": "old", "frame": fr, "state": {}})
ok("session past 15 min -> 429", r[0] == 429 and "15 minute" in r[1], r)
ok("intents logged", A.db.execute("SELECT count(*) FROM intents WHERE session='s1' AND stick='car3'").fetchone()[0] == 2)
A.db.execute("DELETE FROM intents WHERE session IN ('s1', 'k')")

for text, want in [('{"press":"autodrive","stick":"car 3; drop"}', (None, None, "run")), ("junk", None), ("[1]", None),
                   ('sure: {"press":"punch","stick":"ped7","speed":"fast"}', ("punch", "ped7", "run")),
                   ('{"press":"handbrake","stick":"NW","speed":-5}', ("handbrake", "nw", 0.0))]:
    try:
        got = driver.parse(text)
        got = (got["press"], got["stick"], got["speed"])
    except ValueError:
        got = None
    ok("parse " + text[:34], got == want, got)

print("FAILED" if failed else "all passed")
sys.exit(1 if failed else 0)
