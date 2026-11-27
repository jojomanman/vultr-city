# Vultr City

Our own open-world crime sandbox in the browser (three.js + Rapier physics): one neon coast block at dusk
where you walk, fight and shoot people, pull drivers out of cars, steal them and drive. By default a vision model
on Vultr Serverless Inference plays it as a cartoon villain with its own motive; the panel shows what it sees, its
plan as a live node graph, the live gamepad values and the control rate. "Play yourself" hands the same gamepad to you.

- `static/sim.js`: the whole game without rendering (physics, cars, people, fights, guns, grenades and explosions, the one gamepad `sim.pad`); runs in node.
- `static/controller0.js`: lane following for the traffic cars (the city's own drivers, never the player).
- `static/world.js`, `actors.js`, `gfx.js`: the city, the cars and people (rigged glTF models under `static/models`,
  all CC0, sources in `ASSETS.md`), the renderer and effects.
- `static/main.js`, `index.html`: loop, keyboard, HUD, the plan graph and the three AI loops (plan, decide, control).
- `app.py`, `driver.py`: backend that holds the Vultr key, makes the three model calls and bounds the spend.

Who does what (Jonas 27 Nov: no autodrive, native controls only; plans on three levels): the Vultr vision model plans
(`api/plan`: L1 goal + motive, lives about 60 s, and L2 steps, 3 to 5; re-planned when the steps run out, a step fails,
something big happens or 60 s pass) and states the L3 intent about every 2 s (`api/decide`: words, a target id, and a
verdict on the active step: doing / done / failed). It never writes stick values. The controller is a Jev decision
model (`api/control`, Imajev-4B on a llama-server at `CITY_JEV_URL`, HUD label "Jev on PC (test)"): three one-token
multiple-choice questions per frame (on foot: move stick in 8 directions relative to the nose, aim stick, button; in a car:
steer, pedals, button), the top option of each becomes the pad (`driver.pad_from`), the browser holds it until the next
answer and lets go of tapped buttons (enter, swap, throw, jump) after 0.15 s. Nothing else writes the pad in AI mode: no
steering law, aim lock or route. It senses `sim.sense(target)`: bearing off the nose and the aim, distance, free metres on four
sides, own state. Without `CITY_JEV_URL`, or when Jev fails, the fastest Vultr model answers the same three questions
in one JSON (HUD "<model> (Jev offline)"). The HUD shows control inputs per second and the median latency.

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
`?human=1`). URL: `?q=low|medium|high|ultra`, `?human=1`. `shots/` holds the judged clip and stills.
Sky: Poly Haven `belfast_sunset_puresky` (CC0). three.js and Rapier are vendored under `static/vendor`.
