/* Sound for the car you drive and the crashes round you: engine, tyre squeal, crunch. Synthesized with WebAudio
   (noise and oscillators through filters) rather than recorded clips, so there are no assets to license or load and
   every sound follows the sim's numbers (revs from speed, squeal from skid, crunch from impact severity, quieter
   with distance). Browsers start audio only after a user gesture, so it wakes on the first key, click or touch. */
export function createSound(sim) {
  const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Ctx) return () => {};
  const ac = new Ctx(), out = ac.createGain();
  out.gain.value = 0.5; out.connect(ac.destination);
  const wake = () => ac.state === 'suspended' && ac.resume();
  for (const e of ['keydown', 'pointerdown', 'touchstart']) addEventListener(e, wake, { passive: true });

  const noise = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate), nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  const loopNoise = () => { const n = ac.createBufferSource(); n.buffer = noise; n.loop = true; n.start(); return n; };

  // engine: two detuned saws an octave apart through a low-pass that opens with the throttle
  const engGain = ac.createGain(), engLp = ac.createBiquadFilter(), saws = [1, 0.5].map(k => { const o = ac.createOscillator(); o.type = 'sawtooth'; o.k = k; o.connect(engLp); o.start(); return o; });
  engLp.type = 'lowpass'; engLp.connect(engGain); engGain.gain.value = 0; engGain.connect(out);
  // tyres: noise through a narrow band-pass around 1.1 kHz
  const sqGain = ac.createGain(), sqBp = ac.createBiquadFilter();
  sqBp.type = 'bandpass'; sqBp.Q.value = 9; sqBp.frequency.value = 1100; loopNoise().connect(sqBp); sqBp.connect(sqGain); sqGain.gain.value = 0; sqGain.connect(out);

  function crunch(sev, dist) {   // a low thump, a noise burst and a few ringing metal partials, all scaled by the blow
    const t = ac.currentTime, v = Math.min(1, sev / 8) * Math.min(1, 12 / (6 + dist));
    if (v < 0.02) return;
    const g = ac.createGain(), lp = ac.createBiquadFilter(), n = ac.createBufferSource();
    n.buffer = noise; n.playbackRate.value = 0.6 + Math.random() * 0.4; lp.type = 'lowpass'; lp.frequency.value = 900 + sev * 250;
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.25 + sev * 0.04);
    n.connect(lp); lp.connect(g); g.connect(out); n.start(t, Math.random()); n.stop(t + 0.8);
    for (const f of [60, 230 + Math.random() * 80, 610 + Math.random() * 200, 1450 + Math.random() * 300]) {
      const o = ac.createOscillator(), og = ac.createGain();
      o.type = f < 100 ? 'sine' : 'square'; o.frequency.setValueAtTime(f, t); if (f < 100) o.frequency.exponentialRampToValueAtTime(30, t + 0.3);
      og.gain.setValueAtTime(v * (f < 100 ? 0.9 : 0.07), t); og.gain.exponentialRampToValueAtTime(0.001, t + (f < 100 ? 0.35 : 0.15 + Math.random() * 0.3));
      o.connect(og); og.connect(out); o.start(t); o.stop(t + 0.7);
    }
  }

  return () => {
    if (ac.state !== 'running') return;
    const P = sim.player, c = P && P.state === 'driving' ? P.car : null, t = ac.currentTime;
    const dist = e => P ? Math.hypot(e.x - P.x, e.z - P.z) : 30;
    for (const e of sim.events) {
      if (e.type === 'impact') crunch(e.sev, dist(e));
      else if (e.type === 'boom') crunch(14, dist(e));
      else if (e.type === 'bail') crunch(Math.min(4, e.speed * 0.3), 0);
    }
    if (c) {   // revs climb through four gears with speed, the throttle adds load
      const v = Math.abs(c.speed), gear = Math.min(3, Math.floor(v / (c.T.top / 4))), rev = (v - gear * c.T.top / 4) / (c.T.top / 4);
      const base = c.T.mass > 2500 ? 38 : c.T.force > 9000 ? 62 : 50, hz = base * (1 + 0.25 * gear) * (1 + 1.4 * rev), load = Math.max(0, sim.pad ? sim.pad.throttle : c.throttle);   // the wire carries no throttle: the local pad is this car's
      for (const o of saws) o.frequency.setTargetAtTime(hz * o.k, t, 0.05);
      engLp.frequency.setTargetAtTime(300 + 1700 * load + 8 * hz, t, 0.08);
      engGain.gain.setTargetAtTime(c.damage >= 1 ? 0 : 0.1 + 0.12 * load, t, 0.1);
    } else engGain.gain.setTargetAtTime(0, t, 0.2);
    const skid = sim.cars.reduce((m, o) => Math.max(m, o.skid * Math.min(1, 15 / (5 + dist(o)))), 0);
    sqGain.gain.setTargetAtTime(skid > 0.2 ? 0.25 * skid : 0, t, 0.06);
    sqBp.frequency.setTargetAtTime(950 + 300 * skid, t, 0.1);
  };
}
