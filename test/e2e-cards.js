// 5 headless phones play Texas Hold'em and Teen Patti over real WebRTC, partly by tapping real buttons.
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
  const act = (ph, type, payload) => ph.page.evaluate((t, p) => window.__lpg.act(t, p), type, payload);
  const tap = (ph, sel) => ph.page.evaluate((s) => { const b = document.querySelector(s); if (!b || b.disabled) return false; b.click(); return true; }, sel);
  async function waitFor(fn, ms = 20000, what = 'condition') {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (await fn()) return; await sleep(150); }
    throw new Error('Timed out waiting for ' + what);
  }
  const chipsTotal = (g) => Object.values(g.stacks).reduce((a, b) => a + b, 0) + (g.hand ? g.hand.pot : 0);
  const bought = (g) => Object.values(g.buyins).reduce((a, b) => a + b, 0) * g.settings.stack;

  const host = await newPhone('host');
  await host.page.goto(URL);
  await host.page.type('#name', 'Asha');
  await host.page.click('[data-act=host]');
  await waitFor(async () => (await host.page.evaluate(() => window.__lpg.net.status)) === 'online', 15000, 'host online');
  const code = (await st(host)).code;
  for (const n of ['Bilal', 'Chen', 'Dev', 'Esha']) {
    const g = await newPhone(n);
    await g.page.goto(URL + '#' + code); await g.page.type('#name', n); await g.page.click('[data-act=join]');
  }
  await waitFor(async () => { const s = await st(host); return s.players.length === 5 && s.players.every((p) => p.connected); }, 30000, 'all joined');
  console.log('5 phones connected to room', code);

  // host changes settings through the real lobby controls
  await host.page.click('[data-act=setGame][data-payload*=poker]');
  await sleep(300);
  await host.page.select('select[data-opt=mode]', 'cash');   // this test exercises rebuys
  await sleep(300);
  await host.page.select('select[data-opt=blinds]', '25/50');
  await sleep(300);
  assert.strictEqual((await st(phones[2])).settings.poker.blinds, '25/50', 'guest sees settings change');
  await host.page.screenshot({ path: 'test/shots/10-lobby-games.png', fullPage: true });

  let uiTaps = 0;
  async function pokerBots(maxHands) {
    let hands = 0, shot = 0;
    const t0 = Date.now();
    while (hands < maxHands && Date.now() - t0 < 150000) {
      const hs = await st(host); const g = hs.game;
      assert.strictEqual(chipsTotal(g), bought(g), 'chips conserved');
      if (g.phase === 'between') {
        if (shot === 0 && g.lastResult) { await phones[1].page.screenshot({ path: 'test/shots/13-poker-result.png', fullPage: true }); shot = 1; }
        hands++;
        for (const ph of phones) { const ps = await st(ph); if (ps.game.stacks[ps.you] < ps.game.settings.stack / 2) await act(ph, 'rebuy', {}); }
        const dealer = pick(phones);
        if (!(await tap(dealer, '[data-act=deal]'))) await act(dealer, 'deal', {});
        await sleep(300); continue;
      }
      for (const ph of phones) {
        const s = await st(ph);
        if (!s.game.hand || s.game.hand.turn !== s.you) continue;
        const L = s.game.me.legal;
        assert(L, 'legal moves present on my turn');
        if (s.game.hand.street === 'flop' && shot < 2) {
          await ph.page.screenshot({ path: 'test/shots/11-poker-turn.png', fullPage: true }); shot = Math.max(shot, 1); shot = 2;
        }
        const r = Math.random();
        // tap real buttons most of the time
        if (r < 0.1) { await tap(ph, '[data-act=fold]'); }
        else if (r < 0.75) { (await tap(ph, '[data-act=check]')) || (await tap(ph, '[data-act=call]')); }
        else if (L.canRaise) { await tap(ph, '[data-act=raiseToggle]'); await sleep(80); await tap(ph, '[data-act=raiseSet]:nth-child(2)'); await sleep(80); (await tap(ph, '[data-act=raise]')) || (await tap(ph, '[data-act=allin]')); }
        else { (await tap(ph, '[data-act=check]')) || (await tap(ph, '[data-act=call]')); }
        uiTaps++;
        break;
      }
      await sleep(150);
    }
    return hands;
  }

  await host.page.click('[data-act=start]');
  await waitFor(async () => { for (const p of phones) { const s = await st(p); if (!s.game || !s.game.hand) return false; } return true; }, 10000, 'poker dealt');
  // privacy: nobody sees anyone else's hole cards
  const holes = await Promise.all(phones.map(async (p) => JSON.stringify((await st(p)).game.me.hole)));
  assert.strictEqual(new Set(holes).size, 5, 'each phone has its own hole cards');
  for (const p of phones) { const s = await st(p); assert(!JSON.stringify(s.game.hand).includes(JSON.parse(holes[(phones.indexOf(p) + 1) % 5])[0] + '"]')); }
  const h1 = await pokerBots(3);
  // host refreshes in the middle of a hand
  await waitFor(async () => (await st(host)).game.phase === 'hand', 20000, 'hand running');
  const before = (await st(host)).game.log.length;
  await host.page.reload();
  await waitFor(async () => { const s = await st(host); return s && s.game && s.game.log.length === before && s.players.every((p) => p.connected); }, 45000, 'host restore mid-hand');
  console.log('host reload mid-hand: restored and everyone reconnected');
  const h2 = await pokerBots(4);
  console.log(`Hold'em: ${h1 + h2} hands played, ${uiTaps} moves made by tapping buttons`);

  // ---------------- TEEN PATTI ----------------
  await act(host, 'endGame', {});
  await act(host, 'setGame', { game: 'teenpatti' });
  await act(host, 'setOpt', { game: 'teenpatti', key: 'mode', value: 'cash' });
  await act(host, 'start', {});
  await waitFor(async () => { for (const p of phones) { const s = await st(p); if (!s.game || s.game.type !== 'teenpatti') return false; } return true; }, 10000, 'tp started');
  for (const p of phones) assert.strictEqual((await st(p)).game.me.cards, null, 'cards hidden until seen');
  let tpHands = 0, tpDockChecked = false, seenShot = false, sideshows = 0, shot2 = false;
  const t0 = Date.now();
  while (tpHands < 6 && Date.now() - t0 < 150000) {
    const g = (await st(host)).game;
    assert.strictEqual(chipsTotal(g), bought(g), 'tp chips conserved');
    if (g.phase === 'between') {
      if (!shot2 && g.lastResult && !g.lastResult.byFold) { await phones[3].page.screenshot({ path: 'test/shots/15-tp-result.png', fullPage: true }); shot2 = true; }
      tpHands++; await act(pick(phones), 'deal', {}); await sleep(300); continue;
    }
    for (const ph of phones) {
      const s = await st(ph); const me = s.game.me, h = s.game.hand;
      if (!h) break;
      if (me.sideshowFrom) { await tap(ph, Math.random() < 0.6 ? '[data-act=sideshowReply][data-payload*=true]' : '[data-act=sideshowReply][data-payload*=false]'); sideshows++; break; }
      if (h.turn !== s.you) continue;
      if (!tpDockChecked) { // Pack | Chaal | Raise in one row, pinned to the bottom, visible without scrolling
        const bar = await ph.page.evaluate(() => {
          const d = document.querySelector('.dock.mine'); if (!d) return null;
          const b = [...d.querySelectorAll('.row3 button')].map((x) => { const q = x.getBoundingClientRect(); return { act: x.dataset.act, top: Math.round(q.top), bottom: q.bottom }; });
          return { pos: getComputedStyle(d).position, vh: innerHeight, b };
        });
        assert(bar && bar.pos === 'fixed', 'teen patti action bar pinned');
        assert.strictEqual(bar.b[0].act, 'pack'); assert.strictEqual(bar.b[1].act, 'bet');
        assert(new Set(bar.b.map((x) => x.top)).size === 1 && bar.b.every((x) => x.bottom <= bar.vh), 'one row, on screen');
        await ph.page.screenshot({ path: 'test/shots/16-tp-dock.png' });
        tpDockChecked = true;
      }
      if (!me.seen && Math.random() < 0.4) {
        await tap(ph, '[data-act=see]');
        await waitFor(async () => (await st(ph)).game.me.cards, 5000, 'cards revealed');
        if (!seenShot) { await sleep(100); await ph.page.screenshot({ path: 'test/shots/14-tp-turn.png', fullPage: true }); seenShot = true; }
      }
      const r = Math.random();
      if (r < 0.12) await tap(ph, '[data-act=pack]');
      else if (r < 0.3 && (await tap(ph, '[data-act=sideshow]'))) {}
      else if (r < 0.4 && (await tap(ph, '[data-act=show]'))) {}
      else if (r < 0.55 && (await tap(ph, '[data-act=bet][data-payload*=true]'))) {}
      else await tap(ph, '[data-act=bet][data-payload*=false]');
      break;
    }
    await sleep(150);
  }
  console.log(`Teen Patti: ${tpHands} hands played, ${sideshows} side-show answers tapped`);
  await phones[0].page.screenshot({ path: 'test/shots/16-tp-standings.png', fullPage: true });

  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'No page errors');
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('E2E FAILED:', e); process.exit(1); });
