/* Vultr City simulation: map, physics, people, cars and the one gamepad every player writes. No rendering in here.
   Why separate: the rules (stealing, fighting, driving, shooting) run unchanged in node
   (test/sim.test.mjs), so they are tested on the VPS where no GPU or browser may run.
   Physics is Rapier (Rust compiled to wasm): raycast-vehicle suspension, rigid-body ragdolls, a heightfield
   ground with real curbs. Conventions: metres, y up, +z south (the sea), heading h faces (sin h, cos h),
   a car's left side is local +x. */
import { control as control0 } from './controller0.js';
import { createToys, SLOTS } from './toys.js';
import { addPolice } from './police.js';
import { createSpecials } from './specials.js';

export const ROAD_HW = 7.5, CURB = 0.13, LANE = 1.9;
/* The layout below is authored on the round-4 grid (roads at x -84/0/84, z -48/48) and squeezed onto a tighter one
   (Jonas 27 Nov: "more compact with the same amount of stuff around, so players meet easily"). Anything within a
   sidewalk of a road centre keeps its distance to that road, so lanes, curbs, kiosks and shop fronts line up as before;
   the blocks between roads shrink and everything beyond the outer roads moves in rigidly. */
const BAND = ROAD_HW + 4, GRID_X = [[-84, -62], [0, 0], [84, 62]], GRID_Z = [[-48, -38], [48, 38]];
const squeeze1 = (v, grid) => {
  for (let i = 0; i < grid.length; i++) {
    const [f, t] = grid[i];
    if (v > f + BAND) continue;
    if (v >= f - BAND || !i) return v + t - f;
    const [f0, t0] = grid[i - 1], k = (v - f0 - BAND) / (f - f0 - 2 * BAND);
    return t0 + BAND + k * (t - t0 - 2 * BAND);
  }
  return v + grid.at(-1)[1] - grid.at(-1)[0];
};
export const sqx = x => squeeze1(x, GRID_X), sqz = z => squeeze1(z, GRID_Z), sq = (x, z) => [sqx(x), sqz(z)];
export const RAIL_Z = sqz(61.8), EDGE_X = sqx(96);
export const DANCE = { x: -43, z: -2, r: 4 };   // the park's dance floor (Jonas 22:13): anyone standing on it dances, drawn by world.js + actors.js
export const NODES = [[-84, -48], [0, -48], [84, -48], [-84, 48], [0, 48], [84, 48]].map(([x, z]) => sq(x, z));
export const EDGES = [[0, 1], [1, 2], [3, 4], [4, 5], [0, 3], [1, 4], [2, 5]];
const ADJ = NODES.map((_, i) => EDGES.filter(e => e.includes(i)).map(e => (e[0] === i ? e[1] : e[0])));
/* Handling per type (test/handling.mjs prints what it adds up to): k = spring rate per kg, roll = how high the weight
   sits for leaning, squat and dive (Rapier's ray-cast wheels push at the centre of mass, so a car never leans by itself),
   grip = [front, rear] peak tyre grip, slide = the share of it left once a tyre slides past its peak (below 1 a slide
   keeps going until you catch it: that is what makes a drift), fade = how much the wheel's lock shrinks with speed. */
export const CAR_TYPES = {
  sedan: { hx: 0.92, hy: 0.40, hz: 2.25, cabin: [0.78, 0.30, 1.15, -0.15], clear: 0.17, mass: 1400, force: 6500, top: 44, brake: 95, steer: 0.62, wb: 1.38, track: 0.80, r: 0.33, drive: [1, 0], grip: [1.05, 1.0], slide: 0.72, k: 26, roll: 0.3, fade: 0.04, value: 900 },
  sport: { hx: 0.96, hy: 0.34, hz: 2.20, cabin: [0.76, 0.26, 0.95, -0.30], clear: 0.13, mass: 1300, force: 10500, top: 62, brake: 115, steer: 0.58, wb: 1.33, track: 0.84, r: 0.34, drive: [0, 1], grip: [1.3, 1.12], slide: 0.6, k: 38, roll: 0.15, fade: 0.035, value: 3200 },
  suv: { hx: 1.00, hy: 0.50, hz: 2.35, cabin: [0.90, 0.36, 1.50, -0.25], clear: 0.26, mass: 2000, force: 8200, top: 42, brake: 115, steer: 0.60, wb: 1.45, track: 0.86, r: 0.38, drive: [0.5, 0.5], grip: [0.95, 0.95], slide: 0.78, k: 21, roll: 0.45, fade: 0.045, value: 1600 },
  truck: { hx: 1.05, hy: 0.55, hz: 2.70, cabin: [0.95, 0.45, 1.05, 0.85], clear: 0.32, mass: 3400, force: 11500, top: 33, brake: 170, steer: 0.52, wb: 1.75, track: 0.92, r: 0.44, drive: [0, 1], grip: [0.82, 0.88], slide: 0.82, k: 17, roll: 0.5, fade: 0.05, value: 1400 },
  /* Not cars: `kind` picks the physics. A bike is the same raycast vehicle on two wheels; a boat floats and a
     helicopter flies on plain body velocities. All three keep roll and pitch locked and only lean, bob or tilt on
     screen: a body that can fall over needs a balance no pad input gives. `rider`: the person stays visible on it. */
  bike: { kind: 'bike', hx: 0.36, hy: 0.28, hz: 1.05, clear: 0.24, mass: 240, force: 2600, top: 42, brake: 30, steer: 0.5, wb: 0.72, track: 0.05, r: 0.32, drive: [0, 1], grip: [2.2, 2.0], slide: 0.8, k: 28, roll: 0, fade: 0.05, value: 1200, rider: true },
  boat: { kind: 'boat', hx: 1.1, hy: 0.45, hz: 3.0, mass: 900, top: 24, steer: 1.1, value: 2500, rider: true },
  heli: { kind: 'heli', hx: 1.1, hy: 0.8, hz: 2.3, mass: 1600, top: 30, steer: 1.4, value: 6000 },
};
export const WATER_Y = -0.95, PIER = { x0: sqx(40) - 5, x1: sqx(40) + 5, z1: RAIL_Z + 44.3, top: 0.25 };   // sea level; the pier deck you walk out on to the boat
export const PLACES = [
  { name: 'chop_shop', label: 'Chop shop', x: -40, z: -57.5, road: [-40, -48] },
  { name: 'pier', label: 'Pier', x: 40, z: 59, road: [40, 48] },
  { name: 'hotel', label: 'Hotel Coral', x: -93.5, z: 20, road: [-84, 20] },
  { name: 'noodle_bar', label: 'Noodle bar', x: 9.5, z: 4, road: [0, 4] },
  { name: 'arcade', label: 'Arcade', x: 93.5, z: -12, road: [84, -12] },
  { name: 'paint_shop', label: 'Paint shop', x: 93.5, z: 25, road: [84, 25] },   // a respray here loses the police (police.js)
].map(p => ({ ...p, x: sqx(p.x), z: sqz(p.z), road: sq(...p.road) }));
const COLORS = ['red', 'white', 'black', 'silver', 'blue', 'yellow', 'green', 'orange', 'teal', 'purple'];
const SUSP_REST = 0.30, DT = 1 / 60;
const G_WORLD = 1, G_CAR = 2, G_PED = 4, G_RAG = 8, G_PET = 16;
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
  if (z > RAIL_Z) return CURB - Math.min(4, (z - RAIL_Z) * 0.09);   // the beach falls away under the sea, deep enough for a boat past ~16 m out
  const t = clamp(roadDist(x, z) / 0.45, 0, 1);
  return CURB * t * t * (3 - 2 * t);
}

/* The city both sides read: sim makes colliders from it, gfx makes meshes. Seeded, so every client and the test agree. */
export function buildMap(seed = 7) {
  const rnd = mulberry(seed), buildings = [], lamps = [], palms = [];
  const split = (a, b, n) => { const cuts = [a]; for (let i = 1; i < n; i++) cuts.push(a + (b - a) * (i + (rnd() - 0.5) * 0.3) / n); cuts.push(b); return cuts; };
  const fill = (xs, zs, hMin, hMax) => {
    xs = xs.map(sqx); zs = zs.map(sqz);
    for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < zs.length - 1; j++) {
      const tower = rnd() < 0.22;
      buildings.push({ x: (xs[i] + xs[i + 1]) / 2, z: (zs[j] + zs[j + 1]) / 2, w: xs[i + 1] - xs[i], d: zs[j + 1] - zs[j],
        h: Math.round(tower ? hMax + rnd() * 26 : hMin + rnd() * (hMax - hMin)), seed: Math.floor(rnd() * 1e6) });
    }
  };
  /* Roomy on purpose (Jonas 27 Nov: "less constricted between the buildings"): the west block is a park, the east block a
     plaza ringed by two corner buildings and the noodle bar, and the long strips have gaps for alleys and lots. */
  fill(split(11.5, 72.5, 2), split(-36.5, 36.5, 3), 14, 44);
  fill(split(-117.5, 117.5, 9), [-81.5, -59.5], 18, 52);
  for (const s of [-1, 1]) fill(s < 0 ? [-117.5, -95.5] : [95.5, 117.5], split(-59.5, 84, 6), 18, 56);
  const keep = b => PLACES.some(p => Math.abs(p.x - b.x) < b.w / 2 + 4 && Math.abs(p.z - b.z) < b.d / 2 + 4);
  const drop = [[11, 40, -37, -12], [11, 40, 12, 37], [40, 73, -12, 12], [-118, -95, -12, 4], [95, 118, 36, 85], [-60, -10, -82, -59], [38, 72, -82, -59]].map(([x0, x1, z0, z1]) => [sqx(x0), sqx(x1), sqz(z0), sqz(z1)]);   // park edge, plaza, alleys, lots
  const thin = buildings.filter(b => keep(b) || !drop.some(([x0, x1, z0, z1]) => b.x > x0 && b.x < x1 && b.z > z0 && b.z < z1));
  buildings.length = 0; buildings.push(...thin);
  for (const b of buildings) if (keep(b) && b.x > 10 && b.x < sqx(40) && b.z > sqz(-12) && b.z < sqz(12)) { b.w = sqx(25.5) - 11.5; b.x = 11.5 + b.w / 2; }   // noodle bar: a kiosk on the plaza edge
  const r = Math.round, park = { x0: r(sqx(-72)), x1: -12, z0: r(sqz(-36)), z1: r(sqz(36)) }, plaza = { x0: 12, x1: r(sqx(72)), z0: park.z0, z1: park.z1 }, trees = [];   // whole metres: world.js writes them into a shader
  const parkX = (park.x0 + park.x1) / 2, fountain = { x: (plaza.x0 + plaza.x1) / 2, z: 0, r: 3 };
  for (let i = 0; i < 26; i++) trees.push({ x: park.x0 + 4 + rnd() * (park.x1 - park.x0 - 8), z: park.z0 + 4 + rnd() * (park.z1 - park.z0 - 8), h: rnd() * 6.28, s: 0.8 + rnd() * 0.7 });
  for (const [a, b] of EDGES) {
    const A = NODES[a], B = NODES[b], horiz = A[1] === B[1], len = horiz ? B[0] - A[0] : B[1] - A[1];
    for (let s = 16; s < len - 8; s += 16) for (const side of [-1, 1]) {
      const off = side * (ROAD_HW + 0.9), p = horiz ? { x: A[0] + s, z: A[1] + off } : { x: A[0] + off, z: A[1] + s };
      if (roadDist(p.x, p.z) < 0.5) continue;
      (horiz && A[1] > 0 && side > 0 && (s / 16 | 0) % 2 ? palms : lamps).push({ ...p, h: horiz ? (side > 0 ? Math.PI : 0) : (side > 0 ? -Math.PI / 2 : Math.PI / 2) });
    }
  }
  for (let x = -88; x <= 88; x += 16) palms.push({ x: sqx(x + (rnd() - 0.5) * 3), z: RAIL_Z - 1.4, h: rnd() * 6.28 });
  const props = [];   // breakables: glass panes (tx, tz = along the pane), crates, fence segments, hydrants; lamps are map.lamps
  let nPane = 0;
  for (const b of buildings) for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const width = nx ? b.d : b.w;
    if (width < 9 || roadDist(b.x + nx * (b.w / 2 + 5), b.z + nz * (b.d / 2 + 5)) > 1.5 || nPane++ % 2) continue;
    props.push({ kind: 'glass', x: b.x + nx * (b.w / 2 + 0.12), z: b.z + nz * (b.d / 2 + 0.12), tx: nz, tz: nx, w: 4.4, h: 3 });
  }
  for (const [x, z] of [sq(-30, -38.3), sq(30, 38.3)]) for (const [dx, dz, tx, tz, w] of [[0, z > 0 ? 1 : -1, 1, 0, 3], [-1.5, 0, 0, 1, 1.6], [1.5, 0, 0, 1, 1.6]]) props.push({ kind: 'glass', x: x + dx, z: z + dz, tx, tz, w, h: 2.3 });
  for (const [x, z] of [[30, -20], [31, -20.6], [30.5, -20.1], [58, 5], [59, 5.7], [20, 25], [45, -8], [60, -10], [48, -64], [49, -64.7], [57, -62], [58, -62.7], [10, 58], [-50, 58], [70, 58], [71, 58.8], [-20, 58.5]]) props.push({ kind: 'crate', x: sqx(x), z: sqz(z) });
  for (let x = park.x0 + 2; x <= park.x1 - 6; x += 4) if (Math.abs(x + 2 - parkX) > 2) for (const z of [park.z0 + 0.4, park.z1 - 0.4]) props.push({ kind: 'fence', x: x + 2, z, tx: 1, tz: 0 });
  lamps.forEach((l, i) => { if (i % 3 === 0 && props.filter(p => p.kind === 'hydrant').length < 8) props.push({ kind: 'hydrant', x: l.x + Math.cos(l.h) * 2.5, z: l.z - Math.sin(l.h) * 2.5 }); });
  // plaza benches, h = the way a sitter faces: four round the fountain, two on the kiosk side
  for (const [x, z, h] of [[fountain.x, -7.5, 0], [fountain.x, 7.5, Math.PI], [fountain.x - 7.5, 0, Math.PI / 2], [fountain.x + 7.5, 0, -Math.PI / 2], [sqx(28), sqz(-12), Math.PI / 2], [sqx(28), sqz(12), Math.PI / 2]]) props.push({ kind: 'bench', x, z, h, tx: Math.cos(h), tz: -Math.sin(h) });
  return { buildings, lamps, palms, trees: trees.filter(t => Math.abs(t.x - parkX) > 3 || Math.abs(t.z) > 3), park, plaza, props, fountain };
}

/* Right-hand traffic: the lane from node a to node b runs LANE to the right of the centre line, between the two stop lines. */
function lane(a, b) {
  const A = NODES[a], B = NODES[b], L = hyp(B[0] - A[0], B[1] - A[1]), dx = (B[0] - A[0]) / L, dz = (B[1] - A[1]) / L;
  const ox = -dz * LANE, oz = dx * LANE, m = ROAD_HW + 1;
  return { a, b, dx, dz, len: L - 2 * m, s: { x: A[0] + dx * m + ox, z: A[1] + dz * m + oz }, e: { x: B[0] - dx * m + ox, z: B[1] - dz * m + oz } };
}

export const WIRE = 11;   // the snapshot layout's number: the server names it in every roster, and a page built for another one reloads itself
export async function createSim(R, { seed = 7, solo = true } = {}) {
  const rnd = mulberry(seed * 977 + 1), mainRnd = rnd, map = buildMap(seed);
  const world = new R.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = DT;
  const sim = { map, world, cars: [], peds: [], players: [], bombs: [], barrels: [], player: null, events: [], downed: [], time: 0, mode: 'ai', feed: [],
    stats: { stunts: 0, broken: 0, kos: 0, shots: 0, booms: 0, stolen: 0, delivered: 0, crashes: 0, knocked: 0, distance: 0 } };
  const walls = [];   // the footprint of everything that stands in a walker's way ({x, z, hx, hz, of: the lamp or prop it goes away with}): a page walks its own character against these (sim.predict)

  // ---- static world -------------------------------------------------------------------------------------
  {
    const X0 = -104, X1 = 104, Z0 = -80, Z1 = 80, nx = (X1 - X0) * 2, nz = (Z1 - Z0) * 2, hts = new Float32Array((nx + 1) * (nz + 1));
    for (let j = 0; j <= nx; j++) for (let i = 0; i <= nz; i++) hts[i + j * (nz + 1)] = groundH(X0 + j / 2, Z0 + i / 2);
    world.createCollider(R.ColliderDesc.heightfield(nz, nx, hts, { x: X1 - X0, y: 1, z: Z1 - Z0 }).setFriction(1).setCollisionGroups(grp(G_WORLD, 0xffff)));
    world.createCollider(R.ColliderDesc.cuboid(400, 1, 400).setTranslation(0, -6, 0).setFriction(1).setCollisionGroups(grp(G_WORLD, 0xffff)));   // under the seabed and past the heightfield's edge: nothing falls forever
    const box = (x, y, z, hx, hy, hz, of) => { if (y + hy > 0.6) walls.push({ x, z, hx, hz, of }); return world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.3).setCollisionGroups(grp(G_WORLD, 0xffff))); };
    for (const b of map.buildings) box(b.x, b.h / 2, b.z, b.w / 2, b.h / 2, b.d / 2);
    for (const l of map.lamps) l.col = box(l.x, 2.5, l.z, 0.11, 2.5, 0.11, l);
    for (const p of map.palms) box(p.x, 3, p.z, 0.2, 3, 0.2);
    for (const t of map.trees) box(t.x, 2, t.z, 0.25, 2, 0.25);
    box(map.fountain.x, 0.5, map.fountain.z, map.fountain.r, 0.5, map.fountain.r);
    box((PIER.x0 - EDGE_X) / 2, CURB + 0.55, RAIL_Z, (PIER.x0 + EDGE_X) / 2, 0.55, 0.08); box((PIER.x1 + EDGE_X) / 2, CURB + 0.55, RAIL_Z, (EDGE_X - PIER.x1) / 2, 0.55, 0.08);   // the rail opens onto the pier
    /* The map ends at EDGE_X and the north lots, but the heightfield runs on bare for 30 m: players walked out there and
       fell through its edge. Invisible walls close all four sides; the sea stays open up to the heightfield's end. */
    const H = 30, N = sqz(-59) - 0.5;
    box(-EDGE_X - 0.5, H, 0, 0.5, H, 80); box(EDGE_X + 0.5, H, 0, 0.5, H, 80); box(0, H, N, EDGE_X + 1, H, 0.5); box(0, H, 79.5, EDGE_X + 1, H, 0.5);
    box((PIER.x0 + PIER.x1) / 2, PIER.top - 0.2, (RAIL_Z + PIER.z1) / 2, (PIER.x1 - PIER.x0) / 2, 0.2, (PIER.z1 - RAIL_Z) / 2);
  }
  const blocked = (x, z, pad = 0.5) => map.buildings.some(b => Math.abs(x - b.x) < b.w / 2 + pad && Math.abs(z - b.z) < b.d / 2 + pad) || Math.abs(x) > EDGE_X - 1 || z < sqz(-59) || z > RAIL_Z - 0.4;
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
  /* Any number of players share the city (the multiplayer server runs this same file in node). Each has a pad;
     sim.player and sim.pad are the local one: the only one in a single-player page, absent on a server. */
  const REST = { mx: 0, mz: 0, run: false, punch: false, kick: false, jump: false, enter: false, swap: false, shoot: false, throw: false, look: 0, steer: 0, throttle: 0, brake: 0, handbrake: false, det: false, pick: '' };   // mx/mz = move stick (world axes), look = aim stick, pick = a weapon wheel slot, the rest are pedals, wheel and buttons
  const NOBODY = { x: 1e4, z: 1e4, state: 'idle', hp: 100, cash: 0 }, everyone = () => [...sim.peds, ...sim.players];
  const nearP = o => sim.players.reduce((b, q) => hyp(q.x - o.x, q.z - o.z) < hyp(b.x - o.x, b.z - o.z) ? q : b, NOBODY);   // the player a person or car reacts to
  const say = text => { sim.feed.push({ t: sim.time, text }); if (sim.feed.length > 30) sim.feed.shift(); };

  // ---- cars ---------------------------------------------------------------------------------------------
  const restY = (T, x, z) => T.kind === 'boat' ? WATER_Y - 0.35 + T.hy : groundH(x, z) + (T.clear ?? 0) + T.hy;
  function makeCar(type, x, z, h, color) {
    const T = CAR_TYPES[type], kind = T.kind || 'car', y = restY(T, x, z);
    const desc = R.RigidBodyDesc.dynamic().setTranslation(x, y, z).setRotation(yawQuat(h))
      .setAdditionalMassProperties(T.mass, { x: 0, y: -T.hy * 0.7, z: 0 },
        { x: T.mass * (T.hy * T.hy + T.hz * T.hz) / 3, y: T.mass * (T.hx * T.hx + T.hz * T.hz) / 3, z: T.mass * (T.hx * T.hx + T.hy * T.hy) * 0.6 }, { x: 0, y: 0, z: 0, w: 1 })
      .setLinearDamping(kind === 'boat' ? 0.3 : 0.03).setAngularDamping(0.4);
    if (kind !== 'car') desc.enabledRotations(false, true, false);
    if (kind === 'boat') desc.setCanSleep(false);   // it floats by its own tick
    const body = world.createRigidBody(desc);
    const col = d => world.createCollider(d.setDensity(0).setFriction(0.35).setRestitution(0.12).setCollisionGroups(grp(G_CAR, 0xffff)), body);
    col(R.ColliderDesc.cuboid(T.hx, T.hy, T.hz));
    if (T.cabin) col(R.ColliderDesc.cuboid(T.cabin[0], T.cabin[1], T.cabin[2]).setTranslation(0, T.hy + T.cabin[1], T.cabin[3]));
    const axles = T.r ? [[1, 1], [-1, 1], [1, -1], [-1, -1]] : [];   // a bike's tyre is two rays a few cm apart: Rapier lost a single centre ray's contact when the body was turned
    const veh = axles.length ? world.createVehicleController(body) : null, connY = axles.length ? T.r - T.clear - T.hy + SUSP_REST - 9.81 / (axles.length * T.k) : 0;
    axles.forEach(([sx, sz], i) => {
      veh.addWheel({ x: sx * T.track, y: connY, z: sz * T.wb }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, SUSP_REST, T.r);
      veh.setWheelSuspensionStiffness(i, T.k); veh.setWheelSuspensionCompression(i, 3.2); veh.setWheelSuspensionRelaxation(i, 5.0);
      veh.setWheelMaxSuspensionTravel(i, 0.16 + 0.5 / T.k * 4); veh.setWheelMaxSuspensionForce(i, T.mass * 30); veh.setWheelFrictionSlip(i, T.grip[sz > 0 ? 0 : 1]);
    });
    const c = { id: (kind === 'car' ? 'car' : kind) + (sim.cars.length + 1), type, kind, T, color, body, veh, connY, x, y, z, h, vx: 0, vz: 0, speed: 0, up: 1,
      steer: 0, throttle: 0, braking: false, skid: 0, slip: [0, 0], stun: 0, wy: 0, ax: 0, az: 0, parts: 0, damage: 0, dents: [], gen: 0, driver: null, brain: null, mem: {}, stuck: 0, flipped: 0, yieldT: 0, panic: 0,
      front: axles.map(a => a[1] > 0), susp: axles.map(() => SUSP_REST), spin: axles.map(() => 0), rpm: 0, alt: 0 };
    sim.cars.push(c);
    return c;
  }
  function applyControls(c, u) {
    const T = c.T, v = c.speed, power = (c.damage >= 1 ? 0 : 1 - 0.5 * c.damage) * (c.flat ? 0.55 : 1);
    c.steer += clamp(clamp(u.steer || 0, -1, 1) - c.steer, -4.5 * DT, 4.5 * DT);
    const ang = -c.steer * T.steer / (1 + Math.abs(v) * T.fade);
    let thr = clamp(u.throttle || 0, -1, 1), brake = clamp(u.brake || 0, 0, 1) * T.brake, force = 0;
    if (thr > 0) force = v < T.top ? thr * T.force * power * (1 - 0.55 * Math.max(0, v) / T.top) : 0;
    else if (thr < 0) { if (v > 1.5) brake = Math.max(brake, -thr * T.brake); else if (v > -8) force = thr * T.force * 0.6 * power; }
    c.throttle = thr; c.braking = brake > 1 || u.handbrake;
    // A tyre past its peak slip angle slides on less grip than it held with, and a driven tyre spends grip on pushing,
    // so full power on a rear-driven car steps the tail out. A car just hit hard skates for a moment (spins out).
    const fall = a => clamp(1 - (a - 0.14) * 3, T.slide, 1), push = thr > 0 ? thr * Math.min(1, force / (T.mass * 2.5 * T.grip[1])) : 0;
    const gripF = T.grip[0] * fall(c.slip[0]), gripR = T.grip[1] * fall(c.slip[1]) * (1 - 0.45 * push * T.drive[1]) * (u.handbrake ? 0.45 : 1), stun = c.stun > 0 ? 0.4 : 1;
    c.front.forEach((front, i) => {
      c.veh.setWheelSteering(i, front ? ang : 0);
      c.veh.setWheelEngineForce(i, force * T.drive[front ? 0 : 1] / (c.front.length / 2));
      c.veh.setWheelBrake(i, u.handbrake && !front ? T.brake * 1.6 : brake * (front ? 0.62 : 0.38));
      c.veh.setWheelFrictionSlip(i, (front ? gripF : gripR) * stun * (c.flat ? 0.5 : 1));   // flat = tyres shredded by a spike strip
    });
    // Weight transfer: the tyres' push acts at the road, below the weight, so the body leans out of a turn, squats
    // under power and dives under braking. Rapier applies it at the centre of mass, so it is added here.
    const a = hyp(c.ax, c.az), k = a > 14 ? 14 / a : 1;
    if (a > 0.05) c.body.applyTorqueImpulse({ x: -T.roll * T.mass * c.az * k * DT, y: 0, z: T.roll * T.mass * c.ax * k * DT }, true);
  }
  /* A hull on a spring at its waterline: it settles 35 cm deep, the motor pushes along the nose, the keel bleeds off
     sideways slip, and the rudder only turns while water flows past it. Run aground it is just a box on the sand. */
  function boatControls(c, u) {
    const T = c.T, b = c.body, v = b.linvel(), sh = Math.sin(c.h), ch = Math.cos(c.h), depth = WATER_Y - (c.y - T.hy);
    c.throttle = clamp(u.throttle || 0, -1, 1); c.steer += clamp(clamp(u.steer || 0, -1, 1) - c.steer, -3 * DT, 3 * DT); c.braking = false;
    if (depth <= 0) return;
    const fwd = v.x * sh + v.z * ch, side = (v.x * ch - v.z * sh) * (1 - 2.5 * DT), push = c.damage >= 1 ? 0 : c.throttle * (c.throttle > 0 ? 7 : 3);
    const f = fwd + (push - fwd * Math.abs(fwd) * 7 / (T.top * T.top)) * DT;   // quadratic drag: full throttle tops out at T.top
    const vy = v.y + (9.81 * clamp(depth / 0.35, 0, 2.5) - 2.5 * v.y) * DT;   // the step adds gravity: at 35 cm deep the two cancel
    b.setLinvel({ x: f * sh + side * ch, y: vy, z: f * ch - side * sh }, true);
    b.setAngvel({ x: 0, y: -c.steer * T.steer * clamp(fwd / 6, -1, 1), z: 0 }, true);
  }
  /* Arcade flight: the rotor spins up for 2.5 s with someone in the seat, then gravity is off and the body chases the
     pad: throttle = fly forward/back, steer = yaw, handbrake (Space) = climb, run (Shift) = drop, nothing = a slow sink,
     so letting go lands it. A wreck loses the rotor and falls. Rotor wash blows loose things away below 10 m. */
  function heliControls(c, u) {
    const T = c.T, b = c.body, on = c.driver?.state === 'driving' && c.damage < 1;
    c.rpm = clamp(c.rpm + (on ? DT / 2.5 : -DT / 5), 0, 1);
    c.throttle = clamp(u.throttle || 0, -1, 1); c.steer += clamp(clamp(u.steer || 0, -1, 1) - c.steer, -3 * DT, 3 * DT); c.braking = false;
    c.alt = c.y - T.hy - groundH(c.x, c.z);
    if (b.gravityScale() !== (c.rpm >= 1 ? 0 : 1)) b.setGravityScale(c.rpm >= 1 ? 0 : 1, true);
    if (c.rpm < 1 || !on) return;
    const v = b.linvel(), sh = Math.sin(c.h), ch = Math.cos(c.h), k = Math.min(1, 1.4 * DT), climb = u.handbrake ? (c.alt < 120 ? 6 : 0) : u.run ? -7 : -1;
    b.setLinvel({ x: v.x + (sh * c.throttle * T.top - v.x) * k, y: v.y + (climb - v.y) * Math.min(1, 3 * DT), z: v.z + (ch * c.throttle * T.top - v.z) * k }, true);
    b.setAngvel({ x: 0, y: -c.steer * T.steer, z: 0 }, true);
    if (c.alt > 10) return;
    const wash = (o, m) => { const t = o.translation(), dx = t.x - c.x, dz = t.z - c.z, d = hyp(dx, dz); if (d < 8 && d > 0.3) o.applyImpulse({ x: dx / d * m, y: m * 0.3, z: dz / d * m }, true); };
    for (const d of sim.debris) if (d.kind !== 'pole') wash(d.body, 0.05 * (10 - c.alt));
    for (const q of sim.barrels) if (!q.gone) wash(q.body, 4 * (10 - c.alt) * DT);
  }
  const drive = (c, u) => (c.kind === 'boat' ? boatControls : c.kind === 'heli' ? heliControls : applyControls)(c, u);
  function readCar(c) {
    const p = c.body.translation(), q = c.body.rotation(), v = c.body.linvel(), T = c.T;
    const fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
    c.x = p.x; c.y = p.y; c.z = p.z; c.q = q; c.h = Math.atan2(fx, fz); c.up = 1 - 2 * (q.x * q.x + q.z * q.z);
    const sh = Math.sin(c.h), ch = Math.cos(c.h), dvx = v.x - c.vx, dvz = v.z - c.vz, hit = hyp(dvx, dvz);
    c.ax = c.fresh ? 0 : dvx / DT; c.az = c.fresh ? 0 : dvz / DT; c.stun = Math.max(0, c.stun - DT);
    if (hit > 1.1 && !c.fresh) {   // a jolt no tyre can make is a collision; the dent sits where the push came from
      const lx = -(dvx * ch - dvz * sh) / hit, lz = -(dvx * sh + dvz * ch) / hit, k = Math.min(T.hx / Math.abs(lx || 1e-6), T.hz / Math.abs(lz || 1e-6));
      c.damage = Math.min(1, c.damage + (hit - 1) * 0.045 * (c.armor || 1));
      if (c.dents.length < 12) c.dents.push({ x: lx * k, z: lz * k, depth: Math.min(0.32, hit * 0.035) });
      const ix = c.x + (lx * k) * ch + (lz * k) * sh, iz = c.z - (lx * k) * sh + (lz * k) * ch;
      sim.events.push({ type: 'impact', car: c, sev: hit, x: ix, y: c.y, z: iz });
      // A blow off the centre line already turns the car a little; that turn is doubled and the tyres let go for a moment,
      // so the spin plays out instead of being gripped away. A hard one tears off a bumper or a door.
      const w = c.body.angvel();
      if (hit > 2.5) { c.body.setAngvel({ x: w.x, y: w.y + clamp((w.y - c.wy) * 1.2, -3, 3), z: w.z }, true); c.stun = Math.min(1.2, hit * 0.12); }
      if (hit > 5.5 && c.parts < 4) { c.parts++; sim.events.push({ type: 'part', car: c, x: ix, y: c.y + 0.1, z: iz, vx: c.vx - dvx * 0.4, vz: c.vz - dvz * 0.4, part: Math.abs(lz) > Math.abs(lx) ? 'bumper' : 'door' }); }
      if (c.driver?.isPlayer) { sim.stats.crashes++; if (hit > 3) say(`crashed ${c.id} at ${Math.round(Math.abs(c.speed) * 3.6)} km/h`); }
      else if (c.brain && hit > 3) { c.panic = 8; honk(c, true); }
      if (c.kind === 'bike' && hit > 4.5 && c.driver?.state === 'driving') {   // over the bars: the rider flies on the way the bike was going
        const d = c.driver; unseat(d, c); d.hp -= hit * 3; d.lastHit = sim.time; knock(d, c.vx * 0.8, 2 + hit * 0.3, c.vz * 0.8);
        if (d.isPlayer) say(`thrown off ${c.id}`);
      }
    }
    c.fresh = false; c.vx = v.x; c.vz = v.z; c.speed = v.x * sh + v.z * ch;
    const w = c.body.angvel(), side = v.x * ch - v.z * sh, lat = side - w.y * T.wb, fwd = Math.abs(c.speed) + 1;   // lat = sideways speed of the rear axle
    c.slip[0] = Math.abs(Math.atan2(side + w.y * T.wb, fwd) - (c.veh?.wheelSteering(0) ?? 0)); c.wy = w.y; c.slip[1] = Math.abs(Math.atan2(lat, fwd));   // slip angle per axle, rad
    let ground = 0;
    for (let i = 0; i < c.susp.length; i++) { c.susp[i] = c.veh.wheelSuspensionLength(i) ?? SUSP_REST; c.spin[i] = c.veh.wheelRotation(i) ?? 0; ground += c.veh.wheelIsInContact(i) ? 1 : 0; }
    c.skid = ground >= 2 && Math.abs(c.speed) + Math.abs(lat) > 4 ? clamp((Math.abs(lat) - 1.6) / 4, 0, 1) : 0;
    c.flipped = c.up < 0.3 && hyp(v.x, v.z) < 1 ? c.flipped + DT : 0;
    if (c.flipped > 3) place(c, c.x, c.z, c.h);   // nobody can drive a car on its roof: set it back on its wheels
  }
  function place(c, x, z, h) {
    c.body.setTranslation({ x, y: restY(c.T, x, z) + 0.05, z }, true); c.body.setRotation(yawQuat(h), true);
    c.body.setLinvel({ x: 0, y: 0, z: 0 }, true); c.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    c.fresh = true; c.flipped = 0; c.stuck = 0; c.steer = 0;
  }
  const local = (c, x, z) => { const dx = x - c.x, dz = z - c.z, sh = Math.sin(c.h), ch = Math.cos(c.h); return [dx * ch - dz * sh, dx * sh + dz * ch]; };
  /* Where you stand to get in: the driver's door, or the passenger door when `from` is on that side of the car. */
  const door = (c, from) => { const sh = Math.sin(c.h), ch = Math.cos(c.h), o = (c.T.hx + 0.65) * (from && (from.x - c.x) * ch - (from.z - c.z) * sh < 0 ? -1 : 1); return { x: c.x + o * ch + 0.2 * sh, z: c.z - o * sh + 0.2 * ch }; };

  /* What a driver looks at: the nearest car or person in a 2.6 m corridor ahead. */
  function ahead(c) {
    let best = null;
    const see = (x, z, r, speed, kind) => { const [lx, lz] = local(c, x, z), d = lz - c.T.hz - r; if (d > -1 && d < 30 && Math.abs(lx) < 1.3 + r * 0.5 && (!best || d < best.dist)) best = { dist: Math.max(0, d), speed, kind, lx }; };
    for (const o of sim.cars) if (o !== c) see(o.x, o.z, o.T.hz * 0.8, o.vx * Math.sin(c.h) + o.vz * Math.cos(c.h), 'car');
    for (const p of everyone()) if (p.state !== 'driving' && p !== c.driver) see(p.x, p.z, 0.3, 0, 'ped');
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
  function sensors(c, f) {
    const [lx, lz] = local(c, f.aim.x, f.aim.z);
    return { speed: c.speed, headingErr: Math.atan2(-lx, lz) * 180 / Math.PI, aimDist: hyp(lx, lz), turnIn: f.turnIn, turn: f.turn, ahead: ahead(c), stuck: c.stuck, t: sim.time };
  }
  function trackStuck(c, wantSpeed) { c.stuck = wantSpeed > 1 && Math.abs(c.speed) < 0.5 ? c.stuck + DT : Math.max(0, c.stuck - DT * 2); }

  function traffic(c) {
    const b = c.brain, P = c.path;
    if (c.seg >= P.length - 3) { const from = b.lane.a, at = b.lane.b, opts = ADJ[at].filter(n => n !== from); b.lane = lane(at, opts[Math.floor(rnd() * opts.length)]); P.push(b.lane.s, b.lane.e); }
    if (c.seg > 4) { P.splice(0, 2); c.seg -= 2; }
    c.yieldT -= DT; c.panic -= DT;
    if (c.yieldT > 0 || c.damage >= 1) return applyControls(c, { brake: 1 });
    const plan = { speed: c.panic > 0 ? 85 : b.cruise }, f = follow(c, 5 + Math.abs(c.speed) * 0.45);
    let s = sensors(c, f);
    if (s.ahead?.kind === 'ped' && s.ahead.dist < 14) {   // someone on the road: steer round them on the far side, slowly
      const side = s.ahead.lx > 0 ? -2.4 : 2.4;
      f.aim.x += side * Math.cos(c.h); f.aim.z -= side * Math.sin(c.h); plan.speed = Math.min(plan.speed, 14); s = sensors(c, f);
    }
    if (c.blind > sim.time && s.ahead?.kind === 'car') s.ahead = null;   // looking at a phone: drives into whatever is ahead
    c.blocked = s.ahead && s.ahead.dist < 9 && s.ahead.speed < 1 ? c.blocked + DT : 0;
    if (c.blocked > (s.ahead?.kind === 'ped' ? 1.2 : 4)) honk(c, c.blocked > 8);   // people in the road at once, a queue only when it stops moving
    trackStuck(c, plan.speed);
    applyControls(c, control0(s, plan, c.mem));
    if (c.stuck > 14 && hyp(c.x - nearP(c).x, c.z - nearP(c).z) > 55) respawn(c);
  }
  function honk(c, long) {
    if (sim.time < (c.honkAt || 0)) return;
    c.honkAt = sim.time + 4 + rnd() * 3;
    sim.events.push({ type: 'honk', car: c, x: c.x, z: c.z, long });
  }
  /* Now and then a driver stops looking (Jonas 27 Nov: "traffic that ... crashes into each other"): a moving car with
     another one close ahead in its lane ignores it for 3 s. Every 30-50 s, only where a player is near enough to see it. */
  let nextBlind = 30;
  function distract() {
    if (sim.time < nextBlind) return;
    nextBlind = sim.time + 1;
    const c = sim.cars.find(c => c.brain && c.driver && !c.driver.isPlayer && c.speed > 6 && ahead(c)?.kind === 'car' && ahead(c).dist < 25 && hyp(c.x - nearP(c).x, c.z - nearP(c).z) < 70);
    if (c) { c.blind = sim.time + 3; nextBlind = sim.time + 30 + rnd() * 20; }
  }
  /* The ambulance (Jonas 27 Nov: "an ambulance arriving after you hit someone"): parked by the hotel, it answers a person
     knocked out cold, drives the lanes there with the siren on, treats them for 5 s (they get up), and drives back. The
     downed wait for it instead of getting up on their own after 22 s. */
  function route(from, to) {   // the lane that passes closest to `to`, reached through the junctions breadth first
    const lanes = EDGES.flatMap(([u, w]) => [lane(u, w), lane(w, u)]).map(l => { const k = clamp(((to.x - l.s.x) * l.dx + (to.z - l.s.z) * l.dz) / l.len, 0, 1); return { l, x: l.s.x + l.dx * l.len * k, z: l.s.z + l.dz * l.len * k }; });
    const end = lanes.sort((u, v) => hyp(u.x - to.x, u.z - to.z) - hyp(v.x - to.x, v.z - to.z))[0];
    const a = NODES.reduce((b, n, i) => hyp(n[0] - from.x, n[1] - from.z) < hyp(NODES[b][0] - from.x, NODES[b][1] - from.z) ? i : b, 0), prev = { [a]: a }, todo = [a];
    while (todo.length) { const i = todo.shift(); for (const n of ADJ[i]) if (!(n in prev)) { prev[n] = i; todo.push(n); } }
    const nodes = [end.l.a]; while (nodes[0] !== a) nodes.unshift(prev[nodes[0]]);
    const pts = [{ x: from.x, z: from.z }];
    if (hyp(end.x - from.x, end.z - from.z) < 30) return [...pts, { x: end.x, z: end.z }];   // just down the road
    for (let i = 1; i < nodes.length; i++) { const l = lane(nodes[i - 1], nodes[i]); pts.push(l.s, l.e); }
    pts.push(end.l.s, { x: end.x, z: end.z });
    return pts;
  }
  function ambulance(c) {
    const m = c.medic, go = to => { c.path = route(c, to); c.seg = 0; c.mem = {}; c.body.wakeUp(); };
    if (!m.job) {
      const p = sim.peds.find(p => p.state === 'down' && p.hp <= 0 && p.t > 4 && !p.medic);
      if (p) { m.job = p; p.medic = c; m.treat = 0; go(p); c.siren = true; sim.events.push({ type: 'siren', car: c, on: true }); say('someone called an ambulance'); }
    } else if (m.job.state !== 'down') { m.job.medic = null; m.job = null; }
    const there = !c.path || follow(c, 5).left < 3 || m.job && hyp(c.x - m.job.x, c.z - m.job.z) < 8;
    if (m.job && there) {
      if (Math.abs(c.speed) < 1 && (m.treat += DT) > 5) {
        m.job.t = 999; m.job.medic = null; m.job = null; go(m.home); c.siren = false; sim.events.push({ type: 'siren', car: c, on: false });
      }
      return applyControls(c, { brake: 1 });
    }
    if (!m.job && there) {
      if (hyp(c.x - m.home.x, c.z - m.home.z) < 12) { c.path = null; return applyControls(c, { handbrake: true }); }
      go(m.home);   // back from a call, or pushed away from the stand
    }
    const f = follow(c, 5 + Math.abs(c.speed) * 0.45), s = sensors(c, f);   // again: the path may have just changed
    trackStuck(c, 20);
    applyControls(c, control0(s, { speed: Math.min(m.job ? 70 : 40, 4 + f.left * 1.8) }, c.mem));   // f: slows to a stop at the end of the path
    if (m.job && s.ahead && s.ahead.dist < 12) honk(c, false);
  }
  function respawn(c) {
    if (c.home) { place(c, ...c.home); Object.assign(c, { damage: 0, fire: null, blown: false, dents: [], gen: c.gen + 1, rpm: 0 }); return; }   // a bike, boat or helicopter goes back where it was parked
    for (let n = 0; n < 40; n++) {
      const e = EDGES[Math.floor(rnd() * EDGES.length)], l = rnd() < 0.5 ? lane(e[0], e[1]) : lane(e[1], e[0]), k = rnd(), x = l.s.x + (l.e.x - l.s.x) * k, z = l.s.z + (l.e.z - l.s.z) * k;
      if (sim.players.some(q => hyp(x - q.x, z - q.z) < 60) || sim.cars.some(o => o !== c && hyp(o.x - x, o.z - z) < 12)) continue;
      place(c, x, z, Math.atan2(l.dx, l.dz));
      Object.assign(c, { damage: 0, fire: null, blown: false, flat: false, dents: [], gen: c.gen + 1, color: c.medic ? c.color : COLORS[Math.floor(rnd() * COLORS.length)], path: [{ x, z }, l.e], seg: 0, brain: { lane: l, cruise: 30 + rnd() * 14 }, mem: {}, panic: 0, x, z });
      if (!c.driver) { const d = sim.peds.filter(p => p.state === 'walk').sort((p, q) => hyp(q.x - nearP(q).x, q.z - nearP(q).z) - hyp(p.x - nearP(p).x, p.z - nearP(p).z))[0]; if (d) seat(d, c); else c.brain = null; }
      return;
    }
  }

  // ---- people -------------------------------------------------------------------------------------------
  const LOOPS = [[[-74.5, -38.5], [-9.5, -38.5], [-9.5, 38.5], [-74.5, 38.5]], [[9.5, -38.5], [74.5, -38.5], [74.5, 38.5], [9.5, 38.5]], [[-93.5, -57.5], [93.5, -57.5], [93.5, 58.5], [-93.5, 58.5]]].map(L => L.map(([x, z]) => sq(x, z)));
  function makePed(x, z, isPlayer, id = 'you', rnd = mainRnd) {   // specials.js passes its own stream
    const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, groundH(x, z) + 0.02, z).lockRotations().setCanSleep(false));
    world.createCollider(R.ColliderDesc.capsule(0.55, BODY_R).setTranslation(0, 0.83, 0).setMass(75).setFriction(0).setCollisionGroups(grp(G_PED, G_WORLD | G_CAR | G_PED | G_PET)), body);
    const p = { id: isPlayer ? id : 'ped' + (sim.peds.length + 1), isPlayer, body, x, y: 0, z, h: rnd() * 6.28, v: 0, state: isPlayer ? 'idle' : 'walk', t: 0, hp: isPlayer ? 100 : 55 + rnd() * 50,
      tough: rnd() < 0.3, seed: Math.floor(rnd() * 1e6), strike: null, cd: 0, mood: null, rag: null, car: null, push: null, lastHit: -99,
      loop: Math.floor(rnd() * 3), wp: 0, home: 'walk', role: 'route', fear: null, wary: null, until: 0, dir: rnd() < 0.5 ? 1 : -1, off: (rnd() - 0.5) * 2.4, pace: 1.15 + rnd() * 0.5 };
    /* Traits from the seed, so every client draws the same person: heavy (wider, slower), really angry (only among the tough),
       and about half of the rest phone the police once they are safe. */
    Object.assign(p, { heavy: !isPlayer && p.seed % 5 === 0, angry: p.tough && p.seed % 3 === 0, caller: !p.tough && p.seed % 4 < 2, called: -99, shout: -99 });
    return p;
  }
  function move(p, tx, tz, speed) {
    const dx = tx - p.x, dz = tz - p.z, d = hyp(dx, dz);
    if (d > 0.05) p.h += clamp(wrap(Math.atan2(dx, dz) - p.h), -9 * DT, 9 * DT);
    const k = d > 0.05 ? speed / d : 0, vy = p.body.linvel().y;
    p.body.setLinvel({ x: dx * k, y: p.air > 0 ? vy : Math.min(vy, 1), z: dz * k }, true);
    return d;
  }
  const halt = p => p.body.setLinvel({ x: 0, y: p.air > 0 ? p.body.linvel().y : Math.min(p.body.linvel().y, 0), z: 0 }, true);
  const face = (p, x, z) => { p.h += clamp(wrap(Math.atan2(x - p.x, z - p.z) - p.h), -10 * DT, 10 * DT); };
  function seat(p, c) { p.state = 'driving'; p.car = c; c.driver = p; p.rag && unrag(p); p.body.setEnabled(false); }
  const onPier = (x, z) => x > PIER.x0 + 0.3 && x < PIER.x1 - 0.3 && z > RAIL_Z && z < PIER.z1 - 0.3;
  const standH = (x, z) => onPier(x, z) ? PIER.top : groundH(x, z);
  const dry = (x, z) => onPier(x, z) || groundH(x, z) > WATER_Y + 0.3;
  function unseat(p, c, side = 1) {
    let d = door(c);
    if (side < 0 || blocked(d.x, d.z, 0.4) || !dry(d.x, d.z)) d = { x: 2 * c.x - d.x, z: 2 * c.z - d.z };
    p.body.setEnabled(true); p.body.setTranslation({ x: d.x, y: standH(d.x, d.z) + 0.05, z: d.z }, true); p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    p.x = d.x; p.z = d.z; p.y = standH(d.x, d.z); p.h = c.h; p.car = null; p.state = p.isPlayer ? 'idle' : 'walk'; p.t = 0; c.driver = null;
  }
  /* Knocked off their feet: the capsule is swapped for eleven jointed bodies named after the bones they drive, with
     human mass shares (trunk half the body, a thigh a tenth) and the ranges real joints have, so knees and elbows only
     fold one way and the head cannot turn round. Ball joints get per-axis limits through the raw joint set (the JS
     wrapper only exposes them on hinges) and a light velocity motor as joint friction, so limbs settle instead of
     swinging. `at` is the height of the blow in metres: parts near it leave fastest, so a punch tips the head back
     and a bumper sweeps the legs, instead of the whole doll sliding off as one block; null throws all parts alike. */
  const RAG = [   // bone, parent part, centre x y, collider, kg, joint x y, limits [x (+ = top tips forward), twist, z (+ = toward the left)]
    ['pelvis', -1, 0, 0.98, () => R.ColliderDesc.cuboid(0.15, 0.1, 0.1), 16],
    ['spine_03', 0, 0, 1.3, () => R.ColliderDesc.cuboid(0.18, 0.2, 0.11), 21, 0, 1.09, [[-0.4, 0.9], [-0.5, 0.5], [-0.4, 0.4]]],
    ['Head', 1, 0, 1.66, () => R.ColliderDesc.ball(0.11), 5.3, 0, 1.52, [[-0.7, 0.9], [-1.1, 1.1], [-0.5, 0.5]]],
    ...[1, -1].flatMap(s => [
      [`upperarm_${s > 0 ? 'l' : 'r'}`, 1, s * 0.23, 1.32, () => R.ColliderDesc.capsule(0.1, 0.06), 2.1, s * 0.23, 1.46, [[-2.6, 0.8], [-0.8, 0.8], s > 0 ? [-0.3, 1.5] : [-1.5, 0.3]]],
      [`lowerarm_${s > 0 ? 'l' : 'r'}`, 3 + (s < 0) * 4, s * 0.23, 1.05, () => R.ColliderDesc.capsule(0.1, 0.06), 1.7, s * 0.23, 1.18, [-2.4, 0]],
      [`thigh_${s > 0 ? 'l' : 'r'}`, 0, s * 0.1, 0.71, () => R.ColliderDesc.capsule(0.15, 0.07), 7.5, s * 0.1, 0.92, [[-1.9, 0.4], [-0.5, 0.5], s > 0 ? [-0.2, 0.8] : [-0.8, 0.2]]],
      [`calf_${s > 0 ? 'l' : 'r'}`, 5 + (s < 0) * 4, s * 0.1, 0.27, () => R.ColliderDesc.capsule(0.16, 0.065), 4.6, s * 0.1, 0.5, [0, 2.4]],
    ]),
  ];
  function knock(p, ix, iy, iz, at = null) {
    if (p.rag || p.state === 'driving') return;
    const sh = Math.sin(p.h), ch = Math.cos(p.h), base = p.body.translation(), v0 = p.body.linvel(), q = yawQuat(p.h), parts = [];
    for (const [, parent, lx, ly, shape, mass, jx, jy, lim] of RAG) {
      const w = at === null ? 1 : 0.25 + 1.25 * Math.max(0, 1 - Math.abs(ly - at) / 1.1);
      const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(base.x + lx * ch, base.y + ly, base.z - lx * sh).setRotation(q)
        .setLinvel(v0.x + ix * w, v0.y + iy * w, v0.z + iz * w).setLinearDamping(0.1).setAngularDamping(0.6).setCcdEnabled(true).setAdditionalSolverIterations(8));   // without: joints stretched 12 cm and limits gave way under a kick or a blast; with: 1-3 cm
      world.createCollider(shape().setMass(mass).setFriction(0.8).setRestitution(0.05).setCollisionGroups(grp(G_RAG, G_WORLD | G_CAR)), b);
      parts.push(b);
      if (parent < 0) continue;
      const P = RAG[parent], a1 = { x: jx - P[2], y: jy - P[3], z: 0 }, a2 = { x: jx - lx, y: jy - ly, z: 0 };
      const hinge = typeof lim[0] === 'number', j = world.createImpulseJoint(hinge ? R.JointData.revolute(a1, a2, { x: 1, y: 0, z: 0 }) : R.JointData.spherical(a1, a2), parts[parent], b, true);
      for (const [k, [lo, hi]] of (hinge ? [lim] : lim).entries()) {
        j.rawSet.jointSetLimits(j.handle, 3 + k, lo, hi);
        j.rawSet.jointConfigureMotorVelocity(j.handle, 3 + k, 0, 0.6);
      }
    }
    parts.names = RAG.map(r => r[0]); parts.rest = { x: base.x, y: base.y, z: base.z, h: p.h, hip: RAG[0][3] };   // feet, heading and pelvis height as the fall began: the pose the renderer measures every bone against
    p.body.setEnabled(false); p.rag = parts; p.state = 'down'; p.t = 0; p.strike = null;
  }
  const resting = p => { const v = p.rag[0].linvel(); return hyp(v.x, v.y, v.z) < 0.4; };
  /* Back on the feet where the pelvis lies, facing the way a body gets up: off the back toward the feet, off the
     front toward the head. `prone` tells the renderer which way round the get-up blend starts. */
  function unrag(p) {
    const t = p.rag[0].translation(), head = p.rag[2].translation(), f = p.rag[0].rotation();
    p.prone = 2 * (f.y * f.z - f.w * f.x) < 0;   // the pelvis's forward axis points down
    const dx = head.x - t.x, dz = head.z - t.z;
    if (dx * dx + dz * dz > 0.01) p.h = p.prone ? Math.atan2(dx, dz) : Math.atan2(-dx, -dz);
    for (const b of p.rag) world.removeRigidBody(b);
    p.rag = null;
    let x = t.x, z = t.z;
    if (blocked(x, z, 0.3)) { x = p.x; z = p.z; }
    p.body.setEnabled(true); p.body.setTranslation({ x, y: groundH(x, z) + 0.03, z }, true); p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  }
  function startStrike(p, type) { if (!p.strike && p.cd <= 0 && (p.state === 'idle' || p.state === 'fight')) { p.strike = { type, t: 0, hit: false }; p.cd = type === 'kick' ? 0.75 : 0.42; } }
  function landStrike(att) {
    const kick = att.strike.type === 'kick', range = kick ? 1.55 : 1.3;
    for (const o of everyone()) {
      if (o === att || o.rag || o.state === 'driving' || o.state === 'entering') continue;
      const dx = o.x - att.x, dz = o.z - att.z, d = hyp(dx, dz);
      if (d > range || Math.abs(wrap(Math.atan2(dx, dz) - att.h)) > 1.0) continue;
      const nx = dx / (d || 1), nz = dz / (d || 1);
      o.hp -= (att.isPlayer ? (kick ? 26 : 16) : (kick ? 12 : 7)); o.lastHit = sim.time;
      sim.events.push({ type: 'hit', kick, x: o.x - nx * 0.25, y: o.y + (kick ? 1.0 : 1.5), z: o.z - nz * 0.25 });
      if (o.hp <= 0 || (kick && (o.state === 'stagger' || o.hp < 35))) {
        knock(o, nx * (kick ? 4.5 : 3.6), 1.6, nz * (kick ? 4.5 : 3.6), kick ? 1.1 : 1.6);
        if (o.hp <= 0) att.isPlayer ? knockedOut(o, att) : say(`${att.id} knocked ${o.isPlayer ? 'you' : o.id} out`);
      } else { o.state = 'stagger'; o.t = 0; o.strike = null; o.push = { x: nx * (kick ? 3.4 : 2.2), z: nz * (kick ? 3.4 : 2.2) }; }
      if (att.isPlayer) { provoke(o); sim.crime(att, o.cop ? (o.hp <= 0 ? 'cop_ko' : 'cop_hit') : o.hp <= 0 ? 'ko' : 'assault', o.x, o.z); }
      return;
    }
  }
  const COP_ROUND = 13;   // what a police round takes off a player (their own pistol takes 34 off anyone): two cops at 2 stars need about 25 s to floor someone who stands still, so an event visitor has time to run (George 27 Nov)
  const GUNS = {   // pistol: two or three rounds put a person down; ammo = rounds a pickup gives, none = never runs out
    pistol: { range: 22, damage: 34, every: 0.45, recoil: 0.05 }, shotgun: { range: 13, damage: 16, every: 0.85, recoil: 0.07, pellets: 8, spread: 0.08, ammo: 16 },
    smg: { range: 26, damage: 11, every: 0.07, recoil: 0.045, ammo: 150 }, rifle: { range: 45, damage: 20, every: 0.12, recoil: 0.025 },
    rocket: { range: 60, every: 1.3, recoil: 0.02, ammo: 5, rocket: true } };
  function fire(P) {   // straight rays along the aim (a shotgun fans out eight): no lock-on, a miss is a miss, and every round kicks the aim
    const G = GUNS[P.weapon];
    if (G.rocket) toys.rocket(P); else for (let i = 0; i < (G.pellets || 1); i++) ray(P, G, P.aim + (G.spread ? (rnd() - 0.5) * 2 * G.spread : 0));
    sim.stats.shots++; P.gunCd = G.every; P.aim += (rnd() - 0.5) * 2 * G.recoil;
    sim.crime(P, 'shooting');
    if (G.ammo && --P.ammo[P.weapon] <= 0) { P.guns.delete(P.weapon); P.weapon = 'pistol'; }
  }
  function ray(P, G, a) {
    const sh = Math.sin(a), ch = Math.cos(a);
    let reach = G.range, hit = null;
    for (let i = 1; i < reach; i++) if (blocked(P.x + sh * i, P.z + ch * i, 0.1)) reach = i;
    for (const o of everyone()) {
      const dx = o.x - P.x, dz = o.z - P.z, along = dx * sh + dz * ch;
      if (o === P || (o.cop && P.cop) || o.rag || o.state === 'driving' || along < 0.3 || along > reach || Math.abs(dx * ch - dz * sh) > 0.4) continue;
      reach = along; hit = o;
    }
    for (const b of sim.barrels) {
      const dx = b.x - P.x, dz = b.z - P.z, along = dx * sh + dz * ch;
      if (b.gone || along < 0.3 || along > reach || Math.abs(dx * ch - dz * sh) > 0.4) continue;
      reach = along; hit = null; b.fuse = 0; b.by = P;
    }
    reach = shootProps(P, sh, ch, reach);
    sim.events.push({ type: 'shot', fx: P.x + sh * 0.5, fy: P.y + 1.4, fz: P.z + ch * 0.5, x: P.x + sh * reach, y: P.y + 1.3, z: P.z + ch * reach, by: P.id, hit: +!!(hit && !hit.rag) });
    if (!hit || hit.rag) return;
    hit.hp -= P.cop && hit.isPlayer ? COP_ROUND : G.damage; hit.lastHit = sim.time;
    sim.crime(P, hit.cop ? (hit.hp <= 0 ? 'cop_ko' : 'cop_hit') : hit.hp <= 0 ? 'ko' : 'wound', hit.x, hit.z);
    if (hit.hp <= 0) { knock(hit, sh * 4, 1.2, ch * 4, 1.3); if (P.isPlayer && !hit.isPlayer) knockedOut(hit, P); } else { hit.state = 'stagger'; hit.t = 0; hit.strike = null; hit.push = { x: sh * 1.5, z: ch * 1.5 }; }
    provoke(hit);
  }
  /* The cash goes to whoever did it: the hand, the bumper, or the one whose grenade, shot barrel or rocket it was (and the wrecks that set off). A fall has no owner: the nearest player. */
  function knockedOut(o, by = nearP(o)) { const loot = o.wallet; o.wallet = 0; by.cash += loot; sim.stats.kos++; say(`knocked out ${o.id}, took $${loot}`); sim.events.push({ type: 'cash', amount: loot }); }
  /* Violence has witnesses: the victim and anyone tough nearby fight back, everyone else runs. */
  function provoke(victim) {
    const near = nearP(victim);
    if (!victim.isPlayer) victim.mood = victim.tough ? 'fight' : 'flee';
    for (const p of sim.peds) {
      if (p === victim || p.rag || p.state === 'driving' || hyp(p.x - near.x, p.z - near.z) > 15) continue;
      p.mood = p.tough && rnd() < 0.5 ? 'fight' : 'flee'; p.fear = null;
      if (CALM.has(p.state)) { p.state = p.mood; p.t = 0; }
    }
  }
  /* What people notice without being hit: every shot within 35 m and every blast within 45 m. The tough turn to look,
     the rest run from the sound. Reads this tick's events (called last in step), so fire/explode need no hook. */
  function hear() {
    for (const e of sim.events) {
      const boom = e.type === 'boom', x = boom ? e.x : e.fx, z = boom ? e.z : e.fz;
      if (!boom && e.type !== 'shot') continue;
      for (const p of sim.peds) {
        if (!CALM.has(p.state) || hyp(p.x - x, p.z - z) > (boom ? 45 : 35)) continue;
        if (p.tough) { p.wary = { x, z, until: sim.time + 2 }; continue; }
        p.state = 'flee'; p.mood = 'flee'; p.t = 0; p.fear = { x, z };
      }
    }
    for (const p of sim.peds) if (p.state === 'down' && p.hp <= 0 && !p.seen) { p.seen = true; sim.downed.push({ x: p.x, z: p.z, until: sim.time + 25 }); }
    while (sim.downed.length && sim.downed[0].until < sim.time) sim.downed.shift();
  }
  // ---- things that blow up: grenades, fuel barrels, burning cars ----------------------------------------------
  const POUCH = 6, REFILL_S = 5;   // a player's grenades come back one every 5 s up to the six they start with (a crate can still add up to 9)
  const BLAST = { grenade: 7, barrel: 8, car: 9, rocket: 7, sticky: 6, bomb: 9 };   // radius, m
  const RACK = 4, BOMB_CD = 1.5;   // a helicopter seat's bombs: four, one back every REFILL_S like grenades, one drop per 1.5 s
  /* One explosion: people inside the radius are thrown as ragdolls, cars are shoved and damaged, and barrels
     inside it go off a moment later. A car damaged to a wreck burns and then explodes itself: that is the chain. */
  function explode(x, y, z, R0, by) {   // by = the player who threw or shot what blew up, if any
    sim.crime(by, 'explosion', x, z);
    sim.stats.booms++; sim.events.push({ type: 'boom', x, y, z, size: R0 });
    for (const p of everyone()) {
      const dx = p.x - x, dz = p.z - z, d = hyp(dx, dz) || 0.01, k = 1 - d / R0, alive = p.hp > 0;
      if (k <= 0 || p.state === 'driving') continue;
      p.hp -= 130 * k; p.lastHit = sim.time;
      if (k < 0.25 && p.hp > 0 && !p.rag) { Object.assign(p, { state: 'stagger', t: 0, strike: null, push: { x: dx / d * 3, z: dz / d * 3 } }); continue; }   // the edge of a blast rocks you, it does not throw you
      knock(p, dx / d * 5 * k, 2 + 4 * k, dz / d * 5 * k);   // no-op for someone already down: they get the shove below
      for (const b of p.rag) b.applyImpulse({ x: dx / d * 7 * k * b.mass(), y: 5 * k * b.mass(), z: dz / d * 7 * k * b.mass() }, true);
      if (!p.isPlayer && alive && p.hp <= 0 && by) knockedOut(p, by);   // a wreck nobody set off pays nobody
    }
    for (const c of sim.cars) {
      const dx = c.x - x, dz = c.z - z, d = hyp(dx, dz) || 0.01, k = 1 - d / (R0 + 2), m = c.body.mass();
      if (k <= 0 || c.y - y > R0) continue;   // a heli flying over its own bomb's blast is out of it
      c.body.wakeUp(); c.body.applyImpulse({ x: dx / d * 7 * k * m, y: 4 * k * m, z: dz / d * 7 * k * m }, true);
      c.body.applyTorqueImpulse({ x: (rnd() - 0.5) * 4 * k * m, y: (rnd() - 0.5) * 2 * k * m, z: (rnd() - 0.5) * 4 * k * m }, true);
      c.damage = Math.min(1, c.damage + 1.1 * k * (c.armor || 1)); c.by = by || c.by;   // if this wrecks it, its blast is theirs too
    }
    for (const p of sim.props) if (!p.gone && hyp(p.x - x, p.z - z) < R0 * (p.kind === 'lamp' ? 0.6 : 1)) smash(p, p.x - x, p.z - z);
    for (const b of sim.barrels) if (!b.gone && b.fuse === null && hyp(b.x - x, b.z - z) < R0) { b.fuse = 0.15 + rnd() * 0.4; b.by = by; }
    for (const q of sim.players) if (hyp(q.x - x, q.z - z) < 40) provoke(q);   // everyone near runs or comes for you
  }
  function toss(P) {   // up and out along the aim: lands about 11 m away, rolls a few more, 2.2 s fuse
    const sh = Math.sin(P.aim), ch = Math.cos(P.aim);
    const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(P.x + sh * 0.6, P.y + 1.5, P.z + ch * 0.6).setLinvel(sh * 9, 5.5, ch * 9).setLinearDamping(0.3).setAngularDamping(4).setCcdEnabled(true));
    world.createCollider(R.ColliderDesc.ball(0.07).setMass(0.4).setRestitution(0.35).setFriction(0.9).setCollisionGroups(grp(G_RAG, G_WORLD | G_CAR)), body);
    sim.bombs.push({ body, fuse: 2.2, x: P.x, y: P.y + 1.5, z: P.z, by: P }); P.grenades--; P.h = P.aim;
  }
  /* From the heli's belly with the heli's own velocity, so it falls ahead the way a dropped thing does; it goes off on
     whatever it strikes (a jolt in its velocity), the 12 s fuse only catches one lodged somewhere still. */
  function drop(P) {
    const c = P.car, v = c.body.linvel();
    const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(c.x, c.y - c.T.hy - 0.45, c.z).setLinvel(v.x, Math.min(v.y, 0) - 1, v.z).setAngularDamping(2).setCcdEnabled(true));
    world.createCollider(R.ColliderDesc.ball(0.2).setMass(40).setRestitution(0.1).setCollisionGroups(grp(G_RAG, G_WORLD | G_CAR)), body);
    sim.bombs.push({ body, fuse: 12, heli: true, v, x: c.x, y: c.y - c.T.hy - 0.45, z: c.z, by: P }); P.bombs--; P.bombCd = BOMB_CD;
    sim.events.push({ type: 'drop', x: c.x, y: c.y, z: c.z });
  }
  function blastStep() {
    for (const b of sim.bombs) {
      b.fuse -= DT; Object.assign(b, b.body.translation());
      if (b.heli) { const v = b.body.linvel(); if (hyp(v.x - b.v.x, v.y - b.v.y, v.z - b.v.z) > 2.5 || b.y < groundH(b.x, b.z) + 0.1) b.fuse = 0; b.v = v; }   // free fall changes v by 0.16 m/s a tick: more is a hit
      if (b.fuse <= 0) { world.removeRigidBody(b.body); explode(b.x, b.y, b.z, b.heli ? BLAST.bomb : BLAST.grenade, b.by); }
    }
    sim.bombs = sim.bombs.filter(b => b.fuse > 0);
    for (const b of sim.barrels) {
      if (b.gone) continue;
      Object.assign(b, b.body.translation());
      if (b.fuse === null && sim.cars.some(c => hyp(c.vx, c.vz) > 7 && hyp(c.x - b.x, c.z - b.z) < c.T.hz + 0.5)) b.fuse = 0;   // rammed at speed
      if (b.fuse !== null && (b.fuse -= DT) <= 0) { b.gone = true; b.body.setEnabled(false); explode(b.x, b.y, b.z, BLAST.barrel, b.by); }
    }
    for (const c of sim.cars) {   // a wreck burns for 4 s, explodes, and is towed away 25 s later
      if (c.damage < 1) continue;
      if (c.fire == null && hyp(c.x - nearP(c).x, c.z - nearP(c).z) < 30) say(`${c.id} is on fire and will explode`);
      c.fire = (c.fire ?? 4) - DT;
      if (c.fire <= 0 && !c.blown) {
        c.blown = true;
        const d = c.driver;
        if (d) { unseat(d, c); if (d.isPlayer) say('your car blew up with you in it'); }
        explode(c.x, c.y, c.z, BLAST.car, d?.isPlayer ? d : c.by); c.by = null;
      }
      if (c.fire < -25 && !c.driver?.isPlayer) respawn(c);
    }
  }
  function pedBrain(p) {
    const P = nearP(p), dP = hyp(P.x - p.x, P.z - p.z), armed = P.weapon && P.state !== 'driving' && dP < 5;
    p.t += DT; p.cd -= DT;
    if (p.bench && p.state !== 'sit') p.bench = p.bench.by = null;   // anything that ends sitting or queueing frees the seat or the place in line
    if (p.state !== 'queue' && sim.queue.includes(p)) sim.queue.splice(sim.queue.indexOf(p), 1);
    switch (p.state) {
      case 'walk': case 'jog': {
        if (p.wary && wary(p)) break;
        if (p.state === 'walk' && p.t > p.until && (p.role === 'shopper' && lookAtShop(p) || p.role === 'sitter' && takeBench(p) || p.role === 'diner' && joinQueue(p))) break;
        if (p.state === 'jog' && p.t > p.until) { p.state = 'walk'; p.t = 0; }   // only the late run, and only until they have caught up
        if (p.angry && P.state !== 'driving' && !P.rag && dP < 4) {   // the really angry shout at whoever comes close and swing at anyone who stays
          if (sim.time - p.shout > 8) { p.shout = sim.time; say(`${p.id} shouts at ${P.name || P.id}`); sim.events.push({ type: 'shout', by: p.id, x: p.x, z: p.z }); }
          if (dP < 2) { p.state = p.mood = 'fight'; p.t = 0; break; }
        } else if (armed) { p.state = 'back'; p.t = 0; break; }
        const L = LOOPS[p.loop], w = L[p.wp], c = [(L[0][0] + L[2][0]) / 2, (L[0][1] + L[2][1]) / 2], o = p.off * (p.loop === 2 ? -1 : 1);
        let tx = w[0] + Math.sign(w[0] - c[0]) * o, tz = w[1] + Math.sign(w[1] - c[1]) * o;
        for (const k of sim.downed) { const d = hyp(p.x - k.x, p.z - k.z); if (d < 4) { tx = p.x + (p.x - k.x) / (d || 1) * 3; tz = p.z + (p.z - k.z) / (d || 1) * 3; } }   // keep clear of someone lying there
        const pace = p.state === 'jog' ? Math.max(p.pace, 3.2) : Math.min(p.pace, p.heavy ? 1.2 : 1.7);
        if (move(p, tx, tz, pace) < 1) p.wp = (p.wp + p.dir + 4) % 4;
        p.v = pace; break;
      }
      case 'sit': {   // walk to the seat, then sit facing out until the time is up
        const b = p.bench, fx = Math.sin(b.h), fz = Math.cos(b.h), rx = p.x - b.x, rz = p.z - b.z, side = rx * fz - rz * fx;
        const behind = rx * fx + rz * fz < 0.15 && Math.abs(side) < 1.4, k = Math.sign(side) || 1;   // people pass through a bench: walk round its end
        const d = behind ? 1 + move(p, b.x + fz * k * 1.5 + fx * 0.6, b.z - fx * k * 1.5 + fz * 0.6, 1.3) : move(p, b.x + fx * 0.3, b.z + fz * 0.3, 1.3);
        if (armed) { p.state = 'back'; p.t = 0; break; }
        if (b.gone) { leave(p, 30); break; }
        if (d > 0.25) { p.v = 1.3; break; }
        halt(p); p.h = b.h; p.v = 0;
        if (p.t > p.until) leave(p, 30);
        break;
      }
      case 'queue': {   // shuffle up to your place in line; the one at the counter is served for 4 to 8 s
        const k = sim.queue.indexOf(p), [sx, sz] = QUEUE[k], d = move(p, sx, sz, 1.2);
        if (armed) { p.state = 'back'; p.t = 0; break; }
        if (d > 0.3) { p.v = 1.2; p.served = 0; break; }
        halt(p); p.v = 0; face(p, k ? sx : sx + 2, k ? QUEUE[k - 1][1] : sz);
        if (!k && (p.served += DT) > 4 + p.seed % 5) leave(p, 60);
        break;
      }
      case 'shop':   // standing at a window, looking in
        halt(p); face(p, p.look.x, p.look.z); p.v = 0;
        if (armed) { p.state = 'back'; p.t = 0; }
        else if (p.t > p.until) { p.state = 'walk'; p.t = 0; p.until = 20; }   // not the same window again for 20 s
        break;
      case 'chat': {
        if (p.wary && wary(p)) break;
        if (armed) { p.state = 'back'; p.t = 0; break; }
        const m = p.mate, d = move(p, p.spot.x, p.spot.z, 1.2);
        if (d < 0.3) { halt(p); p.v = 0; face(p, m.x, m.z); } else p.v = 1.2;
        break;
      }
      case 'back': {   // a drawn gun this close: a few steps away, eyes on him
        const dx = p.x - P.x, dz = p.z - P.z, d = hyp(dx, dz) || 1;
        p.body.setLinvel({ x: dx / d * 1.8, y: Math.min(p.body.linvel().y, 0), z: dz / d * 1.8 }, true); face(p, P.x, P.z); p.v = 0.4;
        if (dP > 6.5 || !P.weapon || p.t > 4) { p.state = p.home; p.t = 0; }
        break;
      }
      case 'flee': {
        const F = p.fear || P; let ax = p.x - F.x, az = p.z - F.z; const d = hyp(ax, az) || 1; ax /= d; az /= d;
        if (blocked(p.x + ax * 2.5, p.z + az * 2.5)) [ax, az] = blocked(p.x - az * 2.5, p.z + ax * 2.5) ? [az, -ax] : [-az, ax];   // slide along the wall
        move(p, p.x + ax * 5, p.z + az * 5, p.heavy ? 3.2 : 4.4); p.v = p.heavy ? 3.2 : 4.4;
        if (p.caller && p.t > 3 && sim.time - p.called > 30 && hyp(p.x - F.x, p.z - F.z) > 15) { p.state = 'call'; p.t = 0; p.called = sim.time; break; }
        if (p.t > 7 && hyp(p.x - F.x, p.z - F.z) > 25 || p.t > 14) calm(p);
        break;
      }
      case 'call':   // far enough away: stop and phone the police; the call goes out after 4 s, someone close makes them run on
        halt(p); p.v = 0; face(p, P.x, P.z);
        if (dP < 8) { p.state = 'flee'; p.t = 0; }
        else if (p.t > 4) { sim.events.push({ type: 'cops_called', by: p.id, x: p.x, z: p.z, player: P.id }); say(`${p.id} called the cops`); calm(p); }
        break;
      case 'fight': {   // against the player, or against p.foe in a street fight between two people
        const F = p.foe || P, dF = hyp(F.x - p.x, F.z - p.z);
        if (F.state === 'driving' || F.rag || p.foe && p.foe.state === 'flee' && dF > 6 || p.hp < 22 || p.t > 25 || dF > 30) { if (p.hp < 22) { p.state = 'flee'; p.t = 0; p.fear = p.foe; p.foe = null; } else calm(p); break; }
        if (dF > 1.05) { move(p, F.x, F.z, 3.5); p.v = 3.5; } else { halt(p); face(p, F.x, F.z); p.v = 0; if (p.cd <= 0) { startStrike(p, rnd() < 0.72 ? 'punch' : 'kick'); p.cd += 0.4 + rnd() * 0.6; } }
        break;
      }
      case 'stagger':
        p.body.setLinvel({ x: p.push.x * (1 - p.t / 0.4), y: 0, z: p.push.z * (1 - p.t / 0.4) }, true); p.v = 0;
        if (p.t > 0.4) { p.state = p.mood || p.home; p.t = 0; }
        break;
      case 'down':
        if (p.t > (p.hp <= 0 ? (p.medic ? 120 : 22) : 3.2) && (resting(p) || p.t > 6)) { if (p.hp <= 0) { p.hp = 40; p.mood = 'flee'; } unrag(p); p.seen = false; p.state = 'getup'; p.t = 0; }
        break;
      case 'getup': halt(p); p.v = 0; if (p.t > 1.1) { p.state = p.mood || p.home; p.t = 0; p.wp = nearestWp(p); } break;
    }
  }
  const nearestWp = p => { const L = LOOPS[p.loop]; let b = 0; L.forEach((w, i) => { if (hyp(w[0] - p.x, w[1] - p.z) < hyp(L[b][0] - p.x, L[b][1] - p.z)) b = i; }); return b; };
  const STATE_WORDS = { jog: 'hurrying', shop: 'looking at a shopfront', chat: 'talking to someone', back: 'backing away from you', call: 'calling the cops', sit: 'sitting on a bench', queue: 'queueing at the noodle bar', ride: 'riding a bicycle' };
  const CALM = new Set(['walk', 'jog', 'shop', 'chat', 'sit', 'queue']);
  const QUEUE = [[10.6, 4], [10.6, 5.1], [10.6, 6.2], [10.6, 7.3]].map(([x, z]) => sq(x, z));   // the noodle bar counter, then the line along the kiosk wall
  /* A sitter takes the nearest free bench, a diner the noodle-bar line (four at most); both walk on for a while after. */
  function takeBench(p) {
    const b = sim.benches.filter(b => !b.by && !b.gone).sort((a, b) => hyp(a.x - p.x, a.z - p.z) - hyp(b.x - p.x, b.z - p.z))[0];
    if (!b || hyp(b.x - p.x, b.z - p.z) > 50) { p.t = 0; p.until = 15; return false; }
    b.by = p; p.bench = b; p.state = 'sit'; p.t = 0; p.until = 30 + p.seed % 30; return true;
  }
  function joinQueue(p) {
    if (sim.queue.length >= QUEUE.length) { p.t = 0; p.until = 20; return false; }
    sim.queue.push(p); p.state = 'queue'; p.t = 0; p.served = 0; return true;
  }
  /* Things happen without the player: now and then a really angry person picks a fight with someone walking past. */
  let nextBrawl = 40;
  function brawl() {
    if (sim.time < nextBrawl) return;
    nextBrawl = sim.time + 1;   // look again in a second until a pair is found
    const calmNow = p => p.state === 'walk' && !p.rag, a = sim.peds.find(p => p.angry && calmNow(p));
    const b = a && sim.peds.find(q => q !== a && calmNow(q) && hyp(q.x - a.x, q.z - a.z) < 6);
    if (!b) return;
    fightEach(a, b); nextBrawl = sim.time + 60 + rnd() * 30;
    say(`${a.id} starts a fight with ${b.id}`); sim.events.push({ type: 'brawl', a: a.id, b: b.id, x: a.x, z: a.z });
  }
  function fightEach(a, b) { for (const [p, q] of [[a, b], [b, a]]) Object.assign(p, { state: 'fight', mood: 'fight', foe: q, t: 0 }); }
  function leave(p, walkFor) { p.state = 'walk'; p.t = 0; p.until = walkFor + p.seed % 30; p.wp = nearestWp(p); }
  /* Back to what this person does: a talker returns to the spot only if it is still in the park or plaza and near
     (a straight walk across the road to it would go through buildings); anyone else rejoins their loop. */
  function calm(p) {
    p.state = p.home; p.mood = null; p.fear = null; p.foe = null; p.t = 0; p.v = 0; p.wp = nearestWp(p);
    if (p.home === 'chat' && hyp(p.x - p.spot.x, p.z - p.spot.z) > 20) p.spot = { x: p.x, z: p.z };
  }
  function wary(p) {   // a tough person turns toward a bang instead of running; true while they do
    if (sim.time > p.wary.until) { p.wary = null; return false; }
    halt(p); face(p, p.wary.x, p.wary.z); p.v = 0; return true;
  }
  /* A shopper stops at the first shopfront pane or place within 3.5 m of their loop and looks for 4 to 8 s. */
  function lookAtShop(p) {
    if ((Math.round(sim.time * 60) + p.seed) % 15) return false;
    const near = (x, z) => hyp(p.x - x, p.z - z) < 3.5;
    const t = sim.props.find(q => q.kind === 'glass' && !q.gone && near(q.x, q.z)) || PLACES.find(q => near(q.x, q.z));
    if (!t) return false;
    p.state = 'shop'; p.t = 0; p.look = t; p.until = 4 + (p.seed % 40) / 10; return true;
  }
  function strikes(p) {
    if (!p.strike) return;
    const s = p.strike; s.t += DT;
    if (!s.hit && s.t >= (s.type === 'kick' ? 0.24 : 0.14)) { s.hit = true; landStrike(p); }
    if (p.strike && s.t >= (s.type === 'kick' ? 0.52 : 0.32)) p.strike = null;
  }

  // ---- the player: one gamepad each (P.pad), written by the keyboard or by the AI's pilot -------------------
  /* Nothing in here walks, drives, routes or aims for the player (Jonas 15:47: "totally unacceptable to have
     autodrive ... it must be in native controls"). The sim reads stick, pedals, wheel and buttons, and that is all. */
  function resolve(name) {
    const key = String(name ?? '').trim().toLowerCase().replace(/\s+/g, '_');
    const car = sim.cars.find(c => c.id === key), ped = sim.peds.find(p => p.id === key), place = PLACES.find(p => p.name === key), barrel = sim.barrels.find(b => b.id === key && !b.gone);
    return car ? { kind: 'car', car } : ped ? { kind: 'ped', ped } : place ? { kind: 'place', place } : barrel ? { kind: 'barrel', barrel } : null;
  }
  /* Stopped: step out. Moving: bail out, a dive out of the door that the car's speed turns into a tumble above 8 m/s,
     while the car rolls on driverless and crashes wherever it goes. */
  function exitCar(P) {
    const c = P.car, v = Math.abs(c.speed), d = door(c);
    if (c.kind === 'heli' && c.alt > 1.2) return say('land first: let go of climb and it sinks');
    if (c.kind === 'boat' && !dry(d.x, d.z) && !dry(2 * c.x - d.x, 2 * c.z - d.z)) return say('no dry land here: steer the boat beside the pier');
    c.brain = null;
    if (v <= 3) { drive(c, { handbrake: true }); if (c.T.rider) { P.state = 'leaving'; P.t = 0; } else unseat(P, c); return; }   // off a bike or out of a boat takes a moment: the get-off
    unseat(P, c);
    const [lx] = local(c, P.x, P.z), out = Math.sign(lx) || 1, sh = Math.sin(c.h), ch = Math.cos(c.h);
    const ox = out * ch * 3.5, oz = -out * sh * 3.5;   // the car's left (+x local) in world axes, times the dive speed
    sim.events.push({ type: 'bail', x: P.x, y: P.y + 0.8, z: P.z, speed: v });
    if (v > 8) { P.hp -= (v - 8) * 1.5; P.lastHit = sim.time; knock(P, c.vx * 0.75 + ox, 2.2, c.vz * 0.75 + oz); }
    else P.body.setLinvel({ x: c.vx * 0.5 + ox, y: 1.5, z: c.vz * 0.5 + oz }, true);
    if (P.isPlayer) say(`bailed out of ${c.id} at ${Math.round(v * 3.6)} km/h`);
  }
  function deliver(c) {
    const pay = Math.round(c.T.value * (1 - 0.7 * c.damage) / 10) * 10;
    c.driver.cash += pay; sim.stats.delivered++; say(`sold ${c.id} (${c.color} ${c.type}) at the chop shop for $${pay}`); sim.events.push({ type: 'cash', amount: pay });
    unseat(c.driver, c); c.stolen = false;
    respawn(c);
  }
  const WALK = 2.3, RUN = 5.2, BODY_R = 0.28;
  function playerPad(P) {
    const u = P.pad, enter = u.enter && !P.held;   // enter acts on the press, not while held
    P.held = u.enter;
    P.aim = wrap(P.aim + clamp(u.look || 0, -1, 1) * 3.5 * DT);
    if (P.car) {
      if (enter) return exitCar(P);
      drive(P.car, u); toys.carPad(P, u);
      if (u.throw && !P.threw && P.car.kind === 'heli' && P.car.alt > 2 && P.bombs > 0 && P.bombCd <= 0) drop(P);   // G / Nade / the model's 'b' in the heli
      P.threw = u.throw;
      if (u.det && !P.dets) toys.detonate(P);
      P.dets = u.det;
      const shop = PLACES[0].road;
      if (P.car.stolen && !P.car.police && hyp(P.car.x - shop[0], P.car.z - shop[1]) < 9 && Math.abs(P.car.speed) < 1.5) deliver(P.car);
      return;
    }
    if (enter) {   // the door within reach opens; a driver who sees a hand coming for the door stops
      const near = sim.cars.map(c => ({ c, d: hyp(door(c, P).x - P.x, door(c, P).z - P.z) })).sort((a, b) => a.d - b.d)[0];
      if (near.d < 1.9 && Math.abs(near.c.speed) < 3) { halt(P); P.state = 'entering'; P.t = 0; P.car = near.c; return; }
      if (near.d < 5 && near.c.brain) near.c.yieldT = 2.5;
    }
    const tilt = hyp(u.mx, u.mz);   // a light tilt turns on the spot, a full one walks
    if (tilt > 0.3) { P.v = u.run ? RUN : WALK; move(P, P.x + u.mx * 4, P.z + u.mz * 4, P.v); } else { halt(P); P.v = 0; if (tilt > 0.02) face(P, P.x + u.mx, P.z + u.mz); }
    if (u.jump && P.y - groundH(P.x, P.z) < 0.06 && !(P.air > 0)) { const v = P.body.linvel(); P.body.setLinvel({ x: v.x, y: 4.3, z: v.z }, true); P.air = 0.55; }
    if (u.swap && !P.swapped) { const own = [null, ...SLOTS.filter(w => P.guns.has(w))]; P.weapon = own[(own.indexOf(P.weapon) + 1) % own.length]; P.gunCd = 0.2; }
    if (u.pick !== P.picked && SLOTS.includes(u.pick)) {   // the wheel: a gun you carry goes in the hand, a throwable becomes what G throws
      if (u.pick === 'fists') P.weapon = null; else if (P.guns.has(u.pick)) { P.weapon = u.pick; P.gunCd = 0.2; } else if (u.pick === 'grenade' || u.pick === 'sticky') P.throwable = u.pick;
    }
    P.picked = u.pick; P.swapped = u.swap; P.gunCd -= DT;
    if (u.throw && !P.threw) { if (P.throwable === 'sticky' && P.stickies > 0) toys.stick(P); else if (P.grenades > 0) toss(P); }
    if (u.det && !P.dets) toys.detonate(P);
    P.threw = u.throw; P.dets = u.det;
    if (u.shoot && P.weapon) { P.h = P.aim; if (P.gunCd <= 0) fire(P); }
    else if (u.punch) startStrike(P, 'punch');
    else if (u.kick) startStrike(P, 'kick');
  }
  /* What the controller model is shown with every question. The AI's only senses, in the words a pad player has:
     the one thing the plan named (distance and where it is: on foot off the camera's forward, as on the screen the stick is
     read against, and off the aim; in a car off the nose), free metres on four sides and own state. `cam` is the chase
     camera's heading (the nose when there is no camera). No route, no map, no stick values, no compass. */
  const COMPASS = Object.fromEntries(DIRS.map((d, i) => [d.toLowerCase(), Math.atan2(Math.sin(i * Math.PI / 4), -Math.cos(i * Math.PI / 4))]));
  const sight = (o, h, y, max) => world.castRay(new R.Ray({ x: o.x, y: o.y + y, z: o.z }, { x: Math.sin(h), y: 0, z: Math.cos(h) }), max, true, undefined, grp(0xffff, G_WORLD))?.timeOfImpact ?? max;
  const off = a => { const d = Math.round(wrap(a) * 180 / Math.PI); return Math.abs(d) < 3 ? 'ahead' : `${Math.abs(d)} deg ${d < 0 ? 'left' : 'right'}`; };   // a target at a larger heading than the nose is on the left
  sim.sense = (target, cam, P = sim.player) => {
    const c = P.state === 'driving' ? P.car : null, o = c || P, key = String(target ?? '').toLowerCase(), t = resolve(key);
    const fwd = c ? c.h : cam ?? P.h, free = a => Math.round(sight(o, fwd + a, c ? 0.2 : 1, 30));
    const s = { driving: !!c, kmh: Math.round((c ? c.speed : P.v) * 3.6),
      free: { ahead: free(0), left: free(Math.PI / 2), right: free(-Math.PI / 2), behind: free(Math.PI) }, hp: Math.round(Math.max(0, P.hp)), weapon: P.weapon || 'fists', target: null, ...(c?.kind === 'heli' ? { alt: Math.round(c.alt), bombs: P.bombs } : {}) };   // in the air: handbrake climbs, letting go sinks
    if (!t) return s;
    const q = t.kind === 'ped' ? t.ped : t.kind === 'barrel' ? t.barrel : t.kind === 'car' ? (c ? t.car : door(t.car, P)) : c ? { x: t.place.road[0], z: t.place.road[1] } : t.place;
    const want = Math.atan2(q.x - o.x, q.z - o.z);
    s.target = { id: key, kind: t.kind === 'car' && t.car === c ? 'own car' : t.kind, dist: Math.round(hyp(q.x - o.x, q.z - o.z)), ...(c ? { nose: off(fwd - want) } : { screen: off(fwd - want), aim: off(P.aim - want) }) };
    return s;
  };
  /* A player off the heightfield or sunk under it (seen live: one fell forever outside the map) is put back by the
     fountain after 2 s, out of any ragdoll. */
  function rescue(P) {
    const c = P.state === 'driving' && P.car, t = c || (P.rag ? P.rag[0].translation() : P);
    const out = Math.abs(t.x) > EDGE_X + 2 || t.z < sqz(-59) - 2 || t.z > 79 || t.y < groundH(t.x, t.z) - 2.5;
    P.lost = out ? (P.lost || 0) + DT : 0;
    if (P.lost < 2) return;
    P.lost = 0;
    if (c) { place(c, map.fountain.x, sqz(NODES[0][1]), Math.PI / 2); sim.events.push({ type: 'respawn' }); return; }   // the heli flew over a wall, a car fell through: back on the north avenue, still driving
    if (P.rag) unrag(P); P.state = 'idle'; P.t = 0;
    const x = map.fountain.x + 6, z = map.fountain.z;
    P.body.setTranslation({ x, y: groundH(x, z) + 0.05, z }, true); P.body.setLinvel({ x: 0, y: 0, z: 0 }, true); P.x = x; P.z = z;
    sim.events.push({ type: 'respawn' });
  }
  function playerStep(P) {
    P.t += DT; P.cd -= DT; P.air -= DT;
    if (P.hp < 100 && sim.time - P.lastHit > 6 && !P.rag) P.hp = Math.min(100, P.hp + 2.5 * DT);
    switch (P.state) {
      case 'entering':
        halt(P); face(P, P.car.x, P.car.z);
        if (P.t > 0.65) {
          const c = P.car, old = c.driver;
          if (Math.abs(c.speed) > 4 || hyp(door(c, P).x - P.x, door(c, P).z - P.z) > 2.2) { P.state = 'idle'; P.car = null; break; }
          if (old) { unseat(old, c); const sh = Math.sin(c.h), ch = Math.cos(c.h); old.hp -= 8; knock(old, ch * 3.2, 1.6, -sh * 3.2, 1); old.mood = old.tough ? 'fight' : 'flee'; provoke(old); }
          seat(P, c); c.brain = null; c.mem = {}; c.yieldT = 0; c.panic = 0;
          if (!c.stolen) { sim.crime(P, old || c.police ? 'carjack' : 'theft', c.x, c.z); c.stolen = true; sim.stats.stolen++; say(old ? `pulled ${old.id} out and stole ${c.id} (${c.color} ${c.type})` : `stole parked ${c.id} (${c.color} ${c.type})`); sim.events.push({ type: 'steal', car: c }); }
        }
        return;
      case 'stagger':
        P.body.setLinvel({ x: P.push.x * (1 - P.t / 0.35), y: 0, z: P.push.z * (1 - P.t / 0.35) }, true); P.v = 0;
        if (P.t > 0.35) { P.state = 'idle'; P.t = 0; }
        return;
      case 'down':
        if (P.t > (P.hp <= 0 ? 4.5 : 2.4) && (resting(P) || P.t > 5)) {
          unrag(P); P.state = 'getup'; P.t = 0;
          if (P.hp <= 0) {   // knocked out: wake up outside the hotel, lighter in the pocket
            const fine = Math.min(P.cash, 150), h = PLACES[2];
            P.cash -= fine; sim.stats.knocked++; P.hp = 100; P.grenades = POUCH; say(`you were knocked out and lost $${fine}`);
            P.body.setTranslation({ x: h.x + 1, y: groundH(h.x, h.z) + 0.05, z: h.z }, true); sim.events.push({ type: 'respawn' });
            for (const p of sim.peds) if (p.state === 'fight') { p.state = 'walk'; p.mood = null; p.wp = nearestWp(p); }
          }
        }
        return;
      case 'getup': halt(P); P.v = 0; if (P.t > 0.9) { P.state = 'idle'; P.t = 0; } return;
      case 'leaving': if (P.t > 0.45) unseat(P, P.car); return;
    }
    playerPad(P);
  }

  // ---- population -----------------------------------------------------------------------------------------
  const wallet = n => n % 4 === 0 ? 500 + (n * 37 % 8) * 100 : 20 + (n * 37 % 12) * 10;   // every fourth person carries real money, so a fight can pay like a car
  /* A player walks out of the hotel side street, armed. Ids are the caller's (the server's connection ids); a second
     join under the same id is the same player coming back. Leaving frees the car and the body. */
  sim.join = (id, name = id, slot = [...Array(256).keys()].find(n => !sim.players.some(q => q.slot === n))) => {
    const old = sim.players.find(q => q.id === id), k = sim.players.length, a = slot * 2.4, r = 6 + slot % 8;   // the shared city drops you in a ring round the plaza fountain, where everyone else lands too
    if (old) return old;
    const q = solo ? makePed(sqx(-88) + (k % 6) * 1.6, sqz(30) - Math.floor(k / 6 % 8) * 1.6, true, id) : makePed(map.fountain.x + Math.sin(a) * r, map.fountain.z + Math.cos(a) * r, true, id);
    Object.assign(q, { name, slot, cash: 0, pad: { ...REST }, h: solo ? Math.PI / 2 : a, aim: solo ? Math.PI / 2 : a, weapon: 'pistol', gunCd: 0, grenades: POUCH, refill: 0, bombs: RACK, bombCd: 0, rack: 0, tick: 0, guns: new Set(['pistol', 'rifle']), ammo: {}, stickies: 0, throwable: 'grenade', score: 0 });
    sim.players.push(q);
    return q;
  };
  sim.leave = id => {
    const q = sim.players.find(q => q.id === id);
    if (!q) return;
    if (q.car) { const c = q.car; q.state === 'driving' ? unseat(q, c) : (q.car = null); c.brain = null; }
    if (q.rag) unrag(q);
    world.removeRigidBody(q.body); sim.players.splice(sim.players.indexOf(q), 1);
  };
  if (solo) { sim.player = sim.join('you'); sim.pad = sim.player.pad; }
  Object.defineProperty(sim, 'cash', { get: () => sim.player ? sim.player.cash : 0 });   // the local player's; a server has none
  const open = (x, z) => map.trees.every(t => hyp(t.x - x, t.z - z) > 2) && hyp(x - map.fountain.x, z - map.fountain.z) > 5;
  let spot;
  for (let i = 0; i < 30; i++) {
    /* 3 talking pairs; the rest by seed: route walkers, shoppers, sitters and diners on the plaza, and a few who are late and
       run until they catch up (Jonas 27 Nov: "goofy that all the AI npcs always run"). */
    const p = makePed(0, 0, false), talker = i < 6, kind = talker ? -1 : p.seed % 6;
    if (kind === 2) { p.role = 'late'; p.state = 'jog'; p.loop = p.seed % 2; p.pace = 3.2 + rnd() * 0.6; p.until = 20 + p.seed % 25; }
    else if (kind === 1 || kind === 5) p.role = 'shopper';
    else if (kind === 3 || kind === 4) { p.role = kind === 3 ? 'sitter' : 'diner'; p.loop = 1; p.until = 5 + p.seed % 20; }
    const L = LOOPS[p.loop], w = L[p.wp], n = L[(p.wp + 3) % 4], k = rnd();
    p.x = n[0] + (w[0] - n[0]) * k; p.z = n[1] + (w[1] - n[1]) * k; p.wp = p.dir > 0 ? p.wp : (p.wp + 3) % 4;
    if (talker) {
      if (!(i & 1)) { const r = i === 2 ? map.plaza : map.park; do { spot = { x: r.x0 + 9 + rnd() * (r.x1 - r.x0 - 18), z: r.z0 + 9 + rnd() * (r.z1 - r.z0 - 18) }; } while (!open(spot.x, spot.z)); }
      p.role = 'talker'; p.home = p.state = 'chat'; p.spot = { x: spot.x + (i & 1 ? 0.55 : -0.55), z: spot.z };
      if (i & 1) { p.mate = sim.peds[sim.peds.length - 1]; p.mate.mate = p; }
      p.x = p.spot.x; p.z = p.spot.z;
    }
    p.body.setTranslation({ x: p.x, y: groundH(p.x, p.z) + 0.03, z: p.z }, true);
    p.wallet = wallet(i); sim.peds.push(p);
  }
  const types = ['sedan', 'sport', 'suv', 'sedan', 'truck', 'sedan', 'suv'];
  // parked cars keep more than the chop shop's 9 m from its door on the squeezed grid: a car stolen there would sell itself
  for (const [x, z, h, type] of [[-58, -41.8, Math.PI / 2, 'sport'], [30, -41.8, Math.PI / 2, 'sedan'], [-22, -54.2, -Math.PI / 2, 'suv'], [55, 41.8, -Math.PI / 2, 'sport'], [-90.2, 8, 0, 'sedan'], [6.2, -15, Math.PI, 'suv'], [77.8, 20, 0, 'sedan'], [-20, 54.2, -Math.PI / 2, 'truck']])
    makeCar(type, sqx(x), sqz(z), h, COLORS[Math.floor(rnd() * COLORS.length)]);
  types.forEach((type, i) => {
    const e = EDGES[i % EDGES.length], l = i % 2 ? lane(e[0], e[1]) : lane(e[1], e[0]), k = 0.25 + rnd() * 0.5, x = l.s.x + l.dx * l.len * k, z = l.s.z + l.dz * l.len * k;
    const c = makeCar(type, x, z, Math.atan2(l.dx, l.dz), COLORS[Math.floor(rnd() * COLORS.length)]), d = makePed(x, z, false);
    d.wallet = wallet(i + 1); sim.peds.push(d); seat(d, c);
    Object.assign(c, { path: [{ x, z }, l.e], seg: 0, brain: { lane: l, cruise: 30 + rnd() * 14 } });
  });
  /* The toys: two bikes by the hotel side street where players walk out, a speedboat beside the pier, a helicopter on the plaza. */
  for (const [type, x, z, h, color] of [['bike', ...sq(-90.2, 34), 0, 'red'], ['bike', ...sq(-77.8, 20), Math.PI, 'black'], ['boat', PIER.x1 + 2.6, RAIL_Z + 30, 0, 'white'], ['heli', ...sq(28, 24), 0, 'blue']])
    makeCar(type, x, z, h, color).home = [x, z, h];
  makeCar('sport', ...sq(-79.4, 46), Math.PI, 'orange').toy = 'rocket';   // parked by the spawn: fire boosts it, punch hops it (toys.js)
  const toys = createToys(sim, R, { world, rnd, DT, explode, knock, blocked, groundH, sq, local, say, hyp, everyone, provoke, GUNS, BLAST,
    groups: grp(G_WORLD, 0xffff), ragGroups: grp(G_RAG, G_WORLD | G_CAR) });
  sim.toys = toys;   // the wire carries toys.write/read (world) and writePlayer/readPlayer (inside each player record)
  {
    const [x, z] = sq(-90.2, 26), c = makeCar('suv', x, z, 0, 'white'), d = makePed(x, z, false);
    d.wallet = 20; sim.peds.push(d); seat(d, c);
    c.medic = { home: { x, z }, job: null, treat: 0 }; c.path = null;
  }
  for (const c of sim.cars) if (!c.brain) drive(c, { handbrake: true });
  // fuel barrels in threes on the pavement edge, where traffic, parked cars and passers-by are all in reach
  for (const [x, z] of [[-20, -39.2], [45, -39.2], [-60, 39.3], [20, 39.3], [8.8, 20], [-75.2, -10], [75.2, 10]].map(([x, z]) => sq(x, z)))
    for (const [ox, oz] of [[0, 0], [0.75, 0], [0.37, 0.65]]) {
      if (blocked(x + ox, z + oz, 0.4)) continue;
      const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x + ox, groundH(x + ox, z + oz) + 0.47, z + oz).setAngularDamping(1));
      world.createCollider(R.ColliderDesc.cylinder(0.45, 0.3).setMass(40).setFriction(0.8).setCollisionGroups(grp(G_RAG, G_WORLD | G_CAR)), body);
      sim.barrels.push({ id: 'barrel' + (sim.barrels.length + 1), body, fuse: null, gone: false, x: x + ox, y: 0.5, z: z + oz });
    }
  // cyclists and dog walkers (specials.js), from their own random stream so nothing above moves
  const specials = createSpecials(sim, { rnd: mulberry(seed * 31 + 5), DT, NODES, EDGES, ROAD_HW, makePed, knock, move, groundH, blocked, hyp, wrap, clamp, everyone, say });
  /* A bike lying on the road and a dog are in a walker's way: people and players only (G_PET), so no wheel bumps over them and no sight ray stops at them. */
  const LYING = { hx: 0.3, hz: 0.55 }, pet = (o, desc) => { o.body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(o.x, 0, o.z)); world.createCollider(desc.setCollisionGroups(grp(G_PET, G_PED)), o.body); };
  for (const b of sim.bikes) { pet(b, R.ColliderDesc.cuboid(LYING.hx, 0.2, LYING.hz)); b.body.setEnabled(false); }
  for (const d of sim.dogs) pet(d, R.ColliderDesc.ball(0.22));

  // ---- breakables: glass, crates, fences, lamp posts, hydrants -----------------------------------------------
  /* Props are real bodies where they must be (crates, poles, planks, shards), static colliders where they only
     stand (fence, hydrant, lamp), and plain proximity tests where they cannot block anything (glass). Debris is
     capped and expires, so a street of wreckage stays cheap; sleeping bodies cost nothing. */
  const MAX_DEBRIS = 60, REACH = { glass: 0.8, crate: 0.6, fence: 1.6, lamp: 0.5, hydrant: 0.5, bench: 0.9 };
  const MIN_KMH = { glass: 3, crate: 5, fence: 5, lamp: 9, hydrant: 5, bench: 4 };   // m/s a car needs to break it
  const DENT = { glass: 0.01, crate: 0.03, fence: 0.04, lamp: 0.12, hydrant: 0.06, bench: 0.03 };
  sim.debris = []; sim.pickups = []; sim.queue = [];
  sim.props = [...map.props, ...map.lamps.map(l => ({ kind: 'lamp', x: l.x, z: l.z, lamp: l }))].map((p, i) => ({ ...p, id: p.kind + i, gone: false, jet: 0 }));
  sim.benches = sim.props.filter(p => p.kind === 'bench');
  const solid = (p, desc) => { p.col = world.createCollider(desc.setFriction(0.5).setCollisionGroups(grp(G_WORLD, 0xffff))); };
  for (const p of sim.props) {
    if (p.kind === 'fence') { solid(p, R.ColliderDesc.cuboid(2, 0.55, 0.06).setTranslation(p.x, CURB + 0.55, p.z)); walls.push({ x: p.x, z: p.z, hx: 2, hz: 0.06, of: p }); }
    else if (p.kind === 'hydrant') { solid(p, R.ColliderDesc.cylinder(0.4, 0.2).setTranslation(p.x, CURB + 0.4, p.z)); walls.push({ x: p.x, z: p.z, hx: 0.2, hz: 0.2, of: p }); }
    else if (p.kind === 'bench')   // cars and bodies hit a bench, people pass through it, so a sitter can sit on it
      p.col = world.createCollider(R.ColliderDesc.cuboid(0.9, 0.25, 0.3).setTranslation(p.x, CURB + 0.25, p.z).setRotation(yawQuat(p.h)).setCollisionGroups(grp(G_WORLD, G_CAR | G_RAG)));
    else if (p.kind === 'crate') {
      p.body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(p.x, groundH(p.x, p.z) + 0.46, p.z).setAngularDamping(1.5));
      world.createCollider(R.ColliderDesc.cuboid(0.45, 0.45, 0.45).setMass(15).setFriction(0.7).setCollisionGroups(grp(G_RAG, G_WORLD | G_CAR)), p.body);
    }
  }
  function debris(kind, x, y, z, hx, hy, hz, v, ttl) {
    const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, y, z).setLinvel(v.x, v.y, v.z).setAngvel({ x: rnd() * 8 - 4, y: rnd() * 8 - 4, z: rnd() * 8 - 4 }).setLinearDamping(0.2).setAngularDamping(0.8));
    world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setMass(kind === 'pole' ? 40 : 1).setFriction(0.6).setRestitution(0.2).setCollisionGroups(grp(G_RAG, G_WORLD | G_CAR)), body);
    sim.debris.push({ kind, body, ttl, hx, hy, hz });
    if (sim.debris.length > MAX_DEBRIS) world.removeRigidBody(sim.debris.shift().body);
  }
  const burst = (kind, x, y, z, n, size, ix, iz, ttl) => { for (let i = 0; i < n; i++) debris(kind, x + (rnd() - 0.5) * size, y + rnd() * size * 0.6, z + (rnd() - 0.5) * size, kind === 'shard' ? 0.1 + rnd() * 0.12 : 0.5, kind === 'shard' ? 0.02 : 0.05, kind === 'shard' ? 0.1 + rnd() * 0.1 : 0.05, { x: ix * 0.3 + (rnd() - 0.5) * 4, y: 1 + rnd() * 3, z: iz * 0.3 + (rnd() - 0.5) * 4 }, ttl); };
  const LOOT = ['cash', 'grenade', 'health'];
  /* (ix, iz) is the push that broke it, so the pieces fly the way the car or the bullet was going. */
  function smash(p, ix, iz) {
    if (p.gone || (p.kind === 'hydrant' && p.jet > 0)) return;
    const y = p.kind === 'glass' ? 1.6 : 0.6;
    sim.stats.broken++; sim.events.push({ type: 'smash', kind: p.kind, x: p.x, y, z: p.z });
    if (p.kind === 'hydrant') { p.jet = 6; return; }
    p.gone = true;
    if (p.kind === 'glass') burst('shard', p.x, 1.2, p.z, 14, p.w * 0.6, ix, iz, 4);
    else if (p.kind === 'crate') {
      const t = p.body.translation(); world.removeRigidBody(p.body);
      burst('plank', t.x, t.y, t.z, 4, 0.8, ix, iz, 20);
      const kind = LOOT[Math.floor(rnd() * LOOT.length)]; sim.pickups.push({ id: p.id, kind, x: t.x, z: t.z, ttl: 60 });
    } else if (p.kind === 'fence' || p.kind === 'bench') { world.removeCollider(p.col, true); burst('plank', p.x, 0.7, p.z, 3, p.kind === 'bench' ? 1.6 : 3, ix, iz, 20); }
    else if (p.kind === 'lamp') {
      world.removeCollider(p.lamp.col, true); p.lamp.dead = true;
      const d = hyp(ix, iz) || 1; debris('pole', p.x, CURB + 2.6, p.z, 0.08, 2.6, 0.08, { x: ix / d * 2, y: 1, z: iz / d * 2 }, 40);
      const body = sim.debris[sim.debris.length - 1].body; body.applyTorqueImpulse({ x: iz / d * 60, y: 0, z: -ix / d * 60 }, true);
    }
  }
  function ram(c, p) {
    const sp = Math.sign(c.speed || 1), v = { x: c.vx, z: c.vz };
    c.damage = Math.min(1, c.damage + DENT[p.kind]); if (c.dents.length < 12) c.dents.push({ x: 0, z: sp * c.T.hz, depth: 0.1 });
    if (p.kind === 'lamp') c.body.applyImpulse({ x: -v.x * c.body.mass() * 0.15, y: 0, z: -v.z * c.body.mass() * 0.15 }, true);
    smash(p, v.x, v.z);
  }
  /* A bullet passes through glass and breaks it; crates and hydrants stop it. Returns how far the bullet got. */
  function shootProps(P, sh, ch, reach) {
    for (const p of sim.props) {
      if (p.gone || !['glass', 'crate', 'hydrant'].includes(p.kind)) continue;
      const dx = p.x - P.x, dz = p.z - P.z;
      if (p.kind === 'glass') {
        const den = sh * -p.tz + ch * p.tx, t = den ? (dx * -p.tz + dz * p.tx) / den : -1;
        if (t > 0.3 && t < reach && Math.abs((P.x + sh * t - p.x) * p.tx + (P.z + ch * t - p.z) * p.tz) < p.w / 2) smash(p, sh * 6, ch * 6);
      } else {
        const along = dx * sh + dz * ch;
        if (along > 0.3 && along < reach && Math.abs(dx * ch - dz * sh) < 0.5) { reach = along; smash(p, sh * 6, ch * 6); }
      }
    }
    return reach;
  }
  function propStep() {
    const rags = everyone().filter(o => o.rag);   // once per tick: glass checks it for every pane
    for (const p of sim.props) {
      if (p.gone) continue;
      for (const c of sim.cars) {
        if (hyp(c.vx, c.vz) < MIN_KMH[p.kind] || c.body.isSleeping()) continue;
        const [lx, lz] = local(c, p.x, p.z), r = REACH[p.kind];
        if (Math.abs(lx) < c.T.hx + r && Math.abs(lz) < c.T.hz + r) { ram(c, p); break; }
      }
      if (p.kind === 'glass' && !p.gone) for (const o of rags) {
        if (hyp(o.x - p.x, o.z - p.z) > 1.3) continue;
        const v = o.rag[0].linvel(); if (hyp(v.x, v.z) > 5) smash(p, v.x, v.z);
      }
      if (p.jet > 0) jet(p);
    }
    for (const k of sim.pickups) {
      k.ttl -= DT;
      const P = nearP(k);
      if (hyp(P.x - k.x, P.z - k.z) < 1.4 && P.hp > 0) {
        k.ttl = 0; sim.events.push({ type: 'pickup', kind: k.kind, x: k.x, z: k.z });
        if (k.kind === 'cash') { P.cash += 120; say('found $120 in a crate'); } else if (k.kind === 'grenade') { P.grenades = Math.min(9, P.grenades + 1); say('found a grenade in a crate'); } else { P.hp = Math.min(100, P.hp + 40); say('found a medkit in a crate'); }
      }
    }
    sim.pickups = sim.pickups.filter(k => k.ttl > 0);
    for (const d of sim.debris) d.ttl -= DT;
    for (const d of sim.debris) if (d.ttl <= 0) world.removeRigidBody(d.body);
    sim.debris = sim.debris.filter(d => d.ttl > 0);
  }
  /* Water jet: pushes people off their feet and lifts anything light that is close. */
  function jet(p) {
    p.jet -= DT;
    const near = (x, z) => hyp(x - p.x, z - p.z) < 3.2, lift = (b, k) => { const m = b.mass(), dx = b.translation().x - p.x, dz = b.translation().z - p.z, d = hyp(dx, dz) || 1; b.applyImpulse({ x: dx / d * m * 0.3 * k, y: m * 0.2 * k, z: dz / d * m * 0.3 * k }, true); };
    for (const o of everyone()) {
      if (o.state === 'driving' || !near(o.x, o.z)) continue;
      if (o.rag) o.rag.forEach(b => lift(b, 0.6));
      else if (Math.floor(sim.time * 60) % 30 === 0 && !o.isPlayer) { const d = hyp(o.x - p.x, o.z - p.z) || 1; Object.assign(o, { state: 'stagger', t: 0, strike: null, push: { x: (o.x - p.x) / d * 3, z: (o.z - p.z) / d * 3 } }); }
    }
    for (const d of sim.debris) if (near(d.body.translation().x, d.body.translation().z) && d.kind !== 'pole') lift(d.body, 1);
    for (const q of sim.props) if (q.kind === 'crate' && !q.gone && near(q.body.translation().x, q.body.translation().z)) lift(q.body, 1);
  }

  // ---- one 60 Hz tick ---------------------------------------------------------------------------------------
  sim.step = () => {
    sim.time += DT; sim.events.length = 0;
    brawl(); distract();
    for (const p of sim.peds) if (p.state !== 'driving' && p.state !== 'ride') p.cop ? police.copBrain(p) : pedBrain(p);
    for (const P of sim.players) { P.tick = P.tick + 1 & 0xffff; playerStep(P); rescue(P); if (P.grenades >= POUCH) P.refill = 0; else if ((P.refill += DT) >= REFILL_S) { P.grenades++; P.refill = 0; } P.bombCd -= DT; if (P.bombs >= RACK) P.rack = 0; else if ((P.rack += DT) >= REFILL_S) { P.bombs++; P.rack = 0; } }
    for (const p of everyone()) strikes(p);
    for (const c of sim.cars) {
      if (c.off) continue;   // a police car waiting in the pool
      if (c.driver?.cop) police.copDrive(c);
      else if (c.medic && c.driver && !c.driver.isPlayer) ambulance(c);
      else if (c.brain && c.driver && !c.driver.isPlayer) traffic(c);
      else if (c.driver?.state !== 'driving') drive(c, !c.driver && Math.abs(c.speed) > 2 ? { brake: 0.06 } : { handbrake: true });   // a bailed-out car rolls on, slowing
      else if (c.body.isSleeping()) c.body.wakeUp();   // a parked car sleeps; engine force alone does not wake it
      if (c.veh && !c.body.isSleeping()) c.veh.updateVehicle(DT, undefined, grp(0xffff, G_WORLD));
    }
    blastStep();
    propStep();
    specials.step();
    for (const b of sim.bikes) { const lies = b.down && !b.gone; if (lies !== b.body.isEnabled()) b.body.setEnabled(lies); if (lies) { b.body.setNextKinematicTranslation({ x: b.x, y: groundH(b.x, b.z) + 0.2, z: b.z }); b.body.setNextKinematicRotation(yawQuat(b.h)); } }
    for (const d of sim.dogs) d.body.setNextKinematicTranslation({ x: d.x, y: groundH(d.x, d.z) + 0.25, z: d.z });
    world.step();
    for (const c of sim.cars) readCar(c);
    for (const P of sim.players) if (P.car && P.state === 'driving') sim.stats.distance += Math.abs(P.car.speed) * DT;
    const fast = sim.cars.filter(c => hyp(c.vx, c.vz) >= 3.2);   // only these can run anyone over
    for (const p of everyone()) {
      if (p.state === 'driving' || p.state === 'leaving') { p.x = p.car.x; p.z = p.car.z; p.y = p.car.y; p.h = p.car.h; continue; }
      const t = (p.rag ? p.rag[0] : p.body).translation();
      const fell = (t.y - p.y) / DT;   // measured, so a body put somewhere by hand does not count as falling
      p.x = t.x; p.z = t.z; p.y = t.y;
      if (p.rag) {   // a light limb rammed through the ground by the heavy trunk stays caught under the heightfield: lift it back out
        if (p.t > 1.2 && !p.rag.settled) { p.rag.settled = true; for (const b of p.rag) { b.setLinearDamping(1.5); b.setAngularDamping(4); } }   // after the fall, limbs pressed against their limits kept writhing for seconds
        for (const b of p.rag) { const q = b.translation(), g = groundH(q.x, q.z); if (q.y < g) { b.setTranslation({ x: q.x, y: g + 0.06, z: q.z }, true); const v = b.linvel(); b.setLinvel({ x: v.x, y: Math.max(0, v.y), z: v.z }, true); } }
        continue;
      }
      if (p.state === 'entering') continue;
      const vy = Math.max(fell, p.body.linvel().y);
      if (vy < -9 && t.y - groundH(t.x, t.z) < -vy * 0.08) {   // a fall from about 4 m or more: limp just before the ground, hurt by the speed
        p.hp -= (-vy - 8) * 9; p.lastHit = sim.time; knock(p, 0, 0, 0);
        if (!p.isPlayer && p.hp <= 0) knockedOut(p);
        continue;
      }
      for (const c of fast) {   // run over: thrown the way the car was going
        const sp = hyp(c.vx, c.vz);
        const [lx, lz] = local(c, p.x, p.z);
        if (Math.abs(lx) > c.T.hx + 0.3 || Math.abs(lz) > c.T.hz + 0.3 || c.y - c.T.hy - p.y > 1.2) continue;   // a helicopter overhead runs nobody over
        p.hp -= (sp - 2) * 7; p.lastHit = sim.time;
        if (sp < 6 && p.hp > 0) { Object.assign(p, { state: 'stagger', t: 0, strike: null, push: { x: c.vx * 0.8, z: c.vz * 0.8 } }); break; }   // a bump under ~20 km/h shoves, it does not floor anyone
        knock(p, c.vx * 0.9, 2.5 + sp * 0.12, c.vz * 0.9, 0.45);   // bumper height: the legs go first and the body folds onto the bonnet
        sim.events.push({ type: 'hit', kick: true, x: p.x, y: p.y + 1, z: p.z });
        if (c.driver?.isPlayer && !p.isPlayer) { provoke(p); sim.crime(c.driver, p.cop ? 'cop_hit' : 'runover', p.x, p.z); if (p.hp <= 0) knockedOut(p, c.driver); else say(`ran over ${p.id}`); }
        if (p.isPlayer) say(`hit by ${c.id}`);
        break;
      }
    }
    toys.step();
    hear();
    police.policeStep();
  };

  /* The world as the model gets it: what is near and what just happened. Directions are compass points matching
     the north-up map in its image; "clear" = nothing between you and them (a shot or a straight walk gets there). */
  // ---- the wire: the shared city as bytes -------------------------------------------------------------------
  /* What the server sends 30 times a second and how a browser mirrors it. Binary, little endian, fixed records:
     positions in cm (int16), angles in 1/127 of a half turn (int8), so 25 players + 37 people + 14 cars is about 1 kB.
     Delta: a person, car or barrel whose record equals the one last sent is left out; `full` (once a second and
     whenever someone joins) sends all, so a client that missed snapshots is whole again within a second.
     A mirror never steps: apply() keeps the last two samples of everything, blend() writes the pose between them. */
  const STATES = ['idle', 'walk', 'jog', 'shop', 'chat', 'back', 'flee', 'fight', 'stagger', 'down', 'getup', 'driving', 'entering', 'sit', 'queue', 'call', 'leaving', 'off', 'ride'], WEAPONS = [null, 'pistol', 'rifle', 'shotgun', 'smg', 'rocket'], STRIKES = [null, 'punch', 'kick'];
  const wire = new DataView(new ArrayBuffer(16384)), bytes = new Uint8Array(wire.buffer), keys = new Map(), cm = v => clamp(Math.round(v * 100), -32768, 32767), ang = a => Math.round(wrap(a) / Math.PI * 127);
  sim.snapshot = full => {
    let o = 9;
    const u8 = v => wire.setUint8(o++, v), i8 = v => wire.setInt8(o++, v), i16 = v => { wire.setInt16(o, v, true); o += 2; }, pos = e => { i16(cm(e.x)); i16(cm(e.y)); i16(cm(e.z)); };
    const some = (kind, list, write) => {   // records that differ from the one last sent; returns how many
      let n = 0;
      list.forEach((e, i) => {
        const at = o; u8(i); write(e);
        const now = bytes.subarray(at, o), was = keys.get(kind + i);
        if (!full && was && now.every((b, j) => b === was[j])) { o = at; return; }
        keys.set(kind + i, now.slice());
        n++;
      });
      return n;
    };
    const person = p => { pos(p.rag ? p.rag[0].translation() : p); i8(ang(p.h)); u8(STATES.indexOf(p.state)); u8(WEAPONS.indexOf(p.weapon || null) | STRIKES.indexOf(p.strike ? p.strike.type : null) << 3); u8(p.car ? sim.cars.indexOf(p.car) : 255); };
    wire.setUint8(0, full ? 1 : 0); wire.setUint32(1, Math.round(sim.time * 1000), true);
    wire.setUint8(5, sim.players.length);
    for (const p of sim.players) { u8(p.slot); person(p); i8(ang(p.aim)); u8(clamp(Math.round(p.hp), 0, 255)); u8(p.grenades); u8(p.bombs); wire.setUint32(o, p.cash, true); o += 4; toys.writePlayer(p, { u8, i16 }); i16(p.tick); }
    wire.setUint8(6, some('p', sim.peds, person));
    wire.setUint8(7, some('c', sim.cars, c => { pos(c); for (const k of 'xyzw') i16(Math.round(c.q[k] * 32767)); i8(clamp(Math.round(c.speed * 2), -127, 127)); i8(Math.round(c.steer * 100)); u8(Math.round(c.damage * 100)); u8(Math.round(c.skid * 100)); u8((c.driver ? 1 : 0) | (c.braking ? 2 : 0) | (c.blown ? 4 : 0)); }));
    wire.setUint8(8, some('b', sim.barrels, b => { pos(b); u8(b.gone ? 1 : 0); }));
    u8(sim.bombs.length); for (const b of sim.bombs) { pos(b); u8(b.heli ? 1 : 0); }
    toys.write({ u8, i8, i16 });
    sim.policeWire.write(u8, i16);
    const falling = everyone().filter(p => p.rag && (full || p.rag.some(b => !b.isSleeping())));   // a body at rest keeps the pose last sent
    u8(falling.length);
    for (const p of falling) { u8(p.isPlayer ? p.slot : PED0 + sim.peds.indexOf(p)); for (const b of p.rag) { const q = b.rotation(); for (const k of 'xyzw') i8(Math.round(q[k] * 127)); } }
    specials.write({ counted: (kind, list, write) => { const at = o++; wire.setUint8(at, some(kind, list, write)); }, u8, i8, i16, cm, ang });
    return bytes.slice(0, o);
  };
  /* A mirror's ragdoll has no bodies: eleven rotations from the server (4 bytes each, sent while the body moves), blended into
     `pose`, and the pelvis where the person's record is (the server sends the pelvis for someone down). `feet` = the last
     standing sample. Players are named by slot, people by PED0 + index. */
  const PED0 = 64, nlerp = (a, b, g) => {
    const s = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w < 0 ? -1 : 1, q = {};
    for (const k of 'xyzw') q[k] = a[k] + (b[k] * s - a[k]) * g;
    const l = hyp(q.x, q.y, q.z, q.w) || 1; for (const k of 'xyzw') q[k] /= l;
    return q;
  };
  const lying = (p, feet) => Object.assign(RAG.map((_, i) => ({ translation: () => p, rotation: () => p.rag.pose[i] })),
    { names: RAG.map(r => r[0]), rest: { x: feet.x, y: feet.y, z: feet.z, h: feet.h, hip: RAG[0][3] }, pose: RAG.map(() => yawQuat(feet.h)), net: null });
  let stamp = null;   // the server times of the last two snapshots: a mirror's clock runs between them (it never steps, and the feed and the AI's progress track read sim.time)
  sim.apply = buf => {
    const v = new DataView(buf), t = v.getUint32(1, true) / 1000; let o = 9;
    stamp = [stamp ? stamp[1] : t, t];
    const u8 = () => v.getUint8(o++), i8 = () => v.getInt8(o++), i16 = () => { o += 2; return v.getInt16(o - 2, true); }, rad = () => i8() / 127 * Math.PI;
    const person = p => {
      const n = { x: i16() / 100, y: i16() / 100, z: i16() / 100, h: rad() }, state = STATES[u8()], bits = u8(), car = u8(), strike = STRIKES[bits >> 3];
      if (state === 'down' && !p.rag) {   // just floored: from here the record is the pelvis, so the standing sample it blends from is lifted to hip height
        const feet = p.net ? p.net[1] : { ...n, y: n.y - RAG[0][3] };
        p.rag = lying(p, feet); if (p.net) p.net[1] = { ...feet, y: feet.y + RAG[0][3] };
      }
      if ((p.strike ? p.strike.type : null) !== strike) p.strike = strike ? { type: strike } : null;
      Object.assign(p, { state, weapon: WEAPONS[bits & 7], car: car === 255 ? null : sim.cars[car], rag: state === 'down' ? p.rag : null });
      return n;
    };
    for (const e of [...sim.players, ...sim.peds, ...sim.cars]) { if (e.net) e.net[0] = e.net[1]; if (e.rag?.net) e.rag.net[0] = e.rag.net[1]; }   // whoever is not in this snapshot stands (or lies) as it was
    for (let n = v.getUint8(5); n--;) {
      const slot = u8(), p = sim.players.find(q => q.slot === slot) || { strike: null }, s = person(p);
      s.aim = rad(); Object.assign(p, { hp: u8(), grenades: u8(), bombs: u8(), cash: v.getUint32(o, true) }); o += 4; toys.readPlayer(p, { u8, i16 });
      p.net = [p.net ? p.net[1] : s, s];
      const tick = i16() & 0xffff;
      if (p === sim.player) settle(s, tick);
    }
    for (let n = v.getUint8(6); n--;) { const p = sim.peds[u8()], s = person(p); p.net = [p.net ? p.net[1] : s, s]; }
    for (let n = v.getUint8(7); n--;) {
      const c = sim.cars[u8()], s = { x: i16() / 100, y: i16() / 100, z: i16() / 100, q: { x: i16() / 32767, y: i16() / 32767, z: i16() / 32767, w: i16() / 32767 }, speed: i8() / 2 };
      c.steer = i8() / 100; c.damage = u8() / 100; c.skid = u8() / 100;
      const bits = u8(); c.driver = bits & 1 ? c.driver || {} : null; c.braking = !!(bits & 2); c.blown = !!(bits & 4);
      c.net = [c.net ? c.net[1] : s, s];
    }
    for (let n = v.getUint8(8); n--;) { const b = sim.barrels[u8()]; b.body.setTranslation({ x: i16() / 100, y: i16() / 100, z: i16() / 100 }, false); b.gone = !!u8(); }
    sim.bombs = Array.from({ length: u8() }, () => ({ x: i16() / 100, y: i16() / 100, z: i16() / 100, heli: !!u8() }));
    toys.read({ u8, i8, i16 });
    sim.policeWire.read(u8, i16);
    for (let n = u8(); n--;) {
      const k = u8(), p = k < PED0 ? sim.players.find(q => q.slot === k) : sim.peds[k - PED0], q = RAG.map(() => ({ x: i8(), y: i8(), z: i8(), w: i8() }));
      if (p?.rag) p.rag.net = [p.rag.net ? p.rag.net[1] : q, q];
    }
    specials.read({ u8, i8, i16, rad });
    return t;
  };
  /* The pose a fraction f of the way from the sample before last to the last one (f > 1 runs on ahead when a snapshot is late).
     part = how far the page's clock is into its next tick: your own character is drawn that far from its last tick to this one,
     or a screen that is not at 60 Hz shows it step twice in one frame and once in the next. */
  sim.blend = (f, dt, part = 1) => {
    const mix = (a, b) => a + (b - a) * f, turn = (a, b) => a + wrap(b - a) * f;
    if (stamp && stamp[1] - stamp[0] < 1) sim.time = mix(stamp[0], stamp[1]);   // not across a restarted world's jump
    for (const p of [...sim.players, ...sim.peds]) if (p.net) { const [a, b] = p.net; p.x = mix(a.x, b.x); p.y = mix(a.y, b.y); p.z = mix(a.z, b.z); p.h = turn(a.h, b.h); if ('aim' in b) p.aim = turn(a.aim, b.aim); if (p.rag?.net) p.rag.pose = p.rag.net[0].map((q, i) => nlerp(q, p.rag.net[1][i], Math.min(f, 1))); }
    for (const c of sim.cars) if (c.net) {
      const [a, b] = c.net, q = nlerp(a.q, b.q, Math.min(f, 1));
      c.x = mix(a.x, b.x); c.y = mix(a.y, b.y); c.z = mix(a.z, b.z); c.q = q; c.speed = b.speed;
      c.h = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y)); c.up = 1 - 2 * (q.x * q.x + q.z * q.z);
      c.vx = Math.sin(c.h) * c.speed; c.vz = Math.cos(c.h) * c.speed;
      for (let i = 0; i < c.spin.length; i++) c.spin[i] += c.speed / c.T.r * dt;
    }
    for (const p of sim.props) if (p.jet > 0) p.jet -= dt;
    specials.blend(f);
    const P = sim.player;
    if (!P) return;
    const afoot = P.state === 'idle';
    if (afoot && !own) { own = { x: P.x + slip.x, z: P.z + slip.z, h: P.h, ring: [] }; own.wx = own.x; own.wz = own.z; slip.x = slip.z = 0; }
    if (!afoot && own) { if (P.state !== 'driving') { slip.x = own.x - P.x; slip.z = own.z - P.z; } own = null; }
    if (own) { P.x = own.wx + (own.x - own.wx) * part; P.z = own.wz + (own.z - own.wz) * part; P.h = own.h; return; }
    const fade = Math.exp(-dt * 10);   // climbing in, shoved or floored it is where the server has it; the step it had walked ahead melts away
    slip.x *= fade; slip.z *= fade; P.x += slip.x; P.z += slip.z;
  };
  /* Your own character does not wait for the round trip (a key showed on screen one trip to the server and a snapshot
     interval late): the page walks it at once. predict() is one 60 Hz tick of playerPad's walk for the local pad, pushed out
     of walls and cars, and remembers where each tick left it. The server says in every snapshot which of those ticks its
     state answers (P.tick: the count the pad message carried, +1 a step), and settle() pays the difference back a part
     per snapshot, all at once when it is metres (a respawn, a throw). Only a character on its feet is walked here; the aim
     stays the server's, because that is where the bullets leave from. */
  const PAY = 0.12, JUMP_M = 3, slip = { x: 0, z: 0 };
  let own = null, ticks = 0;
  function shove(o, w, h = 0) {   // out of a box footprint by the shortest way
    const sh = Math.sin(h), ch = Math.cos(h), dx = o.x - w.x, dz = o.z - w.z;
    let lx = dx * ch - dz * sh, lz = dx * sh + dz * ch;
    const ex = lx - clamp(lx, -w.hx, w.hx), ez = lz - clamp(lz, -w.hz, w.hz), d = hyp(ex, ez);
    if (d >= BODY_R) return;
    if (d > 1e-6) { lx += ex / d * (BODY_R - d); lz += ez / d * (BODY_R - d); }
    else if (w.hx - Math.abs(lx) < w.hz - Math.abs(lz)) lx = (lx < 0 ? -1 : 1) * (w.hx + BODY_R);
    else lz = (lz < 0 ? -1 : 1) * (w.hz + BODY_R);
    o.x = w.x + lx * ch + lz * sh; o.z = w.z - lx * sh + lz * ch;
  }
  sim.predict = u => {
    ticks = ticks + 1 & 0xffff;
    if (!own) return ticks;
    own.wx = own.x; own.wz = own.z;
    const tilt = hyp(u.mx, u.mz), to = Math.atan2(u.mx, u.mz), v = (u.run ? RUN : WALK) * DT / tilt;
    if (tilt > 0.3) { own.h += clamp(wrap(to - own.h), -9 * DT, 9 * DT); own.x += u.mx * v; own.z += u.mz * v; }
    else if (tilt > 0.02) own.h += clamp(wrap(to - own.h), -10 * DT, 10 * DT);
    if (u.shoot && sim.player.weapon) own.h = sim.player.aim;
    for (const w of walls) if (!w.of?.gone && !w.of?.dead) shove(own, w);
    for (const c of sim.cars) if (!c.off && c.y - c.T.hy < 1.5) shove(own, { x: c.x, z: c.z, hx: c.T.hx, hz: c.T.hz }, c.h);
    for (const b of sim.bikes) if (b.down && !b.gone) shove(own, { x: b.x, z: b.z, ...LYING }, b.h);
    for (const d of sim.dogs) shove(own, { x: d.x, z: d.z, hx: 0.2, hz: 0.2 });
    own.ring[ticks & 255] = { n: ticks, x: own.x, z: own.z, h: own.h };
    return ticks;
  };
  function settle(s, n) {
    const was = own?.ring[n & 255];
    if (was?.n !== n) return;
    const dx = s.x - was.x, dz = s.z - was.z, k = hyp(dx, dz) > JUMP_M ? 1 : PAY, dh = wrap(s.h - was.h) * k;
    for (const e of [own, ...own.ring]) if (e) { e.x += dx * k; e.z += dz * k; e.h += dh; }
    own.wx += dx * k; own.wz += dz * k;
  }
  sim.describe = (P = sim.player) => {
    const c = P.car && P.state === 'driving' ? P.car : null, rel = o => ({ dist: Math.round(hyp(o.x - P.x, o.z - P.z)), dir: compass(o.x - P.x, o.z - P.z) });
    const by = (list, n) => list.map(o => ({ o, d: hyp(o.x - P.x, o.z - P.z) })).sort((p, q) => p.d - q.d).slice(0, n).map(e => e.o);
    return {
      t: Math.round(sim.time), cash: P.cash, health: Math.round(Math.max(0, P.hp)), state: P.rag ? 'knocked down' : c ? 'driving' : 'on foot',
      facing: compass(Math.sin((c || P).h), Math.cos((c || P).h)), weapon: P.weapon || 'fists', reach: P.weapon ? GUNS[P.weapon].range : 1.3, grenades: P.grenades,
      open: Object.fromEntries(['N', 'E', 'S', 'W'].map(k => [k, Math.round(sight(c || P, COMPASS[k.toLowerCase()], c ? 0.2 : 1, 80))])),
      car: c ? { id: c.id, type: c.type, kmh: Math.round(c.speed * 3.6), damage: Math.round(c.damage * 100), stolen: !!c.stolen } : null,
      cars: by(sim.cars.filter(o => o !== c), 7).map(o => ({ id: o.id, type: o.type, color: o.color, ...rel(o), state: o.blown ? 'wrecked' : o.damage >= 1 ? 'on fire' : o.driver ? 'driving' : 'parked', value: Math.round(o.T.value * (1 - 0.7 * o.damage)) })),
      people: by(sim.peds.filter(p => p.state !== 'driving'), 7).map(p => ({ id: p.id, ...(p.cop && { police: true }), ...rel(p), clear: clearLine(P.x, P.z, p.x, p.z), cash: p.wallet, state: p.rag ? (p.hp <= 0 ? 'knocked out' : 'down') : p.state === 'fight' ? 'attacking you' : p.state === 'flee' ? 'running away' : STATE_WORDS[p.state] || 'walking' })),
      places: PLACES.map(p => ({ name: p.name, ...rel(p) })),
      barrels: by(sim.barrels.filter(b => !b.gone), 3).map(b => ({ id: b.id, ...rel(b) })),
      props: by(sim.props.filter(p => !p.gone && p.kind !== 'glass' && p.kind !== 'fence'), 4).map(p => ({ id: p.id, kind: p.kind, ...rel(p) })),
      wanted: P.wanted?.stars ? { stars: P.wanted.stars, police_see_you: P.wanted.seen, search_area: { ...rel(P.wanted), radius: Math.round(P.wanted.r) } } : null,
      events: sim.feed.slice(-4).map(f => f.text),
    };
  };
  /* NPC brains on the player AI stack (one batched planner call for many people): sim.crowd() is the table it reads, one
     line per person on foot; sim.order(id, act, target) turns its one-word answer into the same behaviours the scripted roles
     use, so a late or missing answer just leaves the scripted role running. */
  sim.crowd = () => sim.peds.filter(p => p.state !== 'driving' && p.state !== 'ride' && !p.cop).map(p => {   // the police steer themselves (police.js)
    const P = nearP(p), d = Math.round(hyp(P.x - p.x, P.z - p.z));
    return `${p.id} ${p.role} ${p.rag ? 'down' : p.state} at ${Math.round(p.x)},${Math.round(p.z)} hp ${Math.round(p.hp)}${p.tough ? ' tough' : ''} | ${P.id || '-'} ${d} m ${P.weapon || 'unarmed'}${P.state === 'driving' ? ' driving' : ''}`;
  }).join('\n');
  const ORDERS = {
    walk: p => { if (p.state !== 'walk') leave(p, 30); },
    hurry: p => { p.state = 'jog'; p.t = 0; p.until = 20; },
    sit: p => p.state === 'sit' || takeBench(p),
    queue: p => p.state === 'queue' || joinQueue(p),
    flee: (p, F) => { p.state = 'flee'; p.t = 0; p.fear = F; },
    fight: (p, F) => F.isPlayer || F === NOBODY ? Object.assign(p, { state: 'fight', foe: null, t: 0 }) : fightEach(p, F),
  };
  sim.order = (id, act, target) => {   // target: a player id, or for fight a person's id
    const p = sim.peds.find(q => q.id === id && q.state !== 'driving' && q.state !== 'ride' && !q.rag && !q.cop);
    if (!p || !ORDERS[act]) return false;
    ORDERS[act](p, sim.players.find(q => q.id === target) || sim.peds.find(q => q.id === target && q !== p && q.state !== 'driving') || nearP(p));
    return true;
  };
  sim.say = say;
  sim.resolve = resolve; sim.clearLine = clearLine; sim.door = door;   // ego.js: route and target for the AI's map and state line
  sim.knock = knock; sim.explode = explode;   // for tests and the world server: a hit or a blast without staging one
  const police = { rnd, say, makePed, makeCar, move, halt, face, fire, startStrike, seat, unseat, unrag, place, clearLine, local, applyControls, pedBrain };
  addPolice(sim, police);   // last, so the city's own random layout is the same with or without it
  for (const c of sim.cars) readCar(c);
  return sim;
}
