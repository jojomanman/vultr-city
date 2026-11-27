/* The page: game loop, human input, HUD, and the loop that lets the model play.
   One gamepad (sim.pad) is the only way to play. A human writes it from the keyboard. For the AI two brains
   write it: the model states an intent about every 1.5 s (goal, motive, where the stick points, speed, one
   button), and pilot.js turns that intent into stick, pedal and button values 60 times a second. Nothing
   plans a route or locks an aim for the model: a wrong heading drives into a wall. */
import RAPIER from './vendor/rapier.es.js';
import { createSim, NODES, EDGES, ROAD_HW, RAIL_Z, PLACES } from './sim.js';
import { createGfx } from './gfx.js';
import { pilot, idle } from './pilot.js';

const $ = id => document.getElementById(id), DT = 1 / 60, DECIDE_EVERY = 1500, params = new URLSearchParams(location.search);
await RAPIER.init();
const sim = await createSim(RAPIER), canvas = $('game'), gfx = await createGfx(canvas, sim);
const session = Math.random().toString(36).slice(2, 12);
const REST = { stick: null, speed: 'walk', press: null };
const AI = { model: null, inflight: false, lastCall: -1e9, lat: [], ttft: [], log: [], goal: '', motive: '', why: '', intent: REST, mem: {}, errors: 0, err: '', calls: 0, scripted: false };
window.CITY = { sim, gfx, AI };   // the browser test on crib-pc reads state through this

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
  const url = view.toDataURL('image/jpeg', 0.62);
  $('seen').src = url;
  return url.split(',')[1];
}

// ---- the model plays ----
/* Used only when the model cannot be reached (cap hit, network): keeps the city alive and says so in the panel.
   It points the stick straight at things, so it bumps into buildings a lot. */
function scripted() {
  const s = sim.describe(), car = s.cars.find(c => c.state !== 'wrecked'), ped = s.people.find(p => p.state === 'walking');
  const base = { motive: 'none: the model is offline', why: 'scripted fallback' };
  if (s.car && s.car.stolen) return { ...base, goal: 'Sell this car at the chop shop', stick: 'chop_shop', speed: 40, press: null };
  if (ped && ped.dist < 12 && s.t % 40 < 12) return { ...base, goal: 'Pick a fight', stick: ped.id, speed: 'run', press: 'punch' };
  return car ? { ...base, goal: `Steal the ${car.color} ${car.type}`, stick: car.id, speed: 'run', press: 'enter_exit' } : { ...base, goal: 'Look around', stick: 'pier', speed: 'walk', press: null };
}
const speedText = d => typeof d.speed === 'number' ? Math.round(d.speed) + ' km/h' : d.speed;
function apply(d, ms) {
  AI.intent = d; AI.goal = d.goal || ''; AI.motive = d.motive || ''; AI.why = d.why || '';
  AI.log.unshift(`${String(Math.round(sim.time)).padStart(4)} s  ${ms ? String(ms).padStart(5) + ' ms' : ' script '}  ${d.stick || 'stick centred'} · ${speedText(d)}${d.press ? ' · ' + d.press : ''}`);
  AI.log.length = Math.min(AI.log.length, 5);
}
async function decide(now) {
  AI.inflight = true; AI.lastCall = now;
  const frame = frameJpeg(), t0 = performance.now();
  try {
    const r = await fetch('api/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session, model: AI.model, frame, state: sim.describe() }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.detail || r.status);
    const ms = Math.round(performance.now() - t0);
    AI.model = j.model; AI.calls++; AI.errors = 0; AI.err = ''; AI.scripted = false;
    AI.lat.push(ms); AI.ttft.push(j.ttft_ms); if (AI.lat.length > 60) { AI.lat.shift(); AI.ttft.shift(); }
    if (sim.mode === 'ai') apply(j.intent, ms);
  } catch (e) {
    AI.errors++; AI.err = String(e.message || e).slice(0, 90);
    if (AI.errors >= 3 && sim.mode === 'ai') { AI.scripted = true; apply(scripted(), 0); }
  }
  AI.inflight = false;
}

// ---- a human plays: the same pad, written from the keyboard ----
const keys = new Set(), pad = sim.pad, wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
addEventListener('keydown', e => {
  if (e.target.tagName === 'SELECT') return;
  keys.add(e.code);
  if (e.code === 'Space') e.preventDefault();
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
canvas.addEventListener('pointermove', e => { if (e.buttons) gfx.orbit(e.movementX * 0.006); });
function input() {
  const k = c => keys.has(c) ? 1 : 0, fw = k('KeyW') - k('KeyS'), rt = k('KeyD') - k('KeyA'), h = gfx.heading;
  pad.mx = Math.sin(h) * fw - Math.cos(h) * rt; pad.mz = Math.cos(h) * fw + Math.sin(h) * rt;   // camera-relative; screen right is -x at heading 0
  pad.run = !!(k('ShiftLeft') || k('ShiftRight'));
  pad.steer = rt; pad.throttle = fw; pad.brake = 0; pad.handbrake = pad.jump = !!k('Space');   // Space: handbrake in a car, jump on foot
  pad.enter = !!k('KeyF'); pad.punch = !!k('KeyJ'); pad.kick = !!k('KeyK'); pad.shoot = !!k('KeyL'); pad.swap = !!k('KeyQ'); pad.throw = !!k('KeyG');
  pad.look = Math.max(-1, Math.min(1, wrap(h - sim.player.aim) * 6));   // the gun follows the camera you drag
}
$('mode').onclick = () => {
  sim.mode = sim.mode === 'ai' ? 'human' : 'ai'; AI.intent = REST; Object.assign(pad, idle());
  $('mode').textContent = sim.mode === 'ai' ? 'Play yourself' : 'Let the model play';
  $('keys').style.display = sim.mode === 'human' ? 'block' : 'none'; $('ai').style.opacity = sim.mode === 'human' ? 0.45 : 1;
};
$('quality').onchange = e => { gfx.setQuality(e.target.value); autoQ = false; };
$('model').onchange = e => { AI.model = e.target.value; AI.lat = []; AI.ttft = []; };
addEventListener('resize', () => gfx.resize());
fetch('api/models').then(r => r.json()).then(j => { $('model').innerHTML = j.models.map(m => `<option${m === j.default ? ' selected' : ''}>${m}</option>`).join(''); AI.model = AI.model || j.default; }).catch(() => {});

// ---- HUD ----
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])), med = a => a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0;
/* The pad as text: proof on screen that the AI plays through sticks, pedals and buttons only. */
function padText() {
  const n = v => (v < 0 ? '−' : '') + Math.abs(v).toFixed(1), held = ['punch', 'kick', 'jump', 'shoot', 'throw', 'enter', 'swap', 'handbrake'].filter(b => pad[b]).join(' ');
  if (sim.player.state === 'driving') return `throttle ${n(pad.throttle)}  brake ${n(pad.brake)}  steer ${n(pad.steer)}  ${held}`;
  return `stick ${n(pad.mx)},${n(pad.mz)}${pad.run ? ' run' : ''}  aim ${n(pad.look)}  ${held}`;
}
function hud() {
  const P = sim.player, s = sim.stats, d = AI.intent;
  $('cash').textContent = '$' + sim.cash.toLocaleString('en-US');
  $('hp').firstElementChild.style.width = Math.max(0, P.hp) + '%';
  $('speed').innerHTML = P.state === 'driving' ? `${Math.round(Math.abs(P.car.speed) * 3.6)} <small>km/h · ${esc(P.car.color)} ${P.car.type}${P.car.damage > 0.05 ? ` · damage ${Math.round(P.car.damage * 100)} %` : ''}</small>` : '';
  $('tally').innerHTML = `<b>${s.stolen}</b> stolen · <b>${s.delivered}</b> sold · <b>${s.kos}</b> knockouts · <b>${s.booms}</b> explosions · <b>${P.grenades}</b> grenades`;
  $('who').textContent = AI.scripted ? 'A script' : (AI.model || 'The model').replace(/-\d{4}$/, '');
  $('lat').innerHTML = AI.scripted ? `<span class="bad">model not reachable (${esc(AI.err)}), scripted fallback is playing</span>`
    : AI.lat.length ? `decision <b>${AI.lat.at(-1)} ms</b> · median <b>${med(AI.lat)} ms</b> · first token <b>${med(AI.ttft)} ms</b> · ${AI.calls} calls` : AI.err ? `<span class="bad">${esc(AI.err)}</span>` : 'waiting for the first decision';
  $('goal').textContent = AI.goal; $('motive').textContent = AI.motive;
  $('act').textContent = d === REST ? '' : `stick ${d.stick || 'centred'} · ${speedText(d)}${d.press ? ' · press ' + d.press : ''}`;
  $('why').textContent = AI.why;
  $('pad').textContent = padText();
  $('log').innerHTML = AI.log.map(l => `<li>${esc(l)}</li>`).join('');
  $('feed').innerHTML = sim.feed.slice(-5).reverse().map(f => `<li>${esc(f.text)}</li>`).join('');
}

// ---- loop ----
let last = performance.now(), acc = 0, frames = 0, fpsAt = last, slow = 0, autoQ = !params.get('q'), hudAt = 0;
if (params.get('q')) { gfx.setQuality(params.get('q')); $('quality').value = params.get('q'); }
if (params.get('human')) $('mode').click();
$('load').remove();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000), events = []; last = now;
  if (sim.mode === 'human') input();
  acc += dt;
  for (let n = 0; acc >= DT && n < 4; n++, acc -= DT) {
    if (sim.mode === 'ai') Object.assign(pad, pilot(sim.sense(AI.intent.stick), AI.intent, AI.mem));
    sim.step(); events.push(...sim.events);
  }
  if (acc > DT * 4) acc = 0;
  sim.events.splice(0, Infinity, ...events);   // every step's events reach the effects, not only the last step's
  gfx.render(dt);
  if (sim.mode === 'ai' && !AI.inflight && !document.hidden && now - AI.lastCall > DECIDE_EVERY) decide(now);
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
