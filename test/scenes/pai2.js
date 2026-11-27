// The AI plays 90 s (branch p-ai2: options in the controller line, the human blend): every 10 s the counters the
// before/after compares; at 45 s a human holds W for 1.5 s while the model plays (HUD 'who' and the pad must show it).
module.exports = async (page, { shot, wait, log }) => {
  const read = () => page.evaluate(() => { const { AI, ego, sim } = window.CITY, c = AI.ctl;
    return { t: Math.round(sim.time), done: AI.done, failed: AI.lost, replans: AI.replans, stuck_s: Math.round(ego.stuckTotal), loops: ego.loops,
      per_s: c.stamps.length / 10, by: c.by, err: c.err || AI.err, step: AI.plan && AI.plan.steps[AI.active], target: AI.intent.target, line: c.line, raw: c.inputs && c.inputs.raw,
      who: document.getElementById('who').textContent, pad: [sim.pad.mx, sim.pad.mz].map(v => +v.toFixed(2)), stats: sim.stats }; });
  for (let i = 1; i <= 9; i++) {
    if (i === 5) { await wait(5); await page.keyboard.down('KeyW'); await wait(0.7); log({ blend: await read() }); await wait(0.8); await page.keyboard.up('KeyW'); await wait(4.5); }
    else await wait(10);
    log(await read());
    if (i === 3 || i === 9) await shot('pai2-' + i * 10);
  }
};
