// The AI plays 90 s with the ego map, the text state and the 5-bar controller (branch p-ai): every 10 s the
// counters that the before/after compares (steps done/failed, stuck seconds, loops, decisions/s) and the line the
// controller got; stills at 30 and 90 s, the frame the decider saw at the end.
module.exports = async (page, { shot, wait, log }) => {
  for (let i = 1; i <= 9; i++) {
    await wait(10);
    log(await page.evaluate(() => { const { AI, ego, sim } = window.CITY, c = AI.ctl;
      return { t: Math.round(sim.time), done: AI.done, failed: AI.lost, replans: AI.replans, stuck_s: Math.round(ego.stuckTotal), loops: ego.loops,
        per_s: c.stamps.length / 10, by: c.by, err: c.err || AI.err, step: AI.plan && AI.plan.steps[AI.active], target: AI.intent.target, line: c.line, cash: sim.cash, stats: sim.stats }; }));
    if (i === 3 || i === 9) await shot('pai-' + i * 10);
  }
};
