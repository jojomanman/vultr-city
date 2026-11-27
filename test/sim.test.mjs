// The game rules without a browser: node test/sim.test.mjs. Each check prints one line; exit code 1 on any failure.
import RAPIER from '../static/vendor/rapier.es.js';
import { createSim, groundH, CURB, CAR_TYPES } from '../static/sim.js';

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
{ // a parked car has been asleep in the physics world: it must still drive off once stolen
  const sim = await createSim(RAPIER);
  const a = sim.setAction({ action: 'enter_vehicle', target: 'car5' }); run(sim, 15, () => a.status === 'running');
  const c = sim.player.car, b = sim.setAction({ action: 'drive_to', target: 'chop_shop', speed: 60 });
  const t = run(sim, 60, () => b.status === 'running');
  check('steals a parked car where it stands and sells it', a.status === 'done' && b.status === 'done' && sim.cash > 0, `enter ${a.status}, drive ${b.status} ${b.why || ''} after ${t.toFixed(1)} s, cash ${sim.cash}, car at ${c && c.x.toFixed(0)},${c && c.z.toFixed(0)}`);
}
{ // human driving: throttle, steering sign, braking, handbrake skid
  const sim = await createSim(RAPIER); sim.mode = 'human';
  const P = sim.player, c = sim.cars[4];   // sedan parked on West Ave facing south
  for (const o of sim.cars) if (o !== c) o.body.setTranslation({ x: 0, y: -50 - sim.cars.indexOf(o) * 5, z: 0 }, true), o.body.setEnabled(false);
  P.body.setTranslation({ x: c.x + 1.6, y: 0.2, z: c.z + 0.2 }, true);
  sim.step(); sim.human.enter = true; run(sim, 2);
  check('human enters a parked car', P.car === c && P.state === 'driving' && sim.stats.stolen === 1);
  c.body.setTranslation({ x: -82, y: c.y, z: -30 }, true);
  sim.human.throttle = 1; run(sim, 4);
  check('accelerates forward (+z)', c.speed > 12 && c.z > -25, `v=${c.speed.toFixed(1)} m/s after 4 s`);
  const h0 = c.h; sim.human.steer = 0.5; sim.human.throttle = 0.3; run(sim, 0.7);
  check('steer + turns right', Math.sin(c.h - h0) < -0.05, `dh=${(c.h - h0).toFixed(2)}`);
  sim.human.steer = 0; sim.human.throttle = 0; sim.human.brake = 1; const v0 = c.speed; run(sim, 1);
  check('brakes', c.speed < v0 - 5, `${v0.toFixed(1)} -> ${c.speed.toFixed(1)}`);
  sim.human.brake = 0; c.body.setTranslation({ x: -40, y: c.y, z: -46 }, true); c.body.setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true); c.body.setLinvel({ x: 22, y: 0, z: 0 }, true); c.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  run(sim, 0.2); sim.human.steer = 1; sim.human.handbrake = true; let skid = 0; run(sim, 1.2, () => { skid = Math.max(skid, c.skid); });
  check('handbrake turn skids, car stays upright', skid > 0.5 && c.up > 0.8, `skid=${skid.toFixed(2)} up=${c.up.toFixed(2)}`);
  sim.human.handbrake = false; sim.human.steer = 0;
  c.body.setTranslation({ x: 40, y: c.y, z: -46 }, true); c.body.setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true); c.body.setLinvel({ x: 0, y: 0, z: 25 }, true); c.dents = []; c.damage = 0;
  let sev = 0; run(sim, 2, () => { for (const e of sim.events) if (e.type === 'impact') sev = Math.max(sev, e.sev); });
  check('wall crash: impact event, dent, damage', sev > 3 && c.dents.length > 0 && c.damage > 0.1, `sev=${sev.toFixed(1)} damage=${c.damage.toFixed(2)}`);
  sim.human.enter = true; run(sim, 3);
  check('human exits when stopped', !P.car && P.state === 'idle');
}
{ // AI actions end to end: jack a moving car, drive it to the chop shop, fight
  const sim = await createSim(RAPIER), P = sim.player;
  check('bad actions fail with a reason', sim.setAction({ action: 'fly' }).status === 'failed' && sim.setAction({ action: 'drive_to', target: 'pier' }).why.includes('on foot') && sim.setAction({ action: 'attack', target: 'car1' }).status === 'failed' && sim.setAction({ action: 'walk_to', target: 'nowhere' }).status === 'failed');
  const moving = sim.cars.filter(c => c.brain).sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z))[0], victim = moving.driver;
  sim.setAction({ action: 'enter_vehicle', target: moving.id });
  const tJack = until(sim, 60, () => sim.act.status !== 'running');
  check('enter_vehicle jacks a moving car', sim.act.status === 'done' && P.car === moving && victim.state !== 'driving', `${tJack.toFixed(1)} s, driver ${victim.state}, ${sim.feed.at(-1)?.text}`);
  const other = sim.cars.filter(c => !c.driver && c !== P.car && c.damage < 1).sort((a, b) => Math.hypot(b.x - P.x, b.z - P.z) - Math.hypot(a.x - P.x, a.z - P.z))[0], far = Math.hypot(other.x - P.x, other.z - P.z);
  sim.setAction({ action: 'enter_vehicle', target: other.id });
  const tSwap = until(sim, 120, () => sim.act.status !== 'running');
  check('enter_vehicle from a car drives up to the other car and swaps', sim.act.status === 'done' && P.car === other && P.state === 'driving', `${far.toFixed(0)} m away, ${tSwap.toFixed(1)} s ${sim.act.why}`);
  sim.setAction({ action: 'drive_to', target: 'chop_shop', speed: 60 });
  run(sim, 2);
  // a wreck dropped on the route 9 m ahead: the player must shove past it, not queue behind it
  const wreck = sim.cars.find(c => !c.driver && c !== P.car), h = P.car.h;
  wreck.body.setTranslation({ x: P.car.x + Math.sin(h) * 9, y: 0.6, z: P.car.z + Math.cos(h) * 9 }, true); wreck.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  const cash0 = sim.cash, tDrive = until(sim, 120, () => sim.act.status !== 'running');
  check('drive_to chop_shop sells the car', sim.act.status === 'done' && sim.cash > cash0 && !P.car, `${tDrive.toFixed(1)} s, crashes ${sim.stats.crashes}, cash ${sim.cash}, ${sim.act.why}`);
  const foe = sim.peds.filter(p => p.state === 'walk').sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z))[0];
  sim.setAction({ action: 'attack', target: foe.id });
  const cashF = sim.cash, carried = foe.wallet, tFight = until(sim, 60, () => sim.act.status !== 'running');
  check('attack knocks a person out (ragdoll)', sim.act.status === 'done' && foe.hp <= 0 && foe.rag?.length === 6 && sim.stats.kos === 1 && carried > 0 && sim.cash === cashF + carried && foe.wallet === 0, `${tFight.toFixed(1)} s, hp ${foe.hp.toFixed(0)}, ${sim.act.why}`);
  const mark = sim.peds.filter(p => p.state === 'walk' && !p.rag).sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z))[0], shots0 = sim.stats.shots;
  sim.setAction({ action: 'shoot', target: mark.id });
  const tShoot = until(sim, 60, () => sim.act.status !== 'running');
  check('shoot puts a person down from a distance', sim.act.status === 'done' && mark.hp <= 0 && mark.rag && sim.stats.shots - shots0 >= 2 && sim.stats.kos === 2 && mark.wallet === 0, `${tShoot.toFixed(1)} s, ${sim.stats.shots - shots0} rounds, ${sim.act.why}`);
  check('shoot needs a person', sim.setAction({ action: 'shoot', target: 'car1' }).why.includes('person id'));
  run(sim, 24);
  check('knocked-out person gets up again', !foe.rag && foe.state !== 'down');
  sim.setAction({ action: 'run_to', target: 'pier' });
  const tWalk = until(sim, 90, () => sim.act.status !== 'running');
  check('run_to pier finds its way round the blocks', sim.act.status === 'done', `${tWalk.toFixed(1)} s at ${P.x.toFixed(0)},${P.z.toFixed(0)} ${sim.act.why}`);
  const d = sim.describe();
  check('describe() is compact and complete', JSON.stringify(d).length < 2600 && d.cars.length === 7 && d.places.length === 5 && d.state === 'on foot', `${JSON.stringify(d).length} chars`);
  P.hp = 5; const tough = sim.peds.find(p => p.state === 'walk'); tough.body.setTranslation({ x: P.x + 1, y: 0.2, z: P.z }, true); sim.step(); tough.state = 'fight'; tough.t = 0; tough.hp = 100;
  sim.setAction({ action: 'wait' }); until(sim, 20, () => sim.stats.knocked > 0);
  check('player knocked out respawns at the hotel', sim.stats.knocked === 1 && P.hp === 100, `hp ${P.hp}`);
}
{ // the chop shop is just behind the car on the same street: it turns round (a lap round the block took 94 s)
  const sim = await createSim(RAPIER), P = sim.player;
  const car = sim.cars.filter(c => !c.driver).sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z))[0];
  sim.setAction({ action: 'enter_vehicle', target: car.id }); until(sim, 60, () => sim.act.status !== 'running');
  car.body.setTranslation({ x: -60, y: car.y + 0.1, z: -51 }, true); car.body.setRotation({ x: 0, y: Math.sin(-Math.PI / 4), z: 0, w: Math.cos(-Math.PI / 4) }, true); car.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  run(sim, 0.5);
  sim.setAction({ action: 'drive_to', target: 'chop_shop', speed: 60 });
  const tTurn = until(sim, 60, () => sim.act.status !== 'running');
  check('goal behind on the same street: turns round and sells', sim.act.status === 'done' && sim.cash > 0 && tTurn < 30, `${tTurn.toFixed(1)} s ${sim.act.why}`);
  const next = sim.cars.find(c => !c.driver), cash1 = sim.cash;
  sim.setAction({ action: 'enter_vehicle', target: next.id }); until(sim, 90, () => sim.act.status !== 'running');
  next.body.setTranslation({ x: -33, y: next.y + 0.1, z: -41.8 }, true); next.body.setRotation({ x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }, true); next.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  run(sim, 0.5);
  sim.setAction({ action: 'drive_to', target: 'chop_shop', speed: 60 });
  const tNear = until(sim, 60, () => sim.act.status !== 'running');
  check('parked at the kerb by the chop shop: sells there, no lap', sim.act.status === 'done' && sim.cash > cash1 && tNear < 15, `${tNear.toFixed(1)} s ${sim.act.why}`);
}
{ // soak: 3 minutes of traffic and pedestrians, nothing explodes
  const sim = await createSim(RAPIER, { seed: 11 }); const t0 = performance.now();
  run(sim, 180);
  const ms = (performance.now() - t0) / (180 * 60), bad = sim.cars.filter(c => !isFinite(c.x) || c.y < -1 || c.y > 4 || Math.abs(c.x) > 100), wrecks = sim.cars.filter(c => c.damage >= 1).length;
  check('3 min soak: finite, on the map', bad.length === 0 && sim.peds.every(p => isFinite(p.x) && Math.abs(p.x) < 100), `${ms.toFixed(2)} ms/step, wrecks ${wrecks}, max damage ${Math.max(...sim.cars.map(c => c.damage)).toFixed(2)}`);
  check('step cost leaves room for 60 fps', ms < 4, `${ms.toFixed(2)} ms`);
}
process.exit(failed ? 1 : 0);
