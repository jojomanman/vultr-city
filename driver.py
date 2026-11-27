"""The AI player's model call: a camera frame + game state in, one decision out.

A vision model on Vultr Serverless Inference answers in about a second. That is too slow to steer or
throw a punch, so it only makes the choices a player makes every second or two: what am I up to, and
which single action next (steal that car, fight him, drive to the chop shop). The game's executor and
its 60 Hz driving controller carry the action out between calls. Nothing scripts the model's goals.
The call streams so the time to first token can be shown next to the total.
"""
import json
import os
import re
import time
import urllib.request
from pathlib import Path

API = "https://api.vultrinference.com/v1/chat/completions"
KEY_FILE = Path("/opt/agent/.config/vultr-inference-key")
ACTIONS = ("walk_to", "run_to", "attack", "shoot", "enter_vehicle", "exit_vehicle", "drive_to", "ram", "flee", "wait")

SYSTEM = """You are the player in an open-world crime sandbox: a neon coast city at dusk. Nobody gives you missions, you decide what to do. You can steal cars (parked ones, or pull the driver out of a moving one), fight people, drive anywhere, and sell stolen cars at the chop_shop for cash (valuable, undamaged cars pay most). Knocking someone out gets you the cash they carry ("cash" under people: most carry little, a few carry a lot). At 0 health you lose cash and wake up at the hotel.
About every 1.5 s you get an image and the state. Image: left is your chase camera; right is a north-up map centred on you (pink arrow = you, coloured rectangles = cars with ids, yellow dots = people, red dots = people attacking you, cyan squares = places).
State: "cars", "people" and "places" list ids with dist (m) and compass dir; "doing" is your current action and its status; "events" are the latest things that happened.
An executor carries out your action between your decisions (it walks, fights and drives the route), so choose one action and keep it until its status is done or failed, unless something dangerous comes up. Finish what you start: sitting in a stolen car that still drives, sell it before going for another one. Sending the same action and target again keeps it going. If "doing" failed, read its "problem" and choose differently.
Reply with ONLY one JSON object, no prose:
{"goal": "what you are up to, max 10 words", "action": "walk_to" | "run_to" | "attack" | "shoot" | "enter_vehicle" | "exit_vehicle" | "drive_to" | "ram" | "flee" | "wait", "target": an id from cars, people or places, or null, "speed": km/h 20-140 when driving, "why": "the reason, max 10 words"}
walk_to / run_to: any id. attack: a person id, fights until they are down. shoot: a person id, pistol from up to 22 m with a clear line, shoots until they are down. enter_vehicle: a car id, takes it (pulls the driver out); from inside a car it drives you up to that car and swaps. exit_vehicle: get out. drive_to: a place, car or person id, needs a car. ram: a car or person id, needs a car. flee: run from attackers. wait: do nothing.
Play with your own style and vary what you do; do not repeat one loop forever."""


def _key():
    return os.environ.get("VULTR_INFERENCE_KEY") or KEY_FILE.read_text().strip()


def call(model, frame_b64, state, effort="none", timeout=8):
    """Returns (decision dict, ttft_ms, total_ms). Raises on HTTP or parse failure."""
    body = {"model": model, "stream": True, "max_tokens": 200, "temperature": 0.5, "reasoning_effort": effort,
            "messages": [{"role": "system", "content": SYSTEM},
                         {"role": "user", "content": [
                             {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{frame_b64}"}},
                             {"type": "text", "text": "State: " + json.dumps(state, separators=(",", ":"))}]}]}
    req = urllib.request.Request(API, data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {_key()}", "Content-Type": "application/json"})
    t0 = time.monotonic()
    ttft, parts = None, []
    with urllib.request.urlopen(req, timeout=timeout) as r:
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
    """The model's reply as a decision the game can trust: known action, id-shaped target, bounded strings."""
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        raise ValueError(f"no JSON in reply: {text[:80]!r}")
    p = json.loads(m.group(0))
    if not isinstance(p, dict):
        raise ValueError("reply is not an object")
    try:
        speed = max(10.0, min(140.0, float(p.get("speed") or 60)))
    except (TypeError, ValueError):
        speed = 60.0
    target = p.get("target")
    return {"goal": _clean(p.get("goal") or "", 90),
            "action": p.get("action") if p.get("action") in ACTIONS else "wait",
            "target": target if isinstance(target, str) and re.fullmatch(r"[a-z_0-9]{1,24}", target) else None,
            "speed": speed,
            "why": _clean(p.get("why") or "", 80)}
