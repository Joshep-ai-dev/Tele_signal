// Reads TaniaSmart's live XAUUSD quote and can save a user-picked quote element.
(() => {
  if (window.__tsTaniaLoaded) return;
  window.__tsTaniaLoaded = true;
  const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = el => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05;
  };
  const priceValues = text => {
    const out = [];
    for (const m of String(text || '').matchAll(/(?:^|[^\d])(\d{1,2}(?:,\d{3})+|\d{3,5})(?:\.(\d+))?/g)) {
      const n = Number((m[1] || '').replace(/,/g, '') + (m[2] ? '.' + m[2] : ''));
      if (n >= 500 && n <= 10000) out.push(n);
    }
    return [...new Set(out)];
  };
  function readPrice(selector) {
    if (selector) {
      let el;
      try { el = document.querySelector(selector); } catch { return { ok: false, error: 'TaniaSmart price selector is invalid CSS.' }; }
      if (!visible(el)) return { ok: false, error: 'Picked TaniaSmart price element is not visible.' };
      const vals = priceValues(el.innerText || el.textContent);
      return vals.length ? { ok: true, price: vals[vals.length - 1], from: 'picked TaniaSmart quote' } : { ok: false, error: 'Picked TaniaSmart element has no readable gold price.' };
    }
    const labels = [...document.querySelectorAll('body *')].filter(el => {
      if (!visible(el) || el.children.length > 2) return false;
      const t = norm(el.innerText || el.textContent);
      return /^(?:XAU\s*\/\s*USD|XAUUSD|GOLD\s*\/\s*USD)$/i.test(t);
    }).sort((a, b) => (a.innerText || a.textContent).length - (b.innerText || b.textContent).length);
    for (const label of labels) {
      for (let node = label.parentElement, i = 0; node && node !== document.body && i < 6; node = node.parentElement, i++) {
        const t = norm(node.innerText || node.textContent);
        if (t.length > 160) break;
        const vals = priceValues(t).filter(v => v !== 2026);
        if (vals.length) {
          const bid = t.match(/bid\D{0,12}(\d[\d,]*(?:\.\d+)?)/i);
          const ask = t.match(/ask\D{0,12}(\d[\d,]*(?:\.\d+)?)/i);
          if (bid && ask) {
            const b = Number(bid[1].replace(/,/g, '')), a = Number(ask[1].replace(/,/g, ''));
            if (b >= 500 && a <= 10000 && a >= b) return { ok: true, price: (a + b) / 2, from: 'TaniaSmart bid/ask midpoint' };
          }
          return { ok: true, price: vals[0], from: 'TaniaSmart XAUUSD quote' };
        }
      }
    }
    const titleHasGold = /XAU\s*\/\s*USD|XAUUSD|GOLD\s*\/\s*USD/i.test(document.title);
    if (titleHasGold) {
      const vals = priceValues(document.title);
      if (vals.length) return { ok: true, price: vals[0], from: 'TaniaSmart page title' };
    }
    return { ok: false, error: 'Could not find TaniaSmart’s live XAUUSD quote. In Settings, use “Pick TaniaSmart price” and click its current price.' };
  }
  function cssPath(el) {
    const unique = s => { try { return document.querySelectorAll(s).length === 1; } catch { return false; } };
    if (el.id && !/\d{4,}|:/.test(el.id) && unique('#' + CSS.escape(el.id))) return '#' + CSS.escape(el.id);
    for (const a of ['data-testid', 'data-test', 'data-symbol', 'aria-label', 'title']) {
      const v = el.getAttribute(a);
      if (v) { const s = `${el.tagName.toLowerCase()}[${a}="${CSS.escape(v)}"]`; if (unique(s)) return s; }
    }
    const parts = [];
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      let p = n.tagName.toLowerCase();
      if (n.classList.length) p += '.' + [...n.classList].slice(0, 2).map(CSS.escape).join('.');
      else if (n.parentElement) p += `:nth-child(${[...n.parentElement.children].indexOf(n) + 1})`;
      parts.unshift(p);
      const s = parts.join(' > ');
      if (unique(s)) return s;
    }
    return parts.join(' > ');
  }
  let picker = null;
  function startPicker() {
    if (picker) picker();
    const banner = document.createElement('div');
    banner.textContent = 'Signal Trader: click TaniaSmart’s live XAUUSD price. Press Esc to cancel.';
    banner.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#111827;color:white;padding:10px 14px;border-radius:8px;font:600 13px system-ui;pointer-events:none';
    document.documentElement.appendChild(banner);
    const block = e => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
    const click = e => {
      block(e);
      const target = e.target.closest('span,div,p,td,th,button,[role="button"]') || e.target;
      const selector = cssPath(target);
      cleanup();
      chrome.runtime.sendMessage({ type: 'TANIA_PRICE_PICKED', selector }).catch(() => {});
    };
    const key = e => { if (e.key === 'Escape') { block(e); cleanup(); } };
    function cleanup() {
      document.removeEventListener('click', click, true);
      document.removeEventListener('mousedown', block, true);
      document.removeEventListener('pointerdown', block, true);
      document.removeEventListener('keydown', key, true);
      banner.remove(); picker = null;
    }
    document.addEventListener('click', click, true);
    document.addEventListener('mousedown', block, true);
    document.addEventListener('pointerdown', block, true);
    document.addEventListener('keydown', key, true);
    picker = cleanup;
  }
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'PING_TANIA') { sendResponse({ ok: true }); return; }
    if (msg.type === 'READ_TANIA_PRICE') { sendResponse(readPrice(msg.selector || '')); return; }
    if (msg.type === 'START_TANIA_PRICE_PICKER') { startPicker(); sendResponse({ ok: true }); }
  });
})();
