#!/usr/bin/env node
/*
 * Game Night: offline server. Zero dependencies, Node 16+.
 *
 *   node server.js            (then open the address it prints)
 *   PORT=9000 node server.js  (pick another port)
 *
 * Runs the same game engine the phones use online, but here the server holds the game,
 * so every phone can lock its screen safely. No internet needed: put all phones on
 * one Wi-Fi or hotspot.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const Engine = require('./src/engine.js');
require('./src/cards.js');
require('./src/liars.js');

const PORT = Number(process.env.PORT) || 8000;
const INDEX = path.join(__dirname, 'index.html');
const DATA = path.join(__dirname, '.rooms.json');
const rooms = new Map(); // code -> { room, clients:Set<{pid,res}>, touched }

/* ---------- network addresses ---------- */
function lanUrls() {
  const out = [];
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if ((a.family === 'IPv4' || a.family === 4) && !a.internal) out.push(`http://${a.address}:${PORT}`);
      }
    }
  } catch (e) { /* Android/Termux can refuse to list interfaces */ }
  return out;
}

/* ---------- persistence: games survive a server restart ---------- */
function load() {
  try {
    const saved = JSON.parse(fs.readFileSync(DATA, 'utf8'));
    for (const [code, room] of Object.entries(saved)) rooms.set(code, { room: Engine.normalize(room), clients: new Set(), touched: Date.now() });
    if (rooms.size) console.log(`Restored ${rooms.size} room(s) from the last run.`);
  } catch (e) { /* first run */ }
}
let saveTimer = null;
const snapshot = () => { const out = {}; for (const [code, r] of rooms) out[code] = r.room; return JSON.stringify(out); };
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(DATA, snapshot(), () => {}), 400);
}
function saveNow() { clearTimeout(saveTimer); try { fs.writeFileSync(DATA, snapshot()); } catch (e) { console.error('Could not save games:', e.message); } }
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { saveNow(); console.log('\nSaved. Bye!'); process.exit(0); });

/* ---------- rooms ---------- */
class HttpError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
function getRoom(code) {
  const r = rooms.get(String(code || '').trim().toUpperCase());
  if (!r) throw new HttpError('That room doesn’t exist. Check the code with the host.', 404);
  r.touched = Date.now();
  return r;
}
const isConnected = (r, pid) => { for (const c of r.clients) if (c.pid === pid) return true; return false; };
function push(c, msg) { try { c.res.write(`data: ${JSON.stringify(msg)}\n\n`); } catch (e) {} }
function broadcast(r) {
  for (const c of r.clients) {
    if (!r.room.players.some((p) => p.id === c.pid)) { push(c, { t: 'kicked' }); r.clients.delete(c); try { c.res.end(); } catch (e) {} continue; }
    push(c, { t: 'state', s: Engine.view(r.room, c.pid, (id) => isConnected(r, id)) });
  }
  save();
}

/* ---------- API ---------- */
const api = {
  create(b) {
    let code;
    do { code = Engine.makeCode(); } while (rooms.has(code));
    const room = Engine.newRoom(code, b.name);
    rooms.set(code, { room, clients: new Set(), touched: Date.now() });
    save();
    console.log(`Room ${code} created by ${room.players[0].name}`);
    return { room: code, pid: room.hostId };
  },
  join(b) {
    const r = getRoom(b.room);
    const pid = Engine.join(r.room, { pid: b.pid, name: b.name }, (id) => isConnected(r, id));
    broadcast(r);
    return { room: r.room.code, pid };
  },
  action(b) {
    const r = getRoom(b.room);
    try { Engine.handleAction(r.room, String(b.pid || ''), b.a || {}); }
    catch (e) { if (!(e instanceof Engine.GameError)) console.error(e); return { error: e.message || 'Something went wrong' }; }
    broadcast(r);
    return { error: null };
  },
  close(b) {
    const r = getRoom(b.room);
    if (r.room.hostId !== b.pid) throw new HttpError('Only the host can close the room', 403);
    for (const c of r.clients) { push(c, { t: 'closed' }); try { c.res.end(); } catch (e) {} }
    rooms.delete(r.room.code); save();
    console.log(`Room ${r.room.code} closed`);
    return { ok: true };
  },
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 20000) { reject(new HttpError('Too large', 413)); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(new HttpError('Bad request', 400)); } });
    req.on('error', reject);
  });
}
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function serveIndex(res) {
  let html;
  try { html = fs.readFileSync(INDEX, 'utf8'); }
  catch (e) { res.writeHead(500); return res.end('index.html is missing next to server.js'); }
  const cfg = `<script>window.LPG_LOCAL=${JSON.stringify({ lan: lanUrls() }).replace(/</g, '\\u003c')};</script>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html.replace('<head>', '<head>\n' + cfg));
}
function openStream(req, res, url) {
  const r = rooms.get(String(url.searchParams.get('room') || '').toUpperCase());
  const pid = String(url.searchParams.get('pid') || '');
  if (!r) { res.writeHead(404); return res.end(); }
  if (!r.room.players.some((p) => p.id === pid)) { res.writeHead(403); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 1500\n\n');
  const client = { pid, res };
  r.clients.add(client);
  broadcast(r);
  req.on('close', () => { if (r.clients.delete(client)) broadcast(r); });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return serveIndex(res);
    if (req.method === 'GET' && url.pathname === '/events') return openStream(req, res, url);
    if (req.method === 'GET' && url.pathname === '/api/ping') return sendJson(res, 200, { ok: true });
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const fn = api[url.pathname.slice(5)];
      if (fn) return sendJson(res, 200, fn(await readBody(req)));
    }
    sendJson(res, 404, { error: 'Not found' });
  } catch (e) {
    const status = e.status || (e instanceof Engine.GameError ? 400 : 500);
    if (status === 500) console.error(e);
    sendJson(res, status, { error: status === 500 ? 'Server error' : e.message });
  }
});

// keep streams alive through phone/hotspot idle timeouts; forget rooms idle for a day
setInterval(() => { for (const r of rooms.values()) for (const c of r.clients) { try { c.res.write(': ping\n\n'); } catch (e) {} } }, 15000);
setInterval(() => {
  for (const [code, r] of rooms) if (!r.clients.size && Date.now() - r.touched > 24 * 3600e3) { rooms.delete(code); save(); }
}, 600000);

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is busy. Try:  PORT=8001 node server.js`);
  else console.error(e);
  process.exit(1);
});

load();
server.listen(PORT, '0.0.0.0', () => {
  const urls = lanUrls();
  console.log('\n  Game Night is running (offline mode)\n');
  if (urls.length) {
    console.log('  Everyone on this Wi-Fi / hotspot opens:');
    for (const u of urls) console.log('    ' + u);
  } else {
    console.log(`  Open http://<this device's IP>:${PORT} on each phone.`);
    console.log('  (Android hotspot is often 192.168.43.1 — check Settings › About phone › Status › IP address.)');
  }
  console.log(`\n  On this device: http://localhost:${PORT}`);
  console.log('  Stop with Ctrl+C. Games in progress are saved and come back on restart.\n');
});
