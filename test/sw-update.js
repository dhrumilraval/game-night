// Updates reach installed apps: served with GitHub Pages-style caching (max-age=600),
// a phone that already has the app gets an "update ready" banner and the new version after tapping it.
// Covers phones on the previous service worker (v1) and on the current one.
const puppeteer = require('puppeteer-core');
const express = require('express');
const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const ROOT = path.join(__dirname, '..');
const DIR = fs.mkdtempSync('/tmp/gn-site-');
const PORT = 8455, BASE = `http://127.0.0.1:${PORT}/game-night/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const swV1 = execSync('git show 2535bf5:sw.js', { cwd: ROOT }).toString();   // the service worker phones have today
const swNow = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
function publish(build, sw) {
  fs.writeFileSync(path.join(DIR, 'index.html'), index.replace('<head>', `<head>\n<meta name="build" content="${build}">`).replace(/<meta name="gn-build" content="[0-9a-f]+">/, `<meta name="gn-build" content="${Buffer.from(build).toString('hex').slice(-12)}">`));
  fs.writeFileSync(path.join(DIR, 'sw.js'), sw);
  for (const f of ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-180.png']) fs.copyFileSync(path.join(ROOT, f), path.join(DIR, f));
}
const app = express();
app.use('/game-night', express.static(DIR, { maxAge: 600 * 1000 })); // like GitHub Pages
app.listen(PORT, '127.0.0.1');

(async () => {
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const errors = [];
  async function scenario(label, firstSw) {
    publish(label + '-A', firstSw);
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const build = () => page.evaluate(() => document.querySelector('meta[name=build]').content);
    await page.goto(BASE);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); await sleep(300);
    assert.strictEqual(await build(), label + '-A');
    // a new version goes live
    publish(label + '-B', swNow);
    await page.reload(); // still opens instantly (cached), checks for updates in the background
    const t0 = Date.now();
    if (process.env.DEBUG) {
      await sleep(4000);
      console.log('DEBUG', JSON.stringify(await page.evaluate(async () => {
        const keys = await caches.keys(); const out = { keys, mine: document.querySelector('meta[name=gn-build]').content, ctrl: !!navigator.serviceWorker.controller };
        for (const k of keys) { const c = await caches.open(k); const reqs = await c.keys(); out[k] = await Promise.all(reqs.map(async (r) => [r.url, ((await (await c.match(r)).text()).match(/gn-build" content="([0-9a-f]+)/) || [])[1]])); }
        const direct = await caches.match(new URL('index.html', location.href).href, { ignoreSearch: true });
        out.direct = direct ? ((await direct.text()).match(/gn-build" content="([0-9a-f]+)/) || [])[1] : null;
        out.updateReady = window.__lpg ? 'n/a' : '?';
        return out;
      })));
    }
    await page.waitForFunction(() => /new version/i.test(document.body.innerText), { timeout: 20000 });
    console.log(`${label}: update banner after ${Date.now() - t0} ms (page showed ${await build()})`);
    await page.click('[data-act=reloadApp]');
    await page.waitForFunction((b) => document.querySelector('meta[name=build]').content === b, { timeout: 10000 }, label + '-B');
    assert(!/new version/i.test(await page.evaluate(() => document.body.innerText)), 'banner gone after updating');
    console.log(`${label}: tapping “Update now” loads the new version`);
    await ctx.close();
  }
  await scenario('phone-with-old-sw', swV1);
  await scenario('phone-with-new-sw', swNow);
  console.log(errors.length ? 'PAGE ERRORS: ' + errors.join('; ') : 'No page errors');
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('SW UPDATE TEST FAILED:', e); process.exit(1); });
