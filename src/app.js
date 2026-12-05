/* Phone app: networking (PeerJS / WebRTC) + all screens.
 * One phone is the HOST: it runs Engine and holds the true game state.
 * Every other phone is a GUEST: it sends actions and receives only its own private view. */
(function () {
  'use strict';
  const PREFIX = 'lpgames-v1-';
  const PEER_OPTS = window.LPG_PEER_OPTS || { debug: 0 };
  const app = document.getElementById('app');
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  };
  let session = store.get('lpg-session'); // {role:'host'|'guest', code, pid, name}
  let state = null;                         // the view this phone is allowed to see
  const net = { status: 'idle', msg: '' };
  const ui = { roleOpen: false, sel: null, key: '', rules: false, fullLog: false, homeMsg: '', gameId: null, notesSeen: 0 };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function setSession(s) { session = s; store.set('lpg-session', s); }
  function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2800);
  }
  /* Offline mode: the page was served by server.js on this Wi-Fi/hotspot, which runs the games. */
  const LOCAL = window.LPG_LOCAL || null;
  function joinUrl(code) {
    const onThisDevice = /^(localhost|127\.|\[::1\])/.test(location.hostname);
    if (LOCAL && onThisDevice && LOCAL.lan && LOCAL.lan[0]) return LOCAL.lan[0] + '/#' + code;
    return location.href.split('#')[0] + '#' + code;
  }
  async function postJson(url, body) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || 'Something went wrong'); e.status = r.status; throw e; }
    return j;
  }

  /* ======================= HOST ======================= */
  const Host = {
    room: null, peer: null, conns: new Set(), retrying: false, fresh: false, mode: 'p2p',
    /* guests' remembered connection identities (no-internet mode), so they can reconnect with one scan */
    idents() { const v = store.get('lpg-host-idents'); return v && this.room && v.code === this.room.code ? v.map : {}; },
    rememberIdent(pid, id) { const map = this.idents(); map[pid] = { fp: id.fp, ufrag: id.ufrag, pwd: id.pwd }; store.set('lpg-host-idents', { code: this.room.code, map }); },
    start(room, fresh) { this.room = room; this.fresh = !!fresh; this.save(); this.local(); this.open(); },
    save() { store.set('lpg-host-room', this.room); },
    open() {
      if (this.mode === 'qr') { this.fresh = false; net.status = 'online'; net.msg = ''; return this.broadcast(); }
      net.status = 'connecting'; render();
      const peer = new Peer(PREFIX + this.room.code, PEER_OPTS);
      this.peer = peer;
      peer.on('open', () => { this.fresh = false; net.status = 'online'; net.msg = ''; this.broadcast(); });
      peer.on('connection', (c) => this.onConn(c));
      peer.on('disconnected', () => {
        if (this.peer !== peer || peer.destroyed) return;
        net.status = 'reconnecting'; render();
        setTimeout(() => { if (this.peer === peer && !peer.destroyed && peer.disconnected) peer.reconnect(); }, 1500);
      });
      peer.on('error', (err) => {
        if (this.peer !== peer) return;
        if (err.type === 'peer-unavailable') return;
        if (err.type === 'unavailable-id') {
          if (this.fresh) { // code clash with some other group in the world: take a new code
            this.room.code = Engine.makeCode(); setSession({ ...session, code: this.room.code });
            location.hash = this.room.code; this.save();
            return this.retry(100);
          }
          net.msg = 'Reclaiming your room… (takes a few seconds after a refresh)';
          return this.retry(3000);
        }
        console.warn('host peer error', err.type, err);
        this.retry(3000);
      });
    },
    retry(delay) {
      if (this.retrying) return;
      this.retrying = true; net.status = 'reconnecting'; render();
      try { this.peer && this.peer.destroy(); } catch (e) {}
      this.conns.clear();
      setTimeout(() => { this.retrying = false; if (session && session.role === 'host') this.open(); }, delay);
    },
    isConnected(pid, except) {
      if (pid === this.room.hostId) return true;
      for (const c of this.conns) if (c !== except && c.pid === pid && c.open) return true;
      return false;
    },
    onConn(conn) {
      this.conns.add(conn);
      const drop = () => { if (this.conns.delete(conn)) this.broadcast(); };
      conn.on('data', (m) => this.onMsg(conn, m));
      conn.on('close', drop);
      conn.on('error', drop);
    },
    onMsg(conn, m) {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'hello') {
        try {
          const pid = Engine.join(this.room, { pid: m.pid, name: m.name }, (id) => this.isConnected(id, conn));
          const ok = (x) => typeof x === 'string' && /^[A-Za-z0-9+/:=-]{4,200}$/.test(x);
          if (m.ident && ok(m.ident.fp) && ok(m.ident.ufrag) && ok(m.ident.pwd)) this.rememberIdent(pid, m.ident);
          for (const c of this.conns) if (c !== conn && c.pid === pid) { try { c.close(); } catch (e) {} this.conns.delete(c); }
          conn.pid = pid;
          conn.send({ t: 'welcome', pid, code: this.room.code });
          this.changed();
        } catch (e) {
          conn.send({ t: 'denied', msg: e.message });
          setTimeout(() => { try { conn.close(); } catch (er) {} }, 600);
        }
      } else if (m.t === 'act' && conn.pid) {
        const err = this.apply(conn.pid, m.a, true);
        conn.send({ t: 'ack', id: m.id, error: err });
        if (!err) this.changed();
      }
    },
    apply(pid, a, deferBroadcast) {
      try { Engine.handleAction(this.room, pid, a || {}); }
      catch (e) { if (!(e instanceof Engine.GameError)) console.error(e); return e.message || 'Something went wrong'; }
      if (!deferBroadcast) this.changed();
      return null;
    },
    changed() {
      this.save();
      for (const c of this.conns) {
        if (c.pid && !this.room.players.some((p) => p.id === c.pid)) {
          try { c.send({ t: 'kicked' }); } catch (e) {}
          setTimeout(() => { try { c.close(); } catch (e) {} }, 400);
          c.pid = null;
        }
      }
      this.broadcast();
    },
    broadcast() {
      if (!this.room) return;
      const isConn = (id) => this.isConnected(id);
      for (const c of this.conns) {
        if (c.pid && c.open) { try { c.send({ t: 'state', s: Engine.view(this.room, c.pid, isConn) }); } catch (e) {} }
      }
      this.local();
    },
    local() { state = Engine.view(this.room, this.room.hostId, (id) => this.isConnected(id)); render(); },
    close() {
      for (const c of this.conns) { try { c.send({ t: 'closed' }); } catch (e) {} if (this.mode === 'qr') setTimeout(() => { try { c.close(); } catch (e) {} }, 300); }
      const p = this.peer;
      setTimeout(() => { try { p && p.destroy(); } catch (e) {} }, 300);
      this.peer = null; this.room = null; this.conns.clear();
      store.set('lpg-host-room', null);
    },
  };

  /* ======================= GUEST ======================= */
  const Guest = {
    peer: null, conn: null, code: null, pid: null, name: null, tries: 0, timer: null, stopped: true, mode: 'p2p',
    pending: new Map(), seq: 0,
    attachConn(conn) { // QR mode: a direct data channel made by Pair
      if (this.conn && this.conn !== conn) { try { this.conn.close(); } catch (e) {} }
      this.conn = conn; this.welcomed = false;
      // say hello as soon as the channel opens, and keep repeating until the host answers
      // (covers a channel that opened before we started listening, or a hello lost on a flaky hotspot)
      const hello = () => { if (this.conn === conn && conn.open && !this.welcomed) conn.send({ t: 'hello', pid: this.pid, name: this.name, ident: this.ident || undefined }); };
      conn.on('open', hello);
      hello();
      const iv = setInterval(() => { if (this.conn !== conn || conn.closedFlag || this.welcomed) clearInterval(iv); else hello(); }, 1500);
      conn.on('data', (m) => { if (this.conn === conn) this.onMsg(m); });
      conn.on('close', () => { if (this.conn !== conn || this.stopped) return; net.status = 'reconnecting'; render(); });
    },
    start(code, name, pid) { Object.assign(this, { code, name, pid, stopped: false, tries: 0 }); this.connect(); },
    connect() {
      if (this.stopped) return;
      clearTimeout(this.timer); this.timer = null;
      if (net.status !== 'online') { net.status = 'connecting'; render(); }
      const p = this.peer;
      if (!p || p.destroyed) {
        const peer = new Peer(PEER_OPTS);
        this.peer = peer;
        peer.on('open', () => { if (this.peer === peer) this.dial(); });
        peer.on('error', (e) => { if (this.peer === peer) this.onErr(e); });
        peer.on('disconnected', () => {
          setTimeout(() => { if (this.peer === peer && !peer.destroyed && peer.disconnected) { try { peer.reconnect(); } catch (e) {} } }, 1500);
        });
      } else if (p.open) this.dial();
      else if (p.disconnected) { try { p.reconnect(); } catch (e) { this.schedule(); } }
    },
    dial() {
      if (this.conn) { try { this.conn.close(); } catch (e) {} }
      const conn = this.peer.connect(PREFIX + this.code, { reliable: true, serialization: 'json' });
      this.conn = conn;
      const t = setTimeout(() => { if (this.conn === conn && !conn.open) this.schedule(); }, 15000);
      conn.on('open', () => { clearTimeout(t); this.tries = 0; conn.send({ t: 'hello', pid: this.pid, name: this.name }); });
      conn.on('data', (m) => { if (this.conn === conn) this.onMsg(m); });
      conn.on('close', () => { if (this.conn === conn) this.schedule(); });
      conn.on('error', () => { if (this.conn === conn) this.schedule(); });
    },
    schedule() {
      if (this.stopped || this.timer) return;
      net.status = 'reconnecting'; render();
      this.tries++;
      this.timer = setTimeout(() => { this.timer = null; this.connect(); }, Math.min(1000 * this.tries, 5000));
    },
    onErr(e) {
      if (e.type === 'peer-unavailable') net.msg = `Can’t reach room ${this.code} yet. Make sure the host’s phone has the game open with the screen on.`;
      else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(e.type)) {
        net.msg = 'Connection trouble. Retrying…';
        try { this.peer.destroy(); } catch (er) {}
      } else console.warn('guest peer error', e.type, e);
      this.schedule();
    },
    onMsg(m) {
      if (!m || typeof m !== 'object') return;
      switch (m.t) {
        case 'welcome':
          this.welcomed = true;
          this.pid = m.pid; net.status = 'online'; net.msg = '';
          setSession({ role: this.mode === 'qr' ? 'qguest' : 'guest', code: this.code, pid: m.pid, name: this.name });
          if (this.mode === 'qr') { Pair.close(); render(); }
          break;
        case 'state': state = m.s; net.status = 'online'; net.msg = ''; render(); break;
        case 'ack': { const cb = this.pending.get(m.id); if (cb) { this.pending.delete(m.id); cb(m.error); } break; }
        case 'denied': goHome(m.msg); break;
        case 'kicked': goHome('The host removed you from the room.'); break;
        case 'closed': goHome('The host closed the room.'); break;
      }
    },
    send(a) {
      return new Promise((resolve) => {
        if (!this.conn || !this.conn.open) return resolve('Not connected, reconnecting…');
        const id = ++this.seq;
        this.pending.set(id, resolve);
        this.conn.send({ t: 'act', id, a });
        setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); resolve('The host didn’t answer. Try again.'); } }, 8000);
      });
    },
    stop() {
      this.stopped = true; clearTimeout(this.timer); this.timer = null;
      try { this.peer && this.peer.destroy(); } catch (e) {}
      if (this.mode === 'qr' && this.conn) { try { this.conn.close(); } catch (e) {} }
      this.peer = null; this.conn = null;
    },
  };

  /* ======================= LOCAL SERVER (offline mode) ======================= */
  const Local = {
    es: null, code: null, pid: null, name: null, stopped: true, timer: null,
    async start(code, name, pid) {
      Object.assign(this, { code, name, pid, stopped: false });
      clearTimeout(this.timer);
      if (net.status !== 'online') { net.status = 'connecting'; render(); }
      let r;
      try { r = await postJson('/api/join', { room: code, name, pid }); }
      catch (e) {
        if (this.stopped) return;
        if (e.status >= 400 && e.status < 500) return goHome(e.message);
        net.status = 'reconnecting'; net.msg = 'Can’t reach the game server. Is it still running?'; render();
        this.timer = setTimeout(() => this.start(code, name, pid), 2000);
        return;
      }
      if (this.stopped) return;
      this.pid = r.pid;
      setSession({ role: 'local', code: r.room, pid: r.pid, name });
      this.open();
    },
    open() {
      if (this.es) this.es.close();
      const es = new EventSource(`/events?room=${encodeURIComponent(this.code)}&pid=${encodeURIComponent(this.pid)}`);
      this.es = es;
      es.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch (er) { return; }
        if (m.t === 'state') { state = m.s; net.status = 'online'; net.msg = ''; render(); }
        else if (m.t === 'kicked') goHome('The host removed you from the room.');
        else if (m.t === 'closed') goHome('The host closed the room.');
      };
      es.onerror = () => {
        if (this.stopped || this.es !== es) return;
        net.status = 'reconnecting'; render();
        // the browser retries by itself; if the server refused the stream, rejoin from scratch
        if (es.readyState === 2) { es.close(); this.timer = setTimeout(() => this.start(this.code, this.name, this.pid), 1500); }
      };
    },
    async send(a) {
      try { const r = await postJson('/api/action', { room: this.code, pid: this.pid, a }); return r.error || null; }
      catch (e) { return e.status ? e.message : 'Can’t reach the game server. Try again.'; }
    },
    stop() { this.stopped = true; clearTimeout(this.timer); if (this.es) this.es.close(); this.es = null; },
  };

  /* ======================= QR PAIRING (no server, no internet) =======================
   * Phones connect directly over Wi-Fi/hotspot with WebRTC. Instead of a signaling server,
   * the guest shows a QR code (its connection offer), the host scans it and shows a reply,
   * and the guest scans that. The codes are compacted so they fit an easy-to-scan QR. */
  const RTC_CONF = { iceServers: [] };
  const Codec = {
    encode(sdp, kind, extra) {
      const L = sdp.split(/\r?\n/);
      const get = (p) => ((L.find((l) => l.startsWith(p)) || '').slice(p.length)).trim();
      const [alg, hex] = get('a=fingerprint:').split(' ');
      if (!/sha-256/i.test(alg || '')) throw new Error('Unsupported browser (fingerprint)');
      const bytes = hex.split(':').map((h) => parseInt(h, 16));
      const fp = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const setup = { actpass: 'x', active: 'a', passive: 'p' }[get('a=setup:')] || 'x';
      const cands = L.filter((l) => l.startsWith('a=candidate:')).map((l) => l.slice(12).split(' '))
        .filter((c) => c[1] === '1' && c[2].toLowerCase() === 'udp')
        .map((c) => `${c[4]},${c[5]},${(c[7] || 'host')[0]}`);
      if (!cands.length) throw new Error('No network found. Connect to the Wi-Fi or hotspot first.');
      return ['GN1', kind, extra || '', get('a=ice-ufrag:'), get('a=ice-pwd:'), fp, setup, cands.join(';')].join('~');
    },
    decode(str) {
      const p = String(str || '').trim().split('~');
      if (p.length !== 8 || p[0] !== 'GN1') throw new Error('That isn’t a Game Night code');
      const [, kind, extra, ufrag, pwd, fp, setup, cands] = p;
      const b = atob(fp.replace(/-/g, '+').replace(/_/g, '/'));
      const hex = [...b].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()).join(':');
      const TYPE = { h: 'host', s: 'srflx', r: 'relay', p: 'prflx' };
      const PRIO = { h: 2122260223, s: 1686052607, r: 41885439, p: 1845501695 };
      const candLines = cands.split(';').filter(Boolean).map((c, i) => {
        const [ip, port, t] = c.split(',');
        return `a=candidate:${i + 1} 1 udp ${PRIO[t] - i} ${ip} ${port} typ ${TYPE[t] || 'host'}${t === 's' || t === 'r' ? ' raddr 0.0.0.0 rport 0' : ''}`;
      });
      const sdp = ['v=0', `o=- ${Date.now()}${Math.floor(Math.random() * 1e6)} 2 IN IP4 127.0.0.1`, 's=-', 't=0 0', 'a=group:BUNDLE 0', 'a=msid-semantic: WMS',
        'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', ...candLines, 'a=end-of-candidates',
        `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, `a=fingerprint:sha-256 ${hex}`,
        `a=setup:${{ x: 'actpass', a: 'active', p: 'passive' }[setup]}`, 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144', ''].join('\r\n');
      return { kind, extra, sdp };
    },
  };
  function gathered(pc) {
    return new Promise((res) => {
      if (pc.iceGatheringState === 'complete') return res();
      const t = setTimeout(res, 3000);
      pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
    });
  }
  /* Wrap an RTCDataChannel so the host/guest code can treat it like a PeerJS connection. */
  function dcConn(pc, dc) {
    const ev = { data: [], close: [], error: [], open: [] };
    const conn = {
      pc, dc, pid: null, closedFlag: false, stats: { sent: 0, recv: 0, opened: 0 },
      get open() { return dc.readyState === 'open'; },
      send(o) { if (dc.readyState === 'open') { dc.send(JSON.stringify(o)); conn.stats.sent++; } },
      on(e, f) { (ev[e] = ev[e] || []).push(f); return conn; },
      close() { try { dc.close(); } catch (e) {} try { pc.close(); } catch (e) {} fireClose(); },
    };
    const fireClose = () => { if (conn.closedFlag) return; conn.closedFlag = true; ev.close.forEach((f) => f()); };
    dc.onopen = () => { conn.stats.opened++; ev.open.forEach((f) => f()); };
    dc.onmessage = (m) => { conn.stats.recv++; let o; try { o = JSON.parse(m.data); } catch (e) { return; } ev.data.forEach((f) => f(o)); };
    dc.onclose = fireClose;
    pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') fireClose(); });
    return conn;
  }
  const Cam = {
    stream: null,
    async get() {
      if (this.stream && this.stream.active) return this.stream;
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      return this.stream;
    },
    stop() { if (this.stream) this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; },
  };
  async function scanInto(video, onText) {
    const stream = await Cam.get();
    video.srcObject = stream; video.muted = true; video.setAttribute('playsinline', '');
    try { await video.play(); } catch (e) {}
    let det = null;
    try { if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('qr_code')) det = new BarcodeDetector({ formats: ['qr_code'] }); } catch (e) {}
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      if (video.readyState >= 2 && video.videoWidth) {
        let text = null;
        if (det) { try { const r = await det.detect(video); if (r[0]) text = r[0].rawValue; } catch (e) { det = null; } }
        if (!text && window.jsQR) {
          const w = Math.min(720, video.videoWidth), h = Math.round(video.videoHeight * w / video.videoWidth);
          canvas.width = w; canvas.height = h; ctx.drawImage(video, 0, 0, w, h);
          const r = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
          if (r) text = r.data;
        }
        if (text && text.startsWith('GN1~')) { stopped = true; try { navigator.vibrate && navigator.vibrate(60); } catch (e) {} onText(text); return; }
      }
      setTimeout(tick, 110);
    };
    tick();
    return () => { stopped = true; };
  }

  /* This phone's remembered connection identity: a certificate kept in IndexedDB plus fixed ICE
   * credentials. With it, the host can rebuild our side of a connection by itself, so reconnecting
   * takes a single scan of the host's code. Browsers that can't store the certificate fall back to
   * normal two-way pairing. */
  const Ident = {
    cache: undefined,
    db() { return new Promise((res, rej) => { const r = indexedDB.open('game-night', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
    async read() { const d = await this.db(); return new Promise((res) => { const q = d.transaction('kv').objectStore('kv').get('identity'); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); }); },
    async write(v) { const d = await this.db(); return new Promise((res, rej) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, 'identity'); t.oncomplete = res; t.onerror = () => rej(t.error); }); },
    async get() {
      if (this.cache !== undefined) return this.cache;
      try {
        let id = await this.read();
        if (!id || !id.cert || (id.cert.expires && id.cert.expires < Date.now() + 86400e3)) {
          const cert = await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' });
          const pc = new RTCPeerConnection({ certificates: [cert] }); pc.createDataChannel('x');
          const fp = ((await pc.createOffer()).sdp.match(/a=fingerprint:sha-256 (\S+)/) || [])[1]; pc.close();
          const rnd = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]).join('');
          await this.write({ cert, fp, ufrag: rnd(8), pwd: rnd(24) });
          id = await this.read(); // must survive a round trip, or it won't survive a reload
        }
        this.cache = id && id.cert && id.fp ? id : null;
      } catch (e) { this.cache = null; }
      return this.cache;
    },
    async public() { const id = await this.get(); return id ? { fp: id.fp, ufrag: id.ufrag, pwd: id.pwd } : null; },
  };
  function answerFor(ident) { // the guest's side of the connection, rebuilt by the host
    return ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'a=msid-semantic: WMS', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
      `a=ice-ufrag:${ident.ufrag}`, `a=ice-pwd:${ident.pwd}`, `a=fingerprint:sha-256 ${ident.fp}`, 'a=setup:active', 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144', ''].join('\r\n');
  }

  const Pair = {
    el: null, stopScan: null, pending: null, poll: null,
    canPair() { return !LOCAL && 'RTCPeerConnection' in window; },
    show(html) {
      this.el = this.el || document.getElementById('pair');
      this.el.innerHTML = `<div class="pairbox">${html}</div>`;
      this.el.hidden = false; document.body.classList.add('pairing');
    },
    close() {
      if (this.stopScan) this.stopScan(); this.stopScan = null;
      clearInterval(this.poll); this.poll = null;
      if (this.el) { this.el.hidden = true; this.el.innerHTML = ''; }
      document.body.classList.remove('pairing');
      Cam.stop();
    },
    qr(text) { const q = qrcode(0, 'L'); q.addData(text); q.make(); return `<div class="pairqr">${q.createSvgTag({ cellSize: 6, margin: 3, scalable: true })}</div>`; },
    textFallback(code, pasteLabel) {
      return `<details class="pairtext"><summary>Camera not working? Use text instead</summary>
        ${code ? `<label>Your code (copy and send it to the other phone)</label><textarea readonly id="pairMine" rows="3">${esc(code)}</textarea>
        <button class="ghost block" data-pair="copy">Copy my code</button>` : ''}
        ${pasteLabel ? `<label>${pasteLabel}</label><textarea id="pairPaste" rows="3" placeholder="GN1~…"></textarea><button class="block" data-pair="paste">Use this code</button>` : ''}</details>`;
    },
    async scanStep(title, sub, onText) {
      this.show(`<div class="eyebrow">${sub}</div><h2>${title}</h2>
        <div class="scanwrap"><video id="pairVideo" playsinline muted></video><div class="scanframe"></div></div>
        <p class="small muted" id="pairMsg">Hold the other phone’s QR code inside the frame.</p>
        ${this.textFallback(null, 'Paste their code')}
        <button class="ghost block" data-pair="cancel">Cancel</button>`);
      this.onPaste = onText;
      try { this.stopScan = await scanInto(document.getElementById('pairVideo'), onText); }
      catch (e) {
        const m = document.getElementById('pairMsg');
        if (m) m.innerHTML = '<span class="warn">Couldn’t open the camera. Allow camera access for this site in your browser settings, or use the text option below.</span>';
        const d = this.el.querySelector('details'); if (d) d.open = true;
      }
    },

    /* ---------- guest: join without internet ---------- */
    async guestStart(name, pid) {
      Guest.stop();
      Object.assign(Guest, { mode: 'qr', name, pid: pid || null, stopped: false, conn: null });
      this.show('<div class="waiting"><div class="spinner"></div><h2>Getting ready…</h2><p class="muted">Allow the camera if asked. You’ll need it to scan the host’s code.</p></div>');
      try { await Cam.get(); } catch (e) { /* text fallback still works */ }
      Guest.ident = await Ident.public(); // shared with the host in our hello, for one-scan reconnects later
      let pc, dc, code;
      try {
        pc = new RTCPeerConnection(RTC_CONF);
        dc = pc.createDataChannel('gn', { negotiated: true, id: 0 });
        await pc.setLocalDescription(await pc.createOffer());
        await gathered(pc);
        code = Codec.encode(pc.localDescription.sdp, 'o', '');
      } catch (e) {
        return this.show(`<h2>Can’t start pairing</h2><p class="warn">${esc(e.message)}</p>${'<button class="block" data-pair="retry">Try again</button><button class="ghost block" data-pair="cancel">Cancel</button>'}`);
      }
      this.pending = { pc, dc, code };
      this.guestShowCode();
    },
    guestShowCode() {
      const { code } = this.pending;
      this.show(`<div class="eyebrow">Step 1 of 2</div><h2>Show this to the host</h2>
        <p class="small muted">The host taps <b>Add a player</b> and scans this code.</p>${this.qr(code)}
        <button class="primary block big-btn" data-pair="gscan">Next: scan the host’s reply</button>
        ${this.textFallback(code, null)}<button class="ghost block" data-pair="cancel">Cancel</button>`);
    },
    async guestScan() {
      if (this.stopScan) this.stopScan();
      await this.scanStep('Scan the host’s reply', 'Step 2 of 2', (t) => this.guestAccept(t));
    },
    async guestAccept(text) {
      if (this.stopScan) this.stopScan(); this.stopScan = null;
      const p = this.pending;
      let d;
      try { d = Codec.decode(text); if (d.kind !== 'a') throw new Error('That’s a player’s code. Scan the code on the host’s phone.'); }
      catch (e) { toast(e.message); return this.guestScan(); }
      this.show('<div class="waiting"><div class="spinner"></div><h2>Connecting…</h2><p class="muted">Both phones must be on the same Wi-Fi or hotspot.</p></div>');
      try { await p.pc.setRemoteDescription({ type: 'answer', sdp: d.sdp }); }
      catch (e) { return this.show(`<h2>That code didn’t work</h2><p class="warn">${esc(e.message)}</p><button class="block" data-pair="retry">Start over</button><button class="ghost block" data-pair="cancel">Cancel</button>`); }
      Guest.code = d.extra;
      const conn = dcConn(p.pc, p.dc);
      Guest.attachConn(conn);
      const t = setTimeout(() => {
        if (!conn.open) this.show(`<h2>Couldn’t connect</h2><p class="muted">Make sure both phones are on the same Wi-Fi or hotspot, then try again.</p>
          <button class="primary block" data-pair="retry">Try again</button><button class="ghost block" data-pair="cancel">Cancel</button>`);
      }, 20000);
      conn.on('open', () => clearTimeout(t));
    },

    /* ---------- host: add or reconnect a player ---------- */
    async hostAdd() {
      await this.scanStep('Scan the player’s code', 'Add a player', (t) => this.hostAnswer(t));
    },
    async hostAnswer(text) {
      if (this.stopScan) this.stopScan(); this.stopScan = null;
      let d;
      try { d = Codec.decode(text); if (d.kind !== 'o') throw new Error('That’s a host reply. Scan the code on the player’s phone.'); }
      catch (e) { toast(e.message); return this.hostAdd(); }
      this.show('<div class="waiting"><div class="spinner"></div><h2>Making a reply code…</h2></div>');
      let code, conn;
      try {
        const pc = new RTCPeerConnection(RTC_CONF);
        const dc = pc.createDataChannel('gn', { negotiated: true, id: 0 });
        await pc.setRemoteDescription({ type: 'offer', sdp: d.sdp });
        await pc.setLocalDescription(await pc.createAnswer());
        await gathered(pc);
        code = Codec.encode(pc.localDescription.sdp, 'a', Host.room.code);
        conn = dcConn(pc, dc);
        Host.onConn(conn);
        setTimeout(() => { if (!conn.open && !conn.pid) conn.close(); }, 120000); // abandoned pairing
      } catch (e) {
        return this.show(`<h2>That code didn’t work</h2><p class="warn">${esc(e.message)}</p><button class="block" data-pair="hadd">Scan again</button><button class="ghost block" data-pair="cancel">Close</button>`);
      }
      this.show(`<div class="eyebrow">Almost there</div><h2>Let them scan this</h2>${this.qr(code)}
        <p class="center" id="pairStatus"><span class="muted">Waiting for them to scan…</span></p>
        ${this.textFallback(code, null)}<button class="ghost block" data-pair="cancel">Close</button>`);
      clearInterval(this.poll);
      this.poll = setInterval(() => {
        if (conn.pid && conn.open) {
          clearInterval(this.poll); this.poll = null;
          const nm = (Host.room.players.find((p) => p.id === conn.pid) || {}).name || 'Player';
          this.show(`<div class="pairok">✓</div><h2 class="center">${esc(nm)} is connected</h2>
            <button class="primary block big-btn" data-pair="hadd">Add another player</button><button class="block" data-pair="cancel">Done</button>`);
        } else if (conn.closedFlag) {
          clearInterval(this.poll); this.poll = null;
          const st = document.getElementById('pairStatus'); if (st) st.innerHTML = '<span class="warn">Connection failed. Check both phones are on the same Wi-Fi or hotspot.</span>';
        }
      }, 400);
    },
    /* ---------- one-scan reconnect ---------- */
    async hostReconnect(pid) {
      const ident = Host.idents()[pid];
      const name = (Host.room.players.find((p) => p.id === pid) || {}).name || 'Player';
      if (!ident) return this.hostAdd(); // this phone never shared an identity: pair the long way
      this.show('<div class="waiting"><div class="spinner"></div><h2>Making a reconnect code…</h2></div>');
      try { await Cam.get(); } catch (e) {} // camera permission lets the browser share this phone's real network address
      let code, conn;
      try {
        const pc = new RTCPeerConnection(RTC_CONF);
        const dc = pc.createDataChannel('gn', { negotiated: true, id: 0 });
        await pc.setLocalDescription(await pc.createOffer());
        await gathered(pc);
        await pc.setRemoteDescription({ type: 'answer', sdp: answerFor(ident) });
        code = Codec.encode(pc.localDescription.sdp, 'r', `${Host.room.code}.${pid}`);
        conn = dcConn(pc, dc);
        Host.onConn(conn);
        setTimeout(() => { if (!conn.pid) conn.close(); }, 180000);
      } catch (e) { return this.hostAdd(); }
      Cam.stop();
      this.show(`<div class="eyebrow">Reconnect · one scan</div><h2>${esc(name)}: scan this</h2>
        <p class="small muted">On ${esc(name)}’s phone, tap <b>Scan the host’s code</b>.</p>${this.qr(code)}
        <p class="center" id="pairStatus"><span class="muted">Waiting for ${esc(name)}…</span></p>
        ${this.textFallback(code, null)}
        <button class="ghost block" data-pair="hadd">Not working? Pair the long way (two scans)</button>
        <button class="ghost block" data-pair="cancel">Close</button>`);
      clearInterval(this.poll);
      this.poll = setInterval(() => {
        if (conn.pid === pid && conn.open) {
          clearInterval(this.poll); this.poll = null;
          const still = Host.room.players.filter((p) => p.id !== pid && p.id !== Host.room.hostId && !Host.isConnected(p.id));
          this.show(`<div class="pairok">✓</div><h2 class="center">${esc(name)} is back</h2>
            ${still.length ? `<button class="primary block big-btn" data-pair="hre" data-pid="${esc(still[0].id)}">Reconnect ${esc(still[0].name)}</button>` : ''}
            <button class="${still.length ? '' : 'primary '}block" data-pair="cancel">Done</button>`);
        }
      }, 400);
    },
    async guestScanOne() {
      await this.scanStep('Scan the host’s code', 'Reconnect', (t) => this.guestOneAccept(t));
    },
    async guestOneAccept(text) {
      if (this.stopScan) this.stopScan(); this.stopScan = null;
      let d;
      try {
        d = Codec.decode(text);
        if (d.kind !== 'r') throw new Error(d.kind === 'a' ? 'That’s a pairing reply. Use “Pair the long way” for that.' : 'That’s a player’s code. Scan the code on the host’s phone.');
        const forPid = d.extra.split('.')[1];
        if (forPid !== Guest.pid) {
          const who = state && state.players && (state.players.find((p) => p.id === forPid) || {}).name;
          throw new Error(`That code is for ${who || 'another player'}. Ask the host for yours.`);
        }
      } catch (e) { toast(e.message); return this.guestScanOne(); }
      const id = await Ident.get();
      const longWay = '<button class="primary block" data-pair="retry">Pair the long way</button><button class="ghost block" data-pair="cancel">Cancel</button>';
      if (!id) return this.show(`<h2>This phone needs the long way</h2><p class="muted">This browser can’t remember its connection keys, so it has to pair with two scans.</p>${longWay}`);
      this.show('<div class="waiting"><div class="spinner"></div><h2>Reconnecting…</h2><p class="muted">Both phones must be on the same Wi-Fi or hotspot.</p></div>');
      let pc, dc;
      try {
        pc = new RTCPeerConnection({ iceServers: [], certificates: [id.cert] });
        dc = pc.createDataChannel('gn', { negotiated: true, id: 0 });
        await pc.setRemoteDescription({ type: 'offer', sdp: d.sdp });
        const ans = (await pc.createAnswer()).sdp
          .replace(/a=ice-ufrag:\S+/, `a=ice-ufrag:${id.ufrag}`).replace(/a=ice-pwd:\S+/, `a=ice-pwd:${id.pwd}`).replace(/a=setup:\S+/, 'a=setup:active');
        await pc.setLocalDescription({ type: 'answer', sdp: ans });
      } catch (e) {
        try { pc && pc.close(); } catch (er) {}
        return this.show(`<h2>One-scan reconnect isn’t supported here</h2><p class="muted">${esc(e.message)}</p>${longWay}`);
      }
      Guest.code = d.extra.split('.')[0];
      Guest.ident = { fp: id.fp, ufrag: id.ufrag, pwd: id.pwd };
      const conn = dcConn(pc, dc);
      Guest.attachConn(conn);
      const t = setTimeout(() => {
        if (!conn.open) this.show(`<h2>Couldn’t reconnect</h2><p class="muted">Check both phones are on the same Wi-Fi or hotspot, then try again.</p>
          <button class="primary block" data-pair="g1">Scan again</button><button class="block" data-pair="retry">Pair the long way</button><button class="ghost block" data-pair="cancel">Cancel</button>`);
      }, 15000);
      conn.on('open', () => clearTimeout(t));
    },
  };
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pair]');
    if (!b) return;
    e.stopPropagation();
    switch (b.dataset.pair) {
      case 'cancel':
        Pair.close();
        if (session && session.role === 'qguest' && !(Guest.conn && Guest.conn.open)) { if (!session.pid) goHome(''); else render(); }
        return;
      case 'gscan': return Pair.guestScan();
      case 'retry': return Pair.guestStart(Guest.name, Guest.pid);
      case 'hadd': return Pair.hostAdd();
      case 'hre': return Pair.hostReconnect(b.dataset.pid);
      case 'g1': return Pair.guestScanOne();
      case 'copy': {
        const t = document.getElementById('pairMine');
        try { await navigator.clipboard.writeText(t.value); toast('Code copied'); } catch (er) { t.select(); toast('Select the text and copy it'); }
        return;
      }
      case 'paste': { const v = (document.getElementById('pairPaste') || {}).value; if (v && Pair.onPaste) Pair.onPaste(v.trim()); return; }
    }
  }, true);

  function goHome(msg) {
    Guest.stop(); Local.stop(); Pair.close();
    if (session && (session.role === 'host' || session.role === 'qhost')) Host.close();
    setSession(null); state = null; ui.homeMsg = msg || ''; net.status = 'idle'; net.msg = '';
    history.replaceState(null, '', location.href.split('#')[0]);
    render();
  }

  async function act(type, payload) {
    const a = Object.assign({ type }, payload || {});
    const err = session.role === 'host' || session.role === 'qhost' ? Host.apply(session.pid, a) : session.role === 'local' ? await Local.send(a) : await Guest.send(a);
    if (err) toast(err);
    return err;
  }

  /* ======================= installable / offline app ======================= */
  let installEvt = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (!session) render(); });
  if ('serviceWorker' in navigator && window.isSecureContext && !LOCAL) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'updated') checkUpdate(); });
    // compare this page's build stamp with the newest copy saved for offline use
    const MY_BUILD = (document.querySelector('meta[name=gn-build]') || {}).content;
    var checkUpdate = async () => {
      if (ui.updateReady || !MY_BUILD || !window.caches) return;
      try {
        const res = await caches.match(new URL('index.html', location.href).href, { ignoreSearch: true });
        const m = res && (await res.text()).match(/<meta name="gn-build" content="([0-9a-f]+)"/);
        if (m && m[1] !== MY_BUILD) { ui.updateReady = true; render(); }
      } catch (e) {}
    };
    window.addEventListener('load', () => [1500, 5000, 15000, 40000].forEach((t) => setTimeout(checkUpdate, t)));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(checkUpdate, 2000); });
  }
  const updateBanner = () => (ui.updateReady
    ? `<div class="banner update">A new version of Game Night is ready. ${btn('Update now', 'reloadApp', {}, 'mini')}</div>` : '');

  /* ======================= keep screen awake ======================= */
  let wakeLock = null;
  async function keepAwake() {
    if (!session || !('wakeLock' in navigator) || document.visibilityState !== 'visible' || wakeLock) return;
    try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } catch (e) {}
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !session) return;
    keepAwake();
    if (session.role === 'guest' && !(Guest.conn && Guest.conn.open)) { Guest.tries = 0; Guest.connect(); }
    if (session.role === 'local' && (!Local.es || Local.es.readyState === 2)) Local.start(session.code, session.name, session.pid);
    if (session.role === 'host' && Host.peer && Host.peer.disconnected && !Host.peer.destroyed) { try { Host.peer.reconnect(); } catch (e) { Host.retry(500); } }
  });
  window.addEventListener('beforeunload', (e) => {
    if (session && (session.role === 'host' || session.role === 'qhost') && Host.room && Host.room.players.length > 1) { e.preventDefault(); e.returnValue = ''; }
  });

  /* ======================= helpers for views ======================= */
  const N = (id) => {
    if (id === 'skip') return 'Skip';
    const g = state && state.game;
    const n = (g && g.names[id]) || ((state && state.players.find((p) => p.id === id)) || {}).name || '?';
    return esc(n);
  };
  const isHost = () => state && state.hostId === state.you;
  function btn(label, action, payload, cls, o) {
    o = o || {};
    return `<button class="${cls || ''}" data-act="${action}" data-payload="${esc(JSON.stringify(payload || {}))}"` +
      `${o.confirm ? ` data-confirm="${esc(o.confirm)}"` : ''}${o.disabled ? ' disabled' : ''}>${label}</button>`;
  }
  function picker(ids, action, label, cls, o) {
    o = o || {};
    const items = ids.map((id) => `<button class="pick ${ui.sel === id ? 'sel' : ''}" data-act="sel" data-v="${esc(id)}">${N(id)}</button>`).join('');
    const ok = ui.sel && ids.includes(ui.sel);
    return `<div class="picks">${items}</div>` +
      btn(ok ? label.replace('%', N(ui.sel)) : 'Choose a player', action, { target: ui.sel }, `${cls || 'primary'} block`,
        { disabled: !ok, confirm: ok && o.confirm ? o.confirm.replace('%', (state.game.names[ui.sel] || '')) : '' });
  }
  function header() {
    const g = state.game;
    const title = g ? Engine.GAMES[g.type].name : 'Lobby';
    const me = state.players.find((p) => p.id === state.you);
    const label = { online: 'Connected', connecting: 'Connecting', reconnecting: 'Reconnecting', idle: '' }[net.status];
    const qh = session && session.role === 'qhost';
    const away = qh ? state.players.filter((p) => !p.connected).length : 0;
    return `<header class="top"><div><span class="brand">${title}</span><span class="sub">Room ${esc(state.code)} · ${esc(me ? me.name : '')}${session && session.role.startsWith('q') ? ' · no internet' : ''}</span></div>` +
      (qh ? `<button class="mini addp" data-act="pairAdd">+ Player</button>` : `<span class="net ${net.status}">${label}</span>`) + '</header>' +
      (net.status !== 'online' && net.msg ? `<div class="banner">${esc(net.msg)}</div>` : '') +
      (away ? `<div class="banner away"><span>Disconnected: tap a name, then they scan your code.</span><span class="awaybtns">${state.players.filter((p) => !p.connected).map((p) => btn(`Reconnect ${esc(p.name)}`, 'pairRe', { target: p.id }, 'mini')).join('')}</span></div>` : '');
  }
  function logBox(log) {
    const items = log.slice().reverse();
    const shown = ui.fullLog ? items : items.slice(0, 6);
    return `<section class="card"><h3>What happened</h3><ol class="log">${shown.map((l) => `<li>${esc(l)}</li>`).join('')}</ol>` +
      (items.length > 6 ? `<button class="ghost block" data-act="toggleLog">${ui.fullLog ? 'Show less' : 'Show all ' + items.length}</button>` : '') + '</section>';
  }
  function hostTools() {
    if (!isHost()) return '';
    const g = state.game;
    if (g.phase === 'over') return '';
    return `<div class="tools">${removeTools(g)}${btn('End game, back to lobby', 'endGame', {}, 'ghost block', { confirm: 'End this game for everyone?' })}</div>`;
  }
  /* Host: take a player who walked away out of the game, so everyone else can keep playing. */
  const REMOVE_WHAT = {
    sh: 'They count as executed. If they were Hitler, the game ends with no winner.',
    mafia: 'They count as dead, and votes or picks on them are cleared.',
    liars: 'They’re out. If it was their turn, the cards are dealt again.',
    poker: 'They fold this hand and leave the table.',
    teenpatti: 'They pack this hand and leave the table.',
    blackjack: 'They stand this round and leave the table.',
  };
  function removeTools(g) {
    if (!isHost() || g.phase === 'over') return '';
    const left = g.left || {}, table = ['poker', 'teenpatti', 'blackjack'].includes(g.type);
    const ids = g.order.filter((id) => id !== state.you && !left[id] && (table || g.alive[id]));
    if (!ids.length) return '';
    const conn = (id) => (state.players.find((p) => p.id === id) || {}).connected;
    ids.sort((a, b) => (conn(a) ? 1 : 0) - (conn(b) ? 1 : 0));
    const tourney = table && g.settings && g.settings.mode === 'tournament';
    const what = REMOVE_WHAT[g.type] + (tourney ? ' In a tournament they finish in last place still open.' : table ? ' They keep their chips and can sit back down later.' : '');
    return `<details class="removebox" ${ui.removeOpen ? 'open' : ''}><summary data-act="toggleRemove">Remove a player who left</summary>
      <p class="small muted">${what} They stay in the room and can watch.</p>
      <div class="awaybtns">${ids.map((id) => btn(`<span class="dot ${conn(id) ? '' : 'off'}"></span> ${N(id)}`, 'dropPlayer', { target: id }, 'mini', { confirm: `Take ${state.game.names[id] || 'this player'} out of the game? ${what}` })).join('')}</div></details>`;
  }
  function leftNote(g) {
    return g.left && g.left[state.you] ? '<div class="banner">The host took you out of this game while you were away. You can watch, and join the next one.</div>' : '';
  }
  function overBox(title, cls) {
    const g = state.game;
    return `<section class="card over ${cls}"><div class="eyebrow">Game over</div><div class="big">${title}</div><p>${esc(g.winReason)}</p>` +
      (isHost() ? `<div class="row">${btn('Play again', 'start', {}, 'primary')}${btn('Back to lobby', 'endGame', {}, '')}</div>`
        : '<p class="muted small">Waiting for the host to start another round…</p>') + '</section>';
  }
  function notesHtml(notes) {
    if (!notes.length) return '';
    return `<div class="notes"><div class="eyebrow">Your secret info</div>${notes.map((n) => `<div>• ${esc(n)}</div>`).join('')}</div>`;
  }
  function roleCard(r, body, notes) {
    if (!ui.roleOpen) {
      return `<div class="rolecard closed" data-act="toggleRole"><div class="lock">Tap to see your secret role${notes.length ? ' and info' : ''}</div><div class="small">Hide your screen from the others first</div></div>`;
    }
    return `<div class="rolecard ${r.cls}" data-act="toggleRole"><div class="eyebrow">Your secret role</div><div class="role">${r.title}</div>` +
      (r.sub ? `<div class="small">${r.sub}</div>` : '') + `<p>${body}</p>${notesHtml(notes)}<div class="small dim">Tap to hide</div></div>`;
  }

  /* ======================= HOME ======================= */
  function renderHome() {
    const code = (location.hash.slice(1) || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    const name = store.get('lpg-name') || '';
    app.innerHTML = `
      <div class="hero">
        <div class="fan" aria-hidden="true">${[-2, -1, 0, 1, 2].map((i) => `<span style="--i:${i}"></span>`).join('')}</div>
        <h1>Party games for the phones in the room</h1>
        <p class="lede">Bluffing, deduction and card games for everyone in the room. One person makes a room and everyone else joins. No app to install.</p>
        ${LOCAL ? '<p class="pill-ok">Offline mode: playing over this Wi-Fi or hotspot, no internet needed.</p>' : ''}
      </div>
      ${updateBanner()}
      ${ui.homeMsg ? `<div class="banner">${esc(ui.homeMsg)}</div>` : ''}
      <section class="card">
        <label for="name">Your name</label>
        <input id="name" maxlength="16" autocomplete="nickname" placeholder="e.g. Priya" value="${esc(name)}">
      </section>
      <section class="card ${code ? 'focus' : ''}">
        <h2>Join a game</h2>
        <label for="code">Room code</label>
        <input id="code" maxlength="4" autocapitalize="characters" autocomplete="off" placeholder="ABCD" value="${esc(code)}" class="codein">
        <button class="primary block" data-act="join">Join room</button>
      </section>
      <section class="card">
        <h2>Host a game</h2>
        <p class="muted small">${LOCAL ? 'The game runs on the server, so phones can lock their screens safely.' : 'Your phone runs the game, so keep this page open with the screen on.'}</p>
        <button class="${code ? '' : 'primary'} block" data-act="host">Create a room</button>
      </section>
      ${Pair.canPair() ? `<section class="card offline-card">
        <h2>No internet?</h2>
        <p class="small muted">Put every phone on one Wi-Fi or hotspot (it doesn’t need data). Phones pair by scanning each other’s QR codes.</p>
        <div class="row">${btn('Host without internet', 'qhost', {}, '')}${btn('Join without internet', 'qjoin', {}, '')}</div>
        ${installHint()}
      </section>` : ''}
      <p class="foot">Secret Hitler is by Goat, Wolf &amp; Cabbage, CC BY-NC-SA 4.0. This is a fan-made helper for personal play.</p>`;
  }
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  function installHint() {
    if (standalone() || !window.isSecureContext) return '';
    if (installEvt) return `${btn('Install Game Night on this phone', 'install', {}, 'ghost block')}<p class="small muted">Then it opens without internet.</p>`;
    const ios = /iP(hone|ad|od)/.test(navigator.userAgent);
    return `<p class="small muted tip"><b>Before you go offline:</b> ${ios ? 'tap Share, then <b>Add to Home Screen</b>' : 'open the browser menu (⋮), then <b>Add to Home screen</b> or <b>Install app</b>'}, so Game Night opens without internet.</p>`;
  }
  function readName() {
    const el = document.getElementById('name');
    const name = (el ? el.value : '').trim();
    if (!name) { toast('Enter your name first'); el && el.focus(); return null; }
    store.set('lpg-name', name);
    return name;
  }
  function doHost() {
    const name = readName(); if (!name) return;
    if (LOCAL) {
      postJson('/api/create', { name }).then((r) => {
        setSession({ role: 'local', code: r.room, pid: r.pid, name });
        ui.homeMsg = ''; location.hash = r.room;
        Local.start(r.room, name, r.pid); keepAwake();
      }).catch((e) => toast(e.status ? e.message : 'Can’t reach the game server.'));
      return;
    }
    if (typeof Peer === 'undefined') return toast('Networking failed to load. Check your internet connection.');
    const room = Engine.newRoom(null, name);
    setSession({ role: 'host', code: room.code, pid: room.hostId, name });
    ui.homeMsg = '';
    location.hash = room.code;
    Host.start(room, true);
    keepAwake();
  }
  function doJoin() {
    const name = readName(); if (!name) return;
    const code = document.getElementById('code').value.trim().toUpperCase();
    if (!/^[A-Z]{4}$/.test(code)) return toast('Room codes are 4 letters');
    if (LOCAL) {
      setSession({ role: 'local', code, pid: null, name });
      ui.homeMsg = ''; state = null; net.msg = ''; location.hash = code;
      Local.start(code, name, null); keepAwake();
      return;
    }
    if (typeof Peer === 'undefined') return toast('Networking failed to load. Check your internet connection.');
    setSession({ role: 'guest', code, pid: null, name });
    ui.homeMsg = ''; state = null; net.msg = '';
    location.hash = code;
    Guest.start(code, name, null);
    keepAwake();
  }

  function doHostOffline() {
    const name = readName(); if (!name) return;
    const room = Engine.newRoom(null, name);
    setSession({ role: 'qhost', code: room.code, pid: room.hostId, name });
    ui.homeMsg = '';
    Host.mode = 'qr'; Host.start(room, true);
    keepAwake();
  }
  function doJoinOffline() {
    const name = readName(); if (!name) return;
    setSession({ role: 'qguest', code: null, pid: null, name });
    ui.homeMsg = ''; state = null;
    Pair.guestStart(name, null);
    keepAwake();
  }

  /* ======================= LOBBY ======================= */
  function lobby() {
    const s = state, host = isHost(), n = s.players.length;
    const url = joinUrl(s.code);
    let qr = '';
    try { const q = qrcode(0, 'M'); q.addData(url); q.make(); qr = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } catch (e) {}
    const mod = Engine.GAMES[s.gameType];
    const need = [mod.min, mod.max];
    const ok = n >= need[0] && n <= need[1];
    const gameOpt = (k, t, d, kind) => `<button class="opt ${kind} ${s.gameType === k ? 'sel' : ''}" ${host ? `data-act="setGame" data-payload="${esc(JSON.stringify({ game: k }))}"` : 'disabled'}><b>${t}</b><span>${d}</span></button>`;
    const offline = session.role === 'qhost' || session.role === 'qguest';
    const invite = offline
      ? (host ? `<section class="card"><h2>Add players (no internet)</h2>
          <p class="small muted">Everyone connects to the same Wi-Fi or hotspot. Each player opens Game Night and taps <b>Join without internet</b>, then shows you a code. Tap below and scan it.</p>
          ${btn('Add a player', 'pairAdd', {}, 'primary block big-btn')}</section>`
        : `<section class="card"><p class="small muted">Room <b>${esc(s.code)}</b>, connected directly to the host’s phone. New players pair with the host.</p></section>`)
      : null;
    return `${header()}${session.role === 'host' || session.role === 'guest' || session.role === 'local' ? updateBanner() : ''}
      ${invite || `<section class="card invite">
        <div class="qr">${qr}</div>
        <div><div class="eyebrow">Room code</div><div class="code">${esc(s.code)}</div>
        <p class="small muted">Scan the code with a phone camera, or open this page and type the room code.</p>
        ${LOCAL && /^(localhost|127\.)/.test(location.hostname) && !(LOCAL.lan && LOCAL.lan.length) ? '<p class="small warn">This QR code points to “localhost”, which other phones can’t open. Open this page using this device’s Wi-Fi address instead (shown where you started the server).</p>' : ''}
        <button class="ghost small" data-act="copy" data-v="${esc(url)}">Copy invite link</button></div>
      </section>`}
      <section class="card"><h3>Players · ${n}</h3><ul class="plist">${s.players.map((p) => `
        <li><span class="dot ${p.connected ? '' : 'off'}"></span><span class="grow">${esc(p.name)}${p.id === s.you ? ' <span class="muted">(you)</span>' : ''}</span>
        ${p.id === s.hostId ? '<span class="badge gold">Host</span>' : ''}
        ${host && p.id !== s.you ? btn('Remove', 'kick', { target: p.id }, 'mini', { confirm: `Remove ${p.name}?` }) : ''}</li>`).join('')}
      </ul>${n < 2 ? '<p class="small muted">Waiting for friends to join…</p>' : ''}</section>
      <section class="card"><h3>Game</h3>
        <div class="opts">${gameOpt('sh', 'Secret Hitler', '5–10 players', 'k-sh')}${gameOpt('mafia', 'Mafia', '4+ players', 'k-maf')}${gameOpt('poker', 'Texas Hold’em', '2–10 players', 'k-pok')}${gameOpt('teenpatti', 'Teen Patti', '2–10 players', 'k-tp')}${gameOpt('blackjack', 'Blackjack', '1–7 players vs the dealer', 'k-bj')}${gameOpt('liars', 'Liar’s Deck', '2–6 · Liar’s Bar style', 'k-liar')}</div>
        ${settingsHtml(s.gameType, host, n)}
        <button class="ghost block" data-act="toggleRules">${ui.rules ? 'Hide rules' : 'How to play'}</button>
        ${ui.rules ? rulesHtml(s.gameType) : ''}
      </section>
      ${host ? btn(ok ? 'Start game' : `Needs ${need[0]}${need[1] < 20 ? '–' + need[1] : '+'} players (have ${n})`, 'start', {}, 'primary block big-btn', { disabled: !ok })
        : '<p class="center muted">Waiting for the host to start…</p>'}
      <div class="tools">${host ? btn('Close room', 'closeRoom', {}, 'ghost block', { confirm: 'Close the room for everyone?' })
        : btn('Leave room', 'leave', {}, 'ghost block', { confirm: 'Leave this room?' })}</div>`;
  }
  function settingsHtml(type, host, n) {
    const st = state.settings[type] || {};
    const opts = (Engine.GAMES[type].options) || {};
    const auto = Engine.mafiaAuto(n);
    const LBL = {
      mafia: { mafiaCount: ['Mafia players', (v) => (v ? v : `Auto (${auto})`)], doctor: ['Doctor'], detective: ['Detective'], reveal: ['Reveal roles when someone dies'] },
      poker: {
        mode: ['Game type', (v) => (v === 'tournament' ? 'Tournament: blinds rise, no rebuys, one winner' : 'Cash game: fixed blinds, rebuys allowed')],
        stack: ['Starting chips', (v) => v], blinds: [st.mode === 'tournament' ? 'Starting blinds' : 'Blinds', (v) => v],
        levelHands: ['Blinds go up every', (v) => `${v} hands`], rebuy: ['Allow rebuys'], hints: ['Show each player their hand strength (great for beginners)'],
      },
      teenpatti: {
        mode: ['Game type', (v) => (v === 'tournament' ? 'Tournament: boot rises, no rebuys, one winner' : 'Cash game: fixed boot, rebuys allowed')],
        stack: ['Starting chips', (v) => v], boot: [st.mode === 'tournament' ? 'Starting boot (everyone pays to play a hand)' : 'Boot (everyone pays to play a hand)', (v) => v],
        levelHands: ['Boot goes up every', (v) => `${v} hands`],
        potLimit: ['Pot limit', (v) => (v ? `${v}× the boot (${v * st.boot} to start)` : 'No limit')], rebuy: ['Allow rebuys'], hints: ['Show each player their hand strength (great for beginners)'],
      },
      blackjack: { stack: ['Starting chips', (v) => v], minBet: ['Minimum bet', (v) => `${v} (max ${v * 50})`], decks: ['Decks in the shoe', (v) => v], h17: ['Dealer hits soft 17'], rebuy: ['Allow rebuys'] },
    }[type];
    if (!LBL) return '';
    const skip = type === 'poker' || type === 'teenpatti' ? (st.mode === 'tournament' ? ['rebuy'] : ['levelHands']) : [];
    const keys = Object.keys(LBL).filter((k) => !skip.includes(k));
    if (!host) {
      return `<p class="small muted">${keys.map((k) => {
        const [label, f] = LBL[k];
        return typeof st[k] === 'boolean' ? (st[k] ? label : '') : `${label.split(' (')[0]}: ${f(st[k])}`;
      }).filter(Boolean).join(' · ')}</p>`;
    }
    return `<div class="settings">${keys.map((k) => {
      const [label, f] = LBL[k];
      const attrs = `data-opt="${k}" data-game="${type}"`;
      if (typeof st[k] === 'boolean') return `<label class="check"><input type="checkbox" ${attrs} ${st[k] ? 'checked' : ''}> ${label}</label>`;
      return `<label>${label}<select ${attrs}>${opts[k].map((v) => `<option value="${esc(v)}" ${String(st[k]) === String(v) ? 'selected' : ''}>${esc(f(v))}</option>`).join('')}</select></label>`;
    }).join('')}</div>`;
  }
  function rulesHtml(type) {
    const sh = [
      'Everyone is secretly a Liberal or a Fascist. One Fascist is Hitler. Fascists know each other; Hitler only knows them in 5–6 player games.',
      'Each round the President nominates a Chancellor and everyone votes Ja or Nein. More than half must say Ja.',
      'If elected, the President draws 3 policies and discards one. The Chancellor discards one more and enacts the last.',
      'Some Fascist policies give the President a power: peek at the deck, investigate a player, call a special election, or execute someone.',
      'Liberals win with 5 Liberal policies or by executing Hitler. Fascists win with 6 Fascist policies, or by electing Hitler Chancellor once 3 Fascist policies are down.',
      'Three failed votes in a row enact the top policy automatically. The last elected President and Chancellor can’t be the next Chancellor.',
      'Talk, accuse and lie out loud. The phones only handle the secret parts.',
    ];
    const mafia = [
      'Everyone is secretly Mafia, Doctor, Detective or Villager. The Mafia know each other.',
      'At night every living player taps a choice, so no one can tell who has a special role. Mafia pick a victim, the Doctor protects someone and the Detective checks someone. Villagers just pick a suspect for show.',
      'In the morning the app announces who died. Then discuss and vote. The player with the most votes is out, but a tie or too many skips means nobody leaves.',
      'The Town wins when every Mafia member is gone. The Mafia win once they equal or outnumber everyone else.',
      'Dead players can see every role. No hints!',
    ];
    const poker = [
      'Everyone gets two private cards. Five shared cards come out in stages: the flop (3), the turn (1) and the river (1).',
      'The two players left of the dealer post the small and big blinds. Betting goes around after each stage: fold, check, call, bet or raise.',
      'Make the best five-card hand from your two cards and the five shared cards. Best hand at showdown takes the pot, or win by making everyone else fold.',
      'Hands from best to worst: straight flush, four of a kind, full house, flush, straight, three of a kind, two pair, pair, high card.',
      'Tournament (the default): everyone starts with the same chips, the blinds go up every few hands, and there are no rebuys. Lose your chips and you’re out. Last player with chips wins.',
      'Cash game: fixed blinds, and you can rebuy if you run low. Chips are for fun only.',
      'Side pots: if someone goes all in for less, they can only win what they matched from each player. Bets above that go into a side pot for the others.',
    ];
    const teen = [
      'Everyone pays the boot and gets three cards face down. You can play blind (without looking) or look at your cards to become “seen”.',
      'On your turn, a blind player bets the current stake and a seen player bets double (chaal). Raising doubles the stake. You can pack (fold) at any time.',
      'Side show: a seen player can pay a chaal and ask the previous seen player to compare cards privately. If they accept, the weaker hand packs.',
      'Show: when only two players are still betting, either can pay to see both hands. The best hand wins the pot, and the player who asked loses a tie.',
      'Hands from best to worst: trail (three of a kind), pure sequence, sequence, color, pair, high card. A-K-Q is the top sequence, then A-2-3.',
      'Tournament (the default): the boot goes up every few hands and there are no rebuys. If you can’t cover the boot, you play the hand all in with what you have. Last player with chips wins.',
      'Chips are for fun only. If the pot reaches the pot limit (a multiple of the current boot), everyone left shows their cards.',
    ];
    const blackjack = [
      'Everyone plays against the dealer, not each other, and all at the same time. Place a bet, then get two cards. The dealer shows one card.',
      'Get closer to 21 than the dealer without going over. Number cards count as their number, face cards as 10, and an ace as 1 or 11.',
      'Hit to take a card, stand to stop, double to double your bet for exactly one more card, or split a pair into two hands for another bet.',
      'Blackjack (an ace and a 10-value card) pays 3 to 2. Other wins pay 1 to 1 and ties get your bet back. The dealer must draw to 17.',
      'Split aces get one card each. A 21 after a split counts as 21, not blackjack. Chips are for fun only.',
    ];
    const liars = [
      'The deck has Kings, Queens, Aces and a few Jokers. Everyone gets 5 cards, and each round the app picks a table card (Kings, Queens or Aces).',
      'On your turn, play 1–3 cards face down and claim they’re all the table card. Lying is allowed. Jokers count as anything.',
      'The next player either plays their own cards or calls “Liar!” on you. The cards are flipped: if any isn’t the table card or a Joker, the player who played them loses. Otherwise the caller loses.',
      'The loser pulls the trigger on their own revolver: 6 chambers, 1 bullet. Every survived pull makes the next one more likely to fire. Then a new round is dealt.',
      'If everyone else is out of cards, you have to call Liar. Last one standing wins.',
    ];
    return `<ol class="rules">${({ sh, mafia, poker, teenpatti: teen, blackjack, liars })[type].map((r) => `<li>${r}</li>`).join('')}</ol>`;
  }

  /* ======================= SECRET HITLER ======================= */
  const POWER_SHORT = { peek: 'Peek', investigate: 'Investigate', special: 'Special election', kill: 'Execute' };
  const POWER_LONG = {
    peek: 'Look at the top three policies of the deck.',
    investigate: 'Choose a player to see their party membership.',
    special: 'Choose anyone to be the next Presidential Candidate.',
    kill: 'Execute a player. If it’s Hitler, the Liberals win.',
  };
  function policyCards(hand, selectable) {
    return `<div class="policies">${hand.map((c, i) => `<button class="policy ${c} ${selectable && ui.sel === String(i) ? 'sel' : ''}" ${A(`pol:${ui.key}:${hand.length}:${i}`, 380, i * 110)} ${selectable ? `data-act="sel" data-v="${i}"` : 'disabled'}><span class="pt">${c === 'L' ? 'Liberal' : 'Fascist'}</span><span class="ps">policy</span></button>`).join('')}</div>`;
  }
  function shPanel(g) {
    const me = g.me, you = state.you;
    const isPres = you === g.president, isChan = you === g.chancellor;
    const alive = me && g.alive[you];
    const wait = (h, p) => `<section class="card panel"><h2>${h}</h2><p class="muted">${p}</p></section>`;
    if (g.phase === 'over') return '';
    let deadNote = me && !alive && !g.left[state.you] ? '<div class="banner">You were executed. Stay silent for the rest of the game.</div>' : '';
    switch (g.phase) {
      case 'nominate':
        if (isPres && alive) return deadNote + `<section class="card panel act"><h2>You’re the Presidential Candidate</h2><p>Nominate a Chancellor.</p>${picker(g.eligible, 'nominate', 'Nominate %')}</section>`;
        return deadNote + wait('Waiting for a nomination', `<b>${N(g.president)}</b> is choosing a Chancellor.`);
      case 'vote': {
        const head = `<h2>Vote on this government</h2><div class="gov"><div><span class="eyebrow">President</span><b>${N(g.president)}</b></div><div><span class="eyebrow">Chancellor</span><b>${N(g.chancellor)}</b></div></div>`;
        const count = `<p class="small muted center">${g.voted.length} of ${g.order.filter((id) => g.alive[id]).length} have voted. Votes are revealed together.</p>`;
        if (!alive) return deadNote + `<section class="card panel">${head}${count}</section>`;
        return `<section class="card panel act">${head}<div class="ballots">
          ${btn('<span>Ja!</span><small>Yes</small>', 'vote', { ja: true }, 'ballot ja ' + (me.vote === true ? 'sel' : ''))}
          ${btn('<span>Nein!</span><small>No</small>', 'vote', { ja: false }, 'ballot nein ' + (me.vote === false ? 'sel' : ''))}</div>
          ${count}${me.vote !== null ? '<p class="small center">You can change your vote until the last one comes in.</p>' : ''}</section>`;
      }
      case 'pres_legislate':
        if (isPres && me.hand) return `<section class="card panel act"><h2>Discard one policy</h2><p>The other two go to Chancellor ${N(g.chancellor)}.</p>${policyCards(me.hand, true)}
          ${btn(ui.sel !== null ? 'Discard this policy' : 'Tap a policy to discard', 'presDiscard', { index: Number(ui.sel) }, 'primary block', { disabled: ui.sel === null })}</section>`;
        return deadNote + wait('The President is choosing', `<b>${N(g.president)}</b> drew three policies and is discarding one.`);
      case 'chan_legislate':
        if (isChan && me.hand) return `<section class="card panel act"><h2>Enact one policy</h2><p>The other will be discarded.</p>${policyCards(me.hand, true)}
          ${btn(ui.sel !== null ? 'Enact this policy' : 'Tap a policy to enact', 'chanEnact', { index: Number(ui.sel) }, 'primary block', { disabled: ui.sel === null })}
          ${g.vetoUnlocked && !g.vetoDenied ? btn('Propose a veto (discard both)', 'veto', {}, 'ghost block', { confirm: 'Ask the President to veto both policies?' }) : ''}
          ${g.vetoDenied ? '<p class="small muted">The President refused the veto.</p>' : ''}</section>`;
        return deadNote + wait('The Chancellor is choosing', `<b>${N(g.chancellor)}</b> has two policies and will enact one.`);
      case 'veto':
        if (isPres) return `<section class="card panel act"><h2>Veto requested</h2><p>Chancellor ${N(g.chancellor)} wants to discard both policies. If you agree, the election tracker moves forward.</p>
          <div class="row">${btn('Agree to veto', 'vetoReply', { accept: true }, 'primary')}${btn('Refuse', 'vetoReply', { accept: false }, '')}</div></section>`;
        return deadNote + wait('Veto requested', `Chancellor <b>${N(g.chancellor)}</b> asked to veto. Waiting for President <b>${N(g.president)}</b>.`);
      case 'power': {
        const others = g.order.filter((id) => g.alive[id] && id !== g.president);
        if (!isPres) return deadNote + wait(`Power: ${POWER_SHORT[g.power]}`, `President <b>${N(g.president)}</b>: ${POWER_LONG[g.power]}`);
        let body = '';
        if (g.power === 'peek') body = `${policyCards(me.peek || [], false)}<p class="small muted">The top card is on the left. Keep this to yourself, or lie about it.</p>${btn('Done', 'peekDone', {}, 'primary block')}`;
        if (g.power === 'investigate') body = picker(g.investigable, 'investigate', 'Investigate %');
        if (g.power === 'special') body = picker(others, 'special', 'Make % the next candidate');
        if (g.power === 'kill') body = picker(others, 'kill', 'Execute %', 'danger', { confirm: 'Execute %? This can’t be undone.' });
        return `<section class="card panel act"><div class="eyebrow">Presidential power</div><h2>${POWER_SHORT[g.power]}</h2><p>${POWER_LONG[g.power]}</p>${body}</section>`;
      }
    }
    return '';
  }
  function shBoards(g) {
    const lib = Array.from({ length: 5 }, (_, i) => `<div class="slot ${i < g.lib ? 'on' : ''}" ${i < g.lib ? A(`slotL:${g.id}:${i}`, 500) : ''}>${i < g.lib ? 'L' : i === 4 ? 'Win' : ''}</div>`).join('');
    const fas = Array.from({ length: 6 }, (_, i) => `<div class="slot ${i < g.fas ? 'on' : ''}" ${i < g.fas ? A(`slotF:${g.id}:${i}`, 500) : ''}>${i < g.fas ? 'F' : i === 5 ? 'Win' : (POWER_SHORT[g.board[i]] || '')}</div>`).join('');
    const dots = [1, 2, 3].map((i) => `<span class="tdot ${i <= g.tracker ? 'on' : ''}"></span>`).join('');
    return `<section class="card boards">
      <div class="trackhead"><h3>Liberal</h3><span>${g.lib}/5</span></div><div class="track lib">${lib}</div>
      <div class="trackhead"><h3>Fascist</h3><span>${g.fas}/6</span></div><div class="track fas">${fas}</div>
      <div class="meta"><span>Failed votes ${dots}</span><span>Deck ${g.deckCount} · Discard ${g.discardCount}</span></div>
      ${g.fas >= 3 && g.phase !== 'over' ? '<p class="warn small">Hitler elected Chancellor now means a Fascist win.</p>' : ''}
      ${g.vetoUnlocked ? '<p class="small muted">Veto power is unlocked.</p>' : ''}</section>`;
  }
  const SH_ROLE = { liberal: 'Liberal', fascist: 'Fascist', hitler: 'Hitler' };
  function shPlayers(g) {
    return `<section class="card"><h3>Players in seat order</h3><ul class="plist">${g.order.map((id) => {
      const p = state.players.find((x) => x.id === id);
      const b = [];
      if (id === g.president) b.push('<span class="badge gold">President</span>');
      if (id === g.chancellor) b.push(`<span class="badge violet">${g.phase === 'vote' ? 'Nominee' : 'Chancellor'}</span>`);
      if (g.phase === 'nominate' && g.alive[id] && id !== g.president && !g.eligible.includes(id)) b.push('<span class="badge">Term-limited</span>');
      if (g.phase === 'vote' && g.voted.includes(id)) b.push('<span class="badge">Voted</span>');
      if (g.roles) b.push(`<span class="badge ${g.roles[id] === 'liberal' ? 'blue' : 'red'}">${SH_ROLE[g.roles[id]]}</span>`);
      return `<li class="${g.alive[id] ? '' : 'dead'}"><span class="dot ${p && p.connected ? '' : 'off'}"></span><span class="grow">${N(id)}${id === state.you ? ' <span class="muted">(you)</span>' : ''}${g.alive[id] ? '' : ` <span class="muted">· ${g.left[id] ? 'left' : 'executed'}</span>`}</span>${b.join('')}</li>`;
    }).join('')}</ul></section>`;
  }
  function shLastVote(g) {
    const v = g.lastVote; if (!v) return '';
    return `<section class="card"><h3>Last vote: ${v.passed ? '<span class="okc">passed</span>' : '<span class="badc">failed</span>'} ${v.ja}–${v.nein}</h3>
      <p class="small muted">President ${N(v.president)} · Chancellor ${N(v.chancellor)}</p>
      <div class="chips">${Object.entries(v.votes).map(([id, ja]) => `<span class="chip ${ja ? 'ja' : 'nein'}">${N(id)} · ${ja ? 'Ja' : 'Nein'}</span>`).join('')}</div></section>`;
  }
  function shRole(g) {
    const me = g.me;
    if (!me) return '<section class="card muted">You’re watching this game. You’ll be dealt in next round.</section>';
    const team = me.team.map((t) => `<b>${N(t.id)}</b>${t.role === 'hitler' ? ' (Hitler)' : ''}`).join(', ');
    let body;
    if (me.role === 'liberal') body = 'Enact five Liberal policies, or find and execute Hitler.';
    else if (me.role === 'fascist') body = `Fascist team: ${team}. Enact six Fascist policies, or get Hitler elected Chancellor after three Fascist policies.`;
    else body = me.team.length ? `Your Fascist: ${team}. Get yourself elected Chancellor after three Fascist policies.`
      : 'You don’t know who the Fascists are, but they know you. Act Liberal and get elected Chancellor after three Fascist policies.';
    const r = { liberal: { title: 'Liberal', cls: 'lib', sub: 'Party: Liberal' }, fascist: { title: 'Fascist', cls: 'fas', sub: 'Party: Fascist' }, hitler: { title: 'Hitler', cls: 'fas', sub: 'Party: Fascist' } }[me.role];
    return roleCard(r, body, me.notes);
  }
  function renderSH() {
    const g = state.game;
    const over = g.phase === 'over' ? overBox(g.winner === 'liberal' ? 'Liberals win' : g.winner === 'fascist' ? 'Fascists win' : 'No winner', g.winner === 'liberal' ? 'lib' : g.winner === 'fascist' ? 'fas' : '') : '';
    return header() + leftNote(g) + over + shRole(g) + shPanel(g) + shBoards(g) + shPlayers(g) + shLastVote(g) + logBox(g.log) + hostTools();
  }

  /* ======================= MAFIA ======================= */
  const MROLE = {
    mafia: { title: 'Mafia', cls: 'fas' }, doctor: { title: 'Doctor', cls: 'doc' },
    detective: { title: 'Detective', cls: 'lib' }, villager: { title: 'Villager', cls: 'vil' },
  };
  function mafiaRole(g) {
    const me = g.me;
    if (!me) return '<section class="card muted">You’re watching this game. You’ll be dealt in next round.</section>';
    const body = {
      mafia: (me.team.length ? `Your fellow Mafia: ${me.team.map((id) => `<b>${N(id)}</b>`).join(', ')}. ` : 'You’re the only Mafia member. ') + 'Each night, choose someone to eliminate. Win when you equal or outnumber the town.',
      doctor: 'Each night, choose one person to protect from the Mafia. You can protect yourself.',
      detective: 'Each night, investigate one player to learn whether they’re Mafia. Share it carefully.',
      villager: 'You have no night power. Read people, argue, and vote the Mafia out during the day.',
    }[me.role];
    return roleCard(MROLE[me.role], body, me.notes);
  }
  function mafiaPanel(g) {
    const me = g.me, you = state.you, alive = me && g.alive[you];
    if (g.phase === 'over') return '';
    let out = me && !alive ? '<div class="banner">You’re out. No talking or hints. Every role is shown in the player list.</div>' : '';
    const forceBtn = isHost() && g.waiting > 0 ? btn(g.phase === 'night' ? `Skip waiting: start the day now (${g.waiting} not done)` : `End voting now (${g.waiting} not voted)`, 'forceResolve', {}, 'ghost block small',
      { confirm: g.phase === 'night' ? 'End the night now? Anyone who hasn’t chosen loses their action.' : 'Count the votes now?' }) : '';
    if (g.phase === 'night') {
      const prompts = {
        mafia: ['Choose a victim', 'Eliminate %', 'Your team’s picks so far are below. If you disagree, the most-picked player is chosen (a tie is random).'],
        doctor: ['Choose someone to protect', 'Protect %', ''],
        detective: ['Choose someone to investigate', 'Investigate %', ''],
        villager: ['Who do you suspect?', 'Suspect %', 'This doesn’t affect the game. Everyone taps something at night so no one can tell who has a power.'],
      };
      let body = '';
      if (alive) {
        const p = prompts[me.role];
        const picks = me.mafiaPicks && Object.keys(me.mafiaPicks).length
          ? `<div class="chips">${Object.entries(me.mafiaPicks).map(([m, t]) => `<span class="chip nein">${N(m)} → ${N(t)}</span>`).join('')}</div>` : '';
        body = `<h2>${p[0]}</h2>${p[2] ? `<p class="small muted">${p[2]}</p>` : ''}${picks}${picker(me.targets, 'night', p[1], me.role === 'mafia' ? 'danger' : 'primary')}
          ${me.night ? `<p class="small center">Locked in: <b>${N(me.night)}</b>. You can change it until everyone is done.</p>` : ''}`;
      }
      return out + `<section class="card panel ${alive ? 'act' : ''}"><div class="eyebrow">Night ${g.round}</div>${body || '<h2>The town sleeps</h2>'}
        <p class="small muted center">Waiting on ${g.waiting} player${g.waiting === 1 ? '' : 's'}.</p>${forceBtn}</section>`;
    }
    // day
    const ln = g.lastNight;
    const news = ln && ln.round === g.round
      ? (ln.killed ? `<b>${N(ln.killed)}</b> was killed in the night${ln.role ? `. They were the <b>${MROLE[ln.role].title}</b>` : ''}.` : 'Everyone survived the night.') : '';
    const votes = g.dayVotes || {};
    const tally = {};
    Object.values(votes).forEach((t) => { tally[t] = (tally[t] || 0) + 1; });
    let body = '';
    if (alive) {
      const opts = g.order.filter((id) => g.alive[id] && id !== you).concat('skip');
      const items = opts.map((id) => `<button class="pick ${ui.sel === id ? 'sel' : ''}" data-act="sel" data-v="${esc(id)}">${N(id)}${tally[id] ? ` <span class="count">${tally[id]}</span>` : ''}</button>`).join('');
      const ok = ui.sel && opts.includes(ui.sel);
      body = `<div class="picks">${items}</div>${btn(ok ? (ui.sel === 'skip' ? 'Vote to skip' : `Vote out ${N(ui.sel)}`) : 'Choose a player', 'dayVote', { target: ui.sel }, 'primary block', { disabled: !ok })}
        ${votes[you] ? `<p class="small center">Your vote: <b>${N(votes[you])}</b>. You can change it until everyone has voted.</p>` : ''}`;
    }
    const cast = Object.keys(votes).length ? `<div class="chips">${Object.entries(votes).map(([v, t]) => `<span class="chip">${N(v)} → ${N(t)}</span>`).join('')}</div>` : '';
    return out + `<section class="card panel ${alive ? 'act' : ''}"><div class="eyebrow">Day ${g.round}</div><h2>${news || 'Discuss and vote'}</h2>
      <p class="small muted">Talk it out, then vote. The most votes is eliminated. A tie, or more skips than votes, means nobody leaves.</p>
      ${body}${cast}<p class="small muted center">Waiting on ${g.waiting} vote${g.waiting === 1 ? '' : 's'}.</p>${forceBtn}</section>`;
  }
  function mafiaPlayers(g) {
    const team = (g.me && g.me.team) || [];
    return `<section class="card"><h3>Players · ${g.order.filter((id) => g.alive[id]).length} alive</h3><ul class="plist">${g.order.map((id) => {
      const p = state.players.find((x) => x.id === id);
      const role = g.roles[id] || (team.includes(id) ? 'mafia' : null);
      const b = role ? `<span class="badge ${MROLE[role].cls}">${MROLE[role].title}</span>` : '';
      return `<li class="${g.alive[id] ? '' : 'dead'}"><span class="dot ${p && p.connected ? '' : 'off'}"></span><span class="grow">${N(id)}${id === state.you ? ' <span class="muted">(you)</span>' : ''}${g.alive[id] ? '' : ` <span class="muted">· ${g.left[id] ? 'left' : 'out'}</span>`}</span>${b}</li>`;
    }).join('')}</ul></section>`;
  }
  function renderMafia() {
    const g = state.game;
    const over = g.phase === 'over' ? overBox(g.winner === 'town' ? 'The Town wins' : 'The Mafia win', g.winner === 'town' ? 'lib' : 'fas') : '';
    return header() + leftNote(g) + over + mafiaRole(g) + mafiaPanel(g) + mafiaPlayers(g) + logBox(g.log) + hostTools();
  }

  /* ======================= ANIMATIONS =======================
   * The screen is re-drawn on every update, so an animation is tied to a key: the first time a key
   * is drawn its animation starts; later redraws continue it from where it is (negative delay) and
   * then drop it, so nothing replays. Turned off when the phone asks for reduced motion. */
  const REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const animSeen = new Map();
  function A(key, dur, delay) {
    if (REDUCED) return '';
    dur = dur || 400; delay = delay || 0;
    const now = performance.now();
    let t = animSeen.get(key);
    if (t === undefined) { t = now; animSeen.set(key, t); if (animSeen.size > 800) animSeen.delete(animSeen.keys().next().value); }
    const el = now - t;
    if (el > dur + delay) return '';
    return `data-anim style="animation-delay:${Math.round(delay - el)}ms"`;
  }

  /* ======================= CARD TABLES (shared) ======================= */
  const SUITS = { s: '♠', h: '♥', d: '♦', c: '♣' };
  function card(c, cls, key, delay) {
    const an = key ? A(key, 380, delay) : '';
    if (!c) return `<span class="pc back ${cls || ''}" ${an}></span>`;
    const red = c[1] === 'h' || c[1] === 'd';
    return `<span class="pc ${red ? 'red' : ''} ${cls || ''}" ${an}><b>${c[0] === 'T' ? '10' : c[0]}</b><i>${SUITS[c[1]]}</i></span>`;
  }
  const chipsFmt = (n) => Number(n).toLocaleString('en-IN');
  const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');
  const isTourney = (g) => (g.type === 'poker' || g.type === 'teenpatti') && g.settings.mode === 'tournament';
  function standings(g) {
    if (isTourney(g)) {
      const rows = g.board.slice().sort((a, b) => (g.places[a.id] || 0) - (g.places[b.id] || 0) || b.stack - a.stack);
      return `<section class="card"><h3>Standings</h3><ul class="plist">${rows.map((r) => `<li class="${g.places[r.id] && g.places[r.id] > 1 ? 'dead' : ''}"><span class="grow">${N(r.id)}${r.id === state.you ? ' <span class="muted">(you)</span>' : ''}</span>
        ${g.places[r.id] ? `<span class="badge ${g.places[r.id] === 1 ? 'gold' : ''}">${ordinal(g.places[r.id])}</span>` : `<span class="num">${chipsFmt(r.stack)}</span>`}</li>`).join('')}</ul>
        <p class="small muted">Last player with chips wins. Play chips only.</p></section>`;
    }
    return `<section class="card"><h3>Chip count</h3><ul class="plist">${g.board.map((r) => `<li><span class="grow">${N(r.id)}${r.id === state.you ? ' <span class="muted">(you)</span>' : ''}${r.seated ? '' : ' <span class="muted">· left</span>'}</span>
      <span class="num">${chipsFmt(r.stack)}</span><span class="badge ${r.net > 0 ? 'up' : r.net < 0 ? 'down' : ''}">${r.net > 0 ? '+' : ''}${chipsFmt(r.net)}</span></li>`).join('')}</ul>
      <p class="small muted">Gain or loss vs. chips bought in${g.settings.rebuy ? ', counting rebuys' : ''}. Play chips only.</p></section>`;
  }
  const potLabel = (i, n) => (n > 1 ? (i === 0 ? 'the main pot ' : `side pot ${n > 2 ? i : ''} `.replace('  ', ' ')) : '');
  function betweenPanel(g, nextLabel) {
    const me = g.me;
    const r = g.lastResult;
    let res = '';
    if (r) {
      const shownIds = Object.keys(r.shown || {});
      res = `<section class="card result"><div class="eyebrow">Hand ${r.handNo} result</div>
        <h2>${r.pots.map((p, i) => `${p.winners.map(N).join(' & ')} ${p.winners.length > 1 ? 'split' : 'wins'} ${potLabel(i, r.pots.length)}${chipsFmt(p.amount)}`).join('<br>')}</h2>
        ${r.byFold ? `<p class="muted small">Everyone else ${g.type === 'poker' ? 'folded' : 'packed'}, so no cards were shown.</p>` : ''}
        ${r.board && r.board.length ? `<div class="board small-board">${r.board.map((c) => card(c, 'sm')).join('')}</div>` : ''}
        ${shownIds.map((id) => `<div class="shown ${r.won[id] ? 'won' : ''}"><span class="grow"><b>${N(id)}</b><br><span class="small muted">${esc(r.shown[id].name)}</span></span>${r.shown[id].cards.map((c, i) => card(c, 'sm', `shown:${g.id}:${r.handNo}:${id}:${i}`, 120 + i * 80)).join('')}</div>`).join('')}
      </section>`;
    }
    const canRebuy = me && g.settings.rebuy && !isTourney(g) && g.stacks[state.you] < g.settings.stack / 2;
    let actions = '';
    const sk = g.stakes;
    const blindNote = sk && sk.mode === 'tournament' ? `<p class="small center blindnote">Next hand: ${sk.word} <b>${esc(sk.next)}</b> (level ${sk.level}). ${sk.word === 'boot' ? 'It goes' : 'They go'} up in ${sk.nextIn} hand${sk.nextIn === 1 ? '' : 's'}.</p>` : '';
    const out = isTourney(g) && g.places[state.you];
    if (!g.seated) actions = isTourney(g) ? '<p class="muted center">This tournament has started. You can join the next one.</p>' : btn('Sit down at the table', 'sitIn', {}, 'primary block big-btn');
    else if (out) actions = `<h2 class="center">You finished ${ordinal(g.places[state.you])}</h2><p class="muted center">You can keep watching. Anyone still in deals the next hand.</p>`;
    else {
      actions = btn(nextLabel, 'deal', {}, 'primary block big-btn') +
        (canRebuy ? btn(`Rebuy ${chipsFmt(g.settings.stack)} chips`, 'rebuy', {}, 'block') : '') +
        btn('Leave the table', 'leaveTable', {}, 'ghost block', { confirm: 'Leave the table? You can sit back down later.' });
    }
    return res + `<section class="card">${blindNote}${actions}${out ? '' : '<p class="small muted center">Anyone at the table can deal the next hand.</p>'}</section>`;
  }
  function cardHostTools(g) {
    if (!isHost()) return '';
    const h = g.hand;
    const stuck = h && (h.turn || (h.sideshow && h.sideshow.to));
    return `<div class="tools">${stuck ? btn(`${g.type === 'poker' ? 'Fold' : 'Pack'} for ${N(h.turn || h.sideshow.to)} (if they’re away)`, 'forceFold', {}, 'ghost block', { confirm: 'Fold/pack for the player whose turn it is?' }) : ''}
      ${removeTools(g)}${btn('End game, back to lobby', 'endGame', {}, 'ghost block', { confirm: 'End this game for everyone? Chip counts are lost.' })}</div>`;
  }
  function myCards(cards, extra) {
    const hidden = ui.cardsHidden;
    return `<section class="card mine ${hidden ? 'facedown' : ''}" data-act="toggleCards"><div class="eyebrow">Your cards${hidden ? ' · face down' : ' · tap to hide'}</div>
      <div class="hand">${cards.map((c, i) => card(hidden ? null : c, 'lg', `mine:${state.game.id}:${state.game.handNo || 0}:${i}:${hidden ? 'b' : c}`)).join('')}</div>${hidden ? '<p class="center small peek">Tap to look at your cards</p>' : extra || ''}</section>`;
  }

  /* ======================= TEXAS HOLD'EM ======================= */
  function renderPoker() {
    const g = state.game, h = g.hand, me = g.me, you = state.you;
    let top = '';
    if (h) {
      const slots = [0, 1, 2, 3, 4].map((i) => (h.board[i] ? card(h.board[i], 'md', `board:${g.id}:${g.handNo}:${i}`, i < 3 ? i * 90 : 0) : '<span class="pc empty md"></span>')).join('');
      const bl = g.blinds;
      const pots = h.pots && h.pots.length > 1
        ? `<div class="pots">${h.pots.map((p, i) => `<span class="potchip">${i === 0 ? 'Main pot' : `Side pot${h.pots.length > 2 ? ' ' + i : ''}`} <b>${chipsFmt(p.amount)}</b><small>${p.eligible.length === h.players.filter((id) => !h.folded[id]).length ? 'everyone in' : p.eligible.map(N).join(', ')}</small></span>`).join('')}</div>` : '';
      top = `<section class="card felt"><div class="feltrow"><span class="eyebrow">Hand ${g.handNo} · ${h.street}${bl ? ` · blinds ${chipsFmt(bl.current[0])}/${chipsFmt(bl.current[1])}` : ''}</span><span class="pot" ${A('pot:' + g.handNo + ':' + h.pot, 450)}>Pot ${chipsFmt(h.pot)}</span></div>
        <div class="board">${slots}</div>${pots}
        ${bl && bl.mode === 'tournament' ? `<p class="small dim center">Level ${bl.level} · blinds go up ${bl.nextIn ? `after ${bl.nextIn} more hand${bl.nextIn === 1 ? '' : 's'}` : 'next hand'}</p>` : ''}</section>`;
      if (me && me.hole) top += myCards(me.hole, me.best ? `<p class="center best">${esc(me.best)}</p>` : '') + pokerHints(g);
      top += pokerAction(g);
    } else if (g.phase === 'over') {
      top = overBox(`${N(g.winner)} wins the tournament`, 'lib') + betweenPanel(g, '').replace(/<section class="card">[\s\S]*$/, '');
    } else top = betweenPanel(g, `Deal hand ${g.handNo + 1}`);
    return header() + leftNote(g) + top + pokerSeats(g) + standings(g) + logBox(g.log) + (g.phase === 'over' ? '' : cardHostTools(g));
  }
  /* Poker actions live in a bar pinned to the bottom of the screen, so they're always in reach. */
  function pokerAction(g) {
    const h = g.hand, me = g.me, L = me && me.legal;
    dock = pokerDock(g);
    if (L) return '';
    if (dock) return '';
    const note = me && me.inHand ? '' : me ? '<p class="small muted">You’re out of this hand.</p>' : '<p class="small muted">You’re watching. Sit down between hands to play.</p>';
    return `<section class="card panel"><h2>Waiting for ${N(h.turn)}</h2>${note}</section>`;
  }
  function pokerDock(g) {
    const h = g.hand, me = g.me, L = me && me.legal, you = state.you;
    if (!L) {
      // in the hand but not our turn: pick an action in advance
      if (!me || !me.inHand || h.allIn[you] || !h.turn) return '';
      const pre = ui.pre && ui.pre.hand === g.id + ':' + g.handNo ? ui.pre.kind : null;
      const owe = Math.max(0, h.currentBet - (h.bets[you] || 0));
      return `<div class="dockinfo"><span>Waiting for <b>${N(h.turn)}</b></span><span class="muted">${owe ? `${chipsFmt(owe)} to call` : 'Nothing to call yet'}</span></div>
        <div class="row2">
          <button class="${pre === 'cf' ? 'on' : ''}" data-act="pre" data-v="cf">${pre === 'cf' ? '✓ ' : ''}Check / Fold</button>
          <button class="${pre === 'c' ? 'on' : ''}" data-act="pre" data-v="c">${pre === 'c' ? '✓ ' : ''}Auto-check</button>
        </div>
        <p class="dockhint">${pre === 'cf' ? 'On your turn: check if it’s free, otherwise fold.' : pre === 'c' ? 'On your turn: check if it’s free. If someone bets, you decide.' : 'Tap one to act as soon as it’s your turn.'}</p>`;
    }
    if (ui.raiseTo == null) ui.raiseTo = L.minTo;
    ui.raiseTo = Math.max(L.minTo, Math.min(L.maxTo, ui.raiseTo));
    const callAll = L.toCall >= g.stacks[you];
    const potRaise = (f) => Math.round(L.currentBet + (L.pot + L.toCall) * f);
    const presets = [['Min', L.minTo], ['½ pot', potRaise(0.5)], ['Pot', potRaise(1)], ['All in', L.maxTo]]
      .map(([t, v]) => [t, Math.max(L.minTo, Math.min(L.maxTo, v))]);
    const step = Math.max(1, Number(g.settings.blinds.split('/')[1]));
    const word = L.currentBet === 0 ? 'Bet' : 'Raise';
    const open = ui.raiseOpen && L.canRaise;
    const raisePanel = open ? `<div class="raise">
        <div class="presets">${presets.map(([t, v]) => `<button class="mini ${ui.raiseTo === v ? 'sel' : ''}" data-act="raiseSet" data-v="${v}">${t}</button>`).join('')}</div>
        <div class="stepper"><button data-act="raiseSet" data-v="${ui.raiseTo - step}" ${ui.raiseTo <= L.minTo ? 'disabled' : ''}>−</button>
          <span class="amt">${chipsFmt(ui.raiseTo)}</span>
          <button data-act="raiseSet" data-v="${ui.raiseTo + step}" ${ui.raiseTo >= L.maxTo ? 'disabled' : ''}>+</button></div>
        ${btn(ui.raiseTo === L.maxTo ? `All in (${chipsFmt(L.maxTo)})` : `${word === 'Bet' ? 'Bet' : 'Raise to'} ${chipsFmt(ui.raiseTo)}`, ui.raiseTo === L.maxTo ? 'allin' : 'raise', { to: ui.raiseTo }, 'gold-o block')}
      </div>` : '';
    return `${raisePanel}<div class="dockinfo"><span><b>Your move</b></span><span class="muted">Stack ${chipsFmt(g.stacks[you])}${L.toCall ? ` · ${chipsFmt(L.toCall)} to call` : ''}</span></div>
      <div class="row3 ${L.canRaise ? '' : 'two'}">${btn('Fold', 'fold', {}, 'danger', { confirm: L.canCheck ? 'Fold even though you could check for free?' : '' })}
        ${L.canCheck ? btn('Check', 'check', {}, 'primary') : btn(callAll ? `Call ${chipsFmt(L.toCall)}<small>all in</small>` : `Call ${chipsFmt(L.toCall)}`, 'call', {}, 'primary')}
        ${L.canRaise ? `<button class="gold-o ${open ? 'on' : ''}" data-act="raiseToggle">${open ? 'Close ▾' : word + ' ▴'}</button>` : ''}</div>`;
  }
  function pokerSeats(g) {
    const h = g.hand;
    return `<section class="card"><h3>Table</h3><ul class="plist seats">${g.order.map((id) => {
      const p = state.players.find((x) => x.id === id);
      const inHand = h && h.players.includes(id);
      const b = [];
      if (h && id === h.dealer) b.push('<span class="badge dealer">D</span>');
      if (h && id === h.sb) b.push('<span class="badge">SB</span>');
      if (h && id === h.bb) b.push('<span class="badge">BB</span>');
      if (h && h.folded[id]) b.push('<span class="badge">Folded</span>');
      if (h && h.allIn[id]) b.push('<span class="badge red">All in</span>');
      if (isTourney(g) && g.places[id] && g.places[id] > 1) b.push(`<span class="badge">Out · ${ordinal(g.places[id])}</span>`);
      else if (h && !inHand) b.push('<span class="badge">Sitting out</span>');
      const bet = h && h.bets[id] ? `<span class="bet">${chipsFmt(h.bets[id])}</span>` : '';
      return `<li class="${h && h.turn === id ? 'turn' : ''} ${h && (h.folded[id] || !inHand) ? 'faded' : ''}"><span class="dot ${p && p.connected ? '' : 'off'}"></span>
        <span class="grow">${N(id)}${id === state.you ? ' <span class="muted">(you)</span>' : ''}<br><span class="small muted">${chipsFmt(g.stacks[id])} chips</span></span>${b.join('')}${bet}</li>`;
    }).join('')}</ul></section>`;
  }

  /* ======================= TEEN PATTI ======================= */
  function renderTP() {
    const g = state.game, h = g.hand, me = g.me;
    let top = '';
    if (h) {
      const sk = g.stakes;
      top = `<section class="card felt tp"><div class="feltrow"><span class="eyebrow">Hand ${g.handNo} · boot ${chipsFmt(h.boot || g.settings.boot)}</span><span class="pot" ${A('pot:' + g.handNo + ':' + h.pot, 450)}>Pot ${chipsFmt(h.pot)}</span></div>
        <div class="stakes"><div><span class="eyebrow">Blind bet</span><b>${chipsFmt(h.stake)}</b></div><div><span class="eyebrow">Chaal (seen)</span><b>${chipsFmt(h.stake * 2)}</b></div>
        <div><span class="eyebrow">Pot limit</span><b>${h.potLimit ? chipsFmt(h.potLimit) : 'None'}</b></div></div>
        ${sk && sk.mode === 'tournament' ? `<p class="small dim center">Level ${sk.level} · the boot goes up ${sk.nextIn ? `after ${sk.nextIn} more hand${sk.nextIn === 1 ? '' : 's'}` : 'next hand'}</p>` : ''}</section>`;
      if (me && me.inHand) {
        if (me.seen) top += myCards(me.cards, `<p class="center best">${esc(me.handName)}</p>`) + tpHints(g);
        else top += `<section class="card mine"><div class="eyebrow">Your cards · you’re playing blind</div><div class="hand">${[0, 1, 2].map((_, i) => card(null, 'lg', `tpb:${g.id}:${g.handNo}:${i}`, i * 90)).join('')}</div>
          ${me.packed ? '' : btn('See my cards', 'see', {}, 'block', { confirm: 'Look at your cards? From now on you’re “seen” and bets cost double.' })}
          ${g.settings.hints && !me.packed ? '<p class="small muted">You’re playing blind. See your cards to find out how strong your hand is.</p>' : ''}</section>`;
        if (me.reveals.length) top += `<section class="card"><div class="eyebrow">Side show (only you can see this)</div>${me.reveals.map((r) => `<div class="shown"><span class="grow"><b>${N(r.who)}</b><br><span class="small muted">${esc(r.name)}</span></span>${r.cards.map((c) => card(c, 'sm')).join('')}</div>`).join('')}</section>`;
      }
      top += tpAction(g);
    } else if (g.phase === 'over') {
      top = overBox(`${N(g.winner)} wins the tournament`, 'lib') + betweenPanel(g, '').replace(/<section class="card">[\s\S]*$/, '');
    } else top = betweenPanel(g, `Deal hand ${g.handNo + 1} (boot ${chipsFmt(g.stakes ? g.stakes.next : g.settings.boot)})`);
    return header() + leftNote(g) + top + tpSeats(g) + standings(g) + logBox(g.log) + (g.phase === 'over' ? '' : cardHostTools(g));
  }
  /* Teen Patti actions live in the bar pinned to the bottom of the screen, like poker. */
  function tpAction(g) {
    const h = g.hand, me = g.me;
    if (me && me.sideshowFrom) {
      dock = `<div class="dockinfo"><span><b>${N(me.sideshowFrom)} wants a side show</b></span></div>
        <p class="dockhint left">If you accept, you both see each other’s cards privately and the weaker hand packs. On a tie, ${N(me.sideshowFrom)} packs.</p>
        <div class="row2">${btn('Refuse', 'sideshowReply', { accept: false }, '')}${btn('Accept', 'sideshowReply', { accept: true }, 'primary')}</div>`;
      return '';
    }
    const L = me && me.legal;
    if (!L) {
      const who = h.sideshow ? `${N(h.sideshow.to)} to answer a side show` : N(h.turn);
      const note = me && me.inHand && !me.packed ? '' : me ? '<p class="small muted">You’re out of this hand.</p>' : '<p class="small muted">You’re watching. Sit down between hands to play.</p>';
      return `<section class="card panel"><h2>Waiting for ${who}</h2>${note}</section>`;
    }
    const word = L.seen ? 'Chaal' : 'Blind';
    const allIn = L.bet >= L.stack;
    const extra = [
      !L.seen ? btn('See cards', 'see', {}, '', { confirm: 'Look at your cards? From now on you’re “seen” and bets cost double.' }) : '',
      L.canShow ? btn(`Show<small>${chipsFmt(Math.min(L.showCost, L.stack))}</small>`, 'show', {}, '', { confirm: 'Pay to show? Both hands are revealed and the best wins. You lose a tie.' }) : '',
      L.sideshowWith && L.stack >= L.sideshowCost ? btn(`Side show<small>with ${N(L.sideshowWith)} · ${chipsFmt(L.sideshowCost)}</small>`, 'sideshow', {}, '') : '',
    ].filter(Boolean);
    dock = `<div class="dockinfo"><span><b>Your move</b></span><span class="muted">Stack ${chipsFmt(L.stack)} · you’re ${L.seen ? 'seen' : 'blind'}</span></div>
      ${extra.length ? `<div class="rowx n${extra.length}">${extra.join('')}</div>` : ''}
      <div class="row3 ${L.canRaise ? '' : 'two'}">${btn('Pack', 'pack', {}, 'danger', { confirm: 'Pack (fold) this hand?' })}
        ${btn(allIn ? `${word} ${chipsFmt(L.stack)}<small>all in</small>` : `${word} ${chipsFmt(L.bet)}`, 'bet', { raise: false }, 'primary')}
        ${L.canRaise ? btn(`Raise<small>${chipsFmt(L.raise)}</small>`, 'bet', { raise: true }, 'gold-o') : ''}</div>`;
    return '';
  }
  function tpSeats(g) {
    const h = g.hand;
    return `<section class="card"><h3>Table</h3><ul class="plist seats">${g.order.map((id) => {
      const p = state.players.find((x) => x.id === id);
      const inHand = h && h.players.includes(id);
      const b = [];
      if (h && id === h.dealer) b.push('<span class="badge dealer">D</span>');
      if (inHand && !h.packed[id]) b.push(h.seen[id] ? '<span class="badge gold">Seen</span>' : '<span class="badge">Blind</span>');
      if (inHand && h.packed[id]) b.push('<span class="badge">Packed</span>');
      if (inHand && h.allIn[id]) b.push('<span class="badge red">All in</span>');
      if (isTourney(g) && g.places[id] && g.places[id] > 1) b.push(`<span class="badge">Out · ${ordinal(g.places[id])}</span>`);
      else if (h && !inHand) b.push('<span class="badge">Sitting out</span>');
      const inPot = inHand ? `<span class="bet">${chipsFmt(h.contrib[id] || 0)}</span>` : '';
      const turn = h && (h.turn === id || (h.sideshow && h.sideshow.to === id));
      return `<li class="${turn ? 'turn' : ''} ${h && (!inHand || h.packed[id]) ? 'faded' : ''}"><span class="dot ${p && p.connected ? '' : 'off'}"></span>
        <span class="grow">${N(id)}${id === state.you ? ' <span class="muted">(you)</span>' : ''}<br><span class="small muted">${chipsFmt(g.stacks[id])} chips</span></span>${b.join('')}${inPot}</li>`;
    }).join('')}</ul>${h ? '<p class="small muted">Numbers on the right show what each player has put in this hand.</p>' : ''}</section>`;
  }

  /* ======================= BLACKJACK ======================= */
  const totalLabel = (x) => (x.total > 21 ? `Bust ${x.total}` : x.natural ? 'Blackjack' : `${x.soft && x.total < 21 ? 'Soft ' : ''}${x.total}`);
  function renderBJ() {
    const g = state.game, h = g.hand, me = g.me, you = state.you;
    let top;
    if (h) {
      top = `<section class="card felt bj"><div class="feltrow"><span class="eyebrow">Round ${g.handNo} · Dealer</span><span class="pot">${h.dealer[1] ? h.dealerTotal : `Shows ${h.dealerTotal}`}</span></div>
        <div class="board">${h.dealer.map((c, i) => card(c, 'md', `bjd:${g.id}:${g.handNo}:${i}:${c || 'b'}`, i < 2 ? 120 + i * 160 : 0)).join('')}</div></section>`;
      if (me && h.hands[you]) {
        top += h.hands[you].map((x, i) => {
          const L = me.legal[i];
          const many = h.hands[you].length > 1;
          const ctrls = L ? `<div class="bjbtns">${btn('Hit', 'hit', { hand: i }, 'primary')}${btn('Stand', 'stand', { hand: i }, '')}
            ${L.canDouble ? btn(`Double (+${chipsFmt(x.bet)})`, 'double', { hand: i }, 'gold-o') : ''}${L.canSplit ? btn(`Split (+${chipsFmt(x.bet)})`, 'split', { hand: i }, 'gold-o') : ''}</div>` : '';
          return `<section class="card ${L ? 'panel act' : ''} mine-bj"><div class="feltrow"><span class="eyebrow">${many ? `Your hand ${i + 1}` : 'Your hand'} · bet ${chipsFmt(x.bet)}${x.doubled ? ' (doubled)' : ''}</span>
            <span class="bjtotal ${x.total > 21 ? 'bad' : x.natural ? 'good' : ''}">${totalLabel(x)}</span></div>
            <div class="hand">${x.cards.map((c, ci) => card(c, 'lg', `bjm:${g.id}:${g.handNo}:${i}:${ci}:${c}`, ci < 2 ? ci * 160 : 0)).join('')}</div>${ctrls}${!L && x.total <= 21 ? '<p class="small muted center">Standing. Waiting for the dealer.</p>' : ''}</section>`;
        }).join('');
      } else top += `<section class="card panel"><p class="muted">${me ? 'You sat this round out.' : 'You’re watching. Sit down between rounds to play.'}</p></section>`;
      if (h.deciding.length) top += `<p class="small muted center">Still deciding: ${h.deciding.map(N).join(', ')}</p>`;
      top += bjOthers(g);
    } else top = bjResult(g) + bjBetting(g);
    const tools = isHost() ? `<div class="tools">${h && h.deciding.length ? btn(`Stand for everyone still deciding (${h.deciding.length})`, 'forceStand', {}, 'ghost block', { confirm: 'Stand all unfinished hands now?' }) : ''}
      ${removeTools(g)}${btn('End game, back to lobby', 'endGame', {}, 'ghost block', { confirm: 'End this game for everyone? Chip counts are lost.' })}</div>` : '';
    return header() + leftNote(g) + top + standings(g) + logBox(g.log) + tools;
  }
  function bjOthers(g) {
    const others = g.hand.players.filter((id) => id !== state.you);
    if (!others.length) return '';
    return `<section class="card"><h3>Other players</h3>${others.map((id) => g.hand.hands[id].map((x, i) => `<div class="shown">
      <span class="grow"><b>${N(id)}</b>${g.hand.hands[id].length > 1 ? ` <span class="muted">hand ${i + 1}</span>` : ''}<br><span class="small muted">bet ${chipsFmt(x.bet)} · ${totalLabel(x)}${x.done ? '' : ' · deciding'}</span></span>
      ${x.cards.map((c) => card(c, 'sm')).join('')}</div>`).join('')).join('')}</section>`;
  }
  function bjResult(g) {
    const r = g.lastResult; if (!r) return '';
    const mine = r.net[state.you];
    return `<section class="card result"><div class="eyebrow">Round ${r.handNo} result</div>
      <h2>${mine == null ? 'Round over' : mine > 0 ? `You won ${chipsFmt(mine)}` : mine < 0 ? `You lost ${chipsFmt(-mine)}` : 'You broke even'}</h2>
      <div class="shown"><span class="grow"><b>Dealer</b><br><span class="small muted">${r.dealerNatural ? 'Blackjack' : r.dealerTotal > 21 ? `Bust ${r.dealerTotal}` : r.dealerTotal}</span></span>${r.dealer.map((c) => card(c, 'sm')).join('')}</div>
      ${Object.entries(r.players).map(([id, hs]) => hs.map((x, i) => `<div class="shown ${x.payout > x.bet ? 'won' : ''}"><span class="grow"><b>${N(id)}</b>${hs.length > 1 ? ` <span class="muted">hand ${i + 1}</span>` : ''}<br>
        <span class="small muted">${x.result} · ${x.payout > x.bet ? '+' + chipsFmt(x.payout - x.bet) : x.payout === x.bet ? '±0' : '−' + chipsFmt(x.bet)}</span></span>${x.cards.map((c) => card(c, 'sm')).join('')}</div>`).join('')).join('')}</section>`;
  }
  function bjBetting(g) {
    const me = g.me, min = g.settings.minBet;
    const placed = Object.keys(g.bets);
    const status = `<p class="small muted center">${placed.length ? `Bets in: ${placed.map((id) => `${N(id)} ${chipsFmt(g.bets[id])}`).join(', ')}. ` : ''}${g.waitingBets.length ? `Waiting for ${g.waitingBets.map(N).join(', ')}.` : ''}</p>`;
    const dealNow = placed.length && g.waitingBets.length && g.seated ? btn('Deal now (skip anyone who hasn’t bet)', 'deal', {}, 'ghost block') : '';
    if (!g.seated) return `<section class="card">${btn('Sit down at the table', 'sitIn', {}, 'primary block big-btn')}${status}</section>`;
    const stack = g.stacks[state.you];
    const canRebuy = g.settings.rebuy && stack < g.settings.stack / 2;
    if (stack < min) {
      return `<section class="card panel"><h2>Out of chips</h2><p class="muted">You need at least ${min} to bet.</p>
        ${canRebuy ? btn(`Rebuy ${chipsFmt(g.settings.stack)} chips`, 'rebuy', {}, 'primary block') : ''}${status}${dealNow}</section>`;
    }
    if (me.bet || me.skipped) {
      return `<section class="card panel"><h2>${me.bet ? `Your bet: ${chipsFmt(me.bet)}` : 'Sitting out this round'}</h2>${status}
        ${btn(me.bet ? 'Change bet' : 'Join this round', 'unbet', {}, 'block')}${dealNow}</section>`;
    }
    const max = Math.min(stack, g.maxBet);
    if (ui.bet == null) ui.bet = Math.min(max, Math.max(min, me.lastBet || min));
    ui.bet = Math.max(0, Math.min(max, ui.bet));
    const chips = [min, min * 5, min * 10, min * 25].filter((v) => v <= max);
    return `<section class="card panel act"><h2>Place your bet</h2><p class="small muted">Stack ${chipsFmt(stack)} · min ${chipsFmt(min)} · max ${chipsFmt(max)}</p>
      <div class="chiprow">${chips.map((v) => `<button class="chip-btn" data-act="betAdd" data-v="${v}">+${chipsFmt(v)}</button>`).join('')}</div>
      <div class="stepper"><button data-act="betSet" data-v="${min}">Min</button><span class="amt">${chipsFmt(ui.bet)}</span><button data-act="betSet" data-v="${max}">Max</button></div>
      ${btn(ui.bet >= min ? `Bet ${chipsFmt(ui.bet)}` : `Minimum is ${chipsFmt(min)}`, 'bet', { amount: ui.bet }, 'primary block big-btn', { disabled: ui.bet < min })}
      <div class="row"><button class="ghost" data-act="betSet" data-v="0">Clear</button>${btn('Sit out this round', 'skip', {}, 'ghost')}</div>
      ${canRebuy ? btn(`Rebuy ${chipsFmt(g.settings.stack)} chips`, 'rebuy', {}, 'block') : ''}
      ${status}${dealNow}${btn('Leave the table', 'leaveTable', {}, 'ghost block', { confirm: 'Leave the table? You can sit back down later.' })}</section>`;
  }

  /* ======================= LIAR'S DECK ======================= */
  const LR = { K: ['K', 'King'], Q: ['Q', 'Queen'], A: ['A', 'Ace'], J: ['★', 'Joker'] };
  const LPL = { K: 'Kings', Q: 'Queens', A: 'Aces' };
  function lcard(r, cls, extra, key, delay) {
    const an = key ? A(key, 380, delay) : '';
    if (!r) return `<span class="pc back ${cls || ''}" ${an}></span>`;
    return `<span class="pc lc ${r === 'J' ? 'joker' : ''} ${cls || ''}" ${extra || ''} ${an}><b>${LR[r][0]}</b><small>${LR[r][1]}</small></span>`;
  }
  function chambers(pulls, dead) {
    return `<span class="cyl" title="${pulls} of 6 pulled">${[1, 2, 3, 4, 5, 6].map((i) => `<i class="${i <= pulls ? (dead && i === pulls ? 'fired' : 'spent') : ''}"></i>`).join('')}</span>`;
  }
  function renderLiars() {
    const g = state.game, me = g.me, you = state.you;
    const over = g.phase === 'over' ? overBox(`${N(g.winner)} wins`, 'fas') : '';
    const tableBanner = g.phase === 'over' ? '' : `<section class="card felt liar"><div class="feltrow"><span class="eyebrow">Round ${g.round} · table card</span>
      <span class="pot">${LPL[g.table]}</span></div><div class="board">${lcard(g.table, 'md', '', `ltab:${g.id}:${g.round}`)}${lcard('J', 'md', '', `ltabj:${g.id}:${g.round}`, 90)}</div>
      <p class="small center dim">Jokers count as ${LPL[g.table]} too.</p></section>`;
    // what just happened
    let news = '';
    if (g.reveal && (g.phase === 'roulette' || (g.shot && g.shot.round === g.reveal.round && g.round === g.reveal.round + 1))) {
      const r = g.reveal;
      news = `<section class="card reveal ${r.liar ? 'lie' : 'truth'}"><div class="eyebrow">${N(r.caller)} called ${N(r.by)} a liar</div>
        <h2>${r.liar ? `${N(r.by)} was lying!` : `${N(r.by)} told the truth!`}</h2>
        <div class="board">${r.cards.map((c, i) => lcard(c, 'md', c !== r.table && c !== 'J' ? 'data-bad="1"' : '', `lrev:${g.id}:${r.round}:${i}`, i * 140)).join('')}</div>
        <p class="small muted">Table card was ${LPL[r.table]}. ${N(r.loser)} has to pull the trigger.</p>
        ${g.shot && g.shot.round === r.round ? `<div class="shot ${g.shot.dead ? 'dead' : ''}">${g.shot.dead ? `💥 BANG. ${N(g.shot.who)} is out.` : `Click. ${N(g.shot.who)} survives.`}</div>` : ''}</section>`;
    }
    let panel = '';
    if (g.phase === 'roulette') {
      const gun = g.pulls[g.turn];
      const odds = `1 in ${6 - gun}`;
      panel = g.turn === you
        ? `<section class="card panel act trigger"><h2>Your turn at the revolver</h2><p>${chambers(gun)} You’ve survived ${gun} pull${gun === 1 ? '' : 's'}. The odds this one fires are ${odds}.</p>
          ${btn('Pull the trigger', 'pull', {}, 'danger block big-btn')}</section>`
        : `<section class="card panel"><h2>${N(g.turn)} is at the revolver…</h2><p class="muted">${chambers(gun)} ${gun} of 6 pulled so far. Odds it fires: ${odds}.</p></section>`;
    } else if (g.phase === 'play') {
      const lp = g.lastPlay;
      const lastTxt = lp ? `<b>${N(lp.by)}</b> played ${lp.count} card${lp.count > 1 ? 's' : ''} as ${lp.count > 1 ? LPL[g.table] : 'a ' + LR[g.table][1]}.` : 'Nobody has played yet this round.';
      if (g.turn === you && me) {
        const picks = (ui.picks || []).filter((i) => i < me.hand.length);
        if (me.mustCall) {
          panel = `<section class="card panel act"><h2>You have to call it</h2><p>${lastTxt} Everyone else is out of cards, so you must call Liar.</p>${btn('Liar!', 'call', {}, 'danger block big-btn')}</section>`;
        } else {
          panel = `<section class="card panel act"><h2>Your turn</h2><p class="small">${lastTxt}</p>
            ${me.canCall ? btn(`Liar! (flip ${N(lp.by)}’s cards)`, 'call', {}, 'danger block big-btn', { confirm: `Call ${g.names[lp.by]} a liar? If they told the truth, you pull the trigger.` }) : ''}
            <p class="small muted">${me.canCall ? 'Or tap' : 'Tap'} 1–3 cards to play as ${LPL[g.table]}:</p>
            <div class="lhand">${me.hand.map((c, i) => `<button class="lpick ${picks.includes(i) ? 'up' : ''}" data-act="lpick" data-v="${i}">${lcard(c, 'lg', '', `lh:${g.id}:${g.round}:${i}`, i * 60)}</button>`).join('')}</div>
            ${btn(picks.length ? `Play ${picks.length} card${picks.length > 1 ? 's' : ''} as ${LPL[g.table]}` : 'Select cards to play', 'play', { cards: picks }, 'primary block', { disabled: !picks.length })}</section>`;
        }
      } else {
        panel = `<section class="card panel"><h2>${N(g.turn)}’s turn</h2><p class="small muted">${lastTxt}</p></section>`;
      }
    }
    const myHand = me && g.phase !== 'over' && !(g.turn === you && g.phase === 'play' && !me.mustCall) && g.alive[you]
      ? `<section class="card mine"><div class="eyebrow">Your hand (${me.hand.length})</div><div class="hand lhand-static">${me.hand.length ? me.hand.map((c, i) => lcard(c, 'md', '', `lh:${g.id}:${g.round}:${i}`, i * 60)).join('') : '<span class="muted">Empty</span>'}</div></section>` : '';
    const dead = me && !g.alive[you] && g.phase !== 'over' ? '<div class="banner">You’re out. You can still watch the rest of the game.</div>' : '';
    const players = `<section class="card"><h3>Players</h3><ul class="plist seats">${g.order.map((id) => {
      const p = state.players.find((x) => x.id === id);
      const cnt = g.counts[id];
      return `<li class="${g.turn === id && g.phase !== 'over' ? 'turn' : ''} ${g.alive[id] ? '' : 'dead'}"><span class="dot ${p && p.connected ? '' : 'off'}"></span>
        <span class="grow">${N(id)}${id === you ? ' <span class="muted">(you)</span>' : ''}<br><span class="small muted">${g.alive[id] ? `${cnt} card${cnt === 1 ? '' : 's'}` : g.left[id] ? 'left' : 'out'}</span></span>
        ${g.lastPlay && g.lastPlay.by === id && g.phase === 'play' ? `<span class="badge gold">played ${g.lastPlay.count}</span>` : ''}${chambers(g.pulls[id], !g.alive[id])}</li>`;
    }).join('')}</ul><p class="small muted">The dots show each revolver’s chambers, one filled per survived pull.</p></section>`;
    const tools = isHost() && g.phase !== 'over' ? `<div class="tools">${g.turn !== you ? btn(`Act for ${N(g.turn)} (if they’re away)`, 'forceResolve', {}, 'ghost block', { confirm: g.phase === 'roulette' ? 'Pull the trigger for them?' : 'Play one card for them (or call Liar if they must)?' }) : ''}
      ${removeTools(g)}${btn('End game, back to lobby', 'endGame', {}, 'ghost block', { confirm: 'End this game for everyone?' })}</div>` : '';
    return header() + leftNote(g) + over + dead + tableBanner + news + panel + myHand + players + logBox(g.log) + tools;
  }

  /* ======================= HAND STRENGTH (beginner helper) ======================= */
  const Strength = { // estimates run after the screen draws, then fill in; cached per situation
    cache: new Map(), busy: null,
    get(key, compute) {
      if (this.cache.has(key)) return this.cache.get(key);
      if (this.busy !== key) {
        this.busy = key;
        setTimeout(() => {
          let v = null; try { v = compute(); } catch (e) { console.warn(e); }
          this.cache.set(key, v); if (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value);
          if (this.busy === key) this.busy = null;
          render();
        }, 30);
      }
      return undefined;
    },
  };
  function meter(eq, opp) {
    const fair = 1 / (opp + 1), r = eq / fair, pct = Math.round(eq * 100);
    const [label, cls] = eq >= 0.8 || r >= 2.2 ? ['Very strong', 'vs'] : r >= 1.4 ? ['Strong', 's'] : r >= 0.85 ? ['Average', 'a'] : ['Weak', 'w'];
    return `<div class="meter ${cls}"><div class="meterrow"><span class="mlabel">${label}</span><span class="mpct">${pct}% to win</span></div>
      <div class="meterbar"><i style="width:${Math.max(2, pct)}%"></i><b style="left:${fair * 100}%" title="average hand"></b></div>
      <p class="small muted">Against ${opp} other player${opp > 1 ? 's' : ''} still in, an average hand wins about ${Math.round(fair * 100)}% (the tick on the bar).</p></div>`;
  }
  const POKER_RANKS = [['Royal flush', 'A K Q J 10, all one suit'], ['Straight flush', 'five in a row, all one suit'], ['Four of a kind', 'Q Q Q Q'],
    ['Full house', 'three of a kind + a pair: K K K 4 4'], ['Flush', 'any five of one suit'], ['Straight', 'five in a row: 8 7 6 5 4'],
    ['Three of a kind', '7 7 7'], ['Two pair', 'J J + 3 3'], ['Pair', '10 10'], ['High card', 'nothing matches']];
  const TP_RANKS = [['Trail', 'three of a kind: A A A is best'], ['Pure sequence', 'three in a row, same suit'], ['Sequence', 'three in a row: A-K-Q best, then A-2-3'],
    ['Color', 'three of the same suit'], ['Pair', 'two of a rank'], ['High card', 'nothing matches']];
  function ranksSheet(list, at) {
    return `<button class="ghost block small" data-act="toggleRanks">${ui.ranks ? 'Hide hand rankings' : 'Show hand rankings (best to worst)'}</button>
      ${ui.ranks ? `<ol class="ranks">${list.map(([n, ex], i) => `<li class="${i === at ? 'here' : ''}"><b>${n}</b> <span>${ex}</span>${i === at ? '<em>you</em>' : ''}</li>`).join('')}</ol>` : ''}`;
  }
  function preflopName(hole) {
    const [a, b] = hole, W = { A: 'Ace', K: 'King', Q: 'Queen', J: 'Jack', T: 'Ten', 9: 'Nine', 8: 'Eight', 7: 'Seven', 6: 'Six', 5: 'Five', 4: 'Four', 3: 'Three', 2: 'Two' };
    if (a[0] === b[0]) return `Pocket ${a[0] === '6' ? 'Sixes' : W[a[0]] + 's'}`;
    const [hi, lo] = '23456789TJQKA'.indexOf(a[0]) > '23456789TJQKA'.indexOf(b[0]) ? [a, b] : [b, a];
    return `${W[hi[0]]}–${W[lo[0]]} ${a[1] === b[1] ? 'suited' : 'offsuit'}`;
  }
  const hintsOff = () => store.get('lpg-hints-off') === true;
  const hintsOffCard = '<section class="card hint-off">' + '<button class="ghost block small" data-act="hintsOn">Show hand helper (how strong is my hand?)</button></section>';
  const hintsHead = '<div class="hinthead"><span class="eyebrow">How strong is my hand?</span><button class="mini ghost" data-act="hintsOff">Turn off</button></div>';
  function pokerHints(g) {
    const me = g.me, h = g.hand;
    if (!g.settings.hints || !me.inHand || ui.cardsHidden) return '';
    if (hintsOff()) return hintsOffCard;
    const opp = h.players.filter((id) => !h.folded[id] && id !== state.you).length;
    if (!opp) return '';
    const eq = Strength.get(['p', me.hole.join(), h.board.join(), opp].join('|'), () => CardGames.pokerEquity(me.hole, h.board, opp));
    const draws = CardGames.pokerDraws(me.hole, h.board);
    const sc = h.board.length ? CardGames.score7(me.hole.concat(h.board)) : (me.hole[0][0] === me.hole[1][0] ? [1] : [0]);
    const at = sc[0] === 8 && sc[1] === 14 ? 0 : 9 - sc[0];
    return `<section class="card hint">${hintsHead}
      ${!h.board.length ? `<p class="best center">${esc(preflopName(me.hole))}</p>` : ''}
      ${eq === undefined ? '<p class="small muted center">Working out your odds…</p>' : eq === null ? '' : meter(eq, opp)}
      ${draws.map((d) => `<p class="small draw"><b>${d.kind}:</b> ${d.outs} cards still in the deck would complete it.</p>`).join('')}
      ${!h.board.length ? '<p class="small muted">Before the shared cards come out, pairs, high cards (A, K, Q) and two cards of the same suit are good signs.</p>' : ''}
      ${ranksSheet(POKER_RANKS, at)}</section>`;
  }
  function tpHints(g) {
    const me = g.me, h = g.hand;
    if (!g.settings.hints || !me.cards || me.packed || ui.cardsHidden) return '';
    if (hintsOff()) return hintsOffCard;
    const opp = h.players.filter((id) => !h.packed[id] && id !== state.you).length;
    const key = me.cards.join();
    const pct = Strength.get('tpp|' + key, () => CardGames.tpPercentile(me.cards));
    const eq = opp ? Strength.get(`tpe|${key}|${opp}`, () => CardGames.tpEquity(me.cards, opp)) : null;
    const at = 6 - CardGames.tpScore(me.cards)[0];
    return `<section class="card hint">${hintsHead}
      ${pct === undefined ? '' : `<p class="center">Beats <b>${Math.round(pct * 100)}%</b> of all possible hands.</p>`}
      ${eq === undefined ? '<p class="small muted center">Working out your odds…</p>' : eq === null ? '' : meter(eq, opp)}
      ${ranksSheet(TP_RANKS, at)}</section>`;
  }

  /* ======================= render loop ======================= */
  function phaseKey(g) {
    if (!g) return 'lobby';
    const h = g.hand || {};
    return [g.id, g.phase, g.power, g.president, g.chancellor, g.round, g.vetoDenied, g.handNo, h.turn, h.street, h.currentBet, h.stake, g.turn].join('|');
  }
  let dock = '';
  function render() {
    dock = '';
    document.body.classList.toggle('night', !!(state && state.game && state.game.type === 'mafia' && state.game.phase === 'night'));
    if (!session) return renderHome();
    if (session.role === 'qguest' && session.pid && !(Guest.conn && Guest.conn.open)) {
      app.innerHTML = `<div class="waiting"><h2>Disconnected from the host</h2>
        <p class="muted">This happens when a phone locks, switches apps or loses the Wi-Fi. Ask the host to tap <b>Reconnect ${esc(session.name)}</b>, then scan their code. You’ll get your seat and cards back.</p>
        ${btn('Scan the host’s code', 'qscan1', {}, 'primary block big-btn')}
        ${btn('Pair the long way (two scans)', 'qrejoin', {}, 'ghost block')}${btn('Leave the game', 'cancel', {}, 'ghost block', { confirm: 'Leave this room?' })}</div>`;
      return;
    }
    if (!state) {
      app.innerHTML = `<div class="waiting"><div class="spinner"></div><h2>Joining room ${esc(session.code)}…</h2>
        <p class="muted">${esc(net.msg || 'Connecting to the host’s phone.')}</p>${btn('Cancel', 'cancel', {}, 'ghost')}</div>`;
      return;
    }
    const g = state.game;
    if (g && g.id !== ui.gameId) { ui.gameId = g.id; ui.roleOpen = false; ui.notesSeen = 0; ui.fullLog = false; }
    if (g && g.me && g.me.notes && g.me.notes.length > ui.notesSeen) {
      toast('New secret info. Tap your role card to see it.');
      ui.notesSeen = g.me.notes.length;
    }
    if (g && g.type === 'poker' && g.hand && ui.cardsHand !== g.id + ':' + g.handNo) { ui.cardsHand = g.id + ':' + g.handNo; ui.cardsHidden = true; }
    if (g && g.type !== 'poker' && ui.cardsHand) { ui.cardsHand = null; ui.cardsHidden = false; }
    const key = phaseKey(g);
    if (key !== ui.key) { ui.key = key; ui.sel = null; ui.raiseTo = null; ui.bet = null; ui.picks = []; ui.raiseOpen = false; }
    const myTurn = !!(g && g.me && ((g.type === 'liars' && g.turn === state.you && g.phase !== 'over') ||
      (g.hand && (g.hand.turn === state.you || g.me.sideshowFrom || (g.type === 'blackjack' && g.me.legal && g.me.legal.some(Boolean))))));
    const preFires = !!(g && g.type === 'poker' && g.hand && g.hand.turn === state.you && ui.pre && ui.pre.hand === g.id + ':' + g.handNo);
    if (myTurn && !ui.myTurn && !preFires) { toast('Your turn'); try { navigator.vibrate && navigator.vibrate(120); } catch (e) {} }
    ui.myTurn = myTurn;
    const y = window.scrollY;
    let html = !g ? lobby() : ({ sh: renderSH, mafia: renderMafia, poker: renderPoker, teenpatti: renderTP, blackjack: renderBJ, liars: renderLiars })[g.type]();
    // light motion: new action panels slide in, results pop, the active player's row glows
    const rk = g ? [g.id, g.handNo, g.round, g.phase, g.lastResult && g.lastResult.handNo, g.reveal && g.reveal.round].join(':') : 'lobby';
    html = html.replace('class="card panel act', `${A('panel:' + ui.key, 320)} class="card panel act`)
      .replace(/class="card (result|over|reveal)/g, (m, k) => `${A(k + ':' + rk, 420)} ${m}`)
      .replace(/class="shot/, (m) => `${A('shot:' + rk + ':' + (g && g.shot && g.shot.pulls), 500)} ${m}`)
      .replace('<li class="turn', `<li ${A('turn:' + ui.key, 700)} class="turn`)
      .replace('<div class="rolecard ', `<div ${A('role:' + (g && g.id) + ':' + ui.roleOpen, 360)} class="rolecard `);
    app.innerHTML = `<div class="screen" ${A('screen:' + (g ? g.id : 'lobby:' + state.code), 260)}>${html}</div>` +
      (dock ? `<div class="dock ${g.hand && (g.hand.turn === state.you || (g.me && g.me.sideshowFrom)) ? 'mine' : ''}"><div class="dockin">${dock}</div></div>` : '');
    document.body.classList.toggle('has-dock', !!dock);
    window.scrollTo(0, y);
    autoAct(g);
  }

  /* Poker pre-actions (Check / Fold, Auto-check): fire once, when the turn comes to us. */
  function autoAct(g) {
    if (!g || g.type !== 'poker' || !g.hand || g.hand.turn !== state.you || !ui.pre) return;
    const L = g.me && g.me.legal;
    if (!L || ui.pre.hand !== g.id + ':' + g.handNo) { ui.pre = null; return; }
    const kind = ui.pre.kind; ui.pre = null;
    if (L.canCheck) { toast('Auto-checked'); setTimeout(() => act('check'), 200); }
    else if (kind === 'cf') { toast('Auto-folded'); setTimeout(() => act('fold'), 200); }
    else { toast(`Someone bet, so auto-check is off. ${chipsFmt(L.toCall)} to call.`); try { navigator.vibrate && navigator.vibrate(120); } catch (e) {} }
  }

  /* ======================= events ======================= */
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const d = b.dataset;
    switch (d.act) {
      case 'host': return doHost();
      case 'join': return doJoin();
      case 'qhost': return doHostOffline();
      case 'qjoin': return doJoinOffline();
      case 'qrejoin': return Pair.guestStart(session.name, session.pid);
      case 'qscan1': return Pair.guestScanOne();
      case 'pairAdd': return Pair.hostAdd();
      case 'pairRe': return Pair.hostReconnect(JSON.parse(d.payload).target);
      case 'install': if (installEvt) { installEvt.prompt(); installEvt = null; setTimeout(render, 500); } return;
      case 'cancel': return goHome('');
      case 'toggleRole': ui.roleOpen = !ui.roleOpen; return render();
      case 'toggleLog': ui.fullLog = !ui.fullLog; return render();
      case 'toggleRemove': e.preventDefault(); ui.removeOpen = !ui.removeOpen; return render();
      case 'toggleRules': ui.rules = !ui.rules; return render();
      case 'sel': ui.sel = d.v; return render();
      case 'toggleCards': ui.cardsHidden = !ui.cardsHidden; return render();
      case 'toggleRanks': ui.ranks = !ui.ranks; return render();
      case 'hintsOff': store.set('lpg-hints-off', true); toast('Hand helper off. Turn it back on any time.'); return render();
      case 'hintsOn': store.set('lpg-hints-off', null); return render();
      case 'reloadApp': location.reload(); return;
      case 'raiseSet': ui.raiseTo = Number(d.v); return render();
      case 'raiseToggle': ui.raiseOpen = !ui.raiseOpen; return render();
      case 'pre': {
        const g = state.game, k = g.id + ':' + g.handNo;
        ui.pre = ui.pre && ui.pre.hand === k && ui.pre.kind === d.v ? null : { hand: k, kind: d.v };
        return render();
      }
      case 'lpick': {
        const i = Number(d.v); ui.picks = ui.picks || [];
        if (ui.picks.includes(i)) ui.picks = ui.picks.filter((x) => x !== i);
        else if (ui.picks.length < 3) ui.picks.push(i); else toast('You can play at most 3 cards');
        return render();
      }
      case 'betAdd': ui.bet = (ui.bet || 0) + Number(d.v); return render();
      case 'betSet': ui.bet = Number(d.v); return render();
      case 'copy':
        try { await navigator.clipboard.writeText(d.v); toast('Invite link copied'); } catch (er) { toast(d.v); }
        return;
    }
    if (d.confirm && !window.confirm(d.confirm)) return;
    if (d.act === 'closeRoom') {
      if (session.role === 'local') { try { await postJson('/api/close', { room: session.code, pid: session.pid }); } catch (er) { return toast(er.message); } }
      return goHome('You closed the room.');
    }
    const payload = d.payload ? JSON.parse(d.payload) : {};
    b.disabled = true;
    const err = await act(d.act, payload);
    if (d.act === 'leave' && !err) return goHome('You left the room.');
    b.disabled = false;
  });
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (!el.dataset || !el.dataset.opt) return;
    act('setOpt', { game: el.dataset.game, key: el.dataset.opt, value: el.type === 'checkbox' ? el.checked : el.value });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || session) return;
    if (e.target.id === 'code') doJoin();
  });
  window.addEventListener('hashchange', () => { if (!session) render(); });

  /* ======================= boot ======================= */
  (function boot() {
    const hashCode = (location.hash.slice(1) || '').toUpperCase();
    if (session && session.role !== 'host' && /^[A-Z]{4}$/.test(hashCode) && hashCode !== session.code) setSession(null);
    if (session && (session.role === 'local') !== !!LOCAL) setSession(null); // saved session belongs to the other mode
    if (session && session.role === 'local') { Local.start(session.code, session.name, session.pid); keepAwake(); return; }
    if (session && session.role === 'qhost') {
      const room = store.get('lpg-host-room');
      if (room && room.code === session.code) { Engine.normalize(room); Host.mode = 'qr'; Host.start(room, false); keepAwake(); return; }
      setSession(null);
    }
    if (session && session.role === 'qguest') {
      if (session.pid) { Object.assign(Guest, { mode: 'qr', name: session.name, pid: session.pid, code: session.code, stopped: false }); Ident.public().then((i) => { Guest.ident = i; }); render(); return; }
      setSession(null);
    }
    if (session && typeof Peer === 'undefined') { ui.homeMsg = 'Networking failed to load. Check your internet connection and reload.'; setSession(null); }
    if (session && session.role === 'host') {
      const room = store.get('lpg-host-room');
      if (room && room.code === session.code) { Engine.normalize(room); Host.start(room, false); keepAwake(); return; }
      setSession(null);
    }
    if (session && session.role === 'guest') { Guest.start(session.code, session.name, session.pid); keepAwake(); return; }
    render();
  })();

  // test hook
  window.__lpg = { Host, Guest, Local, Pair, Codec, Ident, get state() { return state; }, get net() { return net; }, act };
})();
