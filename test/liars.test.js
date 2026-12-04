const E = require('../src/engine.js');
require('../src/cards.js');
const L = require('../src/liars.js');
const assert = require('assert');
const conn = () => true;
const pick = (a) => a[Math.floor(Math.random() * a.length)];

function table(n) {
  const room = E.newRoom(null, 'P0');
  for (let i = 1; i < n; i++) E.join(room, { name: 'P' + i }, conn);
  E.handleAction(room, room.hostId, { type: 'setGame', game: 'liars' });
  E.handleAction(room, room.hostId, { type: 'start' });
  return room;
}
const act = (room, pid, type, extra = {}) => E.handleAction(room, pid, { type, ...extra });

/* ---------- deck sizes ---------- */
for (let n = 2; n <= 6; n++) assert(L.deckFor(n).length >= n * 5, `enough cards for ${n}`);
assert.strictEqual(L.deckFor(4).length, 20, 'classic 20-card deck for 4');

/* ---------- a lie is caught ---------- */
{
  const room = table(3); const g = room.game;
  const [a, b] = [g.turn, g.order[(g.order.indexOf(g.turn) + 1) % 3]];
  g.table = 'K'; g.hands[a] = ['Q', 'K', 'J', 'A', 'A'];
  act(room, a, 'play', { cards: [0, 1] });              // Q + K claimed as Kings → lie
  assert.strictEqual(g.turn, b);
  const bv = E.view(room, b, conn).game;
  assert.strictEqual(bv.lastPlay.count, 2); assert(!('cards' in bv.lastPlay), 'played cards hidden before a call');
  assert.strictEqual(bv.me.hand, g.hands[b]); assert(!JSON.stringify(bv).includes(JSON.stringify(g.hands[a])), 'others’ hands hidden');
  act(room, b, 'call');
  assert.strictEqual(g.phase, 'roulette'); assert.strictEqual(g.reveal.loser, a); assert.strictEqual(g.turn, a);
  assert.throws(() => act(room, b, 'pull'), /not your turn/);
  g.guns[a].bullet = 6; act(room, a, 'pull');
  assert.strictEqual(g.alive[a], true); assert.strictEqual(g.guns[a].pulls, 1);
  assert.strictEqual(g.round, 2, 'new round after the trigger'); assert.strictEqual(g.turn, a, 'survivor starts next round');
}
/* ---------- jokers are wild: truthful play, caller loses ---------- */
{
  const room = table(3); const g = room.game;
  const a = g.turn, b = g.order[(g.order.indexOf(a) + 1) % 3];
  g.table = 'A'; g.hands[a] = ['A', 'J', 'J', 'K', 'Q'];
  act(room, a, 'play', { cards: [0, 1, 2] });
  act(room, b, 'call');
  assert.strictEqual(g.reveal.liar, false); assert.strictEqual(g.reveal.loser, b);
  g.guns[b].bullet = 1; act(room, b, 'pull');
  assert.strictEqual(g.alive[b], false, 'bullet in chamber 1 is fatal on the first pull');
  assert.notStrictEqual(g.turn, b);
}
/* ---------- forced call when everyone else is out of cards ---------- */
{
  const room = table(2); const g = room.game;
  const a = g.turn, b = g.order.find((x) => x !== a);
  g.table = 'Q'; g.hands[a] = ['Q', 'Q']; g.hands[b] = ['K', 'A', 'J'];
  act(room, a, 'play', { cards: [0, 1] });              // a is now empty
  assert.strictEqual(E.view(room, b, conn).game.me.mustCall, true);
  assert.throws(() => act(room, b, 'play', { cards: [0] }), /have to call/);
  act(room, b, 'call');
  assert.strictEqual(g.reveal.loser, b);
}
/* ---------- validation ---------- */
{
  const room = table(3); const g = room.game; const a = g.turn; const other = g.order.find((x) => x !== a);
  assert.throws(() => act(room, other, 'play', { cards: [0] }), /not your turn/);
  assert.throws(() => act(room, a, 'play', { cards: [0, 1, 2, 3] }), /1 to 3/);
  assert.throws(() => act(room, a, 'play', { cards: [] }), /1 to 3/);
  assert.throws(() => act(room, a, 'call'), /Nothing to call/);
  assert.throws(() => table(7), /2–6/);
}

/* ---------- random games ---------- */
let games = 0, rounds = 0, calls = 0, deaths = 0, maxPulls = 0;
for (let t = 0; t < 3000; t++) {
  const n = 2 + (t % 5);
  const room = table(n); const g = room.game;
  let guard = 0;
  while (g.phase !== 'over') {
    const id = g.turn;
    if (g.phase === 'roulette') { const before = g.round; act(room, id, 'pull'); if (!g.alive[id]) deaths++; maxPulls = Math.max(maxPulls, g.guns[id].pulls); if (g.phase !== 'over') assert.strictEqual(g.round, before + 1); rounds++; continue; }
    // cards are conserved within a round
    const inHands = Object.values(g.hands).reduce((s, h) => s + h.length, 0);
    assert(inHands <= g.order.filter((x) => g.alive[x]).length * 5);
    const v = E.view(room, id, conn).game;
    if (v.me.mustCall || (v.me.canCall && Math.random() < 0.35)) { act(room, id, 'call'); calls++; }
    else {
      const k = Math.min(v.me.hand.length, 1 + Math.floor(Math.random() * 3));
      const idx = [...Array(v.me.hand.length).keys()].sort(() => Math.random() - 0.5).slice(0, k);
      act(room, id, 'play', { cards: idx });
    }
    if (++guard > 5000) throw new Error('game too long');
  }
  assert.strictEqual(g.order.filter((x) => g.alive[x]).length, 1);
  assert.strictEqual(g.winner, g.order.find((x) => g.alive[x]));
  games++;
}
assert(maxPulls <= 6, 'nobody survives a sixth pull');
console.log(`Liar’s Deck tests passed: ${games} games, ${rounds} rounds, ${calls} calls, ${deaths} eliminations, max pulls ${maxPulls}`);
