// The bike, the boat and the helicopter on the pad, without a browser: node test/vehicles.test.mjs. Same output as sim.test.mjs.
import RAPIER from '../static/vendor/rapier.es.js';
import { createSim, RAIL_Z, PIER, WATER_Y, sqx, sqz } from '../static/sim.js';

await RAPIER.init();
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${detail}`); if (!ok) failed++; };
const run = (sim, secs, each) => { for (let i = 0; i < secs * 60; i++) { sim.step(); if (each && each(i) === false) return i / 60; } return secs; };
const f1 = v => v.toFixed(1);
async function fresh() {   // no traffic, no people: only the player and the vehicle under test
  const sim = await createSim(RAPIER); sim.mode = 'human';
  for (const c of sim.cars) if (c.brain) { c.driver.state = 'walk'; c.driver.car = null; c.driver = null; c.brain = null; c.body.setEnabled(false); }
  for (const p of sim.peds) p.body.setEnabled(false);
  return sim;
}
const tap = sim => { sim.pad.enter = true; sim.step(); sim.pad.enter = false; };
const side = (c, d = c.T.hx + 0.65) => [c.x + Math.cos(c.h) * d, c.z - Math.sin(c.h) * d];   // the left door
const stand = (sim, x, z, y = 0.3) => { sim.player.body.setTranslation({ x, y, z }, true); sim.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true); run(sim, 0.3); };

{ // bike: get on, ride, steer, lean data, get off with a delay, thrown off in a crash
  const sim = await fresh(), P = sim.player, pad = sim.pad, b = sim.cars.find(c => c.kind === 'bike');
  run(sim, 1);
  check('bike parks upright on its wheels', b.up > 0.99 && b.susp.length === 4 && Math.abs(b.vx) + Math.abs(b.vz) < 0.05, `y ${b.y.toFixed(2)}`);
  stand(sim, b.x + 1.0, b.z); tap(sim);
  check('enter at the side starts the get-on', P.state === 'entering' && P.car === b);
  run(sim, 0.8);
  check('then rides it', P.state === 'driving' && b.driver === P);
  b.body.setTranslation({ x: sqx(-76), y: b.y, z: sqz(-46) }, true); b.body.setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true);   // east along South St
  pad.throttle = 1; run(sim, 2.5);
  check('bike accelerates', b.speed > 14, `${f1(b.speed)} m/s after 2.5 s`);
  const h0 = b.h; pad.steer = 0.4; pad.throttle = 0.4; let up = 1; run(sim, 0.8, () => { up = Math.min(up, b.up); });
  check('steer + turns right and stays upright', Math.sin(b.h - h0) < -0.1 && up > 0.99, `dh ${(b.h - h0).toFixed(2)}`);
  pad.steer = 0; pad.throttle = 0; pad.brake = 1; run(sim, 3); pad.brake = 0;
  check('brakes to a stop', Math.abs(b.speed) < 1, f1(b.speed));
  tap(sim);
  check('get-off takes a moment', P.state === 'leaving');
  run(sim, 0.6);
  check('then stands beside it', P.state === 'idle' && !P.car && !b.driver && Math.hypot(P.x - b.x, P.z - b.z) < 2);
  stand(sim, b.x + 1.0, b.z); tap(sim); run(sim, 0.8);
  b.body.setTranslation({ x: sqx(-84), y: b.y, z: sqz(-30) }, true); b.body.setRotation({ x: 0, y: 1, z: 0, w: 0 }, true);   // north, through the junction into the buildings
  pad.throttle = 1; run(sim, 8, () => P.state === 'driving'); pad.throttle = 0;
  check('a hard crash throws the rider off', P.state !== 'driving' && !b.driver, `state ${P.state}`);
}
{ // boat: walk the pier, board, float, drive, turn, wake data, get off only by the pier
  const sim = await fresh(), P = sim.player, pad = sim.pad, b = sim.cars.find(c => c.kind === 'boat');
  run(sim, 3);
  check('boat floats at its waterline', Math.abs(b.y - b.T.hy - (WATER_Y - 0.35)) < 0.08, `hull bottom ${f1(b.y - b.T.hy)}`);
  stand(sim, (PIER.x0 + PIER.x1) / 2, RAIL_Z - 3); pad.mz = 1; pad.mx = 0; run(sim, 6); pad.mz = 0; run(sim, 0.3);
  check('you can walk out on the pier', P.z > RAIL_Z + 8 && P.y > PIER.top - 0.05, `z ${f1(P.z)} y ${P.y.toFixed(2)}`);
  stand(sim, PIER.x1 - 0.4, b.z, PIER.top + 0.05); tap(sim); run(sim, 0.8);
  check('boards from the pier', P.state === 'driving' && P.car === b);
  pad.throttle = 1; run(sim, 6);
  check('motors out to sea', b.speed > 12 && b.z > RAIL_Z + 60, `${f1(b.speed)} m/s z ${f1(b.z)}`);
  const h0 = b.h; pad.steer = -1; run(sim, 1.5); pad.steer = 0;
  check('steer - turns left', Math.sin(b.h - h0) > 0.2, `dh ${(b.h - h0).toFixed(2)}`);
  pad.throttle = 0; run(sim, 10);
  tap(sim); run(sim, 0.6);
  check('no getting off at sea', P.state === 'driving');
  check('still floats after the run', Math.abs(b.y - b.T.hy - (WATER_Y - 0.35)) < 0.15, `hull bottom ${(b.y - b.T.hy).toFixed(2)}`);
}
{ // helicopter: board on the plaza, spin up, climb, fly, sink to land, get out only on the ground
  const sim = await fresh(), P = sim.player, pad = sim.pad, c = sim.cars.find(c => c.kind === 'heli');
  run(sim, 1);
  stand(sim, ...side(c)); tap(sim); run(sim, 0.8);
  check('boards the helicopter', P.state === 'driving' && P.car === c, `state ${P.state}`);
  pad.handbrake = true; run(sim, 1.5);
  check('no lift before the rotor spins up', c.alt < 0.3, `alt ${f1(c.alt)} rpm ${c.rpm.toFixed(2)}`);
  run(sim, 5);
  check('climbs on Space', c.alt > 15, `alt ${f1(c.alt)}`);
  pad.handbrake = false; tap(sim); run(sim, 0.5);
  check('no getting out in the air', P.state === 'driving');
  const x0 = c.x, z0 = c.z; pad.throttle = 1; run(sim, 3); pad.throttle = 0;
  check('flies forward', Math.hypot(c.x - x0, c.z - z0) > 40, `${f1(Math.hypot(c.x - x0, c.z - z0))} m in 3 s`);
  c.body.setTranslation({ x: x0, y: c.y, z: z0 }, true); c.body.setLinvel({ x: 0, y: 0, z: 0 }, true); c.fresh = true;   // that flight ends over the sea: back above the pad to land (a teleport is no crash)
  pad.run = true; run(sim, 12, () => c.alt > 0.2); pad.run = false; run(sim, 2);
  check('lands when it sinks', c.alt < 0.3 && Math.hypot(c.vx, c.vz) < 1, `alt ${f1(c.alt)}`);
  tap(sim); run(sim, 0.5);
  check('gets out on the ground', P.state === 'idle' && !c.driver);
  run(sim, 4);
  check('rotor spins down, it stays put', c.rpm < 0.3 && c.alt < 0.3, `rpm ${c.rpm.toFixed(2)}`);
}
{ // multiplayer: two players on two vehicles at once
  const sim = await createSim(RAPIER, { solo: false }), A = sim.join('a'), B = sim.join('b');
  const bikes = sim.cars.filter(c => c.kind === 'bike');
  const put = (q, c) => { q.body.setTranslation({ x: c.x + 1, y: 0.3, z: c.z }, true); q.body.setLinvel({ x: 0, y: 0, z: 0 }, true); };
  run(sim, 0.3); put(A, bikes[0]); put(B, bikes[1]); run(sim, 0.3);
  A.pad.enter = B.pad.enter = true; sim.step(); A.pad.enter = B.pad.enter = false; run(sim, 0.8);
  check('two players ride two bikes', A.car === bikes[0] && B.car === bikes[1] && A.state === 'driving' && B.state === 'driving', `${A.state} ${B.state}`);
  A.pad.throttle = 1; run(sim, 2);
  check('each bike follows its own pad', Math.abs(bikes[0].speed) > 6 && Math.abs(bikes[1].speed) < 1, `${f1(bikes[0].speed)} ${f1(bikes[1].speed)}`);
}
{ // a mirrored client sees the rider on the bike and the boat where the server has them
  const sim = await createSim(RAPIER, { solo: false }), A = sim.join('a'), bk = sim.cars.find(c => c.kind === 'bike');
  A.body.setTranslation({ x: bk.x + 1, y: 0.3, z: bk.z }, true); run(sim, 0.3); A.pad.enter = true; sim.step(); A.pad.enter = false; run(sim, 0.8); A.pad.throttle = 1; run(sim, 1);
  const mirror = await createSim(RAPIER, { solo: false }); mirror.join('a', 'a', A.slot);
  mirror.apply(sim.snapshot(true).buffer); mirror.blend(1, 0);
  const mb = mirror.cars[sim.cars.indexOf(bk)], mA = mirror.players[0], boat = sim.cars.findIndex(c => c.kind === 'boat');
  check('mirror: rider on the bike, bike in place', mA.state === 'driving' && mA.car === mb && Math.hypot(mb.x - bk.x, mb.z - bk.z) < 0.05 && mb.spin.every(Number.isFinite), `${mA.state} ${f1(mb.x - bk.x)}`);
  check('mirror: boat afloat at the server pose', Math.abs(mirror.cars[boat].y - sim.cars[boat].y) < 0.02, f1(mirror.cars[boat].y));
}
{ // bombs from the helicopter (a blast would do > 0.5 damage): G drops one with the heli's velocity, it goes off on impact, 1.5 s apart, refills, on the wire
  const sim = await fresh(), P = sim.player, pad = sim.pad, c = sim.cars.find(c => c.kind === 'heli');
  run(sim, 1); stand(sim, ...side(c)); tap(sim); run(sim, 0.8);
  const drop = () => { pad.throw = true; sim.step(); pad.throw = false; sim.step(); };
  drop(); check('no bomb on the ground', P.bombs === 4 && !sim.bombs.length, `bombs ${P.bombs}`);
  pad.handbrake = true; run(sim, 6); pad.handbrake = false; pad.throttle = 1; run(sim, 0.6);   // slow enough to land before the north edge wall
  const x0 = c.x, z0 = c.z, v0 = Math.hypot(c.vx, c.vz), hurt = c.damage; sim.events.length = 0;
  pad.throttle = 0; drop(); drop();
  check('one bomb per 1.5 s', P.bombs === 3 && sim.bombs.filter(b => b.heli).length === 1, `bombs ${P.bombs}, in the air ${sim.bombs.length}`);
  const mirror = await createSim(RAPIER, { solo: false }); mirror.join('a', 'a', P.slot);
  mirror.apply(sim.snapshot(true).buffer); mirror.blend(1, 0);
  check('mirror: the bomb and the count', mirror.bombs.length === 1 && mirror.bombs[0].heli && mirror.players[0].bombs === 3);
  let boom = null; run(sim, 8, () => !(boom = sim.events.find(e => e.type === 'boom')));
  const ahead = boom && Math.hypot(boom.x - x0, boom.z - z0);
  check('falls ahead and blows up on the ground', boom && ahead > v0 * 1.2 && boom.y < 1 && boom.size === 9, boom ? `${f1(ahead)} m ahead at ${f1(v0)} m/s, ${f1(c.alt)} m up` : 'no boom');
  check('the heli is not hurt by its own bomb', c.damage - hurt < 0.1, `damage ${hurt} -> ${c.damage}`);
  const left = P.bombs; drop();
  check('another after the cooldown', P.bombs === left - 1, `bombs ${left} -> ${P.bombs}`);
  run(sim, 11);
  check('refills like grenades', P.bombs === 4, `bombs ${P.bombs}`);
}
process.exit(failed ? 1 : 0);
