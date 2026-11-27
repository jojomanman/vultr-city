// A world that reacts (round 6 world2): sound starts on the first key; the ambulance at its stand with the siren on
// (roof lights, siren voice). Run solo: ?solo=1&human=1. The drive to a knocked-out person is checked in sim.test.mjs.
module.exports = async (page, { shot, wait, log }) => {
  await wait(4);
  await page.keyboard.press('KeyX');
  await page.evaluate(() => { const c = CITY.sim.cars.find(c => c.medic); c.siren = true; CITY.gfx.photo([c.x + 5, 2.4, c.z + 6], [c.x, 0.9, c.z], 40); });
  await wait(1); log(await page.evaluate(() => ({ audio: CITY.sound.state, sirens: CITY.sound.sirens })));
  await shot('w2-ambulance'); await wait(0.2); await shot('w2-ambulance-b');
};
