// Heli bombs through the human's keys on the live page: board the heli, climb, fly, G drops one; stills of the
// drop-point ring, the bomb falling and the blast, plus the HUD's bomb count and the players' ring and name tag.
module.exports = async (page, { shot, wait }) => {
  const key = async (code, secs) => { await page.keyboard.down(code); await wait(secs); await page.keyboard.up(code); };
  await wait(4); await shot('bomb-0-tag');
  await page.evaluate(() => { const S = CITY.sim, c = S.cars.find(c => c.kind === 'heli'), d = c.T.hx + 0.9;
    S.player.body.setTranslation({ x: c.x + Math.cos(c.h) * d, y: 0.3, z: c.z - Math.sin(c.h) * d }, true); });
  await wait(1); await key('KeyF', 0.15); await wait(1.5);
  await key('Space', 5); await key('KeyW', 0.8); await wait(0.3); await shot('bomb-1-ring');
  await key('KeyG', 0.15); await wait(0.8); await shot('bomb-2-falling'); await wait(1.4); await shot('bomb-3-blast');
  console.log(JSON.stringify(await page.evaluate(() => { const P = CITY.sim.player; return { state: P.state, car: P.car?.kind, bombs: P.bombs, booms: CITY.sim.stats?.booms }; })));
};
