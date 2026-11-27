// Two tabs in the shared city, round 7: B runs onto the nearest launch pad and is thrown; A's mirror must draw the fall as a
// ragdoll (eleven rotations from the server, not a clip): stills mp7-fall-1..5 from A, mp7-b = B's own view of it.
const path = require('path');
module.exports = async (page, { shot, wait, log }) => {
  const other = await page.context().newPage();
  await other.goto(page.url(), { waitUntil: 'load' });
  for (let i = 0; i < 90 && !(await other.evaluate(() => !!window.CITY)); i++) await other.waitForTimeout(500);
  await wait(2);
  const slot = await other.evaluate(() => CITY.sim.player.slot);
  const face = () => page.evaluate(s => { const { sim, gfx } = CITY, P = sim.player, q = sim.players.find(q => q.slot === s), d = gfx.heading - Math.atan2(q.x - P.x, q.z - P.z); gfx.orbit(Math.atan2(Math.sin(d), Math.cos(d))); }, slot);
  const seen = () => page.evaluate(s => { const P = CITY.sim.player, q = CITY.sim.players.find(q => q.slot === s); return { state: q.state, m: +Math.hypot(q.x - P.x, q.z - P.z).toFixed(1), y: +q.y.toFixed(2), rag: !!q.rag, pose: q.rag ? q.rag.pose.slice(0, 3).map(r => [r.x, r.y, r.z, r.w].map(v => +v.toFixed(2))) : null }; }, slot);
  const toPad = () => other.evaluate(() => { const { sim, gfx } = CITY, P = sim.player, pd = [[-42, 0], [30, -22]].sort((a, b) => Math.hypot(a[0] - P.x, a[1] - P.z) - Math.hypot(b[0] - P.x, b[1] - P.z))[0], d = gfx.heading - Math.atan2(pd[0] - P.x, pd[1] - P.z); gfx.orbit(Math.atan2(Math.sin(d), Math.cos(d))); return P.rag ? -1 : Math.hypot(pd[0] - P.x, pd[1] - P.z); });
  await other.keyboard.down('KeyW'); await other.keyboard.down('ShiftLeft');
  let left = 99; for (let i = 0; i < 300 && left >= 0; i++) { left = await toPad(); await face(); await wait(0.1); if (i % 20 === 0) log({ b_to_pad_m: +left.toFixed(1) }); }
  await other.keyboard.up('KeyW'); await other.keyboard.up('ShiftLeft');
  for (let i = 1; i <= 5; i++) { await face(); await wait(0.25); log({ ['a_sees_b_' + i]: await seen() }); await shot('mp7-fall-' + i); }
  await other.screenshot({ path: path.join(process.argv[3], 'mp7-b.jpg'), type: 'jpeg', quality: 90 });
  await wait(1.5); await face(); await wait(0.2); log({ a_sees_b_later: await seen() }); await shot('mp7-later');
  log({ a: await page.evaluate(() => ({ fps: CITY.fps, vehicles: CITY.sim.cars.map(c => c.kind).filter(k => k !== 'car').join(',') })) });
};
