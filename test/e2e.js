// End-to-end: 7 headless Chrome "phones" (separate storage) play full games over real WebRTC.
const puppeteer = require('puppeteer-core');
const assert = require('assert');
const URL = 'http://127.0.0.1:8080/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];

(async () => {
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-features=WebRtcHideLocalIpsWithMdns', '--disable-dev-shm-usage'],
  });
  const phones = [];
  const errors = [];
  async function newPhone(label) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('dialog', (d) => d.accept());
    const ph = { label, page };
    phones.push(ph);
    return ph;
  }
  const st = (ph) => ph.page.evaluate(() => window.__lpg && window.__lpg.state);
  const act = (ph, type, payload) => ph.page.evaluate((t, p) => window.__lpg.act(t, p), type, payload);
  async function waitFor(fn, ms = 20000, what = 'condition') {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (await fn()) return; await sleep(150); }
    throw new Error('Timed out waiting for ' + what);
  }

  // --- host creates room through the real UI
  const host = await newPhone('host');
  await host.page.goto(URL);
  await host.page.screenshot({ path: 'test/shots/01-home.png' });
  await host.page.type('#name', 'Asha');
  await host.page.click('[data-act=host]');
  await waitFor(async () => (await st(host)) && (await host.page.evaluate(() => window.__lpg.net.status)) === 'online', 15000, 'host online');
  const code = (await st(host)).code;
  console.log('room', code);

  // --- guests join through the UI via invite link
  const names = ['Bilal', 'Chen', 'Dev', 'Esha', 'Farah', 'Gopal'];
  for (const n of names) {
    const g = await newPhone(n);
    await g.page.goto(URL + '#' + code);
    await g.page.type('#name', n);
    await g.page.click('[data-act=join]');
  }
  await waitFor(async () => { const s = await st(host); return s.players.length === 7 && s.players.every((p) => p.connected); }, 30000, 'all joined');
  console.log('7 phones connected');
  await host.page.screenshot({ path: 'test/shots/02-lobby.png', fullPage: true });

  // duplicate name rejected
  const dup = await newPhone('dup');
  await dup.page.goto(URL + '#' + code); await dup.page.type('#name', 'chen'); await dup.page.click('[data-act=join]');
  await waitFor(async () => (await dup.page.evaluate(() => document.body.innerText)).includes('already taken'), 15000, 'dup rejected');
  phones.pop(); await dup.page.close();
  console.log('duplicate name rejected');

  async function botStep() {
    let acted = 0;
    for (const ph of phones) {
      const s = await st(ph); if (!s || !s.game) continue;
      const g = s.game, me = g.me, you = s.you;
      if (!me || g.phase === 'over' || !g.alive[you]) continue;
      if (g.type === 'sh') {
        const pres = you === g.president, chan = you === g.chancellor;
        const others = g.order.filter((id) => g.alive[id] && id !== you);
        let a = null;
        if (g.phase === 'nominate' && pres) a = ['nominate', { target: pick(g.eligible) }];
        else if (g.phase === 'vote' && me.vote === null) a = ['vote', { ja: Math.random() < 0.65 }];
        else if (g.phase === 'pres_legislate' && me.hand) a = ['presDiscard', { index: 0 }];
        else if (g.phase === 'chan_legislate' && me.hand) a = ['chanEnact', { index: Math.floor(Math.random() * 2) }];
        else if (g.phase === 'veto' && pres) a = ['vetoReply', { accept: false }];
        else if (g.phase === 'power' && pres) {
          a = { peek: ['peekDone', {}], investigate: ['investigate', { target: pick(g.investigable) }], special: ['special', { target: pick(others) }], kill: ['kill', { target: pick(others) }] }[g.power];
        }
        if (a) { const err = await act(ph, a[0], a[1]); if (err) console.log('  sh err', ph.label, a[0], err); acted++; }
      } else {
        if (g.phase === 'night' && !me.night) { await act(ph, 'night', { target: pick(me.targets) }); acted++; }
        if (g.phase === 'day' && !(g.dayVotes || {})[you]) {
          await act(ph, 'dayVote', { target: pick(g.order.filter((id) => g.alive[id] && id !== you).concat('skip')) }); acted++;
        }
      }
    }
    return acted;
  }
  async function playToEnd(maxMs, hooks = {}) {
    const t0 = Date.now(); let steps = 0;
    while (Date.now() - t0 < maxMs) {
      const s = await st(host);
      if (s.game.phase === 'over') return s;
      if (hooks[steps]) await hooks[steps]();
      await botStep(); steps++;
      await sleep(120);
    }
    throw new Error('game did not finish');
  }
  // Every phone must see the same public state as the host
  async function checkConsistent() {
    const hs = (await st(host)).game;
    for (const ph of phones) {
      const s = await st(ph);
      assert.strictEqual(s.game.phase, hs.phase, ph.label + ' phase mismatch');
      assert.strictEqual(s.game.log.length, hs.log.length, ph.label + ' log mismatch');
    }
  }

  // ---------------- MAFIA ----------------
  await host.page.click('[data-act=setGame][data-payload*=mafia]');
  await sleep(300);
  await host.page.click('[data-act=start]');
  await waitFor(async () => { for (const p of phones) { const s = await st(p); if (!s.game) return false; } return true; }, 10000, 'mafia started');
  // Hidden info: only mafia see teammates; non-dead guests can't see roles
  for (const ph of phones) {
    const g = (await st(ph)).game;
    assert(g.me.role);
    if (g.me.role !== 'mafia') assert.strictEqual(g.me.team.length, 0);
    assert.strictEqual(Object.keys(g.roles).length, 0, 'no roles leaked at start');
  }
  await phones[2].page.click('[data-act=toggleRole]');
  await phones[2].page.screenshot({ path: 'test/shots/03-mafia-night.png', fullPage: true });

  const guest = phones[3];
  const pidBefore = (await st(guest)).you;
  const mafia = await playToEnd(120000, {
    1: async () => { // guest phone refreshes mid-game
      await guest.page.reload();
      await waitFor(async () => { const s = await st(guest); return s && s.game && s.you === pidBefore; }, 20000, 'guest rejoin');
      console.log('guest reload: rejoined same seat');
    },
  });
  await checkConsistent();
  console.log('Mafia finished:', mafia.game.winner, '-', mafia.game.winReason, `(${mafia.game.log.length} log lines)`);
  await phones[1].page.screenshot({ path: 'test/shots/04-mafia-over.png', fullPage: true });

  // ---------------- SECRET HITLER ----------------
  await act(host, 'endGame', {});
  await act(host, 'setGame', { game: 'sh' });
  await act(host, 'start', {});
  await waitFor(async () => { for (const p of phones) { const s = await st(p); if (!s.game || s.game.type !== 'sh') return false; } return true; }, 10000, 'sh started');
  for (const ph of phones) {
    const g = (await st(ph)).game;
    if (g.me.role === 'liberal') assert.strictEqual(g.me.team.length, 0);
    if (g.me.role === 'fascist') assert.strictEqual(g.me.team.length, 2, 'fascist sees fascist+hitler (7p)');
    if (g.me.role === 'hitler') assert.strictEqual(g.me.team.length, 0, 'hitler blind in 7p');
    assert.strictEqual(g.roles, null);
  }
  // screenshot of a vote screen with a role card open
  const lib = (await Promise.all(phones.map(async (p) => [p, (await st(p)).game]))).find(([, g]) => g.me.role === 'liberal')[0];
  const fas = (await Promise.all(phones.map(async (p) => [p, (await st(p)).game]))).find(([, g]) => g.me.role === 'fascist')[0];
  let shots = 0;
  const shHooks = {
    2: async () => { // HOST phone refreshes mid-game: everyone must reconnect and continue
      const logLen = (await st(host)).game.log.length;
      await host.page.reload();
      await waitFor(async () => { const s = await st(host); return s && s.game && s.game.log.length === logLen && s.players.every((p) => p.connected); }, 45000, 'host restore + guests reconnect');
      console.log('host reload: game restored, all 6 guests reconnected');
    },
  };
  const t0 = Date.now();
  while (true) {
    const s = await st(host);
    if (s.game.phase === 'over') break;
    if (Date.now() - t0 > 180000) throw new Error('SH did not finish');
    const step = Math.floor((Date.now() - t0) / 400);
    if (shHooks[step]) { const h = shHooks[step]; delete shHooks[step]; await h(); }
    // capture UI screens as they come up
    const pres = phones.find((p) => p.lastYou === s.game.president);
    if (s.game.phase === 'vote' && shots === 0) {
      await lib.page.evaluate(() => document.querySelector('[data-act=toggleRole]').click());
      await sleep(100);
      await lib.page.screenshot({ path: 'test/shots/05-sh-vote.png', fullPage: true });
      await fas.page.evaluate(() => document.querySelector('[data-act=toggleRole]').click());
      await sleep(100);
      await fas.page.screenshot({ path: 'test/shots/06-sh-fascist-role.png' });
      shots++;
    }
    if (s.game.phase === 'pres_legislate' && shots === 1) {
      for (const p of phones) { const ps = await st(p); if (ps.you === ps.game.president) { await p.page.screenshot({ path: 'test/shots/07-sh-president-hand.png', fullPage: true }); break; } }
      shots++;
    }
    await botStep();
    await sleep(120);
  }
  await checkConsistent();
  const sh = await st(host);
  console.log('Secret Hitler finished:', sh.game.winner, '-', sh.game.winReason, `L${sh.game.lib} F${sh.game.fas}`);
  await phones[4].page.screenshot({ path: 'test/shots/08-sh-over.png', fullPage: true });

  // kick + leave in lobby
  await act(host, 'endGame', {});
  const leaver = phones[6];
  await leaver.page.evaluate(() => document.querySelector('[data-act=leave]').click());
  await waitFor(async () => (await st(host)).players.length === 6, 10000, 'leave');
  await waitFor(async () => !!(await leaver.page.$('#name')), 10000, 'leaver back home');
  console.log('leave works');

  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'No page errors');
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('E2E FAILED:', e); process.exit(1); });
