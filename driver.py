"""The AI player's two model calls: a camera frame + game state in, a plan out; and the 60 Hz controller it writes.

Same split as Vultr Drift (projects/vultr-drift/driver.py), for a city instead of a track:
a vision model on Vultr Serverless Inference answers in ~1 s, too slow to steer
through traffic, so it makes the decisions a player makes about once a second:
which mission to take and how, which way to turn at the next intersection, how
fast, when to get out of the car and back in. The controller it writes turns that
plan into steering and pedals 60 times a second in the browser.
The plan call streams so the time to first token can be shown next to the total.
"""
import json
import os
import re
import time
import urllib.request
from pathlib import Path

API = "https://api.vultrinference.com/v1/chat/completions"
KEY_FILE = Path("/opt/agent/.config/vultr-inference-key")
TURNS = ("left", "straight", "right", "back")
MODES = ("drive", "walk", "enter", "exit")

SYSTEM = """You play an open-world city game (neon coast city, right-hand traffic, grid streets), deciding live about once a second. The image holds the camera views named in the state (left to right, top to bottom); the map view is top-down with your heading up: you are the white arrow, the target is the pink ring, your planned route is cyan, cars are yellow, pedestrians white dots.
A controller you wrote steers 60 times a second; you set its plan.
Reply with ONLY one JSON object, no prose:
{"pick": mission id from "board" (only when a board is offered), "plan": "your mission plan, max 3 short steps" (only when "need_plan" is true), "turn": "left" | "straight" | "right" | "back" (what to do at the next intersection), "speed": target km/h 0-100, "mode": "drive" | "walk" | "enter" | "exit", "why": "the reason, max 8 words"}
"options" gives the road distance to the target for each turn at the next intersection (null = no road): usually take the shortest, but avoid a blocked street. Slow down for traffic, pedestrians and the target; stop exactly on a parking bay. Deliveries: drive near the package, "exit" (the car must be nearly stopped), "walk" to it, then "enter" (walks back to the car) and drive to the drop. Chases: get within 8 m of the fleeing car and stay close. Crashes and hit pedestrians cost money and time."""

CODE_SYSTEM = """You write the low-level controller for the player in a browser city game. Your JavaScript runs 60 times per second in a sandbox (no DOM, no network, no globals). A vision model sets a plan about once a second (which turn, target speed, drive/walk/enter/exit); the game turns the chosen route into an aim point; your code turns plan + sensors into steering and pedals.
Write the whole function: function control(s, plan, mem) { ... } returning {steer, throttle, brake}. The fields of s are also plain local variables (speed, headingErr, ahead, ...).
- steer -1..1 (+ = right), throttle -1..1 (negative = reverse, in the car only after stopping; on foot 1 = run), brake 0..1.
- s: onFoot (bool), speed (m/s along the nose, negative when reversing), headingErr (deg from the nose to the aim point, + = aim is to the right), aimDist (m to the aim point), laneOffset (m from the lane centre, + = right; 0 on foot), turnIn (m to the intersection where the route turns, 999 if none), turn (that turn: left|straight|right|back), ahead (null or {dist m, speed m/s, kind: car|ped|wall} nearest thing in your path within 40 m), target (null or {dist m, bearing deg + = right, kind: marker|park|package|drop|car|chase}), stuck (s spent nearly still while trying to move), t (s).
- plan: {turn, speed (km/h), mode: drive|walk|enter|exit}.
- mem: object kept between calls for your own state.
Physics: car top speed 35 m/s, accel 7 m/s2, brake 14 m/s2, yaw rate = speed * tan(steer * 0.6) / 2.7 rad/s, a 90 deg corner is taken well at <= 9 m/s. Walking: steer turns up to 3.5 rad/s, throttle 0..1 = 0..6 m/s. Hitting a building, a car or a pedestrian is a crash. "exit" only works when the car is below 1.5 m/s, so brake to a stop for it. Reverse (negative throttle) is how you get unstuck from a wall.
Rules: plain ES2020, no loops over 50 iterations, no Math.random, at most 60 lines. Reply with one ```js block, then one line starting "LESSON:" with what you changed and why (max 20 words)."""

FORBIDDEN = re.compile(r"\b(fetch|XMLHttpRequest|WebSocket|importScripts|import|eval|Function|globalThis|self|"
                       r"postMessage|close|constructor|__proto__|prototype|Worker|setTimeout|setInterval)\b")


def _key():
    return os.environ.get("VULTR_INFERENCE_KEY") or KEY_FILE.read_text().strip()


def _post(body, timeout):
    req = urllib.request.Request(API, data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {_key()}", "Content-Type": "application/json"})
    return urllib.request.urlopen(req, timeout=timeout)


def call(model, frame_b64, state, effort="none", timeout=8):
    """Returns (plan dict, ttft_ms, total_ms). Raises on HTTP or parse failure."""
    body = {"model": model, "stream": True, "max_tokens": 300, "temperature": 0.3, "reasoning_effort": effort,
            "messages": [{"role": "system", "content": SYSTEM},
                         {"role": "user", "content": [
                             {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{frame_b64}"}},
                             {"type": "text", "text": "State: " + json.dumps(state, separators=(",", ":"))}]}]}
    t0 = time.monotonic()
    ttft, parts = None, []
    with _post(body, timeout) as r:
        for line in r:
            if not line.startswith(b"data: ") or line.startswith(b"data: [DONE]"):
                continue
            choices = json.loads(line[6:]).get("choices") or [{}]
            piece = (choices[0].get("delta") or {}).get("content")
            if piece:
                ttft = ttft if ttft is not None else time.monotonic() - t0
                parts.append(piece)
    total = time.monotonic() - t0
    return parse("".join(parts)), round((ttft or total) * 1000), round(total * 1000)


def _clean(text, n):
    return re.sub(r"\s+", " ", str(text)).replace("—", ", ").strip()[:n]


def parse(text):
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        raise ValueError(f"no JSON in reply: {text[:80]!r}")
    p = json.loads(m.group(0))
    if not isinstance(p, dict):
        raise ValueError("reply is not an object")
    try:
        speed = max(0.0, min(100.0, float(p.get("speed", 40))))
    except (TypeError, ValueError):
        speed = 40.0
    pick = p.get("pick")
    return {"turn": p.get("turn") if p.get("turn") in TURNS else "straight",
            "speed": speed,
            "mode": p.get("mode") if p.get("mode") in MODES else "drive",
            "pick": pick if isinstance(pick, int) and not isinstance(pick, bool) else None,
            "plan": _clean(p.get("plan") or "", 140),
            "why": _clean(p.get("why", ""), 60)}


def write_controller(model, brief, effort="none", timeout=90):
    """The model writes its own 60 Hz controller. Returns (code, lesson, ms). Raises if the reply is unusable.
    The browser runs the code in a Web Worker with no DOM and a 'self'-only CSP; FORBIDDEN is a second fence."""
    body = {"model": model, "max_tokens": 9000, "temperature": 0.4, "reasoning_effort": effort,
            "messages": [{"role": "system", "content": CODE_SYSTEM}, {"role": "user", "content": brief}]}
    t0 = time.monotonic()
    with _post(body, timeout) as r:
        text = json.load(r)["choices"][0]["message"].get("content") or ""
    ms = round((time.monotonic() - t0) * 1000)
    m = re.search(r"```(?:js|javascript)?\s*\n(.*?)```", text, re.S)
    if not m:
        raise ValueError("no code block")
    code = m.group(1).strip()
    if len(code) > 8000 or FORBIDDEN.search(re.sub(r"//[^\n]*|/\*.*?\*/", "", code, flags=re.S)):
        raise ValueError("code rejected: too long or uses a forbidden name")
    lesson = re.search(r"LESSON:\s*(.+)", text)
    return code, (_clean(lesson.group(1), 160) if lesson else ""), ms
