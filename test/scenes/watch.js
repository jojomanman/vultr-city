// The model plays for 150 s: one trace line every 0.5 s (position, heading, target, plan state, inputs) for test/trace.mjs, stills at 50, 100 and 150 s.
module.exports = async (page, { shot, wait, log }) => {
  for (let i = 1; i <= 300; i++) {
    await wait(0.5);
    log(await page.evaluate(() => {
      const C = window.CITY, P = C.sim.player, A = C.AI, c = P.car || P, r = v => +v.toFixed(2);
      return { trace: 1, t: r(C.sim.time), x: r(c.x), z: r(c.z), h: r(P.car ? P.car.h : P.aim ?? P.h), state: P.state, target: A.intent.target, step: A.plan ? A.plan.steps[A.active] : null,
        stat: A.stat.join(','), replans: A.replans, inputs: A.ctl.inputs, hz: A.ctl.stamps.length / 10, cash: C.sim.cash, stats: { ...C.sim.stats } };
    }));
    if (i % 100 === 0) await shot('watch-' + i / 2);
  }
};
