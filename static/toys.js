/* Toys: the things players combine into their own fun (Jonas 27 Nov 18:31 "Lots of toys. Variety beats depth"): weapon
   stands, rockets in flight, sticky bombs, stunt ramps with a jump score, launch pads and the rocket car. It is its own file
   because eight branches edit sim.js at once; sim.js hands it the few internals it needs (explode, knock, blocked) and calls
   step() once a tick after the physics. Everything here is plain sim state, so the multiplayer server runs it unchanged. */
export const SLOTS = ['fists', 'pistol', 'shotgun', 'smg', 'rifle', 'rocket', 'grenade', 'sticky'];   // the weapon wheel, keys 1-8
// Steel kickers: start = the low edge on the ground, h = heading up the slope, len along it, w across, a = pitch in degrees.
// On road shoulders outside the traffic lanes, one in the plaza (westward, over the fountain), one in the park.
// Like everything placed by hand, these are authored on the round-4 grid; createToys squeezes them with sim.js's sq().
const RAMPS = [
  { x: 58, z: 0, h: -Math.PI / 2, len: 6, w: 3.2, a: 11 },   // lands short of the noodle bar kiosk at 70 km/h
  { x: -24, z: 17, h: -Math.PI / 2, len: 6, w: 3, a: 14 },
  { x: 55, z: -52.6, h: -Math.PI / 2, len: 7, w: 2.6, a: 15 },
  { x: 4.6, z: 2, h: 0, len: 7, w: 2.6, a: 15 },
  { x: -42, z: 52.6, h: Math.PI / 2, len: 8, w: 2.8, a: 20 },   // its lip 4 m short of the parked truck
  { x: -79.4, z: -20, h: 0, len: 7, w: 2.6, a: 15 },
];
const PADS = [{ x: -42, z: 0, r: 1.6 }, { x: 30, z: -22, r: 1.6 }, { x: 79.4, z: -8, r: 2.4 }, { x: -79.4, z: 40, r: 1.8 }];   // launch pads: people and cars alike
const STANDS = [['shotgun', -79.4, 24], ['smg', -38, 22], ['rocket', 42, 12], ['sticky', -56, -25], ['shotgun', 50, -14], ['smg', 79.4, 30], ['rocket', 4.6, -30], ['sticky', 30, 30]];
const STICKIES = 4, STAND_BACK = 25, ROCKET_V = 38, BOOST = { every: 3.5, secs: 1.2, accel: 16 };

export function createToys(sim, R, k) {
  const { world, rnd, DT, explode, knock, blocked, groundH, sq, local, say, hyp, everyone, provoke, GUNS } = k;
  sim.rockets = []; sim.stickies = [];
  sim.stands = STANDS.map(([kind, x, z], i) => { [x, z] = sq(x, z); return { id: 'stand' + (i + 1), kind, x, z, back: 0 }; });
  sim.pads = PADS.map(p => { const [x, z] = sq(p.x, p.z); return { ...p, x, z }; });
  sim.ramps = RAMPS.map(r => {
    const [x, z] = sq(r.x, r.z), a = r.a * Math.PI / 180, sh = Math.sin(r.h), ch = Math.cos(r.h), c = r.len / 2 * Math.cos(a);
    return { ...r, x, z, rad: a, cx: x + sh * c, cz: z + ch * c, topX: x + sh * 2 * c, topZ: z + ch * 2 * c, rise: r.len * Math.sin(a) };
  });
  for (const r of sim.ramps) {   // one tilted box: yaw by the heading, then pitch the far end up; its top face starts at the ground
    const sy = Math.sin(r.h / 2), cy = Math.cos(r.h / 2), sp = Math.sin(-r.rad / 2), cp = Math.cos(r.rad / 2);
    const q = { x: cy * sp, y: sy * cp, z: -sy * sp, w: cy * cp };
    world.createCollider(R.ColliderDesc.cuboid(r.w / 2, 0.15, r.len / 2).setTranslation(r.cx, groundH(r.x, r.z) + r.rise / 2 - 0.15 * Math.cos(r.rad), r.cz)
      .setRotation(q).setFriction(0.9).setCollisionGroups(k.groups));
  }
  const wheels = c => c.front.reduce((n, _, i) => n + (c.veh.wheelIsInContact(i) ? 1 : 0), 0);   // a bike has two, a boat and a helicopter none
  const nose = c => { const q = c.body.rotation(); return { x: 2 * (q.x * q.z + q.w * q.y), y: 2 * (q.y * q.z - q.w * q.x), z: 1 - 2 * (q.x * q.x + q.y * q.y) }; };

  function rocket(P) {   // a straight, flat flight along the aim; the first thing it touches is where it goes off
    const sh = Math.sin(P.aim), ch = Math.cos(P.aim);
    sim.rockets.push({ owner: P, x: P.x + sh * 0.8, y: P.y + 1.4, z: P.z + ch * 0.8, vx: sh * ROCKET_V, vz: ch * ROCKET_V, t: 0 });
    sim.events.push({ type: 'launch', kind: 'rocket', x: P.x, y: P.y + 1.4, z: P.z });
  }
  function stick(P) {   // thrown like a grenade, but it sticks to the first car, person or surface and waits for its owner
    const sh = Math.sin(P.aim), ch = Math.cos(P.aim);
    const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(P.x + sh * 0.6, P.y + 1.5, P.z + ch * 0.6).setLinvel(sh * 7, 2.5, ch * 7).setCcdEnabled(true));   // flatter than a grenade: about 6 m, so it meets the car in front
    world.createCollider(R.ColliderDesc.cuboid(0.07, 0.04, 0.07).setMass(0.5).setFriction(1).setCollisionGroups(k.ragGroups), body);
    sim.stickies.push({ owner: P, body, on: null, x: P.x, y: P.y + 1.5, z: P.z }); P.stickies--; P.h = P.aim;
  }
  function detonate(P) {
    const mine = sim.stickies.filter(s => s.owner === P);
    mine.forEach((s, i) => { s.fuse = 0.05 + i * 0.12; });   // staggered, so a row of them goes off as a ripple
    return mine.length > 0;
  }
  function attach(s) {   // into the frame of what it hit; a sticky on a car rides along and blows up where the car is
    if (s.on) return;
    const v = s.body.linvel(), stopped = hyp(v.x, v.y, v.z) < 0.4;
    const car = sim.cars.find(c => { const [lx, lz] = local(c, s.x, s.z); return Math.abs(lx) < c.T.hx + 0.15 && Math.abs(lz) < c.T.hz + 0.15 && s.y > c.y - c.T.hy - 0.2 && s.y < c.y + c.T.hy * 2 + 0.6; });
    const ped = !car && everyone().find(p => p !== s.owner && hyp(p.x - s.x, p.z - s.z) < 0.45 && s.y > p.y && s.y < p.y + 1.9);
    if (!car && !ped && !stopped) return;
    world.removeRigidBody(s.body); s.body = null;
    if (car) { const [lx, lz] = local(car, s.x, s.z); s.on = { car, lx, lz, ly: s.y - car.y }; }
    else if (ped) s.on = { ped, ly: s.y - ped.y };
    else s.on = { ground: true };
    sim.events.push({ type: 'stick', x: s.x, y: s.y, z: s.z });
  }
  function follow(s) {
    const o = s.on;
    if (o.car) { const sh = Math.sin(o.car.h), ch = Math.cos(o.car.h); s.x = o.car.x + o.lx * ch + o.lz * sh; s.z = o.car.z - o.lx * sh + o.lz * ch; s.y = o.car.y + o.ly; }
    else if (o.ped) { s.x = o.ped.x; s.z = o.ped.z; s.y = o.ped.y + o.ly; }
  }

  function rocketStep() {
    for (const m of sim.rockets) {
      m.t += DT;
      for (let n = 0; n < 3 && !m.hit; n++) {   // three sub-steps of ~21 cm, so it cannot pass through a person
        m.x += m.vx * DT / 3; m.z += m.vz * DT / 3;
        m.hit = m.t > 2.5 || blocked(m.x, m.z, 0) || m.y < groundH(m.x, m.z) + 0.05
          || sim.cars.some(c => { const [lx, lz] = local(c, m.x, m.z); return Math.abs(lx) < c.T.hx && Math.abs(lz) < c.T.hz && m.y < c.y + c.T.hy * 2 + 0.3; })
          || everyone().some(p => p !== m.owner && !p.rag && p.state !== 'driving' && hyp(p.x - m.x, p.z - m.z) < 0.45)
          || sim.barrels.some(b => !b.gone && hyp(b.x - m.x, b.z - m.z) < 0.4) || sim.props.some(p => !p.gone && p.kind !== 'glass' && hyp(p.x - m.x, p.z - m.z) < 0.5);
      }
      if (m.hit) explode(m.x, m.y, m.z, k.BLAST.rocket, m.owner);
    }
    sim.rockets = sim.rockets.filter(m => !m.hit);
  }
  function stickyStep() {
    for (const s of sim.stickies) {
      if (s.body) { Object.assign(s, s.body.translation()); attach(s); } else if (s.on) follow(s);
      if (s.fuse != null && (s.fuse -= DT) <= 0) { if (s.body) world.removeRigidBody(s.body); s.gone = true; explode(s.x, s.y, s.z, k.BLAST.sticky, s.owner); }
    }
    sim.stickies = sim.stickies.filter(s => !s.gone && !(s.on?.car?.blown));   // a car that already blew up took its bombs with it
  }
  function standStep() {
    for (const s of sim.stands) {
      if (s.back > 0) { s.back -= DT; continue; }
      const P = sim.players.find(q => !q.rag && q.state !== 'driving' && hyp(q.x - s.x, q.z - s.z) < 1.3);
      if (!P) continue;
      s.back = STAND_BACK;
      if (s.kind === 'sticky') { P.stickies = Math.min(9, P.stickies + STICKIES); P.throwable = 'sticky'; say(`${P.name} picked up ${STICKIES} sticky bombs (G throws, H sets them off)`); }
      else { P.guns.add(s.kind); P.ammo[s.kind] = (P.ammo[s.kind] || 0) + GUNS[s.kind].ammo; P.weapon = s.kind; say(`${P.name} picked up a ${s.kind === 'rocket' ? 'rocket launcher' : s.kind}`); }
      sim.events.push({ type: 'pickup', kind: s.kind, x: s.x, z: s.z });
    }
  }
  function padStep() {   // a launch pad throws whoever stands on it 10 m up: people fly as ragdolls, cars keep their speed
    for (const pd of sim.pads) {
      for (const p of everyone()) {
        if (p.rag || p.state === 'driving' || sim.time - (p.padT ?? -9) < 1 || hyp(p.x - pd.x, p.z - pd.z) > pd.r || p.y - groundH(p.x, p.z) > 0.3) continue;
        p.padT = sim.time; knock(p, (rnd() - 0.5) * 3, 14, (rnd() - 0.5) * 3);
        sim.events.push({ type: 'launch', kind: 'pad', x: pd.x, y: 0.2, z: pd.z });
        if (!p.isPlayer) provoke(p);
      }
      for (const c of sim.cars) {
        if (sim.time - (c.padT ?? -9) < 1.5 || hyp(c.x - pd.x, c.z - pd.z) > pd.r + 0.8 || wheels(c) < 2 || c.brain && c.driver && !c.driver.isPlayer) continue;   // traffic drives over a pad: two sit in its lanes, and it was thrown 20 times in 3 minutes
        const v = c.body.linvel();
        c.padT = sim.time; c.launched = sim.time; c.body.wakeUp(); c.body.setLinvel({ x: v.x, y: 13, z: v.z }, true);
        c.body.applyTorqueImpulse({ x: (rnd() - 0.5) * c.body.mass() * 1.5, y: 0, z: (rnd() - 0.5) * c.body.mass() * 1.5 }, true);
        sim.events.push({ type: 'launch', kind: 'pad', x: pd.x, y: 0.2, z: pd.z });
      }
    }
  }
  /* A stunt is any flight of the player's car with all four wheels off the ground for over half a second. Score = metres
     flown x10 + air time x50 + 200 per half turn of roll or pitch; doubled off a ramp or pad, a third if it lands on its roof.
     `P.stunt.slow` is what the page reads for slow motion (it slows only that viewer's clock, never the shared world). */
  function stuntStep(P) {
    const c = P.car?.veh && P.state === 'driving' ? P.car : null;   // stunts are for wheels: a helicopter is always airborne
    if (!c) { P.stunt = null; return; }
    const off = wheels(c) === 0 && c.y - groundH(c.x, c.z) > c.T.clear + c.T.hy + 0.35;
    if (off && !P.stunt) {
      const ramp = sim.ramps.some(r => hyp(c.x - r.topX, c.z - r.topZ) < 4) || sim.time - (c.launched ?? -9) < 1;
      P.stunt = { t: 0, x: c.x, z: c.z, ramp, turn: 0, slow: false };
    }
    if (!P.stunt) return;
    const s = P.stunt;
    if (off || s.t < 0.15) {
      const w = c.body.angvel(); s.t += DT; s.turn += hyp(w.x, w.z) * DT; s.slow = s.ramp && s.t > 0.2;
      if (s.t < 6) return;
    }
    P.stunt = null;
    if (s.t < 0.5) return;
    const dist = hyp(c.x - s.x, c.z - s.z), halves = Math.floor(s.turn / Math.PI);
    const score = Math.round((dist * 10 + s.t * 50 + halves * 200) * (s.ramp ? 2 : 1) * (c.up > 0.6 ? 1 : 0.33));
    P.score = (P.score || 0) + score; P.best = Math.max(P.best || 0, score); sim.stats.stunts = (sim.stats.stunts || 0) + 1;
    say(`stunt jump: ${Math.round(dist)} m, ${s.t.toFixed(1)} s in the air${halves ? `, ${halves} half turns` : ''}${c.up > 0.6 ? '' : ', landed on the roof'}: ${score} points`);
    sim.events.push({ type: 'stunt', id: P.id, dist, air: s.t, score });
  }
  /* The rocket car: fire boosts it for 1.2 s at 1.6 g along the nose (in the air too), punch is a spring that hops it 4 m.
     The hop tests ride height, not wheel contact: a stopped car falls asleep and then reports no contact. */
  function carPad(P, u) {
    const c = P.car;
    c.boostCd = (c.boostCd || 0) - DT;
    if (!c.toy) return;
    if (u.shoot && c.boostCd <= 0) { c.boost = BOOST.secs; c.boostCd = BOOST.every; sim.events.push({ type: 'launch', kind: 'boost', x: c.x, y: c.y, z: c.z }); }
    if (c.boost > 0) { const n = nose(c), m = c.body.mass() * BOOST.accel * DT; c.boost -= DT; c.body.applyImpulse({ x: n.x * m, y: n.y * m + m * 0.15, z: n.z * m }, true); }
    if (u.punch && !c.hopped && c.y - groundH(c.x, c.z) < c.T.clear + c.T.hy + 0.25) { const v = c.body.linvel(); c.body.wakeUp(); c.body.setLinvel({ x: v.x, y: 9, z: v.z }, true); c.launched = sim.time; sim.events.push({ type: 'launch', kind: 'hop', x: c.x, y: c.y, z: c.z }); }
    c.hopped = u.punch;
  }
  return {
    rocket, stick, detonate, carPad,
    step() { rocketStep(); stickyStep(); standStep(); padStep(); for (const P of sim.players) stuntStep(P); },
    /* The wire (fable6's binary mirror, sim.js "the wire"): write appends, read consumes the same bytes in the same order with
       the same u8/i8/i16 closures. World part once per snapshot, player part inside each player record. */
    write({ u8, i8, i16 }) {
      const pos = e => { i16(Math.round(e.x * 100)); i16(Math.round(e.y * 100)); i16(Math.round(e.z * 100)); };
      u8(sim.rockets.length); for (const m of sim.rockets) { pos(m); i8(Math.round(Math.atan2(m.vx, m.vz) / Math.PI * 127)); }
      u8(sim.stickies.length); for (const s of sim.stickies) pos(s);
      u8(sim.stands.reduce((b, s, i) => b | (s.back > 0 ? 0 : 1) << i, 0));
      const boosting = sim.cars.flatMap((c, i) => c.boost > 0 ? [i] : []); u8(boosting.length); boosting.forEach(u8);
    },
    read({ u8, i8, i16 }) {
      const pos = () => ({ x: i16() / 100, y: i16() / 100, z: i16() / 100 });
      sim.rockets = Array.from({ length: u8() }, () => { const m = pos(), a = i8() / 127 * Math.PI; return { ...m, vx: Math.sin(a) * ROCKET_V, vz: Math.cos(a) * ROCKET_V }; });
      sim.stickies = Array.from({ length: u8() }, pos);
      const there = u8(); sim.stands.forEach((s, i) => { s.back = there >> i & 1 ? 0 : 1; });
      for (const c of sim.cars) c.boost = 0;
      for (let n = u8(); n--;) sim.cars[u8()].boost = 1;
    },
    writePlayer(P, { u8, i16 }) {
      u8(SLOTS.reduce((b, w, i) => b | (P.guns.has(w) ? 1 : 0) << i, 0)); i16(Math.min(32767, P.ammo[P.weapon] ?? -1)); u8(P.stickies);
      u8((P.throwable === 'sticky' ? 1 : 0) | (P.stunt ? 2 : 0) | (P.stunt?.slow ? 4 : 0)); i16(Math.min(32767, Math.round(P.score / 10)));
    },
    readPlayer(P, { u8, i16 }) {
      const guns = u8(), ammo = i16(), stickies = u8(), bits = u8(), score = i16() * 10;
      Object.assign(P, { guns: new Set(SLOTS.filter((_, i) => guns >> i & 1)), ammo: ammo < 0 ? {} : { [P.weapon]: ammo }, stickies, throwable: bits & 1 ? 'sticky' : 'grenade', stunt: bits & 2 ? { slow: !!(bits & 4) } : null, score });
    },
  };
}
