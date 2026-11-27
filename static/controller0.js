/* The built-in 60 Hz driving controller (v0).
   Three users, hence one self-contained function: traffic and the default autopilot import it,
   and the server hands this exact text to the model as the code to improve (api/controller). */
export function control(s, plan, mem) {
  if (mem.rev > 0) {
    mem.rev -= 1 / 60;
    return { steer: -Math.sign(s.headingErr || 1) * 0.9, throttle: -0.8, brake: 0 };
  }
  if (s.stuck > 1.2) mem.rev = 1.5;
  const cornering = s.turn !== 'straight' && s.turnIn < 40;
  let want = Math.min(plan.speed / 3.6, cornering ? 6.5 + s.turnIn * 0.3 : 99);
  want *= 1 - Math.min(0.6, Math.abs(s.headingErr) / 80);
  if (s.ahead) want = Math.min(want, Math.max(0, s.ahead.speed + (s.ahead.dist - 4) * 0.7));
  const dv = want - s.speed;
  return {
    steer: Math.max(-1, Math.min(1, s.headingErr / 26)),
    throttle: dv > 0 ? Math.min(1, dv * 0.6) : 0,
    brake: dv < -0.8 ? Math.min(1, -dv * 0.3) : 0,
  };
}
