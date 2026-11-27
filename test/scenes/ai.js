// Does the model move the character? 30 s on the page as opened (?solo=1, or ?ai=1 in the shared city), one line every 10 s:
// what the planner and the controller answered, their errors, and how far the character got.
module.exports = async (page, { shot, wait, log }) => {
  const at = () => page.evaluate(() => { const { sim, AI, net } = CITY, P = sim.player, c = AI.ctl; return { online: !!net.sim, mode: sim.mode, x: +P.x.toFixed(1), z: +P.z.toFixed(1), state: P.state, plan_calls: AI.calls, errors: AI.errors, err: AI.err, scripted: AI.scripted, intent: AI.intent.intent, target: AI.intent.target, ctl: { sent: c.n, applied: c.applied, by: c.by, err: c.err, raw: c.inputs && c.inputs.raw } }; });
  const a = await at(); log(a);
  for (let i = 0; i < 3; i++) { await wait(10); const b = await at(); log({ ...b, moved_m: +Math.hypot(b.x - a.x, b.z - a.z).toFixed(1) }); }
  await shot('ai');
};
