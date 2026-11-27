// The one shared city: the same sim.js the browser runs, stepped here at 60 Hz with every visitor as a player. app.py owns the
// sockets and feeds this process one JSON message per line on stdin ({t:'join',id,name} {t:'leave',id} {t:'pad',id,pad});
// 20 times a second it prints one {t:'snap',...} line that app.py sends to everyone. No sockets here: no npm dependency,
// and a crash of the world cannot take the web server with it (app.py restarts it).
//   node server/world.mjs            the world, on stdin/stdout
//   node server/world.mjs load 50    50 random players for 60 s of game time: tick cost, snapshot size, memory
import { createInterface } from 'node:readline';
import RAPIER from '../static/vendor/rapier.es.js';
import { createSim, mulberry } from '../static/sim.js';

const TICK = 1000 / 60, SNAP_EVERY = 3, MAX_PLAYERS = 64, IDLE_S = 30;
await RAPIER.init();
const sim = await createSim(RAPIER, { solo: false }), seen = new Map();
sim.mode = 'human';
let n = 0, events = [];

function on(m) {
  if (m.t === 'join' && sim.players.length < MAX_PLAYERS) sim.join(String(m.id), String(m.name || m.id).slice(0, 16));
  const q = sim.players.find(p => p.id === m.id);
  if (!q) return;
  seen.set(q.id, sim.time);
  if (m.t === 'leave') { sim.leave(q.id); seen.delete(q.id); }
  if (m.t === 'pad' && m.pad && typeof m.pad === 'object') for (const k in q.pad) if (typeof m.pad[k] === typeof q.pad[k]) q.pad[k] = typeof m.pad[k] === 'number' ? Math.max(-1, Math.min(1, m.pad[k])) : m.pad[k];
}
function tick() {
  sim.step(); for (const e of sim.events) if (e.type !== 'steal') events.push(e.car ? { ...e, car: e.car.id } : e);
  if (++n % SNAP_EVERY) return null;
  for (const [id, t] of seen) if (sim.time - t > IDLE_S) { sim.leave(id); seen.delete(id); }   // a socket that died without a leave
  const snap = JSON.stringify({ t: 'snap', ...sim.snapshot(), events });
  events = [];
  return snap;
}

if (process.argv[2] === 'load') {
  const N = +process.argv[3] || 50, rnd = mulberry(3), cost = [], t0 = performance.now(); let bytes = 0, snaps = 0;
  for (let i = 0; i < N; i++) on({ t: 'join', id: 'p' + i, name: 'p' + i });
  for (let f = 0; f < 60 * 60; f++) {
    if (f % 20 === 0) for (let i = 0; i < N; i++) on({ t: 'pad', id: 'p' + i, pad: { mx: rnd() * 2 - 1, mz: rnd() * 2 - 1, run: rnd() < 0.5, look: rnd() * 2 - 1, punch: rnd() < 0.1, shoot: rnd() < 0.2, enter: rnd() < 0.03, throttle: rnd(), steer: rnd() * 2 - 1, throw: rnd() < 0.01 } });
    const a = performance.now(), s = tick(); cost.push(performance.now() - a);
    if (s) { bytes += s.length; snaps++; }
  }
  cost.sort((a, b) => a - b);
  const ms = q => +cost[Math.floor(cost.length * q)].toFixed(2);
  console.log(JSON.stringify({ players: sim.players.length, peds: sim.peds.length, cars: sim.cars.length, driving: sim.players.filter(p => p.state === 'driving').length, tick_ms: { p50: ms(0.5), p95: ms(0.95), p99: ms(0.99), max: ms(0.9999) },
    budget_ms: +TICK.toFixed(2), realtime_x: +(60000 / (performance.now() - t0)).toFixed(1), snap_kb: +(bytes / snaps / 1024).toFixed(1), out_mbit_at_20hz: +(bytes / snaps * 20 * N * 8 / 1e6).toFixed(1), rss_mb: Math.round(process.memoryUsage().rss / 2 ** 20) }));
} else {
  createInterface({ input: process.stdin }).on('line', l => { try { on(JSON.parse(l)); } catch { /* a bad line is dropped, the world goes on */ } }).on('close', () => process.exit(0));
  let due = performance.now();
  setInterval(() => { for (let k = 0; performance.now() >= due && k < 4; k++, due += TICK) { const s = tick(); if (s) process.stdout.write(s + '\n'); } if (performance.now() - due > 250) due = performance.now(); }, 4);
}
