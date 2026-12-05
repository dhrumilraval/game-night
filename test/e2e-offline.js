// Offline mode: server.js + 6 phones, every request to anywhere except the server is blocked.
// Plays all four games and restarts the server mid-game.
const puppeteer = require('puppeteer-core');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const PORT = 8123;
const BASE = `http://127.0.0.1:${PORT}/`;
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];

let server;
function startServer() {
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) } });
  server.stdout.on('data', (d) => process.env.VERBOSE && process.stdout.write('[server] ' + d));
  server.stderr.on('data', (d) => process.stdout.write('[server!] ' + d));
  return new Promise((r) => server.stdout.once('data', () => r()));
}

(async () => {
  try { fs.unlinkSync(path.join(ROOT, '.rooms.json')); } catch (e) {}
  await startServer();
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const phones = [], errors = [], blocked = new Set();
  async function newPhone(label) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.url().startsWith(BASE) || req.url().startsWith('data:')) return req.continue();
      blocked.add(new URL(req.url()).host); req.abort('internetdisconnected');
    });
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('dialog', (d) => d.accept());
    const ph = { label, page }; phones.push(ph); return ph;
  }
  const st = (ph) => ph.page.evaluate(() => window.__lpg && window.__lpg.state);
  const act = (ph, type, payload) => ph.page.evaluate((t, p) => window.__lpg.act(t, p), type, payload);
  async function waitFor(fn, ms = 20000, what = 'condition') {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { try { if (await fn()) return; } catch (e) {} await sleep(150); }
    throw new Error('Timed out waiting for ' + what);
  }

  const host = await newPhone('host');
  const t0 = Date.now();
  await host.page.goto(BASE);
  console.log(`page loaded offline in ${Date.now() - t0} ms; offline banner shown:`, await host.page.evaluate(() => !!document.querySelector('.pill-ok')));
  await host.page.screenshot({ path: 'test/shots/20-offline-home.png' });
  await host.page.type('#name', 'Asha');
  await host.page.click('[data-act=host]');
  await waitFor(async () => (await st(host)) && (await st(host)).code, 10000, 'room created');
  const code = (await st(host)).code;
  for (const n of ['Bilal', 'Chen', 'Dev', 'Esha', 'Farah']) {
    const g = await newPhone(n);
    await g.page.goto(BASE + '#' + code); await g.page.type('#name', n); await g.page.click('[data-act=join]');
  }
  await waitFor(async () => { const s = await st(host); return s.players.length === 6 && s.players.every((p) => p.connected); }, 20000, 'all joined');
  console.log('6 phones joined room', code, 'with no internet');
  await host.page.screenshot({ path: 'test/shots/21-offline-lobby.png', fullPage: true });

  // Generic bot for every game: each phone makes its move if it has one
  async function step() {
    for (const ph of phones) {
      const s = await st(ph); if (!s || !s.game) continue;
      const g = s.game, me = g.me, you = s.you;
      if (!me) continue;
      if (g.type === 'sh') {
        if (g.phase === 'over' || !g.alive[you]) continue;
        const pres = you === g.president, others = g.order.filter((id) => g.alive[id] && id !== you);
        if (g.phase === 'nominate' && pres) await act(ph, 'nominate', { target: pick(g.eligible) });
        else if (g.phase === 'vote' && me.vote === null) await act(ph, 'vote', { ja: Math.random() < 0.7 });
        else if (g.phase === 'pres_legislate' && me.hand) await act(ph, 'presDiscard', { index: 0 });
        else if (g.phase === 'chan_legislate' && me.hand) await act(ph, 'chanEnact', { index: 1 });
        else if (g.phase === 'veto' && pres) await act(ph, 'vetoReply', { accept: false });
        else if (g.phase === 'power' && pres) {
          const a = { peek: ['peekDone', {}], investigate: ['investigate', { target: pick(g.investigable) }], special: ['special', { target: pick(others) }], kill: ['kill', { target: pick(others) }] }[g.power];
          await act(ph, a[0], a[1]);
        }
      } else if (g.type === 'mafia') {
        if (g.phase === 'over' || !g.alive[you]) continue;
        if (g.phase === 'night' && !me.night) await act(ph, 'night', { target: pick(me.targets) });
        if (g.phase === 'day' && !(g.dayVotes || {})[you]) await act(ph, 'dayVote', { target: pick(g.order.filter((id) => g.alive[id] && id !== you).concat('skip')) });
      } else if (g.type === 'poker') {
        if (g.phase === 'between') { if (ph === phones[0]) await act(ph, 'deal', {}); continue; }
        const L = me.legal; if (!L) continue;
        await act(ph, L.canCheck ? 'check' : Math.random() < 0.15 ? 'fold' : 'call', {});
      } else if (g.type === 'teenpatti') {
        if (g.phase === 'between') { if (ph === phones[0]) await act(ph, 'deal', {}); continue; }
        if (me.sideshowFrom) { await act(ph, 'sideshowReply', { accept: true }); continue; }
        const L = me.legal; if (!L) continue;
        if (!L.seen && Math.random() < 0.4) await act(ph, 'see', {});
        const r = Math.random();
        if (r < 0.15) await act(ph, 'pack', {}); else if (r < 0.25 && L.canShow) await act(ph, 'show', {}); else await act(ph, 'bet', { raise: r > 0.8 && L.canRaise });
      }
    }
  }
  async function play(game, until, ms = 120000, hook) {
    await act(host, 'setGame', { game });
    if (game === 'poker' || game === 'teenpatti') await act(host, 'setOpt', { game, key: 'mode', value: 'cash' });
    await act(host, 'start', {});
    const t = Date.now(); let n = 0;
    while (!(await until((await st(host)).game))) {
      if (Date.now() - t > ms) throw new Error(game + ' did not finish');
      if (hook && n === 3) await hook();
      await step(); n++; await sleep(60);
    }
    const g = (await st(host)).game;
    for (const ph of phones) assert.strictEqual((await st(ph)).game.log.length, g.log.length, ph.label + ' out of sync');
    return g;
  }

  // Secret Hitler, with a server restart in the middle
  const sh = await play('sh', (g) => g.phase === 'over', 150000, async () => {
    const before = (await st(host)).game.log.length;
    server.kill('SIGTERM'); await sleep(900);
    await waitFor(async () => (await host.page.evaluate(() => window.__lpg.net.status)) !== 'online', 10000, 'phones notice the server is down');
    await startServer();
    await waitFor(async () => {
      for (const ph of phones) { const s = await st(ph); if (!s.game || s.game.log.length !== before) return false; if ((await ph.page.evaluate(() => window.__lpg.net.status)) !== 'online') return false; }
      return true;
    }, 30000, 'everyone reconnected after server restart');
    console.log('server restarted mid-game: game restored and all 6 phones reconnected on their own');
  });
  console.log('Secret Hitler finished:', sh.winReason);
  await act(host, 'endGame', {});
  const mafia = await play('mafia', (g) => g.phase === 'over');
  console.log('Mafia finished:', mafia.winReason);
  await act(host, 'endGame', {});
  let pokerHands = 0;
  await play('poker', (g) => { if (g.phase === 'between') pokerHands = g.handNo; return g.handNo >= 4 && g.phase === 'between'; });
  console.log(`Hold’em: ${pokerHands} hands`);
  await phones[2].page.screenshot({ path: 'test/shots/22-offline-poker.png', fullPage: true });
  await act(host, 'endGame', {});
  await play('teenpatti', (g) => g.handNo >= 4 && g.phase === 'between');
  console.log('Teen Patti: 4 hands');

  // a phone that locks its screen (page reload) comes straight back
  const pid = (await st(phones[4])).you;
  await phones[4].page.reload();
  await waitFor(async () => { const s = await st(phones[4]); return s && s.you === pid && s.game; }, 10000, 'phone rejoin');
  console.log('phone reload: rejoined same seat');

  // host closes the room → everyone goes home
  await host.page.evaluate(() => { window.__lpg.act('endGame', {}); });
  await sleep(300);
  await host.page.evaluate(() => document.querySelector('[data-act=closeRoom]').click());
  await waitFor(async () => (await phones[3].page.evaluate(() => document.body.innerText)).includes('closed the room'), 10000, 'close room');
  console.log('close room: everyone sent home');

  console.log('Outside hosts blocked (never reached):', [...blocked].join(', ') || 'none requested');
  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'No page errors');
  await browser.close(); server.kill();
  try { fs.unlinkSync(path.join(ROOT, '.rooms.json')); } catch (e) {}
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('OFFLINE E2E FAILED:', e); try { server.kill(); } catch (er) {} process.exit(1); });
