/* Card games with play chips: Texas Hold'em and Teen Patti.
 * A "game" here is a table session: stacks carry over hand to hand until the host ends it. */
var CardGames = (function (E) {
  'use strict';
  const { fail, shuffle, randInt, log, nm } = E.helpers;

  /* ---------------- cards ---------------- */
  const RANKS = '23456789TJQKA';
  const newDeck = () => shuffle([...RANKS].flatMap((r) => [...'shdc'].map((s) => r + s)));
  const rv = (c) => RANKS.indexOf(c[0]) + 2;
  const RANK_WORD = { 14: 'Ace', 13: 'King', 12: 'Queen', 11: 'Jack', 10: 'Ten', 9: 'Nine', 8: 'Eight', 7: 'Seven', 6: 'Six', 5: 'Five', 4: 'Four', 3: 'Three', 2: 'Two' };
  const plural = (v) => (v === 6 ? 'Sixes' : RANK_WORD[v] + 's');
  const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
  const show = (c) => (c[0] === 'T' ? '10' : c[0]) + SUIT[c[1]];
  function cmp(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d; }
    return 0;
  }

  /* ---------------- Hold'em hand evaluation ---------------- */
  function eval5(cards) {
    const vals = cards.map(rv).sort((a, b) => b - a);
    const flush = cards.every((c) => c[1] === cards[0][1]);
    let straight = 0;
    if (new Set(vals).size === 5) {
      if (vals[0] - vals[4] === 4) straight = vals[0];
      else if (vals.join() === '14,5,4,3,2') straight = 5;
    }
    const counts = {};
    vals.forEach((v) => { counts[v] = (counts[v] || 0) + 1; });
    const groups = Object.entries(counts).map(([v, c]) => [c, +v]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
    const gv = groups.map((x) => x[1]);
    if (straight && flush) return [8, straight];
    if (groups[0][0] === 4) return [7, ...gv];
    if (groups[0][0] === 3 && groups[1][0] === 2) return [6, ...gv];
    if (flush) return [5, ...vals];
    if (straight) return [4, straight];
    if (groups[0][0] === 3) return [3, ...gv];
    if (groups[0][0] === 2 && groups[1][0] === 2) return [2, ...gv];
    if (groups[0][0] === 2) return [1, ...gv];
    return [0, ...vals];
  }
  function bestHand(cards) {
    let best = null, bestCards = null;
    const n = cards.length;
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) for (let e = d + 1; e < n; e++) {
      const five = [cards[a], cards[b], cards[c], cards[d], cards[e]];
      const s = eval5(five);
      if (!best || cmp(s, best) > 0) { best = s; bestCards = five; }
    }
    return { score: best, cards: bestCards, name: pokerName(best) };
  }
  function pokerName(s) {
    switch (s[0]) {
      case 8: return s[1] === 14 ? 'Royal flush' : `Straight flush, ${RANK_WORD[s[1]]} high`;
      case 7: return `Four ${plural(s[1])}`;
      case 6: return `Full house, ${plural(s[1])} over ${plural(s[2])}`;
      case 5: return `Flush, ${RANK_WORD[s[1]]} high`;
      case 4: return `Straight, ${RANK_WORD[s[1]]} high`;
      case 3: return `Three ${plural(s[1])}`;
      case 2: return `Two pair, ${plural(s[1])} and ${plural(s[2])}`;
      case 1: return `Pair of ${plural(s[1])}`;
      default: return `${RANK_WORD[s[1]]} high`;
    }
  }

  /* ---------------- Teen Patti hand evaluation ---------------- */
  function tpScore(cards) {
    const v = cards.map(rv).sort((a, b) => b - a);
    const flush = cards.every((c) => c[1] === cards[0][1]);
    let seq = 0;
    if (v[0] === 14 && v[1] === 3 && v[2] === 2) seq = 14;                   // A-2-3: second-best sequence
    else if (v[0] - v[1] === 1 && v[1] - v[2] === 1) seq = v[0] === 14 ? 15 : v[0]; // A-K-Q is the best
    if (v[0] === v[2]) return [6, v[0]];
    if (seq && flush) return [5, seq];
    if (seq) return [4, seq];
    if (flush) return [3, ...v];
    if (v[0] === v[1]) return [2, v[0], v[2]];
    if (v[1] === v[2]) return [2, v[1], v[0]];
    return [1, ...v];
  }
  function tpName(s) {
    const seqName = (q) => (q === 15 ? 'A-K-Q' : q === 14 ? 'A-2-3' : `${RANK_WORD[q]} high`);
    switch (s[0]) {
      case 6: return `Trail of ${plural(s[1])}`;
      case 5: return `Pure sequence, ${seqName(s[1])}`;
      case 4: return `Sequence, ${seqName(s[1])}`;
      case 3: return `Color, ${RANK_WORD[s[1]]} high`;
      case 2: return `Pair of ${plural(s[1])}`;
      default: return `${RANK_WORD[s[1]]} high`;
    }
  }

  /* ---------------- shared table helpers ---------------- */
  /* Split contributions into main/side pots and award each to the best eligible hand(s).
   * compare(a,b) > 0 means a beats b. oddOrder decides who gets odd chips. */
  function settlePots(contrib, contenders, compare, oddOrder) {
    const levels = [...new Set(Object.values(contrib).filter((v) => v > 0))].sort((a, b) => a - b);
    const won = {}, pots = [];
    let prev = 0;
    for (const L of levels) {
      let amount = 0;
      for (const id in contrib) amount += Math.max(0, Math.min(contrib[id], L) - prev);
      let elig = contenders.filter((id) => contrib[id] >= L);
      if (!elig.length) { const top = Math.max(...contenders.map((id) => contrib[id])); elig = contenders.filter((id) => contrib[id] === top); }
      prev = L;
      award(amount, elig, compare, oddOrder, won, pots);
    }
    return { won, pots };
  }
  function award(amount, elig, compare, oddOrder, won, pots) {
    if (!amount) return;
    let winners = [elig[0]];
    for (const id of elig.slice(1)) {
      const c = compare(id, winners[0]);
      if (c > 0) winners = [id]; else if (c === 0) winners.push(id);
    }
    winners.sort((a, b) => oddOrder.indexOf(a) - oddOrder.indexOf(b));
    const share = Math.floor(amount / winners.length);
    let rem = amount - share * winners.length;
    for (const w of winners) { won[w] = (won[w] || 0) + share + (rem > 0 ? 1 : 0); if (rem > 0) rem--; }
    const last = pots[pots.length - 1];
    if (last && last.winners.join() === winners.join()) last.amount += amount; // merge identical pots for display
    else pots.push({ amount, winners });
  }
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  function nextFrom(list, from, ok) { // next id after `from` in seat order that satisfies ok
    const i = list.indexOf(from);
    for (let k = 1; k <= list.length; k++) { const id = list[(i + k) % list.length]; if (ok(id)) return id; }
    return null;
  }
  function tableStart(room, type, min, max, s) {
    const n = room.players.length;
    if (n < min || n > max) fail(`${E.GAMES[type].name} needs ${min === max ? min : min + '–' + max} player${max === 1 ? '' : 's'}`);
    const ids = room.players.map((p) => p.id);
    return {
      id: E.helpers.newId(), type, order: ids, phase: 'between', handNo: 0, hand: null, lastResult: null,
      names: Object.fromEntries(room.players.map((p) => [p.id, p.name])),
      alive: Object.fromEntries(ids.map((id) => [id, true])), // kept for UI compatibility
      stacks: Object.fromEntries(ids.map((id) => [id, s.stack])),
      buyins: Object.fromEntries(ids.map((id) => [id, 1])),
      settings: { ...s }, dealer: ids[randInt(n)], log: [], winner: null,
    };
  }
  /* Actions shared by both card tables between hands. Returns true if handled. */
  function tableAction(g, pid, a, room, deal) {
    const seated = g.order.includes(pid);
    switch (a.type) {
      case 'deal':
        if (!seated) fail('Sit down first');
        if (g.phase === 'over') fail('The tournament is over');
        if (g.phase !== 'between') fail('A hand is already being played');
        deal(g); return true;
      case 'rebuy':
        if (!seated) fail('Sit down first');
        if (g.settings.mode === 'tournament') fail('No rebuys in a tournament');
        if (!g.settings.rebuy) fail('Rebuys are turned off');
        if (g.phase === 'hand' && g.hand.players.includes(pid)) fail('Wait until this hand is over');
        if (g.stacks[pid] >= g.settings.stack / 2) fail('You can rebuy when you’re under half a starting stack');
        g.stacks[pid] += g.settings.stack; g.buyins[pid]++;
        log(g, `💰 ${nm(g, pid)} rebought for ${g.settings.stack}.`); return true;
      case 'sitIn': {
        if (seated) fail('You’re already at the table');
        if (g.settings.mode === 'tournament') fail('This tournament has started. You can join the next one.');
        if (g.order.length >= 10) fail('The table is full');
        const p = room.players.find((x) => x.id === pid);
        g.order.push(pid); g.names[pid] = p.name; g.alive[pid] = true; if (g.left) delete g.left[pid];
        if (!(pid in g.stacks)) { g.stacks[pid] = g.settings.stack; g.buyins[pid] = 1; }
        log(g, `🪑 ${p.name} sat down with ${g.stacks[pid]}.`); return true;
      }
      case 'leaveTable': {
        const who = a.target || pid;
        if (who !== pid && room.hostId !== pid) fail('Only the host can do that');
        if (!g.order.includes(who)) fail('Not at the table');
        if (g.phase === 'hand' && g.hand.players.includes(who) && !isOut(g, who)) fail(g.type === 'blackjack' ? 'Wait until this round is over' : 'Fold first, or wait until the hand is over');
        g.order = g.order.filter((id) => id !== who);
        if (g.bets) { delete g.bets[who]; delete g.skips[who]; }
        if (g.dealer === who) g.dealer = g.order[0] || null;
        log(g, `🚪 ${nm(g, who)} left the table with ${g.stacks[who]}.`); return true;
      }
    }
    return false;
  }
  /* Host removes a player who walked away: fold/stand them out of the current hand, then they leave the table.
   * Cash game: they keep their chip count and can sit back down later. Tournament: they finish in the
   * lowest place still open and their chips leave the game. */
  function tableRemove(g, who) {
    const h = g.hand;
    if (g.phase === 'hand' && h && h.players.includes(who)) {
      if (g.type === 'poker' && !h.folded[who]) {
        h.folded[who] = true; log(g, `${nm(g, who)} folds (left the game).`);
        if (h.turn === who) pAdvance(g, who);
        else { const i = h.players.indexOf(h.turn); pAdvance(g, h.players[(i - 1 + h.players.length) % h.players.length]); } // keeps the turn where it is
      } else if (g.type === 'teenpatti' && !h.packed[who]) {
        const ss = h.sideshow;
        if (ss && (ss.from === who || ss.to === who)) { h.sideshow = null; log(g, '🙅 The side show is off.'); }
        h.packed[who] = true; log(g, `${nm(g, who)} packs (left the game).`);
        tAdvance(g, h.turn === who ? who : ss && ss.to === who ? ss.from : null);
      } else if (g.type === 'blackjack') {
        for (const x of h.hands[who]) x.done = true;
        log(g, `${nm(g, who)} stands (left the game).`);
        bjCheckDone(g);
      }
    }
    const tourney = g.settings.mode === 'tournament';
    if (tourney) {
      g.places = g.places || {};
      if (!g.places[who] && g.stacks[who] > 0) g.places[who] = g.order.filter((id) => g.stacks[id] > 0 && !g.places[id]).length;
    }
    g.order = g.order.filter((id) => id !== who);
    g.left = g.left || {}; g.left[who] = true;
    if (g.bets) { delete g.bets[who]; delete g.skips[who]; }
    if (g.dealer === who) g.dealer = g.order[0] || null;
    log(g, tourney ? `🚪 ${nm(g, who)} left the tournament (${ordinal(g.places[who] || 0)} place).` : `🚪 ${nm(g, who)} left the table with ${g.stacks[who]}.`);
    if (tourney && g.phase === 'between') {
      const alive = g.order.filter((id) => g.stacks[id] > 0);
      if (alive.length === 1) {
        g.places[alive[0]] = 1; g.winner = alive[0]; g.phase = 'over';
        g.winReason = `${nm(g, alive[0])} is the last player left in the tournament.`;
        log(g, `🏆 ${nm(g, alive[0])} wins the tournament!`);
      }
    }
    if (g.type === 'blackjack') bjMaybeStart(g);
  }
  const isOut = (g, id) => (g.type === 'poker' ? g.hand.folded[id] : g.type === 'teenpatti' ? g.hand.packed[id] : false);
  function tableView(g, pid) {
    return {
      id: g.id, type: g.type, phase: g.phase, order: g.order, names: g.names, alive: g.alive,
      stacks: g.stacks, buyins: g.buyins, settings: g.settings, dealer: g.dealer, handNo: g.handNo,
      lastResult: g.lastResult, log: g.log, seated: g.order.includes(pid),
      places: g.places || {}, winner: g.winner || null, winReason: g.winReason || '', left: g.left || {},
      board: Object.keys(g.stacks).map((id) => ({ id, stack: g.stacks[id], net: g.stacks[id] - g.buyins[id] * g.settings.stack, seated: g.order.includes(id) }))
        .sort((a, b) => b.net - a.net),
    };
  }
  function pickDealer(g, ok) {
    if (g.handNo === 0 && ok(g.dealer)) return g.dealer;
    return nextFrom(g.order, g.order.includes(g.dealer) ? g.dealer : g.order[g.order.length - 1], ok);
  }
  function put(h, g, id, amt) { // move chips from stack into the pot (h.contrib, h.bets if present)
    amt = Math.min(amt, g.stacks[id]);
    g.stacks[id] -= amt; h.contrib[id] = (h.contrib[id] || 0) + amt;
    if (h.bets) h.bets[id] = (h.bets[id] || 0) + amt;
    if (g.stacks[id] === 0) h.allIn[id] = true;
    return amt;
  }

  /* ======================= TEXAS HOLD'EM ======================= */
  const BLINDS = { '5/10': [5, 10], '10/20': [10, 20], '25/50': [25, 50], '50/100': [50, 100] };
  /* Tournament blinds rise every few hands: x1, x2, x3, x4, x6, x8, x12 … of the starting blinds. */
  const LEVEL_MULT = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256];
  function levelFor(g, handNo) {
    if (g.settings.mode !== 'tournament') return { level: 0, m: 1, nextIn: null };
    const N = g.settings.levelHands;
    const level = Math.floor(Math.max(0, handNo - 1) / N);
    const m = LEVEL_MULT[Math.min(level, LEVEL_MULT.length - 1)] * Math.pow(2, Math.max(0, level - LEVEL_MULT.length + 1));
    return { level, m, nextIn: N - ((Math.max(0, handNo - 1)) % N) };
  }
  function pBlindsFor(g, handNo) {
    const sb0 = BLINDS[g.settings.blinds][0], L = levelFor(g, handNo);
    return { level: L.level, sb: sb0 * L.m, bb: sb0 * L.m * 2, nextIn: L.nextIn };
  }
  function pDeal(g) {
    const ok = (id) => g.stacks[id] > 0;
    const players = g.order.filter(ok);
    if (players.length < 2) fail('Need at least 2 players with chips');
    g.dealer = pickDealer(g, ok);
    g.handNo++;
    const bl = pBlindsFor(g, g.handNo);
    const sbAmt = bl.sb, bbAmt = bl.bb;
    if (bl.level > (g.level || 0)) log(g, `⬆️ Blinds go up to ${sbAmt}/${bbAmt}.`);
    g.level = bl.level; g.blindsNow = [sbAmt, bbAmt];
    const ring = g.order.filter(ok);
    const sb = players.length === 2 ? g.dealer : nextFrom(ring, g.dealer, () => true);
    const bb = nextFrom(ring, sb, () => true);
    const deck = newDeck();
    const h = {
      players: ring, deck, hole: {}, board: [], street: 'preflop', bets: {}, contrib: {}, folded: {}, allIn: {},
      acted: {}, mayRaise: {}, currentBet: bbAmt, minRaise: bbAmt, bb: bbAmt, sb, bbId: bb, dealer: g.dealer, turn: null,
    };
    h.startStacks = Object.fromEntries(ring.map((id) => [id, g.stacks[id]]));
    for (const id of ring) { h.bets[id] = 0; h.contrib[id] = 0; h.mayRaise[id] = true; h.hole[id] = [deck.pop(), deck.pop()]; }
    put(h, g, sb, sbAmt); put(h, g, bb, bbAmt);
    g.hand = h; g.phase = 'hand'; g.lastResult = null;
    log(g, `🃏 Hand ${g.handNo}: ${nm(g, g.dealer)} deals. Blinds ${sbAmt}/${bbAmt}.`);
    pAdvance(g, bb);
  }
  function pLegal(g, id) {
    const h = g.hand;
    const toCall = Math.min(h.currentBet - h.bets[id], g.stacks[id]);
    const max = h.bets[id] + g.stacks[id];
    return {
      toCall, canCheck: h.bets[id] >= h.currentBet,
      canRaise: h.mayRaise[id] && max > h.currentBet,
      minTo: Math.min(h.currentBet + h.minRaise, max), maxTo: max, pot: sum(h.contrib), currentBet: h.currentBet, bet: h.bets[id],
    };
  }
  function pAction(g, pid, a, room) {
    if (tableAction(g, pid, a, room, pDeal)) return;
    const h = g.hand;
    if (a.type === 'forceFold') {
      if (room.hostId !== pid) fail('Only the host can do that');
      if (!h || !h.turn) fail('Nobody to fold');
      log(g, `⏭️ The host folded ${nm(g, h.turn)}.`);
      a = { type: 'fold' }; pid = h.turn;
    }
    if (!h || g.phase !== 'hand') fail('No hand is being played');
    if (h.turn !== pid) fail('It’s not your turn');
    const L = pLegal(g, pid);
    switch (a.type) {
      case 'fold': h.folded[pid] = true; log(g, `${nm(g, pid)} folds.`); break;
      case 'check': if (!L.canCheck) fail('You need to call or fold'); log(g, `${nm(g, pid)} checks.`); break;
      case 'call':
        if (L.canCheck) fail('Nothing to call, so check');
        put(h, g, pid, L.toCall);
        log(g, `${nm(g, pid)} calls ${L.toCall}${h.allIn[pid] ? ' and is all in' : ''}.`); break;
      case 'raise': case 'allin': {
        let to = a.type === 'allin' ? L.maxTo : Math.floor(Number(a.to));
        if (a.type === 'allin' && !L.canRaise) { // all-in that only calls
          if (L.canCheck) fail('Nothing to call'); put(h, g, pid, L.toCall); log(g, `${nm(g, pid)} calls ${L.toCall} and is all in.`); break;
        }
        if (!L.canRaise) fail('You can’t raise now');
        if (!Number.isFinite(to) || to > L.maxTo) fail('Not enough chips');
        if (to < L.minTo) fail(`Minimum raise is to ${L.minTo}`);
        const raiseBy = to - h.currentBet;
        const wasBet = h.currentBet === 0;
        put(h, g, pid, to - h.bets[pid]);
        const full = raiseBy >= h.minRaise;
        for (const o of h.players) {
          if (o === pid || h.folded[o] || h.allIn[o]) continue;
          if (!full && h.acted[o]) h.mayRaise[o] = false; // short all-in doesn't reopen raising
          else if (full) h.mayRaise[o] = true;
          h.acted[o] = false;
        }
        if (full) h.minRaise = raiseBy;
        h.currentBet = to;
        log(g, `${nm(g, pid)} ${wasBet ? 'bets' : 'raises to'} ${to}${h.allIn[pid] ? ' (all in)' : ''}.`);
        break;
      }
      default: fail('Unknown action');
    }
    h.acted[pid] = true;
    pAdvance(g, pid);
  }
  /* Move the action on from `from`, or close the betting round. */
  function pAdvance(g, from) {
    const h = g.hand;
    const live = h.players.filter((id) => !h.folded[id]);
    if (live.length === 1) return pFinish(g, live[0]);
    const canAct = live.filter((id) => !h.allIn[id]);
    const pending = canAct.filter((id) => !h.acted[id] || h.bets[id] < h.currentBet);
    if (pending.length === 0) return pNextStreet(g);
    // a lone player with chips who has matched the bet has nobody left to bet against
    if (canAct.length === 1 && h.bets[canAct[0]] >= h.currentBet) return pNextStreet(g);
    h.turn = nextFrom(h.players, from, (id) => pending.includes(id));
  }
  function pNextStreet(g) {
    const h = g.hand;
    if (h.street === 'river') return pFinish(g, null);
    h.deck.pop(); // burn
    const n = h.street === 'preflop' ? 3 : 1;
    for (let i = 0; i < n; i++) h.board.push(h.deck.pop());
    h.street = { preflop: 'flop', flop: 'turn', turn: 'river' }[h.street];
    log(g, `${h.street[0].toUpperCase() + h.street.slice(1)}: ${h.board.map(show).join(' ')}`);
    for (const id of h.players) { h.bets[id] = 0; h.acted[id] = false; h.mayRaise[id] = true; }
    h.currentBet = 0; h.minRaise = h.bb;
    const live = h.players.filter((id) => !h.folded[id]);
    const canAct = live.filter((id) => !h.allIn[id]);
    if (canAct.length <= 1) return pNextStreet(g); // everyone's all in: run out the board
    h.turn = nextFrom(h.players, h.dealer, (id) => canAct.includes(id));
  }
  function pFinish(g, foldWinner) {
    const h = g.hand;
    const pot = sum(h.contrib);
    const res = { handNo: g.handNo, board: h.board.slice(), pot, byFold: !!foldWinner, shown: {}, pots: [], won: {} };
    if (foldWinner) {
      g.stacks[foldWinner] += pot; res.won[foldWinner] = pot;
      res.pots = [{ amount: pot, winners: [foldWinner] }];
      log(g, `🏆 ${nm(g, foldWinner)} wins ${pot}. Everyone else folded.`);
    } else {
      const live = h.players.filter((id) => !h.folded[id]);
      const best = {};
      for (const id of live) { best[id] = bestHand(h.hole[id].concat(h.board)); res.shown[id] = { cards: h.hole[id], name: best[id].name, best: best[id].cards }; }
      const oddOrder = h.players.slice(h.players.indexOf(h.dealer) + 1).concat(h.players.slice(0, h.players.indexOf(h.dealer) + 1));
      const { won, pots } = settlePots(h.contrib, live, (a, b) => cmp(best[a].score, best[b].score), oddOrder);
      for (const id in won) g.stacks[id] += won[id];
      res.won = won; res.pots = pots.map((p) => ({ amount: p.amount, winners: p.winners }));
      for (const p of pots) log(g, `🏆 ${p.winners.map((w) => nm(g, w)).join(' and ')} win${p.winners.length > 1 ? ' a split' : 's'} ${p.amount} with ${best[p.winners[0]].name}.`);
    }
    g.lastResult = res; g.hand = null; g.phase = 'between';
    if (g.settings.mode === 'tournament') return tablePlaces(g, h.startStacks);
    for (const id of g.order) if (g.stacks[id] === 0) log(g, `${nm(g, id)} is out of chips${g.settings.rebuy ? ' and can rebuy' : ''}.`);
  }
  /* Tournament: busted players get finishing places; last one with chips wins. */
  function tablePlaces(g, startStacks) {
    g.places = g.places || {};
    const alive = g.order.filter((id) => g.stacks[id] > 0);
    // players who bust in the same hand: the one who started the hand with more chips finishes higher
    const busted = g.order.filter((id) => g.stacks[id] === 0 && !g.places[id]).sort((a, b) => (startStacks[a] || 0) - (startStacks[b] || 0));
    busted.forEach((id, i) => {
      g.places[id] = alive.length + busted.length - i;
      log(g, `💀 ${nm(g, id)} is out in ${ordinal(g.places[id])} place.`);
    });
    if (alive.length === 1) {
      g.places[alive[0]] = 1; g.winner = alive[0]; g.phase = 'over';
      g.winReason = `${nm(g, alive[0])} won every chip at the table after ${g.handNo} hands.`;
      log(g, `🏆 ${nm(g, alive[0])} wins the tournament!`);
    }
  }
  const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');
  /* Live pots while a hand is played: one pot, plus a side pot for every all-in amount. */
  function potBreakdown(h) {
    const live = h.players.filter((id) => !h.folded[id]);
    const total = sum(h.contrib);
    const levels = [...new Set(live.filter((id) => h.allIn[id]).map((id) => h.contrib[id]))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0, counted = 0;
    for (const L of levels) {
      let amount = 0;
      for (const id in h.contrib) amount += Math.max(0, Math.min(h.contrib[id], L) - prev);
      const eligible = live.filter((id) => h.contrib[id] >= L);
      if (amount) pots.push({ amount, eligible });
      counted += amount; prev = L;
    }
    const rest = total - counted;
    const restElig = live.filter((id) => h.contrib[id] > prev);
    if (rest > 0) { if (restElig.length || !pots.length) pots.push({ amount: rest, eligible: restElig.length ? restElig : live }); else pots[pots.length - 1].amount += rest; }
    const merged = [];
    for (const p of pots) { const last = merged[merged.length - 1]; if (last && last.eligible.join() === p.eligible.join()) last.amount += p.amount; else merged.push({ ...p }); }
    return merged;
  }
  function pView(g, pid) {
    const v = tableView(g, pid), h = g.hand;
    if (h) {
      v.hand = {
        players: h.players, board: h.board, street: h.street, bets: h.bets, folded: h.folded, allIn: h.allIn,
        pot: sum(h.contrib), currentBet: h.currentBet, turn: h.turn, dealer: h.dealer, sb: h.sb, bb: h.bbId,
        pots: potBreakdown(h),
      };
    }
    const bl = pBlindsFor(g, g.phase === 'between' ? g.handNo + 1 : g.handNo);
    v.blinds = { sb: bl.sb, bb: bl.bb, level: bl.level + 1, nextIn: g.phase === 'between' && bl.nextIn ? bl.nextIn : bl.nextIn && bl.nextIn - 1, mode: g.settings.mode, current: g.blindsNow || [bl.sb, bl.bb] };
    v.stakes = { mode: g.settings.mode, level: v.blinds.level, nextIn: v.blinds.nextIn, word: 'blinds', next: `${bl.sb}/${bl.bb}` };
    v.me = v.seated ? {
      hole: h && h.hole[pid] ? h.hole[pid] : null,
      inHand: !!(h && h.players.includes(pid) && !h.folded[pid]),
      legal: h && h.turn === pid ? pLegal(g, pid) : null,
      best: h && h.hole[pid] && h.board.length ? bestHand(h.hole[pid].concat(h.board)).name : null,
    } : null;
    return v;
  }
  E.register('poker', {
    remove: tableRemove,
    name: 'Texas Hold’em', min: 2, max: 10,
    defaults: { mode: 'tournament', stack: 1000, blinds: '10/20', levelHands: 8, rebuy: true, hints: true },
    options: { mode: ['tournament', 'cash'], stack: [500, 1000, 2000, 5000], blinds: Object.keys(BLINDS), levelHands: [5, 8, 10, 15], rebuy: [true, false], hints: [true, false] },
    start(room) {
      const g = tableStart(room, 'poker', 2, 10, room.settings.poker);
      g.places = {}; g.level = 0;
      log(g, g.settings.mode === 'tournament'
        ? `Texas Hold’em tournament: ${g.settings.stack} chips each, blinds start at ${g.settings.blinds} and go up every ${g.settings.levelHands} hands. Last one with chips wins.`
        : `Texas Hold’em cash game: ${g.settings.stack} chips each, blinds ${g.settings.blinds}.`);
      pDeal(g); return g;
    },
    action: pAction, view: pView,
  });

  /* ======================= TEEN PATTI ======================= */
  const tBootFor = (g, handNo) => g.settings.boot * levelFor(g, handNo).m;
  function tDeal(g) {
    const tourney = g.settings.mode === 'tournament';
    const boot = tBootFor(g, g.handNo + 1);
    const ok = (id) => (tourney ? g.stacks[id] > 0 : g.stacks[id] >= boot); // tournament: a short stack goes all in for the boot
    const players = g.order.filter(ok);
    if (players.length < 2) fail(tourney ? 'Need at least 2 players with chips' : `Need at least 2 players with ${boot}+ chips for the boot`);
    g.dealer = pickDealer(g, ok);
    g.handNo++;
    const L = levelFor(g, g.handNo);
    if (L.level > (g.level || 0)) log(g, `⬆️ The boot goes up to ${boot}.`);
    g.level = L.level; g.bootNow = boot;
    const deck = newDeck();
    const h = { players, cards: {}, seen: {}, packed: {}, allIn: {}, contrib: {}, stake: boot, turn: null, sideshow: null, reveals: {}, dealer: g.dealer, seg: [0], allInSeg: {},
      startStacks: Object.fromEntries(players.map((id) => [id, g.stacks[id]])) };
    for (const id of players) { h.cards[id] = [deck.pop(), deck.pop(), deck.pop()]; tPut(h, g, id, boot); }
    g.hand = h; g.phase = 'hand'; g.lastResult = null;
    log(g, `🃏 Hand ${g.handNo}: ${nm(g, g.dealer)} deals. Boot ${boot} each, pot ${sum(h.contrib)}.`);
    h.turn = nextFrom(players, g.dealer, (id) => !h.allIn[id]);
    tAdvance(g, null);
  }
  /* Teen Patti pots: the winner takes everything, except chips bet after someone went all in,
   * which form a side pot that player can't win. */
  function tPut(h, g, id, amt) {
    const paid = put(h, g, id, amt);
    h.seg[h.seg.length - 1] += paid;
    if (h.allIn[id] && h.allInSeg[id] === undefined) { h.allInSeg[id] = h.seg.length - 1; h.seg.push(0); }
    return paid;
  }
  const potLimit = (g) => (g.settings.potLimit ? g.settings.potLimit * (g.bootNow || g.settings.boot) : Infinity);
  function tLegal(g, id) {
    const h = g.hand, seen = !!h.seen[id];
    const live = h.players.filter((x) => !h.packed[x]);
    const bet = (seen ? 2 : 1) * h.stake;
    const prev = nextFrom(h.players.slice().reverse(), id, (x) => !h.packed[x] && !h.allIn[x] && x !== id);
    return {
      seen, bet, raise: bet * 2, stack: g.stacks[id],
      canBet: true, canRaise: g.stacks[id] >= bet * 2,
      canShow: live.filter((x) => !h.allIn[x]).length === 2, showCost: bet,
      sideshowWith: seen && live.length >= 3 && prev && h.seen[prev] ? prev : null, sideshowCost: bet,
      pot: sum(h.contrib), stake: h.stake,
    };
  }
  function tAction(g, pid, a, room) {
    if (tableAction(g, pid, a, room, tDeal)) return;
    const h = g.hand;
    if (!h || g.phase !== 'hand') fail('No hand is being played');
    if (a.type === 'forceFold') {
      if (room.hostId !== pid) fail('Only the host can do that');
      if (h.sideshow) { log(g, `⏭️ The host declined the side show for ${nm(g, h.sideshow.to)}.`); return tSideshowEnd(g, false); }
      log(g, `⏭️ The host packed ${nm(g, h.turn)}.`);
      a = { type: 'pack' }; pid = h.turn;
    }
    if (a.type === 'see') {
      if (!h.players.includes(pid) || h.packed[pid]) fail('You’re not in this hand');
      if (h.seen[pid]) return;
      h.seen[pid] = true; log(g, `👀 ${nm(g, pid)} looked at their cards.`); return;
    }
    if (a.type === 'sideshowReply') {
      if (!h.sideshow || h.sideshow.to !== pid) fail('No side show request for you');
      return tSideshowEnd(g, !!a.accept);
    }
    if (h.sideshow) fail('Waiting for a side show answer');
    if (h.turn !== pid) fail('It’s not your turn');
    const L = tLegal(g, pid);
    const word = L.seen ? 'chaal' : 'blind';
    switch (a.type) {
      case 'pack': h.packed[pid] = true; log(g, `${nm(g, pid)} packs.`); break;
      case 'bet': {
        const raise = !!a.raise;
        if (raise && !L.canRaise) fail('Not enough chips to raise');
        const amt = tPut(h, g, pid, raise ? L.raise : L.bet);
        if (raise) h.stake *= 2;
        log(g, `${nm(g, pid)} ${raise ? `raises (${word})` : `plays ${word}`}: ${amt}${h.allIn[pid] ? ', all in' : ''}.`);
        break;
      }
      case 'show': {
        if (!L.canShow) fail('Show is only possible when two players are still betting');
        const amt = tPut(h, g, pid, L.showCost);
        log(g, `${nm(g, pid)} pays ${amt} and asks for a show.`);
        return tShowdown(g, pid, 'show');
      }
      case 'sideshow': {
        if (!L.sideshowWith) fail('Side show isn’t possible right now');
        if (g.stacks[pid] < L.sideshowCost) fail('Not enough chips');
        tPut(h, g, pid, L.sideshowCost);
        h.sideshow = { from: pid, to: L.sideshowWith };
        log(g, `🤝 ${nm(g, pid)} pays ${L.sideshowCost} and asks ${nm(g, L.sideshowWith)} for a side show.`);
        return;
      }
      default: fail('Unknown action');
    }
    tAdvance(g, pid);
  }
  function tSideshowEnd(g, accept) {
    const h = g.hand, { from, to } = h.sideshow;
    h.sideshow = null;
    if (accept) {
      const c = cmp(tpScore(h.cards[from]), tpScore(h.cards[to]));
      const loser = c > 0 ? to : from; // tie goes against whoever asked
      (h.reveals[from] = h.reveals[from] || []).push({ who: to, cards: h.cards[to] });
      (h.reveals[to] = h.reveals[to] || []).push({ who: from, cards: h.cards[from] });
      h.packed[loser] = true;
      log(g, `🤝 ${nm(g, to)} accepted. They compared cards privately and ${nm(g, loser)} packs.`);
    } else log(g, `🙅 ${nm(g, to)} refused the side show.`);
    tAdvance(g, from);
  }
  function tAdvance(g, actor) {
    const h = g.hand;
    const live = h.players.filter((id) => !h.packed[id]);
    if (live.length === 1) return tFinish(g, live[0]);
    if (sum(h.contrib) >= potLimit(g)) { log(g, `📈 The pot reached the limit of ${potLimit(g)}. Everyone shows.`); return tShowdown(g, null, 'limit'); }
    const active = live.filter((id) => !h.allIn[id]);
    if (active.length <= 1) return tShowdown(g, null, 'allin');
    if (actor) h.turn = nextFrom(h.players, actor, (id) => active.includes(id));
    else if (!active.includes(h.turn)) h.turn = nextFrom(h.players, h.turn, (id) => active.includes(id));
  }
  function tShowdown(g, requester, why) {
    const h = g.hand;
    const live = h.players.filter((id) => !h.packed[id]);
    const score = Object.fromEntries(live.map((id) => [id, tpScore(h.cards[id])]));
    const compare = (a, b) => cmp(score[a], score[b]) || (a === requester ? -1 : b === requester ? 1 : 0);
    const oddOrder = h.players.slice(h.players.indexOf(h.dealer) + 1).concat(h.players.slice(0, h.players.indexOf(h.dealer) + 1));
    const won = {}, pots = [];
    h.seg.forEach((amount, i) => {
      let elig = live.filter((id) => h.allInSeg[id] === undefined || h.allInSeg[id] >= i);
      if (!elig.length) elig = live;
      award(amount, elig, compare, oddOrder, won, pots);
    });
    for (const id in won) g.stacks[id] += won[id];
    const shown = Object.fromEntries(live.map((id) => [id, { cards: h.cards[id], name: tpName(score[id]) }]));
    for (const p of pots) log(g, `🏆 ${p.winners.map((w) => nm(g, w)).join(' and ')} win${p.winners.length > 1 ? ' a split' : 's'} ${p.amount} with ${shown[p.winners[0]].name}.`);
    g.lastResult = { handNo: g.handNo, pot: sum(h.contrib), byFold: false, why, requester, shown, won, pots: pots.map((p) => ({ amount: p.amount, winners: p.winners })) };
    tClose(g);
  }
  function tFinish(g, winner) {
    const h = g.hand, pot = sum(h.contrib);
    g.stacks[winner] += pot;
    log(g, `🏆 ${nm(g, winner)} wins ${pot}. Everyone else packed.`);
    g.lastResult = { handNo: g.handNo, pot, byFold: true, shown: {}, won: { [winner]: pot }, pots: [{ amount: pot, winners: [winner] }] };
    tClose(g);
  }
  function tClose(g) {
    const h = g.hand;
    g.hand = null; g.phase = 'between';
    if (g.settings.mode === 'tournament') return tablePlaces(g, h.startStacks);
    for (const id of g.order) if (g.stacks[id] < g.settings.boot) log(g, `${nm(g, id)} can’t cover the boot${g.settings.rebuy ? ' and can rebuy' : ''}.`);
  }
  function tView(g, pid) {
    const v = tableView(g, pid), h = g.hand;
    if (h) {
      v.hand = {
        players: h.players, seen: h.seen, packed: h.packed, allIn: h.allIn, contrib: h.contrib, pot: sum(h.contrib),
        stake: h.stake, turn: h.sideshow ? null : h.turn, sideshow: h.sideshow, dealer: h.dealer, potLimit: potLimit(g) === Infinity ? 0 : potLimit(g),
        boot: g.bootNow,
      };
    }
    const Ln = levelFor(g, g.phase === 'between' ? g.handNo + 1 : g.handNo);
    v.stakes = { mode: g.settings.mode, level: Ln.level + 1, nextIn: g.phase === 'between' ? Ln.nextIn : Ln.nextIn && Ln.nextIn - 1,
      word: 'boot', next: String(tBootFor(g, g.handNo + 1)), current: g.bootNow || g.settings.boot };
    const inHand = !!(h && h.players.includes(pid));
    const mine = inHand && h.seen[pid] ? h.cards[pid] : null;
    v.me = v.seated ? {
      inHand, packed: inHand && !!h.packed[pid], seen: inHand && !!h.seen[pid],
      cards: mine, handName: mine ? tpName(tpScore(mine)) : null,
      reveals: inHand ? (h.reveals[pid] || []).map((r) => ({ who: r.who, cards: r.cards, name: tpName(tpScore(r.cards)) })) : [],
      legal: h && !h.sideshow && h.turn === pid ? tLegal(g, pid) : null,
      sideshowFrom: h && h.sideshow && h.sideshow.to === pid ? h.sideshow.from : null,
    } : null;
    return v;
  }
  E.register('teenpatti', {
    remove: tableRemove,
    name: 'Teen Patti', min: 2, max: 10,
    defaults: { mode: 'tournament', stack: 1000, boot: 10, levelHands: 8, potLimit: 100, rebuy: true, hints: true },
    options: { mode: ['tournament', 'cash'], stack: [500, 1000, 2000, 5000], boot: [5, 10, 20, 50], levelHands: [5, 8, 10, 15], potLimit: [0, 50, 100, 200, 500], rebuy: [true, false], hints: [true, false] },
    start(room) {
      const g = tableStart(room, 'teenpatti', 2, 10, room.settings.teenpatti);
      g.places = {}; g.level = 0;
      log(g, g.settings.mode === 'tournament'
        ? `Teen Patti tournament: ${g.settings.stack} chips each, the boot starts at ${g.settings.boot} and goes up every ${g.settings.levelHands} hands. Last one with chips wins.`
        : `Teen Patti: ${g.settings.stack} chips each, boot ${g.settings.boot}${g.settings.potLimit ? `, pot limit ${g.settings.potLimit * g.settings.boot}` : ''}.`);
      tDeal(g); return g;
    },
    action: tAction, view: tView,
  });

  /* ======================= BLACKJACK ======================= */
  /* Everyone plays their own hands against an automatic dealer at the same time. */
  const bjCardVal = (c) => (c[0] === 'A' ? 1 : 'TJQK'.includes(c[0]) ? 10 : Number(c[0]));
  function bjTotal(cards) {
    let t = 0, aces = 0;
    for (const c of cards) { t += bjCardVal(c); if (c[0] === 'A') aces++; }
    const soft = aces > 0 && t + 10 <= 21;
    return { total: soft ? t + 10 : t, soft };
  }
  const isNatural = (cards) => cards.length === 2 && bjTotal(cards).total === 21;
  function bjShoe(g) {
    const decks = g.settings.decks;
    g.shoe = shuffle(Array.from({ length: decks }, () => [...RANKS].flatMap((r) => [...'shdc'].map((x) => r + x))).flat());
    g.shoeSize = g.shoe.length;
    log(g, `🔀 Fresh shoe: ${decks} deck${decks > 1 ? 's' : ''} shuffled.`);
  }
  const draw = (g) => { if (!g.shoe.length) bjShoe(g); return g.shoe.pop(); };
  function bjStart(room) {
    const g = tableStart(room, 'blackjack', 1, 7, room.settings.blackjack);
    Object.assign(g, { bets: {}, skips: {}, lastBets: {}, shoe: [], shoeSize: 0 });
    bjShoe(g);
    log(g, `Blackjack: ${g.settings.stack} chips each, minimum bet ${g.settings.minBet}, dealer ${g.settings.h17 ? 'hits' : 'stands on'} soft 17. Place your bets!`);
    return g;
  }
  const bjMax = (g) => g.settings.minBet * 50;
  const canBet = (g, id) => g.stacks[id] >= g.settings.minBet;
  function bjMaybeStart(g) {
    if (g.phase !== 'between') return;
    const able = g.order.filter((id) => canBet(g, id));
    if (Object.keys(g.bets).length && able.every((id) => id in g.bets || g.skips[id])) bjDeal(g);
  }
  function bjDeal(g) {
    const players = g.order.filter((id) => g.bets[id]);
    if (!players.length) fail('Nobody has placed a bet yet');
    if (g.shoe.length < g.shoeSize * 0.25) bjShoe(g);
    g.handNo++;
    const h = { players, dealer: [], hidden: true, hands: {} };
    for (const id of players) {
      const bet = g.bets[id];
      g.stacks[id] -= bet; g.lastBets[id] = bet;
      h.hands[id] = [{ cards: [], bet, done: false, doubled: false, split: false }];
    }
    for (let k = 0; k < 2; k++) { for (const id of players) h.hands[id][0].cards.push(draw(g)); h.dealer.push(draw(g)); }
    g.hand = h; g.phase = 'hand'; g.bets = {}; g.skips = {}; g.lastResult = null;
    log(g, `🃏 Round ${g.handNo}: dealer shows ${show(h.dealer[0])}.`);
    for (const id of players) { const hd = h.hands[id][0]; if (isNatural(hd.cards)) { hd.done = true; log(g, `✨ ${nm(g, id)} has blackjack!`); } }
    // dealer peeks with an ace or ten showing
    if (bjCardVal(h.dealer[0]) >= 10 || h.dealer[0][0] === 'A') {
      if (isNatural(h.dealer)) { log(g, '😬 Dealer has blackjack.'); return bjSettle(g); }
    }
    bjCheckDone(g);
  }
  function bjLegal(g, id, i) {
    const hd = g.hand.hands[id] && g.hand.hands[id][i];
    if (!hd || hd.done) return null;
    const two = hd.cards.length === 2;
    const nHands = g.hand.hands[id].length;
    return {
      index: i, canHit: true, canStand: true,
      canDouble: two && g.stacks[id] >= hd.bet,
      canSplit: two && bjCardVal(hd.cards[0]) === bjCardVal(hd.cards[1]) && nHands < 4 && g.stacks[id] >= hd.bet && !(hd.split && hd.cards[0][0] === 'A'),
    };
  }
  function bjAction(g, pid, a, room) {
    if (['bet', 'unbet', 'skip'].includes(a.type)) {
      if (!g.order.includes(pid)) fail('Sit down first');
      if (g.phase !== 'between') fail('Wait for the next round');
      if (a.type === 'bet') {
        const amt = Math.floor(Number(a.amount));
        if (!Number.isFinite(amt) || amt < g.settings.minBet) fail(`Minimum bet is ${g.settings.minBet}`);
        if (amt > bjMax(g)) fail(`Maximum bet is ${bjMax(g)}`);
        if (amt > g.stacks[pid]) fail('Not enough chips');
        g.bets[pid] = amt; delete g.skips[pid];
      } else if (a.type === 'unbet') { delete g.bets[pid]; delete g.skips[pid]; }
      else { delete g.bets[pid]; g.skips[pid] = true; }
      return bjMaybeStart(g);
    }
    if (a.type === 'forceStand') {
      if (room.hostId !== pid) fail('Only the host can do that');
      if (g.phase !== 'hand') fail('No round is being played');
      for (const id of g.hand.players) for (const hd of g.hand.hands[id]) if (!hd.done) hd.done = true;
      log(g, '⏭️ The host stood for everyone still deciding.');
      return bjCheckDone(g);
    }
    if (tableAction(g, pid, a, room, bjDeal)) return bjMaybeStart(g);
    const h = g.hand;
    if (!h || g.phase !== 'hand') fail('No round is being played');
    if (!h.players.includes(pid)) fail('You’re not in this round');
    const hands = h.hands[pid];
    const i = a.hand == null ? hands.findIndex((x) => !x.done) : Number(a.hand);
    const L = bjLegal(g, pid, i);
    if (!L) fail('That hand is finished');
    const hd = hands[i];
    const label = hands.length > 1 ? ` (hand ${i + 1})` : '';
    switch (a.type) {
      case 'hit': {
        const c = draw(g); hd.cards.push(c);
        const t = bjTotal(hd.cards).total;
        if (t > 21) { hd.done = true; log(g, `${nm(g, pid)}${label} hits ${show(c)} and busts with ${t}.`); }
        else if (t === 21) hd.done = true;
        break;
      }
      case 'stand': hd.done = true; break;
      case 'double': {
        if (!L.canDouble) fail('You can only double on your first two cards, with enough chips');
        g.stacks[pid] -= hd.bet; hd.bet *= 2; hd.doubled = true;
        const c = draw(g); hd.cards.push(c); hd.done = true;
        log(g, `${nm(g, pid)}${label} doubles to ${hd.bet} and draws ${show(c)} (${bjTotal(hd.cards).total}).`);
        break;
      }
      case 'split': {
        if (!L.canSplit) fail('You can only split two cards of the same value, with enough chips');
        g.stacks[pid] -= hd.bet;
        const second = { cards: [hd.cards.pop()], bet: hd.bet, done: false, doubled: false, split: true };
        hd.split = true;
        hd.cards.push(draw(g)); second.cards.push(draw(g));
        hands.splice(i + 1, 0, second);
        const aces = hd.cards[0][0] === 'A';
        for (const x of [hd, second]) if (aces || bjTotal(x.cards).total === 21) x.done = true; // split aces get one card each
        log(g, `✂️ ${nm(g, pid)} splits ${show(second.cards[0])}s.`);
        break;
      }
      default: fail('Unknown action');
    }
    bjCheckDone(g);
  }
  function bjCheckDone(g) {
    const h = g.hand;
    if (h.players.every((id) => h.hands[id].every((x) => x.done))) bjDealerPlay(g);
  }
  function bjDealerPlay(g) {
    const h = g.hand;
    h.hidden = false;
    const live = h.players.some((id) => h.hands[id].some((x) => bjTotal(x.cards).total <= 21 && !(isNatural(x.cards) && !x.split)));
    if (live) {
      for (;;) {
        const { total, soft } = bjTotal(h.dealer);
        if (total > 17 || (total === 17 && !(soft && g.settings.h17))) break;
        h.dealer.push(draw(g));
      }
    }
    const t = bjTotal(h.dealer).total;
    log(g, `Dealer reveals ${h.dealer.map(show).join(' ')}: ${t > 21 ? `bust with ${t}` : t}.`);
    bjSettle(g);
  }
  function bjSettle(g) {
    const h = g.hand;
    h.hidden = false;
    const d = bjTotal(h.dealer).total, dNat = isNatural(h.dealer);
    const res = { handNo: g.handNo, dealer: h.dealer.slice(), dealerTotal: d, dealerNatural: dNat, players: {}, net: {} };
    for (const id of h.players) {
      let staked = 0, back = 0;
      res.players[id] = h.hands[id].map((x) => {
        const t = bjTotal(x.cards).total, nat = isNatural(x.cards) && !x.split;
        let pay, out;
        if (t > 21) { pay = 0; out = 'Bust'; }
        else if (dNat) { pay = nat ? x.bet : 0; out = nat ? 'Push' : 'Lose'; }
        else if (nat) { pay = x.bet + Math.floor(x.bet * 1.5); out = 'Blackjack'; }
        else if (d > 21 || t > d) { pay = x.bet * 2; out = 'Win'; }
        else if (t === d) { pay = x.bet; out = 'Push'; }
        else { pay = 0; out = 'Lose'; }
        staked += x.bet; back += pay;
        return { cards: x.cards, total: t, bet: x.bet, result: out, payout: pay };
      });
      g.stacks[id] += back;
      res.net[id] = back - staked;
    }
    const parts = h.players.map((id) => `${nm(g, id)} ${res.net[id] > 0 ? '+' : ''}${res.net[id]}`);
    log(g, `💰 Round ${g.handNo}: ${parts.join(', ')}.`);
    g.lastResult = res; g.hand = null; g.phase = 'between';
    for (const id of g.order) if (!canBet(g, id)) log(g, `${nm(g, id)} can’t cover the minimum bet${g.settings.rebuy ? ' and can rebuy' : ''}.`);
  }
  function bjView(g, pid) {
    const v = tableView(g, pid), h = g.hand;
    v.bets = g.bets; v.skips = g.skips; v.maxBet = bjMax(g); v.shoeLeft = g.shoe.length;
    v.waitingBets = g.phase === 'between' ? g.order.filter((id) => canBet(g, id) && !(id in g.bets) && !g.skips[id]) : [];
    if (h) {
      const dealer = h.hidden ? [h.dealer[0], null] : h.dealer;
      v.hand = {
        players: h.players, dealer, dealerTotal: h.hidden ? bjTotal([h.dealer[0]]).total : bjTotal(h.dealer).total,
        hands: Object.fromEntries(h.players.map((id) => [id, h.hands[id].map((x) => ({ ...x, ...bjTotal(x.cards), natural: isNatural(x.cards) && !x.split }))])),
        deciding: h.players.filter((id) => h.hands[id].some((x) => !x.done)),
      };
    }
    v.me = v.seated ? {
      lastBet: g.lastBets[pid] || 0, bet: g.bets[pid] || 0, skipped: !!g.skips[pid],
      legal: h && h.hands[pid] ? h.hands[pid].map((_, i) => bjLegal(g, pid, i)) : null,
    } : null;
    return v;
  }
  E.register('blackjack', {
    remove: tableRemove,
    name: 'Blackjack', min: 1, max: 7,
    defaults: { stack: 1000, minBet: 10, decks: 6, h17: false, rebuy: true },
    options: { stack: [500, 1000, 2000, 5000], minBet: [5, 10, 25, 50, 100], decks: [1, 2, 4, 6, 8], h17: [false, true], rebuy: [true, false] },
    start: bjStart, action: bjAction, view: bjView,
  });

  /* ======================= HAND-STRENGTH HELPERS (for new players) =======================
   * Run on each player's own phone using only what that player can see: their cards, the
   * shared board and how many opponents are still in. Estimates by dealing out random
   * opponent hands thousands of times (Monte Carlo). */
  const FULL_DECK = [...RANKS].flatMap((r) => [...'shdc'].map((x) => r + x));
  function score7(cards) {
    let best = null; const n = cards.length;
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) for (let e = d + 1; e < n; e++) {
      const s = eval5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
      if (!best || cmp(s, best) > 0) best = s;
    }
    return best;
  }
  function sampler(exclude) {
    const deck = FULL_DECK.filter((c) => !exclude.includes(c));
    return (k) => { // k distinct random cards (partial Fisher–Yates on a reused array)
      for (let i = 0; i < k; i++) { const j = i + Math.floor(Math.random() * (deck.length - i)); const t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
      return deck.slice(0, k);
    };
  }
  /* Chance to win (ties count as a share) against `opp` random opponent hands. */
  function pokerEquity(hole, board, opp, iters) {
    opp = Math.max(1, opp);
    iters = iters || Math.max(400, Math.min(2000, Math.round(7000 / (opp + 1))));
    const draw = sampler(hole.concat(board));
    const need = 5 - board.length;
    let won = 0;
    for (let i = 0; i < iters; i++) {
      const cards = draw(need + 2 * opp);
      const b = board.concat(cards.slice(0, need));
      const mine = score7(hole.concat(b));
      let beaten = false, ties = 0;
      for (let o = 0; o < opp && !beaten; o++) {
        const c = cmp(score7([cards[need + 2 * o], cards[need + 2 * o + 1]].concat(b)), mine);
        if (c > 0) beaten = true; else if (c === 0) ties++;
      }
      if (!beaten) won += 1 / (ties + 1);
    }
    return won / iters;
  }
  /* Draws still to come on the flop/turn: unseen cards that would complete a flush or straight. */
  function hasStraight(cards) {
    const v = new Set(cards.map(rv)); if (v.has(14)) v.add(1);
    for (let hi = 14; hi >= 5; hi--) { let ok = true; for (let k = 0; k < 5; k++) if (!v.has(hi - k)) { ok = false; break; } if (ok) return true; }
    return false;
  }
  function pokerDraws(hole, board) {
    if (board.length < 3 || board.length > 4) return [];
    const all = hole.concat(board);
    const made = score7(all)[0];
    const unseen = FULL_DECK.filter((c) => !all.includes(c));
    const out = [];
    if (made < 5) {
      for (const suit of 'shdc') {
        if (all.filter((c) => c[1] === suit).length === 4 && hole.some((c) => c[1] === suit)) {
          out.push({ kind: 'Flush draw', outs: unseen.filter((c) => c[1] === suit).length });
        }
      }
    }
    if (made < 4 && !hasStraight(all)) {
      const ranks = [...RANKS].filter((r) => { const c = r + 'x'; return hasStraight(all.concat(c)) && !hasStraight(board.concat(c)); });
      const outs = unseen.filter((c) => ranks.includes(c[0])).length;
      if (ranks.length) out.push({ kind: ranks.length >= 2 ? 'Open-ended straight draw' : 'Inside straight draw', outs });
    }
    return out;
  }
  /* Teen Patti: share of all 22,100 possible hands that yours beats (ties count half). */
  let TP_ALL = null;
  function tpPercentile(cards) {
    if (!TP_ALL) {
      TP_ALL = [];
      for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) for (let c = b + 1; c < 52; c++) TP_ALL.push(tpScore([FULL_DECK[a], FULL_DECK[b], FULL_DECK[c]]));
    }
    const me = tpScore(cards);
    let below = 0, same = 0;
    for (const s of TP_ALL) { const c = cmp(me, s); if (c > 0) below++; else if (c === 0) same++; }
    return (below + (same - 1) / 2) / (TP_ALL.length - 1);
  }
  function tpEquity(cards, opp, iters) {
    opp = Math.max(1, opp); iters = iters || 4000;
    const draw = sampler(cards);
    const mine = tpScore(cards);
    let won = 0;
    for (let i = 0; i < iters; i++) {
      const d = draw(3 * opp);
      let beaten = false, ties = 0;
      for (let o = 0; o < opp && !beaten; o++) {
        const c = cmp(tpScore(d.slice(3 * o, 3 * o + 3)), mine);
        if (c > 0) beaten = true; else if (c === 0) ties++;
      }
      if (!beaten) won += 1 / (ties + 1);
    }
    return won / iters;
  }

  return { bestHand, eval5, score7, tpScore, tpName, settlePots, cmp, show, bjTotal, pokerEquity, pokerDraws, tpPercentile, tpEquity };
})(typeof Engine !== 'undefined' ? Engine : require('./engine.js'));
if (typeof module !== 'undefined') module.exports = CardGames;
