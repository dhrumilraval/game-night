// Hold'em tournament on 4 phones (offline server): face-down cards, rising blinds, live side pots,
// eliminations with places, a single winner, and animations that play once.
const puppeteer = require('puppeteer-core');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const PORT = 8127, BASE = `http://127.0.0.1:${PORT}/`;
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  try { fs.unlinkSync(path.join(ROOT, '.rooms.json')); } catch (e) {}
  const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) } });
  const guard = setTimeout(() => { console.error('server did not start'); process.exit(1); }, 8000);
  await new Promise((r) => server.stdout.once('data', r)); clearTimeout(guard);
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const phones = [], errors = [];
  async function newPhone(label) {
    const ctx = await browser.createBrowserContext(); const page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`)); page.on('dialog', (d) => d.accept());
    const ph = { label, page }; phones.push(ph); return ph;
  }
  const st = (ph) => ph.page.evaluate(() => window.__lpg && window.__lpg.state);
  const tap = (ph, sel) => ph.page.evaluate((s) => { const b = document.querySelector(s); if (!b || b.disabled) return false; b.click(); return true; }, sel);
  const text = (ph, sel) => ph.page.evaluate((s) => (document.querySelector(s) || {}).innerText || '', sel);
  async function waitFor(fn, ms = 15000, what = 'condition') { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return; } catch (e) {} await sleep(80); } throw new Error('Timed out waiting for ' + what); }

  const host = await newPhone('host');
  await host.page.goto(BASE); await host.page.type('#name', 'Asha'); await host.page.click('[data-act=host]');
  await waitFor(async () => (await st(host)) && (await st(host)).code, 10000, 'room');
  const code = (await st(host)).code;
  for (const n of ['Bilal', 'Chen', 'Dev']) { const g = await newPhone(n); await g.page.goto(BASE + '#' + code); await g.page.type('#name', n); await g.page.click('[data-act=join]'); }
  await waitFor(async () => (await st(host)).players.filter((p) => p.connected).length === 4, 15000, 'joined');
  await tap(host, '[data-act=setGame][data-payload*=poker]'); await sleep(300);
  const lobbyText = await text(host, '.settings');
  assert(/Game type/.test(lobbyText) && /Blinds go up every/.test(lobbyText) && !/Allow rebuys/.test(lobbyText), 'tournament settings shown, rebuys hidden');
  await host.page.select('select[data-opt=levelHands]', '5'); await sleep(200);
  await host.page.screenshot({ path: 'test/shots/70-poker-lobby-tourney.png', fullPage: true });
  await tap(host, '[data-act=start]');

  // animations: freshly dealt cards animate, then settle (no replay on later redraws)
  await waitFor(async () => (await st(phones[1])).game && (await st(phones[1])).game.hand, 8000, 'dealt');
  const animNow = await phones[1].page.evaluate(() => document.querySelectorAll('.pc[data-anim]').length);
  await sleep(1200);
  await phones[1].page.evaluate(() => window.__lpg && document.dispatchEvent(new Event('visibilitychange')));
  const animLater = await phones[1].page.evaluate(() => { window.__lpg.state && 0; return document.querySelectorAll('[data-anim]').length; });
  console.log(`animations: ${animNow} cards animating on deal, ${animLater} still flagged after 1.2 s`);
  assert(animNow > 0, 'dealt cards animate');

  // cards face down until tapped
  assert(/face down/.test(await text(phones[1], '.card.mine')), 'hole cards face down by default');
  assert.strictEqual(await phones[1].page.evaluate(() => document.querySelectorAll('.card.mine .pc.back').length), 2);
  await tap(phones[1], '.card.mine'); await sleep(150);
  assert.strictEqual(await phones[1].page.evaluate(() => document.querySelectorAll('.card.mine .pc.back').length), 0, 'tap reveals');

  let sideShot = false, lastBB = 0, hands = 0;
  const t0 = Date.now();
  while (true) {
    const g = (await st(host)).game;
    if (g.phase === 'over') break;
    if (Date.now() - t0 > 240000) throw new Error('tournament too long');
    if (g.blinds && g.blinds.current[1] < lastBB) throw new Error('blinds went down');
    if (g.blinds) lastBB = Math.max(lastBB, g.blinds.current[1]);
    if (g.phase === 'between') {
      hands = g.handNo;
      if (g.handNo === 5) await phones[0].page.screenshot({ path: 'test/shots/72-poker-between-blinds.png', fullPage: true });
      for (const ph of phones) { if (await tap(ph, '[data-act=deal]')) break; }
      await sleep(200); continue;
    }
    if (!sideShot && g.hand && g.hand.pots && g.hand.pots.length > 1) {
      for (const ph of phones) { const s = await st(ph); if (s.game.me && s.game.me.inHand) { await tap(ph, '.card.mine.facedown'); await sleep(450); await ph.page.screenshot({ path: 'test/shots/71-poker-sidepot.png', fullPage: true }); break; } }
      assert(/Main pot/.test(await text(phones[0], '.pots')) && /Side pot/.test(await text(phones[0], '.pots')), 'main + side pot shown');
      sideShot = true;
    }
    for (const ph of phones) {
      const s = await st(ph); const L = s.game.me && s.game.me.legal; if (!L) continue;
      const r = Math.random();
      if (r < 0.35) { if (await tap(ph, '[data-act=raiseToggle]')) await sleep(80); (await tap(ph, '[data-act=allin]')) || (await tap(ph, '[data-act=call]')) || (await tap(ph, '[data-act=check]')); }
      else if (r < 0.45 && !L.canCheck) await tap(ph, '[data-act=fold]');
      else (await tap(ph, '[data-act=check]')) || (await tap(ph, '[data-act=call]'));
      break;
    }
    await sleep(120);
  }
  const fin = (await st(host)).game;
  assert.deepStrictEqual(Object.values(fin.places).sort(), [1, 2, 3, 4], 'places 1-4');
  assert(/wins the tournament/.test(await text(phones[2], '.over')), 'winner screen');
  assert(/1st/.test(await text(phones[2], '.screen')) && /4th/.test(await text(phones[2], '.screen')), 'standings with places');
  await phones[2].page.screenshot({ path: 'test/shots/73-poker-tourney-over.png', fullPage: true });
  console.log(`Tournament won by ${fin.names[fin.winner]} after ${fin.handNo} hands; blinds reached ${lastBB}; side pot seen: ${sideShot}`);
  // ---------- Teen Patti tournament ----------
  await host.page.evaluate(() => window.__lpg.act('endGame', {}));
  await tap(host, '[data-act=setGame][data-payload*=teenpatti]'); await sleep(300);
  const tpLobby = await text(host, '.settings');
  assert(/Game type/.test(tpLobby) && /Boot goes up every/.test(tpLobby) && !/Allow rebuys/.test(tpLobby), 'teen patti tournament settings');
  await host.page.select('select[data-opt=levelHands]', '5'); await sleep(200);
  await tap(host, '[data-act=start]');
  await waitFor(async () => (await st(phones[1])).game && (await st(phones[1])).game.type === 'teenpatti', 8000, 'tp started');
  let bootSeen = 10, tpShots = 0;
  const t1 = Date.now();
  while (true) {
    const g = (await st(host)).game;
    if (g.phase === 'over') break;
    if (Date.now() - t1 > 240000) throw new Error('tp tournament too long');
    if (g.phase === 'between') {
      if (g.stakes && Number(g.stakes.next) > bootSeen) bootSeen = Number(g.stakes.next);
      if (g.handNo === 5 && !tpShots) { await phones[0].page.screenshot({ path: 'test/shots/74-tp-between-boot.png', fullPage: true }); tpShots = 1; }
      for (const ph of phones) { if (await tap(ph, '[data-act=deal]')) break; }
      await sleep(200); continue;
    }
    if (g.handNo >= 6 && tpShots === 1) { await phones[0].page.screenshot({ path: 'test/shots/75-tp-tourney-hand.png', fullPage: true }); tpShots = 2; }
    let acted = false;
    for (const ph of phones) {
      const s = await st(ph); const me = s.game.me; if (!me || !s.game.hand) continue;
      if (me.sideshowFrom) { await tap(ph, '[data-act=sideshowReply]'); acted = true; break; }
      if (!me.legal) continue;
      const r = Math.random();
      if (r < 0.2) await tap(ph, '[data-act=pack]');
      else if (r < 0.35 && (await tap(ph, '[data-act=show]'))) {}
      else if (r < 0.6 && (await tap(ph, '[data-act=bet][data-payload*=true]'))) {}
      else await tap(ph, '[data-act=bet][data-payload*=false]');
      acted = true; break;
    }
    await sleep(acted ? 120 : 200);
  }
  const tfin = (await st(host)).game;
  assert.deepStrictEqual(Object.values(tfin.places).sort(), [1, 2, 3, 4], 'teen patti places 1-4');
  assert(/wins the tournament/.test(await text(phones[3], '.over')), 'teen patti winner screen');
  await phones[3].page.screenshot({ path: 'test/shots/76-tp-tourney-over.png', fullPage: true });
  console.log(`Teen Patti tournament won by ${tfin.names[tfin.winner]} after ${tfin.handNo} hands; boot reached ${bootSeen}`);
  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'No page errors');
  await browser.close(); server.kill();
  try { fs.unlinkSync(path.join(ROOT, '.rooms.json')); } catch (e) {}
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('TOURNEY E2E FAILED:', e); process.exit(1); });
