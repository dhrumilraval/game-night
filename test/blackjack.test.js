const E = require('../src/engine.js');
const C = require('../src/cards.js');
const assert = require('assert');
const conn = () => true;
const pick = (a) => a[Math.floor(Math.random() * a.length)];

function table(n, opts = {}) {
  const room = E.newRoom(null, 'P0');
  for (let i = 1; i < n; i++) E.join(room, { name: 'P' + i }, conn);
  E.handleAction(room, room.hostId, { type: 'setGame', game: 'blackjack' });
  for (const [k, v] of Object.entries(opts)) E.handleAction(room, room.hostId, { type: 'setOpt', game: 'blackjack', key: k, value: v });
  E.handleAction(room, room.hostId, { type: 'start' });
  return room;
}
// Make the next draws come out in this order (draw pops from the end)
function rig(g, cards) { g.shoe = g.shoe.filter((c) => !cards.includes(c)).concat(cards.slice().reverse()); }
const act = (room, pid, type, extra = {}) => E.handleAction(room, pid, { type, ...extra });

/* ---------- totals ---------- */
const T = (s) => C.bjTotal(s.split(' '));
assert.deepStrictEqual(T('As 6d'), { total: 17, soft: true });
assert.deepStrictEqual(T('As 6d Kc'), { total: 17, soft: false });
assert.deepStrictEqual(T('As Ad 9c'), { total: 21, soft: true });
assert.deepStrictEqual(T('Kd Qs 2c'), { total: 22, soft: false });

/* ---------- payouts with a rigged shoe (1 player: deal order P, D, P, D) ---------- */
function round(cards, moves, opts) {
  const room = table(1, opts); const g = room.game, me = room.hostId;
  rig(g, cards);
  act(room, me, 'bet', { amount: 100 });          // single player: betting closes and deals at once
  for (const m of moves) act(room, me, m);
  assert.strictEqual(g.phase, 'between', 'round finished');
  return { net: g.lastResult.net[me], res: g.lastResult, stack: g.stacks[me] };
}
assert.strictEqual(round(['As', '9d', 'Kh', '7c'], []).net, 150, 'natural pays 3:2');
assert.strictEqual(round(['As', 'Ad', 'Kh', 'Kc'], []).net, 0, 'natural vs dealer natural pushes');
assert.strictEqual(round(['9s', 'Ad', 'Kh', 'Kc'], []).net, -100, 'dealer natural beats 19 before any decisions');
assert.strictEqual(round(['Ts', '9d', '8h', '8c'], ['stand']).net, 100, '18 beats 17');
assert.strictEqual(round(['Ts', '9d', '7h', '8c'], ['stand']).net, 0, '17 pushes 17');
assert.strictEqual(round(['Ts', '9d', '6h', '8c', 'Kd'], ['hit']).net, -100, 'player bust loses');
assert.strictEqual(round(['Ts', '6d', '2h', 'Tc', '9h'], ['stand']).net, 100, 'dealer 16 draws to 25 and busts');
// double: 6+5 → double, draw T = 21 vs dealer 9+8=17 → +200
assert.strictEqual(round(['6s', '9d', '5h', '8c', 'Td'], ['double']).net, 200, 'double down wins double');
// soft 17: dealer A+6. S17 stands; H17 hits.
assert.strictEqual(round(['Ts', 'Ad', '8h', '6c', '5d'], ['stand']).net, 100, 'S17: dealer stands on soft 17, 18 wins');
assert.strictEqual(round(['Ts', 'Ad', '8h', '6c', '3d'], ['stand'], { h17: true }).net, -100, 'H17: dealer hits soft 17 to 20');
// split 8s: hands 8+3 (stand at 11? no: hit) — keep simple: 8+T=18 and 8+9=17, dealer T+7=17 → +100 and 0
{
  const room = table(1); const g = room.game, me = room.hostId;
  rig(g, ['8s', 'Td', '8h', '7c', 'Tc', '9h']);
  act(room, me, 'bet', { amount: 100 });
  act(room, me, 'split');
  assert.strictEqual(g.hand.hands[me].length, 2);
  act(room, me, 'stand'); act(room, me, 'stand');
  assert.strictEqual(g.lastResult.net[me], 100, 'split: one win and one push');
  assert.deepStrictEqual(g.lastResult.players[me].map((x) => x.result), ['Win', 'Push']);
}
// split aces get one card each and a 21 there is not blackjack (pays 1:1)
{
  const room = table(1); const g = room.game, me = room.hostId;
  rig(g, ['As', '9d', 'Ah', '8c', 'Kc', '5h']);
  act(room, me, 'bet', { amount: 100 });
  act(room, me, 'split');
  assert.strictEqual(g.phase, 'between', 'split aces finish automatically');
  assert.deepStrictEqual(g.lastResult.players[me].map((x) => x.result), ['Win', 'Lose']);
  assert.strictEqual(g.lastResult.net[me], 0, '21 after split pays even money');
}

/* ---------- multiplayer flow ---------- */
{
  const room = table(3); const g = room.game; const [a, b, c] = g.order;
  rig(g, ['2c', '3d', '4h', '5s', '6c', '7d']); // no naturals, so the round stays open
  act(room, a, 'bet', { amount: 50 });
  assert.strictEqual(g.phase, 'between', 'waits for everyone');
  act(room, b, 'skip');
  assert.strictEqual(g.phase, 'between');
  act(room, c, 'bet', { amount: 20 });
  assert.strictEqual(g.phase, 'hand', 'deals once everyone has bet or skipped');
  assert.deepStrictEqual(g.hand.players, [a, c]);
  const v = E.view(room, b, conn).game;
  assert.strictEqual(v.hand.dealer[1], null, 'hole card hidden');
  assert.throws(() => act(room, b, 'hit'), /not in this round/);
  assert.throws(() => act(room, a, 'bet', { amount: 10 }), /next round/);
  act(room, a, 'forceStand'); // host stands for all
  assert.strictEqual(g.phase, 'between');
  // anyone can deal early
  rig(g, ['2c', '3d', '4h', '5s']);
  act(room, b, 'bet', { amount: 10 });
  act(room, a, 'deal');
  assert.strictEqual(g.phase, 'hand');
  assert.deepStrictEqual(g.hand.players, [b]);
  assert.throws(() => act(room, a, 'bet', { amount: 5 }), /next round|Minimum/);
}
assert.throws(() => { const r = table(2); E.handleAction(r, r.hostId, { type: 'bet', amount: 1 }); }, /Minimum bet/);

/* ---------- random fuzz ---------- */
let rounds = 0, splits = 0, doubles = 0, naturals = 0;
for (let t = 0; t < 300; t++) {
  const room = table(1 + (t % 7), { decks: pick([1, 2, 6]), h17: pick([true, false]) });
  const g = room.game;
  for (let r = 0; r < 30; r++) {
    for (const id of g.order) if (g.stacks[id] < g.settings.minBet && Math.random() < 0.8) act(room, id, 'rebuy');
    const before = Object.values(g.stacks).reduce((x, y) => x + y, 0), hn0 = g.handNo;
    const able = g.order.filter((id) => g.stacks[id] >= g.settings.minBet);
    if (!able.length) break;
    for (const id of able) {
      if (g.phase !== 'between') break;
      if (Math.random() < 0.1) act(room, id, 'skip');
      else act(room, id, 'bet', { amount: Math.min(g.stacks[id], g.settings.minBet * (1 + Math.floor(Math.random() * 5))) });
    }
    if (g.phase === 'between') { if (Object.keys(g.bets).length) act(room, g.order[0], 'deal'); else continue; }
    let guard = 0;
    while (g.phase === 'hand') {
      const id = pick(g.hand.players.filter((p) => g.hand.hands[p].some((x) => !x.done)));
      const L = E.view(room, id, conn).game.me.legal.find(Boolean);
      const r2 = Math.random();
      if (L.canSplit && r2 < 0.5) { act(room, id, 'split', { hand: L.index }); splits++; }
      else if (L.canDouble && r2 < 0.2) { act(room, id, 'double', { hand: L.index }); doubles++; }
      else if (r2 < 0.55) act(room, id, 'hit', { hand: L.index });
      else act(room, id, 'stand', { hand: L.index });
      if (++guard > 500) throw new Error('round too long');
    }
    const res = g.lastResult;
    if (g.handNo - hn0 !== 1) continue; // an earlier bet auto-dealt an extra round in this step; both were paid, but skip the per-round check
    const after = Object.values(g.stacks).reduce((x, y) => x + y, 0);
    assert.strictEqual(after - before, Object.values(res.net).reduce((x, y) => x + y, 0), 'stacks change exactly by net results');
    const anyLive = Object.values(res.players).flat().some((x) => x.total <= 21 && x.result !== 'Blackjack') && !res.dealerNatural;
    if (anyLive) assert(res.dealerTotal >= 17, 'dealer draws to 17');
    for (const p of Object.values(res.players).flat()) {
      if (p.result === 'Blackjack') { naturals++; assert.strictEqual(p.payout, p.bet + Math.floor(p.bet * 1.5)); }
      if (p.result === 'Bust') assert(p.total > 21);
    }
    rounds++;
  }
}
console.log(`Blackjack tests passed: ${rounds} random rounds, ${splits} splits, ${doubles} doubles, ${naturals} blackjacks`);
