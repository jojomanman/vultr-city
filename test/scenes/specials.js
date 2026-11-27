// Special people (round 6 world3): a cyclist from the side and from behind, a dog walker with the leash, a heavy walker.
module.exports = async (page, { shot, wait, sample }) => {
  await wait(8);
  const near = (find, off, look) => page.evaluate(([find, off, look]) => {
    const e = eval(find)(CITY.sim), sh = Math.sin(e.h), ch = Math.cos(e.h), at = (f, s, y) => [e.x + sh * f + ch * s, y, e.z + ch * f - sh * s];
    CITY.gfx.photo(at(...off), at(...look), 40);
  }, [find, off, look]);
  for (const [name, find, off, look] of [
    ['w3-bike-side', 's => s.bikes.find(b => !b.down)', [1.5, 3.2, 1.3], [0.3, 0, 0.9]],
    ['w3-bike-back', 's => s.bikes.find(b => !b.down)', [-3.5, 0.8, 1.8], [0.5, 0, 1]],
    ['w3-dog', 's => s.dogs[0]', [2.2, 2.6, 1.1], [0, 0, 0.35]],
    ['w3-walker', 's => s.dogs[0].owner', [3, 3.5, 1.6], [0, 0, 0.8]],
    ['w3-heavy', 's => s.peds.find(p => p.heavy && p.state === "walk")', [2.6, 1.2, 1.4], [0, 0, 1]],
    ['w3-dog2', 's => s.dogs[1]', [1.8, -2.2, 0.9], [0, 0, 0.3]],
  ]) { await near(find, off, look); await wait(0.25); await shot(name); }
  await page.evaluate(() => CITY.gfx.photo(null)); await sample('end');
};
