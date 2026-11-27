// The merged round-4 build: the park and the plaza from above eye level, then 15 s of model-only play.
module.exports = async (page, { shot, wait, sample }) => {
  await wait(4);
  await page.evaluate(() => CITY.gfx.photo([-80, 9, 44], [-42, 0, 0], 50)); await wait(1); await shot('r4-park');
  await page.evaluate(() => CITY.gfx.photo([10, 7, 30], [42, 1, 0], 50)); await wait(1); await shot('r4-plaza');
  await page.evaluate(() => { const P = CITY.sim.player; CITY.gfx.photo([P.x - 6, 2.2, P.z + 2], [P.x + 6, 1, P.z - 6], 50); }); await wait(1); await shot('r4-street');
  await page.evaluate(() => CITY.gfx.photo(null));
  await wait(12); await shot('r4-play'); await sample('end');
};
