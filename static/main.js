/* The page: the socket to the shared city, game loop, human input, HUD, and the loops that let the model play.
   One gamepad (sim.pad) is the only way to play. A human writes it from the keyboard. For the AI the only writer is a
   controller model's raw inputs (api/control: move stick in camera space, aim yaw, buttons, or throttle, brake, steer),
   which go onto the pad through the same mapping as the keys; the browser holds them until the next answer and lets
   go of tapped buttons after 0.15 s, like a finger. Above it, three levels of plan (api/plan: L1 goal + L2 steps,
   api/decide: L3 intent + a verdict on the active step) say in words what to get done, never how to move. Nothing
   in this file computes a stick value from a bearing: a wrong answer walks into a wall. */
import RAPIER from './vendor/rapier.es.js';
import { createSim, NODES, EDGES, ROAD_HW, RAIL_Z, PLACES } from './sim.js';
import { createGfx } from './gfx.js';

const $ = id => document.getElementById(id), DT = 1 / 60, DECIDE_EVERY = 1800, PLAN_EVERY = 60000, TAP_MS = 150, TAPS = ['throw', 'jump', 'enter', 'swap'], params = new URLSearchParams(location.search);
await RAPIER.init();

// ---- the shared city ----
/* Everyone who opens the page is in one world, stepped on the server (server/world.mjs). This page mirrors it: the same
   sim built from the same seed, never stepped. Snapshots land in sim.apply, and each frame sim.blend draws the city one
   snapshot interval in the past, between the last two (and up to one interval ahead of the last when the next is
   late), so motion stays smooth on an uneven network. The pad goes up when it changes. `?solo=1`, or no roster from
   the socket within 5 s, gives a private city stepped right here. */
const net = { ws: null, id: sessionStorage.cityId || '', on: false, sim: null, roster: null, off: Infinity, t0: 0, t1: 0, events: [], sent: '', sentAt: 0 };
function dial(first = () => {}) {
  const ws = net.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${location.pathname.replace(/[^/]*$/, '')}ws?id=${net.id}&name=${encodeURIComponent(params.get('name') || '')}`);
  ws.binaryType = 'arraybuffer';
  ws.onmessage = m => {
    if (typeof m.data !== 'string') { if (net.sim) heard(m.data); return; }
    const j = JSON.parse(m.data);
    if (j.t === 'you') { sessionStorage.cityId = net.id = j.id; if (net.sim) sim.player.id = j.id; }   // the tab keeps its character over a reload or a dropped socket; the server may still hand a redial a new id
    if (j.t === 'roster') { net.roster = j; if (net.sim) roster(); else if (j.players.some(q => q[1] === net.id)) { net.on = true; first(true); } }
    if (j.t === 'ev' && net.sim) net.events.push(...j.e.map(happened));
  };
  ws.onclose = () => { first(false); if (net.on) setTimeout(dial, 1000); };
}
if (!params.get('solo') && !await new Promise(done => { dial(done); setTimeout(done, 5000, false); })) { net.ws.onclose = net.ws.onmessage = null; net.ws.close(); }
const sim = await createSim(RAPIER, { solo: !net.on }), canvas = $('game');
/* Who is here, from the server's list: [slot, id, name, 1 when its model plays] each, and which breakables are already gone.
   The count goes in the tab title too, so it shows on a projector or in a tab bar. */
function roster() {
  const { players, gone } = net.roster, say = text => sim.feed.push({ t: sim.time, text });
  for (const q of [...sim.players]) if (q !== sim.player && !players.some(r => r[1] === q.id)) { say(`${q.name} left`); Object.assign(q, { rag: null, car: null, state: 'idle' }); sim.leave(q.id); }
  for (const [slot, id, name, ai] of players) {
    let q = sim.players.find(q => q.id === id);
    if (!q) { q = sim.join(id, name, slot); if (sim.player) say(`${name} is in the city`); }
    q.slot = slot; q.ai = !!ai;
  }
  const bots = players.filter(r => r[3]).length;
  document.title = `${players.length - bots} playing${bots ? ` + ${bots} AI` : ''} · Vultr City`;
  sim.props.forEach((p, i) => { p.gone = gone.includes(i); if (p.lamp) p.lamp.dead = p.gone; });
}
function heard(buf) {
  const t = sim.apply(buf), d = performance.now() / 1000 - t;
  net.off = d - net.off > 0.5 ? d : Math.min(net.off + 0.0005, d);   // the least delay seen is the clock offset; the leak follows drift, the jump a restarted world
  net.t0 = net.t1; net.t1 = t;
}
/* An event from the server made whole again: its car, and what a smash did to the thing it broke. */
function happened(e) {
  if ('car' in e) e.car = sim.cars[e.car];
  const p = e.type === 'smash' && sim.props.find(p => p.kind === e.kind && !p.gone && Math.hypot(p.x - e.x, p.z - e.z) < 0.1);
  if (p && p.kind === 'hydrant') p.jet = 6; else if (p) { p.gone = true; if (p.lamp) p.lamp.dead = true; }
  return e;
}
/* The pad goes up when it changed, at most 25 times a second, and once a second regardless: the server lets go of whoever is
   silent for 30 s. `ai` rides along while the model plays, so everyone's count can tell people from models. */
function tell(now) {
  const p = `{"pad":${JSON.stringify(pad, (k, v) => typeof v === 'number' ? Math.round(v * 100) / 100 : v)}${sim.mode === 'ai' ? ',"ai":1' : ''}}`;
  if (net.ws.readyState !== 1 || now - net.sentAt < (p === net.sent ? 1000 : 40)) return;
  net.ws.send(p); net.sent = p; net.sentAt = now;
}
if (net.on) { net.sim = sim; roster(); sim.player = sim.players.find(q => q.id === net.id); sim.pad = sim.player.pad; }
const gfx = await createGfx(canvas, sim);
const session = Math.random().toString(36).slice(2, 12);
const idle = () => ({ mx: 0, mz: 0, run: false, punch: false, kick: false, jump: false, enter: false, swap: false, shoot: false, throw: false, look: 0, steer: 0, throttle: 0, brake: 0, handbrake: false });
const IDLE_INTENT = { intent: '', target: null, verdict: 'doing', why: '' };
/* plan: { goal, motive, steps }, stat: per step 'todo' | 'done' | 'failed'; ctl: the controller loop (inputs = its last raw answer) */
const AI = { model: null, busy: { plan: false, decide: false }, lastDecide: -1e9, lastPlan: -1e9, lat: [], ttft: [], errors: 0, err: '', calls: 0, scripted: false,
  plan: null, stat: [], active: 0, intent: IDLE_INTENT, goal: '', motive: '', replans: 0, failAt: -1e9, failed: null, event: null, seen: { knocked: 0, delivered: 0, car: null },
  ctl: { n: 0, applied: 0, flying: 0, lanes: 1, sent: -1e9, by: '', lat: [], stamps: [], inputs: null, err: '' } };
window.CITY = { sim, gfx, AI, net };   // the browser test on crib-pc reads state through this

// ---- what the model is shown: the chase-camera frame and a north-up map with the same ids as its state ----
const view = Object.assign(document.createElement('canvas'), { width: 600, height: 216 }), vctx = view.getContext('2d');
const HEX = { red: '#e0303a', white: '#f0f0f0', black: '#555', silver: '#aab', blue: '#3a6ae0', yellow: '#f0c020', green: '#30a060', orange: '#f08030', teal: '#20b0b0', purple: '#9050e0' };
function drawMap(ctx, x0, S) {
  const P = sim.player, k = S / 180, to = (x, z) => [x0 + S / 2 + (x - P.x) * k, S / 2 + (z - P.z) * k];
  ctx.save(); ctx.beginPath(); ctx.rect(x0, 0, S, S); ctx.clip();
  ctx.fillStyle = '#0c0f15'; ctx.fillRect(x0, 0, S, S);
  ctx.fillStyle = '#0b3346'; ctx.fillRect(x0, to(0, RAIL_Z)[1], S, S);
  ctx.fillStyle = '#343a47';
  for (const [a, b] of EDGES) { const [x1, y1] = to(NODES[a][0] - ROAD_HW, NODES[a][1] - ROAD_HW), [x2, y2] = to(NODES[b][0] + ROAD_HW, NODES[b][1] + ROAD_HW); ctx.fillRect(x1, y1, x2 - x1, y2 - y1); }
  ctx.fillStyle = '#1b1f28';
  for (const b of sim.map.buildings) { const [x, y] = to(b.x - b.w / 2, b.z - b.d / 2); ctx.fillRect(x, y, b.w * k, b.d * k); }
  ctx.font = '600 9px system-ui, sans-serif'; ctx.textAlign = 'center';
  for (const p of PLACES) { const [x, y] = to(p.x, p.z); ctx.fillStyle = '#22e6ff'; ctx.fillRect(x - 3, y - 3, 6, 6); ctx.fillText(p.name, x, y - 5); }
  for (const c of sim.cars) {
    if (c === P.car) continue;
    const [x, y] = to(c.x, c.z);
    ctx.save(); ctx.translate(x, y); ctx.rotate(-c.h); ctx.fillStyle = HEX[c.color]; ctx.fillRect(-2.5, -5, 5, 10); ctx.restore();
    ctx.fillStyle = '#fff'; ctx.fillText(c.id, x, y - 7);
  }
  const near = sim.peds.filter(p => p.state !== 'driving').map(p => ({ p, d: Math.hypot(p.x - P.x, p.z - P.z) })).sort((a, b) => a.d - b.d);
  near.forEach(({ p }, i) => { const [x, y] = to(p.x, p.z); ctx.fillStyle = p.state === 'fight' ? '#ff5a4a' : '#ffd166'; ctx.beginPath(); ctx.arc(x, y, 2.2, 0, 7); ctx.fill(); if (i < 7) ctx.fillText(p.id, x, y + 11); });
  const h = P.state === 'driving' ? P.car.h : P.h;
  ctx.translate(x0 + S / 2, S / 2); ctx.rotate(Math.PI - h);
  ctx.fillStyle = '#ff2d95'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(0, -8); ctx.lineTo(-5.5, 6); ctx.lineTo(5.5, 6); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.restore();
}
function frameJpeg() {   // must run right after gfx.render: the drawing buffer is still valid then
  gfx.snap(vctx, 384, 216); drawMap(vctx, 384, 216);
  return view.toDataURL('image/jpeg', 0.62).split(',')[1];
}

// ---- the model plays ----
/* Used only when the planner cannot be reached (cap hit, network): keeps the L3 words coming and says so in the panel.
   It names a target and nothing else; the controller still works the pad. */
function scripted() {
  const s = sim.describe(), car = s.cars.find(c => c.state !== 'wrecked'), ped = s.people.find(p => p.state === 'walking');
  if (s.car && s.car.stolen) return { intent: 'sell this car at the chop shop', target: 'chop_shop' };
  if (ped && ped.dist < 12 && s.t % 40 < 12) return { intent: 'knock this person out for the cash', target: ped.id };
  return car ? { intent: `steal the ${car.color} ${car.type}`, target: car.id } : { intent: 'see the pier', target: 'pier' };
}
async function post(path, body, frame) {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session, frame, ...body }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.detail || r.status);
  return j;
}
function ok(j, ms) {
  AI.model = j.model; AI.calls++; AI.errors = 0; AI.err = ''; AI.scripted = false;
  AI.lat.push(ms); AI.ttft.push(j.ttft_ms); if (AI.lat.length > 60) { AI.lat.shift(); AI.ttft.shift(); }
}
function fail(e, now) {
  AI.errors++; AI.err = String(e.message || e).slice(0, 90);
  if (AI.errors >= 3 && sim.mode === 'ai') { AI.scripted = true; AI.intent = { ...IDLE_INTENT, ...scripted(), why: 'scripted fallback' }; AI.lastDecide = now; }
}
const stepNote = () => AI.plan ? { goal: AI.plan.goal, steps: AI.plan.steps, active: AI.plan.steps[AI.active] || '' } : { goal: '', steps: [], active: '' };
async function plan(now, frame, why) {
  AI.busy.plan = true; AI.lastPlan = now; const t0 = performance.now(), failed = AI.failed;
  AI.failed = null; AI.event = null; $('seen').src = 'data:image/jpeg;base64,' + frame;
  try {
    const j = await post('api/plan', { model: AI.model, state: sim.describe(), why, failed }, frame);
    ok(j, Math.round(performance.now() - t0));
    AI.plan = j.plan; AI.goal = j.plan.goal; AI.motive = j.plan.motive; AI.stat = j.plan.steps.map(() => 'todo'); AI.active = 0;
  } catch (e) { AI.failed = failed; fail(e, now); } finally { AI.busy.plan = false; }
}
async function decide(now, frame) {
  AI.busy.decide = true; AI.lastDecide = now; const t0 = performance.now(), n = stepNote();
  $('seen').src = 'data:image/jpeg;base64,' + frame;
  try {
    const j = await post('api/decide', { model: AI.model, state: sim.describe(), ...n }, frame);
    ok(j, Math.round(performance.now() - t0));
    if (sim.mode !== 'ai') return;
    AI.intent = j.intent;
    if (j.intent.verdict === 'done' && AI.stat[AI.active]) { AI.stat[AI.active] = 'done'; AI.active++; }
    else if (j.intent.verdict === 'failed' && AI.stat[AI.active]) { AI.stat[AI.active] = 'failed'; AI.failed = `${n.active} (${j.intent.why || j.intent.intent})`; AI.failAt = now; AI.replans++; }
  } catch (e) { fail(e, now); } finally { AI.busy.decide = false; }
}
/* The controller's raw inputs onto the pad. The stick is in camera space and takes the same mapping as WASD in input(). */
function press(i) {
  const p = idle(), h = gfx.heading, b = n => i.buttons.includes(n);
  if ('steer' in i) { p.steer = i.steer; p.throttle = i.throttle; p.brake = i.brake; p.handbrake = b('handbrake'); p.enter = b('exit'); }
  else {
    const [x, y] = i.move;
    p.mx = Math.sin(h) * y - Math.cos(h) * x; p.mz = Math.cos(h) * y + Math.sin(h) * x; p.look = -i.yaw;   // pad.look turns left when positive
    p.run = b('sprint'); p.shoot = b('fire');
    for (const n of ['punch', 'kick', 'jump', 'enter', 'throw', 'swap']) p[n] = b(n);
  }
  Object.assign(sim.pad, p);
}
/* The controller: `lanes` calls in flight, staggered, each with the newest frame; an answer older than the one on the pad is dropped. */
async function control(now, frame) {
  const c = AI.ctl, n = ++c.n; c.flying++; c.sent = now;
  try {
    const j = await post('api/control', { state: sim.sense(AI.intent.target, gfx.heading), goal: AI.goal, step: stepNote().active, intent: AI.intent.intent, frame_no: n }, frame);
    c.lanes = j.lanes;
    if (sim.mode !== 'ai' || n < c.applied) return;
    press(j.inputs); c.applied = n;
    setTimeout(() => { if (c.applied === n) for (const b of TAPS) sim.pad[b] = false; }, TAP_MS);
    const at = performance.now();
    c.by = j.by; c.inputs = j.inputs; c.err = ''; c.lat.push(Math.round(at - now)); if (c.lat.length > 60) c.lat.shift();
    c.stamps.push(at); while (at - c.stamps[0] > 10000) c.stamps.shift();
  } catch (e) { c.err = String(e.message || e).slice(0, 90); c.sent = now + 500; } finally { c.flying--; }
}
/* What counts as a big event: knocked out, a car wrecked under me, a car sold. */
function bigEvent() {
  const st = sim.stats, P = sim.player, car = P.car && P.car.damage >= 1 ? P.car.id : null;
  const e = st.knocked > AI.seen.knocked ? 'knocked out, woke at the hotel' : st.delivered > AI.seen.delivered ? 'goal reached: car sold' : car && car !== AI.seen.car ? 'car wrecked' : null;
  AI.seen = { knocked: st.knocked, delivered: st.delivered, car: car || AI.seen.car };
  return e;
}
function brain(now) {
  const due = {
    control: AI.ctl.flying < AI.ctl.lanes && now - AI.ctl.sent > (med(AI.ctl.lat) || 600) / AI.ctl.lanes,
    decide: !AI.busy.decide && AI.plan && now - AI.lastDecide > DECIDE_EVERY,
    plan: !AI.busy.plan && now - AI.lastPlan > 1500 && (!AI.plan || AI.active >= AI.plan.steps.length || AI.failed || AI.event || now - AI.lastPlan > PLAN_EVERY),
  };
  AI.event = AI.event || bigEvent();
  if (!due.control && !due.decide && !due.plan) return;
  const frame = frameJpeg();
  if (due.plan) plan(now, frame, !AI.plan ? 'start' : AI.event ? 'event: ' + AI.event : AI.failed ? 'step failed' : AI.active >= AI.plan.steps.length ? 'steps done' : 'refresh');
  if (due.decide) decide(now, frame);
  if (due.control) control(now, frame);
}

// ---- a human plays: the same pad, written from the keyboard ----
const keys = new Set(), pad = sim.pad, wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
addEventListener('keydown', e => {
  if (e.target.tagName === 'SELECT') return;
  keys.add(e.code);
  if (e.code === 'Space') e.preventDefault();
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); touch.held.clear(); });
/* Touch: a floating stick on the left, a drag on the right half orbits the camera, buttons under the right thumb. Each finger is
   its own pointerId, so steering, shooting and looking around work at once. They write `touch`; input() folds it into the same pad. */
const touch = { fw: 0, rt: 0, held: new Set() }, drag = new Map(), STICK_R = 56;
canvas.addEventListener('pointerdown', e => { if (e.pointerType === 'touch' && e.clientX > innerWidth / 2) drag.set(e.pointerId, e.clientX); });
canvas.addEventListener('pointermove', e => {
  if (e.pointerType !== 'touch') { if (e.buttons) gfx.orbit(e.movementX * 0.006); return; }
  const x = drag.get(e.pointerId);   // movementX is not reliable for touch on Safari
  if (x !== undefined) { drag.set(e.pointerId, e.clientX); gfx.orbit((e.clientX - x) * 0.006); }
});
for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, e => drag.delete(e.pointerId));
const stick = $('stick'), knob = $('knob');
let stickId = null, sx = 0, sy = 0;
stick.addEventListener('pointerdown', e => {
  if (stickId !== null) return;
  stickId = e.pointerId; sx = e.clientX; sy = e.clientY; stick.setPointerCapture(e.pointerId);
  knob.style.cssText = `display:block; left:${sx}px; top:${sy}px`;   // the stick sits where the thumb lands
});
stick.addEventListener('pointermove', e => {
  if (e.pointerId !== stickId) return;
  let dx = (e.clientX - sx) / STICK_R, dy = (e.clientY - sy) / STICK_R; const m = Math.hypot(dx, dy);
  if (m > 1) { dx /= m; dy /= m; }
  touch.rt = dx; touch.fw = -dy;
  knob.firstChild.style.transform = `translate(${dx * STICK_R}px, ${dy * STICK_R}px)`;
});
for (const t of ['pointerup', 'pointercancel']) stick.addEventListener(t, e => {
  if (e.pointerId !== stickId) return;
  stickId = null; touch.fw = touch.rt = 0; knob.style.display = 'none'; knob.firstChild.style.transform = '';
});
for (const b of document.querySelectorAll('#pads button')) {
  b.addEventListener('pointerdown', e => { e.preventDefault(); b.setPointerCapture(e.pointerId); touch.held.add(b.dataset.b); });
  for (const t of ['pointerup', 'pointercancel']) b.addEventListener(t, () => touch.held.delete(b.dataset.b));
}
function touchOn() {   // a coarse pointer at load, else the first real touch: show the controls and hand the player the pad
  if (document.body.classList.contains('touch')) return;
  document.body.classList.add('touch');
  if (sim.mode === 'ai') $('mode').click();
}
addEventListener('touchstart', touchOn, { once: true, passive: true });
for (const t of ['contextmenu', 'gesturestart']) addEventListener(t, e => { if (document.body.classList.contains('touch')) e.preventDefault(); });
function input() {
  const k = c => keys.has(c) ? 1 : 0, b = (c, n) => !!k(c) || touch.held.has(n), clamp = v => Math.max(-1, Math.min(1, v)), h = gfx.heading;
  const fw = clamp(k('KeyW') - k('KeyS') + touch.fw), rt = clamp(k('KeyD') - k('KeyA') + touch.rt);
  pad.mx = Math.sin(h) * fw - Math.cos(h) * rt; pad.mz = Math.cos(h) * fw + Math.sin(h) * rt;   // camera-relative; screen right is -x at heading 0
  pad.run = !!(k('ShiftLeft') || k('ShiftRight')) || Math.hypot(touch.fw, touch.rt) > 0.8;   // the stick runs when pushed near its rim
  pad.steer = rt; pad.throttle = fw; pad.brake = 0; pad.handbrake = pad.jump = b('Space', 'jump');   // Space: handbrake in a car, jump on foot
  pad.enter = b('KeyF', 'enter'); pad.punch = b('KeyJ', 'punch'); pad.kick = b('KeyK', 'kick'); pad.shoot = b('KeyL', 'shoot'); pad.swap = b('KeyQ', 'swap'); pad.throw = b('KeyG', 'throw');
  pad.look = Math.max(-1, Math.min(1, wrap(h - sim.player.aim) * (net.sim ? 2 : 6)));   // the gun follows the camera you drag; softer in the shared city, where the aim it reads is 0.1 s old
}
$('mode').onclick = () => {
  sim.mode = sim.mode === 'ai' ? 'human' : 'ai'; AI.intent = IDLE_INTENT; Object.assign(pad, idle());
  $('mode').textContent = sim.mode === 'ai' ? 'Play yourself' : 'Let the model play';
  $('keys').style.display = sim.mode === 'human' ? 'block' : 'none'; $('ai').style.opacity = sim.mode === 'human' ? 0.45 : 1;
};
$('quality').onchange = e => { gfx.setQuality(e.target.value); autoQ = false; };
$('model').onchange = e => { AI.model = e.target.value; AI.lat = []; AI.ttft = []; };
addEventListener('resize', () => gfx.resize());
fetch('api/models').then(r => r.json()).then(j => { $('model').innerHTML = j.models.map(m => `<option${m === j.default ? ' selected' : ''}>${m}</option>`).join(''); AI.model = AI.model || j.default; }).catch(() => {});

// ---- HUD ----
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])), med = a => a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0;
/* What is on the controls, as text: the controller model's raw inputs exactly as it sent them, or the human's pad. */
function padText() {
  const n = v => (v < 0 ? '−' : '') + Math.abs(v).toFixed(1), i = sim.mode === 'ai' && AI.ctl.inputs;
  if (i) return ('steer' in i ? `throttle ${i.throttle}  brake ${i.brake}  steer ${i.steer}` : `move [${i.move}]  yaw ${i.yaw}`) + `  [${i.buttons.join(' ')}]`;
  const held = ['punch', 'kick', 'jump', 'shoot', 'throw', 'enter', 'swap', 'handbrake'].filter(b => pad[b]).join(' ');
  if (sim.player.state === 'driving') return `throttle ${n(pad.throttle)}  brake ${n(pad.brake)}  steer ${n(pad.steer)}  ${held}`;
  return `stick ${n(pad.mx)},${n(pad.mz)}${pad.run ? ' run' : ''}  aim ${n(pad.look)}  ${held}`;
}
/* The plan as a living graph: L1 goal on top, the L2 steps under it, the L3 intent hanging under the active step, then who is on
   the controls and the live pad. A failed step flashes and the loop edge down the left runs back up to L1 with the re-plan count.
   Rebuilt only when the plan state changes; the pad node is written every HUD tick. */
const cut = (t, n) => { t = String(t || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
function graph(now) {
  const steps = AI.plan ? AI.plan.steps : [], n = steps.length, y3 = 52 + n * 24 + 10, yc = y3 + 46, yp = yc + 32, hot = now - AI.failAt < 3000, d = AI.intent;
  const sig = JSON.stringify([AI.plan, AI.stat, AI.active, d, AI.replans, hot, AI.ctl.by, AI.scripted]);
  if (graph.sig === sig) return;
  graph.sig = sig;
  const box = (cls, x, y, w, h, l1, l2) => `<g class="node ${cls}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7"/><text x="${x + 8}" y="${y + (l2 === undefined ? h / 2 + 3.5 : 14)}">${esc(l1)}</text>${l2 === undefined ? '' : `<text class="sub" x="${x + 8}" y="${y + 27}">${esc(l2)}</text>`}</g>`;
  const rows = steps.map((t, i) => {
    const st = AI.stat[i], on = i === AI.active && st === 'todo';
    return `<path class="edge" d="M60,38 V${62 + i * 24} H66"/>` + box(st === 'done' ? 'done' : st === 'failed' ? 'failed' + (hot ? ' flash' : '') : on ? 'on' : '', 66, 52 + i * 24, 246, 20, (st === 'done' ? '✓ ' : st === 'failed' ? '✗ ' : on ? '▸ ' : '') + cut(t, 40));
  }).join('');
  const ay = 62 + Math.min(AI.active, n - 1) * 24;
  $('graph').innerHTML = `<svg viewBox="0 0 340 ${yp + 28}" width="100%" role="img" aria-label="The plan as a graph">
    <defs><marker id="ar" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L6,3 L0,6 z" fill="#22e6ff"/></marker></defs>
    <text class="lv" x="0" y="14">L1 long</text><text class="lv" x="0" y="64">L2 steps</text><text class="lv" x="0" y="${y3 + 14}">L3 now</text>
    ${box(AI.plan ? 'on' : '', 66, 2, 246, 36, cut(AI.goal || 'waiting for a plan', 40), cut(AI.motive, 36))}
    <text class="rep${hot ? ' flash' : ''}" x="312" y="50" text-anchor="end">${AI.replans ? `re-plans ${AI.replans}` : ''}</text>
    ${rows}
    <path class="loop${hot ? ' hot' : ''}" d="M66,${y3 + 16} H48 V20 H66" marker-end="url(#ar)"/>
    ${n ? `<path class="edge hang" d="M312,${ay} H326 V${y3 + 16} H312" marker-end="url(#ar)"/>` : ''}
    ${box(d.intent ? 'on' : '', 66, y3, 246, 32, cut(d.intent || 'no intent yet', 40), cut(`${d.target || 'no target'} · ${d.verdict}`, 40))}
    <path class="edge" d="M189,${y3 + 32} V${yc}" marker-end="url(#ar)"/>
    ${box('ctl', 66, yc, 246, 22, cut(AI.scripted ? 'script (planner offline)' : AI.ctl.by || 'controls: no answer yet', 26))}
    <text id="gctl" class="rate" x="306" y="${yc + 15}" text-anchor="end"></text>
    <path class="edge" d="M189,${yc + 22} V${yp}" marker-end="url(#ar)"/>
    ${box('pad', 66, yp, 246, 22, '')}<text id="gpad" class="padt" x="74" y="${yp + 15}"></text></svg>`;
}
const ips = c => c.stamps.length / 10, ctlMs = c => med(c.lat);
function hud() {
  const P = sim.player, s = sim.stats, now = performance.now(), c = AI.ctl;
  $('cash').textContent = '$' + sim.cash.toLocaleString('en-US');
  $('hp').firstElementChild.style.width = Math.max(0, P.hp) + '%';
  $('speed').innerHTML = P.state === 'driving' ? `${Math.round(Math.abs(P.car.speed) * 3.6)} <small>km/h · ${esc(P.car.color)} ${P.car.type}${P.car.damage > 0.05 ? ` · damage ${Math.round(P.car.damage * 100)} %` : ''}</small>` : '';
  const bots = sim.players.filter(q => q.ai).length, people = sim.players.length - bots;
  $('online').innerHTML = net.sim ? `<b>${people}</b> ${people === 1 ? 'player' : 'players'} online · <b>${bots}</b> AI` : '';
  $('tally').innerHTML = net.sim ? `<b>${P.grenades}</b> grenades` : `<b>${s.stolen}</b> stolen · <b>${s.delivered}</b> sold · <b>${s.kos}</b> knockouts · <b>${s.booms}</b> explosions · <b>${P.grenades}</b> grenades`;
  $('who').textContent = AI.scripted ? 'A script' : c.by || 'The controller';
  $('lat').innerHTML = AI.scripted ? `<span class="bad">planner not reachable (${esc(AI.err)}), scripted words, the controller still works the pad</span>`
    : c.lat.length ? `controls <b>${ips(c).toFixed(1)}/s</b> · median <b>${ctlMs(c)} ms</b> · planner ${esc((AI.model || '').replace(/-\d{4}$/, ''))} <b>${med(AI.lat)} ms</b> · ${AI.calls} plans` : c.err || AI.err ? `<span class="bad">${esc(c.err || AI.err)}</span>` : 'waiting for the first answers';
  graph(now);
  const g = $('gpad'), r = $('gctl');
  if (g) g.textContent = padText();
  if (r) r.textContent = c.lat.length ? `${ips(c).toFixed(1)} inputs/s` : '';
  $('feed').innerHTML = sim.feed.slice(-4).reverse().map(f => `<li>${esc(f.text)}</li>`).join('');
}

// ---- loop ----
let last = performance.now(), acc = 0, frames = 0, fpsAt = last, slow = 0, autoQ = !params.get('q'), hudAt = 0;
// Phones start low enough to hold their frame rate from the first second; the fps check below steps down from there.
const startQ = params.get('q') || (matchMedia('(pointer: coarse)').matches ? ((navigator.deviceMemory || 4) <= 4 ? 'low' : 'medium') : 'high');
if (startQ !== gfx.quality) { gfx.setQuality(startQ); $('quality').value = startQ; }
if (params.get('human') || (net.sim && !params.get('ai'))) $('mode').click();   // in the shared city you play; the model takes over on the button
if (matchMedia('(pointer: coarse)').matches) touchOn();
$('load').remove();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000), events = []; last = now;
  if (sim.mode === 'human') input();
  if (net.sim) {
    tell(now); events.push(...net.events.splice(0));
    sim.blend(net.t1 > net.t0 ? Math.max(0, Math.min(2, (now / 1000 - net.off - net.t1) / (net.t1 - net.t0))) : 1, dt);
  } else {
    acc += Math.abs(dt - DT) < 0.004 ? DT : dt;   // a 60 Hz screen gets exactly one tick a frame: its uneven frame times otherwise give 0 or 2 ticks, seen as jitter
    for (let n = 0; acc >= DT && n < 4; n++, acc -= DT) {
      sim.step(); events.push(...sim.events);
    }
    if (acc > DT * 4) acc = 0;
  }
  sim.events.splice(0, Infinity, ...events);   // every step's events reach the effects, not only the last step's
  gfx.render(dt);
  if (sim.mode === 'ai' && !document.hidden) brain(now);
  if (now - hudAt > 120) { hudAt = now; hud(); }
  frames++;
  if (now - fpsAt >= 1000) {
    const fps = Math.round(frames * 1000 / (now - fpsAt)); frames = 0; fpsAt = now; CITY.fps = fps;
    $('fps').textContent = fps + ' fps';
    slow = fps < 42 ? slow + 1 : 0;
    const order = ['ultra', 'high', 'medium', 'low'], at = order.indexOf(gfx.quality);
    if (autoQ && slow >= 4 && at < 3) { slow = 0; gfx.setQuality(order[at + 1]); $('quality').value = order[at + 1]; }
  }
}
requestAnimationFrame(frame);
