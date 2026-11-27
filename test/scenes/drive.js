// Driving feel through the human's keys (?human=1&car=sport|sedan|suv|truck): launch (FOV kick, squat), a handbrake
// slide, a glancing crash into the north wall of Harbour Rd (sparks, shake, torn-off part, spin), then a bail out at speed.
// Each phase logs the car's lean, slip and speed next to its stills, so the numbers can be read against the frames.
module.exports = async (page, { shot, wait, log }) => {
  const type = new URL(page.url()).searchParams.get('car') || 'sport';
  const key = async (codes, secs) => { for (const c of codes) await page.keyboard.down(c); await wait(secs); for (const c of codes) await page.keyboard.up(c); };
  const pose = (x, z, h, v = 0) => page.evaluate(([type, x, z, h, v]) => {
    const S = CITY.sim, c = S.cars.find(o => o.type === type && !o.brain) || S.cars.find(o => o.type === type);
    c.body.setTranslation({ x, y: c.T.clear + c.T.hy + 0.05, z }, true); c.body.setRotation({ x: 0, y: Math.sin(h / 2), z: 0, w: Math.cos(h / 2) }, true);
    c.body.setLinvel({ x: Math.sin(h) * v, y: 0, z: Math.cos(h) * v }, true); c.body.setAngvel({ x: 0, y: 0, z: 0 }, true); c.fresh = true; c.damage = 0; c.fire = null;
    return c.id;
  }, [type, x, z, h, v]);
  const feel = tag => page.evaluate(tag => {
    const P = CITY.sim.player, c = P.car, q = c ? c.q : null;
    return { tag, state: P.state, rag: !!P.rag, car: c && c.type, kmh: c ? Math.round(c.speed * 3.6) : null, lean: q ? +(Math.asin(2 * (q.x * q.y + q.w * q.z)) * 57.3).toFixed(1) : null,
      slipRear: c ? Math.round(c.slip[1] * 57.3) : null, skid: c ? +c.skid.toFixed(2) : null, damage: c ? +c.damage.toFixed(2) : null };
  }, tag).then(log);
  await wait(3);
  const id = await pose(-79, -30, 0); await wait(0.8);
  await page.evaluate(([x, z]) => { const P = CITY.sim.player; P.body.setTranslation({ x, y: 0.2, z }, true); }, [-79 + 1.6, -30]); await wait(0.3);
  await key(['KeyF'], 0.15); await wait(2.2); await feel('in ' + id);
  await page.keyboard.down('KeyW'); await wait(1.2); await feel('launch'); await shot(`drive-${type}-1-launch`); await wait(1.6); await shot(`drive-${type}-2-speed`); await feel('speed');
  await page.keyboard.down('KeyD'); await wait(0.5); await feel('turn'); await shot(`drive-${type}-3-turn-lean`);
  await key(['Space'], 0.5); await feel('handbrake'); await shot(`drive-${type}-4-handbrake-slide`); await page.keyboard.up('KeyD'); await wait(0.8); await shot(`drive-${type}-5-slide-after`); await feel('after slide');
  await page.keyboard.up('KeyW'); await key(['KeyS'], 2);
  await pose(30, -45, 0.5, 20); await wait(0.25); await shot(`drive-${type}-6-crash`); await feel('crash'); await wait(0.35); await shot(`drive-${type}-7-crash-after`); await wait(1.5);
  await pose(-79, -40, 0); await page.keyboard.down('KeyW'); await wait(3); await feel('before bail');
  await key(['KeyF'], 0.15); await wait(0.25); await shot(`drive-${type}-8-bail`); await page.keyboard.up('KeyW'); await wait(1.2); await shot(`drive-${type}-9-bail-after`); await feel('after bail');
};
