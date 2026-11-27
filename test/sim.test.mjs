// The game rules without a browser: node test/sim.test.mjs. Each check prints one line; exit code 1 on any failure.
import RAPIER from '../static/vendor/rapier.es.js';
import { createSim, groundH, CURB } from '../static/sim.js';

await RAPIER.init();
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${detail}`); if (!ok) failed++; };
const run = (sim, secs, each) => { for (let i = 0; i < secs * 60; i++) { sim.step(); if (each && each(i) === false) return i / 60; } return secs; };
const until = (sim, secs, cond) => run(sim, secs, () => !cond());

{ // ground and suspension
  const sim = await createSim(RAPIER);
  check('ground: road 0, sidewalk curb', groundH(0, 0) === 0 && Math.abs(groundH(-40, 0) - CURB) < 1e-6);
  const ray = (x, z) => 5 - sim.world.castRay(new RAPIER.Ray({ x, y: 5, z }, { x: 0, y: -1, z: 0 }), 20, true).timeOfImpact;
  run(sim, 3);
  check('heightfield matches groundH', [[0.2, 0.3], [-76.2, -39.4], [20.1, 57.3], [-84.2, 30.1], [50.2, -40.3]].every(([x, z]) => Math.abs(ray(x, z) - groundH(x, z)) < 0.02), JSON.stringify([[0.2, 0.3], [-76.2, -39.4], [20.1, 57.3]].map(([x, z]) => ray(x, z).toFixed(2))));
  const c = sim.cars[0];
  check('parked car rests on its wheels', Math.abs(c.y - (c.T.clear + c.T.hy)) < 0.05 && c.up > 0.99 && Math.hypot(c.vx, c.vz) < 0.05, `y=${c.y.toFixed(3)} want ${(c.T.clear + c.T.hy).toFixed(3)}`);
  check('traffic moves and stays upright', sim.cars.filter(c => c.brain).every(c => c.up > 0.9) && sim.cars.filter(c => c.brain && Math.abs(c.speed) > 2).length >= 5, sim.cars.filter(c => c.brain).map(c => c.speed.toFixed(1)).join(' '));
}
{ // human on the pad: enter, throttle, steering sign, braking, handbrake skid, exit, jump
  const sim = await createSim(RAPIER); sim.mode = 'human';
  const P = sim.player, c = sim.cars[4], pad = sim.pad;   // sedan parked on West Ave facing south
  const tap = () => { pad.enter = true; sim.step(); pad.enter = false; };
  for (const o of sim.cars) if (o !== c) o.body.setTranslation({ x: 0, y: -50 - sim.cars.indexOf(o) * 5, z: 0 }, true), o.body.setEnabled(false);
  P.body.setTranslation({ x: c.x + 8, y: 0.2, z: c.z }, true); sim.step(); tap(); run(sim, 2);
  check('enter out of reach does nothing (no walking to the car for you)', !P.car && Math.abs(P.x - c.x - 8) < 0.2, `x off ${(P.x - c.x).toFixed(1)}`);
  pad.jump = true; let top = 0; run(sim, 0.6, () => { top = Math.max(top, P.y); }); pad.jump = false;
  check('jump leaves the ground', top > 0.5, `top ${top.toFixed(2)} m`);
  P.body.setTranslation({ x: c.x + 1.6, y: 0.2, z: c.z + 0.2 }, true); sim.step(); tap(); run(sim, 2);
  check('enter at the door gets in', P.car === c && P.state === 'driving' && sim.stats.stolen === 1);
  c.body.setTranslation({ x: -82, y: c.y, z: -30 }, true);
  pad.throttle = 1; run(sim, 4);
  check('accelerates forward (+z)', c.speed > 12 && c.z > -25, `v=${c.speed.toFixed(1)} m/s after 4 s`);
  const h0 = c.h; pad.steer = 0.5; pad.throttle = 0.3; run(sim, 0.7);
  check('steer + turns right', Math.sin(c.h - h0) < -0.05, `dh=${(c.h - h0).toFixed(2)}`);
  pad.steer = 0; pad.throttle = 0; pad.brake = 1; const v0 = c.speed; run(sim, 1);
  check('brakes', c.speed < v0 - 5, `${v0.toFixed(1)} -> ${c.speed.toFixed(1)}`);
  pad.brake = 0; c.body.setTranslation({ x: -40, y: c.y, z: -46 }, true); c.body.setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true); c.body.setLinvel({ x: 22, y: 0, z: 0 }, true); c.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  run(sim, 0.2); pad.steer = 1; pad.handbrake = true; let skid = 0; run(sim, 1.2, () => { skid = Math.max(skid, c.skid); });
  check('handbrake turn skids, car stays upright', skid > 0.5 && c.up > 0.8, `skid=${skid.toFixed(2)} up=${c.up.toFixed(2)}`);
  pad.handbrake = false; pad.steer = 0;
  c.body.setTranslation({ x: 40, y: c.y, z: -46 }, true); c.body.setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true); c.body.setLinvel({ x: 0, y: 0, z: 25 }, true); c.dents = []; c.damage = 0;
  let sev = 0; run(sim, 2, () => { for (const e of sim.events) if (e.type === 'impact') sev = Math.max(sev, e.sev); });
  check('wall crash: impact event, dent, damage', sev > 3 && c.dents.length > 0 && c.damage > 0.1, `sev=${sev.toFixed(1)} damage=${c.damage.toFixed(2)}`);
  c.damage = 0.5; c.fire = null;   // patched up: this block is about the controls, the fire is tested below
  run(sim, 2); tap(); run(sim, 1);
  check('enter again gets out when stopped', !P.car && P.state === 'idle');
  P.body.setTranslation({ x: c.x - c.T.hx - 0.7, y: 0.2, z: c.z }, true); sim.step(); tap(); run(sim, 2);
  check('the passenger door works too', P.car === c && P.state === 'driving');
}
{ // guns: a straight ray along the aim, no lock-on
  const sim = await createSim(RAPIER), P = sim.player, pad = sim.pad, mark = sim.peds.find(p => p.state === 'walk');
  const put = () => { mark.body.setTranslation({ x: P.x + 10, y: 0.2, z: P.z }, true); mark.x = P.x + 10; mark.z = P.z; };   // 10 m east: the player starts aiming east
  put(); mark.hp = 60; P.aim = 0; pad.shoot = true; run(sim, 1, put); pad.shoot = false;
  check('aimed 90 deg off: rounds fly, nobody is hit', sim.stats.shots >= 2 && mark.hp === 60, `${sim.stats.shots} rounds, hp ${mark.hp}`);
  const n0 = sim.stats.shots; P.aim = Math.PI / 2; pad.shoot = true; until(sim, 4, () => (put(), mark.rag)); pad.shoot = false;
  check('aimed at them: pistol puts a person down and pays', mark.hp <= 0 && mark.rag && sim.stats.kos === 1 && mark.wallet === 0, `${sim.stats.shots - n0} rounds`);
  pad.swap = true; sim.step(); pad.swap = false; sim.step();
  const n1 = sim.stats.shots; P.aim = 0; pad.shoot = true; run(sim, 1); pad.shoot = false;
  check('swap gives the rifle, which fires faster', P.weapon === 'rifle' && sim.stats.shots - n1 >= 6, `${P.weapon}, ${sim.stats.shots - n1} rounds in 1 s`);
}
{ // grenades, barrels, burning cars: explosions throw people, wreck cars and set each other off
  const sim = await createSim(RAPIER), P = sim.player, pad = sim.pad, mark = sim.peds.find(p => p.state === 'walk'), booms = [];
  const watch = () => { for (const e of sim.events) if (e.type === 'boom') booms.push(e); };
  P.body.setTranslation({ x: -84, y: 0.2, z: -20 }, true); sim.step(); P.aim = 0;   // on West Ave, aiming south down the road
  const toss = () => { pad.throw = true; run(sim, 0.1); pad.throw = false; };
  toss();
  check('throw: one grenade leaves the hand per press', sim.bombs.length === 1 && P.grenades === 5 && sim.bombs[0].y > 1);
  run(sim, 3, watch);
  const range = booms[0].z + 20, put = () => { if (!mark.rag) mark.body.setTranslation({ x: -84, y: 0.2, z: -20 + range }, true); };
  check('grenade goes off 2.2 s later, 10 to 18 m down the aim, clear of the thrower', booms.length === 1 && range > 10 && range < 18 && Math.abs(booms[0].x + 84) < 1 && P.hp === 100, `${range.toFixed(1)} m`);
  toss(); run(sim, 3, () => (put(), watch()));
  check('the next one lands on the same spot and throws the person standing there', booms.length === 2 && mark.rag && mark.hp < 60, `hp ${mark.hp.toFixed(0)}`);
  const b = sim.barrels[0], car = sim.cars[0], n0 = booms.length;
  car.body.setTranslation({ x: b.x + 1, y: car.y, z: b.z - 3 }, true);
  P.body.setTranslation({ x: b.x, y: 0.2, z: b.z - 13 }, true); sim.step(); P.aim = 0; pad.shoot = true;   // from across the road until(sim, 3, () => (watch(), booms.length > n0)); pad.shoot = false;
  run(sim, 1, watch);
  check('a shot barrel explodes and sets off the two beside it', booms.length - n0 === 3 && sim.barrels.slice(0, 3).every(o => o.gone), `${booms.length - n0} booms`);
  check('the car next to them is wrecked and on fire', car.damage >= 1 && !car.blown && sim.describe().cars.some(o => o.id === car.id && o.state === 'on fire'));
  run(sim, 4.5, watch);
  check('a burning car explodes', car.blown && booms.length - n0 === 4);
}
{ // the compact state the AI is shown, and a character that is knocked out
  const sim = await createSim(RAPIER), P = sim.player;
  run(sim, 2);
  const d = sim.describe();
  check('describe() is compact and complete', JSON.stringify(d).length < 2700 && d.cars.length === 7 && d.places.length === 5 && d.state === 'on foot' && d.weapon === 'pistol' && d.reach === 22 && 'clear' in d.people[0], `${JSON.stringify(d).length} chars`);
  P.hp = 5; const tough = sim.peds.find(p => p.state === 'walk'); tough.body.setTranslation({ x: P.x + 1, y: 0.2, z: P.z }, true); sim.step(); tough.state = 'fight'; tough.t = 0; tough.hp = 100;
  until(sim, 20, () => sim.stats.knocked > 0);
  check('player knocked out respawns at the hotel', sim.stats.knocked === 1 && P.hp === 100, `hp ${P.hp}`);
}
{ // soak: 3 minutes of traffic and pedestrians, nothing explodes
  const sim = await createSim(RAPIER, { seed: 11 }); const t0 = performance.now();
  run(sim, 180);
  const ms = (performance.now() - t0) / (180 * 60), bad = sim.cars.filter(c => !isFinite(c.x) || c.y < -1 || c.y > 4 || Math.abs(c.x) > 100), wrecks = sim.cars.filter(c => c.damage >= 1).length;
  check('3 min soak: finite, on the map', bad.length === 0 && sim.peds.every(p => isFinite(p.x) && Math.abs(p.x) < 100), `${ms.toFixed(2)} ms/step, wrecks ${wrecks}, max damage ${Math.max(...sim.cars.map(c => c.damage)).toFixed(2)}`);
  check('step cost leaves room for 60 fps', ms < 4, `${ms.toFixed(2)} ms`);
}
{ // brain: what the controller model senses, and that the pad alone moves the character (Jev's answers become exactly these values)
  const sim = await createSim(RAPIER), P = sim.player, pad = sim.pad;
  run(sim, 2);
  const foe = sim.peds.find(p => p.state === 'walk'), left = Math.PI / 2;
  foe.body.setTranslation({ x: P.x + 6 * Math.sin(P.h + left), y: 0.2, z: P.z + 6 * Math.cos(P.h + left) }, true); sim.step();
  const s = sim.sense(foe.id);
  check('sense(): target 90 deg left of the nose, aim offset, distance', /^(8\d|9\d) deg left$/.test(s.target.nose) && s.target.kind === 'ped' && Math.abs(s.target.dist - 6) <= 1 && !s.driving, JSON.stringify(s.target));
  check('sense(): free metres on four sides, compass facing, no route', ['ahead', 'left', 'right', 'behind'].every(k => s.free[k] > 0 && s.free[k] <= 30) && /^[NESW]{1,2}$/.test(s.facing) && !('rays' in s) && JSON.stringify(s).length < 400, JSON.stringify(s));
  check('sense(): unknown target is null, compass target has no distance', sim.sense('nobody').target === null && sim.sense('E').target.dist === null);
  const x0 = P.x, z0 = P.z, h = P.h;
  pad.mx = Math.sin(h + left); pad.mz = Math.cos(h + left); pad.run = true; run(sim, 1);
  check('the move stick alone walks the character to its left', (P.x - x0) * Math.sin(h + left) + (P.z - z0) * Math.cos(h + left) > 2, `${Math.hypot(P.x - x0, P.z - z0).toFixed(1)} m`);
  pad.mx = pad.mz = 0; pad.run = false; run(sim, 0.5);
  const aim0 = P.aim; pad.look = 1; run(sim, 0.5); pad.look = 0;
  check('the aim stick alone turns the aim to the left', ((P.aim - aim0 + 3 * Math.PI) % (2 * Math.PI) - Math.PI) > 1.5, `${(P.aim - aim0).toFixed(2)} rad`);
}
process.exit(failed ? 1 : 0);
