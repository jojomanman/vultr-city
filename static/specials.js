/* Special people (Jonas 27 Nov 18:32 "Make some NPCs be more special. Like on bikes or with procedural dogs or really angry
   or fat"): cyclists riding the roads and dog walkers with their dogs (the angry and the heavy are traits in makePed). Own
   file like toys.js, because several branches edit sim.js at once; sim.js hands it the internals it needs and calls step()
   once a tick before the physics. A cyclist is a person whose own body the bike carries, so cars run them over, fists and
   guns hit them like anyone; whatever ends 'ride' throws them off as a ragdoll. A dog is a plain point with no physics
   body: the leash keeps it within reach of its walker, and a walker who goes down lets go. How they look (bike, dog legs,
   rope) is specialsview.js's job from these few numbers, so the wire carries 7 bytes a bike and 7 a dog. */
export const LEASH = 3.2;   // m from the walker's body to the dog's collar when taut
export const DOG_ACTS = ['heel', 'sniff', 'bark', 'chase', 'flee', 'guard'];
const RIDE_OFF = 5.4;   // m right of the road's centre line: the curb side of the lane, out of the cars' way
const BIKES = 4, DOGS = 3, LEFT_S = 20, CALM_FOOT = new Set(['walk', 'jog', 'idle']);

export function createSpecials(sim, k) {
  const { rnd, DT, NODES, EDGES, ROAD_HW, makePed, knock, move, groundH, blocked, hyp, wrap, clamp, everyone, say } = k;
  const ADJ = NODES.map((_, i) => EDGES.flatMap(e => (e[0] === i ? [e[1]] : e[1] === i ? [e[0]] : [])));
  const lineOf = (a, b) => {   // the curb-side riding line from junction a to junction b
    const A = NODES[a], B = NODES[b], L = hyp(B[0] - A[0], B[1] - A[1]), dx = (B[0] - A[0]) / L, dz = (B[1] - A[1]) / L, m = ROAD_HW + 2;
    return { a, b, dx, dz, s: { x: A[0] + dx * m - dz * RIDE_OFF, z: A[1] + dz * m + dx * RIDE_OFF }, e: { x: B[0] - dx * m - dz * RIDE_OFF, z: B[1] - dz * m + dx * RIDE_OFF } };
  };
  const nearestLine = (x, z, h) => EDGES.flatMap(([a, b]) => [lineOf(a, b), lineOf(b, a)])
    .map(l => { const t = clamp((x - l.s.x) * l.dx + (z - l.s.z) * l.dz, 0, hyp(l.e.x - l.s.x, l.e.z - l.s.z)); return { l, d: hyp(l.s.x + l.dx * t - x, l.s.z + l.dz * t - z) + 4 * (1 - Math.cos(wrap(Math.atan2(l.dx, l.dz) - h))) }; })
    .sort((p, q) => p.d - q.d)[0].l;

  sim.bikes = []; sim.dogs = [];
  for (let i = 0; i < BIKES; i++) {
    const e = EDGES[(i * 3 + 1) % EDGES.length], l = i % 2 ? lineOf(e[1], e[0]) : lineOf(e[0], e[1]), f = 0.2 + rnd() * 0.6;
    const x = l.s.x + (l.e.x - l.s.x) * f, z = l.s.z + (l.e.z - l.s.z) * f, p = makePed(x, z, false, undefined, rnd);
    Object.assign(p, { state: 'ride', role: 'cyclist', heavy: false, h: Math.atan2(l.dx, l.dz), wallet: 20 + 15 * i });
    const b = { id: 'bike' + (i + 1), rider: p, x, z, h: p.h, v: 0, lean: 0, line: l, cruise: 5 + rnd() * 1.6, down: false, side: 1, left: 0, bell: -99, scared: 0, off: 0, dodge: 0, dodgeT: 0 };
    p.bike = b; sim.peds.push(p); sim.bikes.push(b);
  }
  // dog walkers: route walkers already in the city, so nobody else's place in the ped order moves
  const walkers = sim.peds.filter(p => (p.role === 'route' || p.role === 'shopper') && p.state === 'walk');
  for (let i = 0; i < DOGS && i < walkers.length; i++) {
    const o = walkers[Math.floor(i * walkers.length / DOGS)], d = { id: 'dog' + (i + 1), owner: o, x: o.x + 1, z: o.z, h: o.h, v: 0, act: 'heel', t: 0, leash: true, seed: o.seed, size: [0.9, 1.05, 0.72][i], bark: -99, foe: null, fear: null, next: 6 + rnd() * 10, taut: 0 };
    o.dog = d; sim.dogs.push(d);
  }

  /* No car drives through a dog or a lying bike: each is kept out of every car's footprint by the shortest way, so a
     moving car pushes it ahead or aside. Positions only (both are on the wire already): a body there would be a bump
     for the wheels at 60 km/h. Not pushed into a wall, and not by a car in the air above. Returns the car that pushed. */
  function pushed(o, r) {
    let by = null;
    for (const c of sim.cars) {
      if (c.off || hyp(o.x - c.x, o.z - c.z) > c.T.hz + r + 1 || c.y - c.T.hy - groundH(o.x, o.z) > 1.2) continue;
      const sh = Math.sin(c.h), ch = Math.cos(c.h), dx = o.x - c.x, dz = o.z - c.z, lx = dx * ch - dz * sh, lz = dx * sh + dz * ch;
      const ox = c.T.hx + r - Math.abs(lx), oz = c.T.hz + r - Math.abs(lz);
      if (ox <= 0 || oz <= 0) continue;
      const mx = ox < oz ? Math.sign(lx || 1) * ox : 0, mz = ox < oz ? 0 : Math.sign(lz || 1) * oz, x = o.x + mx * ch + mz * sh, z = o.z + mz * ch - mx * sh;
      if (blocked(x, z, r)) continue;
      o.x = x; o.z = z; by = c;
    }
    return by;
  }

  // ---- cyclists ----------------------------------------------------------------------------------------------
  /* What is in front within the braking cone: the nearest person, car or bike up to 12 m ahead in the riding line.
     A ramp or a launch pad (toys.js) is `fixed`: seen from 18 m and ridden round at speed, since braking for it leaves no
     way to swerve (a bicycle turns only while it rolls). */
  function blocker(b) {
    const sh = Math.sin(b.h), ch = Math.cos(b.h);
    let best = null;
    const look = (o, half, person, fixed = false) => {
      const dx = o.x - b.x, dz = o.z - b.z, f = dx * sh + dz * ch, s = Math.abs(dx * ch - dz * sh);
      if (f > 0.3 && f < (fixed ? 18 : 12) && s < half && (!best || f < best.f)) best = { f, person, fixed, still: Math.abs(o.v ?? o.speed ?? 0) < 0.6, half };
    };
    for (const p of everyone()) if (p !== b.rider && p.state !== 'driving') look(p, 1.1, true);
    for (const c of sim.cars) look(c, c.T.hx + 0.9, false);
    for (const o of sim.bikes) if (o !== b) look(o, 0.9, false);
    for (const r of sim.ramps) look({ x: r.cx, z: r.cz }, r.w / 2 + 0.9, false, true);
    for (const pd of sim.pads) look(pd, pd.r + 0.6, false, true);
    return best;
  }
  function ride(b) {
    const p = b.rider;
    if (b.down) return fallen(b);
    if (p.state !== 'ride') return fall(b);   // punched, shot, kicked, run over: nothing else ends 'ride'
    let l = b.line;
    if ((l.e.x - p.x) * l.dx + (l.e.z - p.z) * l.dz < 3) {   // at the junction: any road on but the one we came down
      const on = ADJ[l.b].filter(n => n !== l.a);
      b.line = l = lineOf(l.b, on[Math.floor(rnd() * on.length)]);
    }
    const ahead = blocker(b);
    if (ahead && ahead.still) { b.dodge = ahead.half + 0.8; b.dodgeT = sim.time + 1.5; }   // a parked car or someone standing on the line: ride round it, toward the road's middle
    else if (sim.time > b.dodgeT) b.dodge = 0;
    b.off += clamp(b.dodge - b.off, -2.5 * DT, 2.5 * DT);
    const along = (p.x - l.s.x) * l.dx + (p.z - l.s.z) * l.dz + 2 + b.v * 0.5, tx = l.s.x + l.dx * along + l.dz * b.off, tz = l.s.z + l.dz * along - l.dx * b.off;   // pure pursuit, 5 m ahead at speed, nearer when slow so a creeping bike still gets round
    let want = b.scared > 0 ? 8.5 : b.cruise;
    if (ahead && !ahead.fixed && (!ahead.still || ahead.f < 6)) {
      want = Math.min(want, Math.max(ahead.still && !ahead.person ? 1.5 : 0, (ahead.f - 2.2) * 0.9));   // stops for people and traffic, creeps round a parked car or a wreck: stopped, a bicycle cannot turn away
      if (ahead.person && sim.time - b.bell > 3) { b.bell = sim.time; sim.events.push({ type: 'bell', x: b.x, z: b.z }); }
    }
    b.scared = Math.max(0, b.scared - DT);
    b.v += clamp(want - b.v, -5 * DT, 1.4 * DT);
    const turn = clamp(wrap(Math.atan2(tx - p.x, tz - p.z) - p.h), -1.4 * DT, 1.4 * DT);   // a bicycle cannot turn on the spot
    p.h = wrap(p.h + turn);
    b.lean += (clamp(Math.atan(b.v * turn / DT / 9.81), -0.6, 0.6) - b.lean) * Math.min(1, DT * 6);   // into the turn, as far as speed and turn rate need
    const vy = p.body.linvel().y;
    p.body.setLinvel({ x: Math.sin(p.h) * b.v, y: Math.min(vy, 1), z: Math.cos(p.h) * b.v }, true);
    b.x = p.x; b.z = p.z; b.h = p.h;
  }
  function fall(b) {   // the bike goes down on the side it leant to; the rider, unless already a ragdoll, is pitched off forward and sideways
    const p = b.rider, sh = Math.sin(b.h), ch = Math.cos(b.h);
    b.side = b.lean >= 0 ? 1 : -1;
    if (!p.rag) knock(p, sh * b.v * 0.8 + ch * b.side * 1.5, 1.4, ch * b.v * 0.8 - sh * b.side * 1.5);
    Object.assign(b, { down: true, left: sim.time });
    say(`${p.id} came off the bike`);
    sim.events.push({ type: 'bikefall', x: b.x, z: b.z, speed: b.v });
  }
  function fallen(b) {   // the bike slides to a stop on its side; the rider, back on their feet and calm, walks to it and rides on
    const p = b.rider;
    b.v = Math.max(0, b.v - 7 * DT); b.x += Math.sin(b.h) * b.v * DT; b.z += Math.cos(b.h) * b.v * DT;
    b.lean += (b.side * 1.42 - b.lean) * Math.min(1, DT * 9);
    pushed(b, 0.45);
    if (sim.time - b.left > LEFT_S) b.gone = true;   // nobody came back for it in 20 s: off the road, and back when its rider stands where it lay
    if (p.rag || !CALM_FOOT.has(p.state) || sim.time - b.left < 5) return;
    if (move(p, b.x, b.z, 1.6) > 0.9) return;   // overrides the walk the ped brain set this tick
    Object.assign(b, { down: false, gone: false, lean: 0, v: 0, line: nearestLine(b.x, b.z, b.h) });
    p.state = 'ride'; p.h = b.h;
    p.body.setTranslation({ x: b.x, y: groundH(b.x, b.z) + 0.03, z: b.z }, true);
  }

  // ---- dogs --------------------------------------------------------------------------------------------------
  function dogStep(d) {
    const o = d.owner, gone = o.rag || o.state === 'down' || o.state === 'driving' || o.state === 'getup';
    d.t += DT;
    if (gone && d.leash) { d.leash = false; d.act = 'guard'; d.t = 0; }   // the walker fell: the leash is let go, the dog stays
    if (!gone && !d.leash && hyp(d.x - o.x, d.z - o.z) < 1.6) { d.leash = true; d.act = 'heel'; d.t = 0; }
    for (const e of sim.events) {   // a shot or a blast: bark at it, then run from it
      if (e.type !== 'shot' && e.type !== 'boom') continue;
      const x = e.type === 'boom' ? e.x : e.fx, z = e.type === 'boom' ? e.z : e.fz;
      if (hyp(x - d.x, z - d.z) > (e.type === 'boom' ? 50 : 40)) continue;
      d.fear = { x, z };
      if (d.act !== 'flee' && d.act !== 'bark') { d.act = 'bark'; d.t = 0; d.foe = null; }
    }
    let foe = null, fd = 1e9;   // what a dog minds: an armed or running player, someone fighting, a passing bike
    for (const p of everyone()) {
      if (p === o || p.state === 'driving' || p.rag) continue;
      const dd = hyp(p.x - d.x, p.z - d.z), v = p.isPlayer ? Math.hypot(p.body.linvel().x, p.body.linvel().z) : 0;
      if (dd < fd && (dd < 7 && p.isPlayer && (p.weapon || v > 4) || dd < 5 && p.state === 'fight' || dd < 4 && p.state === 'ride' || dd < 3 && p.isPlayer)) { foe = p; fd = dd; }
    }
    let tx = d.x, tz = d.z, speed = 0, face = null;
    switch (d.act) {
      case 'heel': case 'sniff': {
        if (foe && !(d.seed % 3 === 0 && fd > 3)) { d.act = 'bark'; d.foe = foe; d.t = 0; break; }   // a third of the dogs only bark at what comes really close
        if (d.act === 'sniff') { if (d.t > 2.5 + d.seed % 3 || d.taut > 0.6) { d.act = 'heel'; d.t = 0; d.next = 6 + rnd() * 12; } break; }
        if (d.t > d.next && o.state === 'walk') { d.act = 'sniff'; d.t = 0; break; }
        const side = d.seed % 2 ? 0.7 : -0.7, ax = o.x + Math.sin(o.h) * 0.9 + Math.cos(o.h) * side, az = o.z + Math.cos(o.h) * 0.9 - Math.sin(o.h) * side;
        tx = ax; tz = az; speed = Math.min(6, hyp(ax - d.x, az - d.z) * 2.2);
        break;
      }
      case 'bark': {
        const t = d.foe || d.fear;
        if (t) face = Math.atan2(t.x - d.x, t.z - d.z);
        if (sim.time - d.bark > 0.55) { d.bark = sim.time; sim.events.push({ type: 'bark', x: d.x, z: d.z, dog: d.id }); }
        if (d.fear && d.t > 0.8) { d.act = 'flee'; d.t = 0; break; }
        if (d.foe && d.t > 1.5 && d.seed % 3 === 1 && hyp(d.foe.x - d.x, d.foe.z - d.z) < 6) { d.act = 'chase'; d.t = 0; break; }
        if (d.t > 3 && (!d.foe || hyp(d.foe.x - d.x, d.foe.z - d.z) > 8)) { d.act = d.leash ? 'heel' : 'guard'; d.t = 0; d.foe = null; }
        break;
      }
      case 'chase': {   // lunges at it, as far as the leash lets it; a loose dog gives up after a few seconds
        const f = d.foe;
        if (!f || f.rag || d.t > 4) { d.act = d.leash ? 'heel' : 'guard'; d.t = 0; d.foe = null; break; }
        tx = f.x; tz = f.z; speed = 7.5;
        if (hyp(f.x - d.x, f.z - d.z) < 1 && sim.time - d.bark > 0.4) { d.bark = sim.time; sim.events.push({ type: 'bark', x: d.x, z: d.z, dog: d.id }); }
        break;
      }
      case 'flee': {
        const f = d.fear || o, ux = d.x - f.x, uz = d.z - f.z, l = hyp(ux, uz) || 1;
        tx = d.x + ux / l * 4; tz = d.z + uz / l * 4; speed = 6.5;
        if (d.t > 5) { d.act = d.leash ? 'heel' : 'guard'; d.t = 0; d.fear = null; }
        break;
      }
      case 'guard': {   // by the walker who is down; barks at whoever comes near
        const ax = o.x + 0.9, az = o.z + 0.4;
        tx = ax; tz = az; speed = Math.min(5, hyp(ax - d.x, az - d.z) * 2);
        if (foe && fd < 6) { face = Math.atan2(foe.x - d.x, foe.z - d.z); if (sim.time - d.bark > 0.7) { d.bark = sim.time; sim.events.push({ type: 'bark', x: d.x, z: d.z, dog: d.id }); } }
        break;
      }
    }
    const dx = tx - d.x, dz = tz - d.z, dist = hyp(dx, dz), want = dist > 0.15 ? speed : 0;
    if (dist > 0.15 && want > 0.2) d.h = wrap(d.h + clamp(wrap(Math.atan2(dx, dz) - d.h), -7 * DT, 7 * DT));
    else if (face !== null) d.h = wrap(d.h + clamp(wrap(face - d.h), -6 * DT, 6 * DT));
    d.v += clamp(want - d.v, -14 * DT, 9 * DT);
    let nx = d.x + Math.sin(d.h) * d.v * DT, nz = d.z + Math.cos(d.h) * d.v * DT;
    if (blocked(nx, nz, 0.3)) { nx = d.x; nz = d.z; d.v *= 0.5; }
    const lx = nx - o.x, lz = nz - o.z, ll = hyp(lx, lz);
    d.taut = d.leash && ll > LEASH - 0.1 ? d.taut + DT : 0;
    if (d.leash && ll > LEASH) {   // the leash holds: the dog is kept on the circle and the walker feels the pull
      nx = o.x + lx / ll * LEASH; nz = o.z + lz / ll * LEASH;
      if (!o.rag && o.state !== 'driving') {
        const v = o.body.linvel(), pull = d.act === 'chase' || d.act === 'flee' ? 2.2 : 0, keep = d.act === 'sniff' ? 0.25 : 1;   // a sniffing dog holds its walker back, a lunging one drags them
        o.body.setLinvel({ x: v.x * keep + lx / ll * pull, y: v.y, z: v.z * keep + lz / ll * pull }, true);
      }
    }
    d.x = nx; d.z = nz;
    const c = pushed(d, 0.3);
    if (c && hyp(c.vx, c.vz) > 2 && d.act !== 'flee') {   // bumped by a moving car: a yelp, then out of its way to the side it is on
      const k = Math.sign((d.x - c.x) * Math.cos(c.h) - (d.z - c.z) * Math.sin(c.h)) || 1;
      Object.assign(d, { act: 'flee', t: 0, fear: { x: d.x - k * Math.cos(c.h), z: d.z + k * Math.sin(c.h) }, bark: sim.time });
      sim.events.push({ type: 'bark', x: d.x, z: d.z, dog: d.id });
    }
  }

  return {
    step() { for (const b of sim.bikes) ride(b); for (const d of sim.dogs) dogStep(d); },
    write({ counted, u8, i8, i16, cm, ang }) {
      counted('k', sim.bikes, b => { i16(cm(b.x)); i16(cm(b.z)); i8(ang(b.h)); i8(Math.round(clamp(b.lean, -1.27, 1.27) * 100)); u8(Math.min(255, Math.round(b.v * 20))); u8(+b.down | (b.gone ? 2 : 0)); });
      counted('d', sim.dogs, d => { i16(cm(d.x)); i16(cm(d.z)); i8(ang(d.h)); u8(Math.min(255, Math.round(d.v * 20))); u8(DOG_ACTS.indexOf(d.act) | (d.leash ? 8 : 0) | (sim.time - d.bark < 0.25 ? 16 : 0)); });
    },
    read({ u8, i8, i16, rad }) {
      for (let n = u8(); n--;) { const b = sim.bikes[u8()], s = { x: i16() / 100, z: i16() / 100, h: rad(), lean: i8() / 100, v: u8() / 20 }, bits = u8(); b.down = !!(bits & 1); b.gone = !!(bits & 2); b.net = [b.net ? b.net[1] : s, s]; }
      for (let n = u8(); n--;) {
        const d = sim.dogs[u8()], s = { x: i16() / 100, z: i16() / 100, h: rad(), v: u8() / 20 }, bits = u8();
        Object.assign(d, { act: DOG_ACTS[bits & 7], leash: !!(bits & 8), barking: !!(bits & 16) }); d.net = [d.net ? d.net[1] : s, s];
      }
    },
    blend(f) {
      for (const e of [...sim.bikes, ...sim.dogs]) if (e.net) {
        const [a, b] = e.net;
        e.x = a.x + (b.x - a.x) * f; e.z = a.z + (b.z - a.z) * f; e.h = a.h + wrap(b.h - a.h) * f; e.v = b.v;
        if ('lean' in b) e.lean = a.lean + (b.lean - a.lean) * f;
      }
    },
  };
}
