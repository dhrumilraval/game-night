const E = require('../src/engine.js');
const C = require('../src/cards.js');
const assert = require('assert');
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const conn = () => true;
const sc = (s) => s.split(' ');

/* ---------- Hold'em evaluator ---------- */
const beats = (a, b) => C.cmp(C.bestHand(sc(a)).score, C.bestHand(sc(b)).score);
assert.strictEqual(C.bestHand(sc('As Ks Qs Js Ts 2d 3c')).name, 'Royal flush');
assert.strictEqual(C.bestHand(sc('Ah 2d 3c 4s 5h Kd Qc')).name, 'Straight, Five high');
assert.strictEqual(C.bestHand(sc('Ah Ad Ac Ks Kh 2d 3c')).name, 'Full house, Aces over Kings');
assert.strictEqual(C.bestHand(sc('6h 6d 6c 6s 2h')).name, 'Four Sixes');
assert(beats('2h 3h 4h 5h 6h', 'Ah Ad Ac As Kd') > 0, 'straight flush > quads');
assert(beats('Ah 2d 3c 4s 5h', '2h 3d 4c 5s 6h') < 0, 'wheel < six-high straight');
assert(beats('Ah Ad Kc Ks 2h', 'Ah Ad Kc Ks 3h') < 0, 'kicker on two pair');
assert(beats('Kh Kd 9c 9s 2h 2d Qc', 'Kh Kd 9c 9s 2h 2d Jc') > 0, 'best 5 of 7 kicker');
assert.strictEqual(beats('Ah Kd 9c 7s 5h', 'As Kc 9d 7h 5c'), 0, 'exact tie');
assert(beats('2h 4h 6h 8h Th', 'As Ad Ah Kc Qd') > 0, 'flush > trips');

/* ---------- Teen Patti evaluator ---------- */
const tp = (s) => C.tpScore(sc(s));
const tb = (a, b) => C.cmp(tp(a), tp(b));
assert(tb('2h 2d 2c', 'Ah Kh Qh') > 0, 'trail > pure sequence');
assert(tb('Ah Kh Qh', 'Ah 2h 3h') > 0, 'AKQ > A23');
assert(tb('Ah 2h 3h', 'Kh Qh Jh') > 0, 'A23 > KQJ');
assert(tb('4c 3d 2s', 'Ah Kh 9h') > 0, 'sequence > color');
assert(tb('Ah Kh 9h', 'As Ad 2c') > 0, 'color > pair');
assert(tb('Ks Kd 2c', 'Qs Qd Ac') > 0, 'pair rank first');
assert(tb('Ks Kd 5c', 'Kh Kc 4c') > 0, 'pair kicker');
assert(tb('As Kd 3c', 'Ah Qc Jd') > 0, 'high card');
assert(tb('Kh As 2d', 'Ah Ks 2c') === 0, 'tie');
assert.strictEqual(C.tpName(tp('Qh Ah Kh')), 'Pure sequence, A-K-Q');
assert.strictEqual(C.tpName(tp('Kh Ad 2c')), 'Ace high', 'K-A-2 is not a sequence');

/* ---------- side pots ---------- */
// A all-in 100, B all-in 300, C calls 300 and folds later? -> C folded with 300 contributed
{
  const contrib = { A: 100, B: 300, C: 300, D: 50 };
  const rank = { A: 3, B: 1, C: 2, D: 0 };
  const r = C.settlePots(contrib, ['A', 'B', 'C'], (a, b) => rank[a] - rank[b], ['A', 'B', 'C', 'D']);
  assert.strictEqual(r.won.A, 350, 'A wins main pot 100*3+50');
  assert.strictEqual(r.won.C, 400, 'C wins side pot');
  assert.strictEqual((r.won.A || 0) + (r.won.B || 0) + (r.won.C || 0), 750);
  const split = C.settlePots({ A: 15, B: 15, C: 15 }, ['A', 'B'], () => 0, ['B', 'A', 'C']);
  assert.strictEqual(split.won.B, 23); assert.strictEqual(split.won.A, 22, 'odd chip to first left of dealer');
}

/* ---------- full-table fuzz ---------- */
function table(n, game, opts = {}) {
  const room = E.newRoom(null, 'P0');
  for (let i = 1; i < n; i++) E.join(room, { name: 'P' + i }, conn);
  E.handleAction(room, room.hostId, { type: 'setGame', game });
  for (const [k, v] of Object.entries(opts)) E.handleAction(room, room.hostId, { type: 'setOpt', game, key: k, value: v });
  E.handleAction(room, room.hostId, { type: 'start' });
  return room;
}
function chips(g) { const pot = g.hand ? Object.values(g.hand.contrib).reduce((a, b) => a + b, 0) : 0; return Object.values(g.stacks).reduce((a, b) => a + b, 0) + pot; }
function total(g) { return Object.values(g.buyins).reduce((a, b) => a + b, 0) * g.settings.stack; }

let hands = { poker: 0, teenpatti: 0, showdowns: 0, sidepots: 0, sideshows: 0, shows: 0 };
for (let t = 0; t < 400; t++) {
  const n = 2 + (t % 9);
  const room = table(n, 'poker', { stack: pick([500, 1000]), blinds: pick(['10/20', '50/100']) });
  const g = room.game;
  for (let k = 0; k < 40; k++) {
    if (g.phase === 'between') {
      for (const id of g.order) if (g.stacks[id] === 0 && Math.random() < 0.7) E.handleAction(room, id, { type: 'rebuy' });
      if (g.order.filter((id) => g.stacks[id] > 0).length < 2) break;
      E.handleAction(room, pick(g.order), { type: 'deal' });
      continue;
    }
    let steps = 0;
    while (g.phase === 'hand') {
      assert.strictEqual(chips(g), total(g), 'poker chip conservation');
      const h = g.hand, id = h.turn;
      const v = E.view(room, id, conn).game;
      // other players must never see my hole cards
      const other = h.players.find((x) => x !== id);
      assert.notDeepStrictEqual(E.view(room, other, conn).game.me.hole, h.hole[id]);
      const L = v.me.legal;
      const r = Math.random();
      let a;
      if (r < 0.15 && !L.canCheck) a = { type: 'fold' };
      else if (r < 0.55) a = L.canCheck ? { type: 'check' } : { type: 'call' };
      else if (r < 0.85 && L.canRaise) a = { type: 'raise', to: L.minTo + Math.floor(Math.random() * (L.maxTo - L.minTo + 1) * 0.3) };
      else if (r < 0.92) a = { type: 'allin' };
      else a = L.canCheck ? { type: 'check' } : { type: 'fold' };
      E.handleAction(room, id, a);
      if (++steps > 300) throw new Error('poker hand too long');
    }
    hands.poker++;
    if (!g.lastResult.byFold) hands.showdowns++;
    if (g.lastResult.pots.length > 1) hands.sidepots++;
    assert.strictEqual(chips(g), total(g), 'poker chips after hand');
  }
}
for (let t = 0; t < 400; t++) {
  const n = 2 + (t % 9);
  const room = table(n, 'teenpatti', { potLimit: pick([0, 50, 100]), boot: pick([10, 50]) });
  const g = room.game;
  for (let k = 0; k < 40; k++) {
    if (g.phase === 'between') {
      for (const id of g.order) if (g.stacks[id] < g.settings.boot && Math.random() < 0.7) E.handleAction(room, id, { type: 'rebuy' });
      if (g.order.filter((id) => g.stacks[id] >= g.settings.boot).length < 2) break;
      E.handleAction(room, pick(g.order), { type: 'deal' });
      continue;
    }
    let steps = 0;
    while (g.phase === 'hand') {
      assert.strictEqual(chips(g), total(g), 'tp chip conservation');
      const h = g.hand;
      if (h.sideshow) { E.handleAction(room, h.sideshow.to, { type: 'sideshowReply', accept: Math.random() < 0.6 }); hands.sideshows++; continue; }
      const id = h.turn;
      if (!h.seen[id] && Math.random() < 0.3) E.handleAction(room, id, { type: 'see' });
      const v = E.view(room, id, conn).game;
      assert.strictEqual(!!v.me.cards, !!h.seen[id], 'cards visible only after seeing');
      const L = v.me.legal;
      const r = Math.random();
      let a;
      if (r < 0.12) a = { type: 'pack' };
      else if (r < 0.2 && L.canShow) { a = { type: 'show' }; hands.shows++; }
      else if (r < 0.3 && L.sideshowWith && v.stacks[id] >= L.sideshowCost) a = { type: 'sideshow' };
      else if (r < 0.45 && L.canRaise) a = { type: 'bet', raise: true };
      else a = { type: 'bet' };
      E.handleAction(room, id, a);
      if (++steps > 2000) throw new Error('tp hand too long');
    }
    hands.teenpatti++;
    assert.strictEqual(chips(g), total(g), 'tp chips after hand');
  }
}
// Teen Patti: tie on show goes against the requester
{
  const room = table(2, 'teenpatti');
  const g = room.game, h = g.hand;
  const [a, b] = h.players;
  h.cards[a] = sc('Kh As 2d'); h.cards[b] = sc('Ah Ks 2c');
  const requester = h.turn, other = requester === a ? b : a;
  E.handleAction(room, requester, { type: 'show' });
  assert.deepStrictEqual(Object.keys(g.lastResult.won), [other], 'requester loses a tie');
}
// Sitting in, leaving, kick protection
{
  const room = table(3, 'poker');
  const late = E.join(room, { name: 'Late' }, conn);
  assert.throws(() => E.handleAction(room, late, { type: 'call' }), /turn|hand/);
  E.handleAction(room, late, { type: 'sitIn' });
  assert(room.game.order.includes(late) && !room.game.hand.players.includes(late), 'joins from next hand');
  assert.throws(() => E.handleAction(room, room.hostId, { type: 'kick', target: late }), /middle of a game/);
}
console.log('All card tests passed', JSON.stringify(hands));
// Teen Patti: blind vs seen — the winner takes the WHOLE pot even though stakes differ
{
  const room = table(2, 'teenpatti');
  const g = room.game, h = g.hand;
  const first = h.turn, second = h.players.find((x) => x !== first);
  h.cards[first] = sc('Ah Ad Ac'); h.cards[second] = sc('2h 7d 9c');
  E.handleAction(room, first, { type: 'bet' });          // blind 10
  E.handleAction(room, second, { type: 'see' });
  E.handleAction(room, second, { type: 'bet' });         // chaal 20
  E.handleAction(room, first, { type: 'show' });         // blind show 10
  assert.strictEqual(g.lastResult.won[first], 60, 'blind winner takes the whole 60 pot');
  assert.strictEqual(g.stacks[first], 1030);
}
// Teen Patti: chips bet after an all-in form a side pot the all-in player can't win
{
  const room = table(3, 'teenpatti', { potLimit: 0 });
  const g = room.game, h = g.hand;
  const [a, b, c] = [h.turn, h.players[(h.players.indexOf(h.turn) + 1) % 3], h.players[(h.players.indexOf(h.turn) + 2) % 3]];
  h.cards[a] = sc('Ah Ad Ac'); h.cards[b] = sc('Kh Kd 2c'); h.cards[c] = sc('2h 7d 9c');
  g.stacks[a] = 15;                                       // a can only cover 15 more
  E.handleAction(room, a, { type: 'bet' });               // blind 10
  E.handleAction(room, b, { type: 'bet' });               // blind 10
  E.handleAction(room, c, { type: 'bet' });
  E.handleAction(room, a, { type: 'bet' });               // a all in with 5
  // main pot = 30 boot + 30 + 5 = 65 → a; side pot afterwards → b vs c
  E.handleAction(room, b, { type: 'bet' }); E.handleAction(room, c, { type: 'bet' });
  E.handleAction(room, b, { type: 'show' });
  assert.strictEqual(g.lastResult.won[a], 65, 'all-in player wins only the main pot');
  assert.strictEqual(g.lastResult.won[b], 30, 'side pot to best remaining');
}
console.log('Teen Patti pot rules verified');
