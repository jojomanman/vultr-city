/* Wanted level and the police, one wanted level per player (Jonas 18:30: "you cause chaos, the world escalates, you
   escape"). A crime that a cop sees or a witness phones in raises the player's heat, heat sets the stars, and the stars decide what the
   city sends: cops on foot (1), a patrol car (2), a second car and a roadblock with a spike strip (3), a helicopter
   (4), armored cars (5). Escape: while no cop and no helicopter sees you, the cooldown runs, slowly inside the search
   circle around where they last saw you and fast outside it; at zero the stars are gone. A paint shop respray of a
   car nobody is watching ends it at once. Knocked out while wanted = busted.
   Every unit comes from a pool made once and parked under the map, so the snapshot's arrays never change length
   (the multiplayer mirror reads them by index) and a quiet city costs no extra bodies. Cops are steering NPCs, not
   models: the model budget is for the player AI. The interface the rest of the sim uses: fields/vultr-drift.md. */
import { NODES, EDGES, PLACES, ROAD_HW } from './sim.js';

export const CRIMES = { assault: 6, theft: 10, shooting: 8, wound: 14, ko: 20, carjack: 24, runover: 26, explosion: 34, cop_hit: 40, cop_ko: 70 };   // heat per crime
export const STARS = [6, 40, 90, 160, 260];   // heat at which star 1..5 starts: any crime the police see is one star
const SENDS = [[0, 0, 0, 0, 0], [2, 0, 0, 0, 0], [2, 1, 0, 0, 0], [2, 2, 0, 0, 1], [2, 2, 0, 1, 1], [2, 2, 2, 1, 1]];   // per star: foot cops, patrol cars, armored cars, helicopters, roadblocks
const DT = 1 / 60, SIGHT = 45, HELI_SIGHT = 40, REPEAT = 2;
const DEPOT = { x: 0, z: -300 };   // under the map, inside the wire's int16 cm range, out of every gun's and camera's reach
const PAINTS = ['red', 'white', 'black', 'silver', 'blue', 'yellow', 'green', 'orange', 'teal', 'purple'];
const hyp = Math.hypot, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

export function addPolice(sim, k) {
  const { rnd, say, makePed, makeCar, move, halt, face, fire, startStrike, seat, unseat, unrag, place, clearLine, local, applyControls, pedBrain } = k;
  const PAINT = PLACES.find(p => p.name === 'paint_shop');
  const WPS = [];   // road points every 12 m: where units appear, roadblocks stand and cops route through
  for (const [a, b] of EDGES) {
    const [ax, az] = NODES[a], [bx, bz] = NODES[b], L = hyp(bx - ax, bz - az);
    for (let s = 0; s <= L; s += 12) WPS.push({ x: ax + (bx - ax) * s / L, z: az + (bz - az) * s / L, h: Math.atan2(bx - ax, bz - az) });
  }

  // ---- the pool ----------------------------------------------------------------------------------------------
  sim.cops = Array.from({ length: 14 }, (_, i) => {
    const p = makePed(DEPOT.x + i, DEPOT.z, false);
    Object.assign(p, { id: 'cop' + (i + 1), cop: true, home: 'fight', role: 'cop', wallet: 0 });
    sim.peds.push(p); return p;
  });
  const fleet = ['sedan', 'sedan', 'sedan', 'sedan', 'suv', 'suv'].map((type, i) => {
    const c = makeCar(type, DEPOT.x + i * 6, DEPOT.z + 20, 0, i < 4 ? 'white' : 'black');
    c.police = i < 4 ? 'patrol' : 'armored'; c.armor = i < 4 ? 1 : 0.3; return c;
  });
  sim.helis = [1, 2].map(i => ({ id: 'heli' + i, on: false, x: DEPOT.x, y: 60, z: DEPOT.z, h: 0, vx: 0, vz: 0, lx: 0, lz: 0, owner: null, gunCd: 0, slot: i }));
  sim.spikes = [];
  function park(u) {
    if (u.T) {   // a car
      if (u.driver?.cop) park(u.driver);
      if (u.driver) return;   // a player took it: theirs until they leave it
      place(u, DEPOT.x, DEPOT.z + 20, 0); u.body.setEnabled(false);
      Object.assign(u, { off: true, owner: null, leaving: false, blockOf: null, damage: 0, fire: null, blown: false, dents: [], flat: false, gen: u.gen + 1 });
      return;
    }
    if (u.state === 'driving') unseat(u, u.car);
    if (u.rag) unrag(u);
    u.body.setTranslation({ x: DEPOT.x, y: -60, z: DEPOT.z }, true); u.body.setEnabled(false);
    Object.assign(u, { state: 'off', owner: null, leaving: false, block: null, unitCar: null, x: DEPOT.x, z: DEPOT.z, hp: 100, v: 0, mood: null, strike: null });
  }
  for (const p of sim.cops) park(p);
  for (const c of fleet) park(c);
  const spawnAt = (P, lo, hi) => {   // a road point lo..hi m from the player, out of their sight when there is one
    const ok = WPS.filter(w => { const d = hyp(w.x - P.x, w.z - P.z); return d > lo && d < hi; });
    const hidden = ok.filter(w => !clearLine(w.x, w.z, P.x, P.z));
    const pool = hidden.length ? hidden : ok.length ? ok : WPS;
    return pool[Math.floor(rnd() * pool.length)];
  };
  function sendCop(P, w, armored) {
    const p = sim.cops.find(q => q.state === 'off');
    if (!p) return null;
    p.body.setEnabled(true); p.body.setTranslation({ x: w.x, y: 0.1, z: w.z }, true);
    Object.assign(p, { x: w.x, z: w.z, owner: P, state: 'fight', t: 0, cd: 0, gunCd: 1, hp: armored ? 220 : 100, weapon: armored ? 'rifle' : 'pistol', armored, sx: 0, sz: 0, searchT: 0, route: null });
    return p;
  }
  function sendCar(P, kind, w) {
    const c = fleet.find(o => o.off && o.police === kind), p = c && sendCop(P, w, kind === 'armored');
    if (!p) return null;
    c.body.setEnabled(true);
    const toward = Math.cos(wrap(Math.atan2(P.x - w.x, P.z - w.z) - w.h)) > 0 ? w.h : w.h + Math.PI;
    place(c, w.x, w.z, toward);
    Object.assign(c, { off: false, owner: P, leaving: false, mem: {}, slot: fleet.filter(o => o.owner === P).length });
    seat(p, c); p.unitCar = c;
    return c;
  }
  function roadblock(P) {   // a patrol car across the road ~60 m ahead of the player's car, a cop beside it, spikes before it
    const c = P.car, ahead = WPS.map(w => ({ w, l: local(c, w.x, w.z) })).filter(e => e.l[1] > 45 && e.l[1] < 85 && Math.abs(e.l[0]) < 10).sort((a, b) => Math.abs(a.l[1] - 60) - Math.abs(b.l[1] - 60))[0];
    const car = ahead && fleet.find(o => o.off && o.police === 'patrol'), p = car && sendCop(P, ahead.w, false);
    if (!p) return false;
    const w = ahead.w, back = Math.cos(wrap(Math.atan2(P.x - w.x, P.z - w.z) - w.h)) > 0 ? 1 : -1, sh = Math.sin(w.h), ch = Math.cos(w.h);
    car.body.setEnabled(true); place(car, w.x, w.z, w.h + Math.PI / 2);
    Object.assign(car, { off: false, owner: P, leaving: false, mem: {}, slot: 0, blockOf: P, until: sim.time + 25 });
    p.body.setTranslation({ x: w.x - sh * back * 3, y: 0.1, z: w.z - ch * back * 3 }, true); p.block = { x: w.x - sh * back * 3, z: w.z - ch * back * 3 }; p.unitCar = car;
    sim.spikes.push({ x: w.x + sh * back * 9, z: w.z + ch * back * 9, h: w.h, until: sim.time + 30 });
    say('roadblock ahead'); return true;
  }

  // ---- wanted ------------------------------------------------------------------------------------------------
  const W = P => P.wanted || (P.wanted = { heat: 0, stars: 0, seen: false, x: P.x, z: P.z, r: 0, cool: 0, last: {}, blockT: 0 });
  const onDuty = p => p.state !== 'off' && !p.rag && p.hp > 0;
  const watched = (x, z) => sim.cops.some(p => onDuty(p) && hyp(p.x - x, p.z - z) < SIGHT && clearLine(p.x, p.z, x, z)) || sim.helis.some(h => h.on && hyp(h.x - x, h.z - z) < HELI_SIGHT);
  const coolFull = s => 6 + s * 3;
  /* A crime by player P at x, z. The police know at once if a cop or a helicopter sees the spot; otherwise it waits
     as the player's worst crime of the last 30 s until a witness phones it in (the 'cops_called' event of a caller
     who ran to safety, sim.js pedBrain), or is forgotten. */
  sim.crime = (P, kind, x = P?.x, z = P?.z) => {
    if (!P?.isPlayer || !(kind in CRIMES)) return;
    if (watched(x, z)) return sim.report(P, kind, x, z);
    const w = W(P), old = w.pending;
    if (!old || sim.time - old.t > 30 || CRIMES[kind] >= CRIMES[old.kind]) w.pending = { kind, x, z, t: sim.time };
  };
  /* The police are told: heat goes up (one crime of a kind per 2 s, so a rifle burst is one shooting), the search
     centres on the spot, the cooldown restarts. Witness code in the rest of the city calls this directly. */
  sim.report = (P, kind, x = P.x, z = P.z) => {
    const w = W(P);
    if (!(kind in CRIMES) || sim.time - (w.last[kind] ?? -99) < REPEAT) return;
    w.last[kind] = sim.time; w.heat += CRIMES[kind]; w.x = x; w.z = z;
    const s = STARS.filter(h => w.heat >= h).length;
    if (s > w.stars) { w.stars = s; w.r = 30 + 12 * s; sim.events.push({ type: 'wanted', id: P.id, stars: s }); say(`${P.id === 'you' ? 'you are' : P.id + ' is'} wanted: ${s} star${s > 1 ? 's' : ''}`); }
    if (w.stars) w.cool = coolFull(w.stars);
  };
  function clear(P, why) {
    const w = W(P);
    if (!w.stars) return;
    Object.assign(w, { heat: 0, stars: 0, cool: 0, seen: false, pending: null });
    sim.events.push({ type: 'wanted', id: P.id, stars: 0, why });
    say(why === 'busted' ? `${P.id === 'you' ? 'you were' : P.id + ' was'} busted` : `${P.id === 'you' ? 'you' : P.id} lost the police (${why})`);
  }
  function dispatch(P, w) {
    const [foot, cars, armored, helis, blocks] = SENDS[w.stars];
    if (sim.cops.filter(p => p.owner === P && p.state !== 'off' && !p.unitCar).length < foot) sendCop(P, spawnAt(P, 30, 55), false);
    if (fleet.filter(c => c.owner === P && !c.off && c.police === 'patrol' && !c.blockOf).length < cars) sendCar(P, 'patrol', spawnAt(P, 60, 95));
    if (fleet.filter(c => c.owner === P && !c.off && c.police === 'armored').length < armored) sendCar(P, 'armored', spawnAt(P, 60, 95));
    if (sim.helis.filter(h => h.owner === P && h.on).length < helis) {
      const h = sim.helis.find(q => !q.on);
      if (h) Object.assign(h, { on: true, owner: P, leaving: false, x: P.x + 90, y: 45, z: P.z, vx: 0, vz: 0, lx: P.x, lz: P.z, gunCd: 2, until: 0 });
    }
    if (blocks && P.state === 'driving' && sim.time > w.blockT && Math.abs(P.car.speed) > 6 && roadblock(P)) w.blockT = sim.time + 20;
  }

  // ---- the units ---------------------------------------------------------------------------------------------
  /* Straight at the goal when nothing is in between, else via the road point seen from here that is closest to it
     overall (re-chosen every 0.6 s): one hop of visibility routing, enough on a grid of streets. */
  function toward(o, gx, gz) {
    if (clearLine(o.x, o.z, gx, gz)) return { x: gx, z: gz };
    if (o.route && sim.time < o.routeT && hyp(o.route.x - o.x, o.route.z - o.z) > 3) return o.route;
    let best = null, cost = 1e9;
    for (const w of WPS) {
      const d = hyp(w.x - o.x, w.z - o.z), c = d + hyp(gx - w.x, gz - w.z);
      if (d > 3 && c < cost && clearLine(o.x, o.z, w.x, w.z)) { cost = c; best = w; }
    }
    o.route = best || { x: gx, z: gz }; o.routeT = sim.time + 0.6;
    return o.route;
  }
  const nearest = o => sim.players.reduce((b, q) => hyp(q.x - o.x, q.z - o.z) < hyp(b.x - o.x, b.z - o.z) ? q : b, DEPOT);
  const wantedBy = u => { const P = u.owner, w = P?.wanted; return P && w?.stars && !u.leaving && sim.players.includes(P) ? P : null; };
  function shoot(p, P) {
    const a = p.aim = Math.atan2(P.x - p.x, P.z - p.z) + (rnd() - 0.5) * (p.armored ? 0.12 : 0.24), c = P.state === 'driving' ? P.car : null; p.h = a;
    fire(p); p.gunCd = p.armored ? 0.35 + rnd() * 0.3 : 0.9 + rnd() * 0.7;
    /* A ray only hits people. A round damages the car a player drives when its own line crosses that car with nothing in between: no dice. */
    if (c && Math.abs((c.x - p.x) * Math.cos(a) - (c.z - p.z) * Math.sin(a)) < c.T.hx && hyp(c.x - p.x, c.z - p.z) < 30 && clearLine(p.x, p.z, c.x, c.z)) c.damage = Math.min(1, c.damage + 0.03 * (c.armor || 1));
  }
  /* A cop on foot: chases the player while seen (punches at 1 star, shoots from 2), searches around the last sighting
     when not, gets back into the unit's car when the player drives off, holds the roadblock until the player is by. */
  k.copBrain = p => {
    if (p.state === 'off') return;
    if (p.rag || p.state === 'stagger' || p.state === 'getup') { if (p.hp > 0) p.mood = null; return pedBrain(p); }
    p.t += DT; p.cd -= DT; p.gunCd -= DT; p.mood = null; p.state = 'fight';
    const P = wantedBy(p);
    if (!P) { p.leaving = true; const n = nearest(p), r = toward(p, 2 * p.x - n.x, 2 * p.z - n.z); move(p, r.x, r.z, 2.3); p.v = 2.3; return; }   // walk away from the nearest player
    const w = P.wanted, d = hyp(P.x - p.x, P.z - p.z), see = p.sees, driving = P.state === 'driving', c = p.unitCar;
    const range = p.weapon === 'rifle' ? 38 : 20;
    if (see && w.stars >= 2 && d < range) { halt(p); p.v = 0; if (p.gunCd <= 0) shoot(p, P); return; }
    if (p.block) {   // hold the line until the player is past or out of the car
      if (driving && d < 90) { halt(p); face(p, P.x, P.z); p.v = 0; return; }
      p.block = null;
    }
    if (c && !c.driver && !c.off && driving && hyp(c.x - p.x, c.z - p.z) < 2.6 && Math.abs(c.speed) < 2) { seat(p, c); return; }
    if (see && d < 1.3 && !driving) { halt(p); face(p, P.x, P.z); p.v = 0; startStrike(p, 'punch'); return; }
    let g = P;
    if (c && !c.driver && !c.off && driving) g = c;   // back to the car
    else if (!see) {
      if (sim.time > p.searchT || hyp(w.x + p.sx - p.x, w.z + p.sz - p.z) < 2) { const a = rnd() * 6.28, r = rnd() * w.r * 0.6; p.sx = Math.sin(a) * r; p.sz = Math.cos(a) * r; p.searchT = sim.time + 5; }
      g = { x: w.x + p.sx, z: w.z + p.sz };
    }
    const r = toward(p, g.x, g.z), v = see || d > 25 ? 5 : 2.6;
    move(p, r.x, r.z, v); p.v = v;
  };
  /* A police car: full throttle at where the player's car will be in 0.7 s; the second car of a unit aims 9 m past
     its nose and to one side, which is what boxes a car in; contact is ramming. On foot it pulls up close and the
     cop gets out. Reverses out when stuck, like the traffic. */
  k.copDrive = c => {
    const cop = c.driver, P = wantedBy(c) || wantedBy(cop);
    let gx, gz, fast = 40;
    if (!P) {   // drive off and wait to be out of everyone's way
      c.leaving = true; const n = nearest(c), far = WPS.reduce((b, w) => hyp(w.x - n.x, w.z - n.z) > hyp(b.x - n.x, b.z - n.z) ? w : b);
      gx = far.x; gz = far.z; fast = 14;
    } else {
      const w = P.wanted, driving = P.state === 'driving', t = driving ? P.car : P, d = hyp(P.x - c.x, P.z - c.z);
      if (!driving && d < 14 && Math.abs(c.speed) < 3) { unseat(cop, c); cop.unitCar = c; applyControls(c, { handbrake: true }); return; }
      if (cop.sees || w.seen) {
        gx = t.x + (driving ? t.vx * 0.7 : 0); gz = t.z + (driving ? t.vz * 0.7 : 0);
        if (driving && c.slot % 2) { const sh = Math.sin(t.h), ch = Math.cos(t.h), side = c.slot % 4 === 1 ? 1 : -1; gx += sh * 9 + ch * 3.5 * side; gz += ch * 9 - sh * 3.5 * side; }
        if (!driving) fast = 4 + d * 0.5;
      } else { gx = w.x; gz = w.z; fast = 22; }
    }
    const m = c.mem;
    if (m.rev > 0) { m.rev -= DT; return applyControls(c, { steer: -m.revSteer, throttle: -0.8 }); }
    const r = toward(c, gx, gz), [lx, lz] = local(c, r.x, r.z), err = Math.atan2(-lx, lz) * 180 / Math.PI;
    m.stuck = Math.abs(c.speed) < 0.8 ? (m.stuck || 0) + DT : 0;
    if (m.stuck > 1.2) { m.rev = 1.2; m.stuck = 0; m.revSteer = Math.sign(err || 1) * 0.9; }
    const want = fast * (1 - Math.min(0.6, Math.abs(err) / 90)), dv = want - c.speed;
    applyControls(c, { steer: clamp(err / 26, -1, 1), throttle: dv > 0 ? Math.min(1, dv * 0.5) : 0, brake: dv < -1 ? Math.min(1, -dv * 0.25) : 0 });
  };
  function heli(h) {   // circles 28 m over the player 14 m out, its searchlight on them; flies off when the stars go
    const P = wantedBy(h), w = P?.wanted;
    if (!P) h.leaving = true;
    const a = sim.time * 0.35 + h.slot * 3, ref = P ? (w.seen ? P : w) : DEPOT;
    const tx = ref.x + (P ? Math.sin(a) * 14 : 0), tz = ref.z + (P ? Math.cos(a) * 14 : 0), ty = P ? 28 : 70;
    let vx = (tx - h.x) * 0.8, vz = (tz - h.z) * 0.8; const s = hyp(vx, vz); if (s > 24) { vx *= 24 / s; vz *= 24 / s; }
    h.vx += clamp(vx - h.vx, -8 * DT, 8 * DT); h.vz += clamp(vz - h.vz, -8 * DT, 8 * DT);
    h.x += h.vx * DT; h.z += h.vz * DT; h.y += (ty - h.y) * 0.6 * DT;
    if (hyp(h.vx, h.vz) > 2) h.h = Math.atan2(h.vx, h.vz);
    const lt = P && hyp(P.x - h.x, P.z - h.z) < HELI_SIGHT ? P : P ? { x: w.x + Math.sin(sim.time * 0.9) * w.r * 0.4, z: w.z + Math.cos(sim.time * 0.7) * w.r * 0.4 } : h;
    h.lx += (lt.x - h.lx) * Math.min(1, 3 * DT); h.lz += (lt.z - h.lz) * Math.min(1, 3 * DT);
    if (P && w.stars >= 4 && lt === P && (h.gunCd -= DT) <= 0) {
      h.gunCd = 1.4;
      const ox = (rnd() - 0.5) * 2, oz = (rnd() - 0.5) * 2, off = hyp(ox, oz);   // where the round lands around the target: it hurts only what is there
      sim.events.push({ type: 'shot', fx: h.x, fy: h.y - 1, fz: h.z, x: P.x + ox, y: P.y + 1, z: P.z + oz });
      if (P.state === 'driving') { if (off < 0.7) P.car.damage = Math.min(1, P.car.damage + 0.05 * (P.car.armor || 1)); } else if (off < 0.45) { P.hp -= 9; P.lastHit = sim.time; }
    }
    if (!P && sim.players.every(q => hyp(q.x - h.x, q.z - h.z) > 120)) Object.assign(h, { on: false, owner: null, leaving: false, x: DEPOT.x, z: DEPOT.z });
  }

  // ---- one tick, called after the rest of the sim stepped and heard ------------------------------------------
  let tick = 0;
  k.policeStep = () => {
    tick++;
    for (const e of sim.events) {
      const P = e.type === 'cops_called' && sim.players.find(q => q.id === e.player), c = P && W(P).pending;
      if (!P) continue;
      if (c && sim.time - c.t < 30) sim.report(P, c.kind, c.x, c.z); else sim.report(P, 'assault', e.x, e.z);
      W(P).pending = null;
    }
    for (const P of sim.players) {
      const w = W(P);
      if (!w.stars) { w.heat = Math.max(0, w.heat - DT * 0.5); continue; }   // small crimes add up only if they come close together
      if (P.state === 'down' && P.hp <= 0) { clear(P, 'busted'); continue; }
      if (tick % 6 === 0) {   // sight lines ten times a second
        for (const p of sim.cops) if (p.owner === P) p.sees = onDuty(p) && hyp(P.x - p.x, P.z - p.z) < SIGHT && clearLine(p.x, p.z, P.x, P.z);
        w.seen = sim.cops.some(p => p.owner === P && p.sees) || sim.helis.some(h => h.on && hyp(h.x - P.x, h.z - P.z) < HELI_SIGHT) || watched(P.x, P.z);
      }
      if (w.seen) { w.x = P.x; w.z = P.z; w.cool = coolFull(w.stars); }
      else if ((w.cool -= DT * (hyp(P.x - w.x, P.z - w.z) > w.r ? 2 : 0.5)) <= 0) { clear(P, 'escaped'); continue; }
      if (P.state === 'driving' && PAINT && !w.seen && hyp(P.car.x - PAINT.road[0], P.car.z - PAINT.road[1]) < 7 && Math.abs(P.car.speed) < 2) {
        const c = P.car, fee = Math.min(P.cash, 100);
        c.color = PAINTS.filter(x => x !== c.color)[Math.floor(rnd() * (PAINTS.length - 1))]; c.flat = false; c.gen++; P.cash -= fee;
        sim.events.push({ type: 'paint', id: P.id }); clear(P, `resprayed at the paint shop for $${fee}`); continue;
      }
      if (tick % 30 === 0) dispatch(P, w);
    }
    for (const p of sim.cops) {   // units nobody needs go back to the pool once no player is near
      if (p.state === 'off' || wantedBy(p)) continue;
      if (p.state !== 'driving' && sim.players.every(q => hyp(q.x - p.x, q.z - p.z) > 55 || (p.rag && sim.time - p.lastHit > 15 && !clearLine(q.x, q.z, p.x, p.z)))) park(p);
    }
    for (const c of fleet) if (!c.off && !c.driver && (!wantedBy(c) || c.blown || (c.blockOf && sim.time > c.until)) && sim.players.every(q => hyp(q.x - c.x, q.z - c.z) > 70 || (c.blown && c.fire < -15))) park(c);
    for (const h of sim.helis) if (h.on) heli(h);
    for (const s of sim.spikes) for (const c of sim.cars) {
      if (c.off || c.flat || c.police) continue;
      const dx = c.x - s.x, dz = c.z - s.z, along = dx * Math.sin(s.h) + dz * Math.cos(s.h), across = dx * Math.cos(s.h) - dz * Math.sin(s.h);
      if (Math.abs(along) < 1 && Math.abs(across) < ROAD_HW) { c.flat = true; sim.events.push({ type: 'spikes', x: c.x, z: c.z }); if (c.driver?.isPlayer) say('tyres shredded on a spike strip'); }
    }
    sim.spikes = sim.spikes.filter(s => s.until > sim.time);
  };

  /* On the wire (sim.snapshot / sim.apply), after everything else, positions in dm: per wanted player slot, stars +
     seen, search centre, radius, cooldown; which police cars are out; the helicopters that fly; the spike strips. */
  const dm = v => clamp(Math.round(v * 10), -32768, 32767);
  sim.policeWire = {
    write(u8, i16) {
      const hot = sim.players.filter(p => p.wanted?.stars);
      u8(hot.length);
      for (const p of hot) { const w = p.wanted; u8(p.slot); u8(w.stars | (w.seen ? 8 : 0)); i16(dm(w.x)); i16(dm(w.z)); u8(Math.min(255, Math.round(w.r))); u8(Math.min(255, Math.ceil(w.cool))); }
      u8(fleet.reduce((m, c, i) => m | (c.off ? 0 : 1 << i), 0));
      u8(sim.helis.reduce((m, h, i) => m | (h.on ? 1 << i : 0), 0));
      for (const h of sim.helis) if (h.on) for (const v of [h.x, h.y, h.z, h.lx, h.lz, h.h]) i16(dm(v));
      u8(sim.spikes.length);
      for (const s of sim.spikes) for (const v of [s.x, s.z, s.h]) i16(dm(v));
    },
    read(u8, i16) {
      for (const p of sim.players) W(p).stars = 0;
      for (let n = u8(); n--;) {
        const slot = u8(), p = sim.players.find(q => q.slot === slot) || {}, b = u8(), w = p.isPlayer ? W(p) : {};   // the slot is read once: inside find() every player looked at ate a byte, and the rest of the snapshot was read out of step
        Object.assign(w, { stars: b & 7, seen: !!(b & 8), x: i16() / 10, z: i16() / 10, r: u8(), cool: u8() });
      }
      const out = u8();
      fleet.forEach((c, i) => { c.off = !(out & 1 << i); });
      const fly = u8();
      sim.helis.forEach((h, i) => { h.on = !!(fly & 1 << i); if (h.on) [h.x, h.y, h.z, h.lx, h.lz, h.h] = Array.from({ length: 6 }, () => i16() / 10); });
      sim.spikes = Array.from({ length: u8() }, () => { const [x, z, h] = Array.from({ length: 3 }, () => i16() / 10); return { x, z, h, until: Infinity }; });
    },
  };
}
