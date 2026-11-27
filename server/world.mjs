// The one shared city: the same sim.js the browser runs, stepped here at 60 Hz with every visitor as a player. app.py owns the
// sockets and feeds this process one JSON message per line on stdin ({t:'join',id,name} {t:'leave',id} {t:'pad',id,name,pad,n}).
// It prints lines for app.py to pass on: 30 times a second a snapshot (sim.snapshot's bytes as base64: the one line a slow
// socket may skip), and as JSON, which every socket must get, {t:'roster'} when someone joins, leaves or hands the pad to their model (who has
// which slot, who is a model, which breakables are gone) and {t:'ev'} with what happened since the last snapshot. {t:'crowd'} is for
// app.py alone (the bystanders' batch for the model), and its answer comes back on stdin as {t:'orders', orders: [[id, act, target]]}. Nobody in the city = no
// stepping. No sockets here: no npm dependency, and a crash of the world cannot take the web server with it (app.py restarts it).
//   node server/world.mjs            the world, on stdin/stdout
//   node server/world.mjs load 50    50 random players for 60 s of game time, flat out: tick cost, snapshot size, memory
//   node server/world.mjs load 50 10 the same in real time for 10 minutes, one line a minute with tick rate and CPU
import { createInterface } from 'node:readline';
import RAPIER from '../static/vendor/rapier.es.js';
import { createSim, mulberry, WIRE } from '../static/sim.js';

const TICK = 1000 / 60, SNAP_EVERY = 2, FULL_EVERY = 60, MAX_PLAYERS = 64, IDLE_S = 30;
/* The bystanders' minds: every CROWD_EVERY ticks the CROWD_N people nearest a player go to app.py as one batch for the model
   ({t:'crowd'}, never sent to a socket); its answer comes back as {t:'orders'}. People far from everyone keep their scripted day. */
const CROWD_EVERY = 240, CROWD_N = 16;
await RAPIER.init();
const sim = await createSim(RAPIER, { solo: false }), seen = new Map();
sim.mode = 'human';
let n = 0, events = [], roster = false;
const far = line => +(line.match(/\| \S+ (\d+) m/) || [0, 1e9])[1];   // a sim.crowd() line's distance to its nearest player
const r2 = e => Object.fromEntries(Object.entries(e).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 100) / 100 : v]));

function on(m) {
  if (m.t === 'orders') { for (const [id, act, target] of Array.isArray(m.orders) ? m.orders : []) sim.order(String(id), String(act), target && String(target)); return; }
  let q = sim.players.find(p => p.id === m.id);
  /* A join for someone already here is a new socket that knows nothing: it needs the roster. A pad from someone who is
     not here is a tab that was hidden longer than IDLE_S and came back: it walks in again. */
  if ((m.t === 'join' || (m.t === 'pad' && !q)) && (q || sim.players.length < MAX_PLAYERS)) { q = sim.join(String(m.id), String(m.name || m.id).slice(0, 16)); roster = true; }
  if (!q) return;
  seen.set(q.id, sim.time);
  if (m.t === 'leave') { sim.leave(q.id); seen.delete(q.id); roster = true; }
  if (m.t === 'pad' && !m.ai !== !q.ai) { q.ai = !!m.ai; roster = true; }   // the model took this pad, or gave it back: the count everyone shows changes
  if (m.t === 'pad' && Number.isInteger(m.n)) q.tick = m.n & 0xffff;   // how many ticks its page had walked when this pad took over: the next step here answers the page's tick n + 1 (sim.js, sim.predict)
  if (m.t === 'pad' && m.pad && typeof m.pad === 'object') for (const k in q.pad) if (typeof m.pad[k] === typeof q.pad[k]) q.pad[k] = typeof m.pad[k] === 'number' ? Math.max(-1, Math.min(1, m.pad[k])) : m.pad[k];
}
/* One 60 Hz step; every second one returns what to send: { text: JSON lines for everyone, snap: the snapshot's bytes }. */
function tick() {
  sim.step(); for (const e of sim.events) if (e.type !== 'steal' && e.type !== 'cash') events.push(r2(e.car ? { ...e, car: sim.cars.indexOf(e.car) } : e));
  if (++n % SNAP_EVERY) return null;
  for (const [id, t] of seen) if (sim.time - t > IDLE_S) { sim.leave(id); seen.delete(id); roster = true; }   // a socket that died without a leave
  const text = [];
  if (n % CROWD_EVERY === 0) text.push(JSON.stringify({ t: 'crowd', lines: sim.crowd().split('\n').filter(Boolean).sort((a, b) => far(a) - far(b)).slice(0, CROWD_N), events: sim.feed.slice(-4).map(f => f.text) }));
  if (roster) text.push(JSON.stringify({ t: 'roster', wire: WIRE, players: sim.players.map(q => [q.slot, q.id, q.name, +!!q.ai]), gone: sim.props.flatMap((p, i) => p.gone ? [i] : []) }));
  if (events.length) text.push(JSON.stringify({ t: 'ev', e: events }));
  const snap = sim.snapshot(roster || n % FULL_EVERY === 0);
  events = []; roster = false;
  return { text, snap };
}

const pace = step => { let due = performance.now(); setInterval(() => { for (let k = 0; performance.now() >= due && k < 4; k++, due += TICK) step(); if (performance.now() - due > 250) due = performance.now(); }, 4); };

if (process.argv[2] === 'load') {
  const N = +process.argv[3] || 50, mins = +process.argv[4] || 0, rnd = mulberry(3); let cost = [], bytes = 0, snaps = 0, f = 0, t0 = performance.now(), cpu = process.cpuUsage(), min = 0;
  for (let i = 0; i < N; i++) on({ t: 'join', id: 'p' + i, name: 'p' + i });
  const frame = () => {
    if (f++ % 20 === 0) for (let i = 0; i < N; i++) on({ t: 'pad', id: 'p' + i, pad: { mx: rnd() * 2 - 1, mz: rnd() * 2 - 1, run: rnd() < 0.5, look: rnd() * 2 - 1, punch: rnd() < 0.1, shoot: rnd() < 0.2, enter: rnd() < 0.03, throttle: rnd(), steer: rnd() * 2 - 1, throw: rnd() < 0.01 } });
    const a = performance.now(), s = tick(); cost.push(performance.now() - a);
    if (s) { bytes += s.snap.length + s.text.join('').length; snaps++; }
  };
  const report = () => {
    const wall = performance.now() - t0, used = process.cpuUsage(cpu), ms = q => +cost.sort((a, b) => a - b)[Math.floor(cost.length * q)].toFixed(2);
    console.log(JSON.stringify({ ...(mins ? { minute: ++min } : {}), players: sim.players.length, peds: sim.peds.length, cars: sim.cars.length, driving: sim.players.filter(p => p.state === 'driving').length,
      tick_ms: { p50: ms(0.5), p95: ms(0.95), p99: ms(0.99), max: ms(0.9999) }, budget_ms: +TICK.toFixed(2), ticks_per_s: +(cost.length / wall * 1000).toFixed(1), cpu_pct: Math.round((used.user + used.system) / 10 / wall),
      snap_kb: +(bytes / snaps / 1024).toFixed(1), out_mbit: +(bytes / snaps * 60 / SNAP_EVERY * N * 8 / 1e6).toFixed(1), rss_mb: Math.round(process.memoryUsage().rss / 2 ** 20) }));
    cost = []; bytes = snaps = 0; t0 = performance.now(); cpu = process.cpuUsage();
    if (min >= mins) process.exit(0);
  };
  if (mins) { pace(frame); setInterval(report, 60000); } else { for (let i = 0; i < 3600; i++) frame(); report(); }
} else {
  createInterface({ input: process.stdin }).on('line', l => { try { on(JSON.parse(l)); } catch { /* a bad line is dropped, the world goes on */ } }).on('close', () => process.exit(0));
  process.stdout.on('error', () => process.exit(0));   // app.py went away: so does its world
  pace(() => { const s = sim.players.length && tick(); if (s) process.stdout.write([...s.text, Buffer.from(s.snap).toString('base64')].join('\n') + '\n'); });
}
