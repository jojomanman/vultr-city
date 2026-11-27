// Round p-ai4 (Jonas "Make the planner better. So it actually stick to tasks better and doesnt spin in a circles"), AI4=free|drive:
// free = the full AI for 90 s, every step that ends is logged with why (verdict text, target kind, how fast the target moved,
// distance, the state line's last field), so failures can be sorted into overshoot / wrong target / too far for melee / car
// crash / stuck. drive = fixed plan "steal car1, drive it to the noodle_bar" (no planner; about 200 m by the streets):
// reached or not, metres driven, crashes (damage jumps).
module.exports = async (page, { wait, log }) => {
  const mode = process.env.AI4 || 'free';
  await page.waitForFunction(() => window.CITY && window.CITY.sim.player);
  const read = () => page.evaluate(() => { const { AI, ego, sim } = window.CITY, P = sim.player, o = P.state === 'driving' ? P.car : P, g = ego.target;
    return { t: +sim.time.toFixed(1), x: o.x, z: o.z, state: P.state, done: AI.done, lost: AI.lost, stat: (AI.stat || []).join(','), plan: AI.plan && AI.plan.steps, active: AI.active,
      failed: AI.failed, gaveUp: AI.gaveUp && AI.gaveUp.at, key: g && g.key, kind: g && g.kind, gx: g && g.x, gz: g && g.z, dist: ego.dist, stuck: Math.round(ego.stuckTotal), loops: ego.loops,
      damage: P.car ? P.car.damage : null, car: P.car && P.car.id, line: AI.ctl.line, raw: AI.ctl.inputs && AI.ctl.inputs.raw, per_s: AI.ctl.stamps.length / 10, err: AI.ctl.err || AI.err }; });
  const want = r => r.line ? r.line.split(' | ').pop() : '';
  if (await page.evaluate(() => window.CITY.sim.mode !== 'ai')) await page.click('#mode');   // ?solo=1 may already start with the model on
  if (mode === 'drive') {
    await wait(3);   // let the first plan land, then replace it
    await page.evaluate(() => { const { AI } = window.CITY, steps = ['steal car1', 'drive car1 to the noodle_bar'];
      AI.plan = { goal: 'test', motive: 'test', steps }; AI.stat = steps.map(() => 'todo'); AI.active = 0; AI.lastPlan = AI.lastDecide = 1e15; AI.stepAt = performance.now();
      AI.intent = { intent: steps[0], target: 'car1', verdict: 'doing', why: 'test' }; });
  }
  const t0 = await read();
  let driving = false, prev = t0, last = t0, steps = [], hits = 0, metres = 0, reached = null, stepAt = t0.t, start = { x: t0.x, z: t0.z };
  for (let s = 0; s < 180; s++) {
    await wait(0.5);
    const r = await read();
    if (mode === 'drive') {
      if (r.state === 'driving' && prev.state === 'driving') metres += Math.hypot(r.x - prev.x, r.z - prev.z);
      if (r.damage !== null && prev.damage !== null && r.car === prev.car && r.damage > prev.damage + 0.005) { hits++; log({ crash: r.damage.toFixed(2), line: r.line }); }
      if (r.state === 'driving' && !driving) { driving = true; log({ drive_from: [Math.round(r.x), Math.round(r.z)] });   // the game may already have ticked the steal off
        await page.evaluate(() => { const { AI } = window.CITY; if (AI.active === 0) { AI.stat[0] = 'done'; AI.active = 1; AI.done++; }
          AI.lastDecide = 1e15; AI.intent = { intent: 'drive car1 to the noodle_bar', target: 'noodle_bar', verdict: 'doing', why: 'test' }; }); }
      if (reached === null && r.state === 'driving' && r.kind === 'place' && Math.hypot(r.gx - r.x, r.gz - r.z) < 8) reached = r.t - t0.t;
    }
    if (r.done !== prev.done || r.lost !== prev.lost) {   // a step ended: what it was and the state round it
      const tv = prev.gx !== null && r.gx !== null && prev.key === r.key ? Math.hypot(r.gx - prev.gx, r.gz - prev.gz) / 0.5 : null;
      steps.push({ t: r.t, after_s: +(r.t - stepAt).toFixed(1), step: prev.plan && prev.plan[prev.active], end: r.done !== prev.done ? 'done' : r.gaveUp !== prev.gaveUp ? 'gave up' : 'failed',
        why: r.failed, key: prev.key, kind: prev.kind, target_v: tv && +tv.toFixed(1), dist: prev.dist && +prev.dist.toFixed(1), want: want(prev), state: prev.state, line: prev.line });
      log(steps[steps.length - 1]); stepAt = r.t;
    }
    if (s % 20 === 19) log({ t: r.t, state: r.state, done: r.done, lost: r.lost, stuck: r.stuck, loops: r.loops, per_s: r.per_s, err: r.err, step: r.plan && r.plan[r.active], raw: r.raw, line: r.line });
    prev = last = r;
    if (mode === 'drive' && reached !== null) break;
  }
  log({ result: mode, secs: +(last.t - t0.t).toFixed(0), done: last.done, lost: last.lost, stuck_s: last.stuck, loops: last.loops,
    ...(mode === 'drive' ? { reached_s: reached, driven_m: Math.round(metres), crashes: hits, damage: last.damage, from_start_m: Math.round(Math.hypot(last.x - start.x, last.z - start.z)) } : {}) });
};
