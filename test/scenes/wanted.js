// The wanted system on screen (?solo=1&human=1): stars and search circle on the HUD, cops on foot closing in, the
// police cars of 3 stars, the helicopter's searchlight at 4. Crimes are reported by hand; the police do the rest.
module.exports = async (page, { shot, wait, sample, log }) => {
  const report = (kind, n = 1) => page.evaluate(([kind, n]) => { const s = CITY.sim, P = s.player; for (let i = 0; i < n; i++) { P.wanted && (P.wanted.last = {}); s.report(P, kind); } return P.wanted.stars; }, [kind, n]);
  const state = () => page.evaluate(() => { const s = CITY.sim, P = s.player; return { stars: P.wanted?.stars, seen: P.wanted?.seen, cops: s.cops.filter(p => p.state !== 'off').map(p => p.state + ':' + Math.round(Math.hypot(p.x - P.x, p.z - P.z))).join(' '), cars: s.cars.filter(c => c.police && !c.off).length, heli: s.helis.filter(h => h.on).length }; });
  await wait(3);
  log('1 star ' + await report('wound')); await wait(8); log(JSON.stringify(await state())); await shot('wanted-1-foot');
  log('3 stars ' + await report('cop_ko') + ' ' + await report('explosion')); await wait(10); log(JSON.stringify(await state())); await shot('wanted-3-cars');
  log('4 stars ' + await report('cop_ko')); await wait(8); log(JSON.stringify(await state())); await shot('wanted-4-heli');
  await page.evaluate(() => CITY.gfx.photo([CITY.sim.player.x + 18, 22, CITY.sim.player.z + 18], [CITY.sim.player.x, 2, CITY.sim.player.z], 55)); await wait(1.5); await shot('wanted-4-above'); await page.evaluate(() => CITY.gfx.photo());
  await sample('wanted');
};
