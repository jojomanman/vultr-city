# Vultr City

Our own open-world crime sandbox in the browser (three.js + Rapier physics): one neon coast block at dusk
where you walk, fight and shoot people, pull drivers out of cars, steal them and drive. By default a vision model
on Vultr Serverless Inference plays it as a cartoon villain with its own motive; the panel shows what it sees, its
motive, goal, intent, the live gamepad values and the latency. "Play yourself" hands the same gamepad to you.

- `static/sim.js`: the whole game without rendering (physics, cars, people, fights, guns, grenades and explosions, the one gamepad `sim.pad`); runs in node.
- `static/pilot.js`: the fast half of the AI player: intent in, gamepad values out, 60 times a second.
- `static/controller0.js`: lane following for the traffic cars (the city's own drivers, never the player).
- `static/world.js`, `actors.js`, `gfx.js`: the city, the cars and people (rigged glTF models under `static/models`,
  all CC0, sources in `ASSETS.md`), the renderer and effects.
- `static/main.js`, `index.html`: loop, keyboard, HUD, the model's intent loop.
- `app.py`, `driver.py`: backend that holds the Vultr key, calls the model and bounds the spend.

Who does what (Jonas 27 Nov: no autodrive, native controls only): about every 1.5 s the model answers with an intent
`{motive, goal, stick, speed, press, why}`: `stick` is a car, person or place id (straight at it) or a compass point,
`speed` is km/h in a car or walk/run on foot, `press` is one button (`punch`, `kick`, `shoot`, `throw`, `jump`, `enter_exit`,
`handbrake`, `swap`). `pilot.js` holds that intent on the pad (throttle, brake, steer, move stick, aim stick, buttons).
It has no map, no route and no aim lock: it sees the bearing of the one thing the model named, three wall rays and its
own speed, and a bullet is a straight ray along the aim with recoil. Which street to take is the model's call
(`open` metres to N/E/S/W and the map image are what it gets). `GAINS` in `pilot.js` are the tuning numbers.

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
