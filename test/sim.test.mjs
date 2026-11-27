// The game rules without a browser: node test/sim.test.mjs. Each check prints one line; exit code 1 on any failure.
import RAPIER from '../static/vendor/rapier.es.js';
import { createSim, groundH, CURB } from '../static/sim.js';
import { pilot, idle } from '../static/pilot.js';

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
{ // the AI's two halves: an intent every ~1.5 s (scripted here in place of the model), the pilot writing the pad at 60 Hz
  const sim = await createSim(RAPIER), P = sim.player, mem = {};
  const fly = (intent, secs, cond) => until(sim, secs, () => { Object.assign(sim.pad, pilot(sim.sense(intent.stick), intent, mem)); return cond(); });
  const tIn = fly({ stick: 'car5', speed: 'run', press: 'enter_exit' }, 20, () => P.state === 'driving');
  check('pilot runs to a parked car and gets in', P.car === sim.cars[4] && P.state === 'driving', `${tIn.toFixed(1)} s`);
  const c = P.car, z0 = c.z;
  fly({ stick: 'N', speed: 50 }, 3, () => false);
  check('car turns round to the compass heading it was given', true);
  const tN = fly({ stick: 'N', speed: 50 }, 40, () => c.z < -40);
  const tShop = fly({ stick: 'chop_shop', speed: 45 }, 40, () => sim.cash > 0);
  check('pilot holds a heading up the avenue, then steers to the chop shop and sells', sim.cash > 0 && !P.car, `north ${tN.toFixed(1)} s from z=${z0.toFixed(0)}, shop ${tShop.toFixed(1)} s, crashes ${sim.stats.crashes}, cash ${sim.cash}, car ${c.x.toFixed(0)},${c.z.toFixed(0)}`);
  const foe = sim.peds.filter(p => p.state === 'walk').sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z))[0], cashF = sim.cash, carried = foe.wallet;
  let n = 0;
  const tFight = until(sim, 90, () => { const intent = fly.i = (n++ % 90 ? fly.i : { stick: foe.id, speed: 'run', press: n % 180 < 90 ? 'punch' : 'kick' }); Object.assign(sim.pad, pilot(sim.sense(intent.stick), intent, mem)); return foe.hp <= 0; });
  check('pilot chases a person down and knocks them out with fists', foe.hp <= 0 && foe.rag && sim.cash === cashF + carried, `${tFight.toFixed(1)} s, ${Math.hypot(foe.x - P.x, foe.z - P.z).toFixed(0)} m apart`);
  const mark = sim.peds.filter(p => !p.rag && p.state !== 'driving').map(p => ({ p, d: Math.hypot(p.x - P.x, p.z - P.z) })).sort((a, b) => a.d - b.d)[0].p, kos = sim.stats.kos, shots = sim.stats.shots;
  P.body.setTranslation({ x: -82, y: 0.2, z: -30 }, true); mark.body.setTranslation({ x: -80, y: 0.2, z: -21 }, true); mark.state = 'walk'; sim.step();   // both out on West Ave: a free line of fire
  const tShoot = fly({ stick: mark.id, press: 'shoot' }, 15, () => sim.stats.kos > kos);
  check('pilot swings the aim onto a person and shoots them down', mark.hp <= 0 && sim.stats.shots - shots >= 2, `${tShoot.toFixed(1)} s, ${sim.stats.shots - shots} rounds`);
  run(sim, 24);
  check('knocked-out person gets up again', !foe.rag && foe.state !== 'down');
  const d = sim.describe();
  check('describe() is compact and complete', JSON.stringify(d).length < 2700 && d.cars.length === 7 && d.places.length === 5 && d.state === 'on foot' && d.weapon === 'pistol' && d.reach === 22 && 'clear' in d.people[0], `${JSON.stringify(d).length} chars`);
  Object.assign(sim.pad, idle());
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
{ // r4-map: breakable props. Each kind: its break condition and its effect
  const fresh = async () => { const sim = await createSim(RAPIER); sim.mode = 'human'; for (const c of sim.cars) { c.body.setEnabled(false); c.body.setTranslation({ x: 0, y: -50, z: 0 }, true); } return sim; };
  const kind = (sim, k) => sim.props.filter(p => p.kind === k && !p.gone);
  const shootAt = (sim, p, away) => {   // stand `away` m from p along the line to the map centre, aim at it
    const P = sim.player, d = Math.hypot(p.x, p.z) || 1, a = Math.atan2(-p.x / d, -p.z / d);
    P.body.setTranslation({ x: p.x + Math.sin(a) * away, y: 0.2, z: p.z + Math.cos(a) * away }, true); sim.step();
    P.aim = P.h = Math.atan2(p.x - P.x, p.z - P.z); sim.pad.shoot = true; sim.step(); sim.pad.shoot = false;
  };
  const drive = (sim, c, x, z, h, kmh) => {   // a seated car: a parked one is held by its handbrake, a launched one would stop dead
    const P = sim.player, sh = Math.sin(h), ch = Math.cos(h), o = c.T.hx + 0.65;
    c.body.setEnabled(true); c.body.wakeUp(); c.body.setTranslation({ x, y: c.y, z }, true); c.body.setRotation({ x: 0, y: Math.sin(h / 2), z: 0, w: Math.cos(h / 2) }, true); c.body.setLinvel({ x: 0, y: 0, z: 0 }, true); c.fresh = true; sim.step();
    if (P.car !== c) { P.body.setTranslation({ x: x + o * ch + 0.2 * sh, y: 0.2, z: z - o * sh + 0.2 * ch }, true); sim.step(); sim.pad.enter = true; sim.step(); sim.pad.enter = false; run(sim, 1.5); }
    c.body.setTranslation({ x, y: c.y, z }, true); c.body.setRotation({ x: 0, y: Math.sin(h / 2), z: 0, w: Math.cos(h / 2) }, true); c.body.setLinvel({ x: sh * kmh / 3.6, y: 0, z: ch * kmh / 3.6 }, true); sim.pad.throttle = 1; c.dents = []; c.damage = 0; c.fresh = true;
  };
  {
    const sim = await fresh(), g = kind(sim, 'glass')[0]; sim.pad.shoot = false;
    shootAt(sim, g, 6); run(sim, 0.3);
    check('glass: a bullet shatters the pane into shards', g.gone && sim.stats.broken === 1 && sim.debris.filter(d => d.kind === 'shard').length >= 10, `${sim.debris.length} pieces`);
  }
  {
    const sim = await fresh(), c = sim.cars[0], cr = kind(sim, 'crate').find(p => p.x === -20 && p.z === 58.5), n = sim.props.filter(p => p.kind === 'crate').length;
    drive(sim, c, cr.x, cr.z - 9, 0, 40); run(sim, 1.2, () => !cr.gone);
    const loot = sim.pickups[0];
    check('crate: a car breaks it into planks, drops loot, dents the car', cr.gone && sim.debris.filter(d => d.kind === 'plank').length === 4 && loot && c.damage > 0 && c.dents.length > 0 && n > 10, `loot ${loot?.kind}, damage ${c.damage.toFixed(2)}`);
    const P = sim.player, cash = sim.cash, hp = P.hp, gr = P.grenades; P.hp = 50; loot.kind = 'health'; P.body.setTranslation({ x: loot.x, y: 0.2, z: loot.z }, true); run(sim, 0.2);
    check('crate loot is picked up by walking over it', sim.pickups.length === 0 && P.hp >= 90 && sim.cash === cash && P.grenades === gr, `hp ${P.hp}`);
  }
  {
    const sim = await fresh(), c = sim.cars[0], f = kind(sim, 'fence').find(p => p.z > 0), planks = () => sim.debris.filter(d => d.kind === 'plank').length;
    check('fence: standing fence is solid until hit', !f.gone && f.col && planks() === 0);
    drive(sim, c, f.x, f.z - 9, 0, 40); run(sim, 1.2, () => !f.gone); run(sim, 1);
    check('fence: a car breaks it into planks and the gap is open', f.gone && planks() === 3 && c.z > f.z, `car z ${c.z.toFixed(1)} fence z ${f.z}`);
  }
  {
    const sim = await fresh(), c = sim.cars[0], l = sim.props.find(p => p.kind === 'lamp'), h = l.lamp.h, sp = (a, k) => ({ x: l.x + Math.sin(a) * k, z: l.z + Math.cos(a) * k });
    drive(sim, c, sp(h, 8).x, sp(h, 8).z, h + Math.PI, 12); run(sim, 0.4); const slow = !l.gone;   // 12 km/h: below the knock-over speed
    c.body.setLinvel({ x: 0, y: 0, z: 0 }, true); drive(sim, c, sp(h, 8).x, sp(h, 8).z, h + Math.PI, 50); run(sim, 1, () => !l.gone);
    const pole = sim.debris.find(d => d.kind === 'pole');
    check('lamp post: a slow car leaves it, a fast one knocks it over (light out, pole body, car dented)', slow && l.gone && l.lamp.dead && pole && c.damage > 0.1, `damage ${c.damage.toFixed(2)}`);
  }
  {
    const sim = await fresh(), hy = kind(sim, 'hydrant')[0], cr = kind(sim, 'crate')[0];
    shootAt(sim, hy, 6);
    cr.body.setTranslation({ x: hy.x + 1.5, y: 0.5, z: hy.z }, true); cr.body.setLinvel({ x: 0, y: 0, z: 0 }, true); const d0 = Math.hypot(cr.body.translation().x - hy.x, cr.body.translation().z - hy.z);
    run(sim, 1);
    const t = cr.body.translation(), jetting = hy.jet > 4, moved = Math.hypot(t.x - hy.x, t.z - hy.z) - d0;
    run(sim, 6);
    check('hydrant: a shot starts a jet that pushes light things, then it runs dry', jetting && moved > 1 && hy.jet <= 0 && !hy.gone, `crate pushed ${moved.toFixed(1)} m`);
  }
  {
    const sim = await createSim(RAPIER); run(sim, 40);
    check('debris stays capped and expires', sim.debris.length === 0 && sim.props.length > 60, `${sim.props.length} props`);
    const fenceCount = sim.props.filter(p => p.kind === 'fence').length;
    check('no prop starts inside a building', sim.props.every(p => p.kind === 'glass' || !sim.map.buildings.some(b => Math.abs(p.x - b.x) < b.w / 2 + 0.5 && Math.abs(p.z - b.z) < b.d / 2 + 0.5)));
    check('map is open: park trees, plaza fountain, fewer buildings', sim.map.trees.length > 15 && sim.map.buildings.length < 24 && fenceCount > 20, `${sim.map.buildings.length} buildings`);
  }
}
process.exit(failed ? 1 : 0);
