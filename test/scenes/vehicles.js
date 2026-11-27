// The bike, the boat and the helicopter through the human's keys (?human=1): stills of each parked, then get on the
// bike and lean through a turn, get off; walk the pier onto the boat and run out to sea (wake); spin up the helicopter,
// climb and fly. The player is put beside each vehicle by hand; the keys do the rest.
module.exports = async (page, { shot, wait, sample }) => {
  const key = async (code, secs) => { await page.keyboard.down(code); await wait(secs); await page.keyboard.up(code); };
  // beside each vehicle's left side; the boat from its right, the pier side
  const near = kind => page.evaluate(k => { const S = CITY.sim, c = S.cars.find(c => c.kind === k), d = (c.T.hx + 0.9) * (k === 'boat' ? -1 : 1), x = c.x + Math.cos(c.h) * d, z = c.z - Math.sin(c.h) * d;
    S.player.body.setTranslation({ x, y: k === 'boat' ? 0.4 : 0.3, z }, true); S.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true); }, kind);
  const still = (kind, side, back, up) => page.evaluate(([k, sd, bk, u]) => { const c = CITY.sim.cars.find(c => c.kind === k), s = Math.sin(c.h), q = Math.cos(c.h);
    CITY.gfx.photo([c.x + q * sd - s * bk, c.y + u, c.z - s * sd - q * bk], [c.x, c.y + 0.3, c.z], 50); }, [kind, side, back, up]);
  await wait(3);
  await still('bike', 2.6, -1.2, 0.6); await wait(0.6); await shot('veh-bike-still');
  await still('boat', 6, -3, 2.5); await wait(0.6); await shot('veh-boat-still');
  await still('heli', 8, -5, 2.5); await wait(0.6); await shot('veh-heli-still');
  await page.evaluate(() => CITY.gfx.photo());
  await near('bike'); await wait(0.5); await key('KeyF', 0.1); await wait(0.3); await shot('veh-bike-geton'); await wait(0.6); await shot('veh-bike-on');
  await page.keyboard.down('KeyW'); await wait(1.6); await page.keyboard.down('KeyA'); await wait(0.6); await shot('veh-bike-lean'); await page.keyboard.up('KeyD'); await page.keyboard.up('KeyW');
  await wait(2); await key('KeyF', 0.1); await wait(0.2); await shot('veh-bike-getoff'); await sample('bike');
  await page.reload(); await wait(4);
  await near('boat'); await wait(0.6); await key('KeyF', 0.1); await wait(1);
  await page.keyboard.down('KeyW'); await wait(4); await shot('veh-boat-wake'); await page.keyboard.down('KeyA'); await wait(0.8); await shot('veh-boat-turn'); await page.keyboard.up('KeyA'); await page.keyboard.up('KeyW'); await sample('boat');
  await page.reload(); await wait(4);   // out at sea there is no getting off: start the helicopter from a fresh city
  await near('heli'); await wait(0.5); await key('KeyF', 0.1); await wait(1); await shot('veh-heli-in');
  await key('Space', 2.2); await shot('veh-heli-liftoff'); await key('Space', 3); await shot('veh-heli-climb');
  await key('KeyW', 2.5); await shot('veh-heli-fly'); await sample('heli');
};
