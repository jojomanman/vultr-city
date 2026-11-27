/* The fast half of the AI player: turns the model's 1.5 s intent into gamepad inputs 60 times a second.
   Why it exists: a model that answers in a second cannot hold a steering wheel or time a punch.
   The rule (Jonas 15:47: "totally unacceptable to have autodrive ... it must be in native controls"): no map,
   no route, no aim lock. It sees only sim.sense(): bearing and distance of the one thing the model named, three
   wall rays, what is in the lane ahead, own speed, the reach of the gun in hand. It writes only the pad a human writes. Which way to go at
   every corner is the model's call. GAINS are the numbers to tune. */
const DT = 1 / 60, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
export const GAINS = { steer: 1.5, damp: 0.12, speed: 0.6, brake: 0.3, wall: 1.5, look: 6 };
export const idle = () => ({ mx: 0, mz: 0, run: false, punch: false, kick: false, jump: false, enter: false, swap: false, shoot: false, throw: false, look: 0, steer: 0, throttle: 0, brake: 0, handbrake: false });

/* intent = { stick: id | compass point | null, speed: km/h in a car, 'walk' | 'run' on foot, press: button | null } */
export function pilot(s, intent, mem, G = GAINS) {
  const pad = idle(), press = intent.press, err = s.want === null ? null : wrap(s.want - s.h);
  const once = () => mem.pressed !== intent && (mem.pressed = intent, true);   // one press per decision: a held enter would get in and straight out again
  if (press === 'swap') pad.swap = once();
  if (s.driving) {
    if (press === 'enter_exit' && s.kind !== 'own') { pad.brake = 1; pad.enter = Math.abs(s.speed) < 2.5 && once(); return pad; }
    pad.handbrake = press === 'handbrake';
    if (err === null || (s.kind === 'place' && s.dist < 7)) { pad.brake = 1; return pad; }
    if (mem.rev > 0) { mem.rev -= DT; pad.throttle = -0.8; pad.steer = Math.sign(err || 1) * 0.9; return pad; }   // backing out of a wall, nose swinging towards the goal
    let want = clamp(Number.isFinite(+intent.speed) ? +intent.speed : 50, 0, 140) / 3.6;
    want *= 1 - Math.min(0.75, Math.abs(err) / 1.2);
    want = Math.min(want, Math.max(2, (s.rays[1] - 4) * 0.9));
    if (s.kind === 'place') want = Math.min(want, 2 + s.dist * 0.5);
    if (s.ahead && s.kind !== 'car' && s.kind !== 'ped') want = Math.min(want, Math.max(0, s.ahead.speed + (s.ahead.dist - 4) * 0.7));   // steering at a car or person means hitting it
    mem.still = want > 1.5 && Math.abs(s.speed) < 0.5 ? (mem.still || 0) + DT : 0;
    if (mem.still > 1.2) { mem.still = 0; mem.rev = 1.5; }
    const dv = want - s.speed, turn = wrap(err - (mem.err ?? err)) / DT;
    mem.err = err;
    pad.steer = clamp(-(err * G.steer + turn * G.damp) + G.wall * (1 / Math.max(2, s.rays[0]) - 1 / Math.max(2, s.rays[2])), -1, 1);
    pad.throttle = dv > 0 ? Math.min(1, dv * G.speed) : 0;
    pad.brake = dv < -0.8 ? Math.min(1, -dv * G.brake) : 0;
    return pad;
  }
  if (press === 'shoot' || press === 'throw') {   // aim stick chases the bearing; the trigger goes when the sights are on
    const off = err === null ? 0 : wrap(s.want - s.aim), far = press === 'shoot' && s.dist !== null && s.dist > s.reach - 2;
    pad.look = clamp(off * G.look, -1, 1);
    if (far) { pad.mx = Math.sin(s.want); pad.mz = Math.cos(s.want); pad.run = true; }   // a bullet stops at the gun's reach: close in first, as stick + punch does
    if (press === 'shoot') pad.shoot = !far && Math.abs(off) < 0.03; else pad.throw = Math.abs(off) < 0.08 && once();
    return pad;
  }
  if (err !== null) {
    const stop = { ped: 1.0, car: 0.8, place: 1.5, barrel: 1.5 }[s.kind] ?? -1;
    if (s.rays[1] < 1.4 && !(mem.slide > 0)) { mem.slide = 1.2; mem.side = s.rays[0] > s.rays[2] ? 1 : -1; }   // a wall in the face: go along it for a moment
    mem.slide -= DT;
    const h = s.want + (mem.slide > 0 ? mem.side * 1.3 : 0), k = s.dist !== null && s.dist < stop ? 0.1 : 1;
    pad.mx = Math.sin(h) * k; pad.mz = Math.cos(h) * k; pad.run = intent.speed !== 'walk';
  }
  const inReach = s.kind === 'ped' && s.dist < 1.35 && Math.abs(err) < 0.7;
  if (press === 'punch' || press === 'kick') pad[press] = s.kind !== 'ped' || inReach;
  if (press === 'jump') pad.jump = once();
  mem.cd = (mem.cd || 0) - DT;
  if (press === 'enter_exit' && mem.cd <= 0 && (s.kind !== 'car' || s.dist < 3.5)) { pad.enter = true; mem.cd = 0.8; }
  return pad;
}
