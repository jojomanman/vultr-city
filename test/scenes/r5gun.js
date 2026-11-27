// A human on the keys with the pistol out (?human=1): close-ups of the gun in the hand standing, walking and sprinting, then the rifle.
module.exports = async (page, { shot, wait }) => {
  await wait(4);
  await page.evaluate(() => { window.cam = setInterval(() => { const P = CITY.sim.player, h = P.h + 2.3; CITY.gfx.photo([P.x + Math.sin(h) * 1.7, P.y + 1.35, P.z + Math.cos(h) * 1.7], [P.x, P.y + 1.1, P.z], 40); }, 16); });
  await wait(0.8); await shot('r5-gun-stand');
  await page.keyboard.down('KeyW');
  for (const n of [1, 2, 3]) { await wait(0.37); await shot('r5-gun-walk' + n); }
  await page.keyboard.down('ShiftLeft');
  for (const n of [1, 2]) { await wait(0.43); await shot('r5-gun-sprint' + n); }
  await page.keyboard.up('ShiftLeft'); await page.keyboard.up('KeyW');
  await page.evaluate(() => { CITY.sim.player.weapon = 'rifle'; });
  await wait(0.8); await shot('r5-gun-rifle');
};
