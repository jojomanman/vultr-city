# Vultr City

Our own open-world crime sandbox in the browser (three.js + Rapier physics): one neon coast block at dusk
where you walk, fight people, pull drivers out of cars, steal them and drive. By default a vision model on
Vultr Serverless Inference plays it: about every 1.5 s it gets the frame and the game state and decides for
itself what to do next; the panel shows what it sees, its goal, its decision and the latency.
"Drive yourself" hands the controls to you.

- `static/sim.js`: the whole game without rendering (physics, cars, people, fights, the action executor); runs in node.
- `static/controller0.js`: the 60 Hz driving controller the executor uses between model decisions.
- `static/world.js`, `actors.js`, `gfx.js`: the city, the cars and people, the renderer and effects.
- `static/main.js`, `index.html`: loop, input, HUD, the model's decision loop.
- `app.py`, `driver.py`: backend that holds the Vultr key, calls the model and bounds the spend.

Who does what: the model chooses a goal and one action (`walk_to`, `run_to`, `attack`, `enter_vehicle`, `exit_vehicle`,
`drive_to`, `ram`, `flee`, `wait`) with a target id; the executor in `sim.js` carries it out (routes, fights, pulls the
driver out, swaps cars, shoves past wrecks, sells at the chop shop) and `controller0.js` steers at 60 Hz.
`sim.ext` is the slot for a learned fine controller in its place.

Run: `.venv/bin/python app.py` (127.0.0.1:8620, `CITY_HOST`/`CITY_PORT`), live as `vultr-city.service` behind Funnel `/city`.
Install or redeploy on a fresh VM, as root from this directory: `VULTR_INFERENCE_KEY=... sh install.sh`
(again without the key = update the code and restart).
Tests: `node test/sim.test.mjs` and `.venv/bin/python test/app_test.py`.
Browser runs need a GPU, so they happen on crib-pc (copy `test/shoot.js` and `test/scenes/` to `C:\ai\city`):
`node shoot.js <url> out\<name> 1920x1080 scenes\play.js [video]`; `play.js` = the model plays 80 s, `look.js` = fixed
stills, `first.js` = smoke run. URL: `?q=low|medium|high|ultra`, `?human=1`. `shots/` holds the judged clip and stills.
Sky: Poly Haven `belfast_sunset_puresky` (CC0). three.js and Rapier are vendored under `static/vendor`.
