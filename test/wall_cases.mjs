// Cases for test/wall_probe.py: the player put 0.5-2.5 m from a random building, tree, lamp post or fence, facing a random
// way; prints one JSON line per case: the controller's state line and the truth from the eight rays (nearest direction, m).
import RAPIER from '../static/vendor/rapier.es.js';
import { createSim } from '../static/sim.js';
import { createEgo } from '../static/ego.js';

await RAPIER.init();
const sim = await createSim(RAPIER), P = sim.player;
let n = +(process.argv[2] || 16);
const DIRS = ['ahead', 'ahead-right', 'right', 'behind-right', 'behind', 'behind-left', 'left', 'ahead-left'];
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let k = 0; k < n * 4 && n > 0; k++) {
  const ego = createEgo(sim); ego.track(null);
  const sol = ego.solids.filter(s => ['building', 'tree', 'lamp post', 'fence'].includes(s.kind)), s = sol[Math.floor(rnd() * sol.length)];
  const a = rnd() * 6.283, r = (s.r || Math.max(s.hx, s.hz)) + 0.85 + rnd() * 2;
  P.body.setTranslation({ x: s.x + Math.sin(a) * r, y: P.y + 0.1, z: s.z + Math.cos(a) * r }, true); P.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  P.aim = rnd() * 6.283; sim.step();
  const e = createEgo(sim); e.track(null);
  const i = e.rays.indexOf(Math.min(...e.rays)), sorted = [...e.rays].sort((x, y) => x - y);
  if (sorted[0] > 3 || sorted[1] - sorted[0] < 0.3) continue;   // only cases with one clear nearest direction
  console.log(JSON.stringify({ line: e.line('go there', sim.sense(null, P.aim)), dir: DIRS[i], m: +e.rays[i].toFixed(1) }));
  if (--n === 0) break;
}
