// The shared city in two tabs (sessionStorage is per tab, so two players): each must have the other in its world, A turns its
// camera to B and takes a still (mp-a), B walks for 3 s while A records where it draws B every frame: the walk must
// arrive (B's own position = A's copy) and be smooth (no frame without a step, none more than twice the mean). mp-b = B's view.
const path = require('path');
module.exports = async (page, { shot, wait, log }) => {
  const other = await page.context().newPage();
  await other.goto(page.url(), { waitUntil: 'load' });
  for (let i = 0; i < 90 && !(await other.evaluate(() => !!window.CITY)); i++) await other.waitForTimeout(500);
  await wait(2);
  const who = p => p.evaluate(() => { const { sim, net } = CITY, P = sim.player; return { online: !!net.sim, id: P.id, slot: P.slot, mode: sim.mode, fps: CITY.fps, offset_s: +net.off.toFixed(3), people: sim.peds.reduce((n, q) => ({ ...n, [q.state]: (n[q.state] || 0) + 1 }), {}), players: sim.players.map(q => [q.slot, q.name, +q.x.toFixed(1), +q.z.toFixed(1)]) }; });
  const a = await who(page), b = await who(other);
  log({ a, b });
  if (!a.online || !b.online || a.players.length < 2 || b.players.length < 2) throw new Error('the two tabs are not in one city');
  const face = (p, slot) => p.evaluate(s => { const { sim, gfx } = CITY, P = sim.player, q = sim.players.find(q => q.slot === s), d = gfx.heading - Math.atan2(q.x - P.x, q.z - P.z); gfx.orbit(Math.atan2(Math.sin(d), Math.cos(d))); }, slot);
  await page.bringToFront(); await face(page, b.slot); await wait(1.5); await shot('mp-a');
  await other.bringToFront(); await face(other, a.slot); await other.waitForTimeout(1500);
  await other.screenshot({ path: path.join(process.argv[3], 'mp-b.jpg'), type: 'jpeg', quality: 90 });
  const track = page.evaluate(slot => new Promise(done => {
    const q = CITY.sim.players.find(q => q.slot === slot), at = []; let n = 0;
    const f = () => { at.push([q.x, q.z]); ++n < 180 ? requestAnimationFrame(f) : done(at); };
    requestAnimationFrame(f);
  }), b.slot);
  await other.keyboard.down('KeyW'); await other.waitForTimeout(3200); await other.keyboard.up('KeyW');
  const at = await track, steps = at.slice(1).map((p, i) => Math.hypot(p[0] - at[i][0], p[1] - at[i][1])), moving = steps.slice(steps.findIndex(s => s > 0.005)).slice(20, 120);
  const mean = moving.reduce((s, v) => s + v, 0) / moving.length, own = await other.evaluate(() => [CITY.sim.player.x, CITY.sim.player.z]);
  await wait(0.5);
  const copy = await page.evaluate(slot => { const q = CITY.sim.players.find(q => q.slot === slot); return [q.x, q.z]; }, b.slot);
  log({ b_walked_m: +Math.hypot(at[179][0] - at[0][0], at[179][1] - at[0][1]).toFixed(1), frames: moving.length, step_cm: { mean: +(mean * 100).toFixed(1), min: +(Math.min(...moving) * 100).toFixed(1), max: +(Math.max(...moving) * 100).toFixed(1) },
    frames_without_a_step: moving.filter(s => s < mean * 0.2).length, frames_over_twice_the_mean: moving.filter(s => s > mean * 2).length, a_copy_vs_b_own_m: +Math.hypot(copy[0] - own[0], copy[1] - own[1]).toFixed(2) });
  await page.bringToFront(); await face(page, b.slot); await wait(1); await shot('mp-a-after');
};
