// Ragdoll cases measured without a browser: node test/ragdoll.mjs [path/to/sim.js]. One line per case:
// joint stretch (exploding joints), deepest part below the ground (sinking), widest joint bend, head spin,
// time to come to rest, speed left just before the get-up (jitter), how far the body jumps at the get-up.
import RAPIER from '../static/vendor/rapier.es.js';
const { createSim, groundH } = await import(process.argv[2] ? new URL(process.argv[2], `file://${process.cwd()}/`).href : '../static/sim.js');
await RAPIER.init();

const rot = (q, v) => {   // v rotated by the unit quaternion q
  const tx = 2 * (q.y * v.z - q.z * v.y), ty = 2 * (q.z * v.x - q.x * v.z), tz = 2 * (q.x * v.y - q.y * v.x);
  return { x: v.x + q.w * tx + q.y * tz - q.z * ty, y: v.y + q.w * ty + q.z * tx - q.x * tz, z: v.z + q.w * tz + q.x * ty - q.y * tx };
};
const anchor = (b, a) => { const t = b.translation(), r = rot(b.rotation(), a); return { x: t.x + r.x, y: t.y + r.y, z: t.z + r.z }; };
const bend = (a, b) => { const p = a.rotation(), q = b.rotation(); return 2 * Math.acos(Math.min(1, Math.abs(p.x * q.x + p.y * q.y + p.z * q.z + p.w * q.w))) * 180 / Math.PI; };
const radius = b => { const s = b.collider(0).shape; return s.radius ?? Math.min(s.halfExtents.x, s.halfExtents.y, s.halfExtents.z); };
const X = 42, Z = 9;   // the plaza south of the fountain: flat, open

const CASES = {
  punch: (sim, p) => { p.hp = -1; sim.knock(p, 0, 0, 3.6, 1.6); },
  kick: (sim, p) => { p.hp = 20; sim.knock(p, 0, 0, 4.5, 1.1); },
  pistol: (sim, p) => { p.hp = -1; sim.knock(p, 0, 0, 4, 1.3); },
  grenade: (sim, p) => { sim.explode(X, 0.1, Z - 2, 7); },
  car: (sim, p, car) => {   // a sedan at 14 m/s straight into him: the game's own run-over code does the rest
    car.brain = null; car.body.setTranslation({ x: X, y: car.y, z: Z - 9 }, true); car.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    car.body.setLinvel({ x: 0, y: 0, z: 14 }, true); car.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  },
  fall: (sim, p) => { p.body.setTranslation({ x: X, y: 12, z: Z }, true); p.body.setLinvel({ x: 0, y: 0, z: 0 }, true); },
};

for (const [name, hit] of Object.entries(CASES)) {
  const sim = await createSim(RAPIER), p = sim.peds.find(q => q.role !== 'jogger'), car = sim.cars[4];
  for (const c of sim.cars) if (c !== car) c.body.setEnabled(false);
  for (const q of sim.peds) if (q !== p) q.body.setTranslation({ x: q.x, y: -60, z: q.z }, true), q.body.setEnabled(false);
  sim.player.body.setTranslation({ x: -88, y: 0.2, z: 30 }, true);
  p.body.setTranslation({ x: X, y: groundH(X, Z) + 0.05, z: Z }, true); p.h = 0; p.state = 'idle'; p.home = 'idle';
  for (let i = 0; i < 30; i++) sim.step();
  hit(sim, p, car);
  const worst = {};
  let t = 0, down = null, stretch = 0, sink = 0, maxBend = 0, headBend = 0, spin = 0, rest = null, still = 0, jitter = 0, jump = null, last = null, peak = 0;
  for (; t < 12 && (down === null || p.state === 'down' || p.state === 'getup' || t < down + 1.5); t += 1 / 60) {
    sim.step();
    if (p.rag) {
      if (down === null) down = t;
      const parts = p.rag, names = p.rag.names;
      sim.world.impulseJoints.forEach(j => {
        const a = j.body1(), b = j.body2();
        if (!parts.includes(a)) return;
        const pa = anchor(a, j.anchor1()), pb = anchor(b, j.anchor2());
        stretch = Math.max(stretch, Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z));
        const d = bend(a, b); maxBend = Math.max(maxBend, d);
        if (names) { const n = names[parts.indexOf(b)]; worst[n] = Math.max(worst[n] || 0, d); }
        if (b === parts[names ? names.indexOf('Head') : 1]) headBend = Math.max(headBend, d);
      });
      let fast = 0;
      for (const b of parts) {
        const q = b.translation(), v = b.linvel();
        sink = Math.min(sink, q.y - groundH(q.x, q.z) - radius(b)); fast = Math.max(fast, Math.hypot(v.x, v.y, v.z));
      }
      peak = Math.max(peak, parts[0].translation().y - groundH(parts[0].translation().x, parts[0].translation().z));
      const w = parts[names ? names.indexOf('Head') : 1].angvel(); spin = Math.max(spin, Math.hypot(w.x, w.y, w.z));
      still = fast < 0.2 ? still + 1 / 60 : 0;
      if (rest === null && still > 0.3) rest = t - down - 0.3;
      jitter = fast; last = parts[0].translation();
    } else if (last && jump === null) { const q = p.body.translation(); jump = Math.hypot(q.x - last.x, q.z - last.z); }
  }
  const f = (v, n = 2) => v === null ? '-' : v.toFixed(n);
  console.log(`${name.padEnd(8)} down ${down === null ? 'NO ' : 'yes'}  stretch ${f(stretch * 100, 1)} cm  sink ${f(-sink * 100, 1)} cm  bend max ${f(maxBend, 0)} head ${f(headBend, 0)} deg  head spin ${f(spin, 1)} rad/s  pelvis peak ${f(peak)} m  rest ${f(rest, 1)} s  jitter ${f(jitter)} m/s  getup jump ${f(jump)} m  up again ${p.state !== 'down' && p.state !== 'getup' && down !== null ? 'yes' : 'NO'}`);
  if (process.env.WORST) console.log('   ', Object.entries(worst).map(([n, d]) => `${n} ${d.toFixed(0)}`).join(' '));
}
