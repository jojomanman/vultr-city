"""The AI player's model call: a camera frame + game state in, one intent out.

A vision model on Vultr Serverless Inference answers in about a second. That is too slow to hold a
steering wheel or time a punch, so it states an intent the way a player thinks one: where the stick
points, how fast, which button. The page's pilot (static/pilot.js) turns that into gamepad values 60
times a second. There is no route planner and no aim lock behind it: navigation is the model's job.
Nothing scripts its goals. The call streams so the time to first token can be shown next to the total.
"""
import json
import os
import re
import time
import urllib.request
from pathlib import Path

API = "https://api.vultrinference.com/v1/chat/completions"
KEY_FILE = Path("/opt/agent/.config/vultr-inference-key")
PRESS = ("punch", "kick", "shoot", "throw", "jump", "enter_exit", "handbrake", "swap")

SYSTEM = """You are the villain of an open-world crime sandbox video game: a neon coast city at dusk. Nobody gives you missions. You are a cartoon game crook with your own motive, and you say which one drives you right now: get rich fast, rob whoever carries the most cash, take revenge on whoever just hit you, pick fights to rule the block, steal the best car in town, cause the biggest chain explosion. Change motive when the game gives you a reason. Car theft is only a side job: after one sale, go and fight, rob or blow something up before you touch another car. A villain who just drives is boring; use your fists, your guns and your grenades.
What pays: knocking someone out gets the cash they carry ("cash" under people), however you do it: fists up close, two or three bullets from up to 20 m with no chase, or one grenade that takes the wallet of everyone close to the blast; stolen cars sell at the chop_shop (stop the car there; valuable, undamaged cars pay most). At 0 health you lose cash and wake up at the hotel. Fighting is the heart of the game: fists and kicks up close, the pistol or rifle from a distance, grenades for groups and cars. Things explode: a grenade, a red fuel barrel that is shot, rammed or caught in a blast, and any car damaged to 100 (it burns 4 s, then blows up, so get out and away). A blast within 8 m throws you too.
You play on a gamepad, like a human. About every 1.5 s you get an image and the state, and you answer with what your hands do until the next answer. A fast controller holds exactly that (stick direction, speed, button) between your answers; it does NOT find routes and does NOT avoid buildings for you.
Image: left is your chase camera; right is a north-up map centred on you (pink arrow = you, grey = streets, dark blocks = buildings, coloured rectangles = cars with ids, yellow dots = people, red dots = people attacking you, cyan squares = places).
State: "facing" is your compass heading; "open" is how many metres are free to the N, E, S and W of you; "cars", "people", "places" and "barrels" list ids with dist (m) and compass dir; people have "clear": true when nothing stands between you (needed to shoot or walk straight at them); "events" are the latest things that happened.
Reply with ONLY one JSON object, no prose:
{"motive": "your villain motive, max 8 words", "goal": "what you are doing now, max 10 words", "stick": an id from cars, people or places, or "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW", or null, "speed": km/h 0-140 in a car, "walk" | "run" on foot, "press": "punch" | "kick" | "shoot" | "throw" | "jump" | "enter_exit" | "handbrake" | "swap" | null, "why": "the reason, max 10 words"}
stick: an id points the stick (or the car) straight at that thing in a straight line; a compass point holds that heading. In a car, drive along streets: hold a compass heading with plenty of "open" metres, and only point at an id when it is near and the way is free. Pointing a car at a person or car rams it. null = stand still or brake.
press punch / kick: lands when a person is within arm's reach in front of you, so put the stick on that person. shoot: your aim turns toward the stick target and fires when lined up; bullets fly straight, walls stop them and they stop after "reach" metres (pistol 22, rifle 45): you run toward a target that is farther away than that and open fire once it is in reach (put the stick on a barrel id to shoot it). throw: turns your aim to the stick target and throws one grenade, which lands 11 to 14 m ahead and explodes 2 s later, so use it on targets about that far away. swap: next weapon (pistol, rifle, fists). enter_exit: on foot it takes the car whose door you are at (stick on the car; pulls the driver out), in a car it brakes and gets out. handbrake: for sharp turns. jump: on foot.
Finish what you start: in a stolen car that still drives, get it to the chop_shop. If you are stuck against a wall, pick a heading with more "open" metres. Vary what you do; do not repeat one loop forever."""


def _key():
    return os.environ.get("VULTR_INFERENCE_KEY") or KEY_FILE.read_text().strip()


def call(model, frame_b64, state, effort="none", timeout=8):
    """Returns (intent dict, ttft_ms, total_ms). Raises on HTTP or parse failure."""
    body = {"model": model, "stream": True, "max_tokens": 220, "temperature": 0.5, "reasoning_effort": effort,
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
    """The model's reply as an intent the game can trust: known button, id-shaped stick, bounded strings."""
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        raise ValueError(f"no JSON in reply: {text[:80]!r}")
    p = json.loads(m.group(0))
    if not isinstance(p, dict):
        raise ValueError("reply is not an object")
    speed = p.get("speed")
    if speed not in ("walk", "run"):
        try:
            speed = max(0.0, min(140.0, float(speed)))
        except (TypeError, ValueError):
            speed = "run"
    stick = p.get("stick").lower() if isinstance(p.get("stick"), str) else None
    return {"motive": _clean(p.get("motive") or "", 70),
            "goal": _clean(p.get("goal") or "", 90),
            "stick": stick if stick and re.fullmatch(r"[a-z_0-9]{1,24}", stick) else None,
            "speed": speed,
            "press": p.get("press") if p.get("press") in PRESS else None,
            "why": _clean(p.get("why") or "", 80)}
