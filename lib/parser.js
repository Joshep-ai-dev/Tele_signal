// Signal parser + order builder. Works in the service worker, extension pages and Node (for tests).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TSParser = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const NUM = '(?<![A-Za-z\\d.])(\\d+(?:\\.\\d+)?)';
  const SIDE_WORDS = { buy: 'buy', long: 'buy', sell: 'sell', short: 'sell' };

  function normalize(text) {
    return String(text || '')
      .normalize('NFKC')                              // fancy unicode (𝗕𝗨𝗬, fullwidth digits) -> ASCII
      .replace(/[️⃣‍]/g, '')           // emoji variation selectors / keycaps (1️⃣ -> 1)
      .replace(/[‐-―−﹘﹣－]/g, '-')
      .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')         // thousands separator 3,714 -> 3714
      .replace(/\r/g, '');
  }

  function num(s) { return s == null ? null : parseFloat(s); }

  // "3714-18" -> 3718
  function expandShort(lo, loStr, hiStr) {
    let hi = num(hiStr);
    const loInt = loStr.split('.')[0];
    const hiInt = hiStr.split('.')[0];
    if (hi < lo && hiInt.length < loInt.length) {
      hi = num(loInt.slice(0, loInt.length - hiInt.length) + hiStr);
    }
    return hi;
  }

  function matchRange(str) {
    const re = new RegExp(NUM + '(?:\\s*(?:-|~|to|/)\\s*' + NUM + ')?', 'i');
    const m = str.match(re);
    if (!m) return null;
    const a = num(m[1]);
    const b = m[2] ? expandShort(a, m[1], m[2]) : a;
    return { first: a, low: Math.min(a, b), high: Math.max(a, b) };
  }

  function parseAliases(text) {
    const map = {};
    String(text || '').split(/[\n,;]+/).forEach(line => {
      const [k, v] = line.split('=').map(s => (s || '').trim().toUpperCase().replace(/[\s/]/g, ''));
      if (k && v) map[k] = v;
    });
    return map;
  }

  function detectSymbol(text, aliases, defaultSymbol) {
    const upper = text.toUpperCase();
    const keys = Object.keys(aliases).sort((a, b) => b.length - a.length);
    for (const k of keys) {
      if (new RegExp('(?<![A-Z])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Z])').test(upper.replace(/\//g, ''))) {
        return aliases[k];
      }
    }
    const m = upper.match(/\b([A-Z]{2,10})\/?(USDT|USDC|USD)\b/);
    if (m) {
      const sym = m[1] + m[2];
      return aliases[sym] || sym;
    }
    return (defaultSymbol || '').toUpperCase();
  }

  /**
   * Parse a Telegram signal like:
   *   Sell: 3714 - 3718
   *   SL: 3725
   *   TP1: 3707
   *   TP2: 3690
   */
  function parseSignal(rawText, opts) {
    opts = opts || {};
    const text = normalize(rawText);
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const res = { ok: false, raw: String(rawText || ''), side: null, symbol: null, entryLow: null, entryHigh: null, entryFirst: null, sl: null, tps: [], looksLikeSignal: false, error: null };

    // --- side ---
    let sideWord = null, sideLine = -1, ambiguous = false, sideIdx = 0;
    for (let i = 0; i < lines.length; i++) {
      const found = [...lines[i].matchAll(/(?<![A-Za-z])(buy|sell|long|short)(?![A-Za-z])/gi)];
      if (found.length) {
        const sides = new Set(found.map(f => SIDE_WORDS[f[1].toLowerCase()]));
        if (sides.size > 1) ambiguous = true; else sideWord = SIDE_WORDS[found[0][1].toLowerCase()];
        sideLine = i;
        sideIdx = found[found.length - 1].index + found[found.length - 1][0].length;
        break;
      }
    }

    // --- SL ---
    const slM = text.match(new RegExp('(?<![A-Za-z])(?:sl|s/l|stop\\s*-?\\s*loss|stoploss)(?![A-Za-z])[^\\d\\n]{0,15}' + NUM, 'i'));
    if (slM) res.sl = num(slM[1]);

    // --- TPs ---
    const tpRe = new RegExp('(?<![A-Za-z])(?:tp|t/p|take\\s*-?\\s*profit|targets?)\\s*(\\d{1,2})?(?!\\d)(?![A-Za-z])[^\\d\\n]{0,15}' + NUM + '((?:\\s*[,|/]\\s*\\d+(?:\\.\\d+)?)*)', 'gi');
    for (const m of text.matchAll(tpRe)) {
      res.tps.push(num(m[2]));
      for (const [, separator, target] of m[3].matchAll(/([,|/])\s*(\d+(?:\.\d+)?)/g)) {
        res.tps.push(separator === '/' ? expandShort(num(m[2]), m[2], target) : num(target));
      }
    }

    res.looksLikeSignal = (sideWord !== null || ambiguous) && (res.sl !== null || res.tps.length > 0);
    // "BUY LIMIT 3700", "Sell limit @ ...", "limit order": place it as a limit order, do not wait for the price
    res.limit = /\b(?:buy|sell|long|short)\s*[-_ ]?\s*limit\b|\blimit\s+(?:buy|sell|long|short|order|entry)\b/i.test(text);

    // --- entry ---
    const entryM = text.match(new RegExp('(?:(?<![A-Za-z])(?:entry(?:\\s*(?:zone|price|point))?|enter)(?![A-Za-z])|@)[^\\d\\n]{0,12}' + NUM + '(?:\\s*(?:-|~|to|/)\\s*' + NUM + ')?', 'i'));
    let range = null;
    if (entryM) {
      range = matchRange(entryM[0].slice(entryM[0].search(/\d/)));
    } else if (sideLine >= 0) {
      range = matchRange(lines[sideLine].slice(sideIdx));
      // number may be on the next line ("BUY GOLD\n3714 - 3718")
      for (let j = sideLine + 1; !range && j < Math.min(lines.length, sideLine + 3); j++) {
        if (/(?<![A-Za-z])(sl|s\/l|stop|tp|t\/p|take|target)/i.test(lines[j])) break;
        range = matchRange(lines[j]);
      }
    }
    if (range) { res.entryLow = range.low; res.entryHigh = range.high; res.entryFirst = range.first; }

    res.symbol = detectSymbol(text, opts.aliases || {}, opts.defaultSymbol);

    // --- validate ---
    if (res.sl === null) return fail(res, 'No SL found');
    if (!res.tps.length) return fail(res, 'No TP found');

    const inferred = res.tps[0] < res.sl ? 'sell' : res.tps[0] > res.sl ? 'buy' : null;
    if (!inferred) return fail(res, 'TP equals SL');
    if (sideWord && sideWord !== inferred) return fail(res, `Signal says ${sideWord.toUpperCase()} but TP/SL look like a ${inferred.toUpperCase()}`);
    if (!sideWord && !ambiguous && sideLine < 0 && !opts.allowNoSide) return fail(res, 'No Buy/Sell word found');
    res.side = inferred;

    const all = [res.sl, ...res.tps, res.entryLow, res.entryHigh].filter(v => v !== null);
    const ref = res.entryLow !== null ? (res.entryLow + res.entryHigh) / 2 : res.sl;
    if (all.some(v => Math.abs(v - ref) / ref > 0.5)) return fail(res, 'Prices are too far apart (pips instead of prices?)');

    for (const tp of res.tps) {
      if (res.side === 'sell' && tp >= res.sl) return fail(res, `TP ${tp} must be below SL for a SELL`);
      if (res.side === 'buy' && tp <= res.sl) return fail(res, `TP ${tp} must be above SL for a BUY`);
    }
    if (res.entryLow !== null) {
      if (res.side === 'sell' && !(res.sl > res.entryHigh && res.tps[0] < res.entryLow)) return fail(res, 'For SELL: SL must be above entry and TP below entry');
      if (res.side === 'buy' && !(res.sl < res.entryLow && res.tps[0] > res.entryHigh)) return fail(res, 'For BUY: SL must be below entry and TP above entry');
    }

    res.ok = true;
    res.hash = [res.symbol, res.side, res.entryLow, res.entryHigh, res.sl, res.tps.join(',')].join('|');
    return res;
  }

  function fail(res, msg) { res.ok = false; res.error = msg; return res; }

  function fmt(n, dec) {
    if (n === null || n === undefined) return null;
    return String(Number(Number(n).toFixed(dec)));
  }

  function floorTo(n, dec) {
    const f = Math.pow(10, dec);
    return Math.floor(n * f + 1e-9) / f;
  }

  /** Turn a parsed signal + settings into one or more orders. */
  function buildOrders(sig, s) {
    const pDec = Number(s.priceDecimals ?? 2);
    const sDec = Number(s.sizeDecimals ?? 2);
    const off = Number(s.priceOffset) || 0;   // Cwallet price = signal price + offset
    const shift = v => (v === null || v === undefined ? v : v + off);
    let type = 'limit', price = null, zone = null;

    if (sig.entryLow === null || (s.entryMode === 'market' && !sig.limit)) {
      type = 'market';
    } else if ((s.entryMode || 'zone') === 'zone' && !sig.limit) {
      // wait until the price is in a small entry window inside the zone, then a market order.
      // BUY 3709.5 – 3712.5 (width 1, inset 0.5) -> 3710 – 3711; one price 3693.94 -> 3693.44 – 3694.44
      type = 'market';
      const lo = shift(Math.min(sig.entryLow, sig.entryHigh)), hi = shift(Math.max(sig.entryLow, sig.entryHigh));
      const w = Math.max(0.1, Number(s.zoneWidth ?? 1)), inset = Math.max(0, Number(s.zoneInset ?? 0.5));
      let a, b;
      if (hi - lo <= 2 * inset) { const m = (lo + hi) / 2; a = m - w / 2; b = m + w / 2; }
      else if (sig.side === 'buy') { a = lo + inset; b = Math.min(hi - inset, a + w); }
      else { b = hi - inset; a = Math.max(lo + inset, b - w); }
      const r = v => +fmt(v, pDec);
      zone = { low: r(a), high: r(b), gap: 0, zoneLow: r(lo), zoneHigh: r(hi) };
    } else {
      const lo = sig.entryLow, hi = sig.entryHigh;
      if (s.entryMode === 'limit_mid') price = (lo + hi) / 2;
      else if (s.entryMode === 'limit_worst') price = sig.side === 'sell' ? lo : hi;
      else price = sig.side === 'sell' ? hi : lo; // limit_best: sell high, buy low
    }

    let tps;
    switch (s.tpMode) {
      case 'tp2': tps = [sig.tps[1] ?? sig.tps[sig.tps.length - 1]]; break;
      case 'tp3': tps = [sig.tps[2] ?? sig.tps[sig.tps.length - 1]]; break;
      case 'last': tps = [sig.tps[sig.tps.length - 1]]; break;
      case 'split': tps = sig.tps.slice(); break;
      default: tps = [sig.tps[0]];
    }

    const noSize = s.sizeMode === 'none';
    const total = noSize ? 1 : Number(s.size);
    if (!(total > 0)) throw new Error('Size must be greater than 0');
    const percent = s.sizeMode === 'percent';
    if (percent && total > 100) throw new Error('Size % must be between 0 and 100');
    let sizes;
    if (noSize) {
      sizes = tps.map(() => null);
    } else if (percent) {
      // Each order uses % of the balance that is still free, so after order 1 the
      // remaining orders need a slightly higher % to get the same share of the original balance.
      const f = total / 100 / tps.length;
      sizes = tps.map((_, i) => Math.round((f / (1 - i * f)) * 10000) / 100);
    } else if (tps.length === 1) {
      sizes = [total];
    } else {
      const per = floorTo(total / tps.length, sDec);
      if (per <= 0) throw new Error(`Size ${total} is too small to split into ${tps.length} orders`);
      sizes = tps.map((_, i) => (i < tps.length - 1 ? per : floorTo(total - per * (tps.length - 1), sDec)));
    }

    return tps.map((tp, i) => ({
      symbol: sig.symbol,
      side: sig.side,
      type,
      price: fmt(shift(price), pDec),
      sizeMode: noSize ? 'none' : percent ? 'percent' : 'amount',
      size: noSize ? null : percent ? fmt(sizes[i], 2) : fmt(sizes[i], sDec),
      tp: fmt(shift(tp), pDec),
      sl: fmt(shift(sig.sl), pDec),
      leverage: Number(s.leverage) || null,
      offset: off,
      ...(zone ? { zone } : {})
    }));
  }

  function sizeText(o) { return o.sizeMode === 'none' || o.size == null ? '' : o.sizeMode === 'percent' ? o.size + '% of balance' : String(o.size); }

  // Trade-management messages ("CLOSE HALF", "MOVE STOP LOSS TO ENTRY", "CLOSE ALL"...).
  // Returns null when the text asks for nothing (e.g. "TP1 hit, hold").
  // opt.bookProfits: also treat "book (some) profits" as a partial close.
  // opt: pctPartial, pctBook, pctRunning, runningDo ('sl_entry' | 'close').
  // Every action carries `rule` (Half, Partial, SlEntry, CloseAll, SmallLot, Book, Running): the user's setting
  // for that message type decides whether it is asked, done automatically or ignored.
  function parseAction(rawText, opt = {}) {
    const t = normalize(rawText).replace(/\s+/g, ' ').toLowerCase();
    const actions = [];
    const num = (v, d) => { const n = Number(v); return n > 0 && n <= 100 ? n : d; };
    const pctPartial = num(opt.pctPartial ?? opt.partialPercent, 50);

    const pct = t.match(/\bclose\s+(?:about\s+|around\s+)?(100(?:\.0+)?|\d{1,2}(?:\.\d+)?)\s*%/);
    const third = /\bclose\s+(?:one\s+|1\s*\/\s*)third\b|\bclose\s+1\/3\b/.test(t);
    const half = /\bclose\s+(?:the\s+)?(?:half|50\s*%|1\s*\/\s*2)\b|\bhalf\s+close\b|\bclose\s+half\b/.test(t);
    const partial = /\bclose\s+(?:a\s+)?(?:partial|partially|partly|some|part)\b|\bpartial\s+close\b|\bpartial(?:ly)?\s+(?:take\s+)?profits?\b/.test(t);
    const all = /\bclose\s+(?:all|full|fully|everything|now|the\s+trade|trade|position|it|remaining|rest)\b|\bexit\s+(?:all|now|the\s+trade|trade|position)\b|\bclose\s+(?:all\s+)?(?:buy|sell)s?\b/.test(t)
      || /\b(?:fully|completely)\s+close\b|\bfull\s+close\b|\bclose\s+(?:the\s+)?total\s+amount\b|\bclose\s+(?:gold|xau\w*|the\s+gold)\s+(?:fully|completely)\b/.test(t);
    const smallLot = /\bsmall\s+lots?(?:\s+(?:holders?|traders?|users?|size))?\b[^.!?]*\bclose\b/.test(t);
    const book = /\b(?:book|take|secure|lock)\s+(?:in\s+)?(?:some\s+|partial\s+|more\s+)?profits?\b/.test(t);
    const running = /\bpips?\s+(?:of\s+)?(?:profit\s+)?running\b|\brunning\s+(?:with\s+|in\s+)?\+?\d+\+?\s*pips?\b|\bprofit\s+running\b|\brunning\s+in\s+profit\b/.test(t);

    if (smallLot) actions.push({ kind: 'close', percent: pct ? Math.min(100, Number(pct[1])) : half ? 50 : 100, rule: 'SmallLot' });
    else if (pct) actions.push({ kind: 'close', percent: Math.min(100, Number(pct[1])), rule: Number(pct[1]) >= 100 ? 'CloseAll' : 'Partial' });
    else if (half) actions.push({ kind: 'close', percent: num(opt.pctHalf, 50), rule: 'Half' });
    else if (third) actions.push({ kind: 'close', percent: 33, rule: 'Partial' });
    else if (partial) actions.push({ kind: 'close', percent: pctPartial, rule: 'Partial' });
    else if (all) actions.push({ kind: 'close', percent: 100, rule: 'CloseAll' });
    else if (book) actions.push({ kind: 'close', percent: num(opt.pctBook, 30), rule: 'Book' });

    const be = /\b(?:move|set|shift|put|adjust|trail)\s+(?:your\s+|the\s+)?(?:sl|s\/l|stop\s*-?\s*loss|stop|stops)\s+(?:to|at|on)\s+(?:the\s+)?(?:entry|entry\s+point|entry\s+price|break\s*-?\s*even|be|open|cost)\b/.test(t)
      || /\b(?:sl|stop\s*-?\s*loss)\s+to\s+(?:entry|break\s*-?\s*even|be)\b/.test(t)
      || /\b(?:set|move)\s+(?:to\s+)?break\s*-?\s*even\b/.test(t);
    if (be && !(actions[0] && actions[0].percent === 100)) actions.push({ kind: 'sl_to_entry', rule: 'SlEntry' });

    // "65+ pips profit running": only when the message asks for nothing else
    if (!actions.length && running) {
      actions.push(opt.runningDo === 'close' ? { kind: 'close', percent: num(opt.pctRunning, 30), rule: 'Running' } : { kind: 'sl_to_entry', rule: 'Running' });
    }

    if (!actions.length) return null;
    const label = actions.map(a => a.kind === 'sl_to_entry' ? 'Move SL to entry' : a.percent === 100 ? 'Close all' : `Close ${a.percent}%`).join(' + ');
    return { actions, label, rules: [...new Set(actions.map(a => a.rule))] };
  }

  return { parseSignal, buildOrders, parseAliases, normalize, sizeText, parseAction };
});
