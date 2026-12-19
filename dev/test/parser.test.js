// Run: node test/parser.test.js
const assert = require('assert');
const { parseSignal, buildOrders, parseAliases, parseAction } = require('../../lib/parser.js');

const opts = { defaultSymbol: 'XAUUSDT', aliases: parseAliases('GOLD=XAUUSDT\nXAUUSD=XAUUSDT') };
let passed = 0;
function t(name, fn) { fn(); passed++; console.log('ok -', name); }

t('sell signal from the example', () => {
  const s = parseSignal('Sell: 3714 - 3718\nSL: 3725\nTP1: 3707\nTP2: 3690', opts);
  assert.ok(s.ok, s.error);
  assert.strictEqual(s.side, 'sell');
  assert.strictEqual(s.entryLow, 3714);
  assert.strictEqual(s.entryHigh, 3718);
  assert.strictEqual(s.sl, 3725);
  assert.deepStrictEqual(s.tps, [3707, 3690]);
  assert.strictEqual(s.symbol, 'XAUUSDT');
});

t('buy signal', () => {
  const s = parseSignal('Buy: 3714 - 3718\nSL: 3705\nTP1: 3725\nTP2: 3740', opts);
  assert.ok(s.ok, s.error);
  assert.strictEqual(s.side, 'buy');
});

t('"Sell or Buy" template: side inferred from TP/SL', () => {
  const s = parseSignal('Sell or Buy: 3714 - 3718\nSL: 3725\nTP1: 3707\nTP2: 3690', opts);
  assert.ok(s.ok, s.error);
  assert.strictEqual(s.side, 'sell');
});

t('emojis, symbol, fancy text, short range', () => {
  const s = parseSignal('🔥 XAUUSD 𝗦𝗘𝗟𝗟 NOW 3714-18 🔥\n❌ SL : 3725\n✅ TP 1️⃣ : 3707\n✅ TP 2️⃣ : 3690', opts);
  assert.ok(s.ok, s.error);
  assert.strictEqual(s.side, 'sell');
  assert.strictEqual(s.entryHigh, 3718);
  assert.deepStrictEqual(s.tps, [3707, 3690]);
});

t('conflicting side is rejected', () => {
  const s = parseSignal('Buy: 3714 - 3718\nSL: 3725\nTP1: 3707', opts);
  assert.ok(!s.ok);
});

t('TP hit message is not a signal', () => {
  const s = parseSignal('TP1 hit ✅ +70 pips', opts);
  assert.ok(!s.ok);
  assert.ok(!s.looksLikeSignal);
});

t('BTC symbol', () => {
  const s = parseSignal('LONG BTC/USDT\nEntry: 98000 - 98500\nSL: 96500\nTP: 100000, 102000', opts);
  assert.ok(s.ok, s.error);
  assert.strictEqual(s.symbol, 'BTCUSDT');
  assert.deepStrictEqual(s.tps, [100000, 102000]);
});

t('build orders: limit_best, tp1', () => {
  const s = parseSignal('Sell: 3714 - 3718\nSL: 3725\nTP1: 3707\nTP2: 3690', opts);
  const o = buildOrders(s, { size: '10', leverage: 20, entryMode: 'limit_best', tpMode: 'tp1', priceDecimals: 2, sizeDecimals: 2 });
  assert.deepStrictEqual(o, [{ symbol: 'XAUUSDT', side: 'sell', type: 'limit', price: '3718', sizeMode: 'amount', size: '10', tp: '3707', sl: '3725', leverage: 20, offset: 0 }]);
});

t('Gold Snipers signal uses the third listed TP in tp3 mode', () => {
  const s = parseSignal('XAUUSD BUY\nENTRY 3703-01\nSL 3691\nTP 3708\nTP 3713\nTP 3718\nTP 3738', opts);
  assert.ok(s.ok, s.error);
  const settings = { size: '10', entryMode: 'limit_best', leverage: 20, priceDecimals: 2 };
  assert.deepStrictEqual(buildOrders(s, { ...settings, tpMode: 'tp3' }).map(order => order.tp), ['3718']);
  assert.deepStrictEqual(buildOrders(s, settings).map(order => order.tp), ['3708']);
});

t('XAUHQ signal with abbreviated entry and optional target uses TP3', () => {
  const s = parseSignal('🏛️ XAUHQ | XAU SIGNAL 🟡\nDIRECTION: 📉 SELL NOW\nENTRY: 3787/95\nSTOP LOSS: 3805🛡️\nTAKE PROFIT:\nTP1 → 3774\nTP2 → 3760\nTP3 → 3745\nTP4 →3730/12 (Optional)\nRISK: 0.50% - 1% Max', opts);
  assert.ok(s.ok, s.error);
  assert.deepStrictEqual([s.entryLow, s.entryHigh], [3787, 3795]);
  const orders = buildOrders(s, { size: '10', entryMode: 'limit_best', tpMode: 'tp3', priceDecimals: 2 });
  assert.deepStrictEqual(orders.map(order => order.tp), ['3745']);
});

t('size "none": orders carry no size (Cwallet keeps its own)', () => {
  const s = parseSignal('Sell: 3714 - 3718\nSL: 3725\nTP1: 3707\nTP2: 3690', opts);
  const o = buildOrders(s, { sizeMode: 'none', size: '', leverage: 20, entryMode: 'limit_best', tpMode: 'split', priceDecimals: 2 });
  assert.strictEqual(o.length, 2);
  assert.ok(o.every(x => x.sizeMode === 'none' && x.size === null));
});

t('price offset +4 is added to entry, SL and every TP', () => {
  const s = parseSignal('Sell: 3714 - 3718\nSL: 3725\nTP1: 3707\nTP2: 3690', opts);
  const o = buildOrders(s, { size: '10', priceOffset: 4, entryMode: 'limit_best', tpMode: 'split', priceDecimals: 2, sizeDecimals: 2 });
  assert.deepStrictEqual(o.map(x => [x.price, x.sl, x.tp]), [['3722', '3729', '3711'], ['3722', '3729', '3694']]);
  const m = buildOrders(s, { size: '10', priceOffset: -2.5, entryMode: 'market', tpMode: 'tp1', priceDecimals: 2 });
  assert.deepStrictEqual([m[0].price, m[0].sl, m[0].tp], [null, '3722.5', '3704.5']);
});

t('build orders: size in percent', () => {
  const s = parseSignal('Sell: 3714 - 3718\nSL: 3725\nTP1: 3707\nTP2: 3690', opts);
  const o = buildOrders(s, { sizeMode: 'percent', size: '10', leverage: 20, entryMode: 'limit_best', tpMode: 'tp1', priceDecimals: 2 });
  assert.strictEqual(o[0].sizeMode, 'percent');
  assert.strictEqual(o[0].size, '10');
});

t('build orders: percent split keeps equal share of the original balance', () => {
  const s = parseSignal('Sell: 3714 - 3718\nSL: 3725\nTP1: 3707\nTP2: 3690', opts);
  const o = buildOrders(s, { sizeMode: 'percent', size: '50', leverage: 20, entryMode: 'limit_best', tpMode: 'split', priceDecimals: 2 });
  // 25% of 100, then 33.33% of the remaining 75 (= 25 of the original)
  assert.deepStrictEqual(o.map(x => x.size), ['25', '33.33']);
  assert.throws(() => buildOrders(s, { sizeMode: 'percent', size: '150', tpMode: 'tp1' }));
});

t('build orders: split + mid', () => {
  const s = parseSignal('Sell: 3714 - 3717\nSL: 3725\nTP1: 3707\nTP2: 3690', opts);
  const o = buildOrders(s, { size: '1', leverage: 50, entryMode: 'limit_mid', tpMode: 'split', priceDecimals: 2, sizeDecimals: 2 });
  assert.strictEqual(o.length, 2);
  assert.strictEqual(o[0].price, '3715.5');
  assert.strictEqual(o[0].size, '0.5');
  assert.strictEqual(o[1].tp, '3690');
});

t('zone entry: wait for the price in the zone, LIMIT messages stay limit', () => {
  const st = { tpMode: 'tp1', sizeMode: 'percent', size: '100', priceDecimals: 2, priceOffset: 4 }; // window 1 pt wide, 0.5 inside the edge (defaults)
  const z = buildOrders(parseSignal('🔔 New Signal: Gold/XAUUSD\n\n🔷 Buy: 3708.5 - 3705.5\n🔴 SL: 3698\n✔️ TP1: 3715\n✔️ TP2: 3730', opts), { ...st, entryMode: 'zone' })[0];
  assert.strictEqual(z.type, 'market');
  assert.deepStrictEqual(z.zone, { low: 3710, high: 3711, gap: 0, zoneLow: 3709.5, zoneHigh: 3712.5 }); // BUY: low side
  assert.strictEqual(z.sl, '3702'); assert.strictEqual(z.tp, '3719');
  const one = buildOrders(parseSignal('XAUUSD SELL 3689.94\n\nSL:  3699.94  \nTP:  3669.94  \n🔥VIP Trade - Fast', opts), { ...st })[0]; // default mode = zone
  assert.deepStrictEqual(one.zone, { low: 3693.44, high: 3694.44, gap: 0, zoneLow: 3693.94, zoneHigh: 3693.94 }); // one price: ± half the width
  const sz = buildOrders(parseSignal('Sell: 3714 - 3718\nSL: 3725\nTP1: 3707', opts), { ...st, entryMode: 'zone' })[0].zone;
  assert.deepStrictEqual([sz.low, sz.high], [3720.5, 3721.5]); // SELL 3718 – 3722: high side
  const wide = buildOrders(parseSignal('Buy: 3705.5 - 3708.5\nSL: 3698\nTP1: 3715', opts), { ...st, entryMode: 'zone', zoneWidth: 2, zoneInset: 0 })[0].zone;
  assert.deepStrictEqual([wide.low, wide.high], [3709.5, 3711.5]);
  const lim = parseSignal('XAUUSD BUY LIMIT 3700\nSL: 3690\nTP: 3720', opts);
  assert.strictEqual(lim.limit, true);
  const lo = buildOrders(lim, { ...st, entryMode: 'zone' })[0];
  assert.strictEqual(lo.type, 'limit'); assert.strictEqual(lo.price, '3704'); assert.strictEqual(lo.zone, undefined);
  assert.strictEqual(buildOrders(lim, { ...st, entryMode: 'market' })[0].type, 'limit');
  const mk = buildOrders(parseSignal('XAUUSD SELL 3689.94\nSL: 3699.94\nTP: 3669.94', opts), { ...st, entryMode: 'market' })[0];
  assert.strictEqual(mk.type, 'market'); assert.strictEqual(mk.zone, undefined);
  assert.strictEqual(parseSignal('Sell: 3714 - 3718\nSL: 3725\nTP1: 3707', opts).limit, false);
});

t('close messages from the Tania channel', () => {
  const lab = (x, o) => (parseAction(x, o) || {}).label || null;
  assert.strictEqual(lab('XAUUSD: CLOSE HALF FOR 51+ PIPS PROFIT ✅✅  \nMOVE STOP LOSS TO ENTRY'), 'Close 50% + Move SL to entry');
  assert.strictEqual(lab('XAUUSD CLOSE PARTIAL 107+ PIPS PROFIT ✅✅✅', { partialPercent: 30 }), 'Close 30%');
  assert.strictEqual(lab('XAUUSD close all now'), 'Close all');
  assert.strictEqual(lab('Gold: close 30% and set SL to breakeven'), 'Close 30% + Move SL to entry');
  // not instructions
  assert.strictEqual(lab('✅ Gold – TP1 hit\n🔥 Up to 143+ pips profit\n👉 Hold'), null);
  assert.strictEqual(lab('Gold closed at 3705, stop loss at entry hit'), null);
  assert.strictEqual(lab('🔔 New Signal: Gold/XAUUSD 🔷 Buy: 3693 - 3690 🔴 SL: 3680 TP1: 3700'), null);
});

t('close messages: one rule per message type', () => {
  const rule = (x, o) => { const a = parseAction(x, o); return a ? a.actions.map(z => z.rule + ':' + (z.kind === 'close' ? z.percent : 'sl')).join(' ') : null; };
  assert.strictEqual(rule('XAUUSD: CLOSE HALF FOR 53+ PIPS PROFIT ✅\nMOVE STOP LOSS TO ENTRY'), 'Half:50 SlEntry:sl');
  assert.strictEqual(rule('XAUUSD CLOSE PARTIAL 107+ PIPS PROFIT', { pctPartial: 40 }), 'Partial:40');
  assert.strictEqual(rule('XAUUSD CLOSE PARTIAL 106+ PIPS PROFIT'), 'Partial:50');
  assert.strictEqual(rule('XAUUSD CLOSE PARTIAL 106+ PIPS PROFIT', { pctPartial: 30 }), 'Partial:30');
  assert.strictEqual(rule('XAUUSD RUNNING WITH 161+ PIPS PROFIT ✅  \nSMALL LOT HOLDERS CAN CLOSE FULLY FOR PROFITS 🔥💯'), 'SmallLot:100');
  assert.strictEqual(rule('close 30% now'), 'Partial:30');
  const combined = 'XAUUSD CLOSE HALF FOR 56+ PIPS PROFIT ✅✅ MOVE STOP LOSS TO ENTRY';
  assert.strictEqual(rule(combined), 'Half:50 SlEntry:sl');
  assert.strictEqual(rule(combined, { pctHalf: 35 }), 'Half:35 SlEntry:sl');
  assert.strictEqual(rule('CLOSE ALL'), 'CloseAll:100');
  assert.strictEqual(rule('CLOSE TOTAL AMOUNT'), 'CloseAll:100');
  assert.strictEqual(rule('CLOSE 100%'), 'CloseAll:100');
  assert.strictEqual(rule("Let's fully close Gold for a 45+ pips profit"), 'CloseAll:100');
  assert.strictEqual(rule('XAUUSD RUNNING WITH 156+ PIPS PROFIT ✅\nSMALL LOT HOLDERS CAN FULLY CLOSE FOR PROFIT'), 'SmallLot:100');
  assert.strictEqual(rule('📈 Gold – 33+ pips profit running\n💰 Book some profits', { pctBook: 30 }), 'Book:30');
  assert.strictEqual(rule('📈 Gold – 65+ pips profit running'), 'Running:sl');
  assert.strictEqual(rule('🔥 Gold – 154+ pips profit running', { runningDo: 'close', pctRunning: 25 }), 'Running:25');
  assert.strictEqual(rule('✅ Gold – TP1 hit\n🔥 Up to 143+ pips profit\n👉 Hold'), null);
});

console.log(`\n${passed} tests passed`);
