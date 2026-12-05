// Fuzz: random play in all six games while the host removes random players mid-game.
// Checks the game never crashes, never gets stuck, and keeps its chips/cards consistent.
const E = require('../src/engine.js');
require('../src/cards.js');
require('../src/liars.js');
const assert = require('assert');
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const conn = () => true;

function setup(n, game, opts) {
  const room = E.newRoom(null, 'P0');
  for (let i = 1; i < n; i++) E.join(room, { name: 'P' + i }, conn);
  E.handleAction(room, room.hostId, { type: 'setGame', game });
  for (const k in opts || {}) E.handleAction(room, room.hostId, { type: 'setOpt', game, key: k, value: opts[k] });
  E.handleAction(room, room.hostId, { type: 'start' });
  return room;
}
const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);

function candidates(g, room) {
  const ids = room.players.map((p) => p.id);
  const t = () => pick(ids);
  switch (g.type) {
    case 'sh': return [
      () => ({ type: 'nominate', target: t() }), () => ({ type: 'vote', ja: Math.random() < 0.6 }),
      () => ({ type: 'presDiscard', index: Math.floor(Math.random() * 3) }), () => ({ type: 'chanEnact', index: Math.floor(Math.random() * 2) }),
      () => ({ type: 'veto' }), () => ({ type: 'vetoReply', accept: Math.random() < 0.5 }), () => ({ type: 'peekDone' }),
      () => ({ type: 'investigate', target: t() }), () => ({ type: 'special', target: t() }), () => ({ type: 'kill', target: t() })];
    case 'mafia': return [() => ({ type: 'night', target: t() }), () => ({ type: 'dayVote', target: Math.random() < 0.15 ? 'skip' : t() })];
    case 'liars': return [() => ({ type: 'play', cards: [0] }), () => ({ type: 'play', cards: [0, 1] }), () => ({ type: 'call' }), () => ({ type: 'pull' })];
    case 'poker': return [() => ({ type: 'deal' }), () => ({ type: 'fold' }), () => ({ type: 'check' }), () => ({ type: 'call' }), () => ({ type: 'call' }),
      () => ({ type: 'raise', to: 40 + Math.floor(Math.random() * 300) }), () => ({ type: 'allin' }), () => ({ type: 'rebuy' }), () => ({ type: 'sitIn' })];
    case 'teenpatti': return [() => ({ type: 'deal' }), () => ({ type: 'bet' }), () => ({ type: 'bet' }), () => ({ type: 'bet', raise: true }), () => ({ type: 'pack' }),
      () => ({ type: 'show' }), () => ({ type: 'sideshow' }), () => ({ type: 'sideshowReply', accept: Math.random() < 0.5 }), () => ({ type: 'see' }), () => ({ type: 'rebuy' }), () => ({ type: 'sitIn' })];
    case 'blackjack': return [() => ({ type: 'bet', amount: 10 + Math.floor(Math.random() * 50) }), () => ({ type: 'skip' }), () => ({ type: 'hit' }),
      () => ({ type: 'stand' }), () => ({ type: 'stand' }), () => ({ type: 'double' }), () => ({ type: 'split' }), () => ({ type: 'rebuy' })];
  }
}
function check(room) {
  const g = room.game;
  if (g.type === 'sh') assert.strictEqual(g.deck.length + g.discard.length + g.hand.length + g.lib + g.fas, 17, 'SH card count');
  if ((g.type === 'poker' || g.type === 'teenpatti')) {
    const pot = g.hand ? sum(g.hand.contrib) : 0;
    assert.strictEqual(sum(g.stacks) + pot, sum(g.buyins) * g.settings.stack, `${g.type} chips conserved`);
  }
  if (g.type === 'liars') {
    if (g.phase !== 'over') assert(g.alive[g.turn], 'liars: turn is on a live player');
  }
  if (g.type === 'mafia' && g.phase !== 'over') {
    const a = g.order.filter((id) => g.alive[id]); const m = a.filter((id) => g.roles[id] === 'mafia').length;
    assert(m > 0 && m < a.length - m, 'mafia: game should be over');
  }
  for (const id in (g.left || {})) {
    if (g.type === 'sh' || g.type === 'mafia' || g.type === 'liars') assert(!g.alive[id], 'removed player is out');
    else assert(!g.order.includes(id), 'removed player left the table');
  }
}

function run(game, n, opts, games) {
  let removed = 0, finished = 0, stops = 0;
  for (let r = 0; r < games; r++) {
    const room = setup(n, game, opts);
    let fails = 0, steps = 0, drops = 0;
    for (;;) {
      const g = room.game;
      if (g.phase === 'over') { finished++; break; }
      const table = ['poker', 'teenpatti', 'blackjack'].includes(g.type);
      if (table && g.order.length < (g.type === 'blackjack' ? 1 : 2)) { stops++; break; }
      const endless = g.type === 'blackjack' || (g.settings && g.settings.mode === 'cash');
      if (++steps > (endless ? 8000 : 40000)) { if (endless) { stops++; break; } throw new Error(`${game}: too many steps`); }
      if (Math.random() < 0.004 && drops < n - 2) {
        const left = g.left || {};
        const ids = g.order.filter((id) => id !== room.hostId && !left[id] && (table || g.alive[id]));
        if (ids.length) {
          E.handleAction(room, room.hostId, { type: 'dropPlayer', target: pick(ids) });
          drops++; removed++; fails = 0; check(room);
          continue;
        }
      }
      const pid = pick(room.players).id;
      try { E.handleAction(room, pid, pick(candidates(g, room))()); fails = 0; }
      catch (e) {
        if (!(e instanceof E.GameError)) throw e;
        if (++fails > 6000) throw new Error(`${game} stuck in phase ${g.phase}: ${JSON.stringify({ turn: g.turn || (g.hand && g.hand.turn), president: g.president, log: g.log.slice(-6) })}`);
      }
      check(room);
    }
  }
  console.log(`${game.padEnd(10)} ${JSON.stringify(opts || {})}: ${games} games, ${removed} players removed mid-game, ${finished} finished${stops ? `, ${stops} played until the step limit or too few players` : ''}`);
}

// targeted checks
{
  const room = setup(5, 'sh');
  const g = room.game;
  const hitler = g.order.find((id) => g.roles[id] === 'hitler');
  if (hitler !== room.hostId) {
    E.handleAction(room, room.hostId, { type: 'dropPlayer', target: hitler });
    assert.strictEqual(g.phase, 'over'); assert.strictEqual(g.winner, 'none');
    console.log('SH: Hitler leaving ends the game with no winner');
  }
  assert.throws(() => E.handleAction(room, room.hostId, { type: 'dropPlayer', target: room.hostId }));
  assert.throws(() => E.handleAction(room, room.game.order[1], { type: 'dropPlayer', target: room.game.order[2] }), /Only the host/);
}
{
  const room = setup(4, 'poker', { mode: 'tournament' });
  const g = room.game;
  const others = g.order.filter((id) => id !== room.hostId);
  E.handleAction(room, room.hostId, { type: 'dropPlayer', target: others[0] });
  assert.strictEqual(g.places[others[0]], 4);
  E.handleAction(room, room.hostId, { type: 'dropPlayer', target: others[1] });
  assert.strictEqual(g.places[others[1]], 3);
  E.handleAction(room, room.hostId, { type: 'dropPlayer', target: others[2] });
  assert.strictEqual(g.phase, 'over'); assert.strictEqual(g.winner, room.hostId);
  // removed players can now be removed from the room too
  E.handleAction(room, room.hostId, { type: 'kick', target: others[0] });
  console.log('Poker tournament: leavers finish 4th, 3rd, host wins; then can be kicked from the room');
}
{
  const room = setup(3, 'poker', { mode: 'cash' });
  const g = room.game;
  const p = g.order.find((id) => id !== room.hostId);
  if (g.phase !== 'hand') E.handleAction(room, room.hostId, { type: 'deal' });
  E.handleAction(room, room.hostId, { type: 'dropPlayer', target: p });
  assert(!g.order.includes(p) && g.hand.folded[p]);
  E.handleAction(room, p, { type: 'sitIn' }); // came back: can sit down again later
  assert(g.order.includes(p) && !g.left[p]);
  console.log('Poker cash: leaver folds, and can sit back down');
}

const N = Number(process.env.GAMES || 60);
run('sh', 7, null, N);
run('sh', 10, null, N / 2);
run('mafia', 8, null, N);
run('liars', 5, null, N);
run('poker', 6, { mode: 'tournament', levelHands: 5 }, N / 3);
run('poker', 5, { mode: 'cash' }, N / 3);
run('teenpatti', 6, { mode: 'tournament', levelHands: 5 }, N / 3);
run('teenpatti', 5, { mode: 'cash' }, N / 3);
run('blackjack', 5, null, N / 3);
console.log('All remove tests passed');
