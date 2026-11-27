// The game rules without a browser: node test/sim.test.mjs. Each check prints one line; exit code 1 on any failure.
import RAPIER from '../static/vendor/rapier.es.js';
import { createSim, groundH, roadDist, CURB, sq, sqx, sqz } from '../static/sim.js';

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
  check('heightfield matches groundH', [[0.2, 0.3], [-76.2, -39.4], [20.1, 57.3], [-84.2, 30.1], [50.2, -40.3]].map(([x, z]) => sq(x, z)).every(([x, z]) => Math.abs(ray(x, z) - groundH(x, z)) < 0.02), JSON.stringify([[0.2, 0.3], [-76.2, -39.4], [20.1, 57.3]].map(([x, z]) => ray(x, z).toFixed(2))));
  const c = sim.cars[0];
  check('parked car rests on its wheels', Math.abs(c.y - (c.T.clear + c.T.hy)) < 0.05 && c.up > 0.99 && Math.hypot(c.vx, c.vz) < 0.05, `y=${c.y.toFixed(3)} want ${(c.T.clear + c.T.hy).toFixed(3)}`);
  check('traffic moves and stays upright', sim.cars.filter(c => c.brain).every(c => c.up > 0.9) && sim.cars.filter(c => c.brain && Math.abs(c.speed) > 2).length >= 5, sim.cars.filter(c => c.brain).map(c => c.speed.toFixed(1)).join(' '));
}
{ // human on the pad: enter, throttle, steering sign, braking, handbrake skid, exit, jump
  const sim = await createSim(RAPIER); sim.mode = 'human'; sim.crime = () => {};   // controls only: no police turning up to ram the test car (test/police.test.mjs)
  const P = sim.player, c = sim.cars[4], pad = sim.pad;   // sedan parked on West Ave facing south
  const tap = () => { pad.enter = true; sim.step(); pad.enter = false; };
  for (const o of sim.cars) if (o !== c) o.body.setTranslation({ x: 0, y: -50 - sim.cars.indexOf(o) * 5, z: 0 }, true), o.body.setEnabled(false);
  P.body.setTranslation({ x: c.x + 8, y: 0.2, z: c.z }, true); sim.step(); tap(); run(sim, 2);
  check('enter out of reach does nothing (no walking to the car for you)', !P.car && Math.abs(P.x - c.x - 8) < 0.2, `x off ${(P.x - c.x).toFixed(1)}`);
  pad.jump = true; let top = 0; run(sim, 0.6, () => { top = Math.max(top, P.y); }); pad.jump = false;
  check('jump leaves the ground', top > 0.5, `top ${top.toFixed(2)} m`);
  P.body.setTranslation({ x: c.x + 1.6, y: 0.2, z: c.z + 0.2 }, true); sim.step(); tap(); run(sim, 2);
  check('enter at the door gets in', P.car === c && P.state === 'driving' && sim.stats.stolen === 1);
  c.body.setTranslation({ x: sqx(-82), y: c.y, z: sqz(-30) }, true);
  pad.throttle = 1; run(sim, 4);
  check('accelerates forward (+z)', c.speed > 12 && c.z > -25, `v=${c.speed.toFixed(1)} m/s after 4 s`);
  const h0 = c.h; pad.steer = 0.5; pad.throttle = 0.3; run(sim, 0.7);
  check('steer + turns right', Math.sin(c.h - h0) < -0.05, `dh=${(c.h - h0).toFixed(2)}`);
  pad.steer = 0; pad.throttle = 0; pad.brake = 1; const v0 = c.speed; run(sim, 1);
  check('brakes', c.speed < v0 - 5, `${v0.toFixed(1)} -> ${c.speed.toFixed(1)}`);
  pad.brake = 0; c.body.setTranslation({ x: sqx(-40), y: c.y, z: sqz(-46) }, true); c.body.setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true); c.body.setLinvel({ x: 22, y: 0, z: 0 }, true); c.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  run(sim, 0.2); pad.steer = 1; pad.handbrake = true; let skid = 0; run(sim, 1.2, () => { skid = Math.max(skid, c.skid); });
  check('handbrake turn skids, car stays upright', skid > 0.5 && c.up > 0.8, `skid=${skid.toFixed(2)} up=${c.up.toFixed(2)}`);
  pad.handbrake = false; pad.steer = 0;
  c.body.setTranslation({ x: sqx(40), y: c.y, z: sqz(-46) }, true); c.body.setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true); c.body.setLinvel({ x: 0, y: 0, z: 25 }, true); c.dents = []; c.damage = 0;
  let sev = 0; run(sim, 2, () => { for (const e of sim.events) if (e.type === 'impact') sev = Math.max(sev, e.sev); });
  check('wall crash: impact event, dent, damage', sev > 3 && c.dents.length > 0 && c.damage > 0.1, `sev=${sev.toFixed(1)} damage=${c.damage.toFixed(2)}`);
  c.damage = 0.5; c.fire = null;   // patched up: this block is about the controls, the fire is tested below
  run(sim, 2); tap(); run(sim, 1);
  check('enter again gets out when stopped', !P.car && P.state === 'idle');
  const off = c.T.hx + 0.7;   // the car's right side (local -x), whatever way the crash left it facing
  P.body.setTranslation({ x: c.x - Math.cos(c.h) * off, y: 0.2, z: c.z + Math.sin(c.h) * off }, true); sim.step(); tap(); run(sim, 2);
  check('the passenger door works too', P.car === c && P.state === 'driving');
}
{ // guns: a straight ray along the aim, no lock-on
  const sim = await createSim(RAPIER), P = sim.player, pad = sim.pad, mark = sim.peds.find(p => p.state === 'walk' && !p.dog);   // a dog walker is yanked about by the dog once shots ring out
  const put = () => { mark.body.setTranslation({ x: P.x + 10, y: 0.2, z: P.z }, true); mark.x = P.x + 10; mark.z = P.z; };   // 10 m east: the player starts aiming east
  put(); mark.hp = 60; P.aim = 0; pad.shoot = true; run(sim, 1, put); pad.shoot = false;
  check('aimed 90 deg off: rounds fly, nobody is hit', sim.stats.shots >= 2 && mark.hp === 60, `${sim.stats.shots} rounds, hp ${mark.hp}`);
  const n0 = sim.stats.shots; P.aim = Math.PI / 2; pad.shoot = true; until(sim, 4, () => (put(), mark.rag)); pad.shoot = false;
  check('aimed at them: pistol puts a person down and pays', mark.hp <= 0 && mark.rag && sim.stats.kos === 1 && mark.wallet === 0, `${sim.stats.shots - n0} rounds`);
  pad.swap = true; sim.step(); pad.swap = false; sim.step();
  const n1 = sim.stats.shots; P.aim = 0; pad.shoot = true; run(sim, 1); pad.shoot = false;
  check('swap gives the rifle, which fires faster', P.weapon === 'rifle' && sim.stats.shots - n1 >= 6, `${P.weapon}, ${sim.stats.shots - n1} rounds in 1 s`);
}
{ // a world that reacts: an ambulance comes for someone knocked out cold; traffic honks and now and then crashes
  const sim = await createSim(RAPIER); sim.mode = 'human';
  const amb = sim.cars.find(c => c.medic), v = sim.peds.find(p => p.state === 'walk'), seen = {}, P = sim.player;
  const put = () => { if (v.state !== 'down') { v.body.setTranslation({ x: P.x + 8, y: 0.2, z: P.z }, true); v.x = P.x + 8; v.z = P.z; } };
  put(); v.hp = 1; P.aim = Math.PI / 2; sim.pad.shoot = true; run(sim, 1.5, put); sim.pad.shoot = false;   // one round east knocks them out cold
  let closest = 1e9;
  const got = until(sim, 90, () => { for (const e of sim.events) seen[e.type] = (seen[e.type] || 0) + 1; closest = Math.min(closest, Math.hypot(amb.x - v.x, amb.z - v.z)); return v.state !== 'down'; });
  check('ambulance: drives to a person knocked out, treats them, they get up', seen.siren >= 2 && closest < 14 && v.hp === 40, `siren ${seen.siren}, came within ${closest.toFixed(1)} m, up after ${got.toFixed(1)} s`);
  run(sim, 60, () => { for (const e of sim.events) seen[e.type] = (seen[e.type] || 0) + 1; });
  check('traffic honks and crashes on its own in 150 s', seen.honk > 0 && seen.impact > 0, `honks ${seen.honk || 0}, impacts ${seen.impact || 0}, back home ${Math.hypot(amb.x - amb.medic.home.x, amb.z - amb.medic.home.z).toFixed(1)} m`);
}
{ // grenades, barrels, burning cars: explosions throw people, wreck cars and set each other off
  const sim = await createSim(RAPIER), P = sim.player, pad = sim.pad, mark = sim.peds.find(p => p.state === 'walk'), booms = [];
  const watch = () => { for (const e of sim.events) if (e.type === 'boom') booms.push(e); };
  P.body.setTranslation({ x: sqx(-84), y: 0.2, z: sqz(-20) }, true); sim.step(); P.aim = 0;   // on West Ave, aiming south down the road
  const toss = () => { pad.throw = true; run(sim, 0.1); pad.throw = false; };
  toss();
  check('throw: one grenade leaves the hand per press', sim.bombs.length === 1 && P.grenades === 5 && sim.bombs[0].y > 1);
  run(sim, 3, watch);
  const range = booms[0].z + 20, put = () => { if (!mark.rag) mark.body.setTranslation({ x: sqx(-84), y: 0.2, z: sqz(-20) + range }, true); };
  check('grenade goes off 2.2 s later, 10 to 18 m down the aim, clear of the thrower', booms.length === 1 && range > 10 && range < 18 && Math.abs(booms[0].x - sqx(-84)) < 1 && P.hp === 100, `${range.toFixed(1)} m`);
  toss(); run(sim, 3, () => (put(), watch()));
  check('the next one lands on the same spot and throws the person standing there', booms.length === 2 && mark.rag && mark.hp < 60, `hp ${mark.hp.toFixed(0)}`);
  const b = sim.barrels[0], car = sim.cars[0], n0 = booms.length;
  car.body.setTranslation({ x: b.x + 1, y: car.y, z: b.z - 3 }, true);
  P.body.setTranslation({ x: b.x, y: 0.2, z: b.z - 13 }, true); sim.step(); P.aim = 0; pad.shoot = true;   // from across the road
  until(sim, 3, () => (watch(), booms.length > n0)); pad.shoot = false;
  run(sim, 1, watch);
  check('a shot barrel explodes and sets off the two beside it', booms.length - n0 === 3 && sim.barrels.slice(0, 3).every(o => o.gone), `${booms.length - n0} booms`);
  check('the car next to them is wrecked and on fire', car.damage >= 1 && !car.blown && sim.describe().cars.some(o => o.id === car.id && o.state === 'on fire'));
  run(sim, 4.5, watch);
  check('a burning car explodes', car.blown && booms.slice(n0).filter(e => Math.hypot(e.x - b.x, e.z - b.z) < 30).length === 4);   // only its own blast: the grenades above set a car alight too
}
{ // the compact state the AI is shown, and a character that is knocked out
  const sim = await createSim(RAPIER), P = sim.player;
  run(sim, 2);
  const d = sim.describe();
  check('describe() is compact and complete', JSON.stringify(d).length < 2700 && d.cars.length === 7 && d.places.length === 6 && d.state === 'on foot' && d.weapon === 'pistol' && d.reach === 22 && 'clear' in d.people[0], `${JSON.stringify(d).length} chars`);
  P.hp = 5; const tough = sim.peds.find(p => p.state === 'walk'); tough.body.setTranslation({ x: P.x + 1, y: 0.2, z: P.z }, true); sim.step(); tough.state = 'fight'; tough.t = 0; tough.hp = 100;
  until(sim, 20, () => sim.stats.knocked > 0);
  check('player knocked out respawns at the hotel', sim.stats.knocked === 1 && P.hp === 100, `hp ${P.hp}`);
}
{ // soak: 3 minutes of traffic and pedestrians, nothing explodes
  const sim = await createSim(RAPIER, { seed: 11 }); const t0 = performance.now();
  let flew = 0; run(sim, 180, () => { for (const c of sim.cars) if (c.brain && c.driver && c.y - groundH(c.x, c.z) > 1.2) flew++; });
  until(sim, 5, () => sim.cars.every(c => c.y < 4));   // a crash can still toss a car: one may be in the air at the 180th second, none may stay there
  const ms = (performance.now() - t0) / (180 * 60), bad = sim.cars.filter(c => !isFinite(c.x) || c.y < -1 || c.y > 4 || Math.abs(c.x) > 100), wrecks = sim.cars.filter(c => c.damage >= 1).length;
  check('3 min soak: finite, on the map', bad.length === 0 && sim.peds.every(p => isFinite(p.x) && Math.abs(p.x) < 100), `${ms.toFixed(2)} ms/step, wrecks ${wrecks}, max damage ${Math.max(...sim.cars.map(c => c.damage)).toFixed(2)}`);
  check('traffic stays on the ground: the launch pads in its lanes leave it alone', flew < 60, `${(flew / 60).toFixed(1)} car-seconds in the air`);
  check('step cost leaves room for 60 fps', ms < 4, `${ms.toFixed(2)} ms`);
}
{ // brain: what the controller model senses, and that the pad alone moves the character (Jev's answers become exactly these values)
  const sim = await createSim(RAPIER), P = sim.player, pad = sim.pad;
  run(sim, 2);
  const foe = sim.peds.find(p => p.state === 'walk'), left = Math.PI / 2;
  foe.body.setTranslation({ x: P.x + 6 * Math.sin(P.h + left), y: 0.2, z: P.z + 6 * Math.cos(P.h + left) }, true); sim.step();
  const s = sim.sense(foe.id);
  check('sense(): target 90 deg left on the screen (no camera: of the nose), aim offset, distance', /^(8\d|9\d) deg left$/.test(s.target.screen) && /^(8\d|9\d) deg right$/.test(sim.sense(foe.id, P.h + Math.PI).target.screen) && s.target.kind === 'ped' && Math.abs(s.target.dist - 6) <= 1 && !s.driving, JSON.stringify(s.target));
  check('sense(): free metres on four sides, no route, no compass', ['ahead', 'left', 'right', 'behind'].every(k => s.free[k] > 0 && s.free[k] <= 30) && !('rays' in s) && !('facing' in s) && JSON.stringify(s).length < 400, JSON.stringify(s));
  check('sense(): an unknown target or a compass point is no target', sim.sense('nobody').target === null && sim.sense('E').target === null);
  const x0 = P.x, z0 = P.z, h = P.h;
  pad.mx = Math.sin(h + left); pad.mz = Math.cos(h + left); pad.run = true; run(sim, 1);
  check('the move stick alone walks the character to its left', (P.x - x0) * Math.sin(h + left) + (P.z - z0) * Math.cos(h + left) > 2, `${Math.hypot(P.x - x0, P.z - z0).toFixed(1)} m`);
  pad.mx = pad.mz = 0; pad.run = false; run(sim, 0.5);
  const aim0 = P.aim; pad.look = 1; run(sim, 0.5); pad.look = 0;
  check('the aim stick alone turns the aim to the left', ((P.aim - aim0 + 3 * Math.PI) % (2 * Math.PI) - Math.PI) > 1.5, `${(P.aim - aim0).toFixed(2)} rad`);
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
    const sim = await fresh(), c = sim.cars[0], cr = kind(sim, 'crate').find(p => p.x === sqx(-20) && p.z === sqz(58.5)), n = sim.props.filter(p => p.kind === 'crate').length;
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
    check('map is open: park trees, plaza fountain, fewer buildings', sim.map.trees.length > 15 && sim.map.buildings.length < 24 && fenceCount > 10, `${sim.map.buildings.length} buildings`);
  }
}
{ // people: head count, roles, talking pairs, shoppers, reactions
  const sim = await createSim(RAPIER), foot = () => sim.peds.filter(p => p.state !== 'driving' && p.state !== 'ride' && !p.cop), role = r => sim.peds.filter(p => p.role === r);
  check('30 people on foot, in every role', foot().length === 30 && role('talker').length === 6 && role('shopper').length > 0 && role('late').length > 0 && role('sitter').length > 0 && role('diner').length > 0 && role('route').length > 0, ['talker', 'shopper', 'late', 'sitter', 'diner', 'route'].map(r => r + ' ' + role(r).length).join(', '));
  const pair = role('talker').slice(0, 2), at = pair.map(p => [p.x, p.z]);
  const shoppers = role('shopper'), stops = new Set(), resumed = new Set();
  run(sim, 40, () => { for (const p of shoppers) { if (p.state === 'shop') stops.add(p.id); else if (stops.has(p.id)) resumed.add(p.id); } });
  const [a, b] = pair, yawTo = (p, q) => Math.abs(Math.atan2(Math.sin(Math.atan2(q.x - p.x, q.z - p.z) - p.h), Math.cos(Math.atan2(q.x - p.x, q.z - p.z) - p.h)));
  check('a talking pair stays put and faces each other', pair.every((p, i) => p.state === 'chat' && Math.hypot(p.x - at[i][0], p.z - at[i][1]) < 0.5) && yawTo(a, b) < 0.4 && yawTo(b, a) < 0.4, `moved ${pair.map((p, i) => Math.hypot(p.x - at[i][0], p.z - at[i][1]).toFixed(2))}`);
  check('a shopper stops at a window, then walks on', stops.size > 0 && [...stops].some(id => resumed.has(id)), `${stops.size} stopped, ${resumed.size} resumed`);
  {   // walking is the default: runners are only the late (and the frightened); sitters take benches, diners queue
    const sim2 = await createSim(RAPIER), calmFast = new Set(), sat = new Set(), queued = new Set(), stood = new Set();
    let maxLine = 0, shared = false;
    run(sim2, 90, () => {
      for (const p of sim2.peds) {
        if (p.state === 'walk' && p.v > 2.5) calmFast.add(p.id);
        if (p.state === 'sit' && p.v === 0) sat.add(p.id); else if (sat.has(p.id) && p.state === 'walk') stood.add(p.id);
        if (p.state === 'queue') queued.add(p.id);
      }
      maxLine = Math.max(maxLine, sim2.queue.length);
      shared ||= sim2.benches.some(b => sim2.peds.filter(p => p.bench === b).length > 1);
    });
    const runners = sim2.peds.filter(p => p.state === 'jog').length;
    check('people walk unless late; the late stop running', calmFast.size === 0 && runners === 0, `${calmFast.size} fast walkers, ${runners} still running at 90 s`);
    check('sitters sit on a bench, one each, then walk on', sat.size > 0 && stood.size > 0 && !shared, `${sat.size} sat, ${stood.size} got up`);
    check('diners queue at the noodle bar, at most 4', queued.size > 0 && maxLine <= 4, `${queued.size} queued, longest line ${maxLine}`);
    const line = sim2.crowd().split('\n'), id = line[0].split(' ')[0], afoot = sim2.peds.filter(p => p.state !== 'driving' && p.state !== 'ride' && !p.cop).length;
    const brawls = sim2.feed.filter(f => f.text.includes('starts a fight')).length;
    const walking = sim2.peds.filter(p => p.state === 'walk' && !p.rag && p.hp > 50), a = walking[0], b = walking.slice(1).sort((p, q) => Math.hypot(p.x - a.x, p.z - a.z) - Math.hypot(q.x - a.x, q.z - a.z))[0], hp0 = a.hp + b.hp;
    sim2.order(a.id, 'fight', b.id); let fights = 0;
    run(sim2, 12, () => { if (a.foe === b && b.foe === a) fights++; });
    check('a street fight between two people: they trade blows', fights > 60 && a.hp + b.hp < hp0 && brawls > 0, `${(hp0 - a.hp - b.hp).toFixed(0)} hp lost, ${(fights / 60).toFixed(1)} s fighting; ${brawls} fights started on their own in 90 s`);
    check('crowd table + orders for an NPC brain', line.length === afoot && afoot >= 30 && sim2.order(id, 'flee', 'you') && sim2.peds.find(p => p.id === id).state === 'flee' && !sim2.order(id, 'dance') && !sim2.order('nobody', 'walk'), line[0]);
  }
}
{
  const sim = await createSim(RAPIER); sim.mode = 'human'; run(sim, 1);
  const P = sim.player, v = sim.peds.find(p => p.role === 'route' && !p.tough && p.state === 'walk');
  P.body.setTranslation({ x: v.x + 20, y: 0.2, z: v.z }, true); sim.step(); P.aim = P.h = Math.PI / 2;   // fires away east: nobody is hit
  const others = sim.peds.filter(p => p !== v && p.state === 'walk' && !p.tough && Math.hypot(p.x - P.x, p.z - P.z) < 35).length;
  sim.pad.shoot = true; sim.step(); sim.pad.shoot = false; run(sim, 0.2);
  check('a shot 20 m away makes people run from it', v.state === 'flee' && v.fear && sim.stats.kos === 0, `${v.state}, ${others + 1} non-tough within 35 m`);
  const w = sim.peds.find(p => p.role === 'route' && p.state === 'walk' && p !== v && !p.tough);
  P.body.setTranslation({ x: w.x + 3, y: 0.2, z: w.z }, true); run(sim, 0.1);
  check('a drawn gun at 3 m makes a person back off', w.state === 'back' || w.state === 'flee', w.state);
}
{ // the shared world: several players, each on their own pad
  const sim = await createSim(RAPIER, { solo: false }); sim.mode = 'human';
  const a = sim.join('a', 'Ann'), b = sim.join('b', 'Bo'), a0 = [a.x, a.z], b0 = [b.x, b.z];
  check('joining twice with one id is one player', sim.join('a') === a && sim.players.length === 2);
  a.pad.mz = 1; run(sim, 2);
  check('each pad moves only its own player', Math.hypot(a.x - a0[0], a.z - a0[1]) > 2 && Math.hypot(b.x - b0[0], b.z - b0[1]) < 0.3, `a ${Math.hypot(a.x - a0[0], a.z - a0[1]).toFixed(1)} m, b ${Math.hypot(b.x - b0[0], b.z - b0[1]).toFixed(1)} m`);
  const mirror = await createSim(RAPIER, { solo: false }), far = (x, y) => Math.max(...x.map((e, i) => Math.hypot(e.x - y[i].x, e.y - y[i].y, e.z - y[i].z)));
  for (const q of sim.players) mirror.join(q.id, q.name, q.slot);
  const full = sim.snapshot(true), t = mirror.apply(full.buffer); mirror.blend(1, 0);
  const off = Math.max(far(sim.players, mirror.players), far(sim.peds, mirror.peds), far(sim.cars, mirror.cars));
  check('a full snapshot puts every player, person and car of a mirror within 2 cm', off < 0.02 && Math.abs(t - sim.time) < 0.001 && mirror.players[0].state === a.state && mirror.peds.every((p, i) => p.state === sim.peds[i].state), `${(off * 100).toFixed(1)} cm, ${full.length} bytes`);
  const still = sim.snapshot(false); run(sim, 1); const moved = sim.snapshot(false);
  check('a delta leaves out who has not changed since the last one sent', still.length < full.length / 4 && moved.length > still.length && moved.length < full.length, `full ${full.length}, nothing moved ${still.length}, 1 s later ${moved.length} bytes`);
  mirror.apply(moved.buffer); mirror.blend(0.5, 0);
  const walker = sim.peds.findIndex((p, i) => Math.hypot(p.x - mirror.peds[i].net[0].x, p.z - mirror.peds[i].net[0].z) > 0.5), w = mirror.peds[walker];
  check('blend(0.5) draws a mover half way between the last two snapshots', walker >= 0 && Math.abs(w.x - (w.net[0].x + w.net[1].x) / 2) < 0.01 && Math.abs(w.z - (w.net[0].z + w.net[1].z) / 2) < 0.01);
  b.guns.add('rocket'); b.weapon = 'rocket'; b.ammo.rocket = 3; b.score = 120;
  const v = sim.peds.find(p => p.state === 'walk'), wi = sim.peds.indexOf(v), same = (q, m) => Math.abs(q.x * m.x + q.y * m.y + q.z * m.z + q.w * m.w);
  a.body.setTranslation({ x: v.x, y: v.y + 0.2, z: v.z - 2.5 }, true); a.weapon = 'pistol'; a.pad.mz = 0;
  until(sim, 4, () => { a.aim = Math.atan2(v.x - a.x, v.z - a.z); a.pad.shoot = true; mirror.apply(sim.snapshot(false).buffer); return v.rag; }); a.pad.shoot = false;
  const fell = v.rag?.rest; run(sim, 0.7);
  mirror.apply(sim.snapshot(false).buffer); mirror.blend(1, 0);
  const mv = mirror.peds[wi], up = { x: 0, y: Math.sin(fell.h / 2), z: 0, w: Math.cos(fell.h / 2) };
  const turned = mv.rag ? Math.max(...v.rag.map((body, i) => 1 - same(body.rotation(), mv.rag[i].rotation()))) : 9, tipped = v.rag ? 1 - same(v.rag[0].rotation(), up) : 0;
  check('a mirror gets the eleven rotations of a ragdoll, its pelvis and where the fall began', tipped > 0.05 && turned < 0.002 && Math.hypot(mv.x - v.x, mv.y - v.y, mv.z - v.z) < 0.02 && Math.hypot(mv.rag.rest.x - fell.x, mv.rag.rest.z - fell.z) < 0.3 && Math.abs(mv.rag.rest.y - fell.y) < 0.05, `pelvis tipped ${tipped.toFixed(2)}, mirror off ${turned.toFixed(4)}, fall began ${Math.hypot(mv.rag?.rest.x - fell.x, mv.rag?.rest.z - fell.z).toFixed(2)} m apart`);
  const mb = mirror.players.find(q => q.slot === b.slot);
  check('a mirror gets the toy kit: weapon, guns, ammo, score', mb.weapon === 'rocket' && mb.guns.has('rocket') && mb.ammo.rocket === 3 && mb.score === 120, `${mb.weapon} ${[...mb.guns]} ${mb.ammo.rocket} ${mb.score}`);
  sim.leave('a'); run(sim, 0.5);
  check('leaving removes the player and the world runs on', sim.players.length === 1 && sim.players[0] === b);
}
{ // bail out: enter at speed dives out (a tumble when fast), the car rolls on driverless; a hard crash spins and tears a part off
  const sim = await createSim(RAPIER); sim.mode = 'human';
  const P = sim.player, c = sim.cars[4], pad = sim.pad, tap = () => { pad.enter = true; sim.step(); pad.enter = false; };
  for (const o of sim.cars) if (o !== c) o.body.setTranslation({ x: 0, y: -50 - sim.cars.indexOf(o) * 5, z: 0 }, true), o.body.setEnabled(false);
  P.body.setTranslation({ x: c.x + 1.6, y: 0.2, z: c.z + 0.2 }, true); sim.step(); tap(); run(sim, 2);
  c.body.setTranslation({ x: sqx(-82), y: c.y, z: sqz(-40) }, true); pad.throttle = 1; run(sim, 3.5); pad.throttle = 0;
  const v0 = c.speed; let bail = null; tap(); for (const e of sim.events) if (e.type === 'bail') bail = e; run(sim, 0.5);
  check('bail out at speed: out, tumbling, car rolls on', v0 > 10 && !P.car && !c.driver && !!P.rag && bail && c.speed > 5, `v ${v0.toFixed(1)} -> car ${c.speed.toFixed(1)} m/s, rag ${!!P.rag}`);
  c.body.setTranslation({ x: sqx(40), y: c.y, z: sqz(-46) }, true); c.body.setRotation({ x: 0, y: 0.38, z: 0, w: 0.925 }, true); c.body.setLinvel({ x: 9, y: 0, z: 22 }, true); c.damage = 0; c.fire = null;
  let part = 0, spin = 0; run(sim, 1.5, () => { for (const e of sim.events) if (e.type === 'part') part++; spin = Math.max(spin, Math.abs(c.body.angvel().y)); });
  check('a hard glancing crash spins the car and tears a part off', part > 0 && spin > 1, `parts ${part}, spin ${spin.toFixed(2)} rad/s`);
}
{ // toys: weapon stands, shotgun, SMG ammo, rocket, sticky bomb on a car, ramp stunt, rocket car, launch pads
  const sim = await createSim(RAPIER); sim.mode = 'human';
  const { stands: STANDS, ramps: RAMPS, pads: PADS } = sim;
  const P = sim.player, pad = sim.pad, tap = (b, n = 1) => { pad[b] = true; run(sim, n / 60); pad[b] = false; sim.step(); };
  const put = (o, x, z) => { o.body.setTranslation({ x, y: groundH(x, z) + 0.05, z }, true); o.body.setLinvel({ x: 0, y: 0, z: 0 }, true); sim.step(); };
  const face = h => { P.aim = P.h = h; };
  const st = STANDS.find(s => s.kind === 'shotgun'); put(P, st.x, st.z); run(sim, 0.2);
  check('stand gives the shotgun with 16 shells and puts it in the hand', P.weapon === 'shotgun' && P.ammo.shotgun === 16 && sim.stands.find(s => s.id === st.id).back > 0, `${P.weapon} ${P.ammo.shotgun}`);
  const v = sim.peds.find(p => p.state === 'walk'); put(P, 0, -20); put(v, 0, -16); v.state = 'idle'; face(0);
  let shots = 0; const hp0 = v.hp; pad.shoot = true; run(sim, 1 / 60, () => { shots += sim.events.filter(e => e.type === 'shot').length; }); pad.shoot = false;
  check('one shotgun blast = 8 pellets, a person at 4 m goes down', shots === 8 && (v.rag || v.hp < hp0 - 60), `pellets ${shots}, hp ${hp0.toFixed(0)} -> ${v.hp.toFixed(0)}`);
  P.guns.add('smg'); P.ammo.smg = 3; pad.pick = 'smg'; sim.step();
  check('wheel pick puts a carried gun in the hand', P.weapon === 'smg');
  face(Math.PI); pad.shoot = true; run(sim, 0.5); pad.shoot = false; pad.pick = ''; sim.step();
  check('an empty SMG is dropped for the pistol', P.weapon === 'pistol' && !P.guns.has('smg'), `${P.weapon}`);
  P.guns.add('rocket'); P.ammo.rocket = 5; pad.pick = 'rocket'; sim.step(); put(P, 0, 30); face(Math.PI);
  const b0 = sim.stats.booms; let at = null; run(sim, 0.3); pad.shoot = true; sim.step(); pad.shoot = false;
  run(sim, 2.6, () => { const e = sim.events.find(e => e.type === 'boom'); if (e) { at = e; return false; } });
  check('rocket flies and goes off on what it meets', sim.stats.booms > b0 && at && P.z - at.z > 3, at ? `boom ${(P.z - at.z).toFixed(1)} m ahead` : 'no boom');
  pad.pick = 'sticky'; sim.step(); P.stickies = 2; P.throwable = 'sticky';
  const c = sim.cars[1]; put(P, c.x, c.z - 3.5); face(0); run(sim, 0.3);
  tap('throw'); run(sim, 1.5);
  const s = sim.stickies[0];
  check('sticky bomb sticks to the car it lands on', s && s.on && s.on.car === c, s ? JSON.stringify(Object.keys(s.on || {})) : 'none');
  put(P, c.x, c.z - 20); tap('det'); run(sim, 0.3);
  check('H sets it off: the car is wrecked', sim.stickies.length === 0 && c.damage > 0.6, `damage ${c.damage.toFixed(2)}`);
  // ramp: the rocket car 30 m before the shoulder kicker on South St, at 20 m/s, flat out
  const rc = sim.cars.find(o => o.toy === 'rocket'); put(P, rc.x + 1.6 * Math.cos(rc.h), rc.z - 1.6 * Math.sin(rc.h)); tap('enter'); run(sim, 1.2);
  check('rocket car can be entered', P.car === rc && P.state === 'driving', P.state);
  const r = RAMPS[2], q = { x: 0, y: Math.sin(r.h / 2), z: 0, w: Math.cos(r.h / 2) }, sx = r.x - Math.sin(r.h) * 30, sz = r.z - Math.cos(r.h) * 30;
  rc.body.setTranslation({ x: sx, y: 0.6, z: sz }, true); rc.body.setRotation(q, true); rc.body.setLinvel({ x: Math.sin(r.h) * 20, y: 0, z: Math.cos(r.h) * 20 }, true); rc.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  let slow = false, top = 0; pad.throttle = 1; run(sim, 5, () => { slow ||= !!P.stunt?.slow; top = Math.max(top, rc.y); }); pad.throttle = 0;
  check('ramp jump scores a stunt and asks for slow motion', sim.stats.stunts >= 1 && P.score > 0 && slow, `stunts ${sim.stats.stunts}, score ${P.score}, top ${top.toFixed(1)} m, slow ${slow}`);
  for (const o of sim.cars) if (o !== rc) o.body.setTranslation({ x: 0, y: -50 - sim.cars.indexOf(o) * 5, z: 0 }, true), o.body.setEnabled(false);   // an empty West Ave
  rc.body.setTranslation({ x: sqx(-84) - 1.9, y: 0.6, z: sqz(30) }, true); rc.body.setRotation({ x: 0, y: 1, z: 0, w: 0 }, true); rc.body.setLinvel({ x: 0, y: 0, z: 0 }, true); rc.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  Object.assign(rc, { fresh: true, damage: 0 }); run(sim, 1.5);   // a teleport is no crash: the ramp landing's dents go too
  const y0 = rc.y; top = 0; tap('punch'); run(sim, 1.5, () => { top = Math.max(top, rc.y); });
  check('punch in the rocket car hops it', top - y0 > 2.5, `+${(top - y0).toFixed(1)} m`);
  rc.body.setLinvel({ x: 0, y: 0, z: -5 }, true); run(sim, 0.3);
  pad.shoot = true; run(sim, 1.2); pad.shoot = false;
  check('fire in the rocket car boosts it', rc.speed > 18, `${(rc.speed * 3.6).toFixed(0)} km/h after 1.2 s`);
  const pd = PADS[0], w = sim.peds.find(p => p.state === 'walk' && !p.rag); put(w, pd.x, pd.z); top = 0; run(sim, 2, () => { top = Math.max(top, w.y); });
  check('launch pad throws a person up as a ragdoll', top > 6, `peak ${top.toFixed(1)} m`);
  P.stickies = 3; P.ammo.rocket = 4; P.weapon = 'rocket'; P.guns.add('rocket'); sim.stands[2].back = 9; rc.boost = 1;
  const dv = new DataView(new ArrayBuffer(512)); let o = 0;
  const wr = { u8: x => dv.setUint8(o++, x), i8: x => dv.setInt8(o++, x), i16: x => { dv.setInt16(o, x, true); o += 2; } };
  sim.toys.write(wr); sim.toys.writePlayer(P, wr); const len = o; o = 0;
  const m = await createSim(RAPIER, { solo: false }), Q = m.join('you');
  const rd = { u8: () => dv.getUint8(o++), i8: () => dv.getInt8(o++), i16: () => { o += 2; return dv.getInt16(o - 2, true); } };
  Q.weapon = 'rocket'; m.toys.read(rd); m.toys.readPlayer(Q, rd);
  check('toys cross the wire: stands, boost, guns, ammo, stickies, score', o === len && m.stands[2].back > 0 && m.stands[1].back === 0 && m.cars[sim.cars.indexOf(rc)].boost > 0 && Q.guns.has('rocket') && Q.ammo.rocket === 4 && Q.stickies === 3 && Math.abs(Q.score - P.score) < 10, `${len} bytes`);
}

{ // special people: cyclists on the roads, dog walkers on a leash, the heavy build; and all of it through the wire
  const sim = await createSim(RAPIER, { solo: false }), mirror = await createSim(RAPIER, { solo: false });
  const P = sim.join('p1'), last = sim.bikes.map(b => [b.x, b.z]), dist = sim.bikes.map(() => 0);
  P.body.setTranslation({ x: 0, y: 0.2, z: 70 }, true);
  let offRoad = 0, slack = 0;
  run(sim, 30, () => {
    sim.bikes.forEach((b, i) => { dist[i] += Math.hypot(b.x - last[i][0], b.z - last[i][1]); last[i] = [b.x, b.z]; offRoad = Math.max(offRoad, roadDist(b.x, b.z)); });
    for (const d of sim.dogs) slack = Math.max(slack, Math.hypot(d.x - d.owner.x, d.z - d.owner.z));
  });
  check('cyclists ride the roads at bike speed', sim.bikes.length === 4 && dist.every(m => m > 90) && offRoad < 1.5 && sim.bikes.every(b => b.rider.state === 'ride'), dist.map(m => m.toFixed(0)).join(' ') + ` m in 30 s, at most ${offRoad.toFixed(2)} m off the road`);
  check('three dogs, each within its leash of its walker', sim.dogs.length === 3 && slack <= 3.25, `max ${slack.toFixed(2)} m`);
  const b = sim.bikes[0], r = b.rider, sh = Math.sin(b.h), ch = Math.cos(b.h);
  P.body.setTranslation({ x: b.x + sh * 11, y: 0.2, z: b.z + ch * 11 }, true);
  let bell = false, slow = 9, gap = 99; run(sim, 3, () => { slow = Math.min(slow, b.v); gap = Math.min(gap, Math.hypot(P.x - b.x, P.z - b.z)); bell ||= sim.events.some(e => e.type === 'bell'); });
  check('a cyclist rides round or stops for someone standing in the way', gap > 0.9 && r.state === 'ride', `closest ${gap.toFixed(1)} m, min ${slow.toFixed(1)} m/s, bell ${bell}`);
  P.body.setTranslation({ x: 0, y: 0.2, z: 70 }, true);
  Object.assign(r, { state: 'stagger', t: 0, push: { x: 0, z: 0 } }); sim.step();   // what a punch does
  check('a hit throws the rider off as a ragdoll and the bike falls', !!r.rag && b.down, `rag ${!!r.rag}, down ${b.down}`);
  run(sim, 1.2); for (const c of sim.cars) c.yieldT = 4;   // the bike has slid to a stop; traffic waits while someone walks at it from the side no car is on
  const free = k => sim.cars.every(c => Math.hypot(c.x - b.x - k * Math.cos(b.h) * 2, c.z - b.z + k * Math.sin(b.h) * 2) > 4), k = free(1) ? 1 : -1, side = [k * Math.cos(b.h), -k * Math.sin(b.h)]; let reach = 9;
  P.body.setTranslation({ x: b.x + side[0] * 2, y: 0.2, z: b.z + side[1] * 2 }, true); P.pad.mx = -side[0]; P.pad.mz = -side[1];
  run(sim, 2.5, () => { reach = Math.min(reach, Math.hypot(P.x - b.x, P.z - b.z)); }); P.pad.mx = P.pad.mz = 0;
  check('a bike lying on the road is in a walker\'s way', reach > 0.5 && reach < 0.8, `stopped ${reach.toFixed(2)} m from its middle`);
  P.body.setTranslation({ x: 0, y: 0.2, z: 70 }, true);
  run(sim, 20, () => { if (!r.rag) sim.knock(r, 0, 0, 0); }); mirror.apply(sim.snapshot(true).buffer);
  check('left lying for 20 s, the bike is off the road, on a mirror too', b.gone && !b.body.isEnabled() && mirror.bikes[0].gone, `gone ${b.gone}, mirror ${mirror.bikes[0].gone}`);
  const back = until(sim, 60, () => r.state === 'ride');
  check('back on their feet, the rider walks to where it lay and rides on', r.state === 'ride' && !b.down && !b.gone, `${back.toFixed(1)} s`);
  const d = sim.dogs[0], o = d.owner;
  P.body.setTranslation({ x: d.x + 12, y: 0.2, z: d.z }, true); P.weapon = 'pistol'; P.aim = Math.PI / 2; P.pad.shoot = true;   // a shot fired 12 m off, away from everyone
  let barked = false, fled = false; run(sim, 3, () => { barked ||= sim.events.some(e => e.type === 'bark' && e.dog === d.id); fled ||= barked && d.act === 'flee'; });
  P.pad.shoot = false;
  check('gunfire near a dog: it barks, then runs from it', fled, d.act);
  sim.knock(o, 0, 0, 0); let guard = false; run(sim, 1, () => { guard ||= !d.leash && d.act === 'guard'; });
  check('its walker goes down: the dog is let go and stays by them', guard, `${d.act} leash ${d.leash}`);
  P.body.setTranslation({ x: d.x + 1.5, y: 0.2, z: d.z }, true); P.pad.mx = -1; let near = 9; run(sim, 2, () => { near = Math.min(near, Math.hypot(P.x - d.x, P.z - d.z)); }); P.pad.mx = 0;
  check('nobody walks through a dog', near > 0.4, `closest ${near.toFixed(2)} m`);
  mirror.apply(sim.snapshot(true).buffer); mirror.blend(1, 0);
  const off = Math.max(...sim.bikes.map((b, i) => Math.hypot(b.x - mirror.bikes[i].x, b.z - mirror.bikes[i].z)), ...sim.dogs.map((d, i) => Math.hypot(d.x - mirror.dogs[i].x, d.z - mirror.dogs[i].z)));
  const size = sim.snapshot(true).length - (() => { const s = sim.bikes.splice(0), t = sim.dogs.splice(0), n = sim.snapshot(true).length; sim.bikes.push(...s); sim.dogs.push(...t); return n; })();
  check('a mirror gets every bike and dog within 1 cm, with state', off < 0.01 && mirror.bikes.every((m, i) => m.down === sim.bikes[i].down) && mirror.dogs.every((m, i) => m.act === sim.dogs[i].act && m.leash === sim.dogs[i].leash), `${(off * 100).toFixed(2)} cm, ${size} bytes for 4 bikes + 3 dogs`);
  check('heavy people among the crowd, none on a bike', sim.peds.some(p => p.heavy) && sim.bikes.every(b => !b.rider.heavy));
}
{ // a car against a dog and a lying bike: pushed ahead or aside, never driven through
  const sim = await createSim(RAPIER), car = sim.cars.find(c => !c.driver && !c.brain && !c.T.kind), d = sim.dogs[0], b = sim.bikes[0];
  for (const c of sim.cars) if (c !== car) { c.body.setEnabled(false); c.body.setTranslation({ x: 0, y: -50, z: 0 }, true); }
  const ram = o => {   // the car comes up the middle road at 6 m/s from 6 m behind o; how deep o's middle gets into its footprint
    car.body.setTranslation({ x: o.x, y: car.y, z: o.z - 6 }, true); car.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    let deep = -9; const z0 = o.z;
    run(sim, 2, () => { const v = car.body.linvel(); car.body.setLinvel({ x: 0, y: v.y, z: 6 }, true); deep = Math.max(deep, Math.min(car.T.hx - Math.abs(o.x - car.x), car.T.hz - Math.abs(o.z - car.z))); });
    return [deep, Math.hypot(o.x - 1.9, o.z - z0)];
  };
  Object.assign(b.rider, { state: 'stagger', t: 0, push: { x: 0, z: 0 } }); run(sim, 1.5); Object.assign(b, { x: 1.9, z: -30, v: 0 });
  const [inBike, slid] = ram(b);
  check('a car pushes a lying bike along instead of driving through it', b.down && inBike < 0 && slid > 3, `deepest ${inBike.toFixed(2)} m, pushed ${slid.toFixed(1)} m`);
  Object.assign(d, { x: 2.2, z: -30, leash: false, act: 'sniff', t: 0 });   // nose down in the lane, 0.3 m right of the car's middle
  sim.events.length = 0; const [inDog, ran] = ram(d), yelp = d.act === 'flee' && Math.abs(d.x - car.x) > car.T.hx;
  check('a car does not pass through a dog: it is bumped aside and bolts', inDog < 0 && yelp, `deepest ${inDog.toFixed(2)} m, moved ${ran.toFixed(1)} m, ${d.act}`);
  const walled = { x: sim.map.buildings[0].x + sim.map.buildings[0].w / 2 + 0.2, z: sim.map.buildings[0].z }, at = { ...walled };
  car.body.setTranslation({ x: at.x + car.T.hx, y: car.y, z: at.z }, true); Object.assign(d, { ...at, leash: false, act: 'guard', t: 0 }); sim.step();
  check('a dog between a car and a wall is not pushed into the building', !(Math.abs(d.x - sim.map.buildings[0].x) < sim.map.buildings[0].w / 2 && Math.abs(d.z - sim.map.buildings[0].z) < sim.map.buildings[0].d / 2), `${(d.x - at.x).toFixed(2)} m`);
}
{ // your own character is walked by the page at once (sim.predict) and settles on what the server says, 4 ticks of line each way
  const sim = await createSim(RAPIER, { solo: false }), mirror = await createSim(RAPIER, { solo: false }), LAG = 4;
  const P = sim.join('p1'), M = mirror.player = mirror.join('p1', 'p1', P.slot), pad = { ...P.pad }, up = [], down = [];
  let sent = '', n = 0, i = 0, lead = 0, jerk = 0, first = -1;
  const frame = () => {
    const was = [M.x, M.z], key = JSON.stringify(pad);
    if (key !== sent) { sent = key; up.push({ at: i + LAG, pad: { ...pad }, n }); }
    n = mirror.predict(pad);
    while (up[0]?.at <= i) { const m = up.shift(); Object.assign(P.pad, m.pad); P.tick = m.n; }
    sim.step();
    if (i % 2 === 0) down.push({ at: i + LAG, buf: sim.snapshot(i % 60 === 0).buffer });
    while (down[0]?.at <= i) mirror.apply(down.shift().buf);
    mirror.blend(1, 1 / 60); i++;
    lead = Math.max(lead, Math.hypot(M.x - P.x, M.z - P.z)); jerk = Math.max(jerk, Math.hypot(M.x - was[0], M.z - was[1]));
  };
  const go = (secs, each) => { for (let k = 0; k < secs * 60; k++) { frame(); each?.(); } }, apart = () => Math.hypot(M.x - P.x, M.z - P.z);
  P.body.setTranslation({ x: 0, y: 0.2, z: 70 }, true); go(1);
  const x0 = M.x, z0 = M.z, t0 = i; pad.mz = 1; jerk = lead = 0;
  go(2, () => { if (first < 0 && Math.hypot(M.x - x0, M.z - z0) > 0.005) first = i - t0; });
  const walked = Math.hypot(M.x - x0, M.z - z0);
  check('a key moves your own character on the same tick, at walking pace, never far ahead of the server', first === 1 && Math.abs(walked - 4.6) < 0.3 && lead < 0.5 && jerk < 2.3 / 60 * 1.6, `first move on tick ${first}, ${walked.toFixed(2)} m in 2 s, at most ${lead.toFixed(2)} m ahead, biggest step ${(jerk * 100).toFixed(1)} cm`);
  const tick = [M.x, M.z]; mirror.blend(1, 0, 0.5); const half = Math.hypot(M.x - tick[0], M.z - tick[1]); mirror.blend(1, 0);
  check('between two ticks it is drawn part of the way', Math.abs(half - 2.3 / 120) < 0.002, `${(half * 100).toFixed(2)} cm back at half a tick`);
  pad.mz = 0; go(1.5);
  check('standing again, the page and the server agree', apart() < 0.03, `${(apart() * 100).toFixed(1)} cm apart`);
  const b = sim.map.buildings.reduce((a, c) => Math.hypot(c.x - P.x, c.z - P.z) < Math.hypot(a.x - P.x, a.z - P.z) ? c : a);
  P.body.setTranslation({ x: b.x, y: 0.2, z: b.z + b.d / 2 + 2 }, true); go(1); pad.mz = -1; pad.run = true; go(3);
  check('a wall stops the walked-ahead character where it stops the real one', M.z > b.z + b.d / 2 + 0.2 && apart() < 0.1, `${(M.z - b.z - b.d / 2).toFixed(2)} m from the wall, ${(apart() * 100).toFixed(1)} cm apart`);
  pad.mz = 0; pad.run = false; go(1);
  P.body.setTranslation({ x: P.x + 1, y: P.y, z: P.z }, true); jerk = 0; go(0.25); const mid = apart(); go(1.5);
  check('a shove the page did not see is paid back over a few snapshots, not in one jump', jerk < 0.2 && mid > 0.02 && apart() < 0.03, `biggest step ${(jerk * 100).toFixed(1)} cm, ${(mid * 100).toFixed(0)} cm left after 0.25 s, ${(apart() * 100).toFixed(1)} cm at the end`);
  P.body.setTranslation({ x: P.x + 12, y: P.y, z: P.z }, true); go(0.5);
  check('metres away (a respawn): there at once', apart() < 0.05, `${(apart() * 100).toFixed(1)} cm apart`);
  sim.knock(P, 3, 0, 0); go(2.5); const lying = apart(); go(6);
  check('knocked down it lies where the server has it, and walks on from there', lying < 0.05 && P.state === 'idle' && apart() < 0.05, `${(lying * 100).toFixed(1)} cm while down, ${P.state}, ${(apart() * 100).toFixed(1)} cm after`);
  const car = sim.cars.find(c => !c.driver && c.kind === 'car' && c.damage < 0.5);
  P.body.setTranslation({ x: car.x + Math.cos(car.h) * 2, y: car.y, z: car.z - Math.sin(car.h) * 2 }, true); go(0.5); jerk = 0;
  let real = 0, at = [P.x, P.z]; const ride = secs => go(secs, () => { real = Math.max(real, Math.hypot(P.x - at[0], P.z - at[1])); at = [P.x, P.z]; });   // the server's own biggest step: the seat and the door are jumps there too
  pad.enter = true; ride(0.2); pad.enter = false; ride(3); const sat = P.state; pad.throttle = 1; ride(2); pad.throttle = 0; pad.enter = true; ride(0.2); pad.enter = false; ride(4);
  check('into a car, a drive and out again: no jump the server did not make, and the page and the server agree after', sat === 'driving' && P.state === 'idle' && jerk < real + 0.15 && apart() < 0.05, `${sat}, then ${P.state}, biggest step ${(jerk * 100).toFixed(0)} cm (the server's ${(real * 100).toFixed(0)} cm), ${(apart() * 100).toFixed(1)} cm apart`);
}
{ // a knockout pays whoever did it, and nobody when nobody did (a traffic wreck that blows up beside you)
  const sim = await createSim(RAPIER, { solo: false }), P = sim.join('p1'), walkers = sim.peds.filter(p => p.state === 'walk'), a = walkers[0];
  const o = walkers.reduce((f, p) => Math.hypot(p.x - a.x, p.z - a.z) > Math.hypot(f.x - a.x, f.z - a.z) ? p : f), cash = P.cash, kos = sim.stats.kos, loot = o.wallet;
  a.hp = 1; sim.explode(a.x + 1, a.y, a.z, 7); sim.step();
  check('a blast nobody set off: its knockout is nobody\'s', P.cash === cash && sim.stats.kos === kos && a.hp <= 0, `cash ${P.cash - cash}, kos ${sim.stats.kos - kos}`);
  o.hp = 1; sim.explode(o.x + 1, o.y, o.z, 7, P); sim.step();
  check('a player\'s blast: the knockout and the wallet are theirs', loot > 0 && P.cash === cash + loot && sim.stats.kos === kos + 1, `cash ${P.cash - cash} of ${loot}, kos ${sim.stats.kos - kos}`);
}
process.exit(failed ? 1 : 0);
