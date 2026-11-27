// A first visit in two tabs, about 3 minutes: the fountain still, no "What happened" card before the first event, the music
// decks (SoundCloud widgets: ready, calm track up, chase track in while tab A is marked wanted), then scripted play with a
// still from each tab every 30 s: A walks to the nearest car, takes it and drives; B runs, punches, shoots and throws.
const path = require('path');
module.exports = async (page, { shot, wait, log }) => {
  const other = await page.context().newPage();
  await other.goto(page.url(), { waitUntil: 'load' });
  for (let i = 0; i < 90 && !(await other.evaluate(() => !!window.CITY)); i++) await other.waitForTimeout(500);
  const shotB = name => other.screenshot({ path: path.join(process.argv[3], name + '.jpg'), type: 'jpeg', quality: 90 });
  const face = (p, x, z) => p.evaluate(([x, z]) => { const { sim, gfx } = CITY, P = sim.player, d = gfx.heading - Math.atan2(x - P.x, z - P.z); gfx.orbit(Math.atan2(Math.sin(d), Math.cos(d))); }, [x, z]);
  const fo = await page.evaluate(() => CITY.sim.map.fountain);
  await face(page, fo.x, fo.z); await wait(1.5); await shot('polish-fountain');
  log({ card_before_first_event: await page.evaluate(() => getComputedStyle(document.getElementById('ai')).display), feed: await page.evaluate(() => document.getElementById('feed').children.length) });
  const decks = () => page.evaluate(() => Promise.all([...document.querySelectorAll('iframe')].map(f => new Promise(done => {
    const w = window.SC.Widget(f), o = { track: decodeURIComponent(f.src).split('soundcloud.com/').pop().split('&')[0] };
    w.getVolume(v => { o.volume = v; w.isPaused(p => { o.paused = p; w.getPosition(ms => { o.at_s = +(ms / 1000).toFixed(1); done(o); }); }); });
    setTimeout(() => done({ ...o, timeout: true }), 3000);
  }))));
  await page.keyboard.press('KeyE'); await wait(8);   // the first gesture loads the players
  log({ music_after_gesture: await decks() });
  await page.evaluate(() => { window.hot = setInterval(() => { const w = CITY.sim.player.wanted; if (w) { w.stars = 3; w.seen = true; } }, 4); });
  await wait(5); log({ music_in_chase: await decks() });
  await page.evaluate(() => clearInterval(window.hot)); await wait(9); log({ music_after_chase: await decks() });
  await page.click('#music'); await wait(3); log({ music_off: await decks(), button: await page.evaluate(() => document.getElementById('music').textContent) });
  await page.click('#music');
  const state = p => p.evaluate(() => { const P = CITY.sim.player; return { fps: CITY.fps, state: P.state, pos: [Math.round(P.x), Math.round(P.z)], hp: Math.round(P.hp), feed: [...document.getElementById('feed').children].map(l => l.textContent) }; });
  for (let round = 0; round < 5; round++) {
    const car = await page.evaluate(() => { const P = CITY.sim.player, c = CITY.sim.cars.filter(c => !c.driver && !c.off && !c.T.kind).sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z))[0]; return { x: c.x, z: c.z, driving: P.state === 'driving' }; });
    if (!car.driving) { await face(page, car.x, car.z); await page.keyboard.down('ShiftLeft'); await page.keyboard.down('KeyW'); await wait(6); await page.keyboard.up('KeyW'); await page.keyboard.up('ShiftLeft'); await page.keyboard.press('KeyF'); await wait(3); }
    await page.keyboard.down('KeyW'); await wait(4); await page.keyboard.down('KeyD'); await wait(1.2); await page.keyboard.up('KeyD'); await wait(4); await page.keyboard.up('KeyW');
    await other.bringToFront();
    await other.keyboard.down('ShiftLeft'); await other.keyboard.down('KeyW'); await other.waitForTimeout(4000); await other.keyboard.up('KeyW'); await other.keyboard.up('ShiftLeft');
    for (const k of ['KeyJ', 'KeyL', 'KeyL', 'KeyG', 'Space']) { await other.keyboard.press(k, { delay: 150 }); await other.waitForTimeout(700); }
    await other.evaluate(() => CITY.gfx.orbit(1.3)); await other.waitForTimeout(1500); await shotB('polish-b' + round);
    await page.bringToFront(); await wait(1); await shot('polish-a' + round);
    log({ round, a: await state(page), b: await state(other) });
  }
};
