// The compact city (round 6 world2): the whole map from above, the plaza where joiners land, a street at eye level.
module.exports = async (page, { shot, wait, sample }) => {
  await wait(5);
  await page.evaluate(() => CITY.gfx.photo([0, 150, 95], [0, 0, 0], 55)); await wait(1.5); await shot('w2-map-high');
  await page.evaluate(() => { const F = CITY.sim.map.fountain; CITY.gfx.photo([F.x - 22, 9, F.z + 22], [F.x, 1, F.z], 50); }); await wait(1); await shot('w2-plaza');
  await page.evaluate(() => { const P = CITY.sim.player; CITY.gfx.photo([P.x - 6, 2.2, P.z + 6], [P.x + 8, 1.2, P.z - 8], 55); }); await wait(1); await shot('w2-street');
  await page.evaluate(() => CITY.gfx.photo(null)); await wait(3); await shot('w2-play'); await sample('end');
};
