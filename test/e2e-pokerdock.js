// Poker action bar: Fold / Check-Call / Raise in one row pinned to the bottom, and the
// Check / Fold and Auto-check pre-actions. 3 headless phones on the offline server.
const puppeteer = require('puppeteer-core');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const PORT = 8131;
const BASE = `http://127.0.0.1:${PORT}/`;
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  try { fs.unlinkSync(path.join(ROOT, '.rooms.json')); } catch (e) {}
  const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) } });
  await new Promise((r) => server.stdout.once('data', r));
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
  const tap = (ph, sel) => ph.page.evaluate((s) => { const b = document.querySelector(s); if (!b || b.disabled) return false; b.click(); return true; }, sel);
  async function waitFor(fn, ms = 15000, what = 'condition') {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { try { if (await fn()) return; } catch (e) {} await sleep(100); }
    throw new Error('Timed out waiting for ' + what);
  }
  const byId = async (id) => { for (const ph of phones) if ((await st(ph)).you === id) return ph; };

  const host = await newPhone('host');
  await host.page.goto(BASE); await host.page.type('#name', 'Asha'); await host.page.click('[data-act=host]');
  await waitFor(async () => (await st(host)) && (await st(host)).code, 10000, 'room');
  const code = (await st(host)).code;
  for (const n of ['Bilal', 'Chen']) { const g = await newPhone(n); await g.page.goto(BASE + '#' + code); await g.page.type('#name', n); await g.page.click('[data-act=join]'); }
  await waitFor(async () => (await st(host)).players.filter((p) => p.connected).length === 3, 15000, 'joined');
  await tap(host, '[data-act=setGame][data-payload*=poker]'); await sleep(200);
  await tap(host, '[data-act=start]');
  await waitFor(async () => { const g = (await st(host)).game; return g && g.hand; }, 10000, 'dealt');

  let g = (await st(host)).game;
  const h = g.hand;
  const first = await byId(h.turn); // 3-handed preflop: the dealer acts first, then small blind, then big blind
  const sbPh = await byId(h.sb), bbPh = await byId(h.bb);

  // the acting player sees one row: Fold | Call | Raise, pinned to the bottom of the screen and visible without scrolling
  const bar = await first.page.evaluate(() => {
    const d = document.querySelector('.dock.mine'); if (!d) return null;
    const r = d.getBoundingClientRect();
    const btns = [...d.querySelectorAll('.row3 button')].map((b) => { const q = b.getBoundingClientRect(); return { act: b.dataset.act, top: Math.round(q.top), bottom: q.bottom }; });
    return { fixed: getComputedStyle(d).position, bottom: r.bottom, vh: innerHeight, btns };
  });
  assert(bar, 'action bar shown on my turn');
  assert.strictEqual(bar.fixed, 'fixed');
  assert.deepStrictEqual(bar.btns.map((b) => b.act), ['fold', 'call', 'raiseToggle'], 'Fold, Call, Raise');
  assert(new Set(bar.btns.map((b) => b.top)).size === 1, 'all on one line');
  assert(bar.btns.every((b) => b.bottom <= bar.vh), 'visible without scrolling');
  await first.page.screenshot({ path: 'test/shots/80-poker-dock.png' });
  console.log('Your turn: Fold | Call | Raise in one row, pinned to the bottom of the screen');

  // others pick pre-actions: small blind Check / Fold, big blind Auto-check
  assert(await tap(sbPh, '[data-act=pre][data-v=cf]'), 'SB taps Check / Fold');
  assert(await tap(bbPh, '[data-act=pre][data-v=c]'), 'BB taps Auto-check');
  await sleep(150);
  await bbPh.page.screenshot({ path: 'test/shots/81-poker-preaction.png' });
  assert(/✓ Auto-check/.test(await bbPh.page.evaluate(() => document.querySelector('.dock').innerText)), 'selected pre-action shown');

  // dealer raises using the raise panel
  assert(await tap(first, '[data-act=raiseToggle]'));
  await waitFor(() => first.page.evaluate(() => !!document.querySelector('.dock [data-act=raise]')), 3000, 'raise panel');
  await first.page.screenshot({ path: 'test/shots/82-poker-raise-open.png' });
  assert(await tap(first, '.dock [data-act=raise]'), 'raise');

  // SB faces a raise: Check / Fold folds for them; BB faces it too: Auto-check is cancelled and they decide
  await waitFor(async () => (await st(host)).game.hand.folded[h.sb], 6000, 'small blind auto-folded');
  await waitFor(async () => (await st(host)).game.hand.turn === h.bb, 6000, 'turn reaches big blind');
  await sleep(700);
  g = (await st(host)).game;
  assert.strictEqual(g.hand.turn, h.bb, 'big blind still has to decide (auto-check cancelled)');
  assert(await bbPh.page.evaluate(() => !!document.querySelector('.dock.mine [data-act=call]')), 'BB sees Call');
  console.log('Check / Fold folded against a raise; Auto-check stepped aside so the player could decide');

  // BB calls; on the flop BB acts first. Dealer sets Auto-check, BB checks, dealer checks automatically
  await tap(bbPh, '.dock [data-act=call]');
  await waitFor(async () => (await st(host)).game.hand.street === 'flop', 6000, 'flop');
  g = (await st(host)).game;
  assert.strictEqual(g.hand.turn, h.bb);
  assert(await tap(first, '[data-act=pre][data-v=c]'), 'dealer taps Auto-check');
  await sleep(100);
  await tap(bbPh, '.dock [data-act=check]');
  await waitFor(async () => (await st(host)).game.hand.street === 'turn', 6000, 'dealer auto-checked, turn card dealt');
  console.log('Auto-check checked automatically when it was free');

  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'No page errors');
  await browser.close(); server.kill();
  try { fs.unlinkSync(path.join(ROOT, '.rooms.json')); } catch (e) {}
  if (errors.length) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
