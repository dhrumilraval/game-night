/* Game engine: rooms, Secret Hitler, Mafia. Runs inside the HOST phone's browser
 * (and in Node for tests). Pure state in, state out — the room object is plain JSON
 * so the host can save it to localStorage and resume after a refresh. */
var Engine = (function () {
  'use strict';

  class GameError extends Error {}
  function fail(msg) { throw new GameError(msg); }

  function randInt(n) {
    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    return buf[0] % n;
  }
  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = randInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  const pickRandom = (arr) => arr[randInt(arr.length)];
  function newId() { return Array.from({ length: 12 }, () => '0123456789abcdefghijklmnopqrstuvwxyz'[randInt(36)]).join(''); }
  function makeCode() { const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; return Array.from({ length: 4 }, () => L[randInt(L.length)]).join(''); }

  const MAX_PLAYERS = 20;

  /* ---------------- rooms ---------------- */
  function newRoom(code, hostName) {
    const host = { id: newId(), name: cleanName(hostName) };
    return normalize({ code: code || makeCode(), hostId: host.id, players: [host], gameType: 'sh', settings: {}, game: null });
  }
  /* Game registry: each game supplies name, min, max, defaults, options, start, action, view (and optional force). */
  const GAMES = {};
  function register(type, mod) { GAMES[type] = mod; }
  /* Fill in settings for every registered game (also upgrades rooms saved by older versions). */
  function normalize(room) {
    room.settings = room.settings || {};
    for (const k in GAMES) room.settings[k] = Object.assign({}, GAMES[k].defaults || {}, room.settings[k] || {});
    if (!GAMES[room.gameType]) room.gameType = 'sh';
    return room;
  }
  function cleanName(n) {
    n = String(n == null ? '' : n).replace(/\s+/g, ' ').trim().slice(0, 16);
    if (!n) fail('Please enter a name');
    return n;
  }
  /* Join or rejoin. isConnected(pid) tells us whether a seat is in use right now. */
  function join(room, req, isConnected) {
    if (req.pid) {
      const p = room.players.find((x) => x.id === req.pid);
      if (p) return p.id;
    }
    const name = cleanName(req.name);
    const same = room.players.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (same) {
      if (isConnected(same.id)) fail('That name is already taken in this room');
      return same.id; // reclaim a dropped seat (phone lost its saved session)
    }
    if (room.players.length >= MAX_PLAYERS) fail('This room is full');
    const p = { id: newId(), name };
    room.players.push(p);
    return p.id;
  }
  function removePlayer(room, pid) {
    room.players = room.players.filter((p) => p.id !== pid);
  }
  const running = (room) => room.game && room.game.phase !== 'over';
  const nm = (g, id) => (id === 'skip' ? 'Skip' : g.names[id] || '?');
  const aliveIds = (g) => g.order.filter((id) => g.alive[id]);
  function log(g, text) { g.log.push(text); if (g.log.length > 400) g.log.shift(); }
  function addNote(g, pid, text) { (g.notes[pid] = g.notes[pid] || []).push(text); }

  function handleAction(room, pid, a) {
    if (!room.players.find((p) => p.id === pid)) fail('You are not in this room');
    const isHost = room.hostId === pid;
    const needHost = () => { if (!isHost) fail('Only the host can do that'); };
    switch (a.type) {
      case 'setGame':
        needHost();
        if (running(room)) fail('A game is in progress');
        if (!GAMES[a.game]) fail('Unknown game');
        room.gameType = a.game; return;
      case 'setOpt': {
        needHost();
        const mod = GAMES[a.game]; if (!mod || !mod.options || !mod.options[a.key]) fail('Unknown setting');
        const val = mod.options[a.key].find((v) => String(v) === String(a.value));
        if (val === undefined) fail('Invalid value');
        normalize(room); room.settings[a.game][a.key] = val; return;
      }
      case 'start':
        needHost();
        if (running(room)) fail('A game is already running');
        normalize(room);
        room.game = GAMES[room.gameType].start(room);
        return;
      case 'endGame': needHost(); room.game = null; return;
      case 'kick':
        needHost();
        if (a.target === pid) fail("You can't remove yourself");
        if (running(room) && room.game.order.includes(a.target) && !(room.game.left || {})[a.target]) fail("Can't remove someone in the middle of a game");
        removePlayer(room, a.target); return;
      case 'dropPlayer': { // host takes a player who walked away out of the running game; they stay in the room and can watch
        needHost();
        const g = room.game;
        if (!running(room)) fail('No game is running');
        if (a.target === pid) fail("You can't remove yourself");
        if (!g.order.includes(a.target) || (g.left || {})[a.target]) fail('That player isn’t in this game');
        const mod = GAMES[g.type];
        if (!mod.remove) fail('This game can’t remove players');
        g.left = g.left || {};
        mod.remove(g, a.target, room);
        return;
      }
      case 'leave':
        if (isHost) fail('The host can’t leave — close the room instead');
        if (running(room) && room.game.order.includes(pid)) fail('Ask the host to end the game first');
        removePlayer(room, pid); return;
      case 'forceResolve':
        needHost();
        if (!room.game || !GAMES[room.game.type].force) fail('Nothing to resolve');
        return GAMES[room.game.type].force(room.game);
    }
    const g = room.game;
    if (!g) fail('No game is running');
    return GAMES[g.type].action(g, pid, a, room);
  }
  const seatedOnly = (fn) => (g, pid, a) => { if (!g.order.includes(pid)) fail('You are watching this game'); return fn(g, pid, a); };

  function view(room, pid, isConnected) {
    const g = room.game;
    return {
      code: room.code, you: pid, hostId: room.hostId, gameType: room.gameType, settings: room.settings,
      players: room.players.map((p) => ({ id: p.id, name: p.name, connected: isConnected(p.id) })),
      game: g ? GAMES[g.type].view(g, pid, room) : null,
    };
  }

  function baseGame(room, type) {
    const ids = room.players.map((p) => p.id);
    return {
      id: newId(), type, n: ids.length, order: ids,
      names: Object.fromEntries(room.players.map((p) => [p.id, p.name])),
      alive: Object.fromEntries(ids.map((id) => [id, true])),
      roles: {}, notes: {}, log: [], winner: null, winReason: '',
    };
  }

  /* ---------------- Secret Hitler ---------------- */
  const SH_FASCISTS = { 5: 1, 6: 1, 7: 2, 8: 2, 9: 3, 10: 3 };
  const SH_BOARDS = {
    small: [null, null, 'peek', 'kill', 'kill', null],
    medium: [null, 'investigate', 'special', 'kill', 'kill', null],
    large: ['investigate', 'investigate', 'special', 'kill', 'kill', null],
  };
  const POWER_TEXT = { peek: 'Policy Peek', investigate: 'Investigate Loyalty', special: 'Special Election', kill: 'Execution' };

  function shStart(room) {
    const n = room.players.length;
    if (n < 5 || n > 10) fail('Secret Hitler needs 5–10 players');
    const g = baseGame(room, 'sh');
    const f = SH_FASCISTS[n];
    const deal = shuffle(['hitler', ...Array(f).fill('fascist'), ...Array(n - 1 - f).fill('liberal')]);
    g.order.forEach((id, i) => (g.roles[id] = deal[i]));
    Object.assign(g, {
      deck: shuffle([...Array(6).fill('L'), ...Array(11).fill('F')]), discard: [],
      lib: 0, fas: 0, tracker: 0,
      board: n <= 6 ? SH_BOARDS.small : n <= 8 ? SH_BOARDS.medium : SH_BOARDS.large,
      presIdx: randInt(n), president: null, chancellor: null, lastPres: null, lastChan: null,
      votes: {}, lastVote: null, hand: [], phase: 'nominate', power: null, peek: null,
      investigated: {}, vetoDenied: false,
    });
    g.president = g.order[g.presIdx];
    log(g, `New game: ${n - 1 - f} Liberals, ${f} Fascist${f > 1 ? 's' : ''} and Hitler.`);
    log(g, `🎩 ${nm(g, g.president)} is the first Presidential Candidate.`);
    return g;
  }
  function shEligible(g, id) {
    if (!g.alive[id] || id === g.president) return false;
    const strict = (x) => g.alive[x] && x !== g.president && x !== g.lastChan && !(aliveIds(g).length > 5 && x === g.lastPres);
    // after players leave, term limits could leave nobody to nominate; then they're lifted
    return strict(id) || !g.order.some(strict);
  }
  function shEnsureDeck(g) {
    if (g.deck.length < 3) {
      g.deck = shuffle(g.deck.concat(g.discard)); g.discard = [];
      log(g, '🔀 The policy deck was reshuffled with the discard pile.');
    }
  }
  function shWin(g, team, reason) {
    g.phase = 'over'; g.winner = team; g.winReason = reason; g.hand = [];
    log(g, `🏁 ${team === 'liberal' ? 'Liberals' : 'Fascists'} win! ${reason}`);
  }
  function shNewRound(g) {
    Object.assign(g, { phase: 'nominate', chancellor: null, votes: {}, hand: [], power: null, peek: null, vetoDenied: false });
  }
  function shNextPresident(g) {
    let i = g.presIdx;
    do { i = (i + 1) % g.n; } while (!g.alive[g.order[i]]);
    g.presIdx = i; g.president = g.order[i];
    shNewRound(g);
    log(g, `🎩 ${nm(g, g.president)} is the next Presidential Candidate.`);
  }
  function shEnact(g, card, chaos) {
    g.tracker = 0;
    if (card === 'L') { g.lib++; log(g, `🔵 A Liberal policy was enacted (${g.lib}/5).`); }
    else { g.fas++; log(g, `🔴 A Fascist policy was enacted (${g.fas}/6).`); }
    shEnsureDeck(g);
    if (g.lib >= 5) return shWin(g, 'liberal', 'Five Liberal policies were enacted.');
    if (g.fas >= 6) return shWin(g, 'fascist', 'Six Fascist policies were enacted.');
    if (card === 'F' && g.fas === 3) log(g, '⚠️ From now on, if Hitler is elected Chancellor the Fascists win.');
    if (card === 'F' && g.fas === 5) log(g, '⚖️ Veto power is unlocked.');
    const power = card === 'F' && !chaos ? g.board[g.fas - 1] : null;
    if (power) {
      g.phase = 'power'; g.power = power; g.hand = [];
      if (power === 'peek') g.peek = g.deck.slice(0, 3);
      log(g, `⚡ ${POWER_TEXT[power]}: ${nm(g, g.president)} must use this power.`);
      return;
    }
    shNextPresident(g);
  }
  function shChaos(g) {
    shEnsureDeck(g);
    const card = g.deck.shift();
    log(g, '😵 Three governments failed in a row. The top policy is enacted automatically.');
    g.lastPres = null; g.lastChan = null;
    shEnact(g, card, true);
  }
  function shResolveVote(g) {
    const alive = aliveIds(g);
    const ja = alive.filter((id) => g.votes[id]).length;
    const nein = alive.length - ja;
    const passed = ja > alive.length / 2;
    g.lastVote = { president: g.president, chancellor: g.chancellor, votes: { ...g.votes }, passed, ja, nein };
    if (passed) {
      log(g, `✅ Vote passed ${ja}–${nein}: President ${nm(g, g.president)}, Chancellor ${nm(g, g.chancellor)}.`);
      g.lastPres = g.president; g.lastChan = g.chancellor;
      if (g.fas >= 3 && g.roles[g.chancellor] === 'hitler') return shWin(g, 'fascist', `Hitler (${nm(g, g.chancellor)}) was elected Chancellor.`);
      if (g.fas >= 3) log(g, `${nm(g, g.chancellor)} is confirmed not to be Hitler.`);
      shEnsureDeck(g);
      g.hand = g.deck.splice(0, 3);
      g.phase = 'pres_legislate';
    } else {
      g.tracker++;
      log(g, `❌ Vote failed ${ja}–${nein}. Election tracker: ${g.tracker}/3.`);
      if (g.tracker >= 3) shChaos(g); else shNextPresident(g);
    }
  }
  function cardIndex(g, i) { i = Number(i); if (!Number.isInteger(i) || i < 0 || i >= g.hand.length) fail('Pick a policy'); return i; }
  function needTarget(g, t, pid) { if (!g.alive[t] || t === pid) fail('Pick another living player'); }

  function shAction(g, pid, a) {
    if (g.phase === 'over') fail('The game is over');
    if (!g.alive[pid]) fail('You were executed, so you can’t act');
    const isPres = pid === g.president, isChan = pid === g.chancellor, t = a.target;
    const turn = (ok) => { if (!ok) fail('It’s not your turn for that'); };
    switch (a.type) {
      case 'nominate':
        turn(g.phase === 'nominate' && isPres);
        if (!shEligible(g, t)) fail('That player can’t be Chancellor right now');
        g.chancellor = t; g.votes = {}; g.phase = 'vote';
        log(g, `🗳️ ${nm(g, pid)} nominated ${nm(g, t)} for Chancellor.`);
        return;
      case 'vote':
        if (g.phase !== 'vote') fail('There’s no vote right now');
        g.votes[pid] = !!a.ja;
        if (aliveIds(g).every((id) => id in g.votes)) shResolveVote(g);
        return;
      case 'presDiscard': {
        turn(g.phase === 'pres_legislate' && isPres);
        const i = cardIndex(g, a.index);
        g.discard.push(g.hand.splice(i, 1)[0]);
        g.phase = 'chan_legislate';
        log(g, '📜 The President discarded one policy and passed two to the Chancellor.');
        return;
      }
      case 'chanEnact': {
        turn(g.phase === 'chan_legislate' && isChan);
        const i = cardIndex(g, a.index);
        const card = g.hand.splice(i, 1)[0];
        g.discard.push(...g.hand); g.hand = [];
        return shEnact(g, card, false);
      }
      case 'veto':
        turn(g.phase === 'chan_legislate' && isChan);
        if (g.fas < 5) fail('Veto isn’t unlocked yet');
        if (g.vetoDenied) fail('The President already refused the veto');
        g.phase = 'veto';
        log(g, `✋ Chancellor ${nm(g, pid)} asked to veto this agenda.`);
        return;
      case 'vetoReply':
        turn(g.phase === 'veto' && isPres);
        if (a.accept) {
          g.discard.push(...g.hand); g.hand = []; g.tracker++;
          log(g, `🗑️ The President agreed: both policies were vetoed. Election tracker: ${g.tracker}/3.`);
          if (g.tracker >= 3) shChaos(g); else shNextPresident(g);
        } else {
          g.vetoDenied = true; g.phase = 'chan_legislate';
          log(g, '🙅 The President refused the veto. The Chancellor must enact a policy.');
        }
        return;
      case 'peekDone':
        turn(g.phase === 'power' && g.power === 'peek' && isPres);
        log(g, `👀 ${nm(g, pid)} looked at the top three policies.`);
        return shNextPresident(g);
      case 'investigate':
        turn(g.phase === 'power' && g.power === 'investigate' && isPres);
        needTarget(g, t, pid);
        if (g.investigated[t]) fail('That player was already investigated');
        g.investigated[t] = true;
        addNote(g, pid, `${nm(g, t)} is a member of the ${g.roles[t] === 'liberal' ? 'LIBERAL' : 'FASCIST'} party.`);
        log(g, `🔍 ${nm(g, pid)} investigated ${nm(g, t)}'s party membership.`);
        return shNextPresident(g);
      case 'special':
        turn(g.phase === 'power' && g.power === 'special' && isPres);
        needTarget(g, t, pid);
        log(g, `📣 Special Election: ${nm(g, pid)} picked ${nm(g, t)} as the next Presidential Candidate.`);
        g.president = t; shNewRound(g); // presIdx stays put, so rotation resumes after the caller
        return;
      case 'kill':
        turn(g.phase === 'power' && g.power === 'kill' && isPres);
        needTarget(g, t, pid);
        g.alive[t] = false;
        log(g, `💀 ${nm(g, pid)} executed ${nm(g, t)}.`);
        if (g.roles[t] === 'hitler') return shWin(g, 'liberal', `Hitler (${nm(g, t)}) was executed.`);
        log(g, `${nm(g, t)} was not Hitler.`);
        return shNextPresident(g);
    }
    fail('Unknown action');
  }

  function shRemove(g, t) {
    g.left[t] = true; g.alive[t] = false;
    log(g, `🚪 ${nm(g, t)} left the game. They count as executed.`);
    const end = (why) => {
      g.deck.unshift(...g.hand); g.hand = [];
      g.phase = 'over'; g.winner = 'none'; g.winReason = why;
      log(g, `🏁 ${why}`);
    };
    if (g.roles[t] === 'hitler') return end(`Hitler (${nm(g, t)}) left, so the game can’t go on. Nobody wins this one.`);
    if (aliveIds(g).length < 3) return end('Too few players are left to keep playing. Nobody wins this one.');
    const isPres = t === g.president, isChan = t === g.chancellor;
    switch (g.phase) {
      case 'nominate': if (isPres) shNextPresident(g); return;
      case 'vote':
        if (isPres) return shNextPresident(g);
        if (isChan) { shNewRound(g); log(g, `${nm(g, g.president)} must nominate someone else.`); return; }
        delete g.votes[t];
        if (aliveIds(g).every((id) => id in g.votes)) shResolveVote(g);
        return;
      case 'pres_legislate': case 'chan_legislate': case 'veto':
        if (!isPres && !isChan) return;
        g.deck.unshift(...g.hand); g.hand = [];
        log(g, 'The policies in play went back on top of the deck.');
        return shNextPresident(g);
      case 'power': if (isPres) { log(g, `The ${POWER_TEXT[g.power]} power is lost.`); shNextPresident(g); } return;
    }
  }

  function shView(g, pid) {
    const inGame = g.order.includes(pid), role = g.roles[pid], over = g.phase === 'over';
    const isPres = pid === g.president, isChan = pid === g.chancellor;
    let team = [];
    if (inGame && (role === 'fascist' || (role === 'hitler' && g.n <= 6)))
      team = g.order.filter((id) => id !== pid && g.roles[id] !== 'liberal').map((id) => ({ id, role: g.roles[id] }));
    let hand = null;
    if (g.phase === 'pres_legislate' && isPres) hand = g.hand;
    if ((g.phase === 'chan_legislate' || g.phase === 'veto') && isChan) hand = g.hand;
    return {
      id: g.id, type: 'sh', n: g.n, phase: g.phase, order: g.order, names: g.names, alive: g.alive, left: g.left || {},
      lib: g.lib, fas: g.fas, tracker: g.tracker, board: g.board,
      president: g.president, chancellor: g.chancellor, lastPres: g.lastPres, lastChan: g.lastChan,
      deckCount: g.deck.length, discardCount: g.discard.length,
      voted: Object.keys(g.votes), lastVote: g.lastVote, power: g.power,
      vetoUnlocked: g.fas >= 5, vetoDenied: g.vetoDenied,
      eligible: g.phase === 'nominate' ? g.order.filter((id) => shEligible(g, id)) : [],
      investigable: g.phase === 'power' && g.power === 'investigate' ? g.order.filter((id) => g.alive[id] && id !== g.president && !g.investigated[id]) : [],
      roles: over ? g.roles : null, winner: g.winner, winReason: g.winReason, log: g.log,
      me: inGame ? {
        role, team, notes: g.notes[pid] || [], hand,
        peek: g.phase === 'power' && g.power === 'peek' && isPres ? g.peek : null,
        vote: pid in g.votes ? g.votes[pid] : null,
      } : null,
    };
  }

  /* ---------------- Mafia ---------------- */
  const MAFIA_ROLE_NAME = { mafia: 'Mafia', doctor: 'Doctor', detective: 'Detective', villager: 'Villager' };
  function mafiaAuto(n) { return Math.max(1, Math.floor(n / 3)); }

  function mafiaStart(room) {
    const n = room.players.length;
    if (n < 4) fail('Mafia needs at least 4 players');
    const s = room.settings.mafia;
    const m = s.mafiaCount || mafiaAuto(n);
    const specials = (s.doctor ? 1 : 0) + (s.detective ? 1 : 0);
    if (m >= n - m) fail('Too many Mafia: the town must outnumber them at the start');
    if (m + specials > n) fail('Not enough players for those roles');
    const g = baseGame(room, 'mafia');
    const deal = shuffle([
      ...Array(m).fill('mafia'), ...(s.doctor ? ['doctor'] : []), ...(s.detective ? ['detective'] : []),
      ...Array(n - m - specials).fill('villager'),
    ]);
    g.order.forEach((id, i) => (g.roles[id] = deal[i]));
    Object.assign(g, { phase: 'night', round: 1, night: {}, day: {}, lastNight: null, lastDay: null, reveal: !!s.reveal });
    log(g, `New game: ${m} Mafia${s.doctor ? ', a Doctor' : ''}${s.detective ? ', a Detective' : ''} and ${n - m - specials} Villager${n - m - specials === 1 ? '' : 's'}.`);
    log(g, '🌙 Night 1 falls. Everyone, make your choice.');
    return g;
  }
  function mafiaCheckWin(g) {
    const alive = aliveIds(g);
    const m = alive.filter((id) => g.roles[id] === 'mafia').length;
    if (m === 0) { g.winner = 'town'; g.winReason = 'All the Mafia have been eliminated.'; }
    else if (m >= alive.length - m) { g.winner = 'mafia'; g.winReason = 'The Mafia now equal or outnumber the town.'; }
    else return false;
    g.phase = 'over';
    log(g, `🏁 ${g.winner === 'town' ? 'The Town wins' : 'The Mafia win'}! ${g.winReason}`);
    return true;
  }
  function mafiaResolveNight(g) {
    const alive = aliveIds(g);
    const tally = {};
    for (const id of alive) if (g.roles[id] === 'mafia' && g.night[id]) tally[g.night[id]] = (tally[g.night[id]] || 0) + 1;
    const max = Math.max(0, ...Object.values(tally));
    const target = max > 0 ? pickRandom(Object.keys(tally).filter((k) => tally[k] === max)) : null;
    const doctors = alive.filter((id) => g.roles[id] === 'doctor' && g.night[id]);
    const saved = target && doctors.some((d) => g.night[d] === target);
    for (const d of alive.filter((id) => g.roles[id] === 'detective' && g.night[id])) {
      const t = g.night[d];
      addNote(g, d, `Night ${g.round}: ${nm(g, t)} is ${g.roles[t] === 'mafia' ? 'MAFIA' : 'not Mafia'}.`);
    }
    if (saved) for (const d of doctors) if (g.night[d] === target) addNote(g, d, `Night ${g.round}: you saved ${nm(g, target)} from the Mafia!`);
    const killed = target && !saved ? target : null;
    if (killed) g.alive[killed] = false;
    g.lastNight = { round: g.round, killed, role: killed && g.reveal ? g.roles[killed] : null };
    log(g, killed
      ? `☀️ Morning ${g.round}: ${nm(g, killed)} was killed in the night${g.reveal ? ` (${MAFIA_ROLE_NAME[g.roles[killed]]})` : ''}.`
      : `☀️ Morning ${g.round}: everyone survived the night.`);
    g.night = {}; g.day = {}; g.phase = 'day';
    mafiaCheckWin(g);
  }
  function mafiaResolveDay(g) {
    const tally = {}; let skip = 0;
    for (const id of aliveIds(g)) {
      const v = g.day[id];
      if (!v) continue;
      if (v === 'skip') skip++; else tally[v] = (tally[v] || 0) + 1;
    }
    const max = Math.max(0, ...Object.values(tally));
    const tops = Object.keys(tally).filter((k) => tally[k] === max);
    const out = max > 0 && tops.length === 1 && max > skip ? tops[0] : null;
    g.lastDay = { round: g.round, votes: { ...g.day }, eliminated: out, role: out && g.reveal ? g.roles[out] : null };
    if (out) {
      g.alive[out] = false;
      log(g, `⚖️ The town voted out ${nm(g, out)}${g.reveal ? ` (${MAFIA_ROLE_NAME[g.roles[out]]})` : ''}.`);
    } else log(g, '⚖️ No one was voted out (tie, or too many skips).');
    if (!mafiaCheckWin(g)) {
      g.phase = 'night'; g.round++; g.night = {}; g.day = {};
      log(g, `🌙 Night ${g.round} falls.`);
    }
  }
  function mafiaForce(g) {
    if (g.phase === 'night') return mafiaResolveNight(g);
    if (g.phase === 'day') return mafiaResolveDay(g);
    fail('Nothing to resolve');
  }
  function mafiaRemove(g, t) {
    g.left[t] = true; g.alive[t] = false;
    log(g, `🚪 ${nm(g, t)} left the game${g.reveal ? ` (${MAFIA_ROLE_NAME[g.roles[t]]})` : ''}.`);
    delete g.night[t]; delete g.day[t];
    for (const id in g.night) if (g.night[id] === t) delete g.night[id]; // they'll need to pick someone else
    for (const id in g.day) if (g.day[id] === t) delete g.day[id];
    if (mafiaCheckWin(g)) return;
    if (g.phase === 'night' && aliveIds(g).every((id) => id in g.night)) mafiaResolveNight(g);
    else if (g.phase === 'day' && aliveIds(g).every((id) => id in g.day)) mafiaResolveDay(g);
  }
  function mafiaNightTargets(g, pid) {
    const role = g.roles[pid];
    return aliveIds(g).filter((id) => {
      if (role === 'mafia') return g.roles[id] !== 'mafia';
      if (role === 'doctor') return true;
      return id !== pid;
    });
  }
  function mafiaAction(g, pid, a) {
    if (g.phase === 'over') fail('The game is over');
    if (!g.alive[pid]) fail('You’re out of the game');
    const t = a.target;
    if (a.type === 'night') {
      if (g.phase !== 'night') fail('It isn’t night');
      if (!mafiaNightTargets(g, pid).includes(t)) fail('You can’t pick that player');
      g.night[pid] = t;
      if (aliveIds(g).every((id) => id in g.night)) mafiaResolveNight(g);
      return;
    }
    if (a.type === 'dayVote') {
      if (g.phase !== 'day') fail('It isn’t voting time');
      if (t !== 'skip' && (!g.alive[t] || t === pid)) fail('Pick another living player');
      g.day[pid] = t;
      if (aliveIds(g).every((id) => id in g.day)) mafiaResolveDay(g);
      return;
    }
    fail('Unknown action');
  }
  function mafiaView(g, pid) {
    const inGame = g.order.includes(pid), role = g.roles[pid], over = g.phase === 'over';
    const dead = inGame && !g.alive[pid];
    let roles = {};
    if (over || dead) roles = g.roles;
    else if (g.reveal) for (const id of g.order) if (!g.alive[id]) roles[id] = g.roles[id];
    const alive = aliveIds(g);
    return {
      id: g.id, type: 'mafia', phase: g.phase, round: g.round, order: g.order, names: g.names, alive: g.alive, left: g.left || {},
      reveal: g.reveal, lastNight: g.lastNight, lastDay: g.lastDay, winner: g.winner, winReason: g.winReason, log: g.log,
      waiting: g.phase === 'night' ? alive.filter((id) => !(id in g.night)).length : g.phase === 'day' ? alive.filter((id) => !(id in g.day)).length : 0,
      dayVotes: g.phase === 'day' ? g.day : null,
      roles,
      me: inGame ? {
        role, notes: g.notes[pid] || [],
        team: role === 'mafia' ? g.order.filter((id) => id !== pid && g.roles[id] === 'mafia') : [],
        night: g.night[pid] || null,
        targets: g.phase === 'night' && g.alive[pid] ? mafiaNightTargets(g, pid) : [],
        mafiaPicks: role === 'mafia' && g.phase === 'night'
          ? Object.fromEntries(g.order.filter((id) => g.roles[id] === 'mafia' && g.night[id]).map((id) => [id, g.night[id]])) : null,
      } : null,
    };
  }

  register('sh', {
    name: 'Secret Hitler', min: 5, max: 10, defaults: {}, start: shStart, action: seatedOnly(shAction), view: shView, remove: shRemove,
  });
  register('mafia', {
    name: 'Mafia', min: 4, max: 20, defaults: { mafiaCount: 0, doctor: true, detective: true, reveal: true },
    options: { mafiaCount: [0, 1, 2, 3, 4, 5], doctor: [true, false], detective: [true, false], reveal: [true, false] },
    start: mafiaStart, action: seatedOnly(mafiaAction), view: mafiaView, force: mafiaForce, remove: mafiaRemove,
  });

  return {
    GameError, GAMES, register, normalize, newRoom, makeCode, join, handleAction, view, mafiaAuto, MAFIA_ROLE_NAME,
    helpers: { fail, shuffle, randInt, pickRandom, newId, log, nm, addNote },
  };
})();
if (typeof module !== 'undefined') module.exports = Engine;
