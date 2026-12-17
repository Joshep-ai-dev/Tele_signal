const $ = id => document.getElementById(id);
const send = msg => chrome.runtime.sendMessage(msg);

// Build DOM safely (Telegram text is never inserted as HTML).
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

let state = null;
let liveBasis = null;
let priceReadBusy = false;

const sizeText = o => o.sizeMode === 'none' || o.size == null ? '' : o.sizeMode === 'percent' ? o.size + '%' : o.size;

let toastTimer;
function toast(text, err) {
  const t = $('toast');
  t.textContent = text;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast' + (err ? ' err' : ''); }, err ? 4000 : 1400);
}

function ago(t) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago';
  return new Date(t).toLocaleDateString();
}

const STATUS_LABEL = { pending: 'waiting', queued: 'queued', watching: 'watching', running: 'placing', placed: 'placed', confirm: 'confirm', done: 'done', 'dry-run': 'test', failed: 'failed', invalid: 'invalid', rejected: 'ignored', expired: 'expired' };

// ---------- status ----------
function renderStatus() {
  const { status, settings } = state;
  const tg = status.tg || {};
  const watching = settings.watchChats || [];
  let tgText, tgCls, tgFix = false;
  if (tg.status === 'connected') {
    if (watching.length) { tgText = (watching.length === 1 ? watching[0].title : watching.length + ' sources'); tgCls = 'ok'; }
    else { tgText = 'No signal source'; tgCls = 'bad'; tgFix = true; }
  } else if (tg.status === 'connecting' || !tg.status || tg.status === 'idle') {
    tgText = 'Connecting…'; tgCls = 'wait';
  } else {
    tgText = { error: 'Error', logged_out: 'Not logged in', not_configured: 'Not set up' }[tg.status]
      || (/^need_/.test(tg.status) ? 'Finish logging in' : tg.status);
    tgCls = 'bad'; tgFix = true;
  }
  if (!settings.enabled) { tgText = 'Paused'; tgCls = ''; }
  $('tgDot').className = 'dot ' + tgCls;
  $('tgText').textContent = tgText;
  $('tgText').title = tg.detail || '';
  $('tgFix').classList.toggle('hidden', !tgFix || !settings.enabled);

  const cw = !!status.cwalletTabs;
  $('cwDot').className = 'dot ' + (cw ? 'ok' : 'bad');
  $('cwText').textContent = cw ? 'Page open' : 'Page not open';
  $('cwFix').classList.toggle('hidden', cw);
}

function renderSettings() {
  const s = state.settings;
  $('enabled').checked = s.enabled;
  $('autoConfirm').checked = s.autoConfirm !== false;
  renderCloseRules($('closeRules'), s, patch => save(patch, 'Saved'), { compact: true });
  const n = { auto: 0, ask: 0, ignore: 0 };
  for (const r of TS_CLOSE_RULES) n[s['act' + r.key] || 'ask']++;
  $('rulesSum').replaceChildren(...[[n.auto, 'Auto', 'a'], [n.ask, 'Ask', 'k'], [n.ignore, 'Off', 'o']].filter(x => x[0])
    .flatMap(([c, t, cls], i) => [i ? ' · ' : '', h('span', { class: cls }, h('b', {}, c), ' ' + t)]));
  for (const b of $('mode').children) b.classList.toggle('on', b.dataset.v === s.mode);
  $('liveBanner').classList.toggle('hidden', s.mode !== 'auto');
  $('awakeStatus').textContent = s.mode === 'auto' && s.enabled && s.keepAwake ? ' · Windows sleep prevention active' : '';
  const liveConversion = !!s.autoPriceConversion;
  $('manualOffsetControl').classList.toggle('hidden', liveConversion);
  $('autoOffsetControl').classList.toggle('hidden', !liveConversion);
  for (const id of ['priceOffset']) if (document.activeElement !== $(id)) $(id).value = s[id];
  $('leverageView').textContent = s.leverage + 'x';
  if (document.activeElement !== $('entryMode')) $('entryMode').value = s.entryMode || 'zone';
  const off = Number(s.priceOffset) || 0;
  $('offsetExample').textContent = liveConversion
    ? 'Live difference is applied to entry, SL and TP.'
    : off ? `Offset ${off > 0 ? '+' : ''}${off}: signal 3714 → Cwallet ${+(3714 + off).toFixed(8)}` : 'No price offset';
  renderPriceBasis();
}

function renderPriceBasis(error = '') {
  if (!state?.settings?.autoPriceConversion) {
    $('liveOffset').textContent = 'Manual';
    $('livePriceDetails').textContent = '';
    return;
  }
  if (!liveBasis) {
    $('liveOffset').textContent = '—';
    $('livePriceDetails').textContent = error || 'Reading live prices…';
    return;
  }
  const dp = Number(state.settings.priceDecimals ?? 2);
  const fmt = n => Number(n).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp });
  $('liveOffset').textContent = `${liveBasis.offset >= 0 ? '+' : ''}${fmt(liveBasis.offset)}`;
  $('livePriceDetails').textContent = `TaniaSmart ${fmt(liveBasis.source)} · Cwallet ${fmt(liveBasis.target)}${error ? ' · ' + error : ''}`;
  $('livePriceDetails').title = `Updated ${new Date(liveBasis.at).toLocaleTimeString()}`;
}

async function refreshPriceBasis() {
  if (priceReadBusy || !state?.settings?.autoPriceConversion) return;
  priceReadBusy = true;
  try {
    const r = await send({ type: 'GET_PRICE_BASIS' });
    if (r?.ok) { liveBasis = r; renderPriceBasis(); }
    else if (!liveBasis || Date.now() - liveBasis.at > 10000) renderPriceBasis(r?.error || 'Live prices unavailable.');
    else renderPriceBasis(r?.error || '');
  } catch { renderPriceBasis('Live prices unavailable.'); }
  finally { priceReadBusy = false; }
}

// ---------- history ----------
const zoneText = z => (z.low === z.high ? String(z.low) : `${z.low} – ${z.high}`) + (z.gap ? ` ±${z.gap}` : '');
const zoneOf = z => z.zoneLow != null && (z.zoneLow !== z.low || z.zoneHigh !== z.high) ? ` (zone ${z.zoneLow === z.zoneHigh ? z.zoneLow : z.zoneLow + ' – ' + z.zoneHigh})` : '';
// LIMIT, MARKET, or ZONE (waits for the price in the zone, then market)
function orderType(e) {
  const o = e.orders && e.orders[0];
  if (!o) return null;
  if (o.type === 'limit') return ['LIMIT', 'limit', 'Limit order at ' + o.price];
  if (e.zone || o.zone) return e.zoneHit
    ? ['MARKET', 'market', `Price reached the zone${e.zonePrice ? ' (' + e.zonePrice + ')' : ''}, market order`]
    : ['ZONE', 'zone', 'Waits until the price is in ' + zoneText(e.zone || o.zone) + zoneOf(e.zone || o.zone) + ', then a market order'];
  return ['MARKET', 'market', 'Market order right away'];
}
function orderLine(o) {
  return `${o.type === 'limit' ? 'Limit ' + o.price : o.zone ? 'Enter at ' + zoneText(o.zone) + ' → Market' : 'Market'} · TP ${o.tp} · SL ${o.sl}${sizeText(o) ? ' · ' + sizeText(o) : ''}${o.leverage ? ' · ' + o.leverage + 'x' : ''}`;
}

function copy(text, done) {
  navigator.clipboard.writeText(text).then(() => { toast('Copied'); done && done(); }, () => toast('Clipboard not available', true));
}

function copyOrderText(entry) {
  return entry.orders && entry.orders.length
    ? entry.orders.map((o, i) => [
      entry.orders.length > 1 ? `Order ${i + 1}:` : null,
      `${o.side.toUpperCase()} ${o.symbol} ${o.type === 'limit' ? `LIMIT ${o.price}` : 'MARKET'}`,
      `SL: ${o.sl}`,
      `TP: ${o.tp}`,
      o.leverage ? `Leverage: ${o.leverage}x` : null
    ].filter(Boolean).join('\n')).join('\n\n')
    : entry.text;
}

function renderEntry(e, pending) {
  const sig = e.signal;
  const side = e.type === 'action' ? 'close' : sig ? sig.side : '';
  const box = h('div', { class: 'entry ' + side },
    h('div', { class: 'top' },
      h('span', { class: 'status st-' + e.status }, STATUS_LABEL[e.status] || e.status),
      e.type === 'action' ? h('span', { style: 'color:var(--amber);font-weight:700' }, 'CLOSE') : sig ? h('span', { class: sig.side === 'buy' ? 'side-buy' : 'side-sell' }, sig.side === 'buy' ? 'BUY' : 'SELL') : null,
      (t => t ? h('span', { class: 'otype ' + t[1], title: t[2] }, t[0]) : null)(e.type === 'action' ? null : orderType(e)),
      h('span', { class: 'when', title: e.chat || '' }, (e.chat ? e.chat + ' · ' : '') + ago(e.time)),
      !pending && e.orders && e.orders.length ? h('button', { class: 'icon-btn', title: 'Copy order', 'aria-label': 'Copy order', onclick: () => copy(copyOrderText(e)) }, icon('copy')) : null,
      !pending ? h('button', { class: 'icon-btn', title: 'Remove', 'aria-label': 'Remove', onclick: () => act('DELETE_HISTORY', e.id) }, icon('x')) : null),
    h('div', { class: 'summary' }, e.type === 'action' ? `${e.summary} · ${e.symbol || ''}` : e.summary || (e.text || '').split('\n')[0].slice(0, 80)));
  if (e.type === 'action' && e.text) box.append(h('div', { class: 'orders' }, '“' + String(e.text).replace(/\s+/g, ' ').slice(0, 90) + '”'));

  if (e.orders && e.orders.length) box.append(h('div', { class: 'orders' }, e.orders.map(o =>
    `→ Cwallet${o.offset ? ` (${o.offset > 0 ? '+' : ''}${o.offset})` : ''}: ${orderLine(o)}`).join('\n')));
  if (e.error) box.append(h('div', { class: 'err' }, e.error));

  if (e.status === 'watching' && e.zone) {
    const p = state.price && Date.now() - state.price.time < 30000 ? state.price.value : null;
    const z = e.zone, b = Math.max(0, Number(state.settings.zoneBetter) || 0), sell = sig && sig.side === 'sell';
    const lo = Math.min(z.low, z.high) - (z.gap || 0) - (sell ? 0 : b), hi = Math.max(z.low, z.high) + (z.gap || 0) + (sell ? b : 0);
    const away = p == null ? null : p < lo ? +(lo - p).toFixed(2) : p > hi ? +(p - hi).toFixed(2) : 0;
    box.append(h('div', { class: 'watch' },
      h('span', { class: 'live-dot' }),
      h('span', { class: 'grow' }, 'Waiting for price ', h('b', {}, zoneText(z)), h('span', { class: 'hint' }, zoneOf(z) + (b ? ` · or up to ${b} ${sell ? 'higher' : 'lower'}` : '')),
        p != null ? h('span', { class: 'hint' }, ` · now ${p}${away ? ` (${away} away)` : ''}`) : h('span', { class: 'hint' }, ' · reading Cwallet price…'))),
      h('div', { class: 'actions' },
        h('button', { class: 'green grow', title: 'Do not wait: market order now', onclick: () => act('ENTER_NOW', e.id) }, 'Enter now'),
        h('button', { class: 'danger', title: 'Stop waiting, no order', onclick: () => act('REJECT_PENDING', e.id) }, 'Stop')));
  }

  if (pending) {
    box.append(h('div', { class: 'actions' },
      h('button', { class: 'green grow', onclick: () => act('EXECUTE_PENDING', e.id) }, e.type === 'action' ? 'Do it: ' + e.summary : 'Place order'),
      h('button', { onclick: () => act('REJECT_PENDING', e.id) }, 'Ignore')));
    return box;
  }

  return box;
}

function renderLists() {
  const pend = state.history.filter(e => e.status === 'pending');
  $('pendingPanel').classList.toggle('hidden', !pend.length);
  $('pending').replaceChildren(...pend.map(e => renderEntry(e, true)));
  const rest = state.history.filter(e => e.status !== 'pending').slice(0, 10);
  if (rest.length) $('history').replaceChildren(...rest.map(e => renderEntry(e, false)));
  else $('history').replaceChildren(h('div', { class: 'empty' }, 'Nothing yet. Signals and orders appear here.'));
  $('clear').classList.toggle('hidden', !rest.length);
}

async function refresh() {
  state = await send({ type: 'GET_STATE' });
  renderStatus(); renderSettings(); renderLists();
}

async function act(type, id) { await send({ type, id }); setTimeout(refresh, 300); }

async function save(patch, msg) {
  const r = await send({ type: 'SAVE_SETTINGS', settings: patch });
  if (r && r.settings) { state.settings = r.settings; renderStatus(); renderSettings(); }
  if (r && r.leverageResult && !r.leverageResult.ok) toast('Leverage not applied on Cwallet: ' + r.leverageResult.error, true);
  else if (msg) toast(msg);
}

// ---------- controls ----------
$('enabled').addEventListener('change', e => save({ enabled: e.target.checked }, e.target.checked ? 'Listening to Telegram' : 'Paused'));
const setAllRules = mode => {
  const patch = {};
  for (const r of TS_CLOSE_RULES) if (state.settings['act' + r.key] !== 'ignore') patch['act' + r.key] = mode;
  save(patch, mode === 'auto' ? 'Close messages run automatically' : 'Close messages wait for you');
};
$('rulesAllAuto').addEventListener('click', () => setAllRules('auto'));
$('rulesBox').open = localStorage.getItem('rulesOpen') === '1';
$('pasteBox').open = localStorage.getItem('pasteOpen') === '1';
$('pasteBox').addEventListener('toggle', () => localStorage.setItem('pasteOpen', $('pasteBox').open ? '1' : '0'));
$('rulesBox').addEventListener('toggle', () => localStorage.setItem('rulesOpen', $('rulesBox').open ? '1' : '0'));
$('rulesAllAsk').addEventListener('click', () => setAllRules('ask'));
$('autoConfirm').addEventListener('change', e => save({ autoConfirm: e.target.checked }, e.target.checked ? 'Confirm is clicked automatically' : 'You click Confirm on Cwallet'));
$('mode').addEventListener('click', e => {
  const b = e.target.closest('button[data-v]'); const v = b && b.dataset.v;
  if (!v || v === state.settings.mode) return;
  save({ mode: v }, v === 'auto' ? 'Auto trade on' : 'Ask me first');
});
$('leverageView').addEventListener('click', e => { e.preventDefault(); chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#trading') }); });
$('entryMode').addEventListener('change', e => save({ entryMode: e.target.value }, { zone: 'Waits for the zone, then market', market: 'Market orders right away' }[e.target.value] || 'Limit orders'));
$('priceOffset').addEventListener('change', e => save({ priceOffset: Number(e.target.value) || 0 }, 'Offset saved'));

let parseTimer;
$('manual').addEventListener('input', () => {
  clearTimeout(parseTimer);
  parseTimer = setTimeout(async () => {
    const text = $('manual').value.trim();
    const p = $('preview');
    $('sendManual').disabled = true;
    if (!text) { p.replaceChildren(); return; }
    const r = await send({ type: 'PARSE_ONLY', text });
    if (r.action) {
      p.replaceChildren(h('div', { class: 'ok' }, '✓ Close message: ' + r.action.label));
      $('sendManual').disabled = false;
    } else if (r.orders) {
      p.replaceChildren(h('div', { class: 'ok' }, '✓ ' + r.summary),
        ...r.orders.map(o => h('div', { class: 'order' }, `→ Cwallet ${o.side.toUpperCase()} ${orderLine(o)}`)));
      $('sendManual').disabled = false;
    } else {
      p.replaceChildren(h('div', { class: 'err' }, '✗ ' + (r.error || 'Not a signal')));
    }
  }, 250);
});

$('sendManual').addEventListener('click', async () => {
  const text = $('manual').value.trim();
  if (!text) return;
  const r = await send({ type: 'MANUAL_SIGNAL', text, execute: true });
  if (!r.ok) { $('preview').replaceChildren(h('div', { class: 'err' }, '✗ ' + r.error)); return; }
  $('manual').value = '';
  $('preview').replaceChildren();
  $('sendManual').disabled = true;
  toast('Sent to Cwallet');
  setTimeout(refresh, 300);
});

$('pasteBtn').addEventListener('click', async e => {
  e.preventDefault(); // a button in the accordion header: paste, and open it instead of toggling
  $('pasteBox').open = true;
  let text = '';
  try { text = await navigator.clipboard.readText(); } catch { return toast('Could not read the clipboard', true); }
  if (!text.trim()) return toast('The clipboard is empty', true);
  $('manual').value = text.trim();
  $('manual').dispatchEvent(new Event('input'));
  $('manual').focus();
});
$('clear').addEventListener('click', () => act('CLEAR_HISTORY'));
$('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('tgFix').addEventListener('click', e => { e.preventDefault(); chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#telegram') }); });
$('cwFix').addEventListener('click', e => { e.preventDefault(); chrome.tabs.create({ url: state.settings.tradeUrl || 'https://cwallet.com/' }); });
$('ver').textContent = 'v' + chrome.runtime.getManifest().version;

chrome.storage.onChanged.addListener(() => refresh());
setInterval(() => { if (state) renderLists(); }, 30000); // keep "5m ago" fresh
setInterval(refreshPriceBasis, 2000);
refresh();
