// 4 headless phones play Blackjack by tapping real buttons, against server.js with the internet blocked.
const puppeteer = require('puppeteer-core');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const PORT = 8124;
const BASE = `http://127.0.0.1:${PORT}/`;
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];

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
    await page.setRequestInterception(true);
    page.on('request', (q) => (q.url().startsWith(BASE) || q.url().startsWith('data:') ? q.continue() : q.abort('internetdisconnected')));
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('dialog', (d) => d.accept());
    const ph = { label, page }; phones.push(ph); return ph;
  }
  const st = (ph) => ph.page.evaluate(() => window.__lpg && window.__lpg.state);
  const tap = (ph, sel) => ph.page.evaluate((s) => { const b = document.querySelector(s); if (!b || b.disabled) return false; b.click(); return true; }, sel);
  async function waitFor(fn, ms = 15000, what = 'condition') {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { try { if (await fn()) return; } catch (e) {} await sleep(120); }
    throw new Error('Timed out waiting for ' + what);
  }

  const host = await newPhone('host');
  await host.page.goto(BASE); await host.page.type('#name', 'Asha'); await host.page.click('[data-act=host]');
  await waitFor(async () => (await st(host)) && (await st(host)).code, 10000, 'room');
  const code = (await st(host)).code;
  for (const n of ['Bilal', 'Chen', 'Dev']) { const g = await newPhone(n); await g.page.goto(BASE + '#' + code); await g.page.type('#name', n); await g.page.click('[data-act=join]'); }
  await waitFor(async () => (await st(host)).players.filter((p) => p.connected).length === 4, 15000, 'joined');

  await tap(host, '[data-act=setGame][data-payload*=blackjack]');
  await sleep(300);
  await host.page.screenshot({ path: 'test/shots/30-bj-lobby.png', fullPage: true });
  await tap(host, '[data-act=start]');
  await waitFor(async () => { for (const p of phones) { const s = await st(p); if (!s.game || s.game.type !== 'blackjack') return false; } return true; }, 10000, 'bj started');

  let rounds = 0, taps = { bet: 0, hit: 0, stand: 0, double: 0, split: 0, skip: 0 }, shots = 0;
  const t0 = Date.now();
  while (rounds < 8 && Date.now() - t0 < 180000) {
    const g = (await st(host)).game;
    if (g.phase === 'between') {
      if (g.lastResult && g.lastResult.handNo === rounds + 1) {
        rounds++;
        if (rounds === 1) await phones[1].page.screenshot({ path: 'test/shots/32-bj-result.png', fullPage: true });
      }
      for (const ph of phones) {
        const s = await st(ph); const me = s.game.me;
        if (s.game.phase !== 'between' || me.bet || me.skipped) continue;
        if (s.game.stacks[s.you] < s.game.settings.minBet) { await tap(ph, '[data-act=rebuy]'); continue; }
        if (Math.random() < 0.1) { await tap(ph, '[data-act=skip]'); taps.skip++; continue; }
        // tap a couple of chips, then Bet
        await tap(ph, '[data-act=betSet][data-v="0"]');
        for (let k = 0; k < 1 + Math.floor(Math.random() * 3); k++) await tap(ph, `.chip-btn:nth-child(${1 + Math.floor(Math.random() * 2)})`);
        if (shots === 0 && ph === phones[2]) { await sleep(80); await ph.page.screenshot({ path: 'test/shots/31-bj-betting.png', fullPage: true }); shots = 1; }
        if (await tap(ph, '[data-act=bet]')) taps.bet++;
      }
    } else {
      for (const ph of phones) {
        const s = await st(ph); const me = s.game.me;
        if (!me || !me.legal) continue;
        const L = me.legal.find(Boolean); if (!L) continue;
        if (shots === 1 && L) { await ph.page.screenshot({ path: 'test/shots/33-bj-playing.png', fullPage: true }); shots = 2; }
        const sel = (t) => `[data-act=${t}][data-payload*='"hand":${L.index}']`;
        const r = Math.random();
        let t = 'stand';
        if (L.canSplit && r < 0.6) t = 'split';
        else if (L.canDouble && r < 0.25) t = 'double';
        else if (r < 0.5) t = 'hit';
        if (await tap(ph, sel(t))) taps[t]++;
      }
    }
    await sleep(150);
  }
  assert(rounds >= 8, 'played 8 rounds');
  // everyone sees the same final log
  const L0 = (await st(host)).game.log.length;
  for (const ph of phones) assert.strictEqual((await st(ph)).game.log.length, L0);
  console.log(`Blackjack: ${rounds} rounds on 4 phones, offline. Taps:`, JSON.stringify(taps));
  await phones[0].page.screenshot({ path: 'test/shots/34-bj-standings.png', fullPage: true });
  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'No page errors');
  await browser.close(); server.kill();
  try { fs.unlinkSync(path.join(ROOT, '.rooms.json')); } catch (e) {}
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('BJ E2E FAILED:', e); process.exit(1); });
