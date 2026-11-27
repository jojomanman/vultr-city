// Toys through the human's keys (?human=1): a weapon stand, the weapon wheel, a rocket, the rocket car off the plaza ramp
// (slow motion in the air), a launch pad. Only placement is by hand; the keys do the rest.
module.exports = async (page, { shot, wait, sample }) => {
  const key = async (code, secs) => { await page.keyboard.down(code); await wait(secs); await page.keyboard.up(code); };
  const stand = (x, z, h) => page.evaluate(([x, z, h]) => { const P = CITY.sim.player; P.body.setTranslation({ x, y: 0.3, z }, true); P.h = P.aim = h; }, [x, z, h]);
  await wait(3);
  await stand(-38, 26, Math.PI); await wait(1.2); await shot('toys-1-stand');   // 4 m south of the SMG stand, facing it
  await stand(-38, 22, Math.PI); await wait(0.5);
  await page.keyboard.down('Tab'); await page.mouse.move(640, 360); await page.mouse.move(700, 300, { steps: 4 }); await wait(0.3); await shot('toys-2-wheel'); await page.keyboard.up('Tab');
  await stand(42, 12, Math.PI); await wait(0.8);   // on the rocket stand, then fire north up the plaza
  await key('KeyL', 0.1); await wait(0.25); await shot('toys-3-rocket'); await wait(1.2); await shot('toys-4-rocket-boom');
  await page.evaluate(() => { const s = CITY.sim, c = s.cars.find(c => c.toy), P = s.player; P.body.setTranslation({ x: c.x + 1.6 * Math.cos(c.h), y: 0.3, z: c.z - 1.6 * Math.sin(c.h) }, true); });
  await wait(0.3); await key('KeyF', 0.1); await wait(1.5);
  await page.evaluate(() => { const c = CITY.sim.cars.find(c => c.toy); c.body.setTranslation({ x: 82, y: 0.6, z: 0 }, true); c.body.setRotation({ x: 0, y: -Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true); c.body.setLinvel({ x: -19, y: 0, z: 0 }, true); c.fresh = true; });
  await page.keyboard.down('KeyW'); await wait(1.3); await shot('toys-5-ramp-air'); await wait(0.6); await shot('toys-6-ramp-air2'); await wait(2); await page.keyboard.up('KeyW');
  await shot('toys-7-landed'); await key('KeyJ', 0.1); await wait(0.45); await shot('toys-8-hop');
  await key('KeyF', 0.1); await wait(1.5); await stand(-42, 0.5, Math.PI); await wait(0.7); await shot('toys-9-pad');
  await sample('toys');
  console.log(JSON.stringify(await page.evaluate(() => ({ feed: CITY.sim.feed.slice(-8).map(f => f.text), stunts: CITY.sim.stats.stunts, score: CITY.sim.player.score }))));
};
