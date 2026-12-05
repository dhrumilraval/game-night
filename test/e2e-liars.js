// 4 headless phones play Liar's Deck to the end by tapping real buttons (offline server, internet blocked).
const puppeteer = require('puppeteer-core');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const PORT = 8125;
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
  await tap(host, '[data-act=setGame][data-payload*=liars]'); await sleep(300);
  await host.page.screenshot({ path: 'test/shots/40-liars-lobby.png', fullPage: true });

  const taps = { play: 0, call: 0, pull: 0 };
  let games = 0, shots = new Set();
  for (let game = 0; game < 2; game++) {
    await tap(host, '[data-act=start]');
    await waitFor(async () => { for (const p of phones) { const s = await st(p); if (!s.game || s.game.type !== 'liars' || s.game.phase === 'over') return false; } return true; }, 10000, 'liars started');
    if (game === 1) { // Dev walks away; the host takes him out of the game from the host tools
      const dev = phones.pop();
      await dev.page.close();
      await waitFor(async () => !(await st(host)).players.find((p) => p.name === 'Dev').connected, 15000, 'Dev shown as disconnected');
      await tap(host, '.removebox summary');
      await waitFor(() => host.page.evaluate(() => !!document.querySelector('.removebox[open] [data-act=dropPlayer]')), 5000, 'remove list');
      await host.page.screenshot({ path: 'test/shots/45-host-remove-player.png', fullPage: true });
      const devId = (await st(host)).players.find((p) => p.name === 'Dev').id;
      assert(await tap(host, `.removebox [data-act=dropPlayer][data-payload*="${devId}"]`), 'tap remove Dev');
      await waitFor(async () => { const g = (await st(phones[1])).game; return g.left && g.left[devId] && !g.alive[devId]; }, 8000, 'Dev removed on every phone');
      console.log('Host removed Dev (walked away) mid-game; the other 3 carry on');
    }
    const t0 = Date.now();
    while (true) {
      const g = (await st(host)).game;
      if (g.phase === 'over') break;
      if (Date.now() - t0 > 150000) throw new Error('game too long');
      for (const ph of phones) {
        const s = await st(ph); const lg = s.game;
        if (lg.turn !== s.you || lg.phase === 'over') continue;
        if (lg.phase === 'roulette') {
          if (!shots.has('roulette')) { await ph.page.screenshot({ path: 'test/shots/42-liars-trigger.png', fullPage: true }); shots.add('roulette'); }
          if (await tap(ph, '[data-act=pull]')) taps.pull++;
        } else if (lg.me.mustCall || (lg.me.canCall && Math.random() < 0.4)) {
          if (await tap(ph, '[data-act=call]')) taps.call++;
        } else {
          const n = 1 + Math.floor(Math.random() * Math.min(3, lg.me.hand.length));
          for (let i = 0; i < n; i++) await tap(ph, `[data-act=lpick][data-v="${i}"]`);
          if (!shots.has('play') && lg.lastPlay) { await sleep(60); await ph.page.screenshot({ path: 'test/shots/41-liars-turn.png', fullPage: true }); shots.add('play'); }
          if (await tap(ph, '[data-act=play]')) taps.play++;
        }
        if (!shots.has('reveal')) {
          const s2 = await st(phones[2]);
          if (s2.game.shot && s2.game.phase === 'play') { await phones[2].page.screenshot({ path: 'test/shots/43-liars-after.png', fullPage: true }); shots.add('reveal'); }
        }
        break;
      }
      await sleep(120);
    }
    const g = (await st(host)).game;
    for (const ph of phones) assert.strictEqual((await st(ph)).game.log.length, g.log.length, 'in sync');
    games++;
    console.log(`Game ${games}: ${g.winReason} (${g.round} rounds)`);
    if (game === 0) await phones[1].page.screenshot({ path: 'test/shots/44-liars-over.png', fullPage: true });
  }
  console.log('Taps:', JSON.stringify(taps));
  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'No page errors');
  await browser.close(); server.kill();
  try { fs.unlinkSync(path.join(ROOT, '.rooms.json')); } catch (e) {}
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('LIARS E2E FAILED:', e); process.exit(1); });
