// The AI's map and state text without a browser: node test/ego.test.mjs. Each check prints one line; exit code 1 on any failure.
import RAPIER from '../static/vendor/rapier.es.js';
import { createSim, sqx, sqz } from '../static/sim.js';
import { createEgo } from '../static/ego.js';

await RAPIER.init();
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${detail}`); if (!ok) failed++; };
const run = (sim, ego, key, secs, each) => { for (let i = 0; i < secs * 60; i++) { each && each(i); sim.step(); ego.track(key); } };
const LINE = /^(foot, (fists|pistol|rifle) in hand|car) \| free \d+ \d+ \d+ \| rays \d+ m: ahead [\d.]+(, [a-z-]+ [\d.]+){7} \| v \d+\.\d \| turning (no|(left|right) \d+) \| (blocked_ahead [a-z ]+ \| )?(ok|STUCK \d+ s|LOOP(, STUCK \d+ s)?) \| (route none|route (ahead|(slightly |hard |behind )?(left|right) \d+ deg), \d+ m, (closing|not closing)) \| turn_needed_deg -?\d+ \| .+$/;
const put = (sim, x, z) => { const P = sim.player; P.body.setTranslation({ x, y: P.y + 0.05, z }, true); P.body.setLinvel({ x: 0, y: 0, z: 0 }, true); sim.step(); };
const face = (P, x, z) => { P.aim = Math.atan2(x - P.x, z - P.z); };
const hold = (sim, x, z, run) => { const P = sim.player, d = Math.hypot(x - P.x, z - P.z) || 1; sim.pad.mx = (x - P.x) / d; sim.pad.mz = (z - P.z) / d; sim.pad.run = run; face(P, x, z); };

{ // route: straight when clear, round the blocks by the streets when not; the first waypoint can always be seen
  const sim = await createSim(RAPIER), ego = createEgo(sim); sim.mode = 'human';
  put(sim, sqx(-84), sqz(-20));   // on West Ave
  ego.track('hotel');
  check('route: hotel is on the same avenue -> the goal, at most a detour round what stands by its door', ego.route.length <= 3 && ego.route.at(-1).key === 'hotel' && ego.target.kind === 'place', JSON.stringify(ego.route));   // compact map: the ambulance stand is beside the door
  ego.track('arcade', 1.5);   // hold off the 0.25 s sampling: a fresh ego for a new target
  const e2 = createEgo(sim); e2.track('arcade');
  const r = e2.route, last = r[r.length - 1];
  check('route: arcade across town -> waypoints, ends at the arcade', r.length >= 2 && last.x === sqx(93.5) && last.z === sqz(-12), JSON.stringify(r.map(p => [Math.round(p.x), Math.round(p.z)])));
  check('route: first waypoint in a clear line', sim.clearLine(sim.player.x, sim.player.z, r[0].x, r[0].z));
  check('route: by the route is longer than straight', e2.dist > Math.hypot(sqx(93.5) - sqx(-84), sqz(-12) - sqz(-20)));
  const e3 = createEgo(sim); e3.track('no_such_thing');
  check('unknown target -> no route, "route none", "target none"', e3.target === null && e3.route.length === 0 && / \| route none \| /.test(e3.line('x', sim.sense(null))) && /target none/.test(e3.table({ n: 0, of: 0, age: 0 }, sim.sense(null))));
}
{ // walking toward the target: closing, no flag, a trail, a line in the controller's format
  const sim = await createSim(RAPIER), ego = createEgo(sim); sim.mode = 'human';
  put(sim, sqx(-84), sqz(-20));
  run(sim, ego, 'hotel', 3, () => hold(sim, sqx(-93.5), sqz(20), false));
  const line = ego.line('go to the hotel', sim.sense(null, sim.player.aim));
  check('walking to it: closing and ok', ego.closing && ego.flag() === 'ok', line);
  check('state line matches the r5-bars format', LINE.test(line), line);
  check('state line ends with the plan action', line.endsWith('| go there'), line);
  const t = ego.table({ goal: 'g', active: 'see the hotel', n: 1, of: 3, age: 3 }, sim.sense(null, sim.player.aim));
  check('table: own pos, step, target, flag, near rows in the own frame', /pos x -?\d+ z -?\d+/.test(t) && /step 1\/3: see the hotel/.test(t) && /target hotel \(place\)/.test(t) && /flag: ok/.test(t) && /^car\d+ \w+ x -?\d+ y -?\d+ \| \d+ m/m.test(t), '\n' + t);
  check('table stays under the server cap', t.length < 3000, t.length);
}
{ // pushing into a wall: STUCK after 1.5 s, counted
  const sim = await createSim(RAPIER), ego = createEgo(sim); sim.mode = 'human';
  const b = sim.map.buildings.find(b => b.w > 8 && b.d > 8);
  put(sim, b.x, b.z - b.d / 2 - 1.2);
  run(sim, ego, 'arcade', 4, () => hold(sim, b.x, b.z, false));
  const line = ego.line('go to the arcade', sim.sense(null, sim.player.aim));
  check('wall: STUCK flag, seconds in the line', /STUCK \d+ s/.test(ego.flag()) && /\| STUCK \d+ s \|/.test(line) && ego.stuckTotal >= 1.5, line);
}
{ // back and forth for 20 s: LOOP once, not again while it lasts
  const sim = await createSim(RAPIER), ego = createEgo(sim); sim.mode = 'human';
  put(sim, sqx(-84), sqz(-20));
  run(sim, ego, 'arcade', 22, i => hold(sim, sqx(-84), sqz(Math.floor(i / 180) % 2 ? -30 : -10), true));
  check('back and forth: LOOP, counted once', ego.loop && ego.loops === 1 && ego.flag().startsWith('LOOP'), `${ego.flag()} loops ${ego.loops}`);
  run(sim, ego, 'hotel', 0.3);
  check('a new target restarts the STUCK count', ego.stuck < 0.5, ego.stuck);
}
{ // driving: the car line, the map draws without throwing
  const sim = await createSim(RAPIER), ego = createEgo(sim); sim.mode = 'human';
  const c = sim.cars.find(c => !c.driver), P = sim.player;
  put(sim, c.x + Math.cos(c.h) * 1.6, c.z - Math.sin(c.h) * 1.6); sim.pad.enter = true; sim.step(); sim.pad.enter = false;
  run(sim, ego, 'chop_shop', 3);
  const line = ego.line('sell it at the chop shop', sim.sense(null, P.aim));
  check('in a car: line starts "car", ends with a drive action', P.state === 'driving' && line.startsWith('car |') && LINE.test(line) && /\| (drive there|arrived, stop)$/.test(line), `${P.state} ${line}`);
  for (let i = 0; i < 30; i++) { c.body.setLinvel({ x: Math.sin(c.h) * 15, y: 0, z: Math.cos(c.h) * 15 }, true); sim.step(); }
  const e4 = createEgo(sim); e4.track('chop_shop');
  check('in a car at 15 m/s the view is 1.5 s ahead, ~22 m (5 m on foot)', Math.abs(e4.view - Math.abs(c.speed) * 1.5) < 0.5 && e4.view > 15, `${e4.view.toFixed(1)} m at ${c.speed.toFixed(1)} m/s`);
  let calls = 0;
  const ctx = new Proxy({}, { get: (o, k) => k in o ? o[k] : () => { calls++; }, set: (o, k, v) => { o[k] = v; return true; } });
  try { ego.draw(ctx, 0, 0, 320, 320); ego.draw(ctx, 0, 0, 180, 180, false); check('map draws (car, route, rings)', calls > 100, calls); }
  catch (e) { check('map draws (car, route, rings)', false, e.message); }
}
{ // map accuracy: people put at known offsets in the character's frame are drawn where they are, within 0.1 m.
  // Truth comes from the game's own frame, not ego.js: press() strafes right along (-cos aim, sin aim), forward is (sin aim, cos aim).
  const sim = await createSim(RAPIER), ego = createEgo(sim), P = sim.player, W = 320, k = W / 2 / 5;
  put(sim, -84, -20); P.aim = 0.7;
  const R = [-Math.cos(P.aim), Math.sin(P.aim)], F = [Math.sin(P.aim), Math.cos(P.aim)], spots = [[3, 2], [-1.5, 4], [0.5, -2.5], [-4, -1]];
  const peds = sim.peds.filter(p => p.state !== 'driving').slice(0, spots.length);
  peds.forEach((p, i) => { const [r, f] = spots[i]; p.x = P.x + r * R[0] + f * F[0]; p.z = P.z + r * R[1] + f * F[1]; });
  const arcs = [], ctx = new Proxy({}, { get: (o, k) => k in o ? o[k] : k === 'arc' ? (x, y, rad) => arcs.push([x, y, rad]) : () => {}, set: (o, k, v) => { o[k] = v; return true; } });
  ego.draw(ctx, 0, 0, W, W);
  const err = spots.map(([r, f]) => Math.min(...arcs.map(([x, y]) => Math.hypot((x - W / 2) / k - r, (W / 2 - y) / k - f))));
  check('map: people drawn within 0.1 m of where they stand (right, ahead, behind, left)', err.every(e => e < 0.1), err.map(e => e.toFixed(3)).join(' '));
  check('map: a person is drawn at true size, not a minimum dot', arcs.some(([x, y, rad]) => Math.abs(rad / k - 0.35) < 0.01));
}
{ // obstacles (Jonas 19:16 "Its trying to walk throuhg a building", 19:17 "It crashed into a tree"): rays, blocked_ahead, detour
  const sim = await createSim(RAPIER), ego = createEgo(sim), P = sim.player; sim.mode = 'human';
  const t = sim.map.trees.find(t => sim.map.trees.every(u => u === t || Math.hypot(u.x - t.x, u.z - t.z) > 6));
  put(sim, t.x, t.z - 3); face(P, t.x, t.z); ego.track(null);
  const ray = ego.rays[0], truth = sim.sense(null, P.aim).free.ahead;
  check('rays: a tree 3 m ahead reads 2.4 m from the body, the physics ray agrees', Math.abs(ray - 2.4) < 0.2 && Math.abs(ray + 0.35 - truth) < 0.6, `ray ${ray.toFixed(2)} physics ${truth}`);
  check('rays: eight of them, the far ones capped at the 5 m view', ego.rays.length === 8 && ego.rays.slice(2, 7).every(r => r <= 5), ego.rays.map(r => r.toFixed(1)).join(' '));
  const e2 = createEgo(sim);
  run(sim, e2, null, 3, () => { hold(sim, t.x, t.z, false); e2.inputs = ['95550n']; });
  const line = e2.line('go there', sim.sense(null, P.aim));
  check('pushing into a tree: "blocked_ahead tree" in the line, in the format', / \| blocked_ahead tree \| /.test(line) && LINE.test(line), line);
  e2.inputs = ['55550n']; sim.step(); const e3 = createEgo(sim); e3.inputs = ['55550n']; e3.track(null);
  check('standing at it without pushing: no blocked_ahead', e3.blocked === null);
  const ped = sim.peds.find(p => p.state !== 'driving');   // a target right behind the tree: the route goes round it
  const hide = () => { ped.body.setTranslation({ x: t.x, y: ped.y, z: t.z + 2 }, true); ped.body.setLinvel({ x: 0, y: 0, z: 0 }, true); };
  put(sim, t.x, t.z - 4); hide(); sim.step(); hide();
  const e5 = createEgo(sim); e5.track(ped.id);
  const pts = [{ x: P.x, z: P.z }, ...e5.route], legs = pts.slice(1).map((q, i) => e5.solids.filter(s => s.kind === 'tree').every(s => { const L = Math.hypot(q.x - pts[i].x, q.z - pts[i].z), dx = (q.x - pts[i].x) / L, dz = (q.z - pts[i].z) / L; let ok = true; for (let u = 0; u <= L; u += 0.1) ok &&= Math.max(Math.abs(pts[i].x + dx * u - s.x), Math.abs(pts[i].z + dz * u - s.z)) > s.hx + 0.35; return ok; }));
  check('detour: a target behind a tree gets waypoints round it, no leg through the trunk', e5.route.length >= 2 && legs.every(Boolean), JSON.stringify(e5.route.map(q => [+q.x.toFixed(1), +q.z.toFixed(1)])));
  check('detour: the line steers to the first waypoint, not into the tree', Math.abs(+e5.line('rob him', sim.sense(null, P.aim)).match(/turn_needed_deg (-?\d+)/)[1]) > 5);
  P.weapon = 'pistol';
  check('knock-out step with a gun in hand offers the shot', /\| shoot: (clear shot|no clear shot)/.test(e5.line(`rob ${ped.id} and knock him out`, sim.sense(null, P.aim))) && / \| hit: /.test(e5.line('punch him', { ...sim.sense(null, P.aim), weapon: 'fists' })));
}
{ // map: the solids at true size, the view radius scales the drawing
  const sim = await createSim(RAPIER), ego = createEgo(sim); sim.mode = 'human';
  const t = sim.map.trees[0]; put(sim, t.x, t.z - 2); ego.track(null);
  const fills = [], ctx = new Proxy({}, { get: (o, k) => k === 'fill' ? () => fills.push(o.path.slice()) : k === 'beginPath' ? () => { o.path = []; } : k === 'lineTo' || k === 'moveTo' ? (x, y) => o.path.push([x, y]) : k in o ? o[k] : () => {}, set: (o, k, v) => { o[k] = v; return true; } });
  ego.draw(ctx, 0, 0, 320, 320);
  const k = 320 / 2 / 5, sq = fills.find(p => p.length === 4 && Math.abs(Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) / k - 0.5) < 0.02);
  check('map: a tree trunk drawn as its 0.5 m collider box', !!sq);
}
{ // behind a block (Jonas 19:16): the way starts at a street it can walk to, not the nearest one through the building
  const sim = await createSim(RAPIER), ego = createEgo(sim), P = sim.player; sim.mode = 'human';
  put(sim, 25.85, 0); ego.track('noodle_bar');   // pressed to the east wall of the noodle bar's block, its door is on the west side
  const r = ego.route[0];
  const through = (a, b) => [...Array(50).keys()].some(i => sim.map.buildings.some(B => Math.abs(a.x + (b.x - a.x) * i / 49 - B.x) < B.w / 2 && Math.abs(a.z + (b.z - a.z) * i / 49 - B.z) < B.d / 2));
  const legs = [{ x: P.x, z: P.z }, ...ego.route];
  check('behind a building: round the corner of the block, no leg through it, under 45 m', legs.slice(1).every((q, i) => !through(legs[i], q)) && ego.dist < 45, `${Math.round(ego.dist)} m ` + JSON.stringify(ego.route.map(q => [+q.x.toFixed(1), +q.z.toFixed(1)])));
  run(sim, ego, 'noodle_bar', 11);
  check('standing still 11 s: no-progress clock past the 10 s give-up', ego.noProgress >= 10, ego.noProgress);
  const e2 = createEgo(sim); run(sim, e2, 'noodle_bar', 1, () => hold(sim, r.x, r.z, true));
  check('walking the route: the clock stays near 0', e2.noProgress < 1, e2.noProgress);
}
process.exit(failed ? 1 : 0);
