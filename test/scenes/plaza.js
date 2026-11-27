// Stills of the plaza life after 70 s of play: sitters on the fountain benches, the noodle-bar line, a heavy walker.
module.exports = async (page, { shot, wait, sample }) => {
  await wait(70);
  const cam = async (name, f) => { await page.evaluate(f); await wait(0.6); await shot(name); };
  await cam('plaza-benches', () => CITY.gfx.photo([42, 3.2, -16], [42, 0.6, 0], 50));
  await cam('plaza-bench-close', () => { const b = CITY.sim.benches.find(b => b.by) || CITY.sim.benches[0], s = Math.sin(b.h), k = Math.cos(b.h); CITY.gfx.photo([b.x + s * 3.2 + k * 1.4, 1.4, b.z + k * 3.2 - s * 1.4], [b.x, 0.7, b.z], 40); });
  await cam('noodle-queue', () => CITY.gfx.photo([4, 2.2, 13], [10.6, 1, 4], 45));
  await cam('heavy', () => { const p = CITY.sim.peds.find(p => p.heavy && p.state !== 'driving'), s = Math.sin(p.h), k = Math.cos(p.h); CITY.gfx.photo([p.x + s * 3.4 + k * 1.2, 1.5, p.z + k * 3.4 - s * 1.2], [p.x, 1, p.z], 40); });
  await page.evaluate(() => console.log(JSON.stringify({ sit: CITY.sim.peds.filter(p => p.state === 'sit').length, queue: CITY.sim.queue.length, jog: CITY.sim.peds.filter(p => p.state === 'jog').length, heavy: CITY.sim.peds.filter(p => p.heavy).length })));
  await sample('plaza');
};
