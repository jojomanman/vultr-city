// Input-to-motion latency of your own character in the shared city (run with ?human=1): W goes down eight times, and for each
// press the page notes the keydown and the first drawn frame in which the character has moved 5 mm, then the same for
// letting go (the first frame it stands, and how far it still went). Also the walk itself: step per frame while W is held, so a correction that jerks shows.
module.exports = async (page, { wait, log }) => {
  await wait(3);
  await page.evaluate(() => {
    const P = CITY.sim.player, L = window.LAG = { down: [], up: [], coast: [], steps: [], online: !!CITY.net.sim };
    let key = null, was = [P.x, P.z], still = 0;
    addEventListener('keydown', e => { if (e.code === 'KeyW' && !e.repeat) key = { type: 'down', t: performance.now(), x: P.x, z: P.z }; }, true);
    addEventListener('keyup', e => { if (e.code === 'KeyW') key = { type: 'up', t: performance.now(), x: P.x, z: P.z }; }, true);
    const f = now => {
      requestAnimationFrame(f);
      const step = Math.hypot(P.x - was[0], P.z - was[1]); was = [P.x, P.z];
      if (key?.type === 'down' && Math.hypot(P.x - key.x, P.z - key.z) > 0.005) { L.down.push(performance.now() - key.t); key = { type: 'held', from: L.steps.length + 12 }; }
      if (key?.type === 'held') L.steps.push(step);
      if (key?.type === 'up') { still = step < 0.002 ? still + 1 : 0; if (still >= 3) { L.up.push(performance.now() - key.t - 2 * 1000 / 60); L.coast.push(Math.hypot(P.x - key.x, P.z - key.z) * 100); key = null; still = 0; } }
    };
    requestAnimationFrame(f);
  });
  for (let i = 0; i < 8; i++) { await page.keyboard.down('KeyW'); await wait(0.7); await page.keyboard.up('KeyW'); await wait(0.9); }
  const L = await page.evaluate(() => window.LAG), ms = a => { const s = [...a].sort((x, y) => x - y); return s.length ? { n: s.length, min: Math.round(s[0]), median: Math.round(s[s.length >> 1]), max: Math.round(s[s.length - 1]) } : null; };
  const walk = L.steps.filter(s => s > 0.01), mean = walk.reduce((s, v) => s + v, 0) / walk.length;
  log({ online: L.online, fps: await page.evaluate(() => CITY.fps), key_to_motion_ms: ms(L.down), release_to_still_ms: ms(L.up), moved_after_release_cm: ms(L.coast),
    walk_step_cm: { mean: +(mean * 100).toFixed(2), max: +(Math.max(...walk) * 100).toFixed(2), over_twice_the_mean: walk.filter(s => s > mean * 2).length, frames: walk.length } });
};
