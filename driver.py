"""The AI player's three model calls: a plan, a short-term intent, and the controller that holds the pad.

Jonas (27 Nov): the model plans freely but every step of walking, aiming and driving is the character working the
controls, and the plans live on three levels. So there are three calls, none of which computes a stick value from a
bearing in our code: `plan` (L1 long-term goal + L2 steps, Vultr vision model), `decide` (L3 intent in words + a target id
+ a verdict on the active step, same model) and `control` (Jev: reads plan + frame + state and
replies with the raw inputs a human presses: move stick in camera space, aim yaw, buttons, or throttle, brake, steer;
grammar-constrained JSON). When Jev is unreachable the Vultr flash model answers the same prompt.
Plan and decide stream so the time to first token can be shown next to the total.
"""
import json
import os
import re
import time
import urllib.request
from pathlib import Path

API = "https://api.vultrinference.com/v1/chat/completions"
KEY_FILE = Path("/opt/agent/.config/vultr-inference-key")
JEV_URL = os.environ.get("CITY_JEV_URL", "")
VERDICTS = ("doing", "done", "failed")

WORLD = """You are the villain of an open-world crime sandbox video game: a neon coast city at dusk. Nobody gives you missions. You are a cartoon game crook with your own motive, and you say which one drives you right now, for example: get rich fast, rob whoever carries the most cash, take revenge on whoever just hit you, rule the block, own the best car in town, cause the biggest chain explosion, outrun everyone, or just see the city. Change motive when the game gives you a reason. What you do about it is yours to plan: explore, steal a car, drive, fight, rob, flee, blow something up, or stand and watch. Nothing is required of you.
What pays: knocking someone out gets the cash they carry ("cash" under people); stolen cars sell at the chop_shop (stop the car there; valuable, undamaged cars pay most). At 0 health you lose cash and wake up at the hotel. You have fists and kicks up close, a pistol and a rifle for distance, and grenades. Things explode: a grenade, a red fuel barrel that is shot, rammed or caught in a blast, and any car damaged to 100 (it burns 4 s, then blows up, so get out and away). A blast within 8 m throws you too.
You play on a gamepad, like a human, and you plan on three levels. A separate controller model reads your plan and works the sticks, pedals and buttons itself. Write what to achieve, never how to move: no compass directions and no walk, run, drive, turn or aim instructions. The controller is slow and heads straight for the target it is given, so start with what is near and in the open: people with \"clear\": true and the closest cars beat a richer target far away.
Image: left is your chase camera; right is a north-up map centred on you (pink arrow = you, grey = streets, dark blocks = buildings, coloured rectangles = cars with ids, yellow dots = people, red dots = people attacking you, cyan squares = places).
State: "facing" is your compass heading; "open" is how many metres are free to the N, E, S and W of you; "cars", "people", "places" and "barrels" list ids with dist (m) and compass dir; people have "clear": true when nothing stands between you; "events" are the latest things that happened."""

PLAN_SYSTEM = WORLD + """
Level 1 is your long-term goal (lives about a minute) with the motive behind it. Level 2 is 3 to 5 ordered steps toward it, each at most 8 words, concrete outcomes (steal car3, sell it at the chop_shop, rob ped2, blow up barrel1).
Reply with ONLY one JSON object, no prose:
{"goal": "long-term goal, max 12 words", "motive": "villain motive, max 8 words", "steps": ["step 1", "step 2", ...]}
When "failed" is given, that step did not work for the reason stated: plan around it. When "event" is given, something big happened: reconsider the goal. Vary what you do; do not repeat one loop forever."""

DECIDE_SYSTEM = WORLD + """
You are at level 3: about every 2 s you say what you are trying to get done right now and which thing it is about.
Reply with ONLY one JSON object, no prose:
{"intent": "the outcome wanted now, max 10 words", "target": the id from cars, people, places or barrels it is about, or null, "verdict": "doing" | "done" | "failed", "why": "max 10 words"}
verdict is about the active step: "doing" while it is under way, "done" when it is complete, "failed" when it cannot work (blocked, stuck, target gone, knocked out). The controller is told the target's distance and bearing, nothing else about it; a target with a larger dist than your weapon "reach" cannot be hit."""

CONTROL_SYSTEM = """You hold the gamepad of the game character in the centre of the image (left: the chase camera behind the character; right: a north-up map, pink arrow = you). Read the plan and the state, then press the controls for the next moment. Reply with the inputs only, as one JSON object.
On foot: "move" is the left stick in camera space [x, y] (x: -1 left, 1 right; y: 1 away from the camera, -1 toward it), "yaw" turns the aim (negative left, positive right, 0 holds it), "buttons" lists the buttons held now, any of sprint, fire, punch, kick, jump, enter, throw, swap. fire needs a gun and the aim on the target and is only for a plan that says to shoot, punch and kick need the target within 1 m, enter needs a car door within 2 m, swap changes weapon.
In a car: "throttle" (1 full, 0.5 half, 0 off, -1 reverse), "brake" (0 or 1), "steer" (-1 full left to 1 full right), "buttons": handbrake, exit.
State: "free" is the open metres ahead, left, right and behind. "target" is the thing the plan is about, with its distance in metres. On foot "screen" says where it is from the camera's forward (push the stick that way: ahead = [0,1], 45 deg right = [1,1], 90 deg left = [-1,0], behind = [0,-1]) and "aim" where it is from your aim. In a car "nose" says where it is from the car's nose.
Examples:
Now: steal car3. State: {"driving":false,"free":{"ahead":20,"left":9,"right":3,"behind":6},"target":{"id":"car3","dist":14,"screen":"50 deg left","aim":"50 deg left"}}
{"move":[-1,1],"yaw":-0.5,"buttons":["sprint"]}
Now: steal car3. State: {"driving":false,"free":{"ahead":20,"left":4,"right":8,"behind":9},"target":{"id":"car3","dist":9,"screen":"ahead","aim":"10 deg right"}}
{"move":[0,1],"yaw":0.2,"buttons":["sprint"]}
Now: steal car3. State: {"driving":false,"free":{"ahead":2,"left":4,"right":8,"behind":9},"target":{"id":"car3","dist":1,"screen":"ahead","aim":"ahead"}}
{"move":[0,0],"yaw":0,"buttons":["enter"]}
Now: rob ped4. State: {"driving":false,"weapon":"fists","target":{"id":"ped4","dist":7,"screen":"100 deg right","aim":"100 deg right"}}
{"move":[1,0],"yaw":1,"buttons":["sprint"]}
Now: rob ped4. State: {"driving":false,"weapon":"fists","target":{"id":"ped4","dist":1,"screen":"10 deg left","aim":"5 deg right"}}
{"move":[0,1],"yaw":0.2,"buttons":["punch"]}
Now: rob ped4. State: {"driving":false,"weapon":"fists","target":{"id":"ped4","dist":12,"screen":"170 deg left","aim":"170 deg left"}}
{"move":[0,-1],"yaw":-1,"buttons":["sprint"]}
Now: shoot barrel2. State: {"driving":false,"weapon":"pistol","target":{"id":"barrel2","dist":18,"screen":"70 deg right","aim":"70 deg right"}}
{"move":[0,0],"yaw":1,"buttons":[]}
Now: shoot barrel2. State: {"driving":false,"weapon":"pistol","target":{"id":"barrel2","dist":18,"screen":"20 deg left","aim":"ahead"}}
{"move":[0,0],"yaw":0,"buttons":["fire"]}
Now: sell the car at the chop_shop. State: {"driving":true,"kmh":38,"free":{"ahead":30,"left":3,"right":3,"behind":30},"target":{"id":"chop_shop","dist":80,"nose":"15 deg right"}}
{"throttle":1,"brake":0,"steer":0.2,"buttons":[]}
Now: sell the car at the chop_shop. State: {"driving":true,"kmh":25,"free":{"ahead":30,"left":9,"right":3,"behind":30},"target":{"id":"chop_shop","dist":60,"nose":"60 deg left"}}
{"throttle":0.5,"brake":0,"steer":-1,"buttons":[]}
Now: sell the car at the chop_shop. State: {"driving":true,"kmh":2,"free":{"ahead":1,"left":6,"right":2,"behind":14},"target":{"id":"chop_shop","dist":40,"nose":"90 deg left"}}
{"throttle":-1,"brake":0,"steer":1,"buttons":[]}
Now: sell the car at the chop_shop. State: {"driving":true,"kmh":30,"free":{"ahead":12,"left":4,"right":4,"behind":30},"target":{"id":"chop_shop","dist":5,"nose":"ahead"}}
{"throttle":0,"brake":1,"steer":0,"buttons":[]}"""
FOOT_BUTTONS = ("sprint", "fire", "punch", "kick", "jump", "enter", "throw", "swap")
CAR_BUTTONS = ("handbrake", "exit")


def _grammar(axes, buttons):
    """GBNF for llama-server: the reply can only be the inputs object, so no token is spent on anything else."""
    return (f'root ::= "{{" {axes} ",\\"buttons\\":[" (btn ("," btn)?)? "]}}"\n'
            'ax ::= "-1" | "0" | "1"\nfine ::= "-1" | "-0.5" | "-0.2" | "0" | "0.2" | "0.5" | "1"\n'
            "btn ::= " + " | ".join(f'"\\"{b}\\""' for b in buttons))


GRAMMAR = {False: _grammar(r'"\"move\":[" ax "," ax "],\"yaw\":" fine', FOOT_BUTTONS),
           True: _grammar(r'"\"throttle\":" ("-1" | "0" | "0.5" | "1") ",\"brake\":" ("0" | "1") ",\"steer\":" fine', CAR_BUTTONS)}


def read_inputs(text, driving):
    """A model's reply as raw pad inputs, numbers clamped to a stick's range. A reply that is not the inputs object is an error, never a guess."""
    p = _json(text)
    unit = lambda v: max(-1.0, min(1.0, float(v)))
    try:
        if driving:
            out = {"throttle": unit(p["throttle"]), "brake": max(0.0, unit(p["brake"])), "steer": unit(p["steer"])}
        else:
            x, y = p["move"]
            out = {"move": [unit(x), unit(y)], "yaw": unit(p["yaw"])}
    except (KeyError, TypeError) as e:
        raise ValueError(f"not the inputs object: {text[:80]!r}") from e
    held = p.get("buttons") if isinstance(p.get("buttons"), list) else []
    out["buttons"] = [b for b in (CAR_BUTTONS if driving else FOOT_BUTTONS) if b in held]
    return out


def _key():
    return os.environ.get("VULTR_INFERENCE_KEY") or KEY_FILE.read_text().strip()


def _chat(model, system, frame_b64, text, effort, max_tokens, timeout, stream=True):
    body = {"model": model, "stream": stream, "max_tokens": max_tokens, "temperature": 0.5, "reasoning_effort": effort,
            "messages": [{"role": "system", "content": system},
                         {"role": "user", "content": [
                             {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{frame_b64}"}},
                             {"type": "text", "text": text}]}]}
    req = urllib.request.Request(API, data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {_key()}", "Content-Type": "application/json"})
    t0 = time.monotonic()
    ttft, parts = None, []
    with urllib.request.urlopen(req, timeout=timeout) as r:
        if not stream:
            return json.load(r)["choices"][0]["message"]["content"], round((time.monotonic() - t0) * 1000), round((time.monotonic() - t0) * 1000)
        for line in r:
            if not line.startswith(b"data: ") or line.startswith(b"data: [DONE]"):
                continue
            choices = json.loads(line[6:]).get("choices") or [{}]
            piece = (choices[0].get("delta") or {}).get("content")
            if piece:
                ttft = ttft if ttft is not None else time.monotonic() - t0
                parts.append(piece)
    total = time.monotonic() - t0
    return "".join(parts), round((ttft or total) * 1000), round(total * 1000)


def _state(state):
    return "State: " + json.dumps(state, separators=(",", ":"))


def plan(model, frame_b64, state, why, failed, effort="none", timeout=10):
    """L1 + L2. `why` is "start", "steps done", "event: ..." or "refresh"; `failed` the step that did not work and its reason, or None."""
    note = f"\nPlan because: {why}." + (f" Failed step: {failed}." if failed else "")
    text, ttft, total = _chat(model, PLAN_SYSTEM, frame_b64, _state(state) + note, effort, 300, timeout)
    return parse_plan(text), ttft, total


def decide(model, frame_b64, state, goal, steps, active, effort="none", timeout=8):
    """L3: the intent in words for the controller, the target it is about and a verdict on the active step."""
    note = f"\nGoal: {goal}\nSteps: {json.dumps(steps)}\nActive step: {active}"
    text, ttft, total = _chat(model, DECIDE_SYSTEM, frame_b64, _state(state) + note, effort, 160, timeout)
    return parse_decide(text), ttft, total


def _clean(text, n):
    return re.sub(r"\s+", " ", str(text)).replace("—", ", ").strip()[:n]


def _json(text):
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        raise ValueError(f"no JSON in reply: {text[:80]!r}")
    p = json.loads(m.group(0))
    if not isinstance(p, dict):
        raise ValueError("reply is not an object")
    return p


def parse_plan(text):
    p = _json(text)
    steps = [_clean(x, 60) for x in p.get("steps") or [] if isinstance(x, str) and x.strip()][:5]
    if not steps or not _clean(p.get("goal") or "", 1):
        raise ValueError("plan without goal or steps")
    return {"goal": _clean(p["goal"], 90), "motive": _clean(p.get("motive") or "", 70), "steps": steps}


def parse_decide(text):
    p = _json(text)
    target = p.get("target").lower() if isinstance(p.get("target"), str) else None
    return {"intent": _clean(p.get("intent") or "", 80),
            "target": target if target and re.fullmatch(r"[a-z_0-9]{1,24}", target) else None,
            "verdict": p.get("verdict") if p.get("verdict") in VERDICTS else "doing", "why": _clean(p.get("why") or "", 80)}


def _ask(state, plan):
    return f"Plan: {plan['goal']}\nStep: {plan['step']}\nNow: {plan['intent']}. State: " + json.dumps(state, separators=(",", ":"))


def jev(frame_b64, state, plan, timeout=4):
    """The raw inputs from Imajev on llama-server, grammar-constrained. The system prompt never changes, so its KV cache stays warm."""
    driving = bool(state.get("driving"))
    body = {"max_tokens": 48, "temperature": 0, "grammar": GRAMMAR[driving], "cache_prompt": True, "chat_template_kwargs": {"enable_thinking": False},
            "messages": [{"role": "system", "content": CONTROL_SYSTEM},
                         {"role": "user", "content": [{"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{frame_b64}"}},
                                                      {"type": "text", "text": _ask(state, plan)}]}]}
    req = urllib.request.Request(JEV_URL + "/v1/chat/completions", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return read_inputs(json.load(r)["choices"][0]["message"]["content"], driving)


def flash(model, frame_b64, state, plan, effort="none", timeout=6):
    """The same prompt answered by a Vultr model: the fallback when Jev is offline. Returns (inputs, ttft, total) like plan()."""
    text, ttft, total = _chat(model, CONTROL_SYSTEM, frame_b64, _ask(state, plan), effort, 60, timeout, stream=False)
    return read_inputs(text, bool(state.get("driving"))), ttft, total
