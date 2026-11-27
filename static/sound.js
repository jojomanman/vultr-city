/* The city's sound: honks, sirens, crashes, gunshots, explosions and footsteps, placed in 3D round the camera.
   Why synthesised (Web Audio oscillators and noise) and not recordings: nothing to download or license, and each
   sound can follow the event's own numbers (crash severity, a long or short honk). Sounds come only from sim events
   and from what the page already draws (people moving, an ambulance with its siren on), so the shared city's mirror
   needs nothing new on the wire beyond the honk and siren events. Volume and mute live in localStorage.
   The car you drive is not placed: its engine (two detuned saws through a low-pass that opens with the throttle, revs
   through four gears) and the tyre squeal of skidding cars play straight to the ears. */
const NEAR = 6, FAR = 140, STEP_RANGE = 22, MAX_STEPPERS = 8;

export function createSound(sim) {
  let ctx = null, master = null, noise = null, car = null;
  const vol = { level: +(localStorage.cityVolume ?? 0.7), muted: localStorage.cityMuted === '1' };
  const level = () => (vol.muted ? 0 : vol.level);

  /* Browsers only allow audio after a gesture: the first key, click or touch builds the graph. */
  const start = () => {
    if (ctx) return ctx.state === 'suspended' && ctx.resume();
    ctx = new AudioContext(); master = ctx.createGain(); master.gain.value = level(); master.connect(ctx.destination);
    noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const lp = ctx.createBiquadFilter(), eg = ctx.createGain(), bp = ctx.createBiquadFilter(), sg = ctx.createGain(), n = ctx.createBufferSource();
    lp.type = 'lowpass'; eg.gain.value = 0; lp.connect(eg).connect(master);
    bp.type = 'bandpass'; bp.Q.value = 9; bp.frequency.value = 1100; sg.gain.value = 0; n.buffer = noise; n.loop = true; n.connect(bp).connect(sg).connect(master); n.start();
    car = { lp, eg, bp, sg, saws: [1, 0.5].map(k => { const o = ctx.createOscillator(); o.type = 'sawtooth'; o.k = k; o.connect(lp); o.start(); return o; }) };
  };
  for (const e of ['keydown', 'pointerdown', 'touchstart']) addEventListener(e, start, { passive: true });

  const at = (x, y, z) => {
    const p = ctx.createPanner();
    Object.assign(p, { panningModel: 'equalpower', distanceModel: 'inverse', refDistance: NEAR, maxDistance: FAR, rolloffFactor: 1.2 });
    p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; p.connect(master);
    return p;
  };
  /* An envelope over `secs`: attack, then an exponential fall to silence. */
  const env = (out, peak, secs, attack = 0.005) => {
    const g = ctx.createGain(), t = ctx.currentTime;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + secs);
    g.connect(out); return g;
  };
  const burst = (out, secs, type, freq, q = 0.7, sweepTo = 0) => {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), t = ctx.currentTime;
    s.buffer = noise; s.loop = true; f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + secs);
    s.connect(f).connect(out); s.start(t, Math.random()); s.stop(t + secs + 0.05);
  };
  const tone = (out, secs, type, f0, f1 = f0) => {
    const o = ctx.createOscillator(), t = ctx.currentTime;
    o.type = type; o.frequency.setValueAtTime(f0, t); if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + secs);
    o.connect(out); o.start(t); o.stop(t + secs + 0.05);
  };

  const play = {
    bark(e) { const p = at(e.x, 0.5, e.z), f = 380 + Math.random() * 160; tone(env(p, 0.5, 0.14, 0.01), 0.14, 'sawtooth', f, f * 0.55); burst(env(p, 0.35, 0.12, 0.01), 0.12, 'bandpass', 900, 1.5, 500); },   // a dog: a short falling yap through the throat's noise
    bell(e) { const p = at(e.x, 1, e.z); for (const d of [0, 0.16]) setTimeout(() => ctx && tone(env(p, 0.25, 0.5), 0.5, 'sine', 3150), d * 1000); },   // a bicycle bell: two rings
    shot(e) { const p = at(e.fx, e.fy, e.fz); burst(env(p, 1.4, 0.18), 0.18, 'bandpass', 1800, 0.6, 300); tone(env(p, 0.8, 0.09), 0.09, 'sine', 160, 50); },
    boom(e) { const p = at(e.x, e.y ?? 1, e.z); burst(env(p, 2.2, 2.2, 0.01), 2.2, 'lowpass', 900, 0.5, 60); tone(env(p, 1.6, 0.9), 0.9, 'sine', 70, 28); },
    impact(e) {
      if (e.sev < 1.2) return;
      const p = at(e.x, e.y, e.z), k = Math.min(1, e.sev / 8);
      burst(env(p, 0.3 + k * 1.4, 0.25 + k * 0.5), 0.25 + k * 0.5, 'lowpass', 2200, 0.8, 300);
      if (e.sev > 3) for (const f of [310, 470, 820]) tone(env(p, 0.12 * k, 0.4 + Math.random() * 0.3), 0.6, 'triangle', f * (0.9 + Math.random() * 0.2));   // panels and glass ring
    },
    honk(e) {
      const p = at(e.x, 1, e.z), secs = e.long ? 0.9 : 0.35, f = ctx.createBiquadFilter();
      f.type = 'lowpass'; f.frequency.value = 1900; f.connect(env(p, 0.5, secs, 0.02));
      for (const hz of [392, 494]) tone(f, secs, 'sawtooth', hz);   // two-tone car horn, a major third apart
    },
    bail(e) { play.impact({ ...e, y: 0.5, sev: Math.min(4, e.speed * 0.3) }); },
  };

  /* Continuous sounds that follow a moving thing: the siren of a car that has it on. */
  const sirens = new Map();
  function siren(c, on) {
    let s = sirens.get(c);
    if (on && !s) {
      const p = at(c.x, 1.5, c.z), g = ctx.createGain(), o = ctx.createOscillator(), lfo = ctx.createOscillator(), depth = ctx.createGain();
      o.type = 'square'; o.frequency.value = 950; lfo.frequency.value = 0.35; depth.gain.value = 300;   // the wail: 650-1250 Hz, one sweep in 3 s
      lfo.connect(depth).connect(o.frequency); g.gain.value = 0.07; o.connect(g).connect(p); o.start(); lfo.start();
      sirens.set(c, s = { p, stop: () => { o.stop(); lfo.stop(); p.disconnect(); } });
    } else if (!on && s) { s.stop(); sirens.delete(c); }
    if (s) { s.p.positionX.value = c.x; s.p.positionZ.value = c.z; }
  }

  /* Footsteps from how far each nearby person moved since the last frame: no new data needed from the server. */
  const feet = new Map();
  let fwd = null;
  function steps(dt, cam) {
    const near = [...sim.peds, ...sim.players].filter(p => p.state !== 'driving' && Math.hypot(p.x - cam.x, p.z - cam.z) < STEP_RANGE)
      .sort((a, b) => Math.hypot(a.x - cam.x, a.z - cam.z) - Math.hypot(b.x - cam.x, b.z - cam.z)).slice(0, MAX_STEPPERS);
    for (const p of near) {
      const f = feet.get(p) || { x: p.x, z: p.z, phase: Math.random() }, v = Math.hypot(p.x - f.x, p.z - f.z) / Math.max(dt, 1e-3);
      f.x = p.x; f.z = p.z; feet.set(p, f);
      if (v < 0.6 || v > 12) continue;   // standing, or a jump from a snapshot correction
      f.phase += dt * (v > 3.5 ? 3.2 : 1.9);   // steps a second: running, walking
      if (f.phase < 1) continue;
      f.phase -= 1;
      const g = env(at(p.x, 0.1, p.z), v > 3.5 ? 0.22 : 0.12, 0.07, 0.002);
      burst(g, 0.07, 'bandpass', 700 + Math.random() * 500, 1.2);
    }
  }

  function engine(t) {
    const P = sim.player, c = P && P.state === 'driving' ? P.car : null;
    if (c) {
      const v = Math.abs(c.speed), gear = Math.min(3, Math.floor(v / (c.T.top / 4))), rev = (v - gear * c.T.top / 4) / (c.T.top / 4);
      const base = c.T.mass > 2500 ? 38 : c.T.force > 9000 ? 62 : 50, hz = base * (1 + 0.25 * gear) * (1 + 1.4 * rev), load = Math.max(0, sim.pad ? sim.pad.throttle : c.throttle);   // the wire carries no throttle: the local pad is this car
      for (const o of car.saws) o.frequency.setTargetAtTime(hz * o.k, t, 0.05);
      car.lp.frequency.setTargetAtTime(300 + 1700 * load + 8 * hz, t, 0.08);
      car.eg.gain.setTargetAtTime(c.damage >= 1 ? 0 : 0.1 + 0.12 * load, t, 0.1);
    } else car.eg.gain.setTargetAtTime(0, t, 0.2);
    const skid = sim.cars.reduce((m, o) => Math.max(m, o.skid * Math.min(1, 15 / (5 + (P ? Math.hypot(o.x - P.x, o.z - P.z) : 30)))), 0);
    car.sg.gain.setTargetAtTime(skid > 0.2 ? 0.25 * skid : 0, t, 0.06);
    car.bp.frequency.setTargetAtTime(950 + 300 * skid, t, 0.1);
  }

  return {
    get volume() { return vol.level; }, get muted() { return vol.muted; }, get state() { return ctx ? ctx.state : 'waiting for a key or tap'; },
    get sirens() { return sirens.size; },
    set volume(v) { vol.level = v; localStorage.cityVolume = v; if (master) master.gain.value = level(); },
    set muted(m) { vol.muted = m; localStorage.cityMuted = m ? '1' : '0'; if (master) master.gain.value = level(); },
    /* Once a frame, after the effects: this frame's events, the camera as the listener. */
    update(dt, camera) {
      if (!ctx || ctx.state !== 'running' || !level()) return;
      const L = ctx.listener, f = camera.getWorldDirection(fwd ||= camera.position.clone()), t = ctx.currentTime;
      L.positionX.setValueAtTime(camera.position.x, t); L.positionY.setValueAtTime(camera.position.y, t); L.positionZ.setValueAtTime(camera.position.z, t);
      L.forwardX.setValueAtTime(f.x, t); L.forwardY.setValueAtTime(f.y, t); L.forwardZ.setValueAtTime(f.z, t);
      for (const e of sim.events) play[e.type]?.(e);
      for (const c of sim.cars) if (c.siren || sirens.has(c)) siren(c, c.siren && c.damage < 1);
      steps(dt, camera.position);
      engine(t);
    },
  };
}
