// Runs on cwallet.com. Fills the futures order form: leverage, limit/market, price, size, TP/SL, submit.
// Elements are found with the CSS selectors saved on the options page ("Pick"),
// or, if none is saved, by guessing from the visible text / labels.
(() => {
  if (window.__tsCwalletLoaded) return;
  window.__tsCwalletLoaded = true;


  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = s => String(s || '').replace(/\s+/g, ' ').trim();

  // ---------- guessing rules (used only when no selector is saved) ----------
  const HINTS = {
    leverageButton:  { type: 'click', text: /^(cross|isolated)?\s*\d{1,3}(\.\d+)?\s*[x×]$/i },
    leverageInput:   { type: 'input', label: /leverage|lever/i, inDialog: true, anyInDialog: true },
    leverageConfirm: { type: 'click', text: /^(confirm|ok|apply|save|done|submit)$/i, inDialog: true },
    // nearForm: search only inside the order form - the open position row also has "Limit" / "Market" close buttons
    // and the positions table a "TP/SL" column
    limitTab:        { type: 'click', text: /^limit( order)?$/i, nearForm: true },
    marketTab:       { type: 'click', text: /^market( order)?$/i, nearForm: true },
    buyTab:          null, // only with a saved selector
    sellTab:         null,
    priceInput:      { type: 'input', label: /price/i, exclude: /trigger|take|stop|(^|[^a-z])(tp|sl)([^a-z]|$)|market/i },
    sizeInput:       { type: 'input', label: /amount|size|qty|quantity|volume|margin|cost|contracts?/i, exclude: /price|take|stop|leverage/i },
    tpslToggle:      { type: 'click', text: /^(tp\s*\/\s*sl|tp\s*&\s*sl|take\s*profit\s*(\/|&|and)\s*stop\s*loss)$/i, nearForm: true },
    tpInput:         { type: 'input', label: /take\s*-?\s*profit|(^|[^a-z])tp([^a-z]|$)/i, exclude: /stop\s*-?\s*loss/i },
    slInput:         { type: 'input', label: /stop\s*-?\s*loss|(^|[^a-z])sl([^a-z]|$)/i, exclude: /take\s*-?\s*profit/i },
    buySubmit:       { type: 'click', text: /^(buy|long|open\s*long)(\b|\/|\s|\()/i, last: true, buttonFirst: true },
    sellSubmit:      { type: 'click', text: /^(sell|short|open\s*short)(\b|\/|\s|\()/i, last: true, buttonFirst: true },
    confirmButton:   { type: 'click', text: /^(confirm|ok|place\s*order|submit|yes)$/i, inDialog: true },
    percentInput:    null, // only with a saved selector
    percentSlider:   null, // found near the size box (see findSlider)
    balanceText:     null, // found near the size box (see readBalance)
    lastPrice:       null  // found by readPrice (header "Mark Price", order book, title)
  };
  const KIND = {}; Object.keys(HINTS).forEach(k => { KIND[k] = /Input$/.test(k) ? 'input' : k === 'balanceText' ? 'text' : 'click'; });

  const DIALOG_SEL = '[role="dialog"], [aria-modal="true"], .modal, [class*="modal"], [class*="Modal"], [class*="dialog"], [class*="Dialog"], [class*="popup"], [class*="Popup"], [class*="drawer"], [class*="Drawer"]';
  const INPUT_SEL = 'input:not([type]), input[type="text"], input[type="number"], input[type="tel"], input[type="decimal"], textarea';
  const CLICK_SEL = 'button, [role="button"], [role="tab"], [role="radio"], [role="switch"], [role="checkbox"], a, label, li, span, div, p';
  const BUTTON_SEL = 'button, [role="button"], input[type="submit"], input[type="button"]';

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
  }

  function dialogs() {
    const found = [...document.querySelectorAll(DIALOG_SEL)].filter(isVisible);
    if (found.length) return found;
    // Cwallet's Adjust Leverage overlay does not always expose dialog ARIA/classes.
    const title = [...document.querySelectorAll('h1,h2,h3,div,span')]
      .find(el => isVisible(el) && norm(el.innerText || el.textContent) === 'Adjust Leverage');
    for (let node = title, i = 0; node && node !== document.body && i < 7; node = node.parentElement, i++) {
      if ([...node.querySelectorAll(INPUT_SEL)].some(isVisible)) return [node];
    }
    return [];
  }

  function textOf(el) {
    if (el.tagName === 'INPUT') return norm(el.value);
    const tc = el.textContent || '';
    if (tc.length > 80) return '';
    return norm(el.innerText || tc);
  }

  function findByText(re, opt = {}) {
    const roots = opt.root ? [opt.root] : opt.inDialog ? dialogs() : [document.body];
    const sel = opt.buttonOnly ? BUTTON_SEL : CLICK_SEL;
    let matches = [];
    for (const root of roots) {
      for (const el of root.querySelectorAll(sel)) {
        const t = textOf(el);
        if (t && t.length <= 40 && re.test(t) && isVisible(el)) matches.push(el);
      }
    }
    matches = matches.filter(m => !matches.some(o => o !== m && m.contains(o))); // deepest only
    if (!matches.length) return null;
    return opt.last ? matches[matches.length - 1] : matches[0];
  }

  function inputLabel(el) {
    const parts = [el.placeholder, el.getAttribute('aria-label'), el.getAttribute('name'), el.id];
    if (el.labels) for (const l of el.labels) parts.push(l.textContent);
    let node = el.parentElement, top = null, ownText = false;
    for (let i = 0; i < 5 && node && node !== document.body; i++, node = node.parentElement) {
      if (node.querySelectorAll('input, textarea').length > 1) break;
      top = node;
      const t = norm(node.textContent);
      if (t.length > 80) break;
      if (t && /[a-z]{2,}/i.test(t.replace(/\b(usdt?|usdc|btc|eth|xau)\b/gi, ''))) ownText = true;
      if (t) parts.push(t);
    }
    // label sits outside the input's own box (e.g. "<div>Price</div><div><input></div>")
    const prev = top && top.previousElementSibling;
    if (!ownText && !el.placeholder && prev && norm(prev.textContent).length <= 40) parts.push(prev.textContent);
    return norm(parts.filter(Boolean).join(' | '));
  }

  function directInputLabel(el) {
    const parts = [el.placeholder, el.getAttribute('aria-label'), el.getAttribute('name'), el.id, el.getAttribute('title')];
    if (el.labels) for (const label of el.labels) parts.push(label.textContent);
    return norm(parts.filter(Boolean).join(' | '));
  }

  function findInput(h) {
    const roots = h.inDialog ? dialogs() : [document.body];
    const all = [];
    for (const root of roots) {
      for (const el of root.querySelectorAll(INPUT_SEL)) {
        if (el.disabled || el.readOnly || !isVisible(el)) continue;
        all.push(el);
        // Prefer the field's own label over nearby form text. In Limit mode Cwallet
        // renders Price and Size in the same form, so ancestor text can mention both.
        const direct = directInputLabel(el);
        if (h.label.test(direct) && !(h.exclude && h.exclude.test(direct))) return el;
        const label = inputLabel(el);
        if (h.label.test(label) && !(h.exclude && h.exclude.test(label))) return el;
      }
    }
    return h.anyInDialog && all.length ? all[0] : null;
  }

  function resolve(key, selectors) {
    const css = selectors && selectors[key];
    if (css) {
      let els;
      try { els = [...document.querySelectorAll(css)]; } catch { throw new Error(`Saved selector for "${key}" is not valid CSS`); }
      let el = els.find(isVisible) || null;
      if (el && KIND[key] === 'input' && !el.matches('input, textarea')) {
        el = [...el.querySelectorAll('input, textarea')].find(isVisible) || null;
      }
      return el;
    }
    const h = HINTS[key];
    if (!h) return null;
    if (h.type === 'input') return findInput(h);
    if (h.nearForm) {
      const a = formAnchor(selectors);
      if (a) return near(a, root => findByText(h.text, { ...h, root }), 10);
    }
    if (h.buttonFirst) return findByText(h.text, { ...h, buttonOnly: true }) || findByText(h.text, h);
    return findByText(h.text, h);
  }

  async function waitFor(fn, timeout = 3000) {
    const end = Date.now() + timeout;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(50);
    }
  }

  // ---------- actions ----------
  // Bring an element into view only if it is off screen, and only vertically:
  // centring it sideways scrolls Cwallet's wide layout and leaves a white strip.
  function reveal(el) {
    const r = el.getBoundingClientRect();
    if (r.top >= 0 && r.bottom <= window.innerHeight) return;
    const x = window.scrollX;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (window.scrollX !== x) window.scrollTo(x, window.scrollY);
  }

  function click(el) {
    reveal(el);
    const r = el.getBoundingClientRect();
    const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    const ptr = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerover', ptr));
    el.dispatchEvent(new MouseEvent('mouseover', base));
    el.dispatchEvent(new PointerEvent('pointerdown', ptr));
    el.dispatchEvent(new MouseEvent('mousedown', base));
    if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    el.dispatchEvent(new PointerEvent('pointerup', ptr));
    el.dispatchEvent(new MouseEvent('mouseup', base));
    el.dispatchEvent(new MouseEvent('click', base));
  }

  function nativeSet(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const sameNum = (a, b) => {
    const x = parseFloat(String(a).replace(/,/g, '')), y = parseFloat(String(b));
    return Number.isFinite(x) && Math.abs(x - y) < 1e-9;
  };

  async function fill(el, value, name, L) {
    value = String(value);
    reveal(el);
    el.focus({ preventScroll: true });
    nativeSet(el, '');
    nativeSet(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(40);
    if (!sameNum(el.value, value)) {             // fallback: type it char by char
      nativeSet(el, '');
      for (const ch of value) {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
        nativeSet(el, el.value + ch);
        el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(40);
    }
    el.dispatchEvent(new FocusEvent('blur'));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await sleep(60);
    if (!sameNum(el.value, value)) throw new Error(`${name}: box shows "${el.value}" instead of "${value}"`);
    L(`${name} = ${value}`);
  }

  function highlight(el, label, ms = 4000, color = '#f0b90b') {
    const r = el.getBoundingClientRect();
    const box = document.createElement('div');
    box.style.cssText = `position:fixed;left:${r.left - 3}px;top:${r.top - 3}px;width:${r.width + 6}px;height:${r.height + 6}px;border:3px solid ${color};border-radius:6px;z-index:2147483647;pointer-events:none`;
    if (label) {
      const tag = document.createElement('div');
      tag.textContent = label;
      tag.style.cssText = `position:absolute;left:0;top:-22px;background:${color};color:#111;font:600 11px/1.6 system-ui,sans-serif;padding:0 6px;border-radius:4px;white-space:nowrap`;
      box.appendChild(tag);
    }
    document.documentElement.appendChild(box);
    setTimeout(() => box.remove(), ms);
  }

  function pageMessages() {
    const sel = '[role="alert"], [role="status"], [class*="toast"], [class*="Toast"], [class*="notification"], [class*="Notification"], [class*="message-notice"], [class*="snackbar"]';
    const out = new Set();
    for (const el of document.querySelectorAll(sel)) {
      const t = norm(el.innerText);
      if (t && t.length <= 150 && isVisible(el)) out.add(t);
      if (out.size >= 3) break;
    }
    return [...out];
  }

  // ---------- size as % of balance ----------
  // Search outward from the size box, so a "25%" elsewhere on the page (e.g. price change) is not used.
  function near(anchor, fn, levels = 8) {
    for (let node = anchor && anchor.parentElement, i = 0; node && node !== document.documentElement && i < levels; node = node.parentElement, i++) {
      const v = fn(node);
      if (v) return v;
    }
    return null;
  }

  function findSlider(sel, sizeEl) {
    if (sel.percentSlider) return resolve('percentSlider', sel);
    return near(sizeEl, root => {
      const range = [...root.querySelectorAll('input[type="range"]')].find(isVisible);
      if (range) return range;
      const handle = [...root.querySelectorAll('[role="slider"], [class*="slider-handle"], [class*="Slider-handle"]')].find(isVisible);
      if (!handle) return null;
      // the rail = first ancestor clearly wider than the handle
      let rail = handle.parentElement;
      while (rail && rail.getBoundingClientRect().width < handle.getBoundingClientRect().width * 4) rail = rail.parentElement;
      return rail;
    });
  }

  function readBalance(sel, sizeEl) {
    let el = sel.balanceText ? resolve('balanceText', sel) : null;
    if (!el && !sel.balanceText) {
      el = near(sizeEl, root => {
        const m = [...root.querySelectorAll('div, span, p, li, label')].filter(e =>
          (e.textContent || '').length <= 60 && /avail|avbl|balance/i.test(e.textContent) && isVisible(e));
        return m.filter(x => !m.some(o => o !== x && x.contains(o)))[0] || null;
      }, 12);
    }
    if (!el) return null;
    let text = norm(el.innerText || el.textContent);
    if (!/\d/.test(text) && el.parentElement) text = norm(el.parentElement.innerText).slice(0, 100);
    const m = text.replace(/(\d),(?=\d{3})/g, '$1').match(/(\d+(?:\.\d+)?)/);
    return m ? { value: parseFloat(m[1]), text } : null;
  }

  // the % the slider itself shows: range value, aria-valuenow of its handle, or the handle position
  function sliderPercent(el) {
    if (!el) return NaN;
    if (el.matches('input[type="range"]')) {
      const min = Number(el.min || 0), max = Number(el.max || 100);
      return (Number(el.value) - min) / (max - min || 1) * 100;
    }
    const handle = el.matches('[role="slider"]') ? el : el.querySelector('[role="slider"], [class*="handle" i], [class*="thumb" i]');
    if (!handle) return NaN;
    const now = handle.getAttribute('aria-valuenow');
    if (now != null && now !== '') {
      const min = Number(handle.getAttribute('aria-valuemin') || 0), max = Number(handle.getAttribute('aria-valuemax') || 100);
      return (Number(now) - min) / (max - min || 1) * 100;
    }
    const left = parseFloat(handle.style.left || handle.style.insetInlineStart || '');
    if (Number.isFinite(left) && /%$/.test(handle.style.left || '')) return left;
    const r = el.getBoundingClientRect(), hr = handle.getBoundingClientRect();
    return r.width ? ((hr.left + hr.width / 2) - r.left) / r.width * 100 : NaN;
  }

  function slideTo(el, frac) {
    if (el.matches('input[type="range"]')) {
      const min = Number(el.min || 0), max = Number(el.max || 100);
      nativeSet(el, String(min + (max - min) * frac));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    reveal(el);
    const r = el.getBoundingClientRect();
    const x = r.left + Math.min(Math.max(r.width * frac, 0.5), r.width - 0.5), y = r.top + r.height / 2;
    const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0 };
    const ptr = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerdown', ptr));
    el.dispatchEvent(new MouseEvent('mousedown', base));
    el.dispatchEvent(new PointerEvent('pointermove', ptr));
    el.dispatchEvent(new MouseEvent('mousemove', base));
    el.dispatchEvent(new PointerEvent('pointerup', ptr));
    el.dispatchEvent(new MouseEvent('mouseup', base));
    el.dispatchEvent(new MouseEvent('click', base));
  }

  // the unit next to the size box: "USDT", "XAU" or "%"
  function sizeUnit(sizeEl) {
    for (let n = sizeEl.parentElement, i = 0; n && i < 3; n = n.parentElement, i++) {
      if (n.querySelectorAll('input').length > 1) break;
      const t = norm(n.innerText).toUpperCase();
      if (/\bUSDT?\b/.test(t)) return 'USDT';
      if (/%/.test(t)) return '%';
      if (/\bXAU\b/.test(t)) return 'XAU';
    }
    return '';
  }
  // Largest order Cwallet allows for this side: "Buy 11.1 USDT" / "Sell 11.1 USDT", else "Max 11.12 USDT"
  // (left one = Buy, right one = Sell). Returns { value, text } or null ("-" when nothing is available).
  function maxOrderValue(sizeEl, side, sel) {
    const sub = resolve(side === 'sell' ? 'sellSubmit' : 'buySubmit', sel);
    let form = near(sizeEl, n => (sub && n.contains(sub)) || (!sub && (n.innerText || '').length > 200) ? n : null, 12) || document.body;
    if (form.parentElement && form !== document.body) form = form.parentElement; // the "Max" lines sit under the buttons
    const leaves = [...form.querySelectorAll('div, span, p, label, li')].filter(e => isVisible(e) && (e.innerText || '').length <= 40 && !e.querySelector('input'));
    const deepest = list => list.filter(x => !list.some(o => o !== x && x.contains(o)));
    const pick = re => deepest(leaves.filter(e => re.test(norm(e.innerText))));
    const NUMU = '([\\d,]+(?:\\.\\d+)?|-|--)\\s*usdt?';
    const own = pick(new RegExp('^' + (side === 'sell' ? 'sell' : 'buy') + '\\s*[-:]?\\s*' + NUMU + '$', 'i'))[0];
    if (own) {
      const v = numIn(norm(own.innerText).replace(/^(buy|sell)/i, ''));
      return v > 0 ? { value: v, text: norm(own.innerText) } : null;
    }
    const maxes = pick(new RegExp('^max\\s*[-:]?\\s*' + NUMU + '$', 'i')).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    if (!maxes.length) return null;
    const m = maxes.length === 1 ? maxes[0] : side === 'sell' ? maxes[maxes.length - 1] : maxes[0];
    const v = numIn(norm(m.innerText).replace(/^max/i, ''));
    return v > 0 ? { value: v, text: norm(m.innerText) } : null;
  }

  // Cwallet's size slider: a row of small round dots (0 / 25 / 50 / 75 / 100 %) under the size box
  function sliderDots(anchor) {
    return near(anchor, root => {
      const els = [...root.querySelectorAll('div, span, i, li, button')].filter(e => {
        if (!isVisible(e) || norm(e.innerText)) return false;
        const r = e.getBoundingClientRect();
        return r.width >= 4 && r.width <= 22 && r.height >= 4 && r.height <= 22 && Math.abs(r.width - r.height) <= 3;
      });
      const rows = new Map();
      for (const e of els) {
        const r = e.getBoundingClientRect(), y = Math.round((r.top + r.height / 2) / 4);
        if (!rows.has(y)) rows.set(y, []);
        rows.get(y).push(e);
      }
      for (const row of rows.values()) {
        const flat = row.filter(e => !row.some(o => o !== e && e.contains(o) && Math.abs(o.getBoundingClientRect().left - e.getBoundingClientRect().left) < 2));
        const xs = [...new Map(flat.map(e => [Math.round(e.getBoundingClientRect().left / 3), e])).values()]
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
        if (xs.length < 3 || xs.length > 11) continue;
        const span = xs[xs.length - 1].getBoundingClientRect().left - xs[0].getBoundingClientRect().left;
        if (span >= 80) return xs;
      }
      return null;
    }, 6);
  }
  function dotFor(dots, frac) {
    const a = dots[0].getBoundingClientRect(), b = dots[dots.length - 1].getBoundingClientRect();
    const x = a.left + a.width / 2 + (b.left + b.width / 2 - a.left - a.width / 2) * frac;
    return dots.reduce((best, d) => { const r = d.getBoundingClientRect(), dx = Math.abs(r.left + r.width / 2 - x); return dx < best.dx ? { d, dx } : best; }, { d: dots[0], dx: Infinity }).d;
  }
  function sliderHandle(rail, dots) {
    const h = rail && rail.querySelector('[role="slider"], [class*="handle" i], [class*="thumb" i], [class*="knob" i]');
    if (h && isVisible(h)) return h;
    if (!dots) return null;
    const area = e => { const r = e.getBoundingClientRect(); return r.width * r.height; };
    const big = dots.reduce((a, b) => area(b) > area(a) ? b : a);
    return area(big) > area(dots[dots.length - 1]) * 1.3 ? big : null; // the handle is drawn bigger than the dots
  }
  // a real drag: press on the handle, move along the bar (events go to the document like a real mouse), release
  function dragTo(handle, rr, frac) {
    reveal(handle);
    const hr = handle.getBoundingClientRect();
    const x0 = hr.left + hr.width / 2, y = hr.top + hr.height / 2;
    const x1 = rr.left + Math.min(Math.max(rr.width * frac, 1), rr.width - 1) + (frac >= 1 ? 12 : 0);
    const ev = (type, x, target) => {
      const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: type.endsWith('up') ? 0 : 1 };
      const t = target || document.elementFromPoint(Math.min(x, innerWidth - 1), y) || handle;
      if (type.startsWith('pointer')) t.dispatchEvent(new PointerEvent(type, { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      else t.dispatchEvent(new MouseEvent(type, base));
    };
    ev('pointerover', x0, handle); ev('pointerdown', x0, handle); ev('mousedown', x0, handle);
    for (let i = 1; i <= 8; i++) {
      const x = x0 + (x1 - x0) * i / 8;
      for (const t of [handle, document]) { ev('pointermove', x, t); ev('mousemove', x, t); }
    }
    for (const t of [handle, document]) { ev('pointerup', x1, t); ev('mouseup', x1, t); }
  }
  const descEl = el => el ? `<${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? ' class="' + el.className.slice(0, 60) + '"' : ''}>` : '';

  /** Sets the size as a % of the balance. Returns the value the size box shows afterwards. */
  // What the size box shows. After the % slider, Cwallet leaves the box's value empty
  // and shows e.g. "100 %" as placeholder or overlay text instead.
  function sizeShown(el) {
    if (!el) return '';
    const num = t => /\d/.test(t) && parseFloat(String(t).replace(/,/g, '').replace(/^[^\d.]+/, '')) > 0;
    const v = norm(el.value);
    if (num(v)) return v;
    const ph = norm(el.getAttribute('placeholder'));
    if (/\d\s*%/.test(ph) && num(ph)) return ph;
    // Only look inside the box itself: stop at the first wrapper that also holds another
    // input or several "N %" texts (the 25% / 50% / 75% / 100% buttons).
    for (let node = el.parentElement, i = 0; node && i < 3; node = node.parentElement, i++) {
      if ([...node.querySelectorAll('input, textarea')].some(x => x !== el)) break;
      const ms = [...norm(node.innerText).matchAll(/(\d+(?:\.\d+)?)\s*%/g)];
      if (ms.length > 1) break;
      if (ms.length === 1 && Number(ms[0][1]) > 0) return ms[0][1] + ' %';
    }
    return '';
  }

  // Something inside the order form, used to find the slider / % buttons nearby.
  // The size box is optional: in % mode Cwallet may show "Size 100 %" instead of an input.
  function formAnchor(sel) {
    return resolve('sizeInput', sel) || resolve('priceInput', sel) || resolve('buySubmit', sel) || resolve('sellSubmit', sel);
  }
  // innerText leaves out what is typed in inputs; this keeps it, in page order.
  function textWithValues(root) {
    const parts = [];
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = w.currentNode; n; n = w.nextNode()) {
      if (n.nodeType === 3) { if (n.parentElement && isVisible(n.parentElement)) parts.push(n.nodeValue); }
      else if (n.matches('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]), textarea')) parts.push(' ' + (n.value || '') + ' ');
      else if (n.matches('script, style')) parts.push(' ');
    }
    return norm(parts.join(' '));
  }
  // A "Size 100 %" display (label + percent, no input) near the order form.
  // want: the % just set. Then "Size 100" also counts (Cwallet may draw the "%" with CSS, not as text).
  function sizeDisplay(anchor, want) {
    const re = want != null
      ? new RegExp('^(size|amount|qty|quantity|margin|cost)\\s*:?\\s*(' + String(want).replace('.', '\\.') + ')(\\.0+)?\\s*%?$', 'i')
      : /^(size|amount|qty|quantity|margin|cost)\s*:?\s*(\d+(?:\.\d+)?)\s*%$/i;
    return near(anchor, root => {
      const hits = [...root.querySelectorAll('div, span, label, p, button')].filter(e => isVisible(e) && (e.innerText || '').length < 80 && re.test(textWithValues(e)));
      const best = hits.filter(x => !hits.some(o => o !== x && x.contains(o)))[0];
      if (!best) return null;
      const m = textWithValues(best).match(re);
      return Number(m[2]) > 0 ? m[2] + ' %' : null;
    }, 10) || '';
  }

  // A short copy of the order form's HTML (no scripts, long attributes cut), for the log.
  function sizeAreaHtml(anchor) {
    const box = near(anchor, n => n.querySelectorAll('input').length >= 1 && (n.innerText || '').length > 200 ? n : null, 10) || (anchor && anchor.parentElement);
    return box ? htmlSnippet(box) : '(order form not found)';
  }
  // A short copy of an element's HTML (no scripts/images, long attributes cut), for the log.
  function htmlSnippet(box, max = 6000) {
    const c = box.cloneNode(true);
    c.querySelectorAll('script, style, svg, img, path').forEach(x => x.replaceWith(document.createTextNode('')));
    c.querySelectorAll('*').forEach(x => { for (const a of [...x.attributes]) { if (!/^(class|role|type|value|placeholder|aria-valuenow|aria-label|style)$/.test(a.name)) x.removeAttribute(a.name); else if (a.value.length > 80) x.setAttribute(a.name, a.value.slice(0, 80)); } });
    const live = [...box.querySelectorAll('input')], copy = [...c.querySelectorAll('input')];
    copy.forEach((x, i) => live[i] && x.setAttribute('value', live[i].value));
    return c.outerHTML.replace(/\s+/g, ' ').slice(0, max);
  }

  async function setSizePercent(order, cfg, sel, d, L) {
    const pct = Number(order.size);
    const method = cfg.percentMethod || 'auto';
    const sizeEl = resolve('sizeInput', sel);
    const anchor = sizeEl || formAnchor(sel);
    const want = m => method === 'auto' || method === m;
    const sizeNow = async label => {
      const v = await waitFor(() => sizeShown(resolve('sizeInput', sel)) || sizeDisplay(anchor) || sizeDisplay(anchor, pct), Math.max(d * 3, 1200));
      if (!v) {
        L('Page around the size area (send this to support): ' + sizeAreaHtml(anchor));
        throw new Error(`${label}, but the size box is still empty. Try another "% method" on the options page.`);
      }
      L(`${label} → size box shows ${v}`);
      return v;
    };
    const fillMaxAmount = async () => {
      const el = resolve('sizeInput', sel);
      if (!el) return null;
      const max = maxOrderValue(el, order.side, sel);
      if (!max || !(max.value > 0)) return null;
      const dec = Number(cfg.sizeDecimals ?? 2), f = Math.pow(10, dec);
      const amount = Math.floor(max.value * Math.min(pct, 100) / 100 * f + 1e-9) / f;
      if (!(amount > 0)) return null;
      await fill(el, String(amount), 'Size', L);
      L(`Size = ${pct}% of ${max.value} USDT (Cwallet's "${max.text}") = ${amount}`);
      return String(amount);
    };

    // Cwallet shows the largest order per side ("Buy 11.1 USDT" / "Sell 11.1 USDT" under the slider,
    // "Max 11.12 USDT" under the buttons): type that × % into the Size box (unit USDT) - this can be checked,
    // unlike the slider, whose result is not shown as text.
    // Limit orders should use Cwallet's own percentage control first. Typing an
    // absolute USDT amount here can leave the Limit form's percentage slider at 0%.
    const preferPercentControl = order.type === 'limit' && method === 'auto';
    if (!preferPercentControl && (method === 'auto' || method === 'balance') && sizeEl && sizeUnit(sizeEl) !== '%') {
      if (sizeEl) {
        const amount = await fillMaxAmount();
        if (amount) return amount;
      }
      L('Max order value not shown on the page, using the slider');
    }

    if (want('input') && sel.percentInput) {
      const pin = resolve('percentInput', sel);
      if (pin) { await fill(pin, pct, 'Size %', L); return sizeNow(`Typed ${pct}% in the % box`); }
      if (method === 'input') throw new Error('Size % box not visible');
    } else if (method === 'input') throw new Error('Pick the "Size % box" first');

    if (want('button')) {
      const re = new RegExp('^' + String(pct).replace('.', '\\.') + '\\s*%$');
      const btn = near(anchor, root => findByText(re, { root }));
      if (btn) {
        click(btn);
        try { return await sizeNow(`Clicked the ${pct}% button`); }
        catch (e) { if (method === 'button') throw e; L(`Clicking "${norm(btn.innerText)}" did not change the size, trying the slider`); }
      }
      if (method === 'button') throw new Error(`No "${pct}%" button found near the size box`);
    }

    if (want('slider')) {
      const slider = findSlider(sel, anchor);
      const dots = sliderDots(anchor);
      if (slider || dots) {
        L('Size slider: ' + [slider ? 'bar ' + descEl(slider) : null, dots ? `${dots.length} dots ${descEl(dots[0])}` : null].filter(Boolean).join(', '));
        const quick = () => waitFor(() => sizeShown(resolve('sizeInput', sel)) || sizeDisplay(anchor) || sizeDisplay(anchor, pct), 700);
        const railRect = () => {
          const sl = findSlider(sel, anchor) || slider;
          if (sl) return sl.getBoundingClientRect();
          const a = dots[0].getBoundingClientRect(), b = dots[dots.length - 1].getBoundingClientRect();
          return { left: a.left + a.width / 2, width: b.left + b.width / 2 - a.left - a.width / 2 };
        };
        const tries = [
          slider && (() => { slideTo(findSlider(sel, anchor) || slider, pct / 100); return `Moved the size slider to ${pct}%`; }),
          dots && (() => { click(dotFor(dots, pct / 100)); return `Clicked the slider dot at ${pct}%`; }),
          () => { const h = sliderHandle(findSlider(sel, anchor) || slider, dots); if (!h) return null; dragTo(h, railRect(), pct / 100); return `Dragged the size slider to ${pct}%`; }
        ].filter(Boolean);
        let last = '';
        for (const t of tries) {
          const what = t();
          if (!what) continue;
          last = what;
          await sleep(60);
          const v = await quick();
          if (v) { L(`${what} → size box shows ${v}`); return v; }
          // Cwallet may not show the size as text: trust its own slider when it reports the wanted %
          const sl = findSlider(sel, anchor);
          const shown = sl && !sl.matches('input[type="range"]') ? sliderPercent(sl) : NaN;
          if (Math.abs(shown - pct) <= 1.5) { L(`${what} → the slider shows ${Math.round(shown)}%`); return pct + ' %'; }
          L(`${what}: size box did not change`);
        }
        const d2 = sliderDots(anchor), h2 = d2 && sliderHandle(null, d2);
        if (h2) {
          const a = d2[0].getBoundingClientRect(), b = d2[d2.length - 1].getBoundingClientRect(), r = h2.getBoundingClientRect();
          const at = (r.left + r.width / 2 - a.left - a.width / 2) / ((b.left + b.width / 2) - (a.left + a.width / 2) || 1) * 100;
          L(`Slider handle is at ${Math.round(at)}%`);
          if (Math.abs(at - pct) <= 4) return pct + ' %';
        }
        if (preferPercentControl) {
          const amount = await fillMaxAmount();
          if (amount) return amount;
        }
        L('Page around the size area (send this to support): ' + sizeAreaHtml(anchor));
        throw new Error(`${last || 'Moved the size slider to ' + pct + '%'}, but the size box is still empty. Send "Copy details of the last failure" (Settings → Advanced) to support.`);
      }
      if (method === 'slider') throw new Error('Size slider not found. Pick the "Size % slider".');
    }

    if (preferPercentControl) {
      const amount = await fillMaxAmount();
      if (amount) return amount;
    }

    if (want('balance')) {
      if (!sizeEl) throw new Error('The "balance" % method needs the Size / Amount box. Use the slider or % buttons method instead.');
      const bal = readBalance(sel, sizeEl);
      if (!bal) throw new Error('Could not find the available balance. Pick "Available balance" on the options page.');
      const dec = Number(cfg.sizeDecimals ?? 2), f = Math.pow(10, dec);
      const mult = cfg.percentTimesLeverage && order.leverage ? Number(order.leverage) : 1;
      const amount = Math.floor(bal.value * pct / 100 * mult * f + 1e-9) / f;
      if (!(amount > 0)) throw new Error(`Available balance ${bal.value} × ${pct}% is 0`);
      L(`Balance ${bal.value} × ${pct}%${mult > 1 ? ' × ' + mult + 'x' : ''} = ${amount}`);
      await fill(sizeEl, String(amount), 'Size', L);
      return String(amount);
    }
    throw new Error(`Could not set the size to ${pct}%`);
  }

  // "Order Confirmation" window found by its title, for windows that were already in the page (just hidden).
  function confirmWindowByTitle(ok) {
    const title = [...document.querySelectorAll('h1,h2,h3,h4,div,span,p')]
      .find(el => isVisible(el) && /^(order\s*confirm(ation)?|confirm\s*(your\s*)?order|place\s*order\?)$/i.test(norm(el.innerText || el.textContent)));
    for (let node = title, i = 0; node && node !== document.body && i < 8; node = node.parentElement, i++) {
      if (findByText(/^(confirm|ok|yes)$/i, { root: node }) && ok(node)) return node;
    }
    return null;
  }

  // ---------- order steps ----------
  function leverageShown(button) {
    const m = norm(button && (button.innerText || button.textContent)).match(/(\d+(?:\.\d+)?)\s*[x×]/i);
    return m ? Number(m[1]) : null;
  }

  // ---------- leverage (from the settings page only) ----------
  const LEV_INPUT_SEL = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]):not([type=submit])';
  const visibleNow = () => new Set([...document.querySelectorAll('body *')].filter(isVisible));
  // The window that opened after a click = the outermost elements that were not visible before.
  function openedWindow(before) {
    const fresh = [...document.querySelectorAll('body *')].filter(e => !before.has(e) && isVisible(e));
    const set = new Set(fresh);
    const tops = fresh.filter(e => !set.has(e.parentElement));
    const useful = tops.filter(e => e.querySelector('input, button, [role="slider"], [role="button"]'));
    const area = e => { const r = e.getBoundingClientRect(); return r.width * r.height; };
    return useful.sort((a, b) => area(b) - area(a))[0] || null;
  }
  function leverageBox(win, sel) {
    if (sel.leverageInput) return resolve('leverageInput', sel);
    const roots = win ? [win] : dialogs();
    for (const root of roots) {
      const inputs = [...root.querySelectorAll(LEV_INPUT_SEL)].filter(e => isVisible(e) && !e.disabled);
      const byLabel = inputs.find(e => /leverage|lever|倍/i.test(inputLabel(e)));
      const numeric = inputs.find(e => /^\s*\d+(\.\d+)?\s*[x×]?\s*$/i.test(e.value));
      if (byLabel || numeric || inputs[0]) return byLabel || numeric || inputs[0];
    }
    return null;
  }
  const levValue = el => parseFloat(String(el && el.value || '').replace(/[^\d.]/g, ''));

  // + / - buttons next to a read-only leverage box
  function stepButtons(input, win) {
    const scope = near(input, n => n.querySelectorAll('button, [role="button"], span, div, i').length >= 2 ? n : null, 3) || win;
    if (!scope) return {};
    const cands = [...scope.querySelectorAll('button, [role="button"], span, div, i, svg')].filter(e => isVisible(e) && !e.contains(input));
    const txt = e => norm(e.innerText || e.textContent || e.getAttribute('aria-label') || '');
    const plus = cands.find(e => /^(\+|＋|add|increase|plus)$/i.test(txt(e)) || /plus|add|increase/i.test(e.getAttribute('class') || ''));
    const minus = cands.find(e => /^(-|−|－|–|minus|decrease|reduce)$/i.test(txt(e)) || /minus|reduce|decrease|subtract/i.test(e.getAttribute('class') || ''));
    return { plus, minus };
  }

  async function stepLeverage(lev, sel, d, L) {
    lev = Number(lev);
    const btn = resolve('leverageButton', sel);
    if (!btn) throw new Error('Leverage button (e.g. "20x") not found on the Cwallet page. Open the futures trading page, or pick the "Leverage button".');
    if (leverageShown(btn) === lev) { L(`Leverage already ${lev}x`); return; }

    const before = visibleNow();
    click(btn);
    L(`Clicked "${norm(btn.innerText)}"`);
    let win = null, input = null;
    await waitFor(() => { win = openedWindow(before); input = leverageBox(win, sel); return input || (win && win.querySelector('[role="slider"], input[type=range]')); }, 3000);
    if (!win && !input) {
      L('Page around the leverage button: ' + htmlSnippet(near(btn, n => (n.innerText || '').length > 60 ? n : null, 6) || btn.parentElement || btn, 3000));
      throw new Error(`Clicked the leverage button "${norm(btn.innerText)}", but no leverage window opened. Set the leverage on Cwallet by hand once.`);
    }
    const dump = () => L('Leverage window HTML: ' + htmlSnippet(win || input.parentElement));

    // 1. type it   2. + / - buttons   3. slider
    let done = false;
    if (input && !input.readOnly) {
      try { await fill(input, lev, 'Leverage', L); done = true; } catch (e) { L(e.message); }
    }
    if (!done && input) {
      const { plus, minus } = stepButtons(input, win);
      if (plus && minus && Number.isFinite(levValue(input))) {
        for (let i = 0; i < 300 && levValue(input) !== lev; i++) {
          const cur = levValue(input);
          click(cur < lev ? plus : minus);
          await sleep(15);
          if (levValue(input) === cur) break; // the buttons do nothing
        }
        done = levValue(input) === lev;
        if (done) L(`Leverage = ${lev} (with the +/− buttons)`);
      }
    }
    if (!done && win) {
      const range = win.querySelector('input[type=range]');
      if (range) {
        nativeSet(range, String(lev));
        range.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(80);
        done = !input || levValue(input) === lev || Number(range.value) === lev;
        if (done) L(`Leverage = ${lev} (with the slider)`);
      }
    }
    if (!done) {
      dump();
      throw new Error(`Opened the leverage window but could not set ${lev}x in it. Set it on Cwallet by hand, or click "Copy details" and send it to support.`);
    }

    await sleep(Math.min(d, 200));
    const ok = sel.leverageConfirm ? resolve('leverageConfirm', sel)
      : (win && findByText(/^(confirm|ok|apply|save|done|submit|确认|확인)$/i, { root: win })) || resolve('leverageConfirm', sel);
    if (!ok) { dump(); throw new Error('Leverage confirm button not found. Pick the "Leverage confirm" button on the settings page.'); }
    click(ok);
    L(`Clicked "${norm(ok.innerText) || 'Confirm'}"`);
    const applied = await waitFor(() => {
      const current = resolve('leverageButton', sel);
      return leverageShown(current) === lev ? current : null;
    }, 4000);
    if (!applied) throw new Error(`Cwallet did not show ${lev}x after confirming. Check the leverage on Cwallet.`);
    L(`Leverage set to ${lev}x`);
  }

  // ---------- open position: close part / all, move SL to entry ----------
  const CLOSE_RE = /^(market\s*close|close\s*position|close\s*market|flash\s*close|close)$/i;
  const TPSL_RE = /^(tp\s*\/\s*sl|tp\s*&\s*sl|(edit|set|add)\s*tp\s*\/\s*sl|\+\s*add|add|edit)$/i;
  // Cwallet's position row shows only the coin ("XAU"), the header shows "XAU-USDT"
  const symbolRe = symbol => {
    const base = String(symbol || 'XAUUSDT').replace(/USDT$/i, '').replace(/[^A-Z0-9]/gi, '');
    return new RegExp('(^|[^A-Z0-9])' + base + '(\\s*[/-]?\\s*USDT?)?(?![A-Z0-9])', 'i');
  };
  const MARKET_CLOSE_RE = /^(market\s*close|close\s*market|market)$/i;
  const numIn = t => { const m = String(t || '').replace(/(\d),(?=\d{3})/g, '$1').match(/-?\d+(?:\.\d+)?/); return m ? parseFloat(m[0]) : NaN; };

  async function openPositionsTab(sel, d, L) {
    const tab = sel.positionsTab ? resolve('positionsTab', sel) : findByText(/^(open\s+)?positions?\s*(\(\s*\d+\s*\))?$/i, {});
    if (tab) { click(tab); await sleep(d); L(`Opened "${norm(tab.innerText)}"`); }
    return tab;
  }

  // the smallest visible element that shows the symbol and has a Close button = the position row
  function findPosition(symbol, sel) {
    const re = symbolRe(symbol);
    if (sel.positionClose) {
      const btn = resolve('positionClose', sel);
      if (!btn) return null;
      let row = btn.parentElement;
      while (row && row !== document.body && !re.test(row.innerText || '')) row = row.parentElement;
      return row && row !== document.body ? { row, closeBtn: btn } : null;
    }
    const closers = [...document.querySelectorAll(CLICK_SEL)].filter(el => { const t = textOf(el); return t && t.length <= 20 && (CLOSE_RE.test(t) || MARKET_CLOSE_RE.test(t)) && isVisible(el); })
      .filter((el, _i, all) => !all.some(o => o !== el && el.contains(o)));
    let best = null;
    for (const btn of closers) {
      if (btn.closest('.ts-highlight')) continue;
      let row = btn.parentElement;
      for (let i = 0; row && row !== document.body && i < 10; i++, row = row.parentElement) {
        if (re.test(row.innerText || '')) break;
      }
      if (!row || row === document.body || !re.test(row.innerText || '')) continue;
      if (/\b(buy|long)\b[\s\S]*\b(sell|short)\b/i.test(row.innerText) && (row.innerText || '').length > 600) continue; // the order form
      if ([...row.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden])')].some(isVisible)) continue; // a form, not a position row
      if (!/\d/.test(row.innerText || '')) continue;
      const len = (row.innerText || '').length;
      if (!best || len < best.len) best = { row, closeBtn: btn, len };
    }
    if (!best) return null;
    // prefer "Market close" / "Market" (Cwallet: "Limit" | "Market" buttons) over a plain "Close" in the same row
    const btns = [...best.row.querySelectorAll(CLICK_SEL)].filter(isVisible);
    const leaf = list => list.filter(el => !list.some(o => o !== el && el.contains(o)));
    const pick = re => leaf(btns.filter(el => re.test(textOf(el))))[0];
    return { row: best.row, closeBtn: pick(/^market\s*close$|^close\s*market$/i) || pick(/^market$/i) || best.closeBtn };
  }

  // entry price of the position: "Entry price 3,706.37" in the row, or the number under an "Entry price" column header
  function entryPriceOf(row) {
    const label = /(entry|open(ing)?|avg\.?|average)\s*(open\s*)?(price)?\s*(\(\s*usdt\s*\))?/i;
    const text = (row.innerText || '').replace(/(\d),(?=\d{3})/g, '$1');
    const m = text.match(/(?:entry\s*price|open(?:ing)?\s*price|avg\.?\s*(?:open\s*)?price|average\s*(?:open\s*)?price|entry)\s*(?:\(\s*usdt\s*\))?\s*:?\s*(\d+(?:\.\d+)?)/i);
    if (m) return parseFloat(m[1]);
    void label;
    return columnValue(row, /^(entry\s*price|open\s*price|avg\.?\s*(open\s*)?price|average\s*(open\s*)?price|entry)(\s*\(\s*usdt\s*\))?$/i);
  }
  // the number in the row under a column header (tables whose rows have no labels)
  function columnValue(row, headerRe) {
    const headers = [...document.querySelectorAll('th, [role="columnheader"], div, span')].filter(el =>
      el.children.length === 0 && isVisible(el) && headerRe.test(norm(el.innerText)) && !row.contains(el));
    for (const hd of headers) {
      const hr = hd.getBoundingClientRect(), cx = hr.left + hr.width / 2;
      let bestEl = null, bestDx = Infinity;
      for (const leaf of row.querySelectorAll('*')) {
        if (leaf.children.length || !isVisible(leaf)) continue;
        const v = numIn(leaf.innerText);
        if (!Number.isFinite(v) || !/^\s*[\d,]+(\.\d+)?\s*$/.test(leaf.innerText)) continue;
        const r = leaf.getBoundingClientRect(), dx = Math.abs(r.left + r.width / 2 - cx);
        if (dx < bestDx && r.top > hr.top) { bestDx = dx; bestEl = leaf; }
      }
      if (bestEl && bestDx < Math.max(80, hr.width)) return numIn(bestEl.innerText);
    }
    return NaN;
  }

  async function openWindowBy(btn, d) {
    const before = visibleNow();
    click(btn);
    let win = null;
    await waitFor(() => (win = openedWindow(before)), 3000);
    return win;
  }
  async function confirmWindow(win, re, d, L) {
    const ok = findByText(re, { root: win, last: true });
    if (!ok) return false;
    click(ok);
    L(`Clicked "${norm(ok.innerText)}"`);
    await waitFor(() => !isVisible(win) || !win.isConnected, 3000);
    await sleep(Math.min(d, 200));
    return true;
  }

  async function closePosition(pos, pct, sel, d, L) {
    const win = await openWindowBy(pos.closeBtn, d);
    L(`Clicked "${norm(pos.closeBtn.innerText)}"`);
    if (!win) {
      if (pct >= 100) { L('No close window: Cwallet closed it right away'); return; }
      throw new Error('Clicked Close on the position, but no close window opened, so a partial close is not possible.');
    }
    const mkt = findByText(/^market$/i, { root: win });
    if (mkt) { click(mkt); await sleep(d); }
    let set = false;
    const pctBtn = findByText(new RegExp('^' + String(pct).replace('.', '\\.') + '\\s*%$'), { root: win });
    if (pctBtn) { click(pctBtn); set = true; L(`Clicked ${pct}%`); await sleep(d); }
    if (!set) {
      const range = win.querySelector('input[type=range]');
      if (range && isVisible(range)) {
        const min = Number(range.min || 0), max = Number(range.max || 100);
        nativeSet(range, String(min + (max - min) * pct / 100)); range.dispatchEvent(new Event('change', { bubbles: true }));
        set = true; L(`Moved the close slider to ${pct}%`); await sleep(d);
      }
    }
    if (!set) {
      const qty = [...win.querySelectorAll(LEV_INPUT_SEL)].find(e => isVisible(e) && !e.disabled && !e.readOnly && !/price/i.test(inputLabel(e)));
      if (qty) {
        let full = numIn(qty.value);
        if (!(full > 0)) full = numIn(((win.innerText || '').match(/(max|available|position|size|amount|qty|quantity)[^\d]{0,25}([\d,]+(?:\.\d+)?)/i) || [])[2]);
        if (!(full > 0)) full = numIn(((pos.row.innerText || '').match(/(size|amount|qty|quantity|position)[^\d]{0,25}([\d,]+(?:\.\d+)?)/i) || [])[2]);
        if (!(full > 0)) full = Math.abs(columnValue(pos.row, /^(size|amount|qty|quantity|position(\s*size)?)(\s*\([^)]*\))?$/i));
        if (!(full > 0)) throw new Error('Could not read the position size in the close window.');
        const dec = ((String(qty.value || full).split('.')[1]) || '').length;
        const want = pct >= 100 ? full : Math.floor(full * pct / 100 * Math.pow(10, dec)) / Math.pow(10, dec);
        if (!(want > 0)) throw new Error(`${pct}% of ${full} is too small to close.`);
        await fill(qty, want.toFixed(dec), 'Close amount', L);
        set = true;
      } else if (pct >= 100) {
        set = true; // a plain "close the whole position?" window
      }
    }
    if (!set) throw new Error(`The close window has no ${pct}% button, slider or amount box.`);
    if (!(await confirmWindow(win, /^(confirm|ok|close|close\s*position|market\s*close|submit|yes|close\s*now)$/i, d, L))) {
      throw new Error('Confirm button not found in the close window.');
    }
  }

  // the first input that comes after a label like "Stop Loss at" (Cwallet: label row, then [price][PnL] inputs)
  function inputAfterLabel(root, re) {
    const label = [...root.querySelectorAll('*')].find(el => isVisible(el) && el.children.length <= 1 && re.test(norm(el.innerText || el.textContent)));
    if (!label) return null;
    return [...root.querySelectorAll(LEV_INPUT_SEL)].find(e => isVisible(e) && !e.disabled && !e.readOnly && (label.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING)) || null;
  }
  // Cwallet's TP/SL cell: "3,727 / 3,697" and a pencil icon, under the "TP/SL" column header
  function tpslColumnButton(row) {
    const hd = [...document.querySelectorAll('th, [role="columnheader"], div, span, p')].find(el =>
      el.children.length === 0 && isVisible(el) && /^tp\s*\/\s*sl$/i.test(norm(el.innerText)) && !row.contains(el));
    if (!hd) return null;
    const hr = hd.getBoundingClientRect();
    const inCol = el => { const r = el.getBoundingClientRect(); return r.right > hr.left - 70 && r.left < hr.right + 70; };
    const cands = [...row.querySelectorAll('svg, img, i, button, [role="button"], [class*="icon" i]')].filter(el => isVisible(el) && inCol(el) && !(el.parentElement && el.parentElement.closest('svg')));
    return cands[cands.length - 1] || [...row.querySelectorAll('*')].filter(el => isVisible(el) && el.children.length === 0 && inCol(el) && /\d/.test(el.innerText || '')).pop() || null;
  }

  async function moveSlToEntry(pos, cfg, sel, d, L) {
    const entry = entryPriceOf(pos.row);
    if (!Number.isFinite(entry)) throw new Error('Could not read the entry price of the position.');
    L(`Entry price ${entry}`);
    const btn = sel.positionTpsl ? resolve('positionTpsl', sel)
      : findByText(TPSL_RE, { root: pos.row }) || [...pos.row.querySelectorAll('[class*="edit" i], [class*="pencil" i], [aria-label*="TP" i]')].find(isVisible)
        || tpslColumnButton(pos.row);
    if (!btn) throw new Error('TP/SL button not found on the position. Pick the "Position TP/SL button" on the settings page.');
    const before = visibleNow();
    click(btn);
    let win = null;
    await waitFor(() => (win = openedWindow(before)), 3000);
    if (!win) throw new Error('Clicked TP/SL on the position, but no window opened.');
    L(`Opened the TP/SL window`);
    const slBox = () => inputAfterLabel(win, /^(stop\s*-?\s*loss|sl)(\s*(at|price|trigger(\s*price)?))?\s*:?$/i)
      || [...win.querySelectorAll(LEV_INPUT_SEL)].find(e => isVisible(e) && !e.disabled && /stop|(^|[^a-z])sl([^a-z]|$)/i.test(inputLabel(e)) && !/take|(^|[^a-z])tp([^a-z]|$)/i.test(inputLabel(e)));
    let sl = slBox();
    if (!sl) {
      // Cwallet first lists the TP/SL that is set, with "Modify" / "Cancel"; or "Add TP/SL" when none is set
      const edit = findByText(/^(modify|edit)$/i, { root: win, buttonOnly: true }) || findByText(/^(modify|edit)$/i, { root: win })
        || findByText(/^(\+\s*)?add\s*tp\s*\/?\s*sl$/i, { root: win });
      if (edit) {
        click(edit); L(`Clicked "${norm(edit.innerText)}"`);
        sl = await waitFor(() => { if (!win.isConnected || !isVisible(win)) win = openedWindow(before) || win; return slBox(); }, 3000);
      }
    }
    if (!sl) {
      const tog = findByText(/^(sl|stop\s*-?\s*loss)$/i, { root: win });
      if (tog) { click(tog); await sleep(d); sl = await waitFor(slBox, 1500); }
    }
    if (!sl) throw new Error('Stop-loss box not found in the TP/SL window.');
    const dec = Number.isFinite(Number(cfg.priceDecimals)) ? Number(cfg.priceDecimals) : 2;
    await fill(sl, String(+entry.toFixed(dec)), 'Stop loss', L);

    // "Position Amount" still holds the old size after a partial close (Cwallet marks it red and refuses
    // Update): protect the whole remaining position = the max shown under the amount slider.
    const amt = inputAfterLabel(win, /^(position\s*)?(amount|qty|quantity|size)(\s*\([^)]*\))?\s*:?$/i);
    if (amt && amt !== sl) {
      const max = maxAfter(win, amt);
      const now = numIn(amt.value);
      if (max > 0 && now !== max) {
        await fill(amt, String(max), 'Position amount', L);
        L(`Position amount ${Number.isFinite(now) ? now : '(empty)'} → ${max} (the whole open position)`);
      }
    }

    const ok = findByText(/^(confirm|ok|save|submit|apply|done|set|update)$/i, { root: win, last: true, buttonOnly: true }) || findByText(/^(confirm|ok|save|submit|apply|done|set|update)$/i, { root: win, last: true });
    if (!ok) throw new Error('Confirm / Update button not found in the TP/SL window.');
    click(ok);
    L(`Clicked "${norm(ok.innerText)}"`);
    const closed = await waitFor(() => !win.isConnected || !isVisible(win), 3000);
    if (!closed) {
      const why = [...pageMessages(), ...windowErrors(win)].filter(Boolean);
      throw new Error('Cwallet did not accept the new stop loss' + (why.length ? ': ' + why.join(' | ') : ' (the TP/SL window stayed open). For a LONG the SL must be below the current price, for a SHORT above it.'));
    }
    await sleep(Math.min(d, 200));
  }
  // the largest plain number after an input, e.g. the "0 … 0.001" labels under Cwallet's amount slider
  function maxAfter(root, input) {
    let best = NaN;
    for (const el of root.querySelectorAll('*')) {
      if (el.children.length || !isVisible(el) || !(input.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      const t = norm(el.innerText || el.textContent);
      if (/^\d+(\.\d+)?$/.test(t)) { const v = parseFloat(t); if (!(v <= best)) best = v; }
    }
    return best;
  }
  // short red / error texts inside a window
  function windowErrors(win) {
    const out = [];
    for (const el of win.querySelectorAll('*')) {
      if (el.children.length > 1 || !isVisible(el)) continue;
      const t = norm(el.innerText || el.textContent);
      if (!t || t.length > 120 || out.includes(t)) continue;
      const c = getComputedStyle(el).color.match(/\d+/g) || [];
      const red = c.length >= 3 && +c[0] > 180 && +c[1] < 110 && +c[2] < 110;
      if ((red && /[a-z]{3}/i.test(t) && !/pnl/i.test(t)) || /error|invalid|must|cannot|exceed|insufficient|at least|at most|maximum|minimum/i.test(el.className + ' ' + t)) out.push(t);
      if (out.length >= 3) break;
    }
    return out;
  }

  function positionCount(sel) {
    const tab = sel.positionsTab ? resolve('positionsTab', sel) : findByText(/^(open\s+)?positions?\s*\(\s*\d+\s*\)$/i, {});
    const count = tab && norm(tab.innerText).match(/\(\s*(\d+)\s*\)$/);
    return count ? Number(count[1]) : null;
  }

  async function executeAction(action, cfg) {
    const log = [], L = m => log.push(m);
    if (busy) return { ok: false, error: 'Cwallet is busy with another order', log };
    busy = true;
    const sel = cfg.selectors || {}, d = Number(cfg.stepDelay) || 150;
    let tab = null, pos = null;
    try {
      L((action.kind === 'sl_to_entry' ? 'Move SL to entry' : action.percent >= 100 ? 'Close all' : `Close ${action.percent}%`) + ` · ${cfg.symbol}`);
      tab = await openPositionsTab(sel, d, L);
      const replacing = action.kind === 'closeBeforeEntry';
      if (replacing) {
        if (cfg.symbol !== 'XAUUSDT' || !tab || !formAnchor(sel)) {
          throw new Error('Cannot verify the XAUUSDT trading form and Positions tab. Entry stopped.');
        }
        await sleep(400);
        if (positionCount(sel) === 0 && !findPosition(cfg.symbol, sel)) {
          L('Positions (0): ready for entry');
          return { ok: true, flat: true, log };
        }
      }
      pos = await waitFor(() => findPosition(cfg.symbol, sel), 4000);
      if (!pos) throw new Error(`No open ${cfg.symbol} position found on the Cwallet page.`);
      const before = replacing ? positionCount(sel) : null;
      if (replacing && (!before || !action.side || !action.owned)) {
        throw new Error('Cannot verify an exclusive Gold Snipers position. Entry stopped.');
      }
      // the channel's trade must match the position's direction
      if (action.side) {
        const t = ' ' + norm(pos.row.innerText).toLowerCase() + ' ';
        const badge = (norm(pos.row.innerText).match(/^([bs])\b/i) || [])[1];
        const isLong = /\b(long|buy)\b/.test(t) || /^b$/i.test(badge || ''), isShort = /\b(short|sell)\b/.test(t) || /^s$/i.test(badge || '');
        const side = isLong && !isShort ? 'buy' : isShort && !isLong ? 'sell' : null;
        if (replacing && !side) throw new Error('Cannot verify the current position direction. Entry stopped.');
        if (side && side !== action.side) throw new Error(`The open ${cfg.symbol} position is ${side === 'buy' ? 'LONG' : 'SHORT'}, but this channel's trade was ${action.side === 'buy' ? 'BUY' : 'SELL'}. Not touched.`);
        L(side ? `Position is ${side === 'buy' ? 'LONG' : 'SHORT'}, same as the channel's trade` : 'Position direction not shown; continuing');
      }
      if (action.kind === 'sl_to_entry') await moveSlToEntry(pos, cfg, sel, d, L);
      else await closePosition(pos, Math.min(100, Number(action.percent) || 50), sel, d, L);
      if (replacing) {
        const closed = () => positionCount(sel) === before - 1 && !findPosition(cfg.symbol, sel);
        if (!(await waitFor(closed, 10000))) throw new Error('Cwallet did not confirm the close. Entry stopped.');
        await sleep(400);
        if (!closed()) throw new Error('Position changed during close. Entry stopped.');
        L('Cwallet confirmed the position closed');
        return { ok: true, flat: true, log };
      }
      const msgs = pageMessages();
      if (msgs.length) L('Cwallet says: ' + msgs.join(' | '));
      L('Done');
      return { ok: true, log };
    } catch (e) {
      const area = pos ? pos.row : tab ? (near(tab, n => (n.innerText || '').length > 300 ? n : null, 8) || tab.parentElement) : null;
      if (area) L('Positions area HTML: ' + htmlSnippet(area, 5000));
      return { ok: false, error: e.message, log };
    } finally {
      busy = false;
    }
  }

  let busy = false;

  async function executeOrder(order, cfg) {
    const log = [];
    const L = m => log.push(m);
    if (busy) return { ok: false, error: 'Another order is still being placed', log };
    busy = true;
    const sel = cfg.selectors || {};
    const d = Number(cfg.stepDelay) || 150;
    const t0 = Date.now();
    const took = () => ` (${((Date.now() - t0) / 1000).toFixed(1)} s)`;
    try {
      L(`${order.side.toUpperCase()} ${order.symbol} ${order.type === 'limit' ? 'limit @ ' + order.price : 'market'} ${order.sizeMode === 'none' ? '· size as set on Cwallet' : '· size ' + order.size + (order.sizeMode === 'percent' ? '% of balance' : '')} · TP ${order.tp} · SL ${order.sl}${order.leverage ? ' · ' + order.leverage + 'x' : ''}`);

      const form = await waitFor(() => formAnchor(sel), 10000);
      if (!form) throw new Error('Order form not found. Open the Cwallet futures page (the one with the Buy/Sell buttons).');

      // Leverage is not touched here: it is set from the settings page (SET_LEVERAGE).

      const sideTab = order.side === 'buy' ? 'buyTab' : 'sellTab';
      if (sel[sideTab]) {
        const t = await waitFor(() => resolve(sideTab, sel), 3000);
        if (!t) throw new Error(`${order.side} tab not found`);
        click(t); await sleep(d);
        L(`${order.side === 'buy' ? 'Buy' : 'Sell'} tab selected`);
      }

      const typeKey = order.type === 'limit' ? 'limitTab' : 'marketTab';
      const typeTab = resolve(typeKey, sel);
      if (typeTab) { click(typeTab); await sleep(d); L(`${order.type === 'limit' ? 'Limit' : 'Market'} tab selected`); }
      else if (order.type === 'market') throw new Error('Market tab not found. Pick it on the options page.');
      else L('Limit tab not found, assuming the form is already in Limit mode');

      if (order.type === 'limit') {
        const p = await waitFor(() => resolve('priceInput', sel), 3000);
        if (!p) throw new Error('Price box not found. Pick the "Price input".');
        await fill(p, order.price, 'Price', L);
      }

      const noSize = order.sizeMode === 'none';
      const percent = order.sizeMode === 'percent';
      let sizeValue = order.size;           // what the size box must show before submit
      if (noSize) {
        const el = resolve('sizeInput', sel);
        L('Size not changed (using the size set on Cwallet' + (el && el.value ? ': ' + el.value : '') + ')');
      } else if (percent) {
        sizeValue = await setSizePercent(order, cfg, sel, d, L);
      } else {
        const size = await waitFor(() => resolve('sizeInput', sel), 3000);
        if (!size) throw new Error('Size box not found. Use size "%" mode, or pick the "Size / Amount input".');
        await fill(size, order.size, 'Size', L);
      }

      // TP / SL: switch on the TP/SL checkbox if the boxes are hidden, then fill them.
      let tpEl = order.tp != null ? resolve('tpInput', sel) : true;
      let slEl = resolve('slInput', sel);
      if (!tpEl || !slEl) {
        const tog = resolve('tpslToggle', sel);
        if (!tog) throw new Error('TP/SL boxes not found and no TP/SL checkbox found. Pick them on the options page.');
        click(tog); await sleep(d);
        L('TP/SL switched on');
        tpEl = order.tp != null ? await waitFor(() => resolve('tpInput', sel), 3000) : true;
        slEl = await waitFor(() => resolve('slInput', sel), 3000);
      }
      if (!tpEl) throw new Error('Take-profit box not found. Pick the "Take-Profit input".');
      if (!slEl) throw new Error('Stop-loss box not found. Pick the "Stop-Loss input". (Order NOT placed without SL)');
      if (order.tp != null) await fill(tpEl, order.tp, 'Take profit', L);
      await fill(slEl, order.sl, 'Stop loss', L);

      // Re-check every value right before submitting (some forms reset fields).
      const checks = noSize ? [['slInput', order.sl, 'Stop loss']] : [['sizeInput', sizeValue, 'Size'], ['slInput', order.sl, 'Stop loss']];
      if (order.type === 'limit') checks.push(['priceInput', order.price, 'Price']);
      if (order.tp != null) checks.push(['tpInput', order.tp, 'Take profit']);
      for (const [k, v, name] of checks) {
        const el = resolve(k, sel);
        const pctSize = k === 'sizeInput' && percent;
        if (!el && !pctSize) throw new Error(`${name} box disappeared before submit`);
        const same = pctSize
          ? ((sizeShown(el) || sizeDisplay(formAnchor(sel)) || sizeDisplay(formAnchor(sel), parseFloat(v))) === norm(v) || (/^\d+(\.\d+)? %$/.test(norm(v)) && (() => { const sl = findSlider(sel, formAnchor(sel)); return sl && !sl.matches('input[type="range"]') && Math.abs(sliderPercent(sl) - parseFloat(v)) <= 1.5; })()))
          : sameNum(el.value, v);
        if (same) continue;
        L(`${name} was reset, setting it again`);
        if (k === 'sizeInput' && percent) {
          const again = await setSizePercent(order, cfg, sel, d, L);
          if (norm(again) !== norm(v)) throw new Error(`Size changed from ${v} to ${again}, stopped to be safe`);
        } else {
          await fill(el, v, name, L);
        }
      }

      const submitKey = order.side === 'buy' ? 'buySubmit' : 'sellSubmit';
      const btn = resolve(submitKey, sel);
      if (!btn) throw new Error(`${order.side === 'buy' ? 'Buy/Long' : 'Sell/Short'} button not found. Pick it on the options page.`);
      if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') throw new Error(noSize ? 'Submit button is disabled. Set the size on the Cwallet page first (and check your balance).' : 'Submit button is disabled (balance? minimum size?)');

      if (cfg.dryRun) {
        highlight(btn, 'DRY RUN: would click here', 8000);
        L(`DRY RUN: stopped before clicking "${norm(btn.innerText)}"` + took());
        return { ok: true, dryRun: true, log };
      }

      const beforeSubmit = visibleNow();
      // Remember the form now: after the click Cwallet shows a spinner in the Buy/Sell button, and
      // looking the form up again could find the "Buy" tag inside the confirm window instead.
      const formEl = formAnchor(sel);
      click(btn);
      L(`Clicked "${norm(btn.innerText)}"`);
      if (cfg.autoConfirm === false) {
        L('Left the confirm window for you to click on Cwallet' + took());
        return { ok: true, needsConfirm: true, log };
      }
      // Cwallet's "confirm order" window: a picked button, a dialog, or whatever window just opened
      const CONFIRM_ONLY_RE = /^(confirm|confirm\s*order|ok|yes|확인|确认)$/i;
      const CONFIRM_RE = /^(confirm|confirm\s*order|ok|yes|submit|place\s*order|buy|sell|buy\s*\/\s*long|sell\s*\/\s*short|buy\s*\(long\)|sell\s*\(short\)|open\s*(long|short)|long|short|확인|确认)$/i;
      let conf = null;
      await waitFor(() => {
        if (sel.confirmButton) return (conf = resolve('confirmButton', sel));
        // never the order form itself (that would place the order twice)
        const notForm = w => w && !w.contains(btn) && !(formEl && w.contains(formEl));
        let win = openedWindow(beforeSubmit);
        if (!notForm(win)) win = null;
        if (!win) win = confirmWindowByTitle(notForm);
        let inWin = null;
        if (win) {
          inWin = findByText(CONFIRM_ONLY_RE, { root: win, last: true, buttonOnly: true }) || findByText(CONFIRM_ONLY_RE, { root: win, last: true })
            || findByText(CONFIRM_RE, { root: win, last: true, buttonOnly: true }) || findByText(CONFIRM_RE, { root: win, last: true });
          // a "Buy"/"Sell" button only counts in a window that is clearly an order confirmation
          if (inWin && /^(buy|sell|long|short|open)/i.test(textOf(inWin)) && !/confirm|order|are you sure|place|price|amount|size|qty|quantity/i.test(win.innerText || '')) inWin = null;
        }
        conf = inWin || resolve('confirmButton', sel);
        return conf;
      }, 6000); // Cwallet checks the order with its server first (spinner in the button)
      if (conf) {
        if (conf.disabled || conf.getAttribute('aria-disabled') === 'true') await waitFor(() => !conf.disabled && conf.getAttribute('aria-disabled') !== 'true', 2000);
        click(conf);
        L(`Confirmed the order window ("${norm(conf.innerText) || 'Confirm'}")`);
        await sleep(d);
      } else {
        L('No confirm window appeared');
      }
      const msgs = pageMessages();
      if (msgs.length) L('Cwallet says: ' + msgs.join(' | '));
      L('Done' + took());
      return { ok: true, log };
    } catch (e) {
      return { ok: false, error: e.message, log };
    } finally {
      busy = false;
    }
  }

  // ---------- test (options page "Test") ----------
  function testElements(selectors, keys) {
    const out = {};
    for (const key of keys) {
      try {
        const via = selectors[key] ? 'selector' : 'auto';
        if (key === 'lastPrice') {
          const p = readPrice(selectors);
          out[key] = { found: !!p, via: selectors[key] ? 'selector' : 'auto', text: p ? `price ${p.price} (${p.from})` : '' };
          continue;
        }
        if (key === 'balanceText') {
          const b = readBalance(selectors, resolve('sizeInput', selectors));
          out[key] = { found: !!b, via, text: b ? `balance = ${b.value}  (${b.text.slice(0, 40)})` : '' };
          continue;
        }
        const el = key === 'percentSlider' ? findSlider(selectors, formAnchor(selectors)) : resolve(key, selectors);
        out[key] = { found: !!el, via: selectors[key] ? 'selector' : 'auto', text: el ? (el.matches('input,textarea') ? inputLabel(el).slice(0, 60) : textOf(el).slice(0, 60)) : '' };
        if (el) highlight(el, key, 5000, selectors[key] ? '#22c55e' : '#f0b90b');
      } catch (e) {
        out[key] = { found: false, via: 'selector', error: e.message };
      }
    }
    return out;
  }

  // ---------- element picker ----------
  let picker = null;

  function cssPath(el) {
    const unique = s => { try { return document.querySelectorAll(s).length === 1; } catch { return false; } };
    const stableId = id => id && !/\d{3,}|[:]/.test(id);
    if (stableId(el.id) && unique('#' + CSS.escape(el.id))) return '#' + CSS.escape(el.id);
    for (const a of ['data-testid', 'data-test', 'data-cy', 'name', 'placeholder', 'aria-label']) {
      const v = el.getAttribute(a);
      if (v) {
        const s = `${el.tagName.toLowerCase()}[${a}="${CSS.escape(v)}"]`;
        if (unique(s)) return s;
      }
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      let part = node.tagName.toLowerCase();
      if (stableId(node.id)) { parts.unshift('#' + CSS.escape(node.id)); if (unique(parts.join(' > '))) return parts.join(' > '); parts.shift(); }
      const cls = [...node.classList].filter(c =>
        !/^(active|selected|hover|focus|focused|checked|disabled|open|is-.*)$/i.test(c) &&
        !/^(css|sc|jsx|emotion)-/.test(c) &&
        !/[_-](?=[a-z0-9]*\d)[a-z0-9]{5,}$/i.test(c)).slice(0, 2);
      if (cls.length) part += '.' + cls.map(c => CSS.escape(c)).join('.');
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter(c => c.tagName === node.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      if (unique(parts.join(' > '))) return parts.join(' > ');
      node = parent;
    }
    return parts.join(' > ');
  }

  function refine(el, kind) {
    if (kind === 'input') {
      if (el.matches('input, textarea')) return el;
      return el.querySelector('input, textarea') || el.parentElement?.querySelector('input, textarea') || el;
    }
    if (kind === 'text') return el;
    return el.closest('button, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], label, a') || el;
  }

  function stopPicker() {
    if (!picker) return;
    picker.cleanup();
    picker = null;
  }

  function startPicker(key, label, kind) {
    stopPicker();
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #2aabee;background:rgba(42,171,238,.15);border-radius:4px;display:none';
    const banner = document.createElement('div');
    banner.textContent = `Signal Trader: click the "${label}". Press Esc to cancel.`;
    banner.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;background:#111827;color:#fff;font:600 14px/1.4 system-ui,sans-serif;padding:10px 16px;border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.35)';
    document.documentElement.append(box, banner);

    const target = e => refine(e.target, kind);
    const onMove = e => {
      const r = target(e).getBoundingClientRect();
      Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    };
    const block = e => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
    const onClick = e => {
      block(e);
      const el = target(e);
      const selector = cssPath(el);
      stopPicker();
      highlight(el, 'Saved: ' + label, 2500, '#22c55e');
      chrome.runtime.sendMessage({ type: 'PICKED', key, selector, text: (el.matches('input,textarea') ? inputLabel(el) : textOf(el)).slice(0, 60) }).catch(() => {});
    };
    const onKey = e => { if (e.key === 'Escape') { block(e); stopPicker(); } };
    const evs = [['mousemove', onMove], ['click', onClick], ['mousedown', block], ['mouseup', block], ['pointerdown', block], ['pointerup', block], ['keydown', onKey]];
    evs.forEach(([t, f]) => window.addEventListener(t, f, true));
    picker = { cleanup: () => { evs.forEach(([t, f]) => window.removeEventListener(t, f, true)); box.remove(); banner.remove(); } };
  }

  // ---------- messages from background ----------
  // Undo any sideways scroll left behind by Cwallet's own focus handling.
  function keepScroll(promise) {
    const x = window.scrollX;
    const restore = () => { if (window.scrollX !== x) window.scrollTo(x, window.scrollY); };
    return Promise.resolve(promise).finally(restore);
  }

  // ---------- wait for the entry zone ----------
  // The background sends the zones of the signals that wait for their price (WATCH_SYNC). The page's own
  // price is checked whenever the page changes (and every 500 ms); inside a zone ± gap -> ZONE_HIT.
  let watches = [], watchSel = {}, priceEl = null, lastCheck = 0, lastTick = 0, watchTimer = null, watchObs = null;

  function readPrice(sel, ref) {
    const ok = v => Number.isFinite(v) && v > 0 && (!ref || Math.abs(v - ref) / ref < 0.05);
    const fromEl = el => numIn(norm(el.innerText || el.textContent).replace(/mark\s*price|last\s*price|usdt?/gi, ''));
    if (sel && sel.lastPrice) {
      const el = resolve('lastPrice', sel);
      if (el && ok(fromEl(el))) return { price: fromEl(el), from: 'picked price' };
    }
    if (priceEl && priceEl.isConnected && isVisible(priceEl) && ok(fromEl(priceEl))) return { price: fromEl(priceEl), from: 'mark price' };
    priceEl = null;
    // header "Mark Price" with its number (the top-most one: the positions table also has a "Mark Price" column)
    const labels = [...document.querySelectorAll('div, span, p, label, th, dt')]
      .filter(e => e.children.length === 0 && /^mark\s*price$/i.test(norm(e.textContent)) && isVisible(e))
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    for (const lab of labels) {
      for (let n = lab.parentElement, i = 0; n && n !== document.body && i < 3; n = n.parentElement, i++) {
        const t = norm(n.innerText);
        if (t.length > 40) break;
        const leaf = [...n.querySelectorAll('*')].find(x => x.children.length === 0 && x !== lab && /^[\d,]+(\.\d+)?$/.test(norm(x.textContent)) && isVisible(x));
        if (leaf && ok(numIn(leaf.textContent))) { priceEl = leaf; return { price: numIn(leaf.textContent), from: 'mark price' }; }
      }
    }
    // the big last price in the middle of the order book ("3,707.83 USDT")
    const big = [...document.querySelectorAll('div, span, p')].filter(e => e.children.length <= 1 && /^[\d,]+\.\d+\s*(usdt)?$/i.test(norm(e.textContent)) && isVisible(e))
      .map(e => ({ e, f: parseFloat(getComputedStyle(e).fontSize) || 0 })).sort((a, b) => b.f - a.f)[0];
    if (big && big.f >= 15 && ok(numIn(big.e.textContent))) return { price: numIn(big.e.textContent), from: 'last price' };
    const t = (document.title.match(/[\d,]+\.\d+/) || [])[0];
    if (t && ok(numIn(t))) return { price: numIn(t), from: 'page title' };
    return null;
  }

  function checkZones() {
    if (!watches.length) return;
    const now = Date.now();
    if (now - lastCheck < 250) return;
    lastCheck = now;
    const ref = (watches[0].low + watches[0].high) / 2;
    const p = readPrice(watchSel, ref);
    if (!p) return;
    if (now - lastTick > 5000) { lastTick = now; chrome.runtime.sendMessage({ type: 'PRICE_TICK', price: p.price, from: p.from }).catch(() => {}); }
    for (const w of [...watches]) {
      if (Math.abs(p.price - (w.low + w.high) / 2) / ref > 0.05) continue; // another symbol's zone
      const lo = Math.min(w.low, w.high) - w.gap, hi = Math.max(w.low, w.high) + w.gap, b = Number(w.better) || 0;
      // a better price also counts (BUY lower, SELL higher), up to `better` points past the window, never at the SL
      const inside = w.side === 'sell'
        ? p.price >= lo && p.price <= hi + b && !(w.sl && p.price >= w.sl)
        : p.price <= hi && p.price >= lo - b && !(w.sl && p.price <= w.sl);
      if (inside) {
        watches = watches.filter(x => x.id !== w.id);
        chrome.runtime.sendMessage({ type: 'ZONE_HIT', id: w.id, price: p.price, from: p.from }).catch(() => {});
      }
    }
  }

  function setWatches(list, selectors) {
    watches = Array.isArray(list) ? list : [];
    if (selectors) watchSel = selectors;
    if (watches.length && !watchTimer) {
      watchTimer = setInterval(checkZones, 500);
      watchObs = new MutationObserver(checkZones); // page updates run even when timers are slowed in a background tab
      watchObs.observe(document.body, { subtree: true, childList: true, characterData: true });
    } else if (!watches.length && watchTimer) {
      clearInterval(watchTimer); watchTimer = null;
      if (watchObs) { watchObs.disconnect(); watchObs = null; }
    }
    checkZones();
  }
  try { chrome.runtime.sendMessage({ type: 'GET_WATCHES' }).then(r => r && r.watches && setWatches(r.watches, r.selectors)).catch(() => {}); } catch { /* not in the extension */ }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg.type) {
      case 'PING':
        sendResponse({ ok: true, url: location.href });
        return;
      case 'WATCH_SYNC':
        setWatches(msg.watches, msg.selectors);
        sendResponse({ ok: true, watching: watches.length });
        return;
      case 'READ_PRICE':
        sendResponse({ ok: true, ...(readPrice(msg.selectors || watchSel, msg.ref) || { price: null }) });
        return;
      case 'EXECUTE_ACTION':
        keepScroll(executeAction(msg.action, msg.cfg || {})).then(sendResponse);
        return true;
      case 'EXECUTE_ORDER':
        keepScroll(executeOrder(msg.order, msg.cfg)).then(sendResponse);
        return true;
      case 'SET_LEVERAGE': {
        const log = [];
        keepScroll(stepLeverage(msg.leverage, msg.selectors || {}, Number(msg.stepDelay) || 400, m => log.push(m)))
          .then(() => sendResponse({ ok: true, log }), e => sendResponse({ ok: false, error: e.message, log }));
        return true;
      }
      case 'START_PICKER':
        startPicker(msg.key, msg.label, msg.kind);
        sendResponse({ ok: true });
        return;
      case 'TEST_ELEMENTS':
        sendResponse({ ok: true, results: testElements(msg.selectors || {}, msg.keys || []) });
        return;
    }
  });
})();
