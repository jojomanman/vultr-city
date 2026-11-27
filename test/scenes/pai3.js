// Branch p-ai3 checks (Jonas 19:16 "Its trying to walk throuhg a building", 19:17 "It crashed into a tree"), AI3=walk|drive|free:
// walk = from behind the noodle bar's building to its door; drive = car1 to the hotel round the park; both hold one fixed step
// (no planner, the model only works the controls). free = the full AI 90 s: steps done, stuck seconds. Writes the AI's own
// 320 px map next to the screenshots (map-*.png), because that image is what the model reads.
const fs = require('fs'), path = require('path');
module.exports = async (page, { shot, wait, log }) => {
  const mode = process.env.AI3 || 'free', out = process.argv[3];
  const map = async name => { const url = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 320; window.CITY.ego.draw(c.getContext('2d'), 0, 0, 320, 320); return c.toDataURL(); });
    fs.writeFileSync(path.join(out, `map-${name}.png`), Buffer.from(url.split(',')[1], 'base64')); };
  await page.waitForFunction(() => window.CITY && window.CITY.sim.player);
  const read = () => page.evaluate(() => { const { AI, ego, sim } = window.CITY, P = sim.player, o = P.state === 'driving' ? P.car : P, g = ego.target;
    return { t: Math.round(sim.time), x: +o.x.toFixed(1), z: +o.z.toFixed(1), state: P.state, done: AI.done, failed: AI.lost, stuck_s: Math.round(ego.stuckTotal), loops: ego.loops,
      to_goal: g ? +Math.hypot(g.x - o.x, g.z - o.z).toFixed(1) : null, blocked: ego.blocked || null, damage: P.car ? +P.car.damage.toFixed(2) : null, rays: (ego.rays || []).map(r => +r.toFixed(1)),
      inside: sim.map.buildings.some(b => Math.abs(o.x - b.x) < b.w / 2 && Math.abs(o.z - b.z) < b.d / 2), per_s: AI.ctl.stamps.length / 10, err: AI.ctl.err || AI.err, step: AI.plan && AI.plan.steps[AI.active], line: AI.ctl.line, raw: AI.ctl.inputs && AI.ctl.inputs.raw }; });
  if (mode === 'free') {
    for (let i = 1; i <= 9; i++) { await wait(10); log(await read()); if (i === 3 || i === 9) { await shot('free-' + i * 10); await map('free-' + i * 10); } }
    return;
  }
  const [step, target, secs] = mode === 'walk' ? ['go to the noodle_bar', 'noodle_bar', 60] : ['drive to the hotel', 'hotel', 60];
  await page.evaluate(m => { const P = window.CITY.sim.player, c = window.CITY.sim.cars.find(c => c.id === 'car1');
    const [x, z] = m === 'walk' ? [27.5, 2] : [c.x + Math.cos(c.h) * 1.6, c.z - Math.sin(c.h) * 1.6];
    P.body.setTranslation({ x, y: P.y + 0.1, z }, true); P.body.setLinvel({ x: 0, y: 0, z: 0 }, true); P.aim = m === 'walk' ? Math.PI / 2 : P.aim; }, mode);
  await wait(0.5);
  if (mode === 'drive') { await page.evaluate(() => { window.CITY.sim.pad.enter = true; }); await wait(0.3); await page.evaluate(() => { window.CITY.sim.pad.enter = false; }); await wait(1); }
  await page.click('#mode');
  await page.evaluate(([step, target]) => { const { AI } = window.CITY; AI.plan = { goal: 'test', motive: 'test', steps: [step] }; AI.stat = ['todo']; AI.active = 0;
    AI.lastPlan = AI.lastDecide = 1e15; AI.intent = { intent: step, target, verdict: 'doing', why: 'test' }; }, [step, target]);
  await wait(1); await map(mode + '-0'); await shot(mode + '-0');
  let first = null, blocked = 0, inside = 0, hits = 0, lastDmg = null;
  for (let s = 1; s <= secs; s++) {
    await wait(1);
    const r = await read();
    if (r.blocked) blocked++; if (r.inside) inside++;
    if (lastDmg !== null && r.damage > lastDmg + 0.005) hits++; lastDmg = r.damage;
    if (first === null && r.to_goal !== null && r.to_goal < (mode === 'walk' ? 2 : 6)) first = s;
    if (s % 5 === 0) log(r);
    if (s === 15 || s === 30) { await map(`${mode}-${s}`); await shot(`${mode}-${s}`); }
    if (first !== null && s >= first + 3) break;
  }
  log({ result: mode, reached_s: first, blocked_s: blocked, inside_building_s: inside, damage_hits: hits, end: await read() });
  await map(mode + '-end'); await shot(mode + '-end');
};
