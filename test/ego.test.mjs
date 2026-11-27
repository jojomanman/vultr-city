// The AI's map and state text without a browser: node test/ego.test.mjs. Each check prints one line; exit code 1 on any failure.
import RAPIER from '../static/vendor/rapier.es.js';
import { createSim, sqx, sqz } from '../static/sim.js';
import { createEgo } from '../static/ego.js';

await RAPIER.init();
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${detail}`); if (!ok) failed++; };
const run = (sim, ego, key, secs, each) => { for (let i = 0; i < secs * 60; i++) { each && each(i); sim.step(); ego.track(key); } };
const LINE = /^(foot, (fists|pistol|rifle) in hand|car) \| free \d+ \d+ \d+ \| v \d+\.\d \| turning (no|(left|right) \d+) \| (ok|STUCK \d+ s|LOOP(, STUCK \d+ s)?) \| (route none|route (ahead|(slightly |hard |behind )?(left|right) \d+ deg), \d+ m, (closing|not closing)) \| turn_needed_deg -?\d+ \| .+$/;
const put = (sim, x, z) => { const P = sim.player; P.body.setTranslation({ x, y: P.y + 0.05, z }, true); P.body.setLinvel({ x: 0, y: 0, z: 0 }, true); sim.step(); };
const face = (P, x, z) => { P.aim = Math.atan2(x - P.x, z - P.z); };
const hold = (sim, x, z, run) => { const P = sim.player, d = Math.hypot(x - P.x, z - P.z) || 1; sim.pad.mx = (x - P.x) / d; sim.pad.mz = (z - P.z) / d; sim.pad.run = run; face(P, x, z); };

{ // route: straight when clear, round the blocks by the streets when not; the first waypoint can always be seen
  const sim = await createSim(RAPIER), ego = createEgo(sim); sim.mode = 'human';
  put(sim, sqx(-84), sqz(-20));   // on West Ave
  ego.track('hotel');
  check('route: hotel is on the same avenue -> one point, the goal', ego.route.length === 1 && ego.target.kind === 'place', JSON.stringify(ego.route));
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
process.exit(failed ? 1 : 0);
