// Hand-strength helper on real pages: Hold'em + Teen Patti, rankings sheet, host toggle, speed on a throttled CPU.
const puppeteer = require('puppeteer-core');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const PORT = 8126;
const BASE = `http://127.0.0.1:${PORT}/`;
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  try { fs.unlinkSync(path.join(ROOT, '.rooms.json')); } catch (e) {}
  const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) } });
  server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  const keepAlive = setTimeout(() => { console.error('server did not start'); process.exit(1); }, 8000);
  await new Promise((r) => server.stdout.once('data', r));
  clearTimeout(keepAlive);
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const phones = [], errors = [];
  async function newPhone(label) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('dialog', (d) => d.accept());
    const ph = { label, page }; phones.push(ph); return ph;
  }
  const st = (ph) => ph.page.evaluate(() => window.__lpg && window.__lpg.state);
  const act = (ph, t, p) => ph.page.evaluate((a, b) => window.__lpg.act(a, b), t, p || {});
  const click = (ph, sel) => ph.page.evaluate((s) => { const b = document.querySelector(s); if (!b || b.disabled) return false; b.click(); return true; }, sel);
  const text = (ph, sel) => ph.page.evaluate((s) => (document.querySelector(s) || {}).innerText || '', sel);
  async function waitFor(fn, ms = 15000, what = 'condition') {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { try { if (await fn()) return; } catch (e) {} await sleep(80); }
    throw new Error('Timed out waiting for ' + what);
  }

  const host = await newPhone('host');
  await host.page.goto(BASE); await host.page.type('#name', 'Asha'); await host.page.click('[data-act=host]');
  await waitFor(async () => (await st(host)) && (await st(host)).code, 10000, 'room');
  const code = (await st(host)).code;
  for (const n of ['Bilal', 'Chen', 'Dev']) { const g = await newPhone(n); await g.page.goto(BASE + '#' + code); await g.page.type('#name', n); await g.page.click('[data-act=join]'); }
  await waitFor(async () => (await st(host)).players.filter((p) => p.connected).length === 4, 15000, 'joined');

  // ---------- Hold'em ----------
  await act(host, 'setGame', { game: 'poker' }); await act(host, 'start');
  const me = phones[1];
  await me.page.emulateCPUThrottling(4); // roughly a mid-range phone
  await waitFor(async () => (await text(me, '.card.mine')).includes('face down'), 8000, 'cards face down by default');
  assert.strictEqual(await text(me, '.hint'), '', 'helper hidden while cards are face down');
  await click(me, '.card.mine');                         // tap to look
  const t0 = Date.now();
  await waitFor(async () => (await text(me, '.hint')).includes('% to win'), 15000, 'preflop meter');
  const preflopMs = Date.now() - t0;
  const pre = await text(me, '.hint');
  assert(/Pocket|suited|offsuit/.test(pre), 'preflop hand name shown');
  assert(/Very strong|Strong|Average|Weak/.test(pre), 'strength label shown');
  assert(/3 other players/.test(pre), 'counts the 3 opponents');
  await me.page.screenshot({ path: 'test/shots/60-poker-preflop-hint.png', fullPage: true });
  // other phones never compute or show anyone else's odds
  for (const ph of phones) { const s = await st(ph); assert(!JSON.stringify(s).includes('% to win')); }

  // play to the flop: everyone calls/checks
  async function toStreet(street) {
    for (let i = 0; i < 40; i++) {
      const s0 = await st(host); if (!s0.game.hand || s0.game.hand.street === street) return;
      for (const ph of phones) { const s = await st(ph); const L = s.game.me && s.game.me.legal; if (L) { await act(ph, L.canCheck ? 'check' : 'call'); break; } }
      await sleep(80);
    }
  }
  await toStreet('flop');
  const sF = await st(me);
  if (sF.game.hand && sF.game.me.inHand) {
    const t1 = Date.now();
    await waitFor(async () => { const h = await text(me, '.hint'); return h.includes('% to win') && !h.includes('Pocket') && !h.includes('suited') && !h.includes('offsuit'); }, 15000, 'flop meter');
    const flopMs = Date.now() - t1;
    await click(me, '[data-act=toggleRanks]'); await sleep(150);
    const ranks = await text(me, '.ranks');
    assert(ranks.includes('Royal flush') && ranks.includes('High card'), 'rankings sheet lists all hands');
    assert(await me.page.evaluate(() => document.querySelectorAll('.ranks li.here').length === 1), 'exactly one ranking highlighted as yours');
    await me.page.screenshot({ path: 'test/shots/61-poker-flop-hint.png', fullPage: true });
    console.log(`Hold’em meter on 4x-slowed CPU: preflop ${preflopMs} ms, flop ${flopMs} ms`);
  }
  // each player can switch the helper off for themselves (remembered), and back on
  await click(me, '[data-act=hintsOff]'); await sleep(150);
  assert(!(await text(me, '.hint')).includes('% to win') && (await text(me, '.hint-off')).includes('Show hand helper'), 'helper off for this player');
  assert(await phones[2].page.evaluate(() => !localStorage.getItem('lpg-hints-off')), 'other players unaffected');
  await click(me, '[data-act=hintsOn]'); await sleep(200);
  await waitFor(async () => (await text(me, '.hint')).includes('% to win'), 5000, 'helper back on');
  console.log('Per-player helper switch works');
  // hiding cards hides the helper too
  await click(me, '.card.mine'); await sleep(150);
  assert.strictEqual(await text(me, '.hint'), '', 'helper hidden with cards');
  await click(me, '.card.mine'); await sleep(150);

  // host turns hints off (applies to the next game)
  await act(host, 'endGame');
  await host.page.select('select[data-opt=blinds]', '10/20').catch(() => {});
  await host.page.evaluate(() => { const c = document.querySelector('input[data-opt=hints][data-game=poker]'); c.click(); });
  await waitFor(async () => (await st(host)).settings.poker.hints === false, 5000, 'hints off');
  await act(host, 'start');
  await waitFor(async () => (await st(me)).game && (await st(me)).game.hand, 5000, 'dealt');
  await sleep(300); await click(me, '.card.mine'); await sleep(800);
  assert.strictEqual(await text(me, '.hint'), '', 'no helper when the host turns it off');
  console.log('Host setting turns the helper off');

  // ---------- Teen Patti ----------
  await act(host, 'endGame'); await act(host, 'setGame', { game: 'teenpatti' }); await act(host, 'start');
  await waitFor(async () => (await st(me)).game && (await st(me)).game.type === 'teenpatti', 5000, 'tp');
  await waitFor(async () => (await text(me, '.mine')).includes('playing blind'), 5000, 'blind note');
  await act(me, 'see');
  const t2 = Date.now();
  await waitFor(async () => { const h = await text(me, '.hint'); return h.includes('Beats') && h.includes('% to win'); }, 15000, 'tp meter');
  const tpMs = Date.now() - t2;
  if (!(await text(me, '.ranks'))) { await click(me, '[data-act=toggleRanks]'); await sleep(100); } // stays open from Hold'em
  assert((await text(me, '.ranks')).includes('Trail'), 'teen patti rankings');
  await me.page.screenshot({ path: 'test/shots/62-tp-hint.png', fullPage: true });
  console.log(`Teen Patti meter on 4x-slowed CPU: ${tpMs} ms`);

  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'No page errors');
  await browser.close(); server.kill();
  try { fs.unlinkSync(path.join(ROOT, '.rooms.json')); } catch (e) {}
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('STRENGTH E2E FAILED:', e); process.exit(1); });
