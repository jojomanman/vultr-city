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
`?human=1`), `r4brain.js` = 60 s model only with samples, `r4merged.js` = park, plaza and street stills, `r4live.js` = a HUD still. URL: `?q=low|medium|high|ultra`, `?human=1`. `shots/` holds the judged clip and stills.
Sky: Poly Haven `belfast_sunset_puresky` (CC0). three.js and Rapier are vendored under `static/vendor`.
