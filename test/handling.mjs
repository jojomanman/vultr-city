// How each car type drives, as numbers: node test/handling.mjs. One row per type, so a change to the tyres,
// springs or engine shows up as a change in feel (a truck must read nothing like a sports car).
// `node test/handling.mjs sport` measures one type. Runs on a 3 km flat pad 100 m down and 1 km east of the city, so no building, curb or person gets in the way.
import RAPIER from '../static/vendor/rapier.es.js';
import { createSim, CAR_TYPES } from '../static/sim.js';

await RAPIER.init();
const PAD_X = 1000, PAD_Y = -100, DEG = 180 / Math.PI;

async function rig(type) {
  const sim = await createSim(RAPIER); sim.mode = 'human';
  sim.world.createCollider(RAPIER.ColliderDesc.cuboid(60, 0.5, 1500).setTranslation(PAD_X, PAD_Y - 0.5, 0).setFriction(1).setCollisionGroups((1 << 16) | 0xffff));
  const c = sim.cars.find(o => o.type === type && !o.brain), P = sim.player;
  for (const o of sim.cars) if (o !== c) o.body.setEnabled(false);
  c.body.setTranslation({ x: -82, y: c.y, z: -30 }, true); c.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);   // facing south on West Ave, door on +x
  for (let i = 0; i < 30; i++) sim.step();
  P.body.setTranslation({ x: c.x + 1.6, y: c.y, z: c.z }, true); sim.step();
  sim.pad.enter = true; sim.step(); sim.pad.enter = false;
  for (let i = 0; i < 120; i++) sim.step();
  if (P.car !== c) throw new Error(`could not get into the ${type}`);
  const start = (v = 0) => {   // on the pad facing +z at v m/s, settled on its springs first
    c.body.setTranslation({ x: PAD_X, y: PAD_Y + c.T.clear + c.T.hy + 0.02, z: -1400 }, true);
    c.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true); c.body.setLinvel({ x: 0, y: 0, z: 0 }, true); c.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    c.fresh = true; c.damage = 0;   // a teleport is not a crash
    Object.assign(sim.pad, { throttle: 0, brake: 0, steer: 0, handbrake: false });
    for (let i = 0; i < 40; i++) { c.body.setLinvel({ x: 0, y: Math.min(0, c.body.linvel().y), z: v }, true); sim.step(); }
  };
  return { sim, c, pad: sim.pad, start };
}
const roll = q => Math.asin(Math.max(-1, Math.min(1, 2 * (q.x * q.y + q.w * q.z)))) * DEG;   // the car's left axis leaving the horizontal
const pitch = q => Math.asin(Math.max(-1, Math.min(1, 2 * (q.y * q.z - q.w * q.x)))) * DEG;   // nose down < 0
const slip = c => { const v = c.body.linvel(), sh = Math.sin(c.h), ch = Math.cos(c.h); return Math.atan2(Math.abs(v.x * ch - v.z * sh), Math.abs(v.x * sh + v.z * ch)) * DEG; };
const steps = (sim, secs, each) => { for (let i = 0; i < secs * 60; i++) { sim.step(); each && each(); } };

const rows = [];
for (const type of process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CAR_TYPES)) {
  const { sim, c, pad, start } = await rig(type), r = { type, mass: c.T.mass };
  start(); pad.throttle = 1; let t = 0, squat = 0;
  while (c.speed < 100 / 3.6 && t < 30) { sim.step(); t += 1 / 60; squat = Math.max(squat, pitch(c.q)); }
  r['0-100 s'] = t >= 30 ? '>30' : t.toFixed(1); r['squat deg'] = squat.toFixed(1);
  steps(sim, 25); r['top kmh'] = Math.round(c.speed * 3.6);

  start(80 / 3.6); pad.brake = 1; const z0 = c.z; let dive = 0;
  for (let i = 0; i < 600 && c.speed > 0.3; i++) { sim.step(); dive = Math.min(dive, pitch(c.q)); }
  r['stop 80-0 m'] = (c.z - z0).toFixed(1); r['dive deg'] = dive.toFixed(1);

  start(50 / 3.6); pad.throttle = 0.35; pad.steer = 0.6; let lean = 0, h0 = c.h, fs = 0;
  steps(sim, 2, () => { lean = Math.max(lean, Math.abs(roll(c.q))); fs = Math.max(fs, c.slip[0] * DEG); });
  r['front slip deg'] = fs.toFixed(1);
  r['lean deg 50kmh'] = lean.toFixed(1); r['yaw deg/s'] = Math.round(Math.abs(Math.atan2(Math.sin(c.h - h0), Math.cos(c.h - h0))) * DEG / 2);

  r['skid onset kmh'] = '>120';
  for (let kmh = 30; kmh <= 120; kmh += 10) {   // full lock at speed: from which speed do the tyres let go (skid > 0.3)?
    start(kmh / 3.6); pad.throttle = 0.5; pad.steer = 1; let s = 0;
    steps(sim, 1.2, () => { s = Math.max(s, c.skid); });
    if (s > 0.3) { r['skid onset kmh'] = kmh; break; }
  }

  start(60 / 3.6); pad.steer = 1; pad.handbrake = true; let ang = 0; h0 = c.h;
  steps(sim, 0.8, () => { ang = Math.max(ang, slip(c)); });
  pad.handbrake = false; pad.steer = -0.6; pad.throttle = 0.8; let held = 0;
  steps(sim, 2, () => { held += slip(c) > 12 ? 1 / 60 : 0; });
  r['handbrake slip deg'] = Math.round(ang); r['drift held s'] = held.toFixed(1); r['upright'] = c.up > 0.9 ? 'yes' : 'ROLLED';
  rows.push(r);
}
console.table(rows);
