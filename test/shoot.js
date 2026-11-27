// Runs the live game in headless Chromium on crib-pc (real GPU; the VPS must not run a browser) and
// plays a scenario: screenshots, fps samples, console errors, optionally a video.
//   node shoot.js <url> <outdir> <WxH> <scenario.js> [video]
// A scenario exports async (page, { shot, wait, sample, log }) => {}.
const { chromium } = require('C:/Users/jonas/node_modules/playwright-core');
const fs = require('fs'), path = require('path');
const [url, out, size, scenario, video] = process.argv.slice(2);
const [width, height] = size.split('x').map(Number);
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({
    // headless_shell, not chrome.exe: full Chrome's headless window records a cropped video.
    executablePath: 'C:/Users/jonas/AppData/Local/ms-playwright/chromium_headless_shell-1161/chrome-win/headless_shell.exe',
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width, height }, ...(video ? { recordVideo: { dir: out, size: { width, height } } } : {}) });
  const page = await ctx.newPage(), errors = [], samples = [];
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.type() + ': ' + m.text().slice(0, 900)); });
  page.on('pageerror', e => errors.push('pageerror: ' + String(e.stack || e).slice(0, 900)));
  page.on('requestfailed', r => errors.push('requestfailed: ' + r.url()));
  const api = {
    wait: s => page.waitForTimeout(s * 1000),
    shot: name => page.screenshot({ path: path.join(out, name + '.jpg'), type: 'jpeg', quality: 90 }),
    log: o => console.log(JSON.stringify(o)),
    sample: async tag => {
      const s = await page.evaluate(() => { const C = window.CITY; if (!C) return null; const P = C.sim.player, A = C.AI, d = A.intent;
        return { fps: C.fps, q: C.gfx.quality, t: Math.round(C.sim.time), cash: C.sim.cash, state: P.state, pos: [Math.round(P.x), Math.round(P.z)], hp: Math.round(P.hp), calls: A.calls, lat: A.lat.slice(-1)[0], goal: A.goal, motive: A.motive, steps: A.plan && A.plan.steps.map((t, i) => A.stat[i] + ' ' + t), intent: `${d.intent} -> ${d.target} (${d.verdict})`, by: A.ctl.by, inputs: A.ctl.stamps.length / 10, ctlLat: A.ctl.lat.slice(-1)[0], replans: A.replans, pad: { ...C.sim.pad }, err: A.err, scripted: A.scripted, stats: C.sim.stats }; });
      samples.push({ tag, ...s }); console.log(JSON.stringify({ tag, ...s })); return s;
    } };
  let failure = null;
  try {
    await page.goto(url, { waitUntil: 'load' });
    // Polled by hand: waitForFunction evaluates a string, which the page's CSP forbids.
    for (let i = 0; i < 90 && !(await page.evaluate(() => !!window.CITY)); i++) await page.waitForTimeout(500);
    if (!(await page.evaluate(() => !!window.CITY))) throw new Error('the game did not start in 45 s');
    await require(path.resolve(scenario))(page, api);
  } catch (e) { failure = String(e.stack || e).slice(0, 600); await api.shot('failure').catch(() => {}); }
  const gl = await page.evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'); const d = g && g.getExtension('WEBGL_debug_renderer_info'); return d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'unknown'; }).catch(() => '?');
  const lat = await page.evaluate(() => window.CITY && { lat: CITY.AI.lat, ttft: CITY.AI.ttft }).catch(() => null);
  const seen = await page.evaluate(() => document.getElementById('seen').src).catch(() => '');
  if (seen.startsWith('data:')) fs.writeFileSync(path.join(out, 'model-view.jpg'), Buffer.from(seen.split(',')[1], 'base64'));
  const v = page.video();
  await ctx.close(); await browser.close();
  const result = { url, size, gl, failure, errors: [...new Set(errors)].slice(0, 25), samples, lat, video: v ? await v.path() : null };
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 1));
  console.log('RESULT ' + JSON.stringify({ gl, failure, errors: result.errors, video: result.video }));
})();
