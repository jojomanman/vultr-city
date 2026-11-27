"""Backend checks without a model call: bad input, the rate and spend limits, upstream failure, reply parsing, the pad mapping.

Runs the real app on a spare loopback port in this process so the model call can be stubbed.
Run: .venv/bin/python test/app_test.py
"""
import base64
import io
import json
import math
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


def _raises(fn, *a):
    try:
        fn(*a)
    except ValueError:
        return True
    return False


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
for ep in ("plan", "decide", "control"):
    ok(f"{ep}: not json -> 400", req(f"/api/{ep}", raw=b"nope")[0] == 400)
    ok(f"{ep}: missing fields -> 400", req(f"/api/{ep}", {"session": "a"})[0] == 400)
    ok(f"{ep}: bad base64 -> 400", req(f"/api/{ep}", {"session": "a", "frame": "***", "state": {}})[0] == 400)
    ok(f"{ep}: oversized state -> 400", req(f"/api/{ep}", {"session": "a", "frame": fr, "state": {"x": "y" * 7000}})[0] == 400)
    ok(f"{ep}: oversized frame -> 400", req(f"/api/{ep}", {"session": "a", "frame": "A" * 200004, "state": {}})[0] == 400)
ok("control without heading -> 400", req("/api/control", {"session": "a", "frame": fr, "state": {"driving": False}, "frame_no": 1})[0] == 400)

real_key, env_key = driver.KEY_FILE, os.environ.pop("VULTR_INFERENCE_KEY", None)
driver.KEY_FILE = real_key.with_name("no-such-key")
r = req("/api/plan", {"session": "k", "frame": fr, "state": {}})
ok("no key -> 502, no detail leaked", r[0] == 502 and "no-such-key" not in r[1], r)
driver.KEY_FILE = real_key
A.daily["calls"] = 0

driver.plan = lambda m, f, s, why, failed, e: (driver.parse_plan('{"motive":"greed","goal":"get rich \u2014 fast","steps":["walk to car3","get in","drive to chop_shop","x","y","z"]}'), 5, 9)
driver.decide = lambda m, f, s, g, steps, active, e: (driver.parse_decide('{"intent":"walk to car3","target":"CAR3; drop","verdict":"finished"}'), 4, 8)
st = {"t": 3, "cash": 10, "state": "on foot"}
r = req("/api/plan", {"session": "s1", "frame": fr, "state": st, "why": "start"})
p = json.loads(r[1]).get("plan", {})
ok("plan returned: 5 steps max, em-dash removed", r[0] == 200 and len(p.get("steps", [])) == 5 and "\u2014" not in p.get("goal", "\u2014"), r)
r = req("/api/decide", {"session": "s1", "frame": fr, "state": st, "goal": "g", "steps": ["a"], "active": "a", "model": "evil"})
d = json.loads(r[1]).get("intent", {})
ok("decide: unknown model -> default, bad target dropped, unknown verdict = doing", r[0] == 200 and json.loads(r[1])["model"].startswith("deepseek") and d["target"] is None and d["verdict"] == "doing", r)
r = req("/api/decide", {"session": "s1", "frame": fr, "state": st, "goal": "g", "steps": [], "active": ""})
ok("third plan/decide call in a second -> 429 slow down", r[0] == 429 and "slow" in r[1], r)
ok("plan and decide logged with their level", sorted(x[0] for x in A.db.execute("SELECT level FROM plans WHERE session='s1'")) == ["decide", "plan"])

cs = {"driving": False, "h": 0.0, "facing": "N", "kmh": 0}
driver.JEV_URL = "http://jev"
driver.jev = lambda f, s, i: {"move": {"forward": .7, "left": .3}, "aim": {"hold": 1.0}, "button": {"punch": .6, "none": .4}}
r = req("/api/control", {"session": "c1", "frame": fr, "state": cs, "intent": "punch ped2", "frame_no": 7})
c = json.loads(r[1])
ok("control via Jev: pad, label, odds, no Vultr spend", r[0] == 200 and c["by"] == "Jev on PC (test)" and c["pad"]["punch"] and c["pad"]["mz"] == 1 and c["odds"]["move"] == 0.7 and c["frame"] == 7 and A.daily["calls"] == 2, r)
driver.jev = lambda f, s, i: (_ for _ in ()).throw(OSError("tunnel down"))
driver.flash = lambda m, f, s, i, e: ({"steer": {"left": 1.0}, "pedals": {"brake": 1.0}, "button": {"get out": 1.0}}, 3, 5)
r = req("/api/control", {"session": "c1", "frame": fr, "state": {"driving": True, "h": 1.0}, "intent": "stop", "frame_no": 8})
c = json.loads(r[1])
ok("Jev down -> flash fallback, labelled, counted against the cap", r[0] == 200 and c["by"].endswith("(Jev offline)") and c["pad"]["brake"] == 1 and c["pad"]["enter"] and c["taps"] == ["enter"] and A.daily["calls"] == 3, r)
driver.jev = lambda f, s, i: {"move": {"forward": 1.0}, "aim": {"hold": 1.0}, "button": {"none": 1.0}}
r = req("/api/control", {"session": "c2", "frame": fr, "state": cs, "intent": "", "frame_no": 1})
ok("daily cap stops the fallback, not Jev", r[0] == 200 and A.daily["calls"] == 3, r)
time.sleep(1.1)
codes = [req("/api/control", {"session": "c4", "frame": fr, "state": cs, "intent": "", "frame_no": n})[0] for n in range(8)]
ok("control limited to 6/s per session", codes.count(200) == 6 and codes.count(429) == 2, codes)
A.sessions["old"] = {"first": time.time() - A.SESSION_AI_S - 1, "last": 0, "stamps": [], "control": [], "calls": 0}
r = req("/api/decide", {"session": "old", "frame": fr, "state": {}, "goal": "", "steps": [], "active": ""})
ok("session past 15 min -> 429", r[0] == 429 and "15 minute" in r[1], r)
A.db.execute("DELETE FROM plans WHERE session IN ('s1', 'k')")

for text, want in [('{"intent":"x","target":"car 3; drop"}', (None, "doing")), ("junk", None), ("[1]", None),
                   ('sure: {"intent":"punch","target":"Ped7","verdict":"failed"}', ("ped7", "failed"))]:
    try:
        got = driver.parse_decide(text)
        got = (got["target"], got["verdict"])
    except ValueError:
        got = None
    ok("parse_decide " + text[:34], got == want, got)
ok("parse_plan rejects a plan without steps", _raises(driver.parse_plan, '{"goal":"x","steps":[]}'))
ok("a stick for every option", all(isinstance(driver.pad_from({"driving": q is driver.IN_CAR, "h": 2.0}, {k: v["criteria"][i] for k, v in q.items()})[0], dict)
                                   for q in (driver.ON_FOOT, driver.IN_CAR) for i in range(3)))
fwd = driver.pad_from({"driving": False, "h": 1.0}, {"move": "left", "aim": "slightly right", "button": "none"})[0]
ok("left of the nose is +90 degrees; aim right is negative", abs(fwd["mx"] - math.sin(1.0 + math.pi / 2)) < 1e-3 and fwd["look"] < 0, fwd)

class _Reply:
    def __init__(self, top):
        self.body = json.dumps({"choices": [{"logprobs": {"content": [{"top_logprobs": [{"token": k, "logprob": v} for k, v in top.items()]}]}}]}).encode()

    def __enter__(self):
        return io.BytesIO(self.body)

    def __exit__(self, *a):
        return False


real_open = driver.urllib.request.urlopen
q = driver.ON_FOOT["aim"]
for name, top, want in [("unknown (H) -> hold", {"H": -0.1, "A": -6}, "hold"), ("A -> hard left", {"A": -0.1, "H": -5}, "hard left")]:
    driver.urllib.request.urlopen = lambda req, timeout, top=top: _Reply(top)
    p = driver._letters_one(fr, {}, "x", q, 1)
    ok("jev letters: " + name, max(p, key=p.get) == want and abs(sum(p.values()) - 1) < 1e-6, p)
driver.urllib.request.urlopen = lambda req, timeout: _Reply({"Z": -1})
ok("jev letters: no option code at all -> error", _raises(driver._letters_one, fr, {}, "x", q, 1))
driver.urllib.request.urlopen = real_open

print("FAILED" if failed else "all passed")
sys.exit(1 if failed else 0)
