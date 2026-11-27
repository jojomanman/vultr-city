// Stills from fixed cameras for judging the look: a parked car from two sides, a person, the street, the coast, from above.
module.exports = async (page, { shot, wait, sample }) => {
  await wait(3);
  const cam = async (name, f) => { await page.evaluate(f); await wait(0.6); await shot(name); };
  await cam('car-side', () => { const c = CITY.sim.cars.find(c => !c.driver && c.type === 'sport') , s = Math.sin(c.h), k = Math.cos(c.h); CITY.gfx.photo([c.x + k * 4.6 + s * 3.2, 1.25, c.z - s * 4.6 + k * 3.2], [c.x, 0.55, c.z], 38); });
  await cam('car-rear', () => { const c = CITY.sim.cars.find(c => !c.driver && c.type === 'sedan'), s = Math.sin(c.h), k = Math.cos(c.h); CITY.gfx.photo([c.x - k * 3.0 - s * 5.2, 1.5, c.z + s * 3.0 - k * 5.2], [c.x, 0.6, c.z], 40); });
  await cam('car-suv', () => { const c = CITY.sim.cars.find(c => !c.driver && c.type === 'suv'), s = Math.sin(c.h), k = Math.cos(c.h); CITY.gfx.photo([c.x - k * 5 + s * 4.4, 1.1, c.z + s * 5 + k * 4.4], [c.x, 0.7, c.z], 40); });
  await cam('person', () => { const P = CITY.sim.player, p = CITY.sim.peds.filter(p => p.state === 'walk').sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z))[0], s = Math.sin(p.h), k = Math.cos(p.h); CITY.gfx.photo([p.x + s * 3.4 + k * 1.2, 1.5, p.z + k * 3.4 - s * 1.2], [p.x + s * 0.8, 1.05, p.z + k * 0.8], 36); });
  await cam('street', () => CITY.gfx.photo([-60, 1.9, 45], [20, 4.5, 49], 55));
  await cam('avenue', () => CITY.gfx.photo([3, 2.2, -30], [1, 5, 60], 50));
  await cam('coast', () => CITY.gfx.photo([-20, 3.2, 58], [40, 12, 95], 55));
  await cam('sunward', () => CITY.gfx.photo([60, 4, 50], [-40, 3, 52], 58));   // into the sun along the coast road: the hardest view for exposure
  await cam('above', () => CITY.gfx.photo([-125, 70, 125], [-5, 0, 0], 50));
  await sample('look');
};
