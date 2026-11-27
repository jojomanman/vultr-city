// Explosions through the human's keys (?human=1): a grenade at a parked car, which burns and blows up, then a
// shot fuel barrel that sets off the two beside it. The player is put in place by hand; the keys do the rest.
module.exports = async (page, { shot, wait, sample }) => {
  const key = async (code, secs) => { await page.keyboard.down(code); await wait(secs); await page.keyboard.up(code); };
  const stand = (x, z) => page.evaluate(([x, z]) => { const P = CITY.sim.player; P.body.setTranslation({ x, y: 0.2, z }, true); P.h = P.aim = Math.PI / 2; }, [x, z]);
  await wait(3);
  await stand(-63, -43.5); await wait(1.5);   // 13 m west of the parked sport car, facing it
  await key('KeyG', 0.15); await wait(2.15); await shot('boom-1-grenade'); await wait(0.3); await shot('boom-2-grenade');
  await wait(1.5); await shot('boom-3-car-on-fire'); await wait(2.4); await shot('boom-4-car-explodes'); await wait(0.4); await shot('boom-5-after');
  await stand(-33, -39.2); await wait(1.5);   // 13 m west of the first barrels
  await key('KeyL', 0.6); await shot('boom-6-barrels'); await wait(0.35); await shot('boom-7-barrels'); await wait(1.5);
  await sample('boom');
};
