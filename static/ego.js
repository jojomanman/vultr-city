/* What the AI decider and the controller read, in one place (Jonas 27 Nov 18:08 "much better with coordinates and positions
   in text", 18:16 "the AIs only see ONE moment, so we need to in it represent some kind of history").
   The models see one instant each, so this module keeps the memory for them: the last 10 s of the character's own path,
   how much nearer the target got, and a STUCK / LOOP flag (pushing without getting nearer / walking back and forth).
   Everything is in the character's own frame (heading up, metres right and ahead), because that is the frame the pad is
   read in. The route is the street graph from here to the target, cut short as soon as the way ahead is clear; it is
   shown as numbered waypoints, never pressed for the AI: the controller still works the five bars itself. */
import { NODES, EDGES, PLACES, ROAD_HW } from './sim.js';

const HIST_S = 10, SAMPLE_S = 0.25, LOOP_S = 20, PED_R = 0.35, VIEW_R = 5;
const m0 = v => Math.round(v) || 0, wrap = a => Math.atan2(Math.sin(a), Math.cos(a)), deg = a => Math.round(a * 180 / Math.PI), hyp = Math.hypot;
const side = b => { const a = Math.abs(b), w = b < 0 ? 'left' : 'right'; return a < 3 ? 'ahead' : `${a < 10 ? 'slightly ' + w : a < 45 ? w : a < 100 ? 'hard ' + w : 'behind ' + w} ${a} deg`; };

/* Nearest point on a street (the edges are axis-aligned segments between two nodes) and which edge it lies on. */
function onStreet(x, z) {
  let best = null;
  EDGES.forEach(([a, b], i) => {
    const [ax, az] = NODES[a], [bx, bz] = NODES[b];
    const px = Math.max(Math.min(ax, bx), Math.min(Math.max(ax, bx), x)), pz = Math.max(Math.min(az, bz), Math.min(Math.max(az, bz), z));
    const d = hyp(px - x, pz - z);
    if (!best || d < best.d) best = { x: px, z: pz, d, edge: i };
  });
  return best;
}

export function createEgo(sim) {
  const hist = [], trail = [];   // hist: { t, x, z, h, dist } every SAMPLE_S over LOOP_S; trail = the last HIST_S of it
  const ego = { stuck: 0, loop: false, stuckTotal: 0, loops: 0, target: null, route: [], dist: null, closing: false, inputs: [] };
  let lastBest = Infinity, lastKey = '', loopOn = false;

  const body = () => { const P = sim.player, c = P.state === 'driving' ? P.car : null; return { P, c, o: c || P, h: c ? c.h : P.aim }; };
  const rel = (x, z, B = body()) => { const dx = x - B.o.x, dz = z - B.o.z, ch = Math.cos(B.h), sh = Math.sin(B.h); return { r: -dx * ch + dz * sh, f: dx * sh + dz * ch }; };
  const bearing = q => deg(Math.atan2(q.r, q.f));

  /* Where the named thing is, as a point to reach: a car's centre, a place's door (its street point when driving). */
  function goal(key, c) {
    const t = key && sim.resolve(key);
    if (!t) return null;
    if (t.kind === 'place') return { key, kind: 'place', x: c ? t.place.road[0] : t.place.x, z: c ? t.place.road[1] : t.place.z, o: t.place };
    const o = t.car || t.ped || t.barrel;
    return { key, kind: t.kind, x: o.x, z: o.z, o };
  }
  /* Street graph from here to the goal: Dijkstra over the six crossings plus the two street points, then string-pulled. */
  function route(o, g) {
    if (sim.clearLine(o.x, o.z, g.x, g.z)) return [g];
    const s = onStreet(o.x, o.z), e = onStreet(g.x, g.z), pts = [...NODES.map(([x, z]) => ({ x, z })), s, e], S = NODES.length, E = S + 1;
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
    while (i < path.length - 1 && sim.clearLine(o.x, o.z, path[i + 1].x, path[i + 1].z)) i++;
    return path.slice(i);
  }
  const length = (o, pts) => pts.reduce((a, p, i) => a + hyp(p.x - (i ? pts[i - 1].x : o.x), p.z - (i ? pts[i - 1].z : o.z)), 0);

  /* Called every frame in AI mode with the L3 target: samples the path, measures progress and sets the flags. */
  ego.track = (key, reach = 1.5) => {
    const B = body(), t = sim.time;
    if (hist.length && t - hist[hist.length - 1].t < SAMPLE_S) return;
    const g = goal(key, B.c);
    ego.target = g; ego.route = g ? route(B.o, g) : []; ego.dist = g ? length(B.o, ego.route) : null;
    if (key !== lastKey) { lastKey = key; lastBest = Infinity; ego.stuck = 0; }
    /* STUCK = not getting nearer AND not moving: chasing a jogger who keeps the gap is not stuck, a wall is. */
    const arrived = ego.dist !== null && hyp(g.x - B.o.x, g.z - B.o.z) < reach, sec = hist.find(p => t - p.t <= 1.05);
    const still = !sec || hyp(B.o.x - sec.x, B.o.z - sec.z) < 0.4;
    if (ego.dist === null || arrived || ego.dist < lastBest - 0.5 || !still) { lastBest = Math.min(lastBest, ego.dist ?? Infinity); ego.stuck = 0; }
    else { ego.stuck += SAMPLE_S; ego.stuckTotal += SAMPLE_S; }
    hist.push({ t, x: B.o.x, z: B.o.z, h: B.h, dist: ego.dist });
    while (t - hist[0].t > LOOP_S) hist.shift();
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
    const w = String(intent || '').toLowerCase(), q = g && rel(g.x, g.z, B), d = q ? hyp(q.r, q.f) : 0;
    if (!g) return 'arrived, stand';
    if (B.c) {
      if (g.kind === 'place') return d < 6 ? 'arrived, stop' : 'drive there';
      if (/get out|leave the car|on foot/.test(w)) return Math.abs(B.c.speed) > 1 ? 'get out: still rolling' : 'get out';
      return d < 6 ? 'arrived, stop' : 'drive there';
    }
    if (g.kind === 'car') return d < g.o.T.hx + 1.6 ? 'get in: door in reach' : 'get in: door not in reach';
    if (g.kind === 'place') return d < 2 ? 'arrived, stand' : 'go there';
    if (/grenade/.test(w)) return d > 9 && d < 16 ? 'grenade: in range' : 'grenade: not in range';
    if (g.kind === 'barrel' || /shoot|gun|pistol|rifle|fire/.test(w)) {
      if (sense.weapon === 'fists') return 'shoot: no gun in hand';
      return sim.clearLine(B.o.x, B.o.z, g.x, g.z) ? `shoot: clear shot, target ${side(bearing(q))}, el 0` : 'shoot: no clear shot';
    }
    return d < 1.3 ? 'hit: in reach' : 'hit: not in reach';
  }
  /* The controller's question: the r5-bars line (driver.SHOTS are in this exact format), with LOOP next to STUCK and the
     route's bearing once more as a signed number: flash mixed up the sides from the words alone. */
  ego.line = (intent, sense) => {
    const B = body(), g = ego.target, wp = ego.route[0];
    const r = wp ? rel(wp.x, wp.z, B) : null, turn = Math.round((ego.turn || 0) / 10) * 10;
    return [B.c ? 'car' : `foot, ${sense.weapon} in hand`, `free ${sense.free.ahead} ${sense.free.left} ${sense.free.right}`,
      `v ${Math.abs(B.c ? B.c.speed : B.P.v).toFixed(1)}`, Math.abs(turn) < 10 ? 'turning no' : `turning ${turn < 0 ? 'right' : 'left'} ${Math.abs(turn)}`,
      ego.flag(), r ? `route ${side(bearing(r))}, ${Math.max(1, Math.round(hyp(r.r, r.f)))} m, ${ego.closing ? 'closing' : 'not closing'}` : 'route none', `turn_needed_deg ${r ? bearing(r) : 0}`,
      want(intent, B, g, sense)].join(' | ');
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
      `last inputs: ${ego.inputs.join(' ') || 'none'}`,
      'near (id kind x right y ahead | dist side | state):', ...near].join('\n');
  };

  /* Heading-up map VIEW_R metres round the character, who is at the centre (cx, cy): true-size buildings, tree trunks, cars and
     people, rings at 1, 2.5 and 5 m, the own path of the last 10 s fading out, the route dashed and the goal pinned to the edge
     with its distance. 5 m, not 50 (Jonas 19:14 "It should be smaller as well. 5m radius. Otherwise its not precise"): at 3.2
     px/m a pixel was 0.3 m; what lies further is in the text (route and target distance, the nearest things). */
  ego.draw = (ctx, x0, y0, W, H, labels = true) => {
    const B = body(), cx = x0 + W / 2, cy = y0 + H / 2, k = Math.min(W, H) / 2 / VIEW_R, ch = Math.cos(B.h), sh = Math.sin(B.h);
    const to = (x, z) => { const dx = x - B.o.x, dz = z - B.o.z; return [cx + (-dx * ch + dz * sh) * k, cy - (dx * sh + dz * ch) * k]; };
    const poly = (pts, fill) => { ctx.beginPath(); pts.forEach(([x, z], i) => ctx[i ? 'lineTo' : 'moveTo'](...to(x, z))); ctx.closePath(); ctx.fillStyle = fill; ctx.fill(); };
    const box = (x, z, h, hx, hz, fill) => { const c = Math.cos(h), s = Math.sin(h); poly([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [x + a * hx * c + b * hz * s, z - a * hx * s + b * hz * c]), fill); };
    ctx.save(); ctx.beginPath(); ctx.rect(x0, y0, W, H); ctx.clip();
    ctx.fillStyle = '#10141c'; ctx.fillRect(x0, y0, W, H);
    for (const [a, b] of EDGES) {
      const [ax, az] = NODES[a], [bx, bz] = NODES[b], hw = ROAD_HW;
      poly([[Math.min(ax, bx) - hw, Math.min(az, bz) - hw], [Math.max(ax, bx) + hw, Math.min(az, bz) - hw], [Math.max(ax, bx) + hw, Math.max(az, bz) + hw], [Math.min(ax, bx) - hw, Math.max(az, bz) + hw]], '#2c3240');
    }
    for (const b of sim.map.buildings) box(b.x, b.z, 0, b.w / 2, b.d / 2, '#5a6378');
    for (const t of [...sim.map.trees, ...sim.map.palms]) { const [x, y] = to(t.x, t.z); ctx.fillStyle = '#4f8a5a'; ctx.beginPath(); ctx.arc(x, y, Math.max(1.5, 0.4 * k), 0, 7); ctx.fill(); }   // trunks block a walk like a wall
    ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 1; ctx.font = '600 10px system-ui, sans-serif'; ctx.textAlign = 'left';
    for (const r of [1, 2.5, 5]) { ctx.beginPath(); ctx.arc(cx, cy, r * k, 0, 7); ctx.stroke(); if (labels) ctx.fillText(`${r} m`, cx + 3, cy - r * k - 3); }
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
