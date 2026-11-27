// The wanted system and the police without a browser: nice -n 15 node test/police.test.mjs. One line per check; exit 1 on any failure.
import RAPIER from '../static/vendor/rapier.es.js';
import { createSim, PLACES, sqx, sqz } from '../static/sim.js';
import { STARS } from '../static/police.js';

await RAPIER.init();
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${detail}`); if (!ok) failed++; };
const run = (sim, secs, each) => { for (let i = 0; i < secs * 60; i++) { sim.step(); if (each && each(i) === false) return i / 60; } return secs; };
const onDuty = sim => sim.cops.filter(p => p.state !== 'off');

{ // an unseen crime does nothing; a shooting is phoned in by a witness who ran; the police come
  const sim = await createSim(RAPIER), P = sim.player, n0 = [sim.peds.length, sim.cars.length];
  check('pool parked: no cop on duty at start', onDuty(sim).length === 0 && sim.cars.filter(c => c.police).every(c => c.off));
  sim.crime(P, 'assault', 0, 400); run(sim, 4);
  check('unwitnessed crime: no stars', !P.wanted?.stars, `heat ${P.wanted?.heat}`);
  const by = sim.peds.filter(p => !p.cop && p.state !== 'driving').sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z))[0];
  P.body.setTranslation({ x: by.x + 6, y: 0.2, z: by.z }, true); sim.step(); P.aim = Math.atan2(by.x - P.x, by.z - P.z);
  sim.pad.shoot = true; run(sim, 1); sim.pad.shoot = false;
  const t = run(sim, 40, () => !P.wanted?.stars);
  check('a witness phones it in: 1 star', P.wanted?.stars === 1, `after ${t.toFixed(1)} s, heat ${P.wanted?.heat}`);
  run(sim, 1);
  check('1 star sends 2 cops on foot', onDuty(sim).length === 2 && onDuty(sim).every(p => p.owner === P && !p.unitCar), onDuty(sim).map(p => p.state).join(','));
  check('the pool never changes the head count', sim.peds.length === n0[0] && sim.cars.length === n0[1]);
  const cop = onDuty(sim)[0], d0 = Math.hypot(cop.x - P.x, cop.z - P.z);
  run(sim, 6);
  check('cops close in', Math.hypot(cop.x - P.x, cop.z - P.z) < d0 - 10, `${d0.toFixed(0)} -> ${Math.hypot(cop.x - P.x, cop.z - P.z).toFixed(0)} m`);
}
{ // stars escalate with heat: 3 stars = cars + a roadblock with spikes while driving; 4 = helicopter; 5 = armored
  const sim = await createSim(RAPIER), P = sim.player, c = sim.cars[4];
  P.body.setTranslation({ x: c.x + 1.6, y: 0.2, z: c.z + 0.2 }, true); sim.step(); sim.pad.enter = true; sim.step(); sim.pad.enter = false; run(sim, 1.5);
  sim.report(P, 'cop_ko'); sim.report(P, 'explosion');
  check('heat 104 = 3 stars', P.wanted.stars === 3, `heat ${P.wanted.heat} stars ${P.wanted.stars}`);
  c.body.setTranslation({ x: sqx(-84), y: c.y, z: sqz(-40) }, true); c.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);   // north-south avenue, facing south
  sim.pad.throttle = 1; run(sim, 2.5);
  const cars = sim.cars.filter(o => o.police && !o.off);
  check('3 stars: 2 patrol cars + a roadblock car out', cars.length === 3 && cars.filter(o => o.blockOf).length === 1, cars.map(o => o.id + (o.blockOf ? '(block)' : '')).join(' '));
  check('roadblock lays a spike strip', sim.spikes.length === 1, JSON.stringify(sim.spikes.map(s => [Math.round(s.x), Math.round(s.z)])));
  const s = sim.spikes[0]; c.body.setTranslation({ x: s.x, y: c.y, z: s.z }, true); run(sim, 0.1);
  check('crossing the spikes shreds the tyres', c.flat === true);
  sim.pad.throttle = 0; sim.pad.brake = 1;
  sim.report(P, 'cop_ko'); run(sim, 1);
  check('4 stars: a helicopter', P.wanted.stars === 4 && sim.helis.some(h => h.on && h.owner === P));
  run(sim, 2.1); sim.report(P, 'cop_ko'); sim.report(P, 'explosion'); run(sim, 1);
  check('5 stars: armored cars', P.wanted.stars === 5 && sim.cars.some(o => o.police === 'armored' && !o.off), `stars ${P.wanted.stars}`);
  check('armored cops carry rifles and more hp', sim.cops.filter(p => p.armored && p.state !== 'off').every(p => p.weapon === 'rifle' && p.hp > 150));
}
{ // escape: out of sight the cooldown runs out and the stars go; the units go back to the pool
  const sim = await createSim(RAPIER), P = sim.player;
  sim.report(P, 'wound');
  P.body.setTranslation({ x: sqx(84), y: 0.1, z: sqz(40) }, true);   // far from the search centre, behind buildings
  sim.step(); const w = P.wanted;
  let t = run(sim, 25, () => !!w.stars);
  check('unseen outside the circle: stars gone', !w.stars, `after ${t.toFixed(1)} s, seen ${w.seen}`);
  t = run(sim, 60, () => onDuty(sim).length > 0);
  check('units return to the pool', onDuty(sim).length === 0, `after ${t.toFixed(1)} s`);
}
{ // the paint shop: a respray of an unwatched car clears the stars; knocked out while wanted = busted
  const sim = await createSim(RAPIER), P = sim.player, c = sim.cars[4], [x, z] = PLACES.find(p => p.name === 'paint_shop').road, ps = { x, z };
  P.body.setTranslation({ x: c.x + 1.6, y: 0.2, z: c.z + 0.2 }, true); sim.step(); sim.pad.enter = true; sim.step(); sim.pad.enter = false; run(sim, 1.5);
  sim.report(P, 'ko'); sim.report(P, 'carjack');
  const color = c.color; c.body.setTranslation({ x: ps.x, y: c.y, z: ps.z }, true); c.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  run(sim, 1.2);
  check('paint shop: stars cleared, new colour', !P.wanted.stars && c.color !== color, `${color} -> ${c.color}`);
  sim.pad.enter = true; sim.step(); sim.pad.enter = false; run(sim, 2.5); sim.report(P, 'wound');
  const stars = P.wanted.stars, b = sim.barrels.find(o => !o.gone);
  b.body.setTranslation({ x: P.x + 1, y: P.y + 0.5, z: P.z }, true); b.fuse = 0; run(sim, 0.5);
  check('knocked out while wanted: busted', stars === 1 && P.state === 'down' && !P.wanted.stars, `${stars} star(s), ${P.state}, hp ${Math.round(P.hp)}`);
}
{ // multiplayer: wanted is per player, units go after their own player
  const sim = await createSim(RAPIER, { solo: false }), A = sim.join('a'), B = sim.join('b');
  sim.report(A, 'wound'); run(sim, 1);
  check('per player: A wanted, B not', A.wanted.stars === 1 && !B.wanted?.stars && onDuty(sim).every(p => p.owner === A));
  const snap = sim.snapshot(true), m = await createSim(RAPIER, { solo: false }); m.join('a'); m.join('b'); m.players.forEach((p, i) => { p.slot = sim.players[i].slot; }); m.apply(snap.buffer);
  check('mirror reads the wanted rows', m.players[0].wanted.stars === 1 && !m.players[1].wanted.stars);
  sim.leave('a'); run(sim, 1);
  check('leaving player: units stand down', onDuty(sim).every(p => p.leaving || p.state === 'off'));
  const C = sim.join('c'); m.leave('a'); m.join('c', 'c', C.slot); sim.report(C, 'wound'); run(sim, 1); m.apply(sim.snapshot(true).buffer); m.blend(1, 0);   // C is not the first in the list: its row once ate a byte per player looked at
  const off = Math.hypot(m.bikes[0].x - sim.bikes[0].x, m.bikes[0].z - sim.bikes[0].z);
  check('mirror reads a wanted player who is not the first, and all that follows the row', m.players[1].wanted.stars === 1 && off < 0.01, `${m.players[1].wanted.stars} star(s), bike ${off.toFixed(2)} m off`);
}
console.log(failed ? `${failed} FAILED` : 'all ok', `(stars at ${STARS.join('/')})`);
process.exit(failed ? 1 : 0);
