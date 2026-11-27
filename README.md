# Vultr City

Our own open-world crime sandbox in the browser (three.js + Rapier physics): one neon coast block at dusk
where you walk, fight and shoot people, pull drivers out of cars, steal them and drive. By default a vision model
on Vultr Serverless Inference plays it as a cartoon villain with its own motive; the panel shows what it sees, its
plan as a live node graph, the live gamepad values and the control rate. "Play yourself" hands the same gamepad to you.

- `static/sim.js`: the whole game without rendering (physics, cars, people, fights, guns, grenades and explosions, the one gamepad `sim.pad`); runs in node.
- `static/controller0.js`: lane following for the traffic cars (the city's own drivers, never the player).
- `static/world.js`, `actors.js`, `gfx.js`: the city, the cars and people (rigged glTF models under `static/models`,
  all CC0, sources and the retarget in `ASSETS.md`), the renderer and effects.
- `static/main.js`, `index.html`: loop, keyboard, HUD, the plan graph and the three AI loops (plan, decide, control).
- `app.py`, `driver.py`: backend that holds the Vultr key, makes the three model calls and bounds the spend.
- `server/world.mjs`: the one shared city: the same `sim.js` in node with every visitor as a player
  (`createSim(RAPIER, { solo: false })`, `sim.join/leave/snapshot`); app.py runs it as a child and serves `/ws`.

Multiplayer (round 6, 27 Nov): opening the page is joining the one shared city, no login. `?solo=1` (or no socket
within 5 s) gives the old private city stepped in the browser, where the model plays by default.
- Server: app.py keeps `server/world.mjs` alive (restarted when it dies, players rejoined) and serves `/ws`. First
  message `{t:'you',id,name}` (auto name `guest-xxx`, `?name=`, `?id=` takes the same character back within 30 s; the
  page keeps its id in sessionStorage). The client sends `{pad:{...}}`, at most 30/s. Caps: 60 players, 50 per IP (an
  event's Wi-Fi is one IP). The world does not step while nobody is in it.
- Wire: 30 binary snapshots a second (`sim.snapshot`, layout in the comment above it in sim.js: 17 B a player, 11 B a
  person, 20 B a car; who did not change since the last one sent is left out, a full one every second and on every
  join), plus JSON text that no socket may miss: `{t:'roster', players:[[slot,id,name,ai]], gone:[prop indexes]}` on every
  join/leave and when a player hands the pad to the model or takes it back (`ai` 1 = the model plays: the pad upload says so;
  the HUD and the tab title show "N players online · M AI" from it) and `{t:'ev', e:[...]}` with the sim's events (shots, hits, smashes, booms). A slow socket skips
  snapshots, never text.
- Browser: a mirror. The same sim from the same seed, never stepped; `sim.apply(bytes)` keeps the last two samples of
  everything, `sim.blend(f)` draws one snapshot interval (33 ms) in the past between them (runs on ahead up to one interval when a snapshot is
  late). You wear the red jacket, the others the colour of their slot. Anything new the page should see of the world
  must go through `sim.snapshot`/`sim.apply` (or an event), or it exists only on the server.
- Not mirrored yet: ragdoll limbs (a downed body plays the death clip where the server's torso lies), flying debris,
  pushed crates, pickups, per-player stats (cash, health and grenades are).
- Tests: `test/sim.test.mjs` (snapshot/apply/blend round trip), `test/mp_test.py [players] [seconds] [ws url]`.
  Needs `websockets` (requirements.txt) and node on the host; the unit has `MemoryMax=800M` (python + node).

People (branch p-world, 27 Nov 18:55; Jonas 18:19 "goofy that all the AI npcs always run", 18:30 "a world that reacts"):
- Walk by default; only the late run (until they catch up), the frightened flee, fighters chase. Roles by seed:
  talkers (Idle_Talking clip), route walkers, shoppers, sitters (plaza benches, Sitting clip), diners (noodle-bar
  line of 4, served 4-8 s each), late. Traits by seed: heavy (wider body, slower), really angry (tough ones: shout at
  whoever comes within 4 m, swing at 2 m), callers (phone the police once safe: event `cops_called` {by, x, z, player}).
- Things happen without you: every 60-90 s an angry person starts a street fight with someone near (event `brawl`).
- Benches are breakable props (cars plow through them; people pass through them so a sitter can sit).
- NPC brains on the player AI stack: `sim.crowd()` = one text line per person on foot (id role state pos hp traits |
  nearest player, distance, weapon); `sim.order(id, act, target)` with act walk/hurry/sit/queue/flee/fight (target = a
  player id, or a person's id for fight). A late or missing answer leaves the scripted role running.
- Shots (solo build before the mirror merge): shots/r6-world-bench.jpg, shots/r6-world-queue.jpg; scene test/scenes/plaza.js.

State 27 Nov 18:15 (round 5, live = master ca6d030):
- Live: gun held in the hand, 37 people with roles and reactions, touch controls (left stick, right-half look, buttons;
  `test/scenes/touch.js` walks 12 m and holds Punch with real touches at 844x390), one tick per 60 Hz frame.
- Jev no longer runs on Jonas's PC (his word 17:51; tunnels and llama-server stopped). The page's controller is the
  Vultr flash fallback with the round-4 JSON inputs, HUD "<model> (Jev offline)". The Jev paragraph below is history.
- Load, sim only (`node server/world.mjs load 50` on the VM, 4 cores, before the binary wire): tick p50 4.3 ms, p99
  9.3 ms of 16.7 ms, 161 MB.
- Controller on Vultr with 5 analog bars: branch `r5-bars` (driver.py prompt, examples, grammar, `read_inputs`;
  `test/jev_bench.py`, `test/pipeline_bench.py`). Not on master: app.py, main.js and sim.js there still speak the old
  inputs. Measured 18:09 with deepseek-v4.1-flash: one call 0.6 s; 8 in flight, one sent every 100 ms = 9.0 decisions/s
  arriving, each 0.6 s old, no errors; 20 requests/s = HTTP 429 on most. So the whole key carries about 10 calls/s:
  many AI characters need one call that answers for several of them.

Who does what (Jonas 27 Nov: no autodrive, native controls only, the Jev model on the controls; plans on three levels):
the Vultr vision model writes only plan text (`api/plan`: L1 goal + motive, lives about 60 s, and L2 steps, 3 to 5;
re-planned when the steps run out, a step fails, something big happens or 60 s pass; `api/decide` about every 2 s: the
L3 intent in words, the id it is about, a verdict on the active step: doing / done / failed). No movement verbs, compass
targets or stick values exist in that API. The controller is the Jev model (`api/control`, Imajev-4B on a llama-server at
`CITY_JEV_URL`, HUD label "Jev on PC (test)"): it reads plan + frame + state and replies with the raw inputs a human
presses, as grammar-constrained JSON: on foot `{"move":[x,y],"yaw":n,"buttons":[sprint|fire|punch|kick|jump|enter|throw|swap]}`
(move = left stick in camera space, yaw = aim turn; the game's aim has no pitch), in a car
`{"throttle":n,"brake":n,"steer":n,"buttons":[handbrake|exit]}`. The browser puts them on the pad through the same
mapping as WASD (`press()` in main.js), holds them until the next answer and lets go of tapped buttons (enter, swap,
throw, jump) after 0.15 s. Nothing else writes the pad in AI mode: no steering law, aim lock or route. Jev senses
`sim.sense(target, cameraHeading)`: the target's distance and where it is on the screen and off the aim (off the nose
in a car), free metres on four sides, own state. Three control calls stay in flight (llama-server `-np 3`), staggered;
measured 27 Nov over the tunnel to Jonas's PC: 2.0 to 2.4 inputs/s, 0.8 to 1.1 s per answer (about 1.2/s when a browser
renders on the same GPU). The HUD shows inputs per second, the median latency and the raw inputs. Without
`CITY_JEV_URL`, or when Jev fails, the fastest Vultr model answers the same prompt (HUD "<model> (Jev offline)").
Honest state: Imajev was never trained on this game; it moves, sprints, punches and fires through the pad but in the
test runs it mostly ran around the spawn and into walls and completed no plan step. With the planner told to start
with near targets (3919cbf), two 60 s runs: one robbed a person, stole a car and drove 88 m before sticking on a wall;
the other fired 25 shots at one person without a hit. Known view flaw: when it backs up, the slow AI foot camera lets
the character slide to the bottom edge of the frame.

The map (round 4): a park (west) and a plaza with a fountain (east) instead of two building blocks, alleys and lots in
the long strips. Things that break: shopfront and bus-stop glass, crates (drop cash, a grenade or a medkit), fence
segments, lamp posts, hydrants (a 6 s water jet that pushes things); ramming a prop dents the car. People are
realistic-proportion humans (Quaternius base characters + animation library, see `ASSETS.md`), clothes painted in the
shader, guns are plain boxes.

Graphics (round 6, branch p-graphics): buildings have cornices, parapets, a ledge over the shops and used roofs (stair
house, AC units, water tanks); facades carry rain streaks, street-level soot and window mullions; shop and lit windows
are interior-mapped (the view ray continues into a box room with ceiling, walls, shelves and furniture, so it shifts with
the camera); tree crowns are leaf cards with sphere normals; the asphalt has oil down the lanes, sealed cracks and
manholes; the beach has wind ripples and a wet band at the waterline. Phones (coarse pointer) start on `medium`, or
`low` with 4 GB or less, and the fps check steps down from there. Before/after: `shots/r6-gfx-*.jpg`.

What explodes: a grenade (2.2 s fuse, lands about 13 m ahead), a red fuel barrel that is shot, rammed or caught in a
blast, and any car damaged to 100 % (burns 4 s first). A blast throws people and cars and sets off barrels in reach.

Run: `.venv/bin/python app.py` (127.0.0.1:8620, `CITY_HOST`/`CITY_PORT`). Live on the Vultr VM as `vultr-city.service`:
https://70-34-215-60.sslip.io/city/ (deploy the committed HEAD with `/opt/agent/projects/demos/deploy.sh city`).
Install or redeploy on a fresh VM, as root from this directory: `VULTR_INFERENCE_KEY=... sh install.sh`
(again without the key = update the code and restart).
Tests: `node test/sim.test.mjs` and `.venv/bin/python test/app_test.py`.
Browser runs need a GPU, so they happen on crib-pc (copy `test/shoot.js` and `test/scenes/` to `C:\ai\city`):
`node shoot.js <url> out\<name> 1920x1080 scenes\play.js [video]`; `play.js` = the model plays 80 s, `look.js` = fixed
stills, `first.js` = smoke run, `boom.js` = a human on the keys blows up a car and the fuel barrels (run it with
`?human=1`), `r4brain.js` = 60 s model only with samples, `r4merged.js` = park, plaza and street stills, `r4live.js` = a HUD still. `touch.js` = a phone with real touches (run at 844x390 and 390x844), `r5gun.js` = gun stills, `watch.js` = a long model-only trace. URL: `?q=low|medium|high|ultra`, `?human=1`. `shots/` holds the judged clip and stills.
Sky: Poly Haven `belfast_sunset_puresky` (CC0). three.js and Rapier are vendored under `static/vendor`.
