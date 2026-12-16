/* global TS_DEFAULTS, TS_SELECTOR_KEYS */
const $ = id => document.getElementById(id);
const send = msg => chrome.runtime.sendMessage(msg);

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

let settings = {};
let watch = new Map();   // chats whose messages are read as signals
let allChats = [];       // from "choose from my chats"
let askKind = null;      // what Telegram is asking for: phone | code | password

// ---------- toast ----------
let toastTimer;
function toast(text, err) {
  const t = $('toast');
  t.textContent = text;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast' + (err ? ' err' : ''); }, err ? 4000 : 1600);
}

// ---------- tabs ----------
function showTab(name) {
  for (const b of $('tabs').children) b.classList.toggle('on', b.dataset.tab === name);
  for (const s of document.querySelectorAll('section[data-tab]')) s.classList.toggle('hidden', s.dataset.tab !== name);
  history.replaceState(null, '', '#' + name);
}
$('tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });

// ---------- auto-save ----------
const NUMBER_IDS = ['zoneBetter', 'zoneWidth', 'zoneInset', 'zoneWaitMin', 'alertVolume', 'leverage', 'priceOffset', 'maxSignalAgeSec', 'confirmTimeoutMin', 'dedupeHours', 'stepDelay', 'priceDecimals', 'sizeDecimals'];

function readField(el) {
  if (el.type === 'checkbox') return el.checked;
  if (NUMBER_IDS.includes(el.id)) return el.value === '' ? NaN : Number(el.value);
  return el.value.trim();
}

function checkValue(key, v, s) {
  switch (key) {
    case 'size':
      if (!(Number(v) > 0)) return 'Size must be a number greater than 0';
      if (s.sizeMode === 'percent' && Number(v) > 100) return 'Size % must be 100 or less';
      break;
    case 'sizeMode':
      if (v === 'percent' && Number(s.size) > 100) return 'Size % must be 100 or less. Change the size first.';
      break;
    case 'leverage': if (!(v >= 1)) return 'Leverage must be 1 or more'; break;
    case 'priceOffset': if (!Number.isFinite(v)) return 'Price offset must be a number (0 for none)'; break;
    case 'tradeUrl': if (!/^https:\/\/([a-z0-9-]+\.)*cwallet\.com(\/|$)/i.test(v)) return 'The trading page must be on cwallet.com'; break;
    default:
      if (NUMBER_IDS.includes(key) && !Number.isFinite(v)) return 'Please enter a number';
  }
  return null;
}

async function savePatch(patch, quiet) {
  const r = await send({ type: 'SAVE_SETTINGS', settings: patch });
  if (r && r.settings) settings = r.settings;
  if (r && r.leverageResult) showLeverageResult(r.leverageResult, patch.leverage);
  else if (!quiet) toast('Saved ✓');
  renderDerived();
  return r;
}

for (const el of document.querySelectorAll('[data-save]')) {
  el.addEventListener('change', async () => {
    const key = el.id, v = readField(el);
    const err = checkValue(key, v, { ...settings, [key]: v });
    if (err) { toast(err, true); fillField(el, settings[key]); return; }
    await savePatch({ [key]: v });
  });
}

function fillField(el, v) {
  if (el.type === 'checkbox') el.checked = !!v;
  else el.value = v ?? '';
}

function fill(s) {
  settings = s;
  for (const el of document.querySelectorAll('[data-save]')) fillField(el, s[el.id]);
  for (const id of ['apiId', 'apiHash', 'phone']) if (document.activeElement !== $(id)) $(id).value = s[id] || '';
  watch = new Map((s.watchChats || []).map(c => [String(c.id), c]));
  renderWatch();
  renderSelectors();
  renderDerived();
}

function showLeverageResult(res, lev) {
  const box = $('levMsg');
  if (res.ok) {
    box.classList.add('hidden');
    toast(`Saved · Cwallet set to ${lev}x`);
    return;
  }
  toast('Saved, but leverage was not applied on Cwallet', true);
  const details = [`Error: ${res.error}`, ...(res.log || [])].join('\n');
  box.className = 'banner warn';
  box.replaceChildren(
    h('div', {}, `Leverage not applied on Cwallet: ${res.error}`),
    h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'small', onclick: () => send({ type: 'SAVE_SETTINGS', settings: { leverage: settings.leverage } }).then(r => r && r.leverageResult && showLeverageResult(r.leverageResult, settings.leverage)) }, 'Try again'),
      h('button', { class: 'small', onclick: ev => navigator.clipboard.writeText(details).then(() => { ev.target.textContent = 'Copied ✓'; }) }, 'Copy details')));
}

// things that depend on several settings
function renderDerived() {
  const s = settings;
  renderCloseRules($('closeRules'), s, patch => savePatch(patch));
  for (const id of ['zoneGapField', 'zoneWaitField']) $(id).classList.toggle('hidden', (s.entryMode || 'zone') !== 'zone');
  for (const b of $('modeSeg').children) b.classList.toggle('on', b.dataset.v === s.mode);
  $('liveBanner').classList.toggle('hidden', s.mode !== 'auto');
  $('manualOffsetRow').classList.toggle('hidden', !!s.autoPriceConversion);
  const off = Number(s.priceOffset) || 0;
  const f = n => +(n + off).toFixed(8);
  $('offsetExample').replaceChildren(s.autoPriceConversion
    ? h('span', { class: 'muted' }, 'At order time, Cwallet XAUUSDT − TaniaSmart XAUUSD is added to the signal entry, SL and TP.')
    : off
    ? h('span', { class: 'muted' }, 'Signal ', h('b', {}, 'Sell 3714 – 3718 · SL 3725 · TP 3707'), ' → Cwallet ', h('b', {}, `${f(3714)} – ${f(3718)} · SL ${f(3725)} · TP ${f(3707)}`))
    : h('span', { class: 'muted' }, 'No offset: Cwallet gets the same prices as the signal.'));
}

$('modeSeg').addEventListener('click', e => {
  const b = e.target.closest('button[data-v]'); const v = b && b.dataset.v;
  if (v && v !== settings.mode) savePatch({ mode: v });
});

// ---------- Cwallet page elements ----------
function renderSelectors() {
  const sel = settings.selectors || {};
  const optional = k => /^Optional\b/.test(k.help);
  const row = k => {
    const v = sel[k.key];
    return h('div', { class: 'el-row' },
      h('div', { class: 'txt' },
        h('div', { class: 'name' }, k.label, ' ', v ? h('span', { class: 'badge ok' }, 'picked') : h('span', { class: 'badge' }, 'auto')),
        h('div', { class: 'sel' + (v ? ' code' : ''), title: v || k.help }, v || k.help.replace(/^Optional\.\s*/, ''))),
      h('span', { class: 'test', id: 'found_' + k.key }),
      v ? h('button', { class: 'ghost small', title: 'Forget the picked element and find it automatically', onclick: () => clearSelector(k) }, 'Reset') : null,
      h('button', { class: 'small', onclick: () => pick(k) }, 'Pick'));
  };
  $('selectors').replaceChildren(...TS_SELECTOR_KEYS.filter(k => !optional(k)).map(row));
  $('selectorsOptional').replaceChildren(...TS_SELECTOR_KEYS.filter(optional).map(row));
}

async function clearSelector(k) {
  await savePatch({ selectors: { ...settings.selectors, [k.key]: '' } }, true);
  toast(`${k.label}: back to automatic`);
  renderSelectors();
}

async function pick(k) {
  const r = await send({ type: 'START_PICKER', key: k.key, label: k.label, kind: k.kind });
  if (!r || !r.ok) toast('Could not open the Cwallet tab: ' + ((r && r.error) || 'no answer'), true);
}

$('testAll').addEventListener('click', async () => {
  $('testMsg').textContent = 'Testing… look at the Cwallet tab.';
  const r = await send({ type: 'TEST_ELEMENTS' });
  if (!r || !r.ok) { $('testMsg').textContent = 'Error: ' + ((r && r.error) || 'no answer'); return; }
  let n = 0;
  for (const k of TS_SELECTOR_KEYS) {
    const res = r.results[k.key] || {};
    const el = $('found_' + k.key);
    if (!el) continue;
    if (res.found) n++;
    el.className = 'test ' + (res.found ? 'yes' : 'no');
    el.textContent = res.error ? '✗ error' : res.found ? '✓ found' : 'not visible';
    el.title = res.error || res.text || '';
  }
  $('testMsg').textContent = `${n} of ${TS_SELECTOR_KEYS.length} found. Elements in closed boxes (TP/SL, leverage) show "not visible" until you open them.`;
});

$('copyLastError').addEventListener('click', async () => {
  const { history } = await send({ type: 'GET_STATE' });
  const e = history.find(x => x.status === 'failed');
  if (!e) return toast('No failed order yet');
  const text = [`${new Date(e.time).toLocaleString()} · ${e.summary || ''}`, `Error: ${e.error}`, ...(e.log || [])].join('\n');
  try { await navigator.clipboard.writeText(text); toast('Copied. Paste it in your message to support.'); }
  catch { toast('Clipboard not available', true); }
  $('lastErrorText').textContent = `Last failure: ${e.error}`;
});

$('testAlert').addEventListener('click', async () => {
  const r = await send({ type: 'TEST_ALERT' });
  if (!r || !r.ok) toast('Test alert failed', true);
});

$('openCwallet').addEventListener('click', () => chrome.tabs.create({ url: settings.tradeUrl || 'https://cwallet.com/' }));
$('pickTaniaPrice').addEventListener('click', async () => {
  const r = await send({ type: 'START_TANIA_PRICE_PICKER' });
  if (!r || !r.ok) toast((r && r.error) || 'Open TaniaSmart’s XAUUSD chart first.', true);
  else toast('Click the live XAUUSD price on TaniaSmart.');
});

$('reset').addEventListener('click', async () => {
  if (!confirm('Reset all settings to defaults?\nYour Telegram login, signal sources and picked Cwallet elements are kept.')) return;
  const keep = ['apiId', 'apiHash', 'phone', 'tgSource', 'botToken', 'watchChats', 'selectors'];
  const next = { ...TS_DEFAULTS };
  for (const k of keep) next[k] = settings[k];
  await savePatch(next, true);
  fill(settings);
  toast('Settings reset');
});

// a picked element is saved by the background page: show it right away
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings && changes.settings.newValue) {
    const pickedTania = changes.settings.newValue.taniaPriceSelector;
    settings = changes.settings.newValue;
    if (pickedTania !== undefined) {
      fillField($('taniaPriceSelector'), pickedTania);
      if (pickedTania && pickedTania !== (changes.settings.oldValue || {}).taniaPriceSelector) toast('TaniaSmart price selector saved');
    }
    renderSelectors(); renderDerived();
  }
});

// ---------- Telegram ----------
const STATUS_TEXT = {
  connected: 'Connected', connecting: 'Connecting…', need_phone: 'Waiting for phone number', need_code: 'Waiting for login code',
  need_password: 'Waiting for password', logged_out: 'Not logged in', not_configured: 'Not set up', error: 'Error', idle: 'Starting…'
};
const ASK_TEXT = {
  phone: 'Enter your phone number with country code',
  code: 'Enter the login code Telegram just sent to your Telegram app',
  password: 'Enter your Telegram two-step verification password'
};

function renderTg(tg) {
  tg = tg || { status: 'idle' };
  const ok = tg.status === 'connected', bad = tg.status === 'error' || tg.status === 'logged_out' || tg.status === 'not_configured';
  $('tgDot').className = 'dot ' + (ok ? 'ok' : bad ? 'bad' : 'wait');
  $('tgChipText').textContent = 'Telegram · ' + (STATUS_TEXT[tg.status] || tg.status);
  $('tgChip').title = tg.detail || '';
  $('tgWarn').classList.toggle('hidden', ok);

  $('tgConnected').classList.toggle('hidden', !ok);
  $('tgLoginBox').classList.toggle('hidden', ok);
  if (ok) $('tgWho').textContent = tg.me ? `${tg.me.name}${tg.me.username ? ' · @' + tg.me.username : ''}` : 'Connected';
  $('tgLoginMsg').textContent = tg.status === 'error' ? (tg.detail || 'Error') : tg.status === 'connecting' ? 'Connecting…' : '';
  $('tgLoginMsg').style.color = tg.status === 'error' ? 'var(--red)' : '';

  askKind = /^need_/.test(tg.status) ? tg.status.slice(5) : null;
  $('tgAsk').classList.toggle('hidden', !askKind);
  if (askKind) {
    $('tgAskText').textContent = tg.detail || ASK_TEXT[askKind] || STATUS_TEXT[tg.status];
    $('tgAskInput').type = askKind === 'password' ? 'password' : 'text';
    $('tgAskInput').placeholder = askKind === 'code' ? '12345' : askKind === 'phone' ? '+821012345678' : '';
    if (document.activeElement !== $('tgAskInput')) $('tgAskInput').focus();
  }
}

$('tgLogin').addEventListener('click', async () => {
  const apiId = $('apiId').value.trim(), apiHash = $('apiHash').value.trim();
  const phone = $('phone').value.replace(/[\s-]/g, '');
  $('phone').value = phone;
  if (!apiId || !apiHash) return toast('Enter api_id and api_hash first (from my.telegram.org/apps)', true);
  if (!/^\d+$/.test(apiId)) return toast('api_id must be a number', true);
  if (!/^[0-9a-f]{32}$/i.test(apiHash)) return toast('api_hash must be 32 letters and numbers', true);
  if (!/^\+\d{7,15}$/.test(phone)) return toast('Phone number must start with + and the country code, e.g. +821012345678', true);
  await savePatch({ tgSource: 'account', apiId, apiHash, phone }, true);
  await send({ type: 'TG_LOGIN' });
  toast('Logging in…');
});

async function sendAsk() {
  const value = $('tgAskInput').value.trim();
  if (!value || !askKind) return;
  const r = await send({ type: 'TG_INPUT', kind: askKind, value });
  if (!r || !r.ok) toast((r && r.error) || 'Failed', true);
  $('tgAskInput').value = '';
}
$('tgAskSend').addEventListener('click', sendAsk);
$('tgAskInput').addEventListener('keydown', e => { if (e.key === 'Enter') sendAsk(); });

$('tgLogout').addEventListener('click', async () => {
  if (!confirm('Log out of Telegram in this extension?')) return;
  await send({ type: 'TG_LOGOUT' });
});
$('tgReconnect').addEventListener('click', () => { send({ type: 'TG_RECONNECT' }); toast('Reconnecting…'); });

const TYPE_LABEL = { channel: 'Channel', bot: 'Bot', group: 'Group', supergroup: 'Group', user: 'Person', private: 'Person' };

function renderWatch() {
  const box = $('watchList');
  if (!watch.size) {
    box.replaceChildren(h('div', { class: 'empty' }, 'No signal source yet. Add the signal bot or channel below.'));
    return;
  }
  box.replaceChildren(...[...watch.values()].map(c => h('div', { class: 'source' },
    h('span', { class: 'dot ok' }),
    h('div', { class: 'grow' }, h('div', { class: 'name' }, c.title),
      h('div', { class: 'hint' }, [TYPE_LABEL[c.type] || c.type, c.username ? '@' + c.username : null].filter(Boolean).join(' · '))),
    h('button', { class: 'ghost small', onclick: () => toggleWatch(c, false) }, 'Remove'))));
}

function renderChats() {
  const q = $('chatSearch').value.trim().toLowerCase();
  const list = allChats.filter(c => !q || c.title.toLowerCase().includes(q));
  $('chatList').replaceChildren(...list.slice(0, 300).map(c => {
    const cb = h('input', { type: 'checkbox' });
    cb.checked = watch.has(String(c.id));
    cb.addEventListener('change', () => toggleWatch(c, cb.checked));
    return h('label', { class: 'chat-row' }, cb, h('span', { class: 'grow' }, c.title), h('span', { class: 'badge' }, TYPE_LABEL[c.type] || c.type || ''));
  }));
}

async function toggleWatch(c, on) {
  const id = String(c.id);
  if (on) watch.set(id, { id: c.id, title: c.title, type: c.type, ...(c.username ? { username: c.username } : {}) });
  else watch.delete(id);
  renderWatch(); renderChats();
  await savePatch({ watchChats: [...watch.values()] }, true);
  toast(on ? `Watching "${c.title}"` : `Removed "${c.title}"`);
}

$('loadChats').addEventListener('click', async () => {
  $('chatMsg').textContent = 'Loading…';
  const r = await send({ type: 'TG_CHATS' });
  if (!r || !r.ok) { $('chatMsg').textContent = (r && r.error) || 'Log in to Telegram first.'; return; }
  const order = { channel: 0, bot: 1, group: 2, supergroup: 2, user: 3, private: 3 };
  allChats = (r.chats || []).sort((a, b) => (order[a.type] ?? 3) - (order[b.type] ?? 3));
  $('chatMsg').textContent = allChats.length ? `${allChats.length} chats · tick your signal chats` : 'No chats found.';
  $('chatPicker').classList.toggle('hidden', !allChats.length);
  renderChats();
  $('chatSearch').focus();
});
$('chatSearch').addEventListener('input', renderChats);

async function addByLink() {
  const link = $('addLink').value.trim();
  if (!link) return;
  $('chatMsg').textContent = 'Looking up…';
  const r = await send({ type: 'TG_RESOLVE', link });
  $('chatMsg').textContent = '';
  if (!r || !r.ok) {
    // a chat ID can be saved before logging in; its name is filled in after login
    if (/^-?\d{5,}$/.test(link) && !watch.has(link)) {
      await toggleWatch({ id: link, title: link, type: 'channel' }, true);
      $('addLink').value = '';
      $('chatMsg').textContent = /log in/i.test((r && r.error) || '')
        ? 'Saved. The channel name appears after you log in to Telegram.'
        : `Saved, but ${(r && r.error) || 'Telegram did not find it'}`;
      return;
    }
    toast((r && r.error) || 'Not found', true);
    return;
  }
  await toggleWatch(r.chat, true);
  $('addLink').value = '';
  if (r.chat.type === 'bot') $('chatMsg').textContent = `Open @${r.chat.username || r.chat.title} in Telegram and press START once, so it sends you signals.`;
}
$('addLinkBtn').addEventListener('click', addByLink);
$('addLink').addEventListener('keydown', e => { if (e.key === 'Enter') addByLink(); });

chrome.storage.session.get('tg').then(r => renderTg(r.tg));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.tg) renderTg(changes.tg.newValue);
});

send({ type: 'GET_STATE' }).then(r => {
  fill(r.settings);
  const tab = location.hash.slice(1);
  if (['telegram', 'trading', 'cwallet', 'advanced'].includes(tab)) showTab(tab);
});
