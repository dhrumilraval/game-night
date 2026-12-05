// Hand-strength helpers must match well-known poker / teen patti odds.
const E = require('../src/engine.js');
const C = require('../src/cards.js');
const assert = require('assert');
const near = (got, want, tol, what) => { assert(Math.abs(got - want) <= tol, `${what}: got ${(got * 100).toFixed(1)}%, expected ~${(want * 100).toFixed(1)}%`); };
const sc = (s) => s.split(' ');
const t0 = Date.now();

// Hold'em preflop equities vs 1 random hand (well-known values)
near(C.pokerEquity(sc('As Ah'), [], 1, 20000), 0.852, 0.012, 'AA vs 1');
near(C.pokerEquity(sc('7c 2d'), [], 1, 20000), 0.346, 0.012, '72o vs 1');
near(C.pokerEquity(sc('Ks Qs'), [], 1, 20000), 0.634, 0.012, 'KQs vs 1');
near(C.pokerEquity(sc('As Ah'), [], 4, 6000), 0.558, 0.02, 'AA vs 4');
// made nuts on the river = 100%; board plays for everyone = tie
near(C.pokerEquity(sc('As Ks'), sc('Qs Js Ts 2d 3c'), 3, 2000), 1, 0.0001, 'royal flush');
near(C.pokerEquity(sc('2c 3d'), sc('As Ks Qs Js Ts'), 1, 3000), 0.5, 0.0001, 'board royal = split');

// Draws
assert.deepStrictEqual(C.pokerDraws(sc('Ah 9h'), sc('Kh 4h 2c')).map((d) => [d.kind, d.outs]), [['Flush draw', 9]]);
assert.deepStrictEqual(C.pokerDraws(sc('9c 8d'), sc('7h 6s 2c')).map((d) => [d.kind, d.outs]), [['Open-ended straight draw', 8]]);
assert.deepStrictEqual(C.pokerDraws(sc('9c 8d'), sc('6h 5s Kc')).map((d) => [d.kind, d.outs]), [['Inside straight draw', 4]]);
assert.deepStrictEqual(C.pokerDraws(sc('2c 3d'), sc('9h Ts Jc Qd')), [], 'board-only straight draw is not yours');
assert.deepStrictEqual(C.pokerDraws(sc('Ah Kh'), sc('Qh Jh Th')), [], 'already a royal flush: no draws');
assert.deepStrictEqual(C.pokerDraws(sc('Ah Kh'), []), [], 'no draws preflop');

// Teen Patti
near(C.tpPercentile(sc('As Ad Ac')), 1, 0.0001, 'trail of aces is the best hand');
near(C.tpPercentile(sc('2c 3d 5h')), 0, 0.002, '5-3-2 offsuit is the worst (ties with its 59 other suit combos)');
const pct = ['5c 3d 2h', 'Ac Kd 9h', '7h 7d 2c', 'Kh 9h 4h', '4c 3d 2h', 'Qs Js Ts', '2s 2d 2h'].map((h) => C.tpPercentile(sc(h)));
for (let i = 1; i < pct.length; i++) assert(pct[i] > pct[i - 1], 'percentile rises with hand rank');
near(C.tpPercentile(sc('7h 7d 2c')), 0.79, 0.04, 'low pair ~ 79th percentile');
near(C.tpEquity(sc('As Ad Ac'), 3, 4000), 1, 0.001, 'trail of aces always wins');
near(C.tpEquity(sc('Ah Kd 9c'), 1, 20000), C.tpPercentile(sc('Ah Kd 9c')), 0.03, 'heads-up equity ≈ percentile');

// speed: one estimate for a 6-player hand must be quick enough for a phone
let t = Date.now(); C.pokerEquity(sc('Jd Th'), sc('9s 8c 2h'), 5); const p6 = Date.now() - t;
t = Date.now(); C.pokerEquity(sc('Jd Th'), [], 9); const p10 = Date.now() - t;
t = Date.now(); C.tpEquity(sc('Jd Th 4s'), 6); const tp6 = Date.now() - t;
console.log(`Strength tests passed in ${Date.now() - t0} ms. Timing (this machine): Hold'em 6p ${p6} ms, 10p ${p10} ms, Teen Patti 7p ${tp6} ms`);
