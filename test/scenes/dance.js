// The park's dance floor (?solo=1&human=1): the player is put on it, stands still (dances), then a close still from the side.
module.exports = async (page, { shot, wait, log }) => {
  await wait(5);
  await page.evaluate(() => { const P = CITY.sim.player; P.body.setTranslation({ x: -43, y: 0.5, z: -5 }, true); P.x = -43; P.z = -5; });
  await wait(3); log({ at: await page.evaluate(() => { const P = CITY.sim.player; return [P.x, P.z, P.state]; }) }); await shot('dance-a');
  await wait(1.2); await shot('dance-b');
};
