/* The page: the socket to the shared city, game loop, human input, HUD, and the loops that let the model play.
   One gamepad (sim.pad) is the only way to play. A human writes it from the keyboard. For the AI the writer is a
   controller model's raw inputs (api/control: move stick in camera space, aim yaw, buttons, or throttle, brake, steer),
   which go onto the pad through the same mapping as the keys; the browser holds them until the next answer and lets
   go of tapped buttons after 0.15 s, like a finger. While the model plays, whatever the player presses wins on those controls
   for a second (`share`). Above it, three levels of plan (api/plan: L1 goal + L2 steps,
   api/decide: L3 intent + a verdict on the active step) say in words what to get done, never how to move. Nothing
   in this file computes a stick value from a bearing: a wrong answer walks into a wall. */
import RAPIER from './vendor/rapier.es.js';
import { createSim, WIRE } from './sim.js';
import { createEgo } from './ego.js';
import { createGfx } from './gfx.js';
import { createSound } from './sound.js';
import { SLOTS } from './toys.js';

const $ = id => document.getElementById(id), DT = 1 / 60, DECIDE_EVERY = 1800, PLAN_EVERY = 60000, CTL_HZ = 6, CAM_EVERY = 3, GIVE_UP_S = 10, MAP = 320, TAP_MS = 150, TAPS = ['throw', 'jump', 'enter', 'swap'], params = new URLSearchParams(location.search);
await RAPIER.init();

// ---- the shared city ----
/* Everyone who opens the page is in one world, stepped on the server (server/world.mjs). This page mirrors it: the same
   sim built from the same seed, never stepped. Snapshots land in sim.apply, and each frame sim.blend draws the city one
   snapshot interval in the past, between the last two (and up to one interval ahead of the last when the next is
   late), so motion stays smooth on an uneven network. The pad goes up when it changes. `?solo=1`, or no roster from
   the socket within 5 s, gives a private city stepped right here. */
const net = { ws: null, id: sessionStorage.cityId || '', on: false, sim: null, roster: null, off: Infinity, t0: 0, t1: 0, events: [], pad: '', sent: '', sentAt: 0, tick: 0, from: 0 };
function dial(first = () => {}) {
  const ws = net.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${location.pathname.replace(/[^/]*$/, '')}ws?id=${net.id}&name=${encodeURIComponent(params.get('name') || '')}`);
  ws.binaryType = 'arraybuffer';
  ws.onmessage = m => {
    if (typeof m.data !== 'string') { if (net.sim) heard(m.data); return; }
    const j = JSON.parse(m.data);
    if (j.t === 'you') { sessionStorage.cityId = net.id = j.id; if (net.sim) sim.player.id = j.id; }   // the tab keeps its character over a reload or a dropped socket; the server may still hand a redial a new id
    if (j.t === 'roster' && j.wire !== WIRE && Date.now() - (sessionStorage.cityReload || 0) > 30000) { sessionStorage.cityReload = Date.now(); return location.reload(); }   // the server was redeployed with another snapshot layout: fetch the page that reads it (at most twice a minute)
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
  if (e.type === 'siren') e.car.siren = e.on;
  const p = e.type === 'smash' && sim.props.find(p => p.kind === e.kind && !p.gone && Math.hypot(p.x - e.x, p.z - e.z) < 0.1);
  if (p && p.kind === 'hydrant') p.jet = 6; else if (p) { p.gone = true; if (p.lamp) p.lamp.dead = true; }
  return e;
}
/* The pad goes up when it changed, at most 25 times a second, and once a second regardless: the server lets go of whoever is
   silent for 30 s. `ai` rides along while the model plays, so everyone's count can tell people from models. `n` = how many
   ticks this page had walked its own character when this pad took over (now, for an unchanged one): the server counts on
   from it, so its snapshots say which of the page's ticks they answer (sim.js, sim.predict). */
function tell(now) {
  const p = `"pad":${JSON.stringify(pad, (k, v) => typeof v === 'number' ? Math.round(v * 100) / 100 : v)}${sim.mode === 'ai' ? ',"ai":1' : ''}`;
  if (p !== net.pad) { net.pad = p; net.from = net.tick; }
  if (net.ws.readyState !== 1 || now - net.sentAt < (p === net.sent ? 1000 : 40)) return;
  net.ws.send(`{${p},"n":${p === net.sent ? net.tick : net.from}}`); net.sent = p; net.sentAt = now;
}
if (net.on) { net.sim = sim; roster(); sim.player = sim.players.find(q => q.id === net.id); sim.pad = sim.player.pad; }
const gfx = await createGfx(canvas, sim), ego = createEgo(sim), sound = createSound(sim);
const session = Math.random().toString(36).slice(2, 12);
const idle = () => ({ mx: 0, mz: 0, run: false, punch: false, kick: false, jump: false, enter: false, swap: false, shoot: false, throw: false, look: 0, steer: 0, throttle: 0, brake: 0, handbrake: false, det: false, pick: '' });
const IDLE_INTENT = { intent: '', target: null, verdict: 'doing', why: '' };
/* plan: { goal, motive, steps }, stat: per step 'todo' | 'done' | 'failed'; ctl: the controller loop (inputs = its last raw answer) */
const AI = { model: null, busy: { plan: false, decide: false }, lastDecide: -1e9, lastPlan: -1e9, stepAt: 0, done: 0, lost: 0, decides: 0, lat: [], ttft: [], errors: 0, err: '', calls: 0, scripted: false,
  plan: null, stat: [], active: 0, intent: IDLE_INTENT, goal: '', motive: '', replans: 0, failAt: -1e9, failed: null, event: null, seen: { knocked: 0, delivered: 0, car: null },
  pad: idle(), ctl: { n: 0, applied: 0, at: -1e9, flying: 0, lanes: 1, rate: CTL_HZ, pages: 1, sent: -1e9, by: '', lat: [], stamps: [], inputs: null, err: '' } };
window.CITY = { sim, gfx, sound, AI, net, ego };   // the browser test on crib-pc reads state through this

// ---- what the model is shown: the heading-up ego map (ego.js), and on every CAM_EVERY-th call the chase camera under it ----
const view = document.createElement('canvas'), vctx = view.getContext('2d'), mini = $('mini').getContext('2d');
function frameJpeg(cam) {   // with `cam` it must run right after gfx.render: the drawing buffer is still valid then
  view.width = MAP; view.height = cam ? MAP + 180 : MAP;
  ego.draw(vctx, 0, 0, MAP, MAP);
  if (cam) { vctx.setTransform(1, 0, 0, 1, 0, MAP); gfx.snap(vctx, MAP, 180); vctx.setTransform(1, 0, 0, 1, 0, 0); }
  return view.toDataURL('image/jpeg', 0.7).split(',')[1];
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
    AI.plan = j.plan; AI.goal = j.plan.goal; AI.motive = j.plan.motive; AI.stat = j.plan.steps.map(() => 'todo'); AI.active = 0; AI.stepAt = now;
  } catch (e) { AI.failed = failed; fail(e, now); } finally { AI.busy.plan = false; }
}
async function decide(now, frame) {
  AI.busy.decide = true; AI.lastDecide = now; const t0 = performance.now(), n = stepNote();
  $('seen').src = 'data:image/jpeg;base64,' + frame;
  try {
    const ctx = { goal: n.goal, active: n.active, n: AI.active + 1, of: n.steps.length, age: (now - AI.stepAt) / 1000 };
    const j = await post('api/decide', { model: AI.model, state: sim.describe(), ...n, ego: ego.table(ctx, sim.sense(null, sim.player.aim)) }, frame);
    ok(j, Math.round(performance.now() - t0));
    if (sim.mode !== 'ai') return;
    /* Sticking to the step: no target named while still on it keeps the last one, and a step under 6 s old that is neither STUCK
       nor LOOP is not given up yet (round 4 gave up and re-planned before the controller had moved). */
    const d = j.intent, young = now - AI.stepAt < 6000 && ego.flag() === 'ok';
    if (!d.target && d.verdict === 'doing') d.target = AI.intent.target;
    if (d.verdict === 'failed' && young) d.verdict = 'doing';
    AI.intent = d;
    if (j.intent.verdict === 'done' && AI.stat[AI.active] === 'todo') { AI.stat[AI.active] = 'done'; AI.active++; AI.stepAt = now; AI.done++; }
    else if (j.intent.verdict === 'failed' && AI.stat[AI.active] === 'todo') { AI.stat[AI.active] = 'failed'; AI.failed = `${n.active} (${j.intent.why || j.intent.intent})`; AI.failAt = now; AI.replans++; AI.lost++; }
  } catch (e) { fail(e, now); } finally { AI.busy.decide = false; }
}
/* The controller's five bars onto the pad, read in the character's own frame (MOVE along the aim, STRAFE across it), the way
   a twin-stick player holds them. MOVE 7 walks, 9 runs: people walk unless the plan is urgent. TURN is a mouse drag: an angle
   from the aim the line was written at (TURN_DEG), which share() then turns to like the human's camera in input(). As a held
   turn RATE every answer, ~0.6 s old on landing, overshot by 30-60 deg and the character spun round its target (p-ai4). */
const TURN_DEG = [0, 8, 30, 70, 150];
function press({ bars: [a, b, t, hb, power], use }, driving, aim0) {
  const p = idle();
  if (driving) { p.throttle = a; p.brake = b; p.steer = t; p.handbrake = hb > 0.5; p.enter = use === 'exit'; p.throw = use === 'drop'; }
  else {
    const h = sim.player.aim, s = Math.sin(h), c = Math.cos(h);
    p.mx = a * s - b * c; p.mz = a * c + b * s; p.run = Math.abs(a) > 0.75;
    ego.aimTo = wrap(aim0 - Math.sign(t) * TURN_DEG[Math.round(Math.abs(t) * 4)] * Math.PI / 180);
    p.shoot = use === 'fire' && power > 0;
    for (const n of ['punch', 'kick', 'jump', 'enter', 'throw', 'swap']) p[n] = use === n;
  }
  Object.assign(AI.pad, p);
}
/* The controller, pipelined: up to `lanes` calls in flight, one sent every 1/CTL_HZ s with the newest state line (no image),
   so answers arrive about CTL_HZ a second, each ~0.6 s old; an answer older than the one on the pad is dropped. */
const GPU_NOTE = { warming: ' · <b>GPU warming (~5 min)</b>', sick: ' · GPU not answering, on the fallback', backoff: ' · GPU retry in 30 min' };   // gpu.py's status
async function control(now) {
  const c = AI.ctl, n = ++c.n, driving = sim.player.state === 'driving';
  const line = ego.line(AI.intent.intent, sim.sense(null, sim.player.aim)), aim0 = sim.player.aim;
  c.flying++; c.sent = now; c.line = line;
  try {
    const j = await post('api/control', { line, driving, frame_no: n });
    c.lanes = j.lanes; c.rate = j.rate; c.pages = j.pages; c.gpu = j.gpu;
    if (!j.inputs) return;   // over this page's share and no free Jev slot (GPU or CPU): the pad stays as it is
    if (sim.mode !== 'ai' || n < c.applied || driving !== (sim.player.state === 'driving')) return;
    press(j.inputs, driving, aim0); c.applied = n; c.at = performance.now();
    ego.inputs.push(j.inputs.raw); if (ego.inputs.length > 3) ego.inputs.shift();
    setTimeout(() => { if (c.applied === n) for (const b of TAPS) AI.pad[b] = false; }, TAP_MS);
    const at = performance.now();
    c.by = j.by; c.inputs = j.inputs; c.err = ''; c.lat.push(Math.round(at - now)); if (c.lat.length > 60) c.lat.shift();
    c.stamps.push(at); while (at - c.stamps[0] > 10000) c.stamps.shift();
  } catch (e) { c.err = String(e.message || e).slice(0, 90); c.sent = now + (/slow down|429/.test(c.err) ? 1000 : 500); } finally { c.flying--; }
}
/* What counts as a big event: knocked out, a car wrecked under me, a car sold. */
function bigEvent() {
  const st = sim.stats, P = sim.player, car = P.car && P.car.damage >= 1 ? P.car.id : null;
  const e = st.knocked > AI.seen.knocked ? 'knocked out, woke at the hotel' : st.delivered > AI.seen.delivered ? 'goal reached: car sold' : car && car !== AI.seen.car ? 'car wrecked' : null;
  AI.seen = { knocked: st.knocked, delivered: st.delivered, car: car || AI.seen.car };
  return e;
}
/* A step the game itself shows is complete is done, whatever the decider says: in the round p-ai4 baseline it called "steal
   bike16" failed while riding bike16, and "exit the SUV" never ended because its target was the chop shop. Only outcomes the
   sim can prove: in the named car, the named person down, out of a car, at the named place, a car sold, a barrel gone. */
function proven() {
  const w = AI.plan.steps[AI.active].toLowerCase(), P = sim.player, g = ego.target, o = g && g.o, onFoot = P.state !== 'driving';
  if (/steal|get in|hijack|jack|take (the |a )?(car|bike|suv|truck)/.test(w)) return !onFoot && (!g || g.kind !== 'car' || P.car === o);
  if (/get out|exit|leave the|bail|on foot/.test(w)) return onFoot;
  if (/sell|chop/.test(w)) return sim.stats.delivered > AI.stepStats.delivered;
  if (g && g.kind === 'ped' && /knock|kill|beat|take .*down|rob|mug|attack|punch|shoot|fight/.test(w)) return !!o.rag && o.hp <= 0;
  if (g && g.kind === 'barrel') return !!o.gone;
  if (g && g.kind === 'place') return Math.hypot(g.x - (P.car || P).x, g.z - (P.car || P).z) < (onFoot ? 2.5 : 8);
  return false;
}
function brain(now) {
  const due = {
    control: AI.ctl.flying < AI.ctl.lanes && now - AI.ctl.sent > Math.max(1000 / Math.min(CTL_HZ, AI.ctl.rate), (med(AI.ctl.lat) || 600) / AI.ctl.lanes),
    decide: !AI.busy.decide && AI.plan && now - AI.lastDecide > DECIDE_EVERY,
    plan: !AI.busy.plan && now - AI.lastPlan > 1500 && (!AI.plan || AI.active >= AI.plan.steps.length || AI.failed || AI.event || (now - AI.lastPlan > PLAN_EVERY && !ego.closing)),
  };
  AI.event = AI.event || bigEvent();
  if (AI.plan && AI.stat[AI.active] === 'todo' && now - AI.stepAt > 500) {
    if (AI.stepStats?.step !== AI.plan.steps[AI.active] + AI.active) AI.stepStats = { step: AI.plan.steps[AI.active] + AI.active, delivered: sim.stats.delivered };
    else if (proven()) { AI.stat[AI.active] = 'done'; AI.active++; AI.stepAt = now; AI.done++; AI.lastDecide = -1e9; }
  }
  /* Changing its mind (Jonas 19:31 "changing ones mind after 10 s or if not succeesing to walk somewhere"): 10 s without the
     step's target getting nearer fails the step like a "failed" verdict, and the planner picks another way or another goal.
     The step itself must be 10 s old too (a new step on the same target inherits the clock), and 3 m off: near it the
     step is about doing, not walking. */
  if (AI.plan && AI.stat[AI.active] === 'todo' && !AI.failed && ego.target && ego.noProgress >= GIVE_UP_S && now - AI.stepAt >= GIVE_UP_S * 1000 && ego.dist > 3) {
    AI.stat[AI.active] = 'failed'; AI.failAt = now; AI.replans++; AI.lost++;
    AI.failed = `${AI.plan.steps[AI.active]} (no progress toward ${ego.target.key} for ${GIVE_UP_S} s${ego.blocked ? `, blocked by a ${ego.blocked}` : ''})`;
    AI.gaveUp = { at: now, text: `changed mind: no progress ${GIVE_UP_S} s` };
  }
  if (due.control) control(now);
  if (!due.decide && !due.plan) return;
  const frame = frameJpeg(due.plan || ++AI.decides % CAM_EVERY === 0);
  if (due.plan) plan(now, frame, !AI.plan ? 'start' : AI.event ? 'event: ' + AI.event : AI.failed ? 'step failed' : AI.active >= AI.plan.steps.length ? 'steps done' : 'refresh');
  if (due.decide) decide(now, frame);
}

// ---- a human plays: the same pad, written from the keyboard ----
const keys = new Set(), pad = sim.pad, wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
addEventListener('keydown', e => {
  if (e.target.tagName === 'SELECT') return;
  keys.add(e.code);
  if (e.code === 'Space' || e.code === 'Tab') e.preventDefault();
  if (e.code === 'Tab' && !wheel.open) { wheel.open = true; wheel.x = wheel.y = 0; drawWheel(); }
  if (e.code === 'KeyM') setMuted(!sound.muted);
});
addEventListener('keyup', e => {
  keys.delete(e.code);
  if (e.code === 'Tab' && wheel.open) { wheel.open = false; wheel.pick = SLOTS[wheel.at]; wheel.until = performance.now() + TAP_MS; drawWheel(); }
});
/* Weapon wheel: hold Tab, push the mouse toward a slot, let go; or 1-8 straight away. A pick sits on the pad for a tap only,
   so the same slot can be picked again after Q swapped away from it. */
const wheel = { open: false, x: 0, y: 0, at: 1, pick: '', until: 0 };
addEventListener('mousemove', e => {
  if (!wheel.open) return;
  wheel.x += e.movementX; wheel.y += e.movementY;
  if (Math.hypot(wheel.x, wheel.y) > 30) { wheel.at = Math.round(Math.atan2(wheel.x, -wheel.y) / (Math.PI / 4) + 8) % 8; drawWheel(); }
});
function drawWheel() {
  const el = $('wheel'), P = sim.player;
  el.hidden = !wheel.open;
  if (!wheel.open) return;
  el.innerHTML = SLOTS.map((n, i) => {
    const has = n === 'fists' || P.guns.has(n) || (n === 'grenade' ? P.grenades : n === 'sticky' ? P.stickies : 0) > 0, a = i * Math.PI / 4;
    const left = n === 'grenade' ? P.grenades : n === 'sticky' ? P.stickies : P.ammo[n];
    return `<span class="${i === wheel.at ? 'on' : ''}${has ? '' : ' none'}" style="left:${50 + 38 * Math.sin(a)}%;top:${50 - 38 * Math.cos(a)}%">${i + 1} ${n}${left != null ? `<small> ${left}</small>` : ''}</span>`;
  }).join('');
}
addEventListener('blur', () => { keys.clear(); touch.held.clear(); });
/* Touch: a floating stick on the left, a drag on the right half orbits the camera, buttons under the right thumb. Each finger is
   its own pointerId, so steering, shooting and looking around work at once. They write `touch`; input() folds it into the same pad. */
const touch = { fw: 0, rt: 0, held: new Set() }, drag = new Map(), STICK_R = 56;
canvas.addEventListener('pointerdown', e => { if (e.pointerType === 'touch' && e.clientX > innerWidth / 2) drag.set(e.pointerId, e.clientX); });
/* Mouse look: a click locks the pointer to the game so turning never stops at the screen edge; Esc gives it back (browser
   default), and panels outside the canvas keep their normal cursor. The hint shows until the first lock ever. */
const locked = () => document.pointerLockElement === canvas, look = $('look');
look.hidden = !!localStorage.cityLook;
canvas.addEventListener('click', e => { if (e.pointerType !== 'touch' && !locked()) canvas.requestPointerLock?.(); });
document.addEventListener('pointerlockchange', () => { if (locked()) { localStorage.cityLook = 1; look.hidden = true; } });
canvas.addEventListener('pointermove', e => {
  if (e.pointerType !== 'touch') { if ((e.buttons || locked()) && !wheel.open) gfx.orbit(e.movementX * 0.006); return; }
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
  look.hidden = true;
  if (document.body.classList.contains('touch')) return;
  document.body.classList.add('touch');
  if (sim.mode === 'ai') $('mode').click();
}
addEventListener('touchstart', touchOn, { once: true, passive: true });
for (const t of ['contextmenu', 'gesturestart']) addEventListener(t, e => { if (document.body.classList.contains('touch')) e.preventDefault(); });
function input(pad = sim.pad) {
  const k = c => keys.has(c) ? 1 : 0, b = (c, n) => !!k(c) || touch.held.has(n), clamp = v => Math.max(-1, Math.min(1, v)), h = gfx.heading;
  const fw = clamp(k('KeyW') - k('KeyS') + touch.fw), rt = clamp(k('KeyD') - k('KeyA') + touch.rt);
  pad.mx = Math.sin(h) * fw - Math.cos(h) * rt; pad.mz = Math.cos(h) * fw + Math.sin(h) * rt;   // camera-relative; screen right is -x at heading 0
  pad.run = !!(k('ShiftLeft') || k('ShiftRight')) || Math.hypot(touch.fw, touch.rt) > 0.8;   // the stick runs when pushed near its rim
  pad.steer = rt; pad.throttle = fw; pad.brake = 0; pad.handbrake = pad.jump = b('Space', 'jump');   // Space: handbrake in a car, jump on foot
  pad.enter = b('KeyF', 'enter'); pad.punch = b('KeyJ', 'punch'); pad.kick = b('KeyK', 'kick'); pad.shoot = b('KeyL', 'shoot'); pad.swap = b('KeyQ', 'swap'); pad.throw = b('KeyG', 'throw');
  pad.det = b('KeyH', 'det');
  const digit = SLOTS.findIndex((_, i) => keys.has('Digit' + (i + 1)));
  pad.pick = digit >= 0 ? SLOTS[digit] : performance.now() < wheel.until ? wheel.pick : '';
  pad.look = Math.max(-1, Math.min(1, wrap(h - sim.player.aim) * (net.sim ? 2 : 6)));   // the gun follows the camera you drag; softer in the shared city, where the aim it reads is 0.1 s old
  return pad;
}
/* Two pairs of hands on one pad while the model plays: what the player presses wins on those controls, and stays theirs for
   HOLD_MS after the last press (a tap is not undone by the model's next answer); everything else stays the model's. Moving
   and driving are one control: the model's stick must not leak into a direction the player holds. */
const MOVE = ['mx', 'mz', 'run', 'steer', 'throttle', 'brake'], HOLD_MS = 1000, STALE_MS = 1200, own = {};
const hands = now => Object.values(own).some(t => now - t < HOLD_MS);
function share(now) {
  if (now - AI.ctl.at > STALE_MS) Object.assign(AI.pad, idle());   // no fresh answer (429s, a slow call): let go, a held TURN spun the character
  const mine = input(idle());
  if (MOVE.some(k => mine[k])) for (const k of MOVE) own[k] = now;
  for (const k in mine) if (k !== 'look') {
    if (mine[k]) own[k] = now;
    pad[k] = now - own[k] < HOLD_MS ? mine[k] : AI.pad[k];
  }
  pad.look = ego.aimTo == null || sim.player.state === 'driving' ? 0 : Math.max(-1, Math.min(1, wrap(ego.aimTo - sim.player.aim) * (net.sim ? 2 : 6)));
}
$('mode').onclick = () => {
  sim.mode = sim.mode === 'ai' ? 'human' : 'ai'; AI.intent = IDLE_INTENT; ego.aimTo = null; Object.assign(pad, idle()); AI.pad = idle();
  $('mode').textContent = sim.mode === 'ai' ? 'Play yourself' : 'Let the model play';
  $('keys').style.display = sim.mode === 'human' ? 'block' : 'none'; $('ai').style.opacity = sim.mode === 'human' ? 0.45 : 1; document.body.classList.toggle('human', sim.mode === 'human');
};
$('quality').onchange = e => { gfx.setQuality(e.target.value); autoQ = false; };
const setMuted = m => { sound.muted = m; $('mute').textContent = m ? 'Sound off' : 'Sound on'; };
setMuted(sound.muted); $('volume').value = sound.volume;
$('mute').onclick = () => setMuted(!sound.muted);
const setMusic = m => { sound.music = m; $('music').textContent = m ? 'Music on' : 'Music off'; };
setMusic(sound.music); $('music').onclick = () => setMusic(!sound.music);
$('volume').oninput = e => { sound.volume = +e.target.value; if (sound.muted) setMuted(false); };
$('model').onchange = e => { AI.model = e.target.value; AI.lat = []; AI.ttft = []; };
addEventListener('resize', () => gfx.resize());
fetch('api/models').then(r => r.json()).then(j => { $('model').innerHTML = j.models.map(m => `<option${m === j.default ? ' selected' : ''}>${m}</option>`).join(''); AI.model = AI.model || j.default; }).catch(() => {});

// ---- HUD ----
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])), med = a => a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0;
/* What is on the controls, as text: the controller model's raw inputs exactly as it sent them, or the human's pad. */
function padText() {
  const n = v => (v < 0 ? '−' : '') + Math.abs(v).toFixed(1), i = sim.mode === 'ai' && AI.ctl.inputs;
  if (i) return `${i.raw}  ${(sim.player.state === 'driving' ? ['thr', 'brk', 'str', 'hb', 'pow'] : ['mov', 'str', 'trn', 'pit', 'pow']).map((k, j) => `${k} ${n(i.bars[j])}`).join(' ')}  ${i.use}`;
  const held = ['punch', 'kick', 'jump', 'shoot', 'throw', 'det', 'enter', 'swap', 'handbrake'].filter(b => pad[b]).join(' ');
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
    <text class="rep${hot ? ' flash' : ''}" x="312" y="50" text-anchor="end">${AI.replans ? `re-plans ${AI.replans}${hot && AI.gaveUp?.at === AI.failAt ? ` · ${AI.gaveUp.text}` : ''}` : ''}</text>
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
/* A wailing siren whose loudness follows the nearest police car on a call: the chase heard before it is seen.
   Browsers start audio only after a key or a touch, so the first one builds it. */
let audio = null;
addEventListener('pointerdown', startAudio); addEventListener('keydown', startAudio);
function startAudio() {
  if (audio) return;
  const ctx = new AudioContext(), osc = ctx.createOscillator(), lfo = ctx.createOscillator(), depth = ctx.createGain(), band = ctx.createBiquadFilter(), gain = ctx.createGain();
  osc.type = 'sawtooth'; osc.frequency.value = 950; lfo.frequency.value = 0.3; depth.gain.value = 350; band.type = 'bandpass'; band.frequency.value = 1100; gain.gain.value = 0;
  lfo.connect(depth).connect(osc.frequency); osc.connect(band).connect(gain).connect(ctx.destination); osc.start(); lfo.start();
  audio = { ctx, gain };
}
function siren() {
  if (!audio) return;
  const P = sim.player, d = Math.min(...sim.cars.filter(c => c.police && !c.off && c.driver?.cop).map(c => Math.hypot(c.x - P.x, c.z - P.z)), 1e9);
  audio.gain.gain.setTargetAtTime(0.09 * Math.max(0, 1 - d / 140) ** 2, audio.ctx.currentTime, 0.2);
}
const ips = c => c.stamps.length / 10, ctlMs = c => med(c.lat);
/* The crosshair sits where the shot line (sim.js ray: along P.aim, 1.3 m up) is 12 m out, so it shows the aim the game
   uses even while the camera swings behind. It opens with walking speed, the shotgun's spread and each of your own shots,
   flashes red when one of them hits a person; empty hands get a smaller dot. Hidden in a car, down, or in the wheel. */
const aim = { el: $('aim'), x: 0, z: 0, kick: 0, red: 0 };
function crosshair(dt, events) {
  const P = sim.player, sp = dt > 0 ? Math.hypot(P.x - aim.x, P.z - aim.z) / dt : 0; aim.x = P.x; aim.z = P.z;
  for (const e of events) if (e.type === 'shot' && e.by === P.id) { aim.kick = 6; if (e.hit) aim.red = 0.25; }
  aim.kick = Math.max(0, aim.kick - dt * 24); aim.red = Math.max(0, aim.red - dt);
  const at = sim.mode === 'human' && P.state !== 'driving' && !P.rag && P.hp > 0 && $('wheel').hidden
    && gfx.screen(P.x + Math.sin(P.aim) * 12, P.y + 1.3, P.z + Math.cos(P.aim) * 12);
  aim.el.hidden = !at;
  if (!at) return;
  aim.el.className = (P.weapon ? 'gun' : 'fist') + (aim.red ? ' hit' : '');
  aim.el.style.transform = `translate(${at[0].toFixed(1)}px, ${at[1].toFixed(1)}px)`;
  aim.el.style.setProperty('--gap', `${(5 + Math.min(8, sp * 1.4) + aim.kick + (P.weapon === 'shotgun' ? 5 : 0)).toFixed(1)}px`);
}

function hud() {
  const P = sim.player, s = sim.stats, now = performance.now(), c = AI.ctl;
  $('cash').textContent = '$' + sim.cash.toLocaleString('en-US');
  $('hp').firstElementChild.style.width = Math.max(0, P.hp) + '%';
  $('speed').innerHTML = P.state === 'driving' ? `${Math.round(Math.abs(P.car.speed) * 3.6)} <small>km/h · ${esc(P.car.color)} ${P.car.type}${P.car.damage > 0.05 ? ` · damage ${Math.round(P.car.damage * 100)} %` : ''}</small>` : '';
  const bots = sim.players.filter(q => q.ai).length, people = sim.players.length - bots;
  $('online').innerHTML = net.sim ? `<b>${people}</b> ${people === 1 ? 'player' : 'players'} online · <b>${bots}</b> AI` : '';
  const kit = `<b>${P.weapon || 'fists'}</b>${P.ammo[P.weapon] != null ? ` ${P.ammo[P.weapon]}` : ''} · <b>${P.grenades}</b> grenades${P.stickies ? ` · <b>${P.stickies}</b> sticky (${P.throwable === 'sticky' ? 'on G' : '8 picks'})` : ''}${P.score ? ` · stunts <b>${P.score}</b>` : ''}${P.car?.toy ? ' · <b>L</b> rocket boost, <b>J</b> spring hop' : ''}${P.state === 'driving' && P.car.kind === 'heli' ? ` · <b>${P.bombs}</b> bombs (G)` : ''}`;
  $('tally').innerHTML = net.sim ? kit : `<b>${s.stolen}</b> stolen · <b>${s.delivered}</b> sold · <b>${s.kos}</b> knockouts · <b>${s.booms}</b> explosions · ${kit}`;
  $('who').textContent = (sim.mode === 'ai' && hands(now) ? 'You + ' : '') + (AI.scripted ? 'a script' : c.by || 'the controller');
  $('lat').innerHTML = AI.scripted ? `<span class="bad">planner not reachable (${esc(AI.err)}), scripted words, the controller still works the pad</span>`
    : c.lat.length ? `controls <b>${ips(c).toFixed(1)}/s</b> of this page's ${c.rate}/s share (${c.pages} playing)${GPU_NOTE[c.gpu] || ''} · median <b>${ctlMs(c)} ms</b> · planner ${esc((AI.model || '').replace(/-\d{4}$/, ''))} <b>${med(AI.lat)} ms</b> · ${AI.calls} plans · steps <b>${AI.done}</b> done, ${AI.lost} failed · stuck ${Math.round(ego.stuckTotal)} s · loops ${ego.loops}` : c.err || AI.err ? `<span class="bad">${esc(c.err || AI.err)}</span>` : 'waiting for the first answers';
  ego.draw(mini, 0, 0, 180, 180, false);
  graph(now);
  const g = $('gpad'), r = $('gctl');
  if (g) g.textContent = padText();
  if (r) r.textContent = c.lat.length ? `${ips(c).toFixed(1)} inputs/s` : '';
  const w = P.wanted, stars = w?.stars || 0;
  $('stars').className = w?.seen ? 'seen' : '';
  $('stars').innerHTML = stars ? `<b>${'★'.repeat(stars)}</b>${'★'.repeat(5 - stars)}<small>${w.seen ? 'seen' : `lose them ${Math.ceil(w.cool)} s`}</small>` : '';
  siren();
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
  if (sim.mode === 'human') input(); else share(now);
  const scale = !net.sim && sim.player.stunt?.slow ? 0.3 : 1;   // a ramp jump plays in slow motion in a private city; the shared world never slows
  if (net.sim) {
    tell(now); events.push(...net.events.splice(0));
    for (acc += dt; acc >= DT; acc -= DT) net.tick = sim.predict(pad);   // on the wall clock, like the server: a tick a frame on a 52 Hz screen walked 13 % slow and was pulled forward in jerks (blend draws between ticks)
    sim.blend(net.t1 > net.t0 ? Math.max(0, Math.min(2, (now / 1000 - net.off - net.t1) / (net.t1 - net.t0))) : 1, dt, acc / DT);
  } else {
    acc += (Math.abs(dt - DT) < 0.004 ? DT : dt) * scale;   // a 60 Hz screen gets exactly one tick a frame: its uneven frame times otherwise give 0 or 2 ticks, seen as jitter
    for (let n = 0; acc >= DT && n < 4; n++, acc -= DT) {
      sim.step(); events.push(...sim.events);
    }
    if (acc > DT * 4) acc = 0;
  }
  sim.events.splice(0, Infinity, ...events);   // every step's events reach the effects, not only the last step's
  gfx.render(dt * scale); sound.update(dt, gfx.camera); crosshair(dt, events);
  ego.track(sim.mode === 'ai' ? AI.intent.target : null);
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
