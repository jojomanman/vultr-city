/* What the AI decider and the controller read, in one place (Jonas 27 Nov 18:08 "much better with coordinates and positions
   in text", 18:16 "the AIs only see ONE moment, so we need to in it represent some kind of history").
   The models see one instant each, so this module keeps the memory for them: the last 10 s of the character's own path,
   how much nearer the target got, and a STUCK / LOOP flag (pushing without getting nearer / walking back and forth).
   Everything is in the character's own frame (heading up, metres right and ahead), because that is the frame the pad is
   read in. The route is the street graph from here to the target, cut short as soon as the way ahead is clear, with an A*
   detour round whatever stands in the first leg (a tree, a lamp post, a parked car); it is shown as numbered waypoints,
   never pressed for the AI: the controller still works the five bars itself. Every solid thing the physics has is one
   list (`solids`), so the map, the eight rays and the detour can never disagree about where a wall is. */
import { NODES, EDGES, PLACES, ROAD_HW, groundH } from './sim.js';

const HIST_S = 10, SAMPLE_S = 0.25, LOOP_S = 20, PED_R = 0.35, VIEW_R = 5, LOOK_S = 1.5, CAR_VIEW_R = 30, DETOUR_M = 30;
/* For the controller's cues (same rates as driver.py's LOOK_RAD_S, WALK, RUN, CAR_BRAKE): the aim turns at up to 3.5 rad/s,
   and an answer is ~0.6 s old when it lands. */
const LOOK_RAD_S = 3.5, WALK = 2.3, RUN = 5.2, CAR_BRAKE = 8, LAG_S = 0.6, HIT_M = 1.3, LEAD_MAX_S = 3, DOOR_M = 2;
const RAYS = ['ahead', 'ahead-right', 'right', 'behind-right', 'behind', 'behind-left', 'left', 'ahead-left'];
const wrapDeg = d => ((d + 540) % 360) - 180, m0 = v => Math.round(v) || 0, wrap = a => Math.atan2(Math.sin(a), Math.cos(a)), deg = a => Math.round(a * 180 / Math.PI), hyp = Math.hypot;
const side = b => { const a = Math.abs(b), w = b < 0 ? 'left' : 'right'; return a < 3 ? 'ahead' : `${a < 10 ? 'slightly ' + w : a < 45 ? w : a < 100 ? 'hard ' + w : 'behind ' + w} ${a} deg`; };

/* Nearest point on a street (the edges are axis-aligned segments between two nodes) that can be walked to straight, and
   which edge it lies on. Only the nearest, as before, sent the AI at the street on the far side of the block it stood
   behind, through the building (Jonas 19:16). */
function onStreet(x, z, see) {
  const pts = EDGES.map(([a, b], i) => {
    const [ax, az] = NODES[a], [bx, bz] = NODES[b];
    const px = Math.max(Math.min(ax, bx), Math.min(Math.max(ax, bx), x)), pz = Math.max(Math.min(az, bz), Math.min(Math.max(az, bz), z));
    return { x: px, z: pz, d: hyp(px - x, pz - z), edge: i };
  }).sort((a, b) => a.d - b.d);
  return pts.find(p => see(x, z, p.x, p.z)) || pts[0];
}

/* Distance along the unit direction (dx, dz) from (x, z) to the solid s grown by pad: 0 from inside, Infinity if it misses.
   Boxes are oriented like the colliders (local x = cos h, -sin h); hydrants are discs. */
function hit(s, x, z, dx, dz, pad = 0) {
  const ox = x - s.x, oz = z - s.z;
  if (s.r) { const b = ox * dx + oz * dz, c = ox * ox + oz * oz - (s.r + pad) ** 2; if (c <= 0) return 0; const D = b * b - c; return D < 0 || b > 0 ? Infinity : -b - Math.sqrt(D); }
  const c = Math.cos(s.h), sn = Math.sin(s.h), p = [ox * c - oz * sn, ox * sn + oz * c], d = [dx * c - dz * sn, dx * sn + dz * c], w = [s.hx + pad, s.hz + pad];
  let t0 = 0, t1 = Infinity;
  for (let i = 0; i < 2; i++) {
    if (Math.abs(d[i]) < 1e-9) { if (Math.abs(p[i]) > w[i]) return Infinity; continue; }
    const u = (-w[i] - p[i]) / d[i], v = (w[i] - p[i]) / d[i];
    t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
  }
  return t0 <= t1 ? t0 : Infinity;
}
const inside = (s, x, z, pad) => hit(s, x, z, 1, 0, pad) === 0;
/* Nothing in the way of a body of radius pad going from a to b. A solid a already stands within pad of is tested bare, so a
   character pressed to a wall can leave it but not walk through it. */
const clear = (sol, ax, az, bx, bz, pad) => {
  const L = hyp(bx - ax, bz - az) || 1e-9, dx = (bx - ax) / L, dz = (bz - az) / L;
  return sol.every(s => { let t = hit(s, ax, az, dx, dz, pad); if (t === 0) t = hit(s, ax, az, dx, dz); return t === 0 || t >= L; });
};

/* A* on a grid (cell m) from o to p over the solids grown by pad, then string-pulled to the corners it turns at: the way
   round a tree or a parked car that the street route does not see. [] when the straight line is clear or no way exists.
   The grid spans the two points plus a margin; a long block needs the wider one to get round its end. */
function detour(sol, o, p, pad, cell) {
  if (clear(sol, o.x, o.z, p.x, p.z, pad)) return [];
  for (const m of [8, 24]) { const way = grid(sol, o, p, pad, cell, m); if (way.length) return way; }
  return [];
}
function grid(sol, o, p, pad, cell, m) {
  const x0 = Math.min(o.x, p.x) - m, z0 = Math.min(o.z, p.z) - m, nx = Math.ceil((Math.max(o.x, p.x) + m - x0) / cell), nz = Math.ceil((Math.max(o.z, p.z) + m - z0) / cell);
  const at = (x, z) => Math.floor((x - x0) / cell) + Math.floor((z - z0) / cell) * nx, cx = i => x0 + (i % nx + 0.5) * cell, cz = i => z0 + ((i / nx | 0) + 0.5) * cell;
  const wall = new Uint8Array(nx * nz);
  for (const s of sol) {   // mark only the cells under each solid's grown bounding box
    const e = (s.r || hyp(s.hx, s.hz)) + pad, i0 = Math.max(0, Math.floor((s.x - e - x0) / cell)), i1 = Math.min(nx - 1, Math.floor((s.x + e - x0) / cell));
    for (let j = Math.max(0, Math.floor((s.z - e - z0) / cell)); j <= Math.min(nz - 1, Math.floor((s.z + e - z0) / cell)); j++)
      for (let i = i0; i <= i1; i++) if (!wall[i + j * nx] && inside(s, x0 + (i + 0.5) * cell, z0 + (j + 0.5) * cell, pad)) wall[i + j * nx] = 1;
  }
  const S = at(o.x, o.z), E = at(p.x, p.z), g = new Float32Array(nx * nz).fill(Infinity), from = new Int32Array(nx * nz).fill(-1);
  if (wall[E]) return [];
  for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const c = S + i + j * nx; if (wall[c] && sol.every(s => !inside(s, cx(c), cz(c), 0))) wall[c] = 0; }
  wall[S] = 0; g[S] = 0;
  const heap = [[0, S]], push = e => { heap.push(e); for (let i = heap.length - 1; i && heap[i - 1 >> 1][0] > heap[i][0]; i = i - 1 >> 1) [heap[i], heap[i - 1 >> 1]] = [heap[i - 1 >> 1], heap[i]]; };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; for (let i = 0; ;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[i], heap[m]] = [heap[m], heap[i]]; i = m; } } return top; };
  while (heap.length) {
    const [f, u] = pop();
    if (u === E) break;
    if (f - hyp(cx(u) - p.x, cz(u) - p.z) > g[u] + 1e-6) continue;
    const ux = u % nx, uz = u / nx | 0;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const vx = ux + dx, vz = uz + dz, v = vx + vz * nx;
      if ((!dx && !dz) || vx < 0 || vz < 0 || vx >= nx || vz >= nz || wall[v] || (dx && dz && (wall[ux + dx + uz * nx] || wall[ux + (uz + dz) * nx]))) continue;
      const d = g[u] + (dx && dz ? Math.SQRT2 : 1) * cell;
      if (d < g[v]) { g[v] = d; from[v] = u; push([d + hyp(cx(v) - p.x, cz(v) - p.z), v]); }
    }
  }
  if (from[E] < 0) return [];
  const path = [];
  for (let v = from[E]; v !== S && v >= 0; v = from[v]) path.unshift({ x: cx(v), z: cz(v) });
  path.push(p);
  const out = [];   // string-pull: from each corner, the farthest path point it can still go to straight
  for (let a = o, i = 0; i < path.length;) {
    let j = path.length - 1;
    while (j > i && !clear(sol, a.x, a.z, path[j].x, path[j].z, pad)) j--;
    out.push(path[j]); a = path[j]; i = j + 1;
  }
  return out;
}

export function createEgo(sim) {
  const hist = [], trail = [];   // hist: { t, x, z, h, dist } every SAMPLE_S over LOOP_S; trail = the last HIST_S of it
  const ego = { stuck: 0, loop: false, stuckTotal: 0, loops: 0, target: null, route: [], dist: null, closing: false, inputs: [], noProgress: 0, solids: [], rays: RAYS.map(() => VIEW_R), view: VIEW_R, blocked: null };
  let lastBest = Infinity, lastKey = '', loopOn = false, best = Infinity, bestAt = 0, was = null;

  const body = () => { const P = sim.player, c = P.state === 'driving' ? P.car : null; return { P, c, o: c || P, h: c ? c.h : P.aim }; };
  const rel = (x, z, B = body()) => { const dx = x - B.o.x, dz = z - B.o.z, ch = Math.cos(B.h), sh = Math.sin(B.h); return { r: -dx * ch + dz * sh, f: dx * sh + dz * ch }; };
  const bearing = q => deg(Math.atan2(q.r, q.f));
  /* How far the AI looks: 5 m on foot (Jonas 19:14 "5m radius. Otherwise its not precise"), in a car what 1.5 s at this
     speed covers, 5 to 30 m: at 15 m/s a 5 m view is a third of a second. */
  const viewR = B => B.c ? Math.max(VIEW_R, Math.min(CAR_VIEW_R, Math.abs(B.c.speed) * LOOK_S)) : VIEW_R;

  /* Everything the character can run into, as sim.js builds the colliders: people walk through benches and crates, cars
     do not. `o` is the game object, so a target car is left out of its own detour. */
  function solids(B) {
    const out = [], add = (kind, x, z, hx, hz, h = 0, o = null) => out.push({ kind, x, z, hx, hz, h, o });
    for (const b of sim.map.buildings) add('building', b.x, b.z, b.w / 2, b.d / 2);
    for (const t of sim.map.trees) add('tree', t.x, t.z, 0.25, 0.25);
    for (const t of sim.map.palms) add('tree', t.x, t.z, 0.2, 0.2);
    add('fountain', sim.map.fountain.x, sim.map.fountain.z, sim.map.fountain.r, sim.map.fountain.r);
    for (const p of sim.props) {
      if (p.gone) continue;
      if (p.kind === 'lamp') add('lamp post', p.x, p.z, 0.11, 0.11);
      else if (p.kind === 'hydrant') out.push({ kind: 'hydrant', x: p.x, z: p.z, r: 0.4 });
      else if (p.kind === 'fence') add('fence', p.x, p.z, 2, 0.06);
      else if (B.c && p.kind === 'bench') add('bench', p.x, p.z, 0.9, 0.3, p.h);
      else if (B.c && p.kind === 'crate') { const t = p.body ? p.body.translation() : p; add('crate', t.x, t.z, 0.45, 0.45); }
    }
    for (const c of sim.cars) if (c !== B.c) add(c.driver ? 'car' : 'parked car', c.x, c.z, c.T.hx, c.T.hz, c.h, c);
    return out;
  }
  /* Eight rays from the body's edge, ahead then clockwise every 45 deg, capped at the view radius; the nearest solid ahead
     is named, so "blocked_ahead" can say what by. */
  function cast(B, sol, R) {
    const own = B.c ? (ux, uz) => Math.min(B.c.T.hx / Math.abs(ux || 1e-9), B.c.T.hz / Math.abs(uz || 1e-9)) : () => PED_R;
    let what = null;
    const rays = RAYS.map((_, i) => {
      const a = B.h - i * Math.PI / 4, dx = Math.sin(a), dz = Math.cos(a);
      let d = Infinity, by = null;
      for (const s of sol) { const t = hit(s, B.o.x, B.o.z, dx, dz); if (t < d) { d = t; by = s.kind; } }
      if (i === 0) what = by;
      return Math.max(0, Math.min(R, d - own(Math.sin(i * Math.PI / 4), Math.cos(i * Math.PI / 4))));
    });
    return { rays, what };
  }
  const metres = d => d < 3 ? d.toFixed(1) : String(Math.round(d));

  /* Where the named thing is, as a point to reach: a car's centre, a place's door (its street point when driving). */
  function goal(key, c) {
    const t = key && sim.resolve(key);
    if (!t) return null;
    if (t.kind === 'place') return { key, kind: 'place', x: c ? t.place.road[0] : t.place.x, z: c ? t.place.road[1] : t.place.z, o: t.place };
    const o = t.car || t.ped || t.barrel;
    /* On foot a car is reached at its door (sim.js enters within 2.2 m of it), not at its centre: aimed at the centre, the
       character pushed into the bonnet or boot, 3-8 m from either door, and gave the step up (round p-ai4 baseline). */
    if (t.kind === 'car' && !c) { const d = sim.door(o, sim.player); return { key, kind: 'car', x: d.x, z: d.z, o }; }
    return { key, kind: t.kind, x: o.x, z: o.z, o };
  }
  /* Street graph from here to the goal: Dijkstra over the six crossings plus the two street points, then string-pulled.
     What can be seen from here keeps sim.clearLine's 0.7 m shoulder, but a block the body already stands inside the shoulder
     of is tested bare (clear()): pressed to a wall, sim.clearLine could see nothing at all. */
  function route(o, g, walls) {
    const see = (ax, az, bx, bz) => clear(walls, ax, az, bx, bz, 0.7);
    if (see(o.x, o.z, g.x, g.z)) return [g];
    const s = onStreet(o.x, o.z, see), e = onStreet(g.x, g.z, sim.clearLine), pts = [...NODES.map(([x, z]) => ({ x, z })), s, e], S = NODES.length, E = S + 1;
    const links = pts.map(() => []), link = (a, b) => { const d = hyp(pts[a].x - pts[b].x, pts[a].z - pts[b].z); links[a].push([b, d]); links[b].push([a, d]); };
    EDGES.forEach(([a, b], i) => { link(a, b); if (s.edge === i) { link(S, a); link(S, b); } if (e.edge === i) { link(E, a); link(E, b); } });
    if (s.edge === e.edge) link(S, E);
    const dist = pts.map(() => Infinity), prev = [], todo = new Set(pts.keys());
    dist[S] = 0;
    while (todo.size) {
      const u = [...todo].reduce((a, b) => dist[a] < dist[b] ? a : b);
      todo.delete(u);
      for (const [v, d] of links[u]) if (dist[u] + d < dist[v]) { dist[v] = dist[u] + d; prev[v] = u; }
    }
    const path = [];
    for (let v = E; v !== undefined && v !== S; v = prev[v]) path.unshift(pts[v]);
    path.unshift(s); path.push(g);
    let i = 0;   // skip every waypoint that can already be seen past
    while (i < path.length - 1 && see(o.x, o.z, path[i + 1].x, path[i + 1].z)) i++;
    return path.slice(i);
  }
  const length = (o, pts) => pts.reduce((a, p, i) => a + hyp(p.x - (i ? pts[i - 1].x : o.x), p.z - (i ? pts[i - 1].z : o.z)), 0);

  /* Called every frame in AI mode with the L3 target: samples the path, measures progress and sets the flags. */
  ego.track = (key, reach = 1.5) => {
    const B = body(), t = sim.time;
    if (hist.length && t - hist[hist.length - 1].t < SAMPLE_S) return;
    const sol = solids(B), R = viewR(B);
    let g = goal(key, B.c);
    /* A moving person is led: the route goes to where they will be when a runner gets there (at most 3 s on), not to where
       they are. Heading for the person itself, every chase overshot behind them and circled (round p-ai4 baseline). */
    const tv = g && was && was.key === key && t > was.t ? { x: (g.x - was.x) / (t - was.t), z: (g.z - was.z) / (t - was.t) } : { x: 0, z: 0 };
    ego.targetV = hyp(tv.x, tv.z);
    if (g && g.kind === 'ped' && ego.targetV > 0.5) {
      const s = Math.min(LEAD_MAX_S, hyp(g.x - B.o.x, g.z - B.o.z) / RUN);
      g = { ...g, x: g.x + tv.x * s, z: g.z + tv.z * s, rx: g.x, rz: g.z };
    }
    ego.solids = sol;
    ego.target = g; ego.route = g ? route(B.o, g, sol.filter(s => s.kind === 'building')) : [];
    const pad = B.c ? B.c.T.hx + 0.3 : PED_R + 0.15, cell = B.c ? 1 : 0.5, local = sol.filter(s => (!g || s.o !== g.o || (g.kind === 'car' && !B.c)) && hyp(s.x - B.o.x, s.z - B.o.z) < DETOUR_M + 30);
    const round = g && ego.route.length > 1 && hyp(g.x - B.o.x, g.z - B.o.z) < DETOUR_M ? detour(local, B.o, g, pad, cell) : [];
    if (round.length) ego.route = round;   // a goal just behind a block: round its corner, not out to a street and back
    else if (ego.route.length) {   // the first leg round what stands in it, at most DETOUR_M ahead
      const p = ego.route[0], L = hyp(p.x - B.o.x, p.z - B.o.z), k = Math.min(1, DETOUR_M / (L || 1)), q = k < 1 ? { x: B.o.x + (p.x - B.o.x) * k, z: B.o.z + (p.z - B.o.z) * k } : p;
      const leg = detour(local, B.o, q, pad, cell);
      if (leg.length) ego.route = [...(q === p ? leg.slice(0, -1) : leg), ...ego.route];
    }
    ego.dist = g ? length(B.o, ego.route) : null;
    const seen = cast(B, sol.filter(s => hyp(s.x - B.o.x, s.z - B.o.z) < R + 25), R);
    ego.rays = seen.rays; ego.view = R;
    if (key !== lastKey) { lastKey = key; lastBest = best = Infinity; bestAt = t; ego.stuck = 0; }
    /* STUCK = not getting nearer AND not moving: chasing a jogger who keeps the gap is not stuck, a wall is. */
    const arrived = ego.dist !== null && hyp(g.x - B.o.x, g.z - B.o.z) < reach, sec = hist.find(p => t - p.t <= 1.05);
    const still = !sec || hyp(B.o.x - sec.x, B.o.z - sec.z) < 0.4;
    /* The give-up clock runs only toward a target that stands still (George 27 Nov): a chase that keeps its gap is not a failed step. */
    const fled = ego.targetV > 0.3;
    was = g && { key, x: g.rx ?? g.x, z: g.rz ?? g.z, t };
    if (ego.dist === null || arrived || fled || ego.dist < best - 0.5) { best = ego.dist ?? Infinity; bestAt = t; }
    ego.noProgress = t - bestAt;   // main.js gives the step up at 10 s
    if (ego.dist === null || arrived || ego.dist < lastBest - 0.5 || !still) { lastBest = Math.min(lastBest, ego.dist ?? Infinity); ego.stuck = 0; }
    else { ego.stuck += SAMPLE_S; ego.stuckTotal += SAMPLE_S; }
    hist.push({ t, x: B.o.x, z: B.o.z, h: B.h, dist: ego.dist });
    while (t - hist[0].t > LOOP_S) hist.shift();
    /* Speed over the ground, not the walk speed asked for: against a trunk P.v still says 2.3. Pushing forward (MOVE or
       THROTTLE over the centre) at under 0.2 m/s with something in front = blocked, not a slow answer. */
    const back = hist.find(p => t - p.t <= 0.55);
    ego.speed = B.c ? Math.abs(B.c.speed) : back && t > back.t ? hyp(B.o.x - back.x, B.o.z - back.z) / (t - back.t) : Math.abs(B.P.v);
    ego.blocked = +(ego.inputs[ego.inputs.length - 1] || '5')[0] >= 6 && ego.speed < 0.2 && seen.rays[0] < 1 ? seen.what : null;
    trail.length = 0; trail.push(...hist.filter(p => t - p.t <= HIST_S));
    const ago = hist.find(p => t - p.t <= 1.05) || hist[0];
    ego.closing = ego.dist !== null && ago.dist !== null && ego.dist < ago.dist - 0.3;
    ego.turn = hist.length > 1 ? deg(wrap(B.h - ago.h)) / Math.max(SAMPLE_S, t - ago.t) : 0;
    /* Back and forth: walked a lot in the last 20 s, ended up near where it began, and the target got no nearer. */
    let walked = 0;
    for (let i = 1; i < hist.length; i++) walked += hyp(hist[i].x - hist[i - 1].x, hist[i].z - hist[i - 1].z);
    const h0 = hist[0], span = t - h0.t;
    ego.loop = span > LOOP_S * 0.75 && walked > 20 && hyp(B.o.x - h0.x, B.o.z - h0.z) < walked / 4 && !(h0.dist !== null && ego.dist < h0.dist - 5) && !arrived;
    if (ego.loop && !loopOn) ego.loops++;
    loopOn = ego.loop;
  };
  ego.flag = () => ego.loop ? (ego.stuck >= 1.5 ? `LOOP, STUCK ${Math.round(ego.stuck)} s` : 'LOOP') : ego.stuck >= 1.5 ? `STUCK ${Math.round(ego.stuck)} s` : 'ok';

  /* What the plan's L3 intent asks of the hands, as the r5-bars state line ends: the action and whether it can be done now. */
  function want(intent, B, g, sense) {
    const w = String(intent || '').toLowerCase(), q = g && rel(g.rx ?? g.x, g.rz ?? g.z, B), d = q ? hyp(q.r, q.f) : 0;
    if (!g) return 'arrived, stand';
    if (B.c) {
      if (g.kind === 'place') return d < 6 ? 'arrived, stop' : 'drive there';
      if (/get out|leave the car|on foot/.test(w)) return Math.abs(B.c.speed) > 1 ? 'get out: still rolling' : 'get out';
      return d < 6 ? 'arrived, stop' : 'drive there';
    }
    if (g.kind === 'car') return d < DOOR_M ? 'get in: door in reach' : 'get in: door not in reach';
    if (g.kind === 'place') return d < 2 ? 'arrived, stand' : 'go there';
    if (/grenade/.test(w)) return d > 9 && d < 16 ? 'grenade: in range' : 'grenade: not in range';
    /* A knock-out step with a gun in hand gets the shot too: a punch needs 1.3 m, and a jogger never lets it get that close. */
    if (g.kind === 'barrel' || /shoot|gun|pistol|rifle|fire/.test(w) || (g.kind === 'ped' && sense.weapon !== 'fists' && /knock|rob|mug|beat|take .*down|attack|kill/.test(w))) {
      if (sense.weapon === 'fists') return 'shoot: no gun in hand';
      return sim.clearLine(B.o.x, B.o.z, g.x, g.z) ? `shoot: clear shot, target ${side(bearing(q))}, el 0` : 'shoot: no clear shot';
    }
    return d < HIT_M ? 'hit: in reach' : `hit: not in reach, ${d.toFixed(1)} m, needs ${HIT_M}`;
  }
  /* The controller's question: the r5-bars line (driver.SHOTS are in this exact format), with LOOP next to STUCK and the
     route's bearing once more as a signed number: flash mixed up the sides from the words alone. */
  /* Cues for what the controller got wrong most (round p-ai4 baseline, 3 x 90 s): it held full speed and a hard turn toward a
     target inside its own turning circle and orbited it; ran past people it was about to hit; drove into what its brakes
     could no longer stop for. Each cue is a fact about the next second; the inputs stay the model's. */
  function cues(B, r, rays) {
    const v = ego.speed ?? 0, out = [];
    if (B.c) {
      const stop = v * LAG_S + v * v / (2 * CAR_BRAKE), near = Math.min(rays[0], rays[1], rays[7]);
      if (v > 1 && near < stop + 1) out.push(`brake now: stopping takes ${metres(stop)} m, ${metres(near)} m free ahead`);
      const alt = B.c.kind === 'heli' && B.c.y - B.c.T.hy - groundH(B.c.x, B.c.z);
      if (alt > 2) out.push(`bombs ${B.P.bombs}: b drops one, it lands ${metres(v * Math.sqrt(2 * alt / 9.81))} m ahead`);   // the same fall as gfx.js's ring
      return out;
    }
    const d = r && hyp(r.r, r.f), b = r ? Math.abs(bearing(r)) : 0, u = Math.max(v, WALK), pass = u * LAG_S + u / LOOK_RAD_S;   // metres covered before facing it
    if (r && b > 45 && d < 2 * pass) out.push(`inside turning circle: turn on the spot first (MOVE 5)`);
    if (r && d < 3 && v > WALK + 0.5 && ego.target && ego.target.kind !== 'place') out.push(`slow down: ${metres(d)} m to go`);
    if (ego.targetV > 0.5) out.push(`target moving ${ego.targetV.toFixed(1)} m/s, route leads to where it will be`);
    return out;
  }
  /* The turn still to come when this line's answer lands, deg, + = right: on foot what is left of the last TURN's angle
     (main.js ego.aimTo), in a car the yaw rate now for the answer's ~0.6 s. turn_needed_deg is counted from there. */
  const coming = B => B.c ? -(ego.turn || 0) * LAG_S : ego.aimTo == null ? 0 : deg(wrap(B.h - ego.aimTo));
  ego.line = (intent, sense) => {
    const B = body(), g = ego.target, wp = ego.route[0];
    const r = wp ? rel(wp.x, wp.z, B) : null, turn = Math.round((ego.turn || 0) / 10) * 10;
    return [B.c ? 'car' : `foot, ${sense.weapon} in hand`, `free ${sense.free.ahead} ${sense.free.left} ${sense.free.right}`,
      `rays ${Math.round(ego.view)} m: ${ego.rays.map((d, i) => `${RAYS[i]} ${metres(d)}`).join(', ')}`,   // each named: unnamed, flash read the first number as ahead
      `v ${(ego.speed ?? 0).toFixed(1)}`, Math.abs(turn) < 10 ? 'turning no' : `turning ${turn < 0 ? 'right' : 'left'} ${Math.abs(turn)}`,
      ...(ego.blocked ? [`blocked_ahead ${ego.blocked}`] : []), ego.flag(), r ? `route ${side(bearing(r))}, ${Math.max(1, Math.round(hyp(r.r, r.f)))} m, ${ego.closing ? 'closing' : 'not closing'}` : 'route none', `turn_needed_deg ${r ? Math.round(wrapDeg(bearing(r) - coming(B))) : 0}`,
      ...cues(B, r, ego.rays), want(intent, B, g, sense)].join(' | ');
  };

  /* The decider's text: own state in world coordinates, then everything near in its own frame (x right, y ahead, metres). */
  ego.table = (plan, sense) => {
    const B = body(), P = B.P, g = ego.target, row = (id, kind, x, z, state) => {
      const q = rel(x, z, B), d = hyp(q.r, q.f);
      return { d, s: `${id} ${kind} x ${m0(q.r)} y ${m0(q.f)} | ${Math.round(d)} m ${side(bearing(q))} | ${state}` };
    };
    const near = [
      ...sim.cars.filter(c => c !== B.c).map(c => row(c.id, c.type, c.x, c.z, c.blown ? 'wrecked' : c.damage >= 1 ? 'on fire' : c.driver ? `driven, ${Math.round(Math.abs(c.speed) * 3.6)} km/h` : 'parked, empty')),
      ...sim.peds.filter(p => p.state !== 'driving').map(p => row(p.id, 'person', p.x, p.z, `${p.rag ? (p.hp <= 0 ? 'knocked out' : 'down') : p.state}, $${p.wallet}${sim.clearLine(B.o.x, B.o.z, p.x, p.z) ? ', clear line' : ''}`)),
      ...sim.barrels.filter(b => !b.gone).map(b => row(b.id, 'fuel barrel', b.x, b.z, 'explodes when shot')),
      ...PLACES.map(p => row(p.name, 'place', p.x, p.z, p.label)),
    ].sort((a, b) => a.d - b.d).slice(0, 14).map(e => e.s);
    const gq = g && rel(g.x, g.z, B), wps = ego.route.slice(0, 3).map((p, i) => { const q = rel(p.x, p.z, B); return `${i + 1}) x ${m0(q.r)} y ${m0(q.f)}`; });
    return [`t ${sim.time.toFixed(1)} s | ${B.c ? `driving ${B.c.id}, ${Math.round(Math.abs(B.c.speed) * 3.6)} km/h, damage ${Math.round(B.c.damage * 100)} %` : 'on foot'} | pos x ${m0(B.o.x)} z ${m0(B.o.z)} | heading ${(deg(B.h) + 360) % 360} deg | hp ${sense.hp} | ${sense.weapon}, ${P.grenades} grenades | cash $${sim.cash}`,
      `goal: ${plan.goal || 'none yet'} | step ${plan.n}/${plan.of}: ${plan.active || 'none'} | on this step ${Math.round(plan.age)} s`,
      g ? `target ${g.key} (${g.kind}): ${Math.round(hyp(gq.r, gq.f))} m straight, ${Math.round(ego.dist)} m by the route, ${side(bearing(gq))}, ${ego.closing ? 'getting nearer' : 'not getting nearer'}` : 'target none',
      `flag: ${ego.flag()}${ego.loop ? ' (went back and forth for 20 s: pick another way or another target for this step)' : ego.stuck >= 3 ? ' (no progress: go around, or call the step failed)' : ''}`,
      `route waypoints (x right, y ahead, m): ${wps.join('  ') || 'none'}`,
      `free m: ahead ${sense.free.ahead} left ${sense.free.left} right ${sense.free.right} behind ${sense.free.behind}`,
      `rays m to the nearest solid (${RAYS.join(', ')}; capped at ${Math.round(ego.view)}): ${ego.rays.map(metres).join(' ')}${ego.blocked ? ` | blocked_ahead by a ${ego.blocked}` : ''}`,
      `last inputs: ${ego.inputs.join(' ') || 'none'}`,
      'near (id kind x right y ahead | dist side | state):', ...near].join('\n');
  };

  /* Heading-up map round the character, who is at the centre (cx, cy): every solid at its true collider size in one bright
     colour, cars and people, rings at a fifth, half and all of the view radius, the own path of the last 10 s fading out,
     the route dashed with the detour's numbered points and the goal pinned to the edge with its distance. The radius is
     5 m on foot (Jonas 19:14 "It should be smaller as well. 5m radius. Otherwise its not precise"), 1.5 s ahead in a car;
     what lies further is in the text (route and target distance, the nearest things). */
  ego.draw = (ctx, x0, y0, W, H, labels = true) => {
    const B = body(), R = viewR(B), cx = x0 + W / 2, cy = y0 + H / 2, k = Math.min(W, H) / 2 / R, ch = Math.cos(B.h), sh = Math.sin(B.h);
    const to = (x, z) => { const dx = x - B.o.x, dz = z - B.o.z; return [cx + (-dx * ch + dz * sh) * k, cy - (dx * sh + dz * ch) * k]; };
    const poly = (pts, fill) => { ctx.beginPath(); pts.forEach(([x, z], i) => ctx[i ? 'lineTo' : 'moveTo'](...to(x, z))); ctx.closePath(); ctx.fillStyle = fill; ctx.fill(); };
    const box = (x, z, h, hx, hz, fill) => { const c = Math.cos(h), s = Math.sin(h); poly([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [x + a * hx * c + b * hz * s, z - a * hx * s + b * hz * c]), fill); };
    ctx.save(); ctx.beginPath(); ctx.rect(x0, y0, W, H); ctx.clip();
    ctx.fillStyle = '#10141c'; ctx.fillRect(x0, y0, W, H);
    for (const [a, b] of EDGES) {
      const [ax, az] = NODES[a], [bx, bz] = NODES[b], hw = ROAD_HW;
      poly([[Math.min(ax, bx) - hw, Math.min(az, bz) - hw], [Math.max(ax, bx) + hw, Math.min(az, bz) - hw], [Math.max(ax, bx) + hw, Math.max(az, bz) + hw], [Math.min(ax, bx) - hw, Math.max(az, bz) + hw]], '#2c3240');
    }
    for (const s of ego.solids) if (s.kind !== 'car' && s.kind !== 'parked car') {   // the colliders at true size, one bright colour: all of it stops you
      if (s.r) { const [x, y] = to(s.x, s.z); ctx.fillStyle = '#f2f4f8'; ctx.beginPath(); ctx.arc(x, y, s.r * k, 0, 7); ctx.fill(); }
      else box(s.x, s.z, s.h, s.hx, s.hz, '#f2f4f8');
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 1; ctx.font = '600 10px system-ui, sans-serif'; ctx.textAlign = 'left';
    for (const r of [R / 5, R / 2, R]) { ctx.beginPath(); ctx.arc(cx, cy, r * k, 0, 7); ctx.stroke(); if (labels) ctx.fillText(`${+r.toFixed(1)} m`, cx + 3, cy - r * k - 3); }
    for (const p of PLACES) { const [x, y] = to(p.x, p.z); ctx.fillStyle = '#22e6ff'; ctx.fillRect(x - 3, y - 3, 6, 6); if (labels) ctx.fillText(p.name, x + 5, y + 3); }
    for (const c of sim.cars) if (c !== B.c) box(c.x, c.z, c.h, c.T.hx, c.T.hz, c.blown ? '#444' : c.damage >= 1 ? '#ff7a00' : c.driver ? '#c0c8d8' : '#7ea0ff');
    for (const b of sim.barrels) if (!b.gone) { const [x, y] = to(b.x, b.z); ctx.fillStyle = '#ff3030'; ctx.beginPath(); ctx.arc(x, y, Math.max(2, 0.4 * k), 0, 7); ctx.fill(); }
    for (const p of sim.peds) if (p.state !== 'driving') { const [x, y] = to(p.x, p.z); ctx.fillStyle = p.state === 'fight' ? '#ff5a4a' : p.rag ? '#888' : '#ffd166'; ctx.beginPath(); ctx.arc(x, y, Math.max(2, PED_R * k), 0, 7); ctx.fill(); }
    if (labels) {
      ctx.fillStyle = '#fff';
      for (const o of [...sim.cars.filter(c => c !== B.c), ...sim.peds.filter(p => p.state !== 'driving')].map(o => ({ o, d: hyp(o.x - B.o.x, o.z - B.o.z) })).sort((a, b) => a.d - b.d).slice(0, 10)) { const [x, y] = to(o.o.x, o.o.z); ctx.fillText(o.o.id, x + 5, y - 4); }
    }
    for (let i = 1; i < trail.length; i++) {   // own path, older = fainter
      ctx.strokeStyle = `rgba(255,45,149,${(0.15 + 0.85 * i / trail.length).toFixed(2)})`; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(...to(trail[i - 1].x, trail[i - 1].z)); ctx.lineTo(...to(trail[i].x, trail[i].z)); ctx.stroke();
    }
    const g = ego.target;
    if (g) {
      ctx.setLineDash([6, 5]); ctx.strokeStyle = '#7dff9a'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(cx, cy);
      for (const p of ego.route) ctx.lineTo(...to(p.x, p.z));
      ctx.stroke(); ctx.setLineDash([]);
      ego.route.slice(0, -1).slice(0, 3).forEach((p, i) => { const [x, y] = to(p.x, p.z); ctx.fillStyle = '#7dff9a'; ctx.beginPath(); ctx.arc(x, y, 7, 0, 7); ctx.fill(); ctx.fillStyle = '#000'; ctx.textAlign = 'center'; ctx.fillText(String(i + 1), x, y + 3.5); ctx.textAlign = 'left'; });
      const [gx, gy] = to(g.x, g.z), ex = Math.max(x0 + 8, Math.min(x0 + W - 8, gx)), ey = Math.max(y0 + 8, Math.min(y0 + H - 8, gy));
      ctx.strokeStyle = '#7dff9a'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(ex, ey, 7, 0, 7); ctx.stroke();
      ctx.fillStyle = '#7dff9a'; ctx.fillText(`${g.key} ${Math.round(ego.dist)} m`, Math.min(ex + 10, x0 + W - 90), ey + 4);
    }
    const w = sim.player.wanted;   // the police (police.js): search area, red while they see you; cars, cops and the helicopter's light in blue
    if (w?.stars) { const [x, y] = to(w.x, w.z); ctx.strokeStyle = w.seen ? '#ff3b4a' : '#4d7cff'; ctx.fillStyle = w.seen ? 'rgba(255,59,74,0.14)' : 'rgba(77,124,255,0.14)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, y, w.r * k, 0, 7); ctx.fill(); ctx.stroke(); }
    ctx.fillStyle = '#4d7cff'; ctx.strokeStyle = '#4d7cff';
    for (const c of sim.cars) if (c.police && !c.off) { const [x, y] = to(c.x, c.z); ctx.fillRect(x - 4, y - 4, 8, 8); }
    for (const p of sim.cops) if (p.state !== 'off' && p.state !== 'driving') { const [x, y] = to(p.x, p.z); ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 7); ctx.fill(); }
    for (const h of sim.helis) if (h.on) { const [x, y] = to(h.lx, h.lz); ctx.beginPath(); ctx.arc(x, y, 7, 0, 7); ctx.stroke(); }
    if (B.c) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.strokeRect(cx - B.c.T.hx * k, cy - B.c.T.hz * k, 2 * B.c.T.hx * k, 2 * B.c.T.hz * k); }
    ctx.fillStyle = '#ff2d95'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(cx, cy - 8); ctx.lineTo(cx - 5.5, cy + 6); ctx.lineTo(cx + 5.5, cy + 6); ctx.closePath(); ctx.fill(); ctx.stroke();
    if (labels && ego.flag() !== 'ok') { ctx.fillStyle = '#ff5a4a'; ctx.font = '700 12px system-ui, sans-serif'; ctx.fillText(ego.flag(), x0 + 6, y0 + 16); }
    ctx.restore();
  };
  return ego;
}
