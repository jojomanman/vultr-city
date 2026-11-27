// The crosshair (?solo=1&human=1): standing with the pistol, walking (wider), firing at the nearest person (red on a hit),
// empty hands (dot only), in a car (hidden). Logs where it sits against the shot line's end on screen.
module.exports = async (page, { shot, wait, log }) => {
  const state = () => page.evaluate(() => { const el = document.getElementById('aim'), P = CITY.sim.player;
    return { hidden: el.hidden, cls: el.className, gap: el.style.getPropertyValue('--gap'), at: el.style.transform, weapon: P.weapon, state: P.state }; });
  await wait(5);
  await page.evaluate(() => { const P = CITY.sim.player; P.weapon = 'pistol'; });
  await wait(0.6); log({ stand: await state() }); await shot('aim-stand');
  await page.keyboard.down('KeyW'); await wait(0.8); log({ walk: await state() }); await shot('aim-walk'); await page.keyboard.up('KeyW');
  await page.evaluate(() => { const P = CITY.sim.player, o = CITY.sim.peds.filter(p => !p.rag && p.hp > 0).sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z))[0];
    o.x = P.x + Math.sin(P.aim) * 5; o.z = P.z + Math.cos(P.aim) * 5; o.body?.setTranslation?.({ x: o.x, y: o.body.translation().y, z: o.z }, true); });
  await page.keyboard.down('KeyL'); await wait(0.12); log({ fire: await state() }); await shot('aim-fire'); await page.keyboard.up('KeyL');
  await page.evaluate(() => { CITY.sim.player.weapon = null; }); await wait(0.6); log({ fist: await state() }); await shot('aim-fist');
};
