"""Backend checks without a model call: bad input, the rate and spend limits, upstream failure, reply parsing, the raw inputs.

Runs the real app on a spare loopback port in this process so the model call can be stubbed.
Run: .venv/bin/python test/app_test.py
"""
import base64
import io
import json
import os
import re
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
for ep in ("plan", "decide"):
    ok(f"{ep}: not json -> 400", req(f"/api/{ep}", raw=b"nope")[0] == 400)
    ok(f"{ep}: missing fields -> 400", req(f"/api/{ep}", {"session": "a"})[0] == 400)
    ok(f"{ep}: bad base64 -> 400", req(f"/api/{ep}", {"session": "a", "frame": "***", "state": {}})[0] == 400)
    ok(f"{ep}: oversized state -> 400", req(f"/api/{ep}", {"session": "a", "frame": fr, "state": {"x": "y" * 7000}})[0] == 400)
    ok(f"{ep}: oversized frame -> 400", req(f"/api/{ep}", {"session": "a", "frame": "A" * 200004, "state": {}})[0] == 400)
line = "foot, fists in hand | free 20 4 8 | v 2.3 | turning no | ok | route ahead, 9 m, closing | turn_needed_deg 0 | hit: not in reach"
for name, b in (("not json", None), ("no line", {"session": "a", "driving": False, "frame_no": 1}), ("line not text", {"session": "a", "line": 5, "driving": False, "frame_no": 1}),
                ("empty line", {"session": "a", "line": "", "driving": False, "frame_no": 1}), ("oversized line", {"session": "a", "line": "x" * 401, "driving": False, "frame_no": 1}),
                ("driving not a flag", {"session": "a", "line": line, "driving": "no", "frame_no": 1}), ("frame_no not a number", {"session": "a", "line": line, "driving": False, "frame_no": "x"})):
    ok(f"control: {name} -> 400", (req("/api/control", raw=b"nope") if b is None else req("/api/control", b))[0] == 400)

real_key, env_key = driver.KEY_FILE, os.environ.pop("VULTR_INFERENCE_KEY", None)
driver.KEY_FILE = real_key.with_name("no-such-key")
r = req("/api/plan", {"session": "k", "frame": fr, "state": {}})
ok("no key -> 502, no detail leaked", r[0] == 502 and "no-such-key" not in r[1], r)
driver.KEY_FILE = real_key
A.daily["calls"] = 0

driver.plan = lambda m, f, s, why, failed, e: (driver.parse_plan('{"motive":"greed","goal":"get rich \u2014 fast","steps":["walk to car3","get in","drive to chop_shop","x","y","z"]}'), 5, 9)
driver.decide = lambda m, f, s, g, steps, active, ego, e: (driver.parse_decide('{"intent":"walk to car3","target":"CAR3; drop","verdict":"finished"}'), 4, 8)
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

foot = {"bars": [1.0, 0.0, 0.25, 0.0, 0.0], "use": "none", "raw": "95650n"}
driver.JEV_URL, real_jev = "http://jev", driver.jev
driver.jev = lambda l, d: foot
driver.flash = lambda m, l, d, e: (driver.read_inputs("59500x", d), 3, 5)
A.VULTR_CTL_HZ = 1   # one token a second, so calls in the same second are over the share
cb = lambda sid, n, d=False: {"session": sid, "line": line, "driving": d, "frame_no": n}
r = req("/api/control", cb("c1", 7, True))
c = json.loads(r[1])
ok("control: a page's share goes to flash, labelled with the model, pipelined lanes, counted against the cap", r[0] == 200 and c["by"] in A.MODELS and c["inputs"]["use"] == "exit" and c["lanes"] == A.FLASH_LANES and c["frame"] == 7 and A.daily["calls"] == 3 and c["rate"] == 1 and c["pages"] == 1, r)
r = req("/api/control", cb("c1", 8))
c = json.loads(r[1])
ok("over its share before Jev is warm: no inputs, no spend", r[0] == 200 and c["inputs"] is None and c["by"] == "" and A.daily["calls"] == 3, r)
A.jev["ready"] = True
r = req("/api/control", cb("c1", 9))
c = json.loads(r[1])
ok("over its share with Jev warm: Jev's inputs untouched, label, lanes, no Vultr spend, the rate grows by Jev's", r[0] == 200 and c["by"] == "Jev CPU" and c["inputs"] == foot and c["lanes"] == A.JEV_LANES and A.daily["calls"] == 3 and c["rate"] == 1 + A.JEV_HZ, r)
r = req("/api/control", cb("c2", 1))
c = json.loads(r[1])
ok("a second page playing: the budget is shared, never under 1/s each; with the daily cap used up its share goes to Jev", r[0] == 200 and c["pages"] == 2 and c["rate"] == 1 + A.JEV_HZ / 2 and c["by"] == "Jev CPU" and A.daily["calls"] == 3, r)
driver.jev = lambda l, d: (_ for _ in ()).throw(OSError("down"))
r = req("/api/control", cb("c2", 2))
c = json.loads(r[1])
ok("Jev failing: no inputs, and Jev is left alone for 30 s", r[0] == 200 and c["inputs"] is None and A.jev["down"] > time.time() + 20, r)
driver.jev, A.jev["down"] = (lambda l, d: foot), 0
car = driver.read_inputs("59500x", True)
driver.jev = lambda l, d, t=3, url=driver.JEV_URL, key="": car if url == "http://gpu:8080" and key == "k" else foot
A.gpus["m"].status, A.gpus["m"].st = "ready", {"ip": "gpu", "token": "k"}
r = req("/api/control", cb("c2", 3))
c = json.loads(r[1])
ok("GPU up: first in line with its key, its lanes, no Vultr spend, the rate grows by its share", r[0] == 200 and c["by"] == "Jev GPU" and c["inputs"] == car and c["lanes"] == A.GPU_LANES and c["gpu"] == "ready" and A.daily["calls"] == 3 and c["rate"] == 1 + A.JEV_HZ / 2 + A.GPU_HZ / 2, r)
driver.jev = lambda l, d, t=3, url=driver.JEV_URL, key="": (_ for _ in ()).throw(OSError("gpu down")) if key else foot
r = req("/api/control", cb("c2", 4))
c = json.loads(r[1])
ok("GPU call failing: the same call falls through to the chain behind it", r[0] == 200 and c["by"] == "Jev CPU" and c["inputs"] == foot, r)
A.gpus["m"].status = "warming"
r = req("/api/control", cb("c2", 5))
c = json.loads(r[1])
ok("GPU warming: not called, the page is told", r[0] == 200 and c["by"] == "Jev CPU" and c["gpu"] == "warming" and c["rate"] == 1 + A.JEV_HZ / 2, r)
driver.jev, A.gpus["m"].status, A.gpus["m"].st = (lambda l, d: foot), "off", {}
time.sleep(1.1)
codes = [req("/api/control", cb("c4", n))[0] for n in range(8)]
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
ok("read_inputs: on foot, signed bars around 5, POWER 0..1, action letter", driver.read_inputs("95159f", False) == {"bars": [1.0, 0.0, -1.0, 0.0, 1.0], "use": "fire", "raw": "95159f"})
ok("read_inputs: in a car, BRAKE and HANDBRAKE unsigned", driver.read_inputs("19990x", True) == {"bars": [-1.0, 1.0, 1.0, 1.0, 0.0], "use": "exit", "raw": "19990x"})
ok("read_inputs: a car letter on foot -> error", _raises(driver.read_inputs, "55550x", False))
ok("read_inputs: prose -> error", _raises(driver.read_inputs, "go left", False))
behind = "foot, fists in hand | free 18 6 7 | v 0.0 | turning no | ok | route behind left 150 deg, 24 m, not closing | turn_needed_deg -150 | go there"
o = dict(re.findall(r"(\d{5}[a-z]) off (\d+) deg", driver.options(behind, False)))
ok("options: with the route behind, turning round in place ends nearest its direction, running ahead does not", int(o["55150n"]) < int(o["95150n"]) and int(o["55150n"]) <= 50, o)
ok("options: a door in reach offers the enter button", "55559e" in driver.options(behind.replace("go there", "get in: door in reach"), False))
ok("options: no route or a broken line -> none, the line goes as it is", driver.options("foot | route none | turn_needed_deg 0 | go there", False) == "" and driver.ask("junk", False) == "junk")
ok("options: in a car, stop only when the plan says arrived", "59500n" not in driver.options(behind.replace("foot, fists in hand", "car"), True)
   and "59500n" in driver.options(behind.replace("foot, fists in hand", "car").replace("go there", "arrived, stop"), True))
ok("parse_crowd: known people and acts only, one order each, a target only for flee and fight",
   driver.parse_crowd("ped1 flee b1\nped1 sit\n- ped2 sit ped9\nped3 dance\nped99 walk\nPED4 Fight ped2\nsure, here you go", {"ped1", "ped2", "ped3", "ped4"})
   == [("ped1", "flee", "b1"), ("ped2", "sit", None), ("ped4", "fight", "ped2")])
ok("parse_crowd: prose or nothing -> no orders", driver.parse_crowd("Nobody needs to change.", {"ped1"}) == [] and driver.parse_crowd("", {"ped1"}) == [])


class _Conn:   # stands in for llama-server's kept-alive connection
    sent = []

    def __init__(self, host, port, timeout):
        pass

    def request(self, method, path, body, headers):
        _Conn.sent.append(json.loads(body))

    def getresponse(self):
        return type("R", (), {"status": 200, "read": lambda self: json.dumps({"choices": [{"message": {"content": "95750n"}}]}).encode()})()

    def close(self):
        pass


real_conn, driver.http.client.HTTPConnection = driver.http.client.HTTPConnection, _Conn
got = real_jev(line, False)
m = _Conn.sent[0]["messages"]
ok("jev: one six-token grammar call, constant rules and examples first, the state line last",
   got["raw"] == "95750n" and len(_Conn.sent) == 1 and _Conn.sent[0]["grammar"] == driver.GRAMMAR[False] and _Conn.sent[0]["max_tokens"] == 6
   and m[0]["content"] == driver.CONTROL_SYSTEM[False] and m[-1]["content"] == line and m[1]["content"] == driver.SHOTS[False][0][0] and len(m) == 2 + 2 * len(driver.SHOTS[False]), _Conn.sent)
driver.http.client.HTTPConnection = real_conn
ok("no movement verbs or compass targets in what the planner may return", not any(w in driver.DECIDE_SYSTEM.split("Reply with")[1] for w in ('"NE"', "walk", "drive ", "aim at")))

print("FAILED" if failed else "all passed")
sys.exit(1 if failed else 0)
