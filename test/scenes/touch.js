// A phone (run at 844x390 or 390x844): real touches through Chrome's touch emulation. The first touch shows the controls and hands
// over the pad; the stick pushed up must walk the player, a held Punch button must reach the pad. One still with the thumb down.
module.exports = async (page, { shot, wait, log }) => {
  const cdp = await page.context().newCDPSession(page), { width: w, height: h } = page.viewportSize();
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  await wait(4);
  const at = () => page.evaluate(() => ({ x: CITY.sim.player.x, z: CITY.sim.player.z, mode: CITY.sim.mode, touch: document.body.classList.contains('touch'), punch: CITY.sim.pad.punch }));
  const stick = [w * 0.18, h * 0.7], a = await at();
  await touch('touchStart', [[w / 2, h / 2]]); await touch('touchEnd', []);   // a laptop with a touch screen: the first touch only shows the controls
  await touch('touchStart', [stick]); await touch('touchMove', [[stick[0], stick[1] - 60]]);
  await wait(2);
  const punch = await page.evaluate(() => { const r = document.querySelector('#pads button[data-b=punch]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await touch('touchStart', [[stick[0], stick[1] - 60], punch]);
  await wait(0.3);
  const b = await at();
  await shot('r5-touch-' + (w > h ? 'landscape' : 'portrait'));
  await touch('touchEnd', []);
  log(JSON.stringify({ touchUi: b.touch, mode: b.mode, walked: +Math.hypot(b.x - a.x, b.z - a.z).toFixed(1), punchHeld: b.punch }));
};
