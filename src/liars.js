/* Liar's Deck (the card game from Liar's Bar, rebuilt for phones).
 * Deck of Kings, Queens, Aces and Jokers. Each round has a "table card". On your turn, play 1–3 cards
 * face down claiming they're all the table card, or call "Liar!" on the previous player.
 * Whoever is wrong pulls the trigger on their own revolver: 6 chambers, 1 bullet, and the odds get
 * worse with every pull. Last one standing wins. */
var LiarsDeck = (function (E) {
  'use strict';
  const { fail, shuffle, randInt, log, nm } = E.helpers;
  const RANK_NAME = { K: 'King', Q: 'Queen', A: 'Ace', J: 'Joker' };
  const PLURAL = { K: 'Kings', Q: 'Queens', A: 'Aces' };
  const aliveIds = (g) => g.order.filter((id) => g.alive[id]);
  function nextFrom(list, from, ok) {
    const i = list.indexOf(from);
    for (let k = 1; k <= list.length; k++) { const id = list[(i + k) % list.length]; if (ok(id)) return id; }
    return null;
  }
  function deckFor(n) { // 5 cards each, a few spare
    const k = n <= 4 ? 6 : n === 5 ? 8 : 9, j = n <= 5 ? 2 : 3;
    return shuffle([...Array(k).fill('K'), ...Array(k).fill('Q'), ...Array(k).fill('A'), ...Array(j).fill('J')]);
  }

  function start(room) {
    const n = room.players.length;
    if (n < 2 || n > 6) fail('Liar’s Deck needs 2–6 players');
    const ids = room.players.map((p) => p.id);
    const g = {
      id: E.helpers.newId(), type: 'liars', order: ids, n,
      names: Object.fromEntries(room.players.map((p) => [p.id, p.name])),
      alive: Object.fromEntries(ids.map((id) => [id, true])),
      guns: Object.fromEntries(ids.map((id) => [id, { pulls: 0, bullet: 1 + randInt(6) }])),
      round: 0, phase: 'play', hands: {}, table: null, turn: null, lastPlay: null, reveal: null, shot: null,
      log: [], winner: null, winReason: '',
    };
    log(g, `Liar’s Deck with ${n} players. Everyone’s revolver has 6 chambers and 1 bullet.`);
    newRound(g, ids[randInt(n)]);
    return g;
  }
  function newRound(g, starter) {
    g.round++;
    const alive = aliveIds(g);
    const deck = deckFor(alive.length);
    g.hands = {};
    for (const id of g.order) g.hands[id] = g.alive[id] ? deck.splice(0, 5) : [];
    g.table = ['K', 'Q', 'A'][randInt(3)];
    g.lastPlay = null; g.phase = 'play';
    g.turn = g.alive[starter] ? starter : nextFrom(g.order, starter, (id) => g.alive[id]);
    log(g, `🃏 Round ${g.round}: the table card is ${PLURAL[g.table]}. ${nm(g, g.turn)} starts.`);
  }
  const othersWithCards = (g, id) => aliveIds(g).filter((x) => x !== id && g.hands[x].length > 0);
  function mustCall(g, id) { return !!g.lastPlay && (g.hands[id].length === 0 || othersWithCards(g, id).length === 0); }
  function nextActor(g, from) {
    return nextFrom(g.order, from, (id) => g.alive[id] && id !== from && g.hands[id].length > 0)
      || nextFrom(g.order, from, (id) => g.alive[id] && id !== from); // nobody else holds cards: forced to call
  }

  function action(g, pid, a, room) {
    if (!g.order.includes(pid)) fail('You are watching this game');
    if (g.phase === 'over') fail('The game is over');
    if (!g.alive[pid]) fail('You’re out of the game');
    switch (a.type) {
      case 'play': {
        if (g.phase !== 'play' || g.turn !== pid) fail('It’s not your turn');
        if (mustCall(g, pid)) fail('Everyone else is out of cards, so you have to call Liar');
        const idx = [...new Set((a.cards || []).map(Number))];
        if (idx.length < 1 || idx.length > 3) fail('Play 1 to 3 cards');
        const hand = g.hands[pid];
        if (idx.some((i) => !Number.isInteger(i) || i < 0 || i >= hand.length)) fail('Pick cards from your hand');
        const cards = idx.map((i) => hand[i]);
        g.hands[pid] = hand.filter((_, i) => !idx.includes(i));
        g.lastPlay = { by: pid, cards };
        log(g, `${nm(g, pid)} plays ${cards.length} card${cards.length > 1 ? 's' : ''} as ${cards.length > 1 ? PLURAL[g.table] : 'a ' + RANK_NAME[g.table]}${g.hands[pid].length ? '' : ' (hand empty)'}.`);
        g.turn = nextActor(g, pid);
        return;
      }
      case 'call': return call(g, pid);
      case 'pull': {
        if (g.phase !== 'roulette' || g.turn !== pid) fail('It’s not your turn to pull');
        return pull(g, pid);
      }
    }
    fail('Unknown action');
  }
  function call(g, pid) {
    if (g.phase !== 'play' || g.turn !== pid) fail('It’s not your turn');
    if (!g.lastPlay || g.lastPlay.by === pid) fail('Nothing to call yet');
    const { by, cards } = g.lastPlay;
    const liar = cards.some((c) => c !== g.table && c !== 'J');
    const loser = liar ? by : pid;
    g.reveal = { round: g.round, by, caller: pid, cards, table: g.table, liar, loser };
    log(g, `🗣️ ${nm(g, pid)} calls ${nm(g, by)} a liar! The cards: ${cards.map((c) => RANK_NAME[c]).join(', ')}. ` +
      (liar ? `${nm(g, by)} was lying.` : `${nm(g, by)} told the truth.`));
    g.phase = 'roulette'; g.turn = loser; g.shot = null;
  }
  function pull(g, pid) {
    const gun = g.guns[pid];
    gun.pulls++;
    const dead = gun.pulls >= gun.bullet;
    g.shot = { round: g.round, who: pid, dead, pulls: gun.pulls };
    if (dead) { g.alive[pid] = false; log(g, `💥 BANG. ${nm(g, pid)} is out (pull ${gun.pulls} of 6).`); }
    else log(g, `🔫 Click. ${nm(g, pid)} survives (pull ${gun.pulls} of 6).`);
    const alive = aliveIds(g);
    if (alive.length === 1) {
      g.phase = 'over'; g.winner = alive[0]; g.turn = null;
      g.winReason = `${nm(g, alive[0])} is the last one standing.`;
      log(g, `🏁 ${g.winReason}`);
      return;
    }
    newRound(g, dead ? nextFrom(g.order, pid, (id) => g.alive[id]) : pid);
  }
  /* host: act for a player who walked away */
  function force(g) {
    const id = g.turn;
    if (g.phase === 'roulette') return pull(g, id);
    if (g.phase !== 'play') fail('Nothing to do');
    if (mustCall(g, id)) return call(g, id);
    log(g, `⏭️ The host played for ${nm(g, id)}.`);
    const hand = g.hands[id];
    const pickI = hand.findIndex((c) => c === g.table || c === 'J');
    return action(g, id, { type: 'play', cards: [pickI >= 0 ? pickI : 0] });
  }
  /* host removes a player who walked away */
  function remove(g, t) {
    g.left[t] = true; g.alive[t] = false; g.hands[t] = [];
    log(g, `🚪 ${nm(g, t)} left the game.`);
    const alive = aliveIds(g);
    if (alive.length === 1) {
      g.phase = 'over'; g.winner = alive[0]; g.turn = null;
      g.winReason = `${nm(g, alive[0])} is the last one standing.`;
      log(g, `🏁 ${g.winReason}`); return;
    }
    // if they were in the middle of things, deal a fresh round so nobody is stuck waiting on them
    if (g.turn === t || (g.phase === 'play' && g.lastPlay && g.lastPlay.by === t)) {
      log(g, 'The cards are dealt again.');
      newRound(g, nextFrom(g.order, t, (id) => g.alive[id]));
    }
  }
  function view(g, pid) {
    const inGame = g.order.includes(pid);
    return {
      id: g.id, type: 'liars', phase: g.phase, round: g.round, order: g.order, names: g.names, alive: g.alive,
      table: g.table, turn: g.turn, counts: Object.fromEntries(g.order.map((id) => [id, g.hands[id].length])),
      lastPlay: g.lastPlay ? { by: g.lastPlay.by, count: g.lastPlay.cards.length } : null,
      reveal: g.reveal, shot: g.shot, pulls: Object.fromEntries(g.order.map((id) => [id, g.guns[id].pulls])),
      winner: g.winner, winReason: g.winReason, log: g.log, left: g.left || {},
      me: inGame ? {
        hand: g.hands[pid], mustCall: g.phase === 'play' && g.turn === pid && mustCall(g, pid),
        canCall: g.phase === 'play' && g.turn === pid && !!g.lastPlay && g.lastPlay.by !== pid,
      } : null,
    };
  }
  E.register('liars', { name: 'Liar’s Deck', min: 2, max: 6, defaults: {}, start, action, view, force, remove });
  return { deckFor, RANK_NAME, PLURAL };
})(typeof Engine !== 'undefined' ? Engine : require('./engine.js'));
if (typeof module !== 'undefined') module.exports = LiarsDeck;
