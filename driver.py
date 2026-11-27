"""The AI player's three model calls: a plan, a short-term intent, and the controller that holds the pad.

Jonas (27 Nov): the model plans freely but every step of walking, aiming and driving is the character working the
controls, and the plans live on three levels. So there are three calls, none of which computes a stick value from a
bearing in our code: `plan` (L1 long-term goal + L2 steps, Vultr vision model), `decide` (L3 intent in words + a target id
+ a verdict on the active step, same model) and `control` (Jev: reads plan + frame + state and
replies with the raw inputs a human presses: move stick in camera space, aim yaw, buttons, or throttle, brake, steer;
grammar-constrained JSON). When Jev is unreachable the Vultr flash model answers the same prompt.
Plan and decide stream so the time to first token can be shown next to the total.
"""
import http.client
import json
import math
import os
import re
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://api.vultrinference.com/v1/chat/completions"
KEY_FILE = Path("/opt/agent/.config/vultr-inference-key")
JEV_URL = os.environ.get("CITY_JEV_URL", "")
VERDICTS = ("doing", "done", "failed")

WORLD = """You are the villain of an open-world crime sandbox video game: a neon coast city at dusk. Nobody gives you missions. You are a cartoon game crook with your own motive, and you say which one drives you right now, for example: get rich fast, rob whoever carries the most cash, take revenge on whoever just hit you, rule the block, own the best car in town, cause the biggest chain explosion, outrun everyone, or just see the city. Change motive when the game gives you a reason. What you do about it is yours to plan: explore, steal a car, drive, fight, rob, flee, blow something up, or stand and watch. Nothing is required of you.
What pays: knocking someone out gets the cash they carry ("cash" under people); stolen cars sell at the chop_shop (stop the car there; valuable, undamaged cars pay most). At 0 health you lose cash and wake up at the hotel. You have fists and kicks up close, a pistol and a rifle for distance, and grenades. Things explode: a grenade, a red fuel barrel that is shot, rammed or caught in a blast, and any car damaged to 100 (it burns 4 s, then blows up, so get out and away). A blast within 8 m throws you too.
You play on a gamepad, like a human, and you plan on three levels. A separate controller model reads your plan and works the sticks, pedals and buttons itself. Write what to achieve, never how to move: no compass directions and no walk, run, drive, turn or aim instructions. The controller is slow and heads straight for the target it is given, so start with what is near and in the open: people with \"clear\": true and the closest cars beat a richer target far away.
Image: a heading-up map of the 5 m around you (pink arrow = you in the centre, up = where you face; rings at 1, 2.5 and 5 m; what is further away is only in the text; grey-blue blocks = buildings, green dots = tree trunks, dark grey = streets, rectangles = cars at true size, yellow dots = people, red dots = people attacking you, small red dots = fuel barrels, cyan squares = places; the fading pink line is where you went in the last 10 s; the green ring is the current target with the dashed route to it and numbered waypoints). Some calls add your chase camera under the map.
State: "facing" is your compass heading; "open" is how many metres are free to the N, E, S and W of you; "cars", "people", "places" and "barrels" list ids with dist (m) and compass dir; people have "clear": true when nothing stands between you; "events" are the latest things that happened."""

PLAN_SYSTEM = WORLD + """
Level 1 is your long-term goal (lives about a minute) with the motive behind it. Level 2 is 3 to 5 ordered steps toward it, each at most 8 words, concrete outcomes (steal car3, sell it at the chop_shop, rob ped2, blow up barrel1).
Reply with ONLY one JSON object, no prose:
{"goal": "long-term goal, max 12 words", "motive": "villain motive, max 8 words", "steps": ["step 1", "step 2", ...]}
In a car, plan car steps (drive to a place, sell the car at the chop_shop, get out); people can only be hit on foot. Prefer targets that are near and keep still (people sitting, queuing, chatting or standing, parked cars): someone walking or jogging keeps the gap and is hard to reach.
When "failed" is given, that step did not work for the reason stated: plan around it. When "event" is given, something big happened: reconsider the goal. Vary what you do; do not repeat one loop forever."""

DECIDE_SYSTEM = WORLD + """
You are at level 3: about every 2 s you say what you are trying to get done right now and which thing it is about.
Reply with ONLY one JSON object, no prose:
{"intent": "the outcome wanted now, max 10 words", "target": the id from cars, people, places or barrels it is about, or null, "verdict": "doing" | "done" | "failed", "why": "max 10 words"}
Stay with the active step until it is done. The text under "Now, in your own frame" has positions as x metres right and y metres ahead of you, the route, whether the target is getting nearer and a flag: LOOP means you went back and forth, STUCK means no progress; then name another target for the step or another approach, and call it failed only when that is impossible too.
verdict is about the active step: "doing" while it is under way, "done" when it is complete, "failed" when it cannot work (blocked, stuck, target gone, knocked out). The controller is told the target's distance and bearing, nothing else about it; a target with a larger dist than your weapon "reach" cannot be hit."""

CONTROL_SYSTEM = {False: """You hold the gamepad of a game character on foot. For each state line answer exactly six characters: five digits for the analog controls MOVE STRAFE TURN PITCH POWER, then the action letter. Nothing else.
MOVE 1-9: 5 stand, 9 full speed forward, 7 walk, 6 too little to move, 1 full back. STRAFE 1-9: 5 none, 9 right, 1 left. TURN 1-9 turns you and your aim by an angle from where you face in this line, like dragging a mouse: 5 none, 6 8 deg right, 7 30, 8 70, 9 150; 4, 3, 2, 1 the same to the left. So when ahead 5; slightly right 6, right 7, hard right 8, behind right 9; slightly left 4, left 3, hard left 2, behind left 1. PITCH 1-9: 5 hold, above 5 raises the aim, one step per 3 degrees of el. POWER 0-9: how hard the action is pressed (fire rate, hit strength), 0 without an action.
Letters: n none, f fire, p punch, k kick, e enter car, g grenade, s swap weapon, j jump.
The line: "free" open metres ahead, left, right; "rays R m:" the distance in m to the nearest solid thing in each of eight directions (building, tree, lamp post, fence, hydrant, car; bench and crate too in a car), none further than R. "v" speed m/s over the ground; "turning" your turn rate now; "blocked_ahead <thing>": you push forward and do not move, that thing is in front: do not push on, step to the side whose rays are longer (STRAFE 1 left, 9 right) until the ray ahead opens, then walk. "STUCK n s" seconds without progress: then back off and strafe to the freer side. "LOOP": you went back and forth, keep to the route. "route" is the next point of the way to the target (around buildings): side, distance, whether you are closing. "turn_needed_deg": how far to turn to face it when this answer lands (the turn you are making goes on meanwhile), minus = to the left. A route behind you: whatever the plan wants, stand (MOVE 5) and turn round first (TURN 1 when turn_needed_deg is below -100, 9 when above 100), walk once it is in front; hard left or right: walk (MOVE 7) while you turn. "inside turning circle": the route point is too near to reach while turning: stand (MOVE 5) and turn until it is ahead, then walk. "slow down": walk (MOVE 7), do not run past it. "target moving": the route already leads the target, follow the route. "hit: not in reach, X m": walk (MOVE 7) at it until it is under 1.3 m, then hit. Last comes what the plan wants and whether it can be done now. Then "options": inputs you could give and where each leaves you after 1 s held (degrees off the route's direction, metres nearer or farther), predicted by the game; answer the one that gets you there, or your own six characters.""",
                  True: """You hold the gamepad of a car. For each state line answer exactly six characters: five digits for the analog controls THROTTLE BRAKE STEER HANDBRAKE POWER, then the action letter. Nothing else.
THROTTLE 1-9: 5 coast, 9 full, 1 full reverse. BRAKE 0-9. STEER 1-9: 5 straight, above 5 right, about one step per 12 degrees of the route. HANDBRAKE 0-9. POWER 0-9: 9 with an action, else 0. Letters: n none, x get out, b drop a bomb (helicopter, "bombs" left above 0; it lands ahead along your flight).
The line: "free" open metres ahead, left, right; "rays R m:" the distance in m to the nearest solid thing in each of eight directions (building, tree, lamp post, fence, hydrant, car; bench and crate too in a car), R is what 1.5 s at your speed covers. "v" speed m/s; "turning" your turn rate now; a ray ahead or ahead-left/right shorter than v x 1.5 is a crash coming: brake (BRAKE 9, THROTTLE 5) and steer to the side whose rays are longer. "brake now": what is ahead is nearer than you can stop in: BRAKE 9, THROTTLE 5 and steer to the side whose rays are longer. "blocked_ahead <thing>": you press the throttle and do not move: reverse (THROTTLE 1) and steer away from it. "STUCK n s" seconds without progress: then reverse and steer the other way. "LOOP": you went back and forth, keep to the route. "route" is the next point of the way to the target (around buildings): side, distance, whether you are closing. "turn_needed_deg": how far to turn to face it when this answer lands (the turn you are making goes on meanwhile), minus = to the left. Last comes what the plan wants and whether it can be done now. Then "options": inputs you could give and where each leaves you after 1 s held (degrees off the route's direction, metres nearer or farther), predicted by the game; answer the one that gets you there, or your own six characters."""}
# Worked examples (test/jev_bench.py shots), sent as earlier turns of the chat: a 4B decision model copies a pattern far better than it follows prose.
# The fourteen on-foot lines with a route behind or hard to a side and no action in reach are picked by hand from the same policy: the random
# draw had none and flash walked on in circles. Each plan ending has both sides: flash copies the side of the example whose ending matches.
SHOTS = {False: [x.split(" > ") for x in """foot, pistol in hand | free 5 6 8 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 0.0 | turning left 30 | ok | route behind left 166 deg, 1 m, not closing | turn_needed_deg -166 | shoot: clear shot, target behind left 166 deg, el -3 > 55140n
foot, fists in hand | free 21 10 8 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 0.0 | turning no | ok | route slightly left 3 deg, 1 m, not closing | turn_needed_deg -3 | get in: door in reach > 55559e
foot, fists in hand | free 24 4 7 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 4, ahead-left 5 | v 2.3 | turning no | ok | route left 19 deg, 1 m, closing | turn_needed_deg -19 | get in: door in reach > 55559e
foot, pistol in hand | free 11 6 5 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning right 30 | ok | route ahead, 6 m, closing | turn_needed_deg 0 | go there > 95550n
foot, fists in hand | free 14 10 1 | rays 5 m: ahead 5, ahead-right 5, right 1.0, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning left 30 | ok | route slightly right 3 deg, 41 m, closing | turn_needed_deg 3 | go there > 95650n
foot, fists in hand | free 20 12 6 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning no | ok | route right 19 deg, 22 m, closing | turn_needed_deg 19 | get in: door not in reach > 95750n
foot, pistol in hand | free 23 6 5 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 0.0 | turning no | ok | route slightly right 7 deg, 1 m, not closing | turn_needed_deg 7 | get in: door in reach > 55559e
foot, fists in hand | free 1 8 11 | rays 5 m: ahead 1.0, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 4 | v 0.1 | turning no | STUCK 4 s | route behind right 127 deg, 2 m, not closing | turn_needed_deg 127 | shoot: no gun in hand > 55559s
foot, pistol in hand | free 13 3 1 | rays 5 m: ahead 5, ahead-right 5, right 1.0, behind-right 5, behind 5, behind-left 5, left 3, ahead-left 5 | v 2.3 | turning left 30 | ok | route slightly left 3 deg, 1 m, closing | turn_needed_deg -3 | shoot: clear shot, target slightly left 3 deg, el -6 > 55430n
foot, rifle in hand | free 14 3 2 | rays 5 m: ahead 5, ahead-right 5, right 2.0, behind-right 5, behind 5, behind-left 5, left 3, ahead-left 5 | v 2.3 | turning right 30 | ok | route right 22 deg, 5 m, closing | turn_needed_deg 22 | go there > 95750n
foot, fists in hand | free 0 5 6 | rays 5 m: ahead 0.0, ahead-right 3, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 2.5 | v 0.1 | turning no | STUCK 2 s | route right 22 deg, 2 m, not closing | turn_needed_deg 22 | hit: not in reach, 2.0 m, needs 1.3 > 39750n
foot, pistol in hand | free 19 5 6 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 5.2 | turning left 30 | ok | route ahead, 1 m, closing | turn_needed_deg 0 | shoot: clear shot, target ahead, el -6 > 55530n
foot, rifle in hand | free 1 6 6 | rays 5 m: ahead 1.0, ahead-right 4, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 4 | v 0.1 | turning no | STUCK 4 s | route slightly right 4 deg, 1 m, not closing | turn_needed_deg 4 | grenade: not in range > 39650n
foot, pistol in hand | free 21 9 11 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning left 30 | ok | route ahead, 16 m, closing | turn_needed_deg 0 | get in: door not in reach > 95550n
foot, rifle in hand | free 3 3 2 | rays 5 m: ahead 3, ahead-right 2.5, right 2.0, behind-right 5, behind 5, behind-left 5, left 3, ahead-left 3 | v 2.3 | turning left 30 | ok | route slightly left 4 deg, 1 m, closing | turn_needed_deg -4 | shoot: clear shot, target slightly left 4 deg, el 0 > 55450n
foot, pistol in hand | free 1 1 6 | rays 5 m: ahead 1.0, ahead-right 4, right 5, behind-right 5, behind 5, behind-left 5, left 1.0, ahead-left 1.0 | v 0.1 | turning right 30 | STUCK 2 s | route ahead, 1 m, not closing | turn_needed_deg 0 | arrived, stand > 55550n
foot, rifle in hand | free 11 6 3 | rays 5 m: ahead 5, ahead-right 5, right 3, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning left 30 | ok | route slightly right 7 deg, 2 m, closing | turn_needed_deg 7 | arrived, stand > 55550n
foot, pistol in hand | free 21 2 6 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 2.0, ahead-left 5 | v 5.2 | turning no | ok | route behind right 125 deg, 1 m, closing | turn_needed_deg 125 | hit: in reach > 55958k
foot, rifle in hand | free 11 8 12 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning no | ok | route left 14 deg, 1 m, closing | turn_needed_deg -14 | shoot: no clear shot > 85350n
foot, rifle in hand | free 17 5 3 | rays 5 m: ahead 5, ahead-right 5, right 3, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning left 30 | ok | route ahead, 5 m, closing | turn_needed_deg 0 | shoot: clear shot, target ahead, el 0 > 55559f
foot, fists in hand | free 17 1 4 | rays 5 m: ahead 5, ahead-right 5, right 4, behind-right 5, behind 5, behind-left 5, left 1.0, ahead-left 5 | v 2.3 | turning no | ok | route behind left 111 deg, 2 m, closing | turn_needed_deg -111 | shoot: no gun in hand > 55559s
foot, pistol in hand | free 11 9 12 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning left 30 | ok | route ahead, 1 m, closing | turn_needed_deg 0 | get in: door in reach > 55559e
foot, pistol in hand | free 16 11 2 | rays 5 m: ahead 5, ahead-right 5, right 2.0, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 5.2 | turning right 30 | ok | route ahead, 2 m, closing | turn_needed_deg 0 | arrived, stand > 55550n
foot, rifle in hand | free 0 5 8 | rays 5 m: ahead 0.0, ahead-right 4, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 2.5 | v 0.1 | turning no | STUCK 2 s | route behind right 152 deg, 36 m, not closing | turn_needed_deg 152 | hit: not in reach, 36.0 m, needs 1.3 > 39950n
foot, fists in hand | free 18 6 7 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning no | ok | route behind left 179 deg, 24 m, not closing | turn_needed_deg -179 | go there > 55150n
foot, pistol in hand | free 12 9 4 | rays 5 m: ahead 5, ahead-right 5, right 4, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 0.0 | turning no | ok | route behind right 158 deg, 40 m, not closing | turn_needed_deg 158 | go there > 55950n
foot, fists in hand | free 22 5 8 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 5.2 | turning left 30 | ok | route behind left 132 deg, 9 m, not closing | turn_needed_deg -132 | get in: door not in reach > 55150n
foot, rifle in hand | free 9 7 10 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning right 30 | ok | route behind right 104 deg, 61 m, not closing | turn_needed_deg 104 | hit: not in reach, 61.0 m, needs 1.3 > 55950n
foot, pistol in hand | free 13 5 9 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning no | ok | route behind left 118 deg, 47 m, not closing | turn_needed_deg -118 | hit: not in reach, 47.0 m, needs 1.3 > 55150n
foot, fists in hand | free 20 10 6 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 0.0 | turning no | ok | route behind right 171 deg, 15 m, not closing | turn_needed_deg 171 | get in: door not in reach > 55950n
foot, rifle in hand | free 21 4 7 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 4, ahead-left 5 | v 2.3 | turning no | ok | route behind right 149 deg, 64 m, not closing | turn_needed_deg 149 | grenade: not in range > 55950n
foot, pistol in hand | free 10 8 8 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 0.0 | turning no | ok | route behind left 162 deg, 38 m, not closing | turn_needed_deg -162 | grenade: not in range > 55150n
foot, pistol in hand | free 6 11 5 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning no | ok | route behind right 127 deg, 20 m, not closing | turn_needed_deg 127 | shoot: no clear shot > 55950n
foot, rifle in hand | free 14 6 9 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 5.2 | turning no | ok | route behind left 109 deg, 52 m, not closing | turn_needed_deg -109 | shoot: no clear shot > 55150n
foot, fists in hand | free 15 8 5 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning no | ok | route hard left 78 deg, 30 m, not closing | turn_needed_deg -78 | go there > 75250n
foot, pistol in hand | free 7 4 11 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 4, ahead-left 5 | v 2.3 | turning no | ok | route hard right 64 deg, 12 m, closing | turn_needed_deg 64 | go there > 75850n
foot, fists in hand | free 10 6 9 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning no | ok | route right 33 deg, 3 m, closing | turn_needed_deg 33 | go there > 85750n
foot, rifle in hand | free 26 7 6 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 5.2 | turning no | ok | route left 31 deg, 48 m, closing | turn_needed_deg -31 | go there > 85350n
foot, rifle in hand | free 19 3 7 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 3, ahead-left 5 | v 5.2 | turning no | ok | route ahead, 36 m, closing | turn_needed_deg 0 | hit: not in reach, 36.0 m, needs 1.3 > 95550n
foot, pistol in hand | free 14 12 8 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 0.0 | turning no | ok | route ahead, 52 m, not closing | turn_needed_deg 0 | get in: door not in reach > 95550n
foot, fists in hand | free 0 9 2 | rays 5 m: ahead 0.1, ahead-right 0.3, right 2.0, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 4 | v 0.0 | turning no | blocked_ahead tree | ok | route ahead, 12 m, not closing | turn_needed_deg 0 | go there > 51550n
foot, pistol in hand | free 0 1 8 | rays 5 m: ahead 0.0, ahead-right 3.0, right 5, behind-right 5, behind 5, behind-left 1.5, left 0.6, ahead-left 0.4 | v 0.1 | turning no | blocked_ahead building | STUCK 2 s | route slightly right 8 deg, 20 m, not closing | turn_needed_deg 8 | go there > 59650n
foot, fists in hand | free 1 6 7 | rays 5 m: ahead 0.8, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 4 | v 2.3 | turning no | ok | route ahead, 9 m, closing | turn_needed_deg 0 | go there > 77550n
foot, fists in hand | free 0 4 9 | rays 5 m: ahead 0.1, ahead-right 2.5, right 5, behind-right 5, behind 5, behind-left 5, left 4, ahead-left 0.6 | v 0.0 | turning no | blocked_ahead lamp post | ok | route slightly left 5 deg, 7 m, not closing | turn_needed_deg -5 | hit: not in reach, 7.0 m, needs 1.3 > 59550n
foot, fists in hand | free 20 8 8 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 5.2 | turning right 50 | ok | route hard right 70 deg, 5 m, not closing | turn_needed_deg 70 | inside turning circle: turn on the spot first (MOVE 5) | hit: not in reach, 5.4 m, needs 1.3 > 55850n
foot, pistol in hand | free 14 9 6 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 2.3 | turning left 40 | ok | route hard left 88 deg, 4 m, not closing | turn_needed_deg -88 | inside turning circle: turn on the spot first (MOVE 5) | get in: door not in reach > 55250n
foot, fists in hand | free 12 6 7 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 5.2 | turning no | ok | route slightly right 6 deg, 2 m, closing | turn_needed_deg 6 | slow down: 2.0 m to go | hit: not in reach, 2.2 m, needs 1.3 > 75650n
foot, fists in hand | free 25 10 9 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 5.2 | turning no | ok | route slightly left 8 deg, 9 m, closing | turn_needed_deg -8 | target moving 2.1 m/s, route leads to where it will be | hit: not in reach, 8.7 m, needs 1.3 > 95450n""".split("\n")],
         True: [x.split(" > ") for x in """car | free 7 6 8 | rays 6 m: ahead 6, ahead-right 6, right 6, behind-right 6, behind 6, behind-left 6, left 6, ahead-left 6 | v 4.0 | turning no | ok | route behind left 136 deg, 4 m, closing | turn_needed_deg -136 | get out: still rolling > 59500n
car | free 0 7 3 | rays 5 m: ahead 0.0, ahead-right 1.5, right 3, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 4 | v 0.0 | turning no | STUCK 3 s | route ahead, 14 m, not closing | turn_needed_deg 0 | drive there > 10100n
car | free 0 3 5 | rays 5 m: ahead 0.0, ahead-right 2.5, right 5, behind-right 5, behind 5, behind-left 5, left 3, ahead-left 1.5 | v 0.0 | turning right 20 | STUCK 3 s | route ahead, 4 m, not closing | turn_needed_deg 0 | drive there > 10100n
car | free 1 3 3 | rays 5 m: ahead 1.0, ahead-right 2.0, right 3, behind-right 5, behind 5, behind-left 5, left 3, ahead-left 2.0 | v 0.0 | turning right 20 | STUCK 3 s | route hard left 50 deg, 17 m, not closing | turn_needed_deg -50 | drive there > 10900n
car | free 6 5 6 | rays 14 m: ahead 6, ahead-right 6, right 6, behind-right 14, behind 14, behind-left 14, left 5, ahead-left 6 | v 9.0 | turning right 20 | ok | route ahead, 116 m, closing | turn_needed_deg 0 | drive there > 90500n
car | free 16 1 9 | rays 14 m: ahead 14, ahead-right 12, right 9, behind-right 14, behind 14, behind-left 14, left 1.0, ahead-left 8 | v 9.0 | turning left 20 | ok | route slightly left 4 deg, 4 m, closing | turn_needed_deg -4 | arrived, stop > 59500n
car | free 7 4 8 | rays 6 m: ahead 6, ahead-right 6, right 6, behind-right 6, behind 6, behind-left 6, left 4, ahead-left 6 | v 4.0 | turning right 20 | ok | route ahead, 53 m, closing | turn_needed_deg 0 | drive there > 90500n
car | free 5 7 2 | rays 14 m: ahead 5, ahead-right 4, right 2.0, behind-right 14, behind 14, behind-left 14, left 7, ahead-left 6 | v 9.0 | turning no | ok | route ahead, 26 m, closing | turn_needed_deg 0 | get out: still rolling > 59500n
car | free 1 6 5 | rays 5 m: ahead 1.0, ahead-right 3, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 4 | v 0.0 | turning no | STUCK 3 s | route left 22 deg, 4 m, not closing | turn_needed_deg -22 | drive there > 10900n
car | free 5 4 6 | rays 21 m: ahead 5, ahead-right 6, right 6, behind-right 21, behind 21, behind-left 21, left 4, ahead-left 4 | v 14.0 | turning right 20 | ok | route ahead, 106 m, closing | turn_needed_deg 0 | drive there > 90500n
car | free 27 3 7 | rays 6 m: ahead 6, ahead-right 6, right 6, behind-right 6, behind 6, behind-left 6, left 3, ahead-left 6 | v 4.0 | turning no | ok | route behind left 134 deg, 4 m, closing | turn_needed_deg -134 | arrived, stop > 59500n
car | free 20 8 8 | rays 6 m: ahead 6, ahead-right 6, right 6, behind-right 6, behind 6, behind-left 6, left 6, ahead-left 6 | v 4.0 | turning right 20 | ok | route behind left 120 deg, 17 m, closing | turn_needed_deg -120 | drive there > 60100n
car | free 24 8 6 | rays 6 m: ahead 6, ahead-right 6, right 6, behind-right 6, behind 6, behind-left 6, left 6, ahead-left 6 | v 4.0 | turning no | ok | route ahead, 78 m, closing | turn_needed_deg 0 | drive there > 90500n
car | free 28 5 6 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 0.2 | turning right 20 | ok | route right 25 deg, 10 m, not closing | turn_needed_deg 25 | drive there > 80700n
car | free 9 4 8 | rays 21 m: ahead 9, ahead-right 21, right 8, behind-right 21, behind 21, behind-left 21, left 4, ahead-left 6 | v 14.0 | turning no | ok | route ahead, 60 m, closing | turn_needed_deg 0 | drive there > 59700n
car | free 0 3 9 | rays 5 m: ahead 0.2, ahead-right 0.5, right 5, behind-right 5, behind 5, behind-left 5, left 3.0, ahead-left 0.4 | v 0.1 | turning no | blocked_ahead building | ok | route right 30 deg, 15 m, not closing | turn_needed_deg 30 | drive there > 10100n
car | free 6 12 2 | rays 14 m: ahead 6, ahead-right 3.0, right 2.0, behind-right 14, behind 14, behind-left 14, left 12, ahead-left 14 | v 9.0 | turning no | ok | route ahead, 40 m, closing | turn_needed_deg 0 | drive there > 54300n
car | free 30 9 12 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 0.0 | turning no | ok | route behind left 138 deg, 23 m, not closing | turn_needed_deg -138 | drive there > 80100n
car | free 25 10 8 | rays 5 m: ahead 5, ahead-right 5, right 5, behind-right 5, behind 5, behind-left 5, left 5, ahead-left 5 | v 0.0 | turning no | ok | route slightly right 6 deg, 120 m, not closing | turn_needed_deg 6 | drive there > 90600n
car | free 9 8 6 | rays 21 m: ahead 9, ahead-right 12, right 6, behind-right 21, behind 21, behind-left 21, left 8, ahead-left 14 | v 14.0 | turning no | ok | route ahead, 60 m, closing | turn_needed_deg 0 | brake now: stopping takes 21 m, 9 m free ahead | drive there > 59300n
car | free 6 3 10 | rays 14 m: ahead 6, ahead-right 14, right 10, behind-right 14, behind 14, behind-left 14, left 3.0, ahead-left 4 | v 9.0 | turning no | ok | route slightly left 5 deg, 40 m, closing | turn_needed_deg -5 | brake now: stopping takes 10 m, 4 m free ahead | drive there > 59700n""".split("\n")]}
USES = {False: {"n": "none", "f": "fire", "p": "punch", "k": "kick", "e": "enter", "g": "throw", "s": "swap", "j": "jump"}, True: {"n": "none", "x": "exit", "b": "drop"}}
# GBNF for llama-server: the reply can only be the six characters, so an answer costs six tokens.
GRAMMAR = {False: 'root ::= [1-9] [1-9] [1-9] [1-9] [0-9] [nfpkegsj]', True: 'root ::= [1-9] [0-9] [1-9] [0-9] [0-9] [nxb]'}
SIGNED = {False: (True, True, True, True, False), True: (True, False, True, False, False)}


# The pad as the game reads it (static/sim.js, main.js press()): TURN = an angle (TURN_DEG by digit off 5) the aim turns to at
# up to 200 deg/s; a stick tilt over 0.3 walks at 2.3 m/s,
# MOVE 9 runs at 5.2; a car's yaw rate is speed / wheelbase x steer. Only for predicting what an input does, never to pick one.
TURN_DEG, LOOK_RAD_S, WALK, RUN, CAR_WB, CAR_STEER, CAR_ACC, CAR_BRAKE = (0, 8, 30, 70, 150), 3.5, 2.3, 5.2, 2.7, 0.6, 4.0, 8.0


def _ahead(code, driving, b, d, v, t=1.0, n=10):
    """Where `code` held for t s leaves the route point that is d m away at bearing b (deg, + = right): (deg off, m nearer)."""
    x, y, h, dt = d * math.sin(math.radians(b)), d * math.cos(math.radians(b)), 0.0, t / n
    for _ in range(n):
        if driving:
            v = max(-4.0, v + ((int(code[0]) - 5) / 4 * CAR_ACC - int(code[1]) / 9 * CAR_BRAKE * (1 if v > 0 else -1 if v < 0 else 0)) * dt)
            h += v / CAR_WB * math.tan((int(code[2]) - 5) / 4 * CAR_STEER) * dt
            fw, rt = v, 0.0
        else:
            want = math.copysign(math.radians(TURN_DEG[abs(int(code[2]) - 5)]), int(code[2]) - 5)
            h += max(-LOOK_RAD_S * dt, min(LOOK_RAD_S * dt, want - h))
            a, s = (int(code[0]) - 5) / 4, (int(code[1]) - 5) / 4
            speed = (RUN if a > 0.75 else WALK) if math.hypot(a, s) > 0.3 else 0.0
            m = math.hypot(a, s) or 1
            fw, rt = speed * a / m, speed * s / m
        x -= (math.sin(h) * fw + math.cos(h) * rt) * dt
        y -= (math.cos(h) * fw - math.sin(h) * rt) * dt
    off = math.degrees(math.atan2(math.sin(math.atan2(x, y) - h), math.cos(math.atan2(x, y) - h)))
    return round(off), round(d - math.hypot(x, y), 1)


# The plan endings that a button does now, and that button's input (on foot; TURN keeps facing the target while it hits).
ACTS = {"door in reach": "55559e", "hit: in reach": "55{t}58{hit}", "clear shot, target ahead": "55559f", "grenade: in range": "55559g",
        "no gun in hand": "55559s", "get out: stopped": "59509x"}


def options(line, driving):
    """A few candidate inputs for this state line with what each does over the next second, predicted from the pad's rates:
    "options: 95450n off 3 deg, 4.1 m nearer; ...". Flash answered full ahead with the route behind (it circles) and stood still
    with it ahead; seeing the outcome of each input lets it choose by result. Which one, or another, stays the model's answer."""
    f = dict(re.findall(r"(free|v|turn_needed_deg) (-?[\d.]+)", line))
    d = re.search(r"route [^|]*?(\d+) m", line)
    if "turn_needed_deg" not in f or not d:
        return ""
    b, d, v, want = int(f["turn_needed_deg"]), int(d.group(1)), float(f.get("v", 0)), line.rsplit(" | ", 1)[-1]
    left, right = (int(x) for x in re.search(r"free \d+ (\d+) (\d+)", line).groups())
    rays = re.search(r"rays \d+ m: ([^|]+)", line)
    if rays:   # the diagonals ahead say which side a step round a trunk or a corner gets past it
        r = [float(x.split()[-1]) for x in rays.group(1).split(",")]
        left, right = r[7] + r[6], r[1] + r[2]
    blocked = "blocked_ahead" in line
    k = lambda deg: 5 + (1 if deg > 0 else -1) * (0 if abs(deg) < 3 else 1 if abs(deg) < 10 else 2 if abs(deg) < 40 else 3 if abs(deg) < 90 else 4)
    if driving:
        steer = 5 + max(-4, min(4, round(b / 12)))
        codes = [f"90{steer}00n", f"60{steer}00n"] + ([f"10{10 - steer}00n"] if "STUCK" in line or blocked else []) + ([f"59{7 if right > left else 3}00n"] if rays and min(r[0], r[1], r[7]) < v * 1.5 else []) + (["59500n"] if re.search("arrived|get out", want) else [])
    else:
        codes = [f"95{k(b)}50n", f"75{k(b)}50n", f"55{1 if b < 0 else 9}50n"] + ([f"3{1 if left > right else 9}{k(b)}50n"] if "STUCK" in line else []) + ([f"5{1 if left > right else 9}550n"] if blocked else []) + (["55550n"] if "arrived" in want else [])
    wall = re.search(r"blocked_ahead ([a-z ]+?) \|", line)   # the rates know no walls: forward into one goes nowhere
    crash = driving and re.search(r"brake now: [^,]+, ([\d.]+) m free ahead", line)
    out = [f"{c} blocked by the {wall.group(1)}" if wall and int(c[0]) > 5 else f"{c} crashes into what is {crash.group(1)} m ahead" if crash and int(c[0]) > 5
           else f"{c} off {abs(off)} deg, {abs(near)} m {'nearer' if near >= 0 else 'farther'}"
           for c in dict.fromkeys(codes) for off, near in [_ahead(c, driving, b, d, v)]]
    act = ACTS.get(next((w for w in ACTS if w in want), None), "")
    return "options: " + "; ".join(out + ([f"{act.format(t=k(b), hit='p' if abs(b) < 20 else 'k')} {want.split(':')[0]}"] if act else []))


def ask(line, driving):
    """The controller's question: the browser's state line and the options for it."""
    o = options(line, driving)
    return f"{line} | {o}" if o else line


def read_inputs(text, driving):
    """A model's six characters as the five bars (signed ones -1..1, the rest 0..1) and the action. Anything else is an error, never a guess."""
    m = re.search(r"(\d{5})([a-z])", text)
    if not m or m.group(2) not in USES[driving]:
        raise ValueError(f"not the six input characters: {text[:40]!r}")
    bars = [max(-1.0, (int(d) - 5) / 4) if signed else int(d) / 9 for d, signed in zip(m.group(1), SIGNED[driving])]
    return {"bars": bars, "use": USES[driving][m.group(2)], "raw": m.group(0)}


def _key():
    return os.environ.get("VULTR_INFERENCE_KEY") or KEY_FILE.read_text().strip()


def _chat(model, system, frame_b64, text, effort, max_tokens, timeout, stream=True):
    body = {"model": model, "stream": stream, "max_tokens": max_tokens, "temperature": 0.5, "reasoning_effort": effort,
            "messages": [{"role": "system", "content": system},
                         {"role": "user", "content": ([{"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{frame_b64}"}}] if frame_b64 else [])
                          + [{"type": "text", "text": text}]}]}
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


def decide(model, frame_b64, state, goal, steps, active, ego="", effort="none", timeout=8):
    """L3: the intent in words for the controller, the target it is about and a verdict on the active step.
    `ego` is the browser's text table (static/ego.js): own frame positions, route, progress and the STUCK/LOOP flag."""
    note = f"\nGoal: {goal}\nSteps: {json.dumps(steps)}\nActive step: {active}" + (f"\nNow, in your own frame:\n{ego}" if ego else "")
    text, ttft, total = _chat(model, DECIDE_SYSTEM, frame_b64, _state(state) + note, effort, 160, timeout)
    return parse_decide(text), ttft, total


CROWD_SYSTEM = """You are the minds of the bystanders in an open-world crime sandbox video game: a neon coast city at dusk. Each line is one person on foot: id, everyday role, what they do now, position, health, then the nearest player (a human or a model, maybe a crook), its distance and weapon. Recent events come last.
Decide what each person does next, like a real person would: most keep to their day; players carry guns all the time here, so a gun alone is no reason: what happened is (gunfire, blasts, a beating in the events, a player attacking them) and it sends the people near it away; a tough one may stand up to an unarmed player who comes close; nobody walks toward a gun.
Reply with one line per person whose behaviour should change, nothing else: "<id> <act>" with act one of walk, hurry, sit, queue, flee, fight; add a third word for flee and fight: the id of who they run from or go for. Leave out everyone who should carry on as they are. No line at all is a fine answer when nothing happened."""
CROWD_ACTS = ("walk", "hurry", "sit", "queue", "flee", "fight")


def crowd(model, lines, events, effort="none", timeout=8):
    """The bystanders' next acts for one batch of sim.crowd() lines: [(id, act, target or None)], one call for all of them.
    Returns (orders, ttft, total) like plan(); lines that are not a known person and act are dropped, never guessed."""
    ids = {x.split(" ", 1)[0] for x in lines}
    text, ttft, total = _chat(model, CROWD_SYSTEM, None, "\n".join(lines) + "\nEvents: " + ("; ".join(events) or "none"), effort, 12 * len(lines), timeout, stream=False)
    return parse_crowd(text, ids), ttft, total


def parse_crowd(text, ids):
    orders = []
    for m in re.finditer(r"^\W*([a-z_0-9]{1,24})[ \t]+(walk|hurry|sit|queue|flee|fight)\b(?:[ \t]+([a-z_0-9-]{1,40}))?", text, re.M | re.I):
        who, act, target = m.group(1).lower(), m.group(2).lower(), m.group(3)
        if who in ids and who not in (o[0] for o in orders):
            orders.append((who, act, target if act in ("flee", "fight") else None))
    return orders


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


_jev = threading.local()   # one kept-alive connection per worker thread and server: a new one costs a round trip through the tunnel, a quarter of the call


def jev(line, driving, timeout=3, url=JEV_URL, key=""):
    """The inputs from the Jev model on llama-server (the CPU box at CITY_JEV_URL, or the GPU from gpu.py with its key):
    no image, one state line in, six grammar-constrained tokens out.
    Rules and examples never change, so each slot keeps them in its KV cache and evaluates only the last line."""
    turns = [m for q, a in SHOTS[driving] for m in ({"role": "user", "content": q}, {"role": "assistant", "content": a})]   # no options: with them the prompt is 6047 tokens, a slot holds 4096
    body = json.dumps({"max_tokens": 6, "temperature": 0, "grammar": GRAMMAR[driving], "cache_prompt": True, "chat_template_kwargs": {"enable_thinking": False},
                       "messages": [{"role": "system", "content": CONTROL_SYSTEM[driving]}, *turns, {"role": "user", "content": line}]})
    headers = {"Content-Type": "application/json", **({"Authorization": f"Bearer {key}"} if key else {})}
    conns = _jev.__dict__.setdefault("c", {})
    for fresh in (False, True):
        if fresh or url not in conns:
            u = urllib.parse.urlsplit(url)
            conns[url] = http.client.HTTPConnection(u.hostname, u.port or 80, timeout=timeout)
        c = conns[url]
        try:
            c.request("POST", "/v1/chat/completions", body, headers)
            r = c.getresponse()
            data = r.read()
            break
        except (http.client.HTTPException, OSError):   # the kept connection went stale: once more on a new one
            c.close()
            if fresh:
                raise
    if r.status != 200:
        raise ValueError(f"llama-server {r.status}: {data[:80]!r}")
    return read_inputs(json.loads(data)["choices"][0]["message"]["content"], driving)


def flash(model, line, driving, effort="none", timeout=6):
    """The same question answered by a Vultr model: the fallback when Jev is offline. Returns (inputs, ttft, total) like plan()."""
    system = CONTROL_SYSTEM[driving] + "\nExamples:\n" + "\n".join(f"{ask(q, driving)}\n{a}" for q, a in SHOTS[driving])
    text, ttft, total = _chat(model, system, None, ask(line, driving), effort, 12, timeout, stream=False)
    return read_inputs(text, driving), ttft, total
