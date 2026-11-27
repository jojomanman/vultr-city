/* Vultr City simulation: map, physics, people, cars and the action executor. No rendering in here.
   Why separate: the rules (stealing, fighting, driving, the AI's actions) run unchanged in node
   (test/sim.test.mjs), so they are tested on the VPS where no GPU or browser may run.
   Physics is Rapier (Rust compiled to wasm): raycast-vehicle suspension, rigid-body ragdolls, a heightfield
   ground with real curbs. Conventions: metres, y up, +z south (the sea), heading h faces (sin h, cos h),
   a car's left side is local +x. */
import { control as control0 } from './controller0.js';

export const ROAD_HW = 7.5, CURB = 0.13, LANE = 1.9, RAIL_Z = 61.8;
export const NODES = [[-84, -48], [0, -48], [84, -48], [-84, 48], [0, 48], [84, 48]];
export const EDGES = [[0, 1], [1, 2], [3, 4], [4, 5], [0, 3], [1, 4], [2, 5]];
const ADJ = NODES.map((_, i) => EDGES.filter(e => e.includes(i)).map(e => (e[0] === i ? e[1] : e[0])));
export const CAR_TYPES = {
  sedan: { hx: 0.92, hy: 0.40, hz: 2.25, cabin: [0.78, 0.30, 1.15, -0.15], clear: 0.17, mass: 1400, force: 6500, top: 44, brake: 95, steer: 0.62, wb: 1.38, track: 0.80, r: 0.33, drive: [1, 0], grip: [1.7, 1.6], value: 900 },
  sport: { hx: 0.96, hy: 0.34, hz: 2.20, cabin: [0.76, 0.26, 0.95, -0.30], clear: 0.13, mass: 1300, force: 10500, top: 62, brake: 110, steer: 0.58, wb: 1.33, track: 0.84, r: 0.34, drive: [0, 1], grip: [1.9, 1.65], value: 3200 },
  suv: { hx: 1.00, hy: 0.50, hz: 2.35, cabin: [0.90, 0.36, 1.50, -0.25], clear: 0.26, mass: 2000, force: 8200, top: 42, brake: 125, steer: 0.60, wb: 1.45, track: 0.86, r: 0.38, drive: [0.5, 0.5], grip: [1.6, 1.5], value: 1600 },
};
export const PLACES = [
  { name: 'chop_shop', label: 'Chop shop', x: -40, z: -57.5, road: [-40, -48] },
  { name: 'pier', label: 'Pier', x: 40, z: 59, road: [40, 48] },
  { name: 'hotel', label: 'Hotel Coral', x: -93.5, z: 20, road: [-84, 20] },
  { name: 'noodle_bar', label: 'Noodle bar', x: 9.5, z: 4, road: [0, 4] },
  { name: 'arcade', label: 'Arcade', x: 93.5, z: -12, road: [84, -12] },
];
const COLORS = ['red', 'white', 'black', 'silver', 'blue', 'yellow', 'green', 'orange', 'teal', 'purple'];
const SUSP_K = 28, SUSP_REST = 0.30, DT = 1 / 60;
const G_WORLD = 1, G_CAR = 2, G_PED = 4, G_RAG = 8;
const grp = (member, filter) => (member << 16) | filter;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hyp = Math.hypot;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const yawQuat = h => ({ x: 0, y: Math.sin(h / 2), z: 0, w: Math.cos(h / 2) });
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compass = (dx, dz) => DIRS[Math.round(Math.atan2(dx, -dz) / (Math.PI / 4)) & 7];

export function mulberry(a) {
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

/* Distance outside the road surface (0 on it). Roads are the edge rectangles grown by the half width,
   which also covers the intersection squares. */
export function roadDist(x, z) {
  let d = 1e9;
  for (const [a, b] of EDGES) {
    const A = NODES[a], B = NODES[b];
    const dx = Math.max(Math.min(A[0], B[0]) - ROAD_HW - x, 0, x - Math.max(A[0], B[0]) - ROAD_HW);
    const dz = Math.max(Math.min(A[1], B[1]) - ROAD_HW - z, 0, z - Math.max(A[1], B[1]) - ROAD_HW);
    d = Math.min(d, Math.max(dx, dz));
  }
  return d;
}
export function groundH(x, z) {
  if (z > RAIL_Z) return CURB - Math.min(1.3, (z - RAIL_Z) * 0.09);   // the beach falls away to the sea
  const t = clamp(roadDist(x, z) / 0.45, 0, 1);
  return CURB * t * t * (3 - 2 * t);
}

/* The city both sides read: sim makes colliders from it, gfx makes meshes. Seeded, so every client and the test agree. */
export function buildMap(seed = 7) {
  const rnd = mulberry(seed), buildings = [], lamps = [], palms = [];
  const split = (a, b, n) => { const cuts = [a]; for (let i = 1; i < n; i++) cuts.push(a + (b - a) * (i + (rnd() - 0.5) * 0.3) / n); cuts.push(b); return cuts; };
  const fill = (xs, zs, hMin, hMax) => {
    for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < zs.length - 1; j++) {
      const tower = rnd() < 0.22;
      buildings.push({ x: (xs[i] + xs[i + 1]) / 2, z: (zs[j] + zs[j + 1]) / 2, w: xs[i + 1] - xs[i], d: zs[j + 1] - zs[j],
        h: Math.round(tower ? hMax + rnd() * 26 : hMin + rnd() * (hMax - hMin)), seed: Math.floor(rnd() * 1e6) });
    }
  };
  for (const s of [-1, 1]) fill(split(s < 0 ? -72.5 : 11.5, s < 0 ? -11.5 : 72.5, 2), split(-36.5, 36.5, 3), 14, 44);
  fill(split(-117.5, 117.5, 9), [-81.5, -59.5], 18, 52);
  for (const s of [-1, 1]) fill(s < 0 ? [-117.5, -95.5] : [95.5, 117.5], split(-59.5, 84, 6), 18, 56);
  for (const [a, b] of EDGES) {
    const A = NODES[a], B = NODES[b], horiz = A[1] === B[1], len = horiz ? B[0] - A[0] : B[1] - A[1];
    for (let s = 20; s < len - 10; s += 22) for (const side of [-1, 1]) {
      const off = side * (ROAD_HW + 0.9), p = horiz ? { x: A[0] + s, z: A[1] + off } : { x: A[0] + off, z: A[1] + s };
      if (roadDist(p.x, p.z) < 0.5) continue;
      (horiz && A[1] > 0 && side > 0 && (s / 22 | 0) % 2 ? palms : lamps).push({ ...p, h: horiz ? (side > 0 ? Math.PI : 0) : (side > 0 ? -Math.PI / 2 : Math.PI / 2) });
    }
  }
  for (let x = -88; x <= 88; x += 16) palms.push({ x: x + (rnd() - 0.5) * 3, z: 60.4, h: rnd() * 6.28 });
  return { buildings, lamps, palms };
}

/* Right-hand traffic: the lane from node a to node b runs LANE to the right of the centre line, between the two stop lines. */
function lane(a, b) {
  const A = NODES[a], B = NODES[b], L = hyp(B[0] - A[0], B[1] - A[1]), dx = (B[0] - A[0]) / L, dz = (B[1] - A[1]) / L;
  const ox = -dz * LANE, oz = dx * LANE, m = ROAD_HW + 1;
  return { a, b, dx, dz, len: L - 2 * m, s: { x: A[0] + dx * m + ox, z: A[1] + dz * m + oz }, e: { x: B[0] - dx * m + ox, z: B[1] - dz * m + oz } };
}

export async function createSim(R, { seed = 7 } = {}) {
  const rnd = mulberry(seed * 977 + 1), map = buildMap(seed);
  const world = new R.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = DT;
  const sim = { map, world, cars: [], peds: [], player: null, events: [], time: 0, cash: 0, mode: 'ai', act: null, feed: [],
    human: { mx: 0, mz: 0, run: false, punch: false, kick: false, enter: false, steer: 0, throttle: 0, brake: 0, handbrake: false },
    stats: { kos: 0, shots: 0, stolen: 0, delivered: 0, crashes: 0, knocked: 0, distance: 0 },
    drive: null, ext: null };   // drive = {s, plan} for an outside controller; ext = its latest answer (null: built-in v0)

  // ---- static world -------------------------------------------------------------------------------------
  {
    const X0 = -130, X1 = 130, Z0 = -90, Z1 = 90, nx = (X1 - X0) * 2, nz = (Z1 - Z0) * 2, hts = new Float32Array((nx + 1) * (nz + 1));
    for (let j = 0; j <= nx; j++) for (let i = 0; i <= nz; i++) hts[i + j * (nz + 1)] = groundH(X0 + j / 2, Z0 + i / 2);
    world.createCollider(R.ColliderDesc.heightfield(nz, nx, hts, { x: X1 - X0, y: 1, z: Z1 - Z0 }).setFriction(1).setCollisionGroups(grp(G_WORLD, 0xffff)));
    const box = (x, y, z, hx, hy, hz) => world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.3).setCollisionGroups(grp(G_WORLD, 0xffff)));
    for (const b of map.buildings) box(b.x, b.h / 2, b.z, b.w / 2, b.h / 2, b.d / 2);
    for (const l of map.lamps) box(l.x, 2.5, l.z, 0.11, 2.5, 0.11);
    for (const p of map.palms) box(p.x, 3, p.z, 0.2, 3, 0.2);
    box(0, CURB + 0.55, RAIL_Z, 96, 0.55, 0.08);
  }
  const blocked = (x, z, pad = 0.5) => map.buildings.some(b => Math.abs(x - b.x) < b.w / 2 + pad && Math.abs(z - b.z) < b.d / 2 + pad) || Math.abs(x) > 95 || z < -59 || z > RAIL_Z - 0.4;
  const clearLine = (ax, az, bx, bz) => {   // segment against every building footprint, grown by a shoulder width
    const dx = bx - ax, dz = bz - az;
    return !map.buildings.some(b => {
      let t0 = 0, t1 = 1;
      for (const [o, d, c, h] of [[ax, dx, b.x, b.w / 2 + 0.7], [az, dz, b.z, b.d / 2 + 0.7]]) {
        if (Math.abs(d) < 1e-9) { if (Math.abs(o - c) > h) return false; continue; }
        const u = (c - h - o) / d, v = (c + h - o) / d;
        t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
      }
      return t0 < t1;
    });
  };
  const say = text => { sim.feed.push({ t: sim.time, text }); if (sim.feed.length > 30) sim.feed.shift(); };

  // ---- cars ---------------------------------------------------------------------------------------------
  function makeCar(type, x, z, h, color) {
    const T = CAR_TYPES[type], y = groundH(x, z) + T.clear + T.hy;
    const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, y, z).setRotation(yawQuat(h))
      .setAdditionalMassProperties(T.mass, { x: 0, y: -T.hy * 0.7, z: 0 },
        { x: T.mass * (T.hy * T.hy + T.hz * T.hz) / 3, y: T.mass * (T.hx * T.hx + T.hz * T.hz) / 3, z: T.mass * (T.hx * T.hx + T.hy * T.hy) * 0.6 }, { x: 0, y: 0, z: 0, w: 1 })
      .setLinearDamping(0.03).setAngularDamping(0.4));
    const col = d => world.createCollider(d.setDensity(0).setFriction(0.35).setRestitution(0.12).setCollisionGroups(grp(G_CAR, 0xffff)), body);
    col(R.ColliderDesc.cuboid(T.hx, T.hy, T.hz));
    col(R.ColliderDesc.cuboid(T.cabin[0], T.cabin[1], T.cabin[2]).setTranslation(0, T.hy + T.cabin[1], T.cabin[3]));
    const veh = world.createVehicleController(body), connY = T.r - T.clear - T.hy + SUSP_REST - 9.81 / (4 * SUSP_K);
    [[1, 1], [-1, 1], [1, -1], [-1, -1]].forEach(([sx, sz], i) => {
      veh.addWheel({ x: sx * T.track, y: connY, z: sz * T.wb }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, SUSP_REST, T.r);
      veh.setWheelSuspensionStiffness(i, SUSP_K); veh.setWheelSuspensionCompression(i, 3.2); veh.setWheelSuspensionRelaxation(i, 5.0);
      veh.setWheelMaxSuspensionTravel(i, 0.22); veh.setWheelMaxSuspensionForce(i, T.mass * 30); veh.setWheelFrictionSlip(i, T.grip[i < 2 ? 0 : 1]);
    });
    const c = { id: 'car' + (sim.cars.length + 1), type, T, color, body, veh, connY, x, y, z, h, vx: 0, vz: 0, speed: 0, up: 1,
      steer: 0, throttle: 0, braking: false, skid: 0, damage: 0, dents: [], gen: 0, driver: null, brain: null, mem: {}, stuck: 0, flipped: 0, yieldT: 0, panic: 0,
      susp: [SUSP_REST, SUSP_REST, SUSP_REST, SUSP_REST], spin: [0, 0, 0, 0] };
    sim.cars.push(c);
    return c;
  }
  function applyControls(c, u) {
    const T = c.T, v = c.speed, power = c.damage >= 1 ? 0 : 1 - 0.5 * c.damage;
    c.steer += clamp(clamp(u.steer || 0, -1, 1) - c.steer, -4.5 * DT, 4.5 * DT);
    const ang = -c.steer * T.steer / (1 + Math.abs(v) * 0.05);
    let thr = clamp(u.throttle || 0, -1, 1), brake = clamp(u.brake || 0, 0, 1) * T.brake, force = 0;
    if (thr > 0) force = v < T.top ? thr * T.force * power * (1 - 0.55 * Math.max(0, v) / T.top) : 0;
    else if (thr < 0) { if (v > 1.5) brake = Math.max(brake, -thr * T.brake); else if (v > -8) force = thr * T.force * 0.6 * power; }
    c.throttle = thr; c.braking = brake > 1 || u.handbrake;
    for (let i = 0; i < 4; i++) {
      const front = i < 2;
      c.veh.setWheelSteering(i, front ? ang : 0);
      c.veh.setWheelEngineForce(i, force * T.drive[front ? 0 : 1] / 2);
      c.veh.setWheelBrake(i, u.handbrake && !front ? T.brake * 1.6 : brake * (front ? 0.62 : 0.38));
      if (!front) c.veh.setWheelFrictionSlip(i, u.handbrake ? T.grip[1] * 0.45 : T.grip[1]);
    }
  }
  function readCar(c) {
    const p = c.body.translation(), q = c.body.rotation(), v = c.body.linvel(), T = c.T;
    const fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
    c.x = p.x; c.y = p.y; c.z = p.z; c.q = q; c.h = Math.atan2(fx, fz); c.up = 1 - 2 * (q.x * q.x + q.z * q.z);
    const sh = Math.sin(c.h), ch = Math.cos(c.h), dvx = v.x - c.vx, dvz = v.z - c.vz, hit = hyp(dvx, dvz);
    if (hit > 1.1 && !c.fresh) {   // a jolt no tyre can make is a collision; the dent sits where the push came from
      const lx = -(dvx * ch - dvz * sh) / hit, lz = -(dvx * sh + dvz * ch) / hit, k = Math.min(T.hx / Math.abs(lx || 1e-6), T.hz / Math.abs(lz || 1e-6));
      c.damage = Math.min(1, c.damage + (hit - 1) * 0.045);
      if (c.dents.length < 12) c.dents.push({ x: lx * k, z: lz * k, depth: Math.min(0.32, hit * 0.035) });
      sim.events.push({ type: 'impact', car: c, sev: hit, x: c.x + (lx * k) * ch + (lz * k) * sh, y: c.y, z: c.z - (lx * k) * sh + (lz * k) * ch });
      if (c.driver === sim.player) { sim.stats.crashes++; if (hit > 3) say(`crashed ${c.id} at ${Math.round(Math.abs(c.speed) * 3.6)} km/h`); }
      else if (c.brain && hit > 3) c.panic = 8;
    }
    c.fresh = false; c.vx = v.x; c.vz = v.z; c.speed = v.x * sh + v.z * ch;
    const w = c.body.angvel(), lat = (v.x * ch - v.z * sh) - w.y * T.wb;   // sideways speed of the rear axle
    let ground = 0;
    for (let i = 0; i < 4; i++) { c.susp[i] = c.veh.wheelSuspensionLength(i) ?? SUSP_REST; c.spin[i] = c.veh.wheelRotation(i) ?? 0; ground += c.veh.wheelIsInContact(i) ? 1 : 0; }
    c.skid = ground >= 2 && Math.abs(c.speed) + Math.abs(lat) > 4 ? clamp((Math.abs(lat) - 1.6) / 4, 0, 1) : 0;
    c.flipped = c.up < 0.3 && hyp(v.x, v.z) < 1 ? c.flipped + DT : 0;
    if (c.flipped > 3) place(c, c.x, c.z, c.h);   // nobody can drive a car on its roof: set it back on its wheels
  }
  function place(c, x, z, h) {
    c.body.setTranslation({ x, y: groundH(x, z) + c.T.clear + c.T.hy + 0.05, z }, true); c.body.setRotation(yawQuat(h), true);
    c.body.setLinvel({ x: 0, y: 0, z: 0 }, true); c.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    c.fresh = true; c.flipped = 0; c.stuck = 0; c.steer = 0;
  }
  const local = (c, x, z) => { const dx = x - c.x, dz = z - c.z, sh = Math.sin(c.h), ch = Math.cos(c.h); return [dx * ch - dz * sh, dx * sh + dz * ch]; };
  const door = c => { const o = c.T.hx + 0.65, sh = Math.sin(c.h), ch = Math.cos(c.h); return { x: c.x + o * ch + 0.2 * sh, z: c.z - o * sh + 0.2 * ch }; };

  /* What a driver looks at: the nearest car or person in a 2.6 m corridor ahead, and for the player's car a ray for walls. */
  function ahead(c, wallRay) {
    let best = null;
    const see = (x, z, r, speed, kind) => { const [lx, lz] = local(c, x, z), d = lz - c.T.hz - r; if (d > -1 && d < 30 && Math.abs(lx) < 1.3 + r * 0.5 && (!best || d < best.dist)) best = { dist: Math.max(0, d), speed, kind }; };
    for (const o of sim.cars) if (o !== c) see(o.x, o.z, o.T.hz * 0.8, o.vx * Math.sin(c.h) + o.vz * Math.cos(c.h), 'car');
    for (const p of [...sim.peds, sim.player]) if (p.state !== 'driving' && p !== c.driver) see(p.x, p.z, 0.3, 0, 'ped');
    if (wallRay) {
      const sh = Math.sin(c.h), ch = Math.cos(c.h);
      const hit = world.castRay(new R.Ray({ x: c.x + sh * (c.T.hz + 0.1), y: c.y + 0.2, z: c.z + ch * (c.T.hz + 0.1) }, { x: sh, y: 0, z: ch }), 30, true, undefined, grp(0xffff, G_WORLD));
      if (hit && (!best || hit.timeOfImpact < best.dist)) best = { dist: hit.timeOfImpact, speed: 0, kind: 'wall' };
    }
    return best;
  }
  /* Progress along a polyline path: advances c.seg, returns the aim point `look` metres on and the next corner. */
  function follow(c, look) {
    const P = c.path;
    let i = c.seg, t;
    for (;;) {
      const a = P[i], b = P[i + 1], dx = b.x - a.x, dz = b.z - a.z;
      t = ((c.x - a.x) * dx + (c.z - a.z) * dz) / (dx * dx + dz * dz || 1);
      if (t >= 1 && i < P.length - 2) i++; else break;
    }
    c.seg = i; t = clamp(t, 0, 1);
    let rem = look, j = i, u = t, aim;
    for (;;) {
      const a = P[j], b = P[j + 1], L = hyp(b.x - a.x, b.z - a.z), avail = L * (1 - u);
      if (rem <= avail || j === P.length - 2) { const k = Math.min(1, u + rem / (L || 1)); aim = { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k }; break; }
      rem -= avail; j++; u = 0;
    }
    let turnIn = 999, turn = 'straight', dist = hyp(P[i + 1].x - P[i].x, P[i + 1].z - P[i].z) * (1 - t);
    for (let k = i + 1; k < P.length; k++) {
      const a = P[k - 1], b = P[k], n = P[k + 1];
      if (n && turnIn === 999) { const d = wrap(Math.atan2(n.x - b.x, n.z - b.z) - Math.atan2(b.x - a.x, b.z - a.z)); if (Math.abs(d) > 0.5) { turnIn = dist; turn = d > 0 ? 'left' : 'right'; } }
      if (n) dist += hyp(n.x - b.x, n.z - b.z);
    }
    return { aim, turnIn, turn, left: dist };
  }
  function sensors(c, f, wallRay) {
    const [lx, lz] = local(c, f.aim.x, f.aim.z);
    return { speed: c.speed, headingErr: Math.atan2(-lx, lz) * 180 / Math.PI, aimDist: hyp(lx, lz), turnIn: f.turnIn, turn: f.turn, ahead: ahead(c, wallRay), stuck: c.stuck, t: sim.time };
  }
  function trackStuck(c, wantSpeed) { c.stuck = wantSpeed > 1 && Math.abs(c.speed) < 0.5 ? c.stuck + DT : Math.max(0, c.stuck - DT * 2); }

  function traffic(c) {
    const b = c.brain, P = c.path;
    if (c.seg >= P.length - 3) { const from = b.lane.a, at = b.lane.b, opts = ADJ[at].filter(n => n !== from); b.lane = lane(at, opts[Math.floor(rnd() * opts.length)]); P.push(b.lane.s, b.lane.e); }
    if (c.seg > 4) { P.splice(0, 2); c.seg -= 2; }
    c.yieldT -= DT; c.panic -= DT;
    if (c.yieldT > 0 || c.damage >= 1) return applyControls(c, { brake: 1 });
    const plan = { speed: c.panic > 0 ? 85 : b.cruise }, f = follow(c, 5 + Math.abs(c.speed) * 0.45);
    trackStuck(c, plan.speed);
    applyControls(c, control0(sensors(c, f, false), plan, c.mem));
    if (c.stuck > 14 && hyp(c.x - sim.player.x, c.z - sim.player.z) > 55) respawn(c);
  }
  function respawn(c) {
    for (let n = 0; n < 40; n++) {
      const e = EDGES[Math.floor(rnd() * EDGES.length)], l = rnd() < 0.5 ? lane(e[0], e[1]) : lane(e[1], e[0]), k = rnd(), x = l.s.x + (l.e.x - l.s.x) * k, z = l.s.z + (l.e.z - l.s.z) * k;
      if (hyp(x - sim.player.x, z - sim.player.z) < 60 || sim.cars.some(o => o !== c && hyp(o.x - x, o.z - z) < 12)) continue;
      place(c, x, z, Math.atan2(l.dx, l.dz));
      Object.assign(c, { damage: 0, dents: [], gen: c.gen + 1, color: COLORS[Math.floor(rnd() * COLORS.length)], path: [{ x, z }, l.e], seg: 0, brain: { lane: l, cruise: 30 + rnd() * 14 }, mem: {}, panic: 0, x, z });
      if (!c.driver) { const d = sim.peds.filter(p => p.state === 'walk').sort((p, q) => hyp(q.x - sim.player.x, q.z - sim.player.z) - hyp(p.x - sim.player.x, p.z - sim.player.z))[0]; if (d) seat(d, c); else c.brain = null; }
      return;
    }
  }

  // ---- people -------------------------------------------------------------------------------------------
  const LOOPS = [[[-74.5, -38.5], [-9.5, -38.5], [-9.5, 38.5], [-74.5, 38.5]], [[9.5, -38.5], [74.5, -38.5], [74.5, 38.5], [9.5, 38.5]], [[-93.5, -57.5], [93.5, -57.5], [93.5, 58.5], [-93.5, 58.5]]];
  function makePed(x, z, isPlayer) {
    const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, groundH(x, z) + 0.02, z).lockRotations().setCanSleep(false));
    world.createCollider(R.ColliderDesc.capsule(0.55, 0.28).setTranslation(0, 0.83, 0).setMass(75).setFriction(0).setCollisionGroups(grp(G_PED, G_WORLD | G_CAR | G_PED)), body);
    const p = { id: isPlayer ? 'you' : 'ped' + (sim.peds.length + 1), isPlayer, body, x, y: 0, z, h: rnd() * 6.28, v: 0, state: isPlayer ? 'idle' : 'walk', t: 0, hp: isPlayer ? 100 : 55 + rnd() * 50,
      tough: rnd() < 0.3, seed: Math.floor(rnd() * 1e6), strike: null, cd: 0, mood: null, rag: null, car: null, push: null, lastHit: -99,
      loop: Math.floor(rnd() * 3), wp: 0, dir: rnd() < 0.5 ? 1 : -1, off: (rnd() - 0.5) * 2.4, pace: 1.15 + rnd() * 0.5 };
    return p;
  }
  function move(p, tx, tz, speed) {
    const dx = tx - p.x, dz = tz - p.z, d = hyp(dx, dz);
    if (d > 0.05) p.h += clamp(wrap(Math.atan2(dx, dz) - p.h), -9 * DT, 9 * DT);
    const k = d > 0.05 ? speed / d : 0, vy = p.body.linvel().y;
    p.body.setLinvel({ x: dx * k, y: Math.min(vy, 1), z: dz * k }, true);
    return d;
  }
  const halt = p => p.body.setLinvel({ x: 0, y: Math.min(p.body.linvel().y, 0), z: 0 }, true);
  const face = (p, x, z) => { p.h += clamp(wrap(Math.atan2(x - p.x, z - p.z) - p.h), -10 * DT, 10 * DT); };
  function seat(p, c) { p.state = 'driving'; p.car = c; c.driver = p; p.rag && unrag(p); p.body.setEnabled(false); }
  function unseat(p, c, side = 1) {
    let d = door(c);
    if (side < 0 || blocked(d.x, d.z, 0.4)) d = { x: 2 * c.x - d.x, z: 2 * c.z - d.z };
    p.body.setEnabled(true); p.body.setTranslation({ x: d.x, y: groundH(d.x, d.z) + 0.05, z: d.z }, true); p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    p.x = d.x; p.z = d.z; p.y = groundH(d.x, d.z); p.h = c.h; p.car = null; p.state = p.isPlayer ? 'idle' : 'walk'; p.t = 0; c.driver = null;
  }
  /* Knocked off their feet: the capsule is swapped for six jointed bodies that fall as physics decides. */
  function knock(p, ix, iy, iz) {
    if (p.rag || p.state === 'driving') return;
    const sh = Math.sin(p.h), ch = Math.cos(p.h), base = p.body.translation(), q = yawQuat(p.h), parts = [];
    const part = (lx, ly, shape, mass) => {
      const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(base.x + lx * ch, base.y + ly, base.z - lx * sh).setRotation(q).setLinearDamping(0.15).setAngularDamping(2.2).setLinvel(ix, iy, iz));
      world.createCollider(shape.setMass(mass).setFriction(0.9).setRestitution(0.05).setCollisionGroups(grp(G_RAG, G_WORLD | G_CAR)), b);
      parts.push(b); return b;
    };
    const joint = (a, b, ax, ay, bx, by) => world.createImpulseJoint(R.JointData.spherical({ x: ax, y: ay, z: 0 }, { x: bx, y: by, z: 0 }), a, b, true);
    const torso = part(0, 1.2, R.ColliderDesc.cuboid(0.2, 0.3, 0.12), 40);
    joint(torso, part(0, 1.66, R.ColliderDesc.ball(0.12), 6), 0, 0.33, 0, -0.13);
    for (const s of [1, -1]) {
      joint(torso, part(s * 0.27, 1.17, R.ColliderDesc.capsule(0.24, 0.06), 5), s * 0.25, 0.26, 0, 0.29);
      joint(torso, part(s * 0.1, 0.45, R.ColliderDesc.capsule(0.36, 0.08), 12), s * 0.1, -0.3, 0, 0.45);
    }
    torso.setAngvel({ x: iz * 1.4, y: (rnd() - 0.5) * 4, z: -ix * 1.4 }, true);
    p.body.setEnabled(false); p.rag = parts; p.state = 'down'; p.t = 0; p.strike = null;
  }
  function unrag(p) {
    const t = p.rag[0].translation();
    for (const b of p.rag) world.removeRigidBody(b);
    p.rag = null;
    let x = t.x, z = t.z;
    if (blocked(x, z, 0.3)) { x = p.x; z = p.z; }
    p.body.setEnabled(true); p.body.setTranslation({ x, y: groundH(x, z) + 0.03, z }, true); p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  }
  function startStrike(p, type) { if (!p.strike && p.cd <= 0 && (p.state === 'idle' || p.state === 'fight')) { p.strike = { type, t: 0, hit: false }; p.cd = type === 'kick' ? 0.75 : 0.42; } }
  function landStrike(att) {
    const kick = att.strike.type === 'kick', range = kick ? 1.55 : 1.3;
    for (const o of [...sim.peds, sim.player]) {
      if (o === att || o.rag || o.state === 'driving' || o.state === 'entering') continue;
      const dx = o.x - att.x, dz = o.z - att.z, d = hyp(dx, dz);
      if (d > range || Math.abs(wrap(Math.atan2(dx, dz) - att.h)) > 1.0) continue;
      const nx = dx / (d || 1), nz = dz / (d || 1);
      o.hp -= (att.isPlayer ? (kick ? 26 : 16) : (kick ? 12 : 7)); o.lastHit = sim.time;
      sim.events.push({ type: 'hit', kick, x: o.x - nx * 0.25, y: o.y + (kick ? 1.0 : 1.5), z: o.z - nz * 0.25 });
      if (o.hp <= 0 || (kick && (o.state === 'stagger' || o.hp < 35))) {
        knock(o, nx * (kick ? 4.5 : 3.2), 2.2, nz * (kick ? 4.5 : 3.2));
        if (o.hp <= 0) att.isPlayer ? knockedOut(o) : say(`${att.id} knocked you out`);
      } else { o.state = 'stagger'; o.t = 0; o.strike = null; o.push = { x: nx * (kick ? 3.4 : 2.2), z: nz * (kick ? 3.4 : 2.2) }; }
      if (att.isPlayer) provoke(o);
      return;
    }
  }
  const GUN_RANGE = 22, GUN_DAMAGE = 34;   // two or three rounds put a person down
  function clearShot(p, o) { const n = Math.ceil(hyp(o.x - p.x, o.z - p.z)); for (let i = 1; i < n; i++) if (blocked(p.x + (o.x - p.x) * i / n, p.z + (o.z - p.z) * i / n, 0.1)) return false; return true; }
  function fire(p, o) {
    const d = hyp(o.x - p.x, o.z - p.z) || 1, nx = (o.x - p.x) / d, nz = (o.z - p.z) / d;
    o.hp -= GUN_DAMAGE; o.lastHit = sim.time; sim.stats.shots++;
    sim.events.push({ type: 'shot', fx: p.x + nx * 0.5, fy: p.y + 1.4, fz: p.z + nz * 0.5, x: o.x, y: o.y + 1.3, z: o.z });
    if (o.hp <= 0) { knock(o, nx * 5, 1.8, nz * 5); knockedOut(o); } else { o.state = 'stagger'; o.t = 0; o.strike = null; o.push = { x: nx * 1.5, z: nz * 1.5 }; }
    provoke(o);
  }
  function knockedOut(o) { const loot = o.wallet; o.wallet = 0; sim.cash += loot; sim.stats.kos++; say(`knocked out ${o.id}, took $${loot}`); sim.events.push({ type: 'cash', amount: loot }); }
  /* Violence has witnesses: the victim and anyone tough nearby fight back, everyone else runs. */
  function provoke(victim) {
    if (!victim.isPlayer) victim.mood = victim.tough ? 'fight' : 'flee';
    for (const p of sim.peds) {
      if (p === victim || p.rag || p.state === 'driving' || hyp(p.x - sim.player.x, p.z - sim.player.z) > 15) continue;
      p.mood = p.tough && rnd() < 0.5 ? 'fight' : 'flee';
      if (p.state === 'walk') { p.state = p.mood; p.t = 0; }
    }
  }
  function pedBrain(p) {
    const P = sim.player, dP = hyp(P.x - p.x, P.z - p.z);
    p.t += DT; p.cd -= DT;
    switch (p.state) {
      case 'walk': {
        const L = LOOPS[p.loop], w = L[p.wp], c = [(L[0][0] + L[2][0]) / 2, (L[0][1] + L[2][1]) / 2];
        const tx = w[0] + Math.sign(w[0] - c[0]) * p.off * (p.loop === 2 ? -1 : 1), tz = w[1] + Math.sign(w[1] - c[1]) * p.off * (p.loop === 2 ? -1 : 1);
        if (move(p, tx, tz, p.pace) < 1) p.wp = (p.wp + p.dir + 4) % 4;
        p.v = p.pace; break;
      }
      case 'flee': {
        let ax = p.x - P.x, az = p.z - P.z; const d = hyp(ax, az) || 1; ax /= d; az /= d;
        if (blocked(p.x + ax * 2.5, p.z + az * 2.5)) [ax, az] = blocked(p.x - az * 2.5, p.z + ax * 2.5) ? [az, -ax] : [-az, ax];   // slide along the wall
        move(p, p.x + ax * 5, p.z + az * 5, 4.4); p.v = 4.4;
        if (p.t > 7 && dP > 25 || p.t > 14) { p.state = 'walk'; p.mood = null; p.wp = nearestWp(p); }
        break;
      }
      case 'fight':
        if (P.state === 'driving' || P.rag || p.hp < 22 || p.t > 25 || dP > 30) { p.state = p.hp < 22 ? 'flee' : 'walk'; p.mood = null; p.t = 0; p.wp = nearestWp(p); break; }
        if (dP > 1.05) { move(p, P.x, P.z, 3.5); p.v = 3.5; } else { halt(p); face(p, P.x, P.z); p.v = 0; if (p.cd <= 0) { startStrike(p, rnd() < 0.72 ? 'punch' : 'kick'); p.cd += 0.4 + rnd() * 0.6; } }
        break;
      case 'stagger':
        p.body.setLinvel({ x: p.push.x * (1 - p.t / 0.4), y: 0, z: p.push.z * (1 - p.t / 0.4) }, true); p.v = 0;
        if (p.t > 0.4) { p.state = p.mood || 'walk'; p.t = 0; }
        break;
      case 'down':
        if (p.t > (p.hp <= 0 ? 22 : 3.2)) { if (p.hp <= 0) { p.hp = 40; p.mood = 'flee'; } unrag(p); p.state = 'getup'; p.t = 0; }
        break;
      case 'getup': halt(p); p.v = 0; if (p.t > 1.1) { p.state = p.mood || 'walk'; p.t = 0; p.wp = nearestWp(p); } break;
    }
  }
  const nearestWp = p => { const L = LOOPS[p.loop]; let b = 0; L.forEach((w, i) => { if (hyp(w[0] - p.x, w[1] - p.z) < hyp(L[b][0] - p.x, L[b][1] - p.z)) b = i; }); return b; };
  function strikes(p) {
    if (!p.strike) return;
    const s = p.strike; s.t += DT;
    if (!s.hit && s.t >= (s.type === 'kick' ? 0.24 : 0.14)) { s.hit = true; landStrike(p); }
    if (p.strike && s.t >= (s.type === 'kick' ? 0.52 : 0.32)) p.strike = null;
  }

  // ---- the player: human input or the AI's current action ------------------------------------------------
  function resolve(name) {
    if (name && typeof name === 'object' && isFinite(name.x) && isFinite(name.z)) return { kind: 'point', x: +name.x, z: +name.z };
    const key = String(name ?? '').trim().toLowerCase().replace(/\s+/g, '_');
    const car = sim.cars.find(c => c.id === key), ped = sim.peds.find(p => p.id === key), place = PLACES.find(p => p.name === key);
    return car ? { kind: 'car', car } : ped ? { kind: 'ped', ped } : place ? { kind: 'place', place, x: place.x, z: place.z } : null;
  }
  const ACTIONS = ['walk_to', 'run_to', 'attack', 'shoot', 'enter_vehicle', 'exit_vehicle', 'drive_to', 'ram', 'flee', 'wait'];
  sim.setAction = ({ action, target, speed }) => {
    const P = sim.player, tgt = resolve(target), a = { name: action, target: tgt && (tgt.car?.id || tgt.ped?.id || tgt.place?.name) || null, tgt, speed: clamp(+speed || 50, 10, 140), status: 'running', t: 0, why: '' };
    const fail = why => { a.status = 'failed'; a.why = why; };
    if (!ACTIONS.includes(action)) fail(`unknown action, use one of ${ACTIONS.join(', ')}`);
    else if (['walk_to', 'run_to', 'drive_to'].includes(action) && !tgt) fail('unknown target, use an id from cars, people or places');
    else if ((action === 'attack' || action === 'shoot') && tgt?.kind !== 'ped') fail(`${action} needs a person id`);
    else if (action === 'enter_vehicle' && tgt?.kind !== 'car') fail('enter_vehicle needs a car id');
    else if (action === 'ram' && !(tgt?.kind === 'car' || tgt?.kind === 'ped')) fail('ram needs a car or person id');
    else if ((action === 'drive_to' || action === 'ram') && !P.car) fail('you are on foot: enter a vehicle first');
    else if (action === 'enter_vehicle' && P.car === tgt.car) { a.status = 'done'; }
    P.path = null; P.foot = null;
    sim.act = a;
    return a;
  };
  const tpos = t => (t.kind === 'car' ? t.car : t.kind === 'ped' ? t.ped : t);

  function footNav(P, x, z, speed) {   // straight when nothing is in the way, else to the last street corner in sight on the way (re-planned twice a second)
    if (!P.foot || sim.time - P.foot.at > 0.5) {
      let via = null;
      if (!clearLine(P.x, P.z, x, z)) {
        const seen = n => clearLine(P.x, P.z, NODES[n][0], NODES[n][1]), goalSeen = n => clearLine(x, z, NODES[n][0], NODES[n][1]);
        const q = NODES.map((_, n) => n).filter(seen).map(n => [n]), done = new Set(q.map(r => r[0]));
        while (q.length) { const r = q.shift(), n = r[r.length - 1]; if (goalSeen(n)) { via = NODES[r.filter(seen).pop()]; break; } for (const m of ADJ[n]) if (!done.has(m)) { done.add(m); q.push([...r, m]); } }
      }
      P.foot = { at: sim.time, via };
    }
    const v = P.foot.via;
    return v ? (move(P, v[0], v[1], speed), hyp(x - P.x, z - P.z)) : move(P, x, z, speed);
  }
  function enterStep(P, c) {   // run to where the driver's door will be; a driver brakes for someone stepping up to the car
    const d = door(c), dist = hyp(d.x - P.x, d.z - P.z), lead = c.brain && Math.abs(c.speed) > 3 ? Math.min(3, dist / 5.2) : 0;
    if (dist < 12 && c.brain) c.yieldT = 1.2;
    if (dist > 1.25 || Math.abs(c.speed) > 3) { footNav(P, d.x + c.vx * lead, d.z + c.vz * lead, 5.2); P.v = 5.2; return false; }
    halt(P); P.state = 'entering'; P.t = 0; P.car = c; return true;
  }
  function exitCar(P) {
    const c = P.car;
    if (Math.abs(c.speed) > 3) return false;
    unseat(P, c); c.brain = null; applyControls(c, { handbrake: true }); sim.drive = null;
    return true;
  }
  function planRoute(c, goal) {   // lanes from where the car is to the goal's road point, never reversing at a node
    if (hyp(goal.x - c.x, goal.z - c.z) < 14) return [{ x: c.x, z: c.z }, { x: goal.x, z: goal.z }];   // as good as there: no lanes (a car parked by the goal was sent round the block)
    let best = null;
    for (const [a, b] of [...EDGES, ...EDGES.map(e => [e[1], e[0]])]) {
      const l = lane(a, b), k = clamp(((c.x - l.s.x) * l.dx + (c.z - l.s.z) * l.dz), 0, l.len), px = l.s.x + l.dx * k, pz = l.s.z + l.dz * k;
      const score = hyp(c.x - px, c.z - pz) + (Math.sin(c.h) * l.dx + Math.cos(c.h) * l.dz < 0 ? 30 : 0);
      if (!best || score < best.score) best = { l, k, score };
    }
    let ge = null;
    for (const [u, v] of EDGES) {
      const A = NODES[u], B = NODES[v], L = hyp(B[0] - A[0], B[1] - A[1]), k = clamp(((goal.x - A[0]) * (B[0] - A[0]) + (goal.z - A[1]) * (B[1] - A[1])) / L, 0, L), d = hyp(goal.x - A[0] - (B[0] - A[0]) * k / L, goal.z - A[1] - (B[1] - A[1]) * k / L);
      if (!ge || d < ge.d) ge = { u, v, d };
    }
    const along = l => clamp((goal.x - l.s.x) * l.dx + (goal.z - l.s.z) * l.dz, 0, l.len), pt = (l, k) => ({ x: l.s.x + l.dx * k, z: l.s.z + l.dz * k });
    const { l: L0, k: k0 } = best, path = [{ x: c.x, z: c.z }, pt(L0, Math.min(L0.len, k0 + 7))];
    const same = (L0.a === ge.u && L0.b === ge.v) || (L0.a === ge.v && L0.b === ge.u);
    if (same && along(L0) > k0 + 7) return [...path, pt(L0, along(L0))];
    if (same) {   // the goal is behind on this very street: turn round rather than lap the block
      const R = lane(L0.b, L0.a), kr = clamp((c.x - R.s.x) * R.dx + (c.z - R.s.z) * R.dz, 0, R.len);
      if (along(R) > kr + 7) return [{ x: c.x, z: c.z }, pt(R, kr + 7), pt(R, along(R))];
    }
    const key = (a, b) => a * 8 + b, prev = new Map([[key(L0.a, L0.b), null]]), q = [[L0.a, L0.b]];
    while (q.length) {
      const [a, b] = q.shift();
      for (const n of ADJ[b]) {
        if (n === a || prev.has(key(b, n))) continue;
        prev.set(key(b, n), [a, b]);
        if ((b === ge.u && n === ge.v) || (b === ge.v && n === ge.u)) {
          const hops = [[b, n]];
          for (let p = prev.get(key(b, n)); p && prev.get(key(p[0], p[1])); p = prev.get(key(p[0], p[1]))) hops.unshift(p);
          path.push(L0.e);
          hops.forEach(([s, e], i) => { const l = lane(s, e); path.push(l.s, i === hops.length - 1 ? pt(l, along(l)) : l.e); });
          return path;
        }
        q.push([b, n]);
      }
    }
    return [...path, { x: goal.x, z: goal.z }];
  }
  function autoDrive(P, a, goal, direct) {
    const c = P.car;
    // a route is planned to where the goal was: a moving car or person gets a new one every 12 m it moves
    if (!P.path || (!direct && (c.stuck > 6 || hyp(goal.x - P.goalAt.x, goal.z - P.goalAt.z) > 12))) { c.path = P.path = direct ? [{ x: c.x, z: c.z }, { x: goal.x, z: goal.z }] : planRoute(c, goal); P.goalAt = { x: goal.x, z: goal.z }; c.seg = 0; c.stuck = Math.min(c.stuck, 1.3); }
    if (direct) { c.path[1].x = goal.x; c.path[1].z = goal.z; }
    const f = follow(c, 5 + Math.abs(c.speed) * 0.4), plan = { speed: direct ? a.speed : Math.min(a.speed, 6 + f.left * 2.2), mode: a.name };
    trackStuck(c, plan.speed);
    const s = sensors(c, f, true);
    if (direct && s.ahead && s.ahead.kind !== 'wall' && s.ahead.dist < 25) s.ahead = null;   // ramming: the thing ahead is the point
    // held up behind something that will not move (a wreck, a jam): no queueing here, shove through for a few seconds
    if (s.ahead && s.ahead.kind !== 'wall' && s.ahead.speed < 1 && c.stuck > 0.6) P.shove = 4;
    if ((P.shove = (P.shove || 0) - DT) > 0 && s.ahead && s.ahead.kind !== 'wall') s.ahead = null;
    sim.drive = { s, plan };
    applyControls(c, sim.ext || control0(s, plan, c.mem));
    return f.left;
  }
  function playerAI(P) {
    const a = sim.act;
    if (!a || a.status !== 'running') { P.car ? applyControls(P.car, { brake: 1 }) : halt(P); P.v = 0; sim.drive = null; return; }
    a.t += DT;
    const done = () => { a.status = 'done'; }, fail = why => { a.status = 'failed'; a.why = why; };
    const onFoot = ['walk_to', 'run_to', 'attack', 'shoot', 'enter_vehicle', 'exit_vehicle'].includes(a.name);
    if (P.car && onFoot) {   // asked for something on foot while driving: stop and get out first
      if (a.name === 'enter_vehicle' && hyp(a.tgt.car.x - P.car.x, a.tgt.car.z - P.car.z) > 20) {   // swapping cars: drive up to the other one
        autoDrive(P, a, a.tgt.car, false);
        if (a.t > 90) fail('could not reach the car');
        return;
      }
      applyControls(P.car, { brake: 1 }); sim.drive = null;
      if (exitCar(P) && a.name === 'exit_vehicle') done();
      return;
    }
    const T = a.tgt && tpos(a.tgt);
    switch (a.name) {
      case 'walk_to': case 'run_to': {
        const sp = a.name === 'run_to' ? 5.2 : 2.3; P.v = sp;
        if (footNav(P, T.x, T.z, sp) < (a.tgt.kind === 'point' || a.tgt.kind === 'place' ? 1.5 : 2.5)) done(); else if (a.t > 60) fail('took too long');
        break;
      }
      case 'attack': {
        const o = a.tgt.ped, d = hyp(o.x - P.x, o.z - P.z);
        if (o.state === 'driving') return fail(`${o.id} is inside a car`);
        if (o.rag) { halt(P); P.v = 0; return o.hp <= 0 ? done() : a.t > 30 ? fail('took too long') : undefined; }
        if (a.t > 30) return fail('took too long');
        if (d > 1.05) { footNav(P, o.x, o.z, 5.2); P.v = 5.2; } else { halt(P); face(P, o.x, o.z); P.v = 0; startStrike(P, o.state === 'stagger' || (a.n = (a.n || 0) + 1) % 3 === 0 ? 'kick' : 'punch'); }
        break;
      }
      case 'shoot': {   // pistol, hitscan: close to range with a clear line, then a round every 0.45 s
        const o = a.tgt.ped;
        if (o.state === 'driving') return fail(`${o.id} is inside a car`);
        if (o.rag) { halt(P); P.v = 0; return o.hp <= 0 ? done() : a.t > 30 ? fail('took too long') : undefined; }
        if (a.t > 30) return fail('took too long');
        if (hyp(o.x - P.x, o.z - P.z) > GUN_RANGE || !clearShot(P, o)) { footNav(P, o.x, o.z, 5.2); P.v = 5.2; break; }
        halt(P); face(P, o.x, o.z); P.v = 0;
        if ((a.cd = (a.cd || 0) - DT) <= 0) { a.cd = 0.45; fire(P, o); }
        break;
      }
      case 'enter_vehicle':
        if (a.tgt.car.brain && (a.chase = (a.chase || 0) + DT) > 25) return fail('could not catch the car: try a parked one or one coming towards you');
        enterStep(P, a.tgt.car); break;
      case 'exit_vehicle': done(); break;
      case 'drive_to': {
        const goal = a.tgt.kind === 'place' ? { x: a.tgt.place.road[0], z: a.tgt.place.road[1] } : T, left = autoDrive(P, a, goal, false);
        if (left < 9 && Math.abs(P.car.speed) < 1.5) { applyControls(P.car, { brake: 1 }); done(); deliver(P.car, a.tgt); } else if (a.t > 120) fail('took too long');
        break;
      }
      case 'ram': {
        autoDrive(P, a, T, true);
        if (hyp(T.x - P.car.x, T.z - P.car.z) < 5.5 && (a.tgt.kind === 'ped' ? a.tgt.ped.rag : sim.events.some(e => e.type === 'impact' && e.car === P.car))) done();
        else if (a.t > 20) fail('could not reach it');
        break;
      }
      case 'flee': {
        const foes = sim.peds.filter(p => p.state === 'fight'), near = foes.sort((p, q) => hyp(p.x - P.x, p.z - P.z) - hyp(q.x - P.x, q.z - P.z))[0];
        if (!near || hyp(near.x - P.x, near.z - P.z) > 32) { P.car ? applyControls(P.car, { brake: 1 }) : halt(P); return done(); }
        const far = NODES.map(n => ({ x: n[0], z: n[1] })).sort((m, n) => hyp(n.x - near.x, n.z - near.z) - hyp(m.x - near.x, m.z - near.z))[0];
        if (P.car) autoDrive(P, a, far, false); else { footNav(P, far.x, far.z, 5.2); P.v = 5.2; }
        if (a.t > 40) fail('took too long');
        break;
      }
      case 'wait': P.car ? applyControls(P.car, { brake: 1 }) : halt(P); P.v = 0; if (a.t > 2) done(); break;
    }
  }
  function deliver(c, tgt) {
    if (tgt.kind !== 'place' || tgt.place.name !== 'chop_shop' || c.stolen !== true) return;
    const pay = Math.round(c.T.value * (1 - 0.7 * c.damage) / 10) * 10;
    sim.cash += pay; sim.stats.delivered++; say(`sold ${c.id} (${c.color} ${c.type}) at the chop shop for $${pay}`); sim.events.push({ type: 'cash', amount: pay });
    unseat(sim.player, c); c.stolen = false; sim.drive = null;
    respawn(c);
  }
  function playerHuman(P) {
    const u = sim.human;
    if (P.car) {
      if (u.enter) { u.enter = false; exitCar(P); return; }
      applyControls(P.car, u);
      const tgt = PLACES[0];
      if (P.car.stolen && hyp(P.car.x - tgt.road[0], P.car.z - tgt.road[1]) < 9 && Math.abs(P.car.speed) < 1.5) deliver(P.car, { kind: 'place', place: tgt });
      return;
    }
    if (u.enter) { u.enter = false; const c = sim.cars.map(c => ({ c, d: hyp(door(c).x - P.x, door(c).z - P.z) })).sort((a, b) => a.d - b.d)[0]; P.entering = c && c.d < 7 ? c.c : null; }
    const moving = hyp(u.mx, u.mz) > 0.1;
    if (P.entering && !moving) { if (enterStep(P, P.entering)) P.entering = null; return; }
    P.entering = null;
    if (moving) { P.v = u.run ? 5.2 : 2.3; move(P, P.x + u.mx * 4, P.z + u.mz * 4, P.v); } else { halt(P); P.v = 0; }
    if (u.punch) startStrike(P, 'punch'); else if (u.kick) startStrike(P, 'kick');
    u.punch = u.kick = false;
  }
  function playerStep(P) {
    P.t += DT; P.cd -= DT;
    if (P.hp < 100 && sim.time - P.lastHit > 6 && !P.rag) P.hp = Math.min(100, P.hp + 2.5 * DT);
    switch (P.state) {
      case 'entering':
        halt(P); face(P, P.car.x, P.car.z);
        if (P.t > 0.65) {
          const c = P.car, old = c.driver;
          if (Math.abs(c.speed) > 4 || hyp(door(c).x - P.x, door(c).z - P.z) > 2.2) { P.state = 'idle'; P.car = null; break; }
          if (old) { unseat(old, c); const sh = Math.sin(c.h), ch = Math.cos(c.h); old.hp -= 8; knock(old, ch * 3.2, 1.6, -sh * 3.2); old.mood = old.tough ? 'fight' : 'flee'; provoke(old); }
          seat(P, c); c.brain = null; c.mem = {}; c.yieldT = 0; c.panic = 0;
          if (!c.stolen) { c.stolen = true; sim.stats.stolen++; say(old ? `pulled ${old.id} out and stole ${c.id} (${c.color} ${c.type})` : `stole parked ${c.id} (${c.color} ${c.type})`); sim.events.push({ type: 'steal', car: c }); }
          if (sim.act?.name === 'enter_vehicle' && sim.act.status === 'running') sim.act.status = 'done';
        }
        return;
      case 'stagger':
        P.body.setLinvel({ x: P.push.x * (1 - P.t / 0.35), y: 0, z: P.push.z * (1 - P.t / 0.35) }, true); P.v = 0;
        if (P.t > 0.35) { P.state = 'idle'; P.t = 0; }
        return;
      case 'down':
        if (P.t > (P.hp <= 0 ? 4.5 : 2.4)) {
          unrag(P); P.state = 'getup'; P.t = 0;
          if (P.hp <= 0) {   // knocked out: wake up outside the hotel, lighter in the pocket
            const fine = Math.min(sim.cash, 150), h = PLACES[2];
            sim.cash -= fine; sim.stats.knocked++; P.hp = 100; say(`you were knocked out and lost $${fine}`);
            P.body.setTranslation({ x: h.x + 1, y: groundH(h.x, h.z) + 0.05, z: h.z }, true); sim.events.push({ type: 'respawn' });
            for (const p of sim.peds) if (p.state === 'fight') { p.state = 'walk'; p.mood = null; p.wp = nearestWp(p); }
            if (sim.act) { sim.act.status = 'failed'; sim.act.why = 'you were knocked out'; }
          }
        }
        return;
      case 'getup': halt(P); P.v = 0; if (P.t > 0.9) { P.state = 'idle'; P.t = 0; } return;
    }
    sim.mode === 'ai' ? playerAI(P) : playerHuman(P);
  }

  // ---- population -----------------------------------------------------------------------------------------
  const wallet = n => n % 4 === 0 ? 500 + (n * 37 % 8) * 100 : 20 + (n * 37 % 12) * 10;   // every fourth person carries real money, so a fight can pay like a car
  const P0 = sim.player = makePed(-88, 30, true);
  P0.h = Math.PI / 2;
  for (let i = 0; i < 16; i++) {
    const p = makePed(0, 0, false), L = LOOPS[p.loop], w = L[p.wp], n = L[(p.wp + 3) % 4], k = rnd();
    p.x = n[0] + (w[0] - n[0]) * k; p.z = n[1] + (w[1] - n[1]) * k; p.wp = p.dir > 0 ? p.wp : (p.wp + 3) % 4;
    p.body.setTranslation({ x: p.x, y: groundH(p.x, p.z) + 0.03, z: p.z }, true);
    p.wallet = wallet(i); sim.peds.push(p);
  }
  const types = ['sedan', 'sport', 'suv', 'sedan', 'sport', 'sedan', 'suv'];
  for (const [x, z, h, type] of [[-50, -41.8, Math.PI / 2, 'sport'], [30, -41.8, Math.PI / 2, 'sedan'], [-30, -54.2, -Math.PI / 2, 'suv'], [55, 41.8, -Math.PI / 2, 'sport'], [-90.2, 8, 0, 'sedan'], [6.2, -15, Math.PI, 'suv'], [77.8, 20, 0, 'sedan']])
    makeCar(type, x, z, h, COLORS[Math.floor(rnd() * COLORS.length)]);
  types.forEach((type, i) => {
    const e = EDGES[i % EDGES.length], l = i % 2 ? lane(e[0], e[1]) : lane(e[1], e[0]), k = 0.25 + rnd() * 0.5, x = l.s.x + l.dx * l.len * k, z = l.s.z + l.dz * l.len * k;
    const c = makeCar(type, x, z, Math.atan2(l.dx, l.dz), COLORS[Math.floor(rnd() * COLORS.length)]), d = makePed(x, z, false);
    d.wallet = wallet(i + 1); sim.peds.push(d); seat(d, c);
    Object.assign(c, { path: [{ x, z }, l.e], seg: 0, brain: { lane: l, cruise: 30 + rnd() * 14 } });
  });
  for (const c of sim.cars) if (!c.brain) applyControls(c, { handbrake: true });

  // ---- one 60 Hz tick ---------------------------------------------------------------------------------------
  sim.step = () => {
    sim.time += DT; sim.events.length = 0;
    const P = sim.player;
    for (const p of sim.peds) if (p.state !== 'driving') pedBrain(p);
    playerStep(P);
    for (const p of [...sim.peds, P]) strikes(p);
    for (const c of sim.cars) {
      if (c.brain && c.driver && c.driver !== P) traffic(c);
      else if (!c.driver) applyControls(c, { handbrake: true });
      else if (c.body.isSleeping()) c.body.wakeUp();   // a parked car sleeps; engine force alone does not wake it
      if (!c.body.isSleeping()) c.veh.updateVehicle(DT, undefined, grp(0xffff, G_WORLD));
    }
    world.step();
    for (const c of sim.cars) readCar(c);
    if (P.car && P.state === 'driving') sim.stats.distance += Math.abs(P.car.speed) * DT;
    for (const p of [...sim.peds, P]) {
      if (p.state === 'driving') { p.x = p.car.x; p.z = p.car.z; p.y = p.car.y; p.h = p.car.h; continue; }
      const t = (p.rag ? p.rag[0] : p.body).translation();
      p.x = t.x; p.z = t.z; p.y = p.rag ? t.y : t.y;
      if (p.rag || p.state === 'entering') continue;
      for (const c of sim.cars) {   // run over: thrown the way the car was going
        const sp = hyp(c.vx, c.vz); if (sp < 3.2) continue;
        const [lx, lz] = local(c, p.x, p.z);
        if (Math.abs(lx) > c.T.hx + 0.3 || Math.abs(lz) > c.T.hz + 0.3) continue;
        p.hp -= (sp - 2) * 7; p.lastHit = sim.time;
        knock(p, c.vx * 0.9, 2.5 + sp * 0.12, c.vz * 0.9);
        sim.events.push({ type: 'hit', kick: true, x: p.x, y: p.y + 1, z: p.z });
        if (c.driver === P && !p.isPlayer) { provoke(p); if (p.hp <= 0) knockedOut(p); else say(`ran over ${p.id}`); }
        if (p.isPlayer) say(`hit by ${c.id}`);
        break;
      }
    }
  };

  /* The world as the model gets it: what is near, what it is doing, what just happened. Directions are compass
     points matching the north-up map in its image. */
  sim.describe = () => {
    const P = sim.player, a = sim.act, rel = o => ({ dist: Math.round(hyp(o.x - P.x, o.z - P.z)), dir: compass(o.x - P.x, o.z - P.z) });
    const by = (list, n) => list.map(o => ({ o, d: hyp(o.x - P.x, o.z - P.z) })).sort((p, q) => p.d - q.d).slice(0, n).map(e => e.o);
    return {
      t: Math.round(sim.time), cash: sim.cash, health: Math.round(Math.max(0, P.hp)), state: P.rag ? 'knocked down' : P.car && P.state === 'driving' ? 'driving' : 'on foot',
      car: P.car && P.state === 'driving' ? { id: P.car.id, type: P.car.type, kmh: Math.round(P.car.speed * 3.6), damage: Math.round(P.car.damage * 100), stolen: !!P.car.stolen } : null,
      doing: a ? { action: a.name, target: a.target, status: a.status, ...(a.why && { problem: a.why }), secs: Math.round(a.t) } : null,
      cars: by(sim.cars.filter(c => c !== P.car), 7).map(c => ({ id: c.id, type: c.type, color: c.color, ...rel(c), state: c.damage >= 1 ? 'wrecked' : c.driver ? 'driving' : 'parked', value: Math.round(c.T.value * (1 - 0.7 * c.damage)) })),
      people: by(sim.peds.filter(p => p.state !== 'driving'), 7).map(p => ({ id: p.id, ...rel(p), cash: p.wallet, state: p.rag ? (p.hp <= 0 ? 'knocked out' : 'down') : p.state === 'fight' ? 'attacking you' : p.state === 'flee' ? 'running away' : 'walking' })),
      places: PLACES.map(p => ({ name: p.name, ...rel(p) })),
      events: sim.feed.slice(-4).map(f => f.text),
    };
  };
  sim.say = say;
  for (const c of sim.cars) readCar(c);
  return sim;
}
