// The player's hands over the model's (?solo=1 or ?ai=1): W held must reach the pad and the heading must say "You + ...";
// 1.5 s after the release the pad is the model's again. Then one grenade is thrown and must be back within 6 s.
module.exports = async (page, { shot, wait, log }) => {
  const at = () => page.evaluate(() => { const { sim, AI } = CITY, p = sim.player.pad; return { mode: sim.mode, move: +Math.hypot(p.mx, p.mz).toFixed(2), model_move: +Math.hypot(AI.pad.mx, AI.pad.mz).toFixed(2), same_as_model: p.mx === AI.pad.mx && p.mz === AI.pad.mz, who: document.getElementById('who').textContent, grenades: sim.player.grenades }; });
  await wait(3); const before = await at();
  await page.keyboard.down('KeyW'); await wait(1); const held = await at(); await shot('share-held');
  await page.keyboard.up('KeyW'); await wait(0.3); const just = await at(); await wait(1.5); const after = await at();
  await page.keyboard.down('KeyG'); await wait(0.2); await page.keyboard.up('KeyG'); await wait(0.5); const thrown = await at();
  await wait(6); const refilled = await at();
  log({ before, held, just_released: just, after, thrown: thrown.grenades, refilled: refilled.grenades });
  if (held.move < 0.99 || !/^You \+ /.test(held.who) || just.move !== 0 || !after.same_as_model || /^You/.test(after.who) || thrown.grenades !== before.grenades - 1 || refilled.grenades !== before.grenades) throw new Error('sharing the pad or the grenade refill failed');
};
