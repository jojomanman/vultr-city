# Vultr City

Our own open-world crime sandbox in the browser (three.js + Rapier physics): one neon coast block at dusk
where you walk, fight and shoot people, pull drivers out of cars, steal them and drive. By default a vision model
on Vultr Serverless Inference plays it as a cartoon villain with its own motive; the panel shows what it sees, its
plan as a live node graph, the live gamepad values and the control rate. "Play yourself" hands the same gamepad to you.

- `static/sim.js`: the whole game without rendering (physics, cars, people, fights, guns, grenades and explosions, the one gamepad `sim.pad`); runs in node.
- `static/police.js`: the wanted level, one per player, and the police. A crime (`sim.crime(P, kind, x, z)`, kinds and
  heat in `CRIMES`) counts at once if a cop or the helicopter sees the spot, else when a witness phones it in (the
  `cops_called` event); heat sets 1-5 stars: cops on foot, a patrol car, a second car that cuts in front + a roadblock
  with a spike strip, a helicopter with a searchlight, armored SUVs with rifles. Escape: out of sight the cooldown runs
  (fast outside the search circle), or a respray at the Paint shop; knocked out while wanted = busted. All units come
  from a pool parked under the map, so the wire's arrays never change length; police state rides at the end of each
  snapshot (`sim.policeWire`). HUD: stars, "seen", the minimap with the search circle, a siren that gets louder.
- `static/controller0.js`: lane following for the traffic cars (the city's own drivers, never the player).
- `static/world.js`, `actors.js`, `gfx.js`: the city, the cars and people (rigged glTF models under `static/models`,
  all CC0, sources and the retarget in `ASSETS.md`), the renderer and effects.
- `static/toys.js`, `toysview.js`: the toys (Jonas 27 Nov 18:31 "Lots of toys"): weapon stands (shotgun, SMG, rocket
  launcher, sticky bombs; respawn 25 s), rockets, sticky bombs (G throws, H sets off, they ride on the car they hit),
  six steel stunt ramps (score + slow motion on this page only), four launch pads (people fly as ragdolls, cars hop 13 m/s; traffic drives over them, two sit in its lanes),
  the orange rocket car by the spawn (L boost, J spring hop). Weapon wheel: hold Tab + mouse, or 1-8. Sim side in node, view in three.
- `static/main.js`, `index.html`: loop, keyboard, HUD, the plan graph and the three AI loops (plan, decide, control).
- `static/ego.js`: what the AI reads: the heading-up map, the decider's text table, the controller's state line, STUCK/LOOP.
- `app.py`, `driver.py`: backend that holds the Vultr key, makes the three model calls and bounds the spend.
- `server/world.mjs`: the one shared city: the same `sim.js` in node with every visitor as a player
  (`createSim(RAPIER, { solo: false })`, `sim.join/leave/snapshot`); app.py runs it as a child and serves `/ws`.
- `static/specials.js` + `specialsview.js`: cyclists and dog walkers (sim side, on the wire; and their bikes, dogs and leashes drawn from primitives).

World 2 (round 6, 27 Nov): the city is compact: the layout is authored on the round-4 grid and `sq()` in sim.js squeezes it onto roads 124 x 76 m apart (was 168 x 96); anything within a sidewalk of a road keeps its distance to it, so put new hand-placed spots through `sq`/`sqx`/`sqz` too. `static/sound.js` = positional Web Audio from sim events (shot, boom, impact, honk, bail, siren) plus footsteps, engine and tyre squeal; volume slider + mute button, M key. Music (round 10): two hidden SoundCloud players (official Widget API, nothing downloaded or re-hosted; the CSP allows only `https://w.soundcloud.com`), loaded on the first key or click: Plastic Boy, Twixt at 70 normally, crossfade to Li Kwan, Point Zero at 100 while this player has 3+ stars or is seen by the police (held 5 s after); both loop; the volume slider scales them, Sound off and the Music button silence them. Headless shell has no codecs for it: check playback in full Chrome. Traffic honks when blocked, steers round people, and every 30-50 s a driver near a player looks away for 3 s and rear-ends. The ambulance (white SUV by the hotel, `c.medic`) answers anyone knocked out cold, siren + roof lights on the way (`siren` event), treats them 5 s, drives back. Stills: `test/scenes/compact.js`, `react.js`.

Special people (round 6 world3, 27 Nov; Jonas 18:32 "Make some NPCs be more special. Like on bikes or with procedural dogs or really angry or fat"):
- 4 cyclists ride the curb side of the roads (pure pursuit 5 m ahead, 18-23 km/h, a new road at each junction), ride round
  parked cars and people standing in the way, ring (event `bell`), brake for moving traffic, sprint from nothing. Their
  person is the rider (state `ride`, skipped by pedBrain, crowd and order), so cars run them over and fists and guns hit
  them as anyone; whatever ends `ride` throws them off as a ragdoll (`bikefall`), the bike slides down on its side, and
  once calm they walk back and ride on. Rider pose (actors.js): sitting clip, trunk leant, two-bone IK hips on saddle,
  feet on the turning pedals, hands on the grips. Bike: diamond frame, 28" wheels with laced spokes, steering from yaw rate.
- 3 dog walkers (existing walkers, so the ped order is unchanged) with dogs: heel, sniff (holds the walker back), bark
  (players armed or running, fights, passing bikes), chase (a third of them; drags the walker), flee from shots and
  blasts, guard a walker who is down (leash let go). The dog is a point in the sim; specialsview.js gives it walk / trot /
  gallop footfalls with planted paws and two-bone IK legs, tail wag, ears, jaw, sniffing head; the leash is a 14-point
  Verlet rope from the walker's left hand to the collar (falls loose when let go).
- Heavy people: a morph target on the body mesh (actors.js `heavyMorph`: girth by bone ownership, belly, love handles,
  seat), slower longer walk steps and a side-to-side roll; the old width stretch is gone. Sim pace was already slower.
- Wire: after the bombs, a count + 7-byte record per changed bike (x, z, heading, lean, speed, down) and dog (x, z,
  heading, speed, act + leash + barking); 60 bytes for all of them in a full snapshot. New events: bell, bikefall, bark.
- Round 10: no car drives through a dog or a lying bike: `pushed()` in specials.js keeps each out of every car's footprint (positions only, no body the wheels would bump over; not into a wall, not by a car in the air), and a dog bumped by a moving car yelps and bolts sideways.
- Not done: no park-path cycling, bark and bell in sound.js not listened to (headless only),
  dogs are primitives (they read as a stylised dog up close). Scene `test/scenes/specials.js`, shots/w3-*.jpg.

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
- Wire 10 (`WIRE` in sim.js, sent in every roster; a page built for another number reloads itself, at most once per 30 s):
  people carry weapon and strike in one byte and the pelvis position while down; players the toy kit (`toys.writePlayer`);
  after the bombs come the toys (`toys.write`), the police rows (`sim.policeWire`) and the ragdolls: a count, then per
  falling person who (player slot, or 64 + ped index) and 11 quaternions as int8. The page lays the 11 bones on them
  (`lying()` in sim.js, `follow()` in actors.js). Change the layout = bump `WIRE`.
- Not mirrored yet: flying debris, pushed crates, pickups, cash and health of OTHER players.
- Your own character on foot is predicted (round 9): `sim.predict(pad)` walks it one 60 Hz tick on the page's wall clock
  (playerPad's walk, pushed out of `walls`, cars, lying bikes and dogs), each pad upload carries `n` = the page's tick
  count, the server counts on from it (`P.tick`, last field of the player record) and `settle()` pays the difference to
  the page's own tick `n` back at 12 % per snapshot (all at once past 3 m). `blend(f, dt, part)` draws it between its
  last two ticks. Not predicted: the aim (bullets leave from the server's), driving, anything but standing and walking.
  Measured on crib-pc against live with `test/scenes/lag.js`: key to motion 58 ms median before, 16 ms after (one
  frame); letting go to standing 100 ms before, 34 ms after.
- Police (`static/police.js`, p-wanted) softened for event visitors (George 27 Nov): a police round takes `COP_ROUND` = 13
  off a player (was 34; one probe: 21.5 s from first hit to down at 2 stars), and rounds hit a driver or a car only on
  the round's own line. Since that merge bullets hit other players too (`ray()` runs over `everyone()`).
- Tests: `test/sim.test.mjs` (snapshot/apply/blend round trip), `test/mp_test.py [players] [seconds] [ws url]`.
  Needs `websockets` (requirements.txt) and node on the host; the unit has `MemoryMax=800M` (python + node).

Ragdoll (branch p-ragdoll, 27 Nov 19:15; Jonas 15:50 "improve ragdoll", 18:34 "should not trigger accidentally, and not too little. Inspo from gta"):
- `knock(p, ix, iy, iz, at)` in sim.js: 11 bodies named after the bones they drive (pelvis, spine_03, Head, upper/lower
  arms, thighs, calves), human mass shares (75 kg), hinge knees/elbows and limited ball joints (per-axis limits through
  the raw joint set), joint friction, CCD, 8 extra solver iterations on ragdoll bodies only, settle damping after 1.2 s,
  a ground guard for limbs rammed under the heightfield. `at` = height of the blow: parts near it leave fastest.
- Triggers (GTA-like: small hits flinch, strong hits floor): punch = stagger, floors only at hp <= 0; kick floors a
  staggered or hurt (hp < 35) person; gunshot = stagger, floors on the killing round; car = stagger under 6 m/s
  (~20 km/h, from 3.2 m/s), ragdoll above; blast = ragdoll inside 75 % of the radius, stagger at the edge; fall =
  ragdoll when falling faster than 9 m/s (~4 m drop), damage (v - 8) x 9; pulled out of a car = ragdoll. Up again
  after 3.2 s (peds) / 2.4 s (player) once the pelvis is still (< 0.4 m/s), at the latest 6 / 5 s.
- actors.js: the mesh follows the bodies bone by bone (offsets taken when the fall begins); the get-up slerps the
  lying pose into a crouch over 0.5 s, then stands, facing the way a body rises (off the back toward the feet).
  The mirror has no bodies yet: it keeps the death clip at the server's torso. To mirror limbs, send 11 quaternions per
  downed person (`p.rag[i].rotation()`, order `p.rag.names`) and give the mirror's `lying(p)` those with `names`.
- `node test/ragdoll.mjs [sim.js]`: punch, kick, pistol, grenade, car, 12 m fall; joint stretch, sinking, bends,
  head spin, time to rest, speed at get-up. Before (master b7415ba): head turned 180 deg, head spin up to 107 rad/s,
  a part 37 cm under the ground after a blast, blast and car victims still sliding 0.9 m/s when standing up, a 12 m
  fall did nothing. After: head 52-93 deg, every case floored and up again; open: hard falls and blasts keep moving
  at the get-up (0.4-3 m/s on a limb), an extra ~1-3 ms per step with 8 people down (box load, not measured clean).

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
- Controller rationing (George 27 Nov, `/api/control` in app.py): Vultr answers 429 in bursts, so the pages where the
  model plays share `VULTR_CTL_HZ` = 8 controller calls/s (a token bucket per session, 8 / pages, never under 1/s; a
  page counts for 3 s after its last call). Over its share, or when Vultr refuses, a call goes to the Jev CPU server
  (`CITY_JEV_URL` = http://70.34.195.221:8080, set in demos/deploy.sh, reachable only from the demos VM; warmed at
  startup, 2 calls at a time, about 1.4 answers/s, 30 s off after a failure); else the reply has no inputs and the pad
  stays as it is (there is no local controller). The reply carries `rate` and `pages`; the page paces itself to `rate`
  and shows "controls x/s of this page's y/s share (n playing)" plus the model on the controls. Jev gets the bare state
  line and examples: with p-ai2's options the prompt is 6047 tokens and its slots hold 4096.
- Jev GPU on demand (`gpu.py`, Jonas 27 Nov 20:15 "boot up when players enter"): while anyone is in the city, one Vultr
  A16 runs Imajev-4B Q8_0 on llama.cpp CUDA (cloud-init in gpu.py, port 8080 open only to this VM, per-instance key);
  once it is healthy it comes first on the controls (`Jev GPU`, 8 lanes, GPU_HZ over all pages), then the chain above.
  Destroyed after 20 min with nobody in the city. One instance at most (tag `jev-gpu`), 6 h a day, 30 min back-off on
  any error, kill switch `/etc/vultr-city-gpu.off`; key = root-only /etc/vultr-city-gpu.key via LoadCredential (copied
  by demos/deploy.sh). Log with cost estimates: runs/gpu.log; `python3 gpu.py status`. Tests: `python3 test/gpu_test.py`
  (fake API + clock; `GPU_TEST_IP=70.34.195.221` on the VM health-checks the real Jev CPU server).
- Round 7 (27 Nov 19:12-20:05): merged p-ragdoll, p-vehicles, p-toys, p-wanted, p-ai2. Step cost on the VM 2.42 ms (the
  slow step seen before was the VPS CPU cap). Test server on the VM: unpack `git archive HEAD` somewhere and
  `systemd-run --unit <name> -p EnvironmentFile=/etc/vultr-city.env /bin/sh -c "CITY_PORT=8621 exec /opt/vultr-city/.venv/bin/python app.py"`
  (the env file's own port wins over `-E`). Two-tab ragdoll scene: `test/scenes/mp7.js`.
- Round 8 (27 Nov 20:00-20:50): merged p-world2 (compact city, sound, traffic, ambulance), p-world3 (cyclists, dogs,
  heavy build; wire 9), r7-ai3 (obstacle-aware AI routes) and p-gpu (Jev GPU on demand, inert while the account key gets
  401 from the game VM); live = c4a5c9c. On the VM: sim.test 86 ok, step 3.26 ms; gpu_test and app_test all passed. Everything placed by hand stays authored on the round-4 grid: toys.js keeps its ramps, pads and
  stands private and `createToys` squeezes them with `sq()` into `sim.ramps`, `sim.pads`, `sim.stands` (toys.js cannot
  import `sq`: sim.js imports toys.js). Parked cars stay more than 9 m from the chop shop's door (a car stolen inside
  that radius sells itself). Cyclists ride round ramps and launch pads at speed and creep round a parked car or a wreck
  (`blocker` in specials.js); the East Ave pad moved 16 m on from the corner, where a cyclist had no room to swerve.
  Browser scene `test/scenes/specials.js` (shared city, `?human=1`). Jev: `jev.service` on the jev-cpu VM has a drop-in `jev.service.d/ctx.conf`
  (`-c 32768 -np 4` = 8192 tokens a slot, MemoryMax 8G) so the on-foot examples (5.5k tokens) fit.
  TODO: client-side prediction for the own character (the mirror never steps: needs a local step of the own capsule
  and reconciliation with the server's pose); a fallen cyclist's bike was once seen lying for over a minute; dogs and
  bicycles have no colliders.
- Load, sim only (`node server/world.mjs load 50` on the VM, 4 cores, before the binary wire): tick p50 4.3 ms, p99
  9.3 ms of 16.7 ms, 161 MB.
- Controller on Vultr with 5 analog bars (r5-bars, merged with p-ai). Measured 18:09 with deepseek-v4.1-flash: one call
  0.6 s; 8 in flight, one sent every 100 ms = 9.0 decisions/s, each 0.6 s old; 20 requests/s = HTTP 429 on most. The key
  carries about 10 calls/s in total, so the player AI takes 6/s and many AI characters need one call for several.

Who does what (Jonas 27 Nov: no autodrive, native controls only, the Jev model on the controls; plans on three levels):
the Vultr vision model writes only plan text (`api/plan`: L1 goal + motive, lives about 60 s, and L2 steps, 3 to 5;
re-planned when the steps run out, a step fails, something big happens or 60 s pass; `api/decide` about every 2 s: the
L3 intent in words, the id it is about, a verdict on the active step: doing / done / failed). No movement verbs, compass
targets or stick values exist in that API.
What the AI reads (`static/ego.js`, Jonas 18:08 "much better with coordinates and positions in text", 18:16 "the AIs only see
ONE moment"): the decider's main image is a heading-up ego map at a fixed 3.2 px/m (rings 10/25/50 m, true-size buildings,
tree trunks, cars and people, its own path of the last 10 s fading, the target ring with the dashed street route and
numbered waypoints); every 3rd decide call and every plan call add the chase camera under it. With it goes a text table
(`ego` field of `api/decide`): own position, heading, step and seconds on it, target distance straight and by the route,
getting nearer or not, the flag, waypoints and the 14 nearest things in its own frame (x m right, y m ahead). The flag:
STUCK n s = not moving and the target no nearer for 1.5 s+; LOOP = 20 m+ walked in 20 s, ended near the start, target
no nearer. Sticking to tasks: a decide without a target keeps the last one; a step under 6 s old with no flag is not
given up. The re-plan every 60 s waits while the target is getting nearer.
The controller (`api/control`, no image) gets one r5-bars state line built by `ego.line` (free metres, speed, turn rate,
flag, the next waypoint's side, distance and closing, what the plan wants and whether it can be done now) and answers six
characters: five bars + an action letter (`driver.CONTROL_SYSTEM`/`SHOTS`/`read_inputs`). The flash model within the page's share, Jev on `CITY_JEV_URL`
beyond it (Controller rationing above). The browser sends one every 1/6 s with up to 4 in flight (`CTL_HZ`, `FLASH_LANES`), drops answers
older than the one on the pad and `press()` reads the bars in the character's frame: MOVE along the aim (7 walks, 9 runs),
STRAFE across it, TURN at half the pad's rate (9 = 100 deg/s; at full rate each 0.6 s old answer overshot by 100+ deg).
The HUD shows decisions/s, latency, the six characters as bars, steps done/failed, stuck seconds and loops; the corner
minimap (`#mini`) is the same map for viewers. Tests: `node test/ego.test.mjs` (route, flags, line format, table, drawing).
Measured 27 Nov 18:40-18:55 on crib-pc, `test/scenes/pai.js`, 90 s each (before = round 4, scratch/city-r5/before.log:
150 s, 0 steps done, 4 re-plans): run 1 3.4-5.5 decisions/s, 0 steps done, 3 failed, STUCK 71 s of 90 (chasing joggers
counted as stuck), 5 loops; after the smart STUCK, map contrast and half turn rate: 3.3-5.7/s, 0 done, 2 failed, stuck
3 s, 5 loops. The inputs are right (the target shows behind on map and line) but flash does not use them: with the route
"behind left 179 deg" it answers 95550n (full ahead) and circles. Next: a trained or better controller (Jev), or answer
examples that cover "behind, far".

Same evening, on Jonas's words of 18:50, 19:02 and 19:05:
- Player count: HUD top left and the tab title show "N players online · M AI" from the roster (`ai` = that player's model
  has the pad; the pad upload says so and the world re-sends the roster when it changes).
- The model plays in the shared city too (`?ai=1` or the button): the mirror's `sim.time` follows the server's clock. It
  stood at 0, so the AI's progress track never sampled, there was no target and the controller was told "arrived, stand".
- Both on the pad (`share` in main.js): while the model plays, the player's keys/touch win on the controls they press and
  for 1 s after; the heading reads "You + <model> on the controls". The model keeps the aim.
- Grenades come back one per 5 s up to the six a player starts with (on the server, per player; crates still go to 9).
- Controller prompt: the state line carries `turn_needed_deg` (signed, minus = left) and driver.SHOTS has 14 hand-picked
  lines for a route behind or hard to a side. Live probe 19:00: 5 of 5 "behind" lines answered stand + turn to the right
  side (before: full forward, the circling). Still loose: "hard right 85 deg" got MOVE 6 without a turn once.

Obstacles and changing its mind (branch p-ai3; Jonas 19:16 "walk throuhg a building", 19:17 "crashed into a tree", 19:31
"implement its vision better ... changing ones mind after 10 s"):
- `ego.solids` = every collider the character can hit (buildings, trunks, palms, lamp posts, fences, hydrants, the fountain,
  cars; benches and crates only in a car). The map draws them at true size in one bright colour; the line carries
  `rays R m: ahead d, ahead-right d, ...` (8 named rays from the body's edge) and `blocked_ahead <thing>` when the last
  input pushes forward at < 0.2 m/s over the ground (`v` is now measured, not the walk speed asked for). R = 5 m on foot,
  1.5 s ahead in a car (5-30 m); the map's rings scale with it.
- Route: the street entry must be walkable to in a straight line (before: the nearest street, through the block); a goal
  under 30 m behind a block gets an A* way round its corner; otherwise A* (0.5 m grid, 1 m in a car) takes the first leg
  round trunks, posts and parked cars. Waypoints are drawn and listed, never pressed.
- `main.js` gives a step up after 10 s without its target getting 0.5 m nearer (step >= 10 s old, target > 3 m away):
  the step fails, the planner re-plans, the HUD reads "changed mind: no progress 10 s".
- Knock-out/rob steps with a gun in hand get "shoot: clear shot" (a punch needs 1.3 m); the planner prefers still, near targets.
- `python3 test/wall_probe.py [n]` asks flash where the nearest solid is, from the controller's own line, and scores the
  answer against the rays. 27 Nov: unnamed rays 7/10 exact, named 10/10. Browser scene `test/scenes/pai3.js` (`AI3=walk|drive|free`).
- Scenes: `test/scenes/ai.js` (does the model move the character, 30 s), `test/scenes/share.js` (player over model,
  grenade refill), `test/scenes/mp.js` (two tabs), `test/scenes/polish.js` (a first visit in two tabs: fountain, feed card, music decks, 3 min of scripted play), `test/scenes/lag.js` (input-to-motion latency of your own character).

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

Driving (round 6, `CAR_TYPES` in sim.js, all on the server so every player sees the same cars): four types with their own
springs, lean, grip curve and power. Rapier's ray-cast wheels push at the centre of mass, so lean, squat and dive are added as
a weight-transfer torque; a tyre past its peak slip angle drops to `slide` of its grip, and power on a rear-driven car takes
rear grip, so slides hold until caught. A hard hit spins the car (its own yaw change doubled, tyres loose for up to 1.2 s)
and from about 20 km/h of jolt tears off a bumper or a door (event `part`, drawn tumbling in gfx.js). F at speed bails out:
above 8 m/s it is a ragdoll tumble, the car rolls on driverless (event `bail`). Chase camera on a spring with pull-back,
FOV kick on acceleration and crash shake (gfx.js); engine, tyre squeal and crunch synthesized in `static/sound.js`.
`node test/handling.mjs [type]` (crib-pc: about 1 min of CPU) prints each type's feel; 27 Nov 19:10:
| type | 0-100 s | top km/h | 80-0 m | lean at 50 km/h | rear lets go from | handbrake slip |
|---|---|---|---|---|---|---|
| sport (RWD) | 4.2 | 223 | 22 | 0.8 deg | 70 km/h | 29 deg |
| sedan (FWD) | 8.5 | 158 | 29 | 2.4 deg | 110 km/h | 15 deg |
| suv (AWD) | 10.0 | 151 | 33 | 3.5 deg | never (understeers) | 12 deg |
| truck (RWD, 3.4 t) | 14.3 | 119 | 38 | 3.7 deg | never (understeers) | 10 deg |
Browser scene `test/scenes/drive.js` (`?human=1&car=sport|sedan|suv|truck`): launch, handbrake slide, crash, bail out;
stills `shots/r6-drive-*.jpg`.

Run: `.venv/bin/python app.py` (127.0.0.1:8620, `CITY_HOST`/`CITY_PORT`). Live on the Vultr VM as `vultr-city.service`:
https://70-34-215-60.sslip.io/city/ (deploy the committed HEAD with `/opt/agent/projects/demos/deploy.sh city`).
Install or redeploy on a fresh VM, as root from this directory: `VULTR_INFERENCE_KEY=... sh install.sh`
(again without the key = update the code and restart).
Vehicles besides cars (`static/vehicles.js` draws them; `kind` in `CAR_TYPES` picks the physics): two motorbikes by the
hotel side street (same raycast vehicle, tyres as paired rays; leans into turns on screen; get-on = sit down onto the
seat 0.65 s, get-off = 0.45 s, thrown over the bars in a crash above ~16 km/h of sudden speed change), a speedboat beside
the pier (the rail now opens onto the pier, which has a deck collider; buoyancy spring at a 35 cm draft, keel, rudder;
wake V; you get off only beside the pier), a helicopter on the plaza (rotor spins up 2.5 s, then W/S fly, A/D yaw, Space
climb, Shift drop, nothing = slow sink so letting go lands it; out only on the ground; rotor wash decal and push on
loose debris and barrels). All are players' vehicles in multiplayer (per-player pad, same `sim.cars` rows in the
snapshot) and the AI uses them through the same car pad (`sim.sense` adds `alt` in the helicopter).
Tests: `node test/sim.test.mjs`, `node test/ego.test.mjs`, `node test/vehicles.test.mjs`, `node test/police.test.mjs` and
`.venv/bin/python test/app_test.py`. Browser: `scenes/vehicles.js` (with `?human=1`).
Browser runs need a GPU, so they happen on crib-pc (copy `test/shoot.js` and `test/scenes/` to `C:\ai\city`):
`node shoot.js <url> out\<name> 1920x1080 scenes\play.js [video]`; `play.js` = the model plays 80 s, `look.js` = fixed
stills, `first.js` = smoke run, `boom.js` = a human on the keys blows up a car and the fuel barrels (run it with
`?human=1`), `r4brain.js` = 60 s model only with samples, `r4merged.js` = park, plaza and street stills, `r4live.js` = a HUD still. `touch.js` = a phone with real touches (run at 844x390 and 390x844), `r5gun.js` = gun stills, `watch.js` = a long model-only trace. URL: `?q=low|medium|high|ultra`, `?human=1`. `shots/` holds the judged clip and stills.
Sky: Poly Haven `belfast_sunset_puresky` (CC0). three.js and Rapier are vendored under `static/vendor`.
