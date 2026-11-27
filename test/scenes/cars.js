// Car close-ups for judging the look: every model from the front three-quarter and the rear, then cars in the street.
module.exports = async (page, { shot, wait }) => {
  await wait(4);
  const cam = async (name, f, arg) => { await page.evaluate(f, arg); await wait(0.6); await shot(name); };
  const close = ([type, police, side, d]) => {
    const c = CITY.sim.cars.find(c => !c.driver && c.type === type && (+c.id.slice(3) % 4 === 0) === police) || CITY.sim.cars.find(c => c.type === type);
    const s = Math.sin(c.h), k = Math.cos(c.h), f = side === 'rear' ? -1 : 1;
    CITY.gfx.photo([c.x + f * s * d + k * d * 0.75, 1.2, c.z + f * k * d - s * d * 0.75], [c.x, 0.55, c.z], 36);
  };
  for (const [type, police] of [['sport', false], ['sedan', false], ['sedan', true], ['suv', false]])
    for (const side of ['front', 'rear']) await cam(`${police ? 'police' : type}-${side}`, close, [type, police, side, 4.2]);
  await cam('street-low', () => { const c = CITY.sim.cars.find(c => !c.driver && c.type === 'sport'), s = Math.sin(c.h), k = Math.cos(c.h); CITY.gfx.photo([c.x - s * 11 + k * 2.5, 1.0, c.z - k * 11 - s * 2.5], [c.x, 0.7, c.z], 45); });
  await cam('street', () => CITY.gfx.photo([-60, 1.9, 45], [20, 4.5, 49], 55));
};
