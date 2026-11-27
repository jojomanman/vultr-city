// Cyclists and dog walkers in the shared city (round 8): the camera beside the first cyclist and the first dog as the
// mirror draws them; `log` gives every bike's and dog's place so a second run shows they move.
module.exports = async (page, { shot, wait, log, sample }) => {
  await wait(6);
  const where = () => page.evaluate(() => ({ bikes: CITY.sim.bikes.map(b => [Math.round(b.x), Math.round(b.z), +b.v.toFixed(1), b.down]), dogs: CITY.sim.dogs.map(d => [Math.round(d.x), Math.round(d.z), d.act]) }));
  log(await where());
  await page.evaluate(() => { const b = CITY.sim.bikes.find(b => !b.down), s = Math.sin(b.h), c = Math.cos(b.h); CITY.gfx.photo([b.x + s * 9 + c * 4, 1.8, b.z + c * 9 - s * 4], [b.x + s * 5, 1, b.z + c * 5], 45); });
  await wait(0.6); await shot('w3-live-bike');
  await page.evaluate(() => { const d = CITY.sim.dogs[0]; CITY.gfx.photo([d.x + 4, 1.6, d.z + 4], [d.owner.x, 0.9, d.owner.z], 45); });
  await wait(0.6); await shot('w3-live-dog');
  await page.evaluate(() => CITY.gfx.photo(null)); await wait(4); log(await where()); await sample('end');
};
