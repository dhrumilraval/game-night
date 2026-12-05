// No server, no internet: phones pair with QR codes (WebRTC, no signaling server) and play.
// - pages served from 127.0.0.1 (a secure context, like GitHub Pages); every other request is blocked
// - fake camera; codes exchanged through the app's own "use text instead" fallback
// - checks QR rendering round-trips through the decoder, and camera scanning of a real QR video
// - guest drop + re-pair, host reload + everyone re-pairs, finish a game
// - app opens with the web server switched off (service worker)
const puppeteer = require('puppeteer-core');
const express = require('express');
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const ROOT = path.join(__dirname, '..');
const PORT = 8444;
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];

(async () => {
  const app = express(); app.use(express.static(ROOT, { index: 'index.html' }));
  let server = app.listen(PORT, '127.0.0.1');
  const launch = (extra = []) => puppeteer.launch({
    executablePath: '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', ...extra],
  });
  const browser = await launch();
  const phones = [], errors = [], outside = new Set();
  async function newPhone(label, b = browser) {
    const ctx = await b.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.setRequestInterception(true);
    page.on('request', (q) => { if (q.url().startsWith(BASE) || q.url().startsWith('data:') || q.url().startsWith('blob:')) return q.continue(); outside.add(new URL(q.url()).host); q.abort('internetdisconnected'); });
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('dialog', (d) => d.accept());
    const ph = { label, page }; phones.push(ph); return ph;
  }
  const st = (ph) => ph.page.evaluate(() => window.__lpg && window.__lpg.state);
  const ev = (ph, fn, ...a) => ph.page.evaluate(fn, ...a);
  const click = (ph, sel) => ph.page.evaluate((s) => { const b = document.querySelector(s); if (!b || b.disabled) return false; b.click(); return true; }, sel);
  async function waitFor(fn, ms = 20000, what = 'condition') {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { try { if (await fn()) return; } catch (e) {} await sleep(120); }
    throw new Error('Timed out waiting for ' + what);
  }
  const myCode = (ph) => waitFor(() => ev(ph, () => (document.getElementById('pairMine') || {}).value), 15000, ph.label + ' code').then(() => ev(ph, () => document.getElementById('pairMine').value));
  async function paste(ph, code) {
    await waitFor(() => ev(ph, () => !!document.getElementById('pairPaste')), 10000, ph.label + ' paste box');
    await ev(ph, (c) => { document.querySelector('#pair details').open = true; document.getElementById('pairPaste').value = c; document.querySelector('[data-pair=paste]').click(); }, code);
  }
  /* one-scan reconnect: host taps "Reconnect <name>" → shows one code → the guest scans it */
  async function reconnect1(host, guest, pid) {
    await waitFor(() => ev(guest, () => !!document.querySelector('[data-act=qscan1]')), 45000, guest.label + ' reconnect screen');
    await waitFor(() => ev(host, (p) => !!document.querySelector(`[data-act=pairRe][data-payload*="${p}"]`), pid), 30000, 'host sees ' + guest.label + ' dropped');
    await ev(host, (p) => document.querySelector(`[data-act=pairRe][data-payload*="${p}"]`).click(), pid);
    const code = await myCode(host);
    assert(code.startsWith('GN1~r~'), 'one-scan reconnect code');
    await click(guest, '[data-act=qscan1]');
    await paste(guest, code);
    await waitFor(async () => { const s = await st(guest); return s && s.you === pid && (await ev(guest, () => window.__lpg.Guest.conn && window.__lpg.Guest.conn.open)) && !(await ev(guest, () => !document.getElementById('pair').hidden)); }, 25000, guest.label + ' back with one scan');
    await waitFor(() => ev(host, () => !!document.querySelector('.pairok')), 10000, 'host sees them back');
    await click(host, '[data-pair=cancel]');
  }
  /* one full pairing: guest shows code → host scans (paste) → host reply → guest scans (paste) */
  async function pair(host, guest, startSel) {
    await click(guest, startSel);
    const offer = await myCode(guest);
    await click(host, '[data-act=pairAdd]');
    await paste(host, offer);
    await waitFor(() => ev(host, () => document.getElementById('pairStatus')), 10000, 'host reply');
    const answer = await myCode(host);
    await click(guest, '[data-pair=gscan]');
    await paste(guest, answer);
    try {
      await waitFor(async () => { const s = await st(guest); return s && s.code && !(await ev(guest, () => !document.getElementById('pair').hidden)); }, 25000, guest.label + ' connected');
    } catch (e) {
      const gi = await ev(guest, () => { const c = window.__lpg.Guest.conn; return { overlay: document.getElementById('pair').innerText.slice(0, 200), conn: c ? { stats: c.stats, open: c.open, ice: c.pc.iceConnectionState, pcs: c.pc.connectionState, dc: c.dc.readyState, sig: c.pc.signalingState } : null, state: !!window.__lpg.state }; });
      const hi = await ev(host, () => [...window.__lpg.Host.conns].map((c) => ({ stats: c.stats, pid: c.pid, open: c.open, ice: c.pc && c.pc.iceConnectionState, pcs: c.pc && c.pc.connectionState, dc: c.dc && c.dc.readyState })));
      console.log('DIAG guest', JSON.stringify(gi)); console.log('DIAG host conns', JSON.stringify(hi)); console.log('offer', offer); console.log('answer', answer);
      throw e;
    }
    await waitFor(() => ev(host, () => !!document.querySelector('.pairok')), 10000, 'host sees success');
    await click(host, '[data-pair=cancel]');
    return { offer, answer };
  }

  // ---------- host ----------
  const host = await newPhone('host');
  await host.page.goto(BASE);
  await waitFor(() => ev(host, () => !!document.querySelector('[data-act=qhost]')), 5000, 'offline buttons on home');
  await host.page.screenshot({ path: 'test/shots/50-home-offline.png', fullPage: true });
  await host.page.type('#name', 'Asha');
  await click(host, '[data-act=qhost]');
  await waitFor(async () => (await st(host)) && (await st(host)).code, 5000, 'offline room');
  await host.page.screenshot({ path: 'test/shots/51-qhost-lobby.png', fullPage: true });

  // ---------- 3 guests pair ----------
  const names = ['Bilal', 'Chen', 'Dev'];
  let sample;
  for (const n of names) {
    const g = await newPhone(n);
    await g.page.goto(BASE);
    await g.page.type('#name', n);
    if (n === 'Bilal') {
      await click(g, '[data-act=qjoin]');
      await myCode(g);
      await g.page.screenshot({ path: 'test/shots/52-guest-code.png', fullPage: true });
      await click(g, '[data-pair=cancel]');
    }
    sample = await pair(host, g, '[data-act=qjoin]');
  }
  await waitFor(async () => { const s = await st(host); return s.players.length === 4 && s.players.every((p) => p.connected); }, 10000, 'all 4 connected');
  console.log(`3 phones paired with no server. Code sizes: offer ${sample.offer.length} chars, reply ${sample.answer.length} chars`);

  // ---------- QR round trip: render the app's QR, decode it with the inlined decoder ----------
  for (const code of [sample.offer, sample.answer]) {
    const back = await ev(host, async (c) => {
      const svg = window.__lpg.Pair.qr(c).match(/<svg[\s\S]*<\/svg>/)[0];
      const img = new Image(); img.src = 'data:image/svg+xml;base64,' + btoa(svg); await img.decode();
      const cv = document.createElement('canvas'); cv.width = cv.height = 400;
      const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 400, 400); x.drawImage(img, 20, 20, 360, 360);
      const r = jsQR(x.getImageData(0, 0, 400, 400).data, 400, 400); return r && r.data;
    }, code);
    assert.strictEqual(back, code, 'QR decodes back to the exact code');
  }
  console.log('QR codes decode back exactly');

  // ---------- play Liar's Deck ----------
  async function liarsStep() {
    for (const ph of phones) {
      const s = await st(ph); const g = s && s.game;
      if (!g || g.type !== 'liars' || g.phase === 'over' || g.turn !== s.you) continue;
      if (g.phase === 'roulette') await ev(ph, () => window.__lpg.act('pull', {}));
      else if (g.me.mustCall || (g.me.canCall && Math.random() < 0.4)) await ev(ph, () => window.__lpg.act('call', {}));
      else await ev(ph, (k) => window.__lpg.act('play', { cards: [...Array(k).keys()] }), Math.min(g.me.hand.length, 1 + Math.floor(Math.random() * 2)));
      return;
    }
  }
  await ev(host, () => window.__lpg.act('setGame', { game: 'liars' }));
  await ev(host, () => window.__lpg.act('start', {}));
  for (let i = 0; i < 8; i++) { await liarsStep(); await sleep(100); }
  const mid = (await st(host)).game.log.length;
  for (const ph of phones) assert.strictEqual((await st(ph)).game.log.length, mid, ph.label + ' in sync');
  console.log('Playing Liar’s Deck with no server…');

  // ---------- guest phone drops (reload) and re-pairs ----------
  const chen = phones[2];
  const chenPid = (await st(chen)).you;
  await chen.page.reload();
  await waitFor(() => ev(chen, () => !!document.querySelector('[data-act=qrejoin]')), 10000, 'reconnect screen');
  await waitFor(async () => (await st(host)).players.find((p) => p.id === chenPid).connected === false, 15000, 'host sees Chen dropped');
  await host.page.screenshot({ path: 'test/shots/53-qhost-player-away.png' });
  await chen.page.screenshot({ path: 'test/shots/54-guest-reconnect-screen.png' });
  await reconnect1(host, chen, chenPid);
  assert.strictEqual((await st(chen)).you, chenPid, 'same seat after reconnect');
  assert((await st(chen)).game.me.hand, 'cards back after reconnect');
  console.log('guest dropped and came back with ONE scan: same seat, same cards');
  // the long way still works as a fallback
  await chen.page.reload();
  await waitFor(() => ev(chen, () => !!document.querySelector('[data-act=qrejoin]')), 10000, 'reconnect screen');
  await pair(host, chen, '[data-act=qrejoin]');
  assert.strictEqual((await st(chen)).you, chenPid);
  console.log('two-scan pairing still works as a fallback');

  if (process.env.STRESS) {
    for (let k = 0; k < Number(process.env.STRESS); k++) {
      const ph = phones[1 + (k % 3)];
      await ph.page.reload();
      await waitFor(() => ev(ph, () => !!document.querySelector('[data-act=qrejoin]')), 10000, 'reconnect screen');
      await waitFor(async () => !(await st(host)).players.find((p) => p.id === (ph.pid || '')).connected, 100).catch(() => {});
      await reconnect1(host, ph, (await ev(ph, () => window.__lpg.Guest.pid)));
      const hs = await ev(ph, () => window.__lpg.Guest.conn.stats);
      process.stdout.write(`re-pair ${k + 1} ok (guest sent ${hs.sent}, opened ${hs.opened})  `);
    }
    console.log('\nstress re-pairs all succeeded');
  }
  // ---------- host phone reloads: game restored, everyone re-pairs ----------
  const before = (await st(host)).game.log.length;
  await host.page.reload();
  await waitFor(async () => { const s = await st(host); return s && s.game && s.game.log.length === before; }, 10000, 'host restored');
  for (const g of phones.slice(1)) await waitFor(() => ev(g, () => !!document.querySelector('[data-act=qrejoin]')), 45000, g.label + ' notices host is gone');
  for (const g of phones.slice(1)) await reconnect1(host, g, await ev(g, () => window.__lpg.Guest.pid));
  await waitFor(async () => (await st(host)).players.every((p) => p.connected), 10000, 'all back');
  console.log('host reloaded: game restored, all 3 guests back with one scan each');

  // ---------- finish the game ----------
  const t0 = Date.now();
  while ((await st(host)).game.phase !== 'over') { if (Date.now() - t0 > 120000) throw new Error('game did not finish'); await liarsStep(); await sleep(80); }
  const fin = (await st(host)).game;
  for (const ph of phones) assert.strictEqual((await st(ph)).game.log.length, fin.log.length);
  console.log('Liar’s Deck finished:', fin.winReason);

  // ---------- real camera pipeline: fake webcam showing the QR of a code ----------
  const pngPath = '/tmp/gn-qr.png', y4m = '/tmp/gn-qr.y4m';
  const dataUrl = await ev(host, async (c) => {
    const svg = window.__lpg.Pair.qr(c).match(/<svg[\s\S]*<\/svg>/)[0];
    const img = new Image(); img.src = 'data:image/svg+xml;base64,' + btoa(svg); await img.decode();
    const cv = document.createElement('canvas'); cv.width = cv.height = 640;
    const x = cv.getContext('2d'); x.fillStyle = '#e8e8e8'; x.fillRect(0, 0, 640, 640); x.drawImage(img, 120, 120, 400, 400); // a phone screen held up to the camera
    return cv.toDataURL('image/png');
  }, sample.offer);
  fs.writeFileSync(pngPath, Buffer.from(dataUrl.split(',')[1], 'base64'));
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-i', pngPath, '-t', '2', '-vf', 'scale=640:480,format=yuv420p', y4m]);
  const camBrowser = await launch([`--use-file-for-fake-video-capture=${y4m}`]);
  const cam = await newPhone('camera', camBrowser);
  await cam.page.goto(BASE);
  const scanned = await ev(cam, () => new Promise((res) => {
    const stop = setTimeout(() => res(null), 15000);
    window.__lpg.Pair.scanStep('Scan', 'test', (t) => { clearTimeout(stop); res(t); });
  }));
  assert.strictEqual(scanned, sample.offer, 'camera scanner read the QR from video');
  console.log('camera scanner read a QR code from live video correctly');
  await camBrowser.close();

  // ---------- service worker: app opens with the web server off ----------
  const swCtx = await browser.createBrowserContext();      // no request blocking here: it would bypass service workers
  const swPage = await swCtx.newPage();
  swPage.on('pageerror', (e) => errors.push(`sw: ${e.message}`));
  await swPage.goto(BASE);
  await swPage.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await swPage.reload();
  await waitFor(() => swPage.evaluate(() => !!navigator.serviceWorker.controller), 10000, 'page controlled by service worker');
  await new Promise((r) => { server.close(r); server.closeAllConnections(); });
  const down = await fetch(BASE).then(() => false, () => true);
  assert(down, 'web server is really off');
  await swPage.reload({ waitUntil: 'domcontentloaded' });
  await waitFor(() => swPage.evaluate(() => !!document.querySelector('[data-act=qhost]')), 10000, 'app opens from cache');
  console.log('app opened with the web server switched off (offline cache works)');

  console.log('Outside hosts requested (blocked):', [...outside].join(', ') || 'none');
  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'No page errors');
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('QR E2E FAILED:', e); process.exit(1); });
