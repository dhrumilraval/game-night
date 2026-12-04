// Random-play fuzz test: plays many full games with bots making random legal moves.
const E = require('../src/engine.js');
const assert = require('assert');
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const conn = () => true;

function setup(n, game) {
  const room = E.newRoom(null, 'P0');
  for (let i = 1; i < n; i++) E.join(room, { name: 'P' + i }, conn);
  E.handleAction(room, room.hostId, { type: 'setGame', game });
  E.handleAction(room, room.hostId, { type: 'start' });
  return room;
}

function shStep(room) {
  const g = room.game;
  const v = (pid) => E.view(room, pid, conn).game;
  const alive = g.order.filter((id) => g.alive[id]);
  // invariants
  assert.strictEqual(g.deck.length + g.discard.length + g.hand.length + g.lib + g.fas, 17, 'card count');
  const pv = v(g.president);
  switch (g.phase) {
    case 'nominate':
      assert(pv.eligible.length > 0, 'someone eligible');
      assert(!pv.eligible.includes(g.lastChan));
      return E.handleAction(room, g.president, { type: 'nominate', target: pick(pv.eligible) });
    case 'vote':
      for (const id of alive) if (room.game.phase === 'vote') E.handleAction(room, id, { type: 'vote', ja: Math.random() < 0.6 });
      return;
    case 'pres_legislate':
      assert.strictEqual(pv.me.hand.length, 3);
      assert.strictEqual(v(g.chancellor).me.hand, null, 'chancellor cannot see 3');
      return E.handleAction(room, g.president, { type: 'presDiscard', index: Math.floor(Math.random() * 3) });
    case 'chan_legislate': {
      const cv = v(g.chancellor);
      assert.strictEqual(cv.me.hand.length, 2);
      if (cv.vetoUnlocked && !cv.vetoDenied && Math.random() < 0.3) return E.handleAction(room, g.chancellor, { type: 'veto' });
      return E.handleAction(room, g.chancellor, { type: 'chanEnact', index: Math.floor(Math.random() * 2) });
    }
    case 'veto':
      return E.handleAction(room, g.president, { type: 'vetoReply', accept: Math.random() < 0.5 });
    case 'power': {
      const others = alive.filter((id) => id !== g.president);
      if (g.power === 'peek') { assert.strictEqual(pv.me.peek.length, 3); return E.handleAction(room, g.president, { type: 'peekDone' }); }
      if (g.power === 'investigate') return E.handleAction(room, g.president, { type: 'investigate', target: pick(pv.investigable) });
      if (g.power === 'special') return E.handleAction(room, g.president, { type: 'special', target: pick(others) });
      if (g.power === 'kill') return E.handleAction(room, g.president, { type: 'kill', target: pick(others) });
    }
  }
  throw new Error('stuck in ' + g.phase);
}

function mafiaStep(room) {
  const g = room.game;
  const alive = g.order.filter((id) => g.alive[id]);
  if (g.phase === 'night') {
    for (const id of alive) {
      if (room.game.phase !== 'night') break;
      const me = E.view(room, id, conn).game.me;
      E.handleAction(room, id, { type: 'night', target: pick(me.targets) });
    }
  } else if (g.phase === 'day') {
    for (const id of alive) {
      if (room.game.phase !== 'day') break;
      const opts = alive.filter((x) => x !== id).concat('skip');
      E.handleAction(room, id, { type: 'dayVote', target: pick(opts) });
    }
  }
}

const stats = { sh: {}, mafia: {} };
for (let iter = 0; iter < 3000; iter++) {
  const n = 5 + (iter % 6);
  const room = setup(n, 'sh');
  // knowledge checks
  const g = room.game;
  const hitler = g.order.find((id) => g.roles[id] === 'hitler');
  const hv = E.view(room, hitler, conn).game.me;
  assert.strictEqual(hv.team.length > 0, n <= 6, 'hitler knowledge');
  for (const id of g.order) if (g.roles[id] === 'liberal') assert.strictEqual(E.view(room, id, conn).game.me.team.length, 0);
  let steps = 0;
  while (room.game.phase !== 'over') { shStep(room); if (++steps > 2000) throw new Error('SH game too long'); }
  const key = room.game.winReason.replace(/\(.*?\)/, '()');
  stats.sh[key] = (stats.sh[key] || 0) + 1;
}
for (let iter = 0; iter < 3000; iter++) {
  const n = 4 + (iter % 9);
  const room = setup(n, 'mafia');
  let steps = 0;
  while (room.game.phase !== 'over') { mafiaStep(room); if (++steps > 500) throw new Error('mafia too long'); }
  stats.mafia[room.game.winner] = (stats.mafia[room.game.winner] || 0) + 1;
}

// Error cases
const room = setup(5, 'sh');
const nonPres = room.game.order.find((id) => id !== room.game.president && id !== room.hostId);
assert.throws(() => E.handleAction(room, nonPres, { type: 'nominate', target: room.game.order[0] }), E.GameError);
assert.throws(() => E.handleAction(room, nonPres, { type: 'start' }), /host/);
const r2 = E.newRoom(null, 'Host');
E.join(r2, { name: 'Ann' }, conn);
assert.throws(() => E.join(r2, { name: 'ann' }, () => true), /taken/);
assert.ok(E.join(r2, { name: 'ann' }, () => false), 'reclaim dropped seat');
assert.throws(() => E.handleAction(r2, r2.hostId, { type: 'start' }), /5–10/);
console.log('All engine tests passed', JSON.stringify(stats, null, 1));
