/* global TS_DEFAULTS, TS_SELECTOR_KEYS, TSParser */
importScripts('lib/defaults.js', 'lib/parser.js');

const CWALLET_URLS = ['https://cwallet.com/*', 'https://*.cwallet.com/*'];
const TANIA_URLS = ['https://taniasmart.com/*', 'https://*.taniasmart.com/*'];
const ICON = 'icons/icon128.png';
const MAX_HISTORY = 100;
const TG_KEYS = ['tgSource', 'apiId', 'apiHash', 'phone', 'botToken'];

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- storage helpers ----------
let lock = Promise.resolve();
function withLock(fn) {
  const p = lock.then(fn, fn);
  lock = p.catch(() => {});
  return p;
}

async function getSettings() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  return { ...TS_DEFAULTS, ...settings, selectors: { ...(settings.selectors || {}) } };
}

async function syncKeepAwake(settings = null) {
  const s = settings || await getSettings();
  const shouldKeepAwake = !!(s.keepAwake && s.enabled && s.mode === 'auto');
  try {
    if (shouldKeepAwake) await chrome.power.requestKeepAwake('system');
    else await chrome.power.releaseKeepAwake();
  } catch (e) { console.warn('Could not update Windows keep-awake request:', e); }
}

chrome.runtime.onStartup.addListener(() => syncKeepAwake());
chrome.runtime.onInstalled.addListener(() => syncKeepAwake());
syncKeepAwake();

async function saveSettings(patch) {
  return withLock(async () => {
    const s = await getSettings();
    const next = { ...s, ...patch, selectors: { ...s.selectors, ...(patch.selectors || {}) } };
    await chrome.storage.local.set({ settings: next });
    return { prev: s, next };
  });
}

async function getHistory() {
  const { history = [] } = await chrome.storage.local.get('history');
  return history;
}

function addHistory(entry) {
  return withLock(async () => {
    const h = await getHistory();
    h.unshift(entry);
    await chrome.storage.local.set({ history: h.slice(0, MAX_HISTORY) });
    await updateBadge(h);
  });
}

function updateHistory(id, patch) {
  return withLock(async () => {
    const h = await getHistory();
    const e = h.find(x => x.id === id);
    if (e) Object.assign(e, patch);
    await chrome.storage.local.set({ history: h });
    await updateBadge(h);
    return e;
  });
}

async function updateBadge(h) {
  const n = h.filter(e => e.status === 'pending').length;
  if (!n) sound('stop');
  await chrome.action.setBadgeText({ text: n ? String(n) : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
}

async function expirePending() {
  const s = await getSettings();
  const h = await getHistory();
  const limit = Number(s.confirmTimeoutMin) * 60e3, zoneLimit = Number(s.zoneWaitMin || 15) * 60e3;
  let watchGone = false;
  for (const e of h) {
    if (e.status === 'pending' && Date.now() - e.time > limit) {
      await updateHistory(e.id, { status: 'expired' });
      chrome.notifications.clear('sig_' + e.id);
    }
    if (e.status === 'watching' && Date.now() - (e.watchSince || e.time) > zoneLimit) {
      await updateHistory(e.id, { status: 'expired', error: `The price did not reach the entry window in ${s.zoneWaitMin || 15} min, no order placed` });
      watchGone = true;
    }
  }
  if (watchGone) await syncWatches();
}

// Signals still waiting for "Place order" follow the current order settings: rebuild their orders when
// the entry type (zone / limit / market), TP choice, offset or leverage changes.
const ORDER_KEYS = ['entryMode', 'zoneWidth', 'zoneInset', 'tpMode', 'priceOffset', 'priceDecimals', 'leverage'];
async function rebuildPending(s) {
  await withLock(async () => {
    const { history = [] } = await chrome.storage.local.get('history');
    let changed = false;
    for (const e of history) {
      if (e.status !== 'pending' || e.type === 'action' || !e.signal) continue;
      try {
        const settings = orderSettings(s, e.text, e);
        if (s.autoPriceConversion && e.priceBasis && !isCopiedOrder(e.text)) settings.priceOffset = e.priceBasis.offset;
        const orders = TSParser.buildOrders(e.signal, settings);
        e.orders = orders;
        e.zone = orders[0] && orders[0].zone ? orders[0].zone : null;
        changed = true;
      } catch (err) { console.warn('rebuild', e.id, err); }
    }
    if (changed) await chrome.storage.local.set({ history });
  });
}

// ---------- waiting for the entry zone ----------
const zoneText = z => z ? (z.low === z.high ? String(z.low) : `${z.low} – ${z.high}`) + (z.gap ? ` (±${z.gap})` : '') : '';

async function getWatches() {
  const s = await getSettings();
  const better = Math.max(0, Number(s.zoneBetter) || 0);
  return (await getHistory()).filter(e => e.status === 'watching' && e.zone)
    .map(e => ({ id: e.id, side: e.signal.side, symbol: e.signal.symbol, low: e.zone.low, high: e.zone.high, gap: Number(e.zone.gap) || 0,
      better, sl: Number(e.orders && e.orders[0] && e.orders[0].sl) || null }));
}
// tell every Cwallet tab which zones to watch
async function syncWatches() {
  const [watches, s, tabs] = await Promise.all([getWatches(), getSettings(), chrome.tabs.query({ url: CWALLET_URLS })]);
  for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: 'WATCH_SYNC', watches, selectors: s.selectors }, { frameId: 0 }).catch(() => {});
  return watches;
}
async function zoneHit(id, price, from) {
  const ok = await withLock(async () => {
    const { history = [] } = await chrome.storage.local.get('history');
    const e = history.find(x => x.id === id);
    if (!e || e.status !== 'watching') return false;
    e.status = 'queued'; e.zoneHit = Date.now(); e.zonePrice = price;
    e.log = [...(e.log || []), `Price ${price}${from ? ' (' + from + ')' : ''} reached the entry window ${zoneText(e.zone)}${typeof price === 'number' && (price < e.zone.low || price > e.zone.high) ? ' (better price)' : ''}`];
    await chrome.storage.local.set({ history });
    return true;
  });
  if (!ok) return false;
  await syncWatches();
  queueExecute(id);
  return true;
}

function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

function describe(sig) {
  const entry = sig.entryLow === null ? 'market' : sig.entryLow === sig.entryHigh ? sig.entryLow : `${sig.entryLow}-${sig.entryHigh}`;
  return `${sig.side.toUpperCase()} ${sig.symbol} @ ${entry} | SL ${sig.sl} | TP ${sig.tps.join(' / ')}`;
}

// Text made by the side panel's "Copy order" button: its prices are Cwallet prices,
// already shifted by the price offset, so the offset must not be added again.
function isCopiedOrder(text) {
  return /^(BUY|SELL) \S+ (LIMIT [\d.]+|MARKET)\s*$/m.test(String(text || '')) && /^SL: [\d.]+\s*$/m.test(String(text || ''));
}
// a pasted "Copy order" is placed exactly as written: no offset, LIMIT stays a limit order, MARKET is placed now
function orderSettings(s, text, origin) {
  if (isCopiedOrder(text)) return { ...s, priceOffset: 0, entryMode: /^(BUY|SELL) \S+ LIMIT /m.test(text) ? 'limit_best' : 'market' };
  if (origin?.source !== 'telegram') return s;
  const channel = (s.watchChats || []).find(c => String(c.id) === String(origin.chatId));
  const username = String(origin.username ?? channel?.username ?? '').replace(/^@/, '').toLowerCase();
  const title = String(channel?.title || origin.chat || '').trim().toLowerCase();
  if (username === 'forexsignals' || username === 'goldsnipers11' || username === 'goldmepips' || (!username && title === 'gold snipers')) {
    return { ...s, tpMode: 'tp3' };
  }
  return s;
}

function hasExplicitXauSymbol(text) {
  // Do not let defaultSymbol turn a signal for another instrument into gold.
  return /(?<![A-Z0-9])(?:XAU\s*\/\s*USD|XAUUSD|XAU|GOLD)(?![A-Z0-9])/i.test(String(text || '').normalize('NFKC'));
}

function formatXauSignal(sig) {
  const entry = sig.entryLow === null ? '' : ` ${sig.entryLow === sig.entryHigh ? sig.entryLow : `${sig.entryLow}-${sig.entryHigh}`}`;
  return `XAUUSD ${sig.side.toUpperCase()}${entry}\n\nSL: ${sig.sl}  \nTP: ${sig.tps.join(' / ')}  \n🔥VIP Trade - Long Term trade`;
}

// ---------- Telegram connection (runs in the offscreen document) ----------
let loginRequested = false;
let creatingOffscreen = null;

async function ensureOffscreen() {
  const ctx = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (ctx.length) return false;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen.createDocument({
      url: 'offscreen/offscreen.html',
      reasons: ['WORKERS'],
      justification: 'Keeps the Telegram connection open to receive trading signals.'
    }).finally(() => { creatingOffscreen = null; });
  }
  await creatingOffscreen;
  return true; // a new document starts by itself (TG_OFFSCREEN_READY)
}

async function tgConfig() {
  const s = await getSettings();
  const { tgSession = '' } = await chrome.storage.local.get('tgSession');
  return {
    tgSource: s.tgSource, apiId: s.apiId, apiHash: s.apiHash, phone: s.phone, botToken: s.botToken,
    watchIds: (s.watchChats || []).map(c => String(c.id)),
    watchChats: s.watchChats || [],
    session: tgSession,
    login: loginRequested
  };
}

async function toOffscreen(cmd, extra = {}) {
  await ensureOffscreen();
  const r = await chrome.runtime.sendMessage({ target: 'offscreen', cmd, ...extra });
  return r || { ok: false, error: 'Telegram connection is not ready, try again' };
}

async function restartTelegram() {
  const created = await ensureOffscreen();
  if (!created) await chrome.runtime.sendMessage({ target: 'offscreen', cmd: 'start', cfg: await tgConfig() });
}

async function setTgStatus(st) {
  await chrome.storage.session.set({ tg: { ...st, at: Date.now() } });
}

// Messages from a watched Telegram chat
async function handleTelegram(msg) {
  const s = await getSettings();
  if (!s.enabled) return { ok: false, error: 'disabled' };
  const channel = (s.watchChats || []).find(c => String(c.id) === String(msg.chatId));
  if (!channel) return { ok: false, error: 'chat not watched' };
  if (!hasExplicitXauSymbol(msg.text)) return { ok: false, error: 'not an explicit XAUUSD signal' };
  const ageSec = msg.date ? Date.now() / 1000 - msg.date : 0;
  const username = String(msg.username ?? channel.username ?? '').replace(/^@/, '').toLowerCase();
  return handleIncoming(msg.text, { source: 'telegram', chat: msg.chat, username, chatId: String(msg.chatId), msgKey: `${msg.chatId}:${msg.msgId}`, ageSec });
}

// ---------- incoming signals ----------
async function handleIncoming(text, meta) {
  const s = await getSettings();
  const sig = TSParser.parseSignal(text, { defaultSymbol: s.defaultSymbol, aliases: TSParser.parseAliases(s.symbolAliases) });
  if (!sig.ok) {
    // not a new signal: maybe a close message ("CLOSE HALF", "MOVE STOP LOSS TO ENTRY"...)
    const act = TSParser.parseAction(text, s);
    if (act && (meta.source !== 'telegram' || hasExplicitXauSymbol(text))) return handleAction(text, act, meta, s);
  }
  if (meta.source === 'telegram' && !hasExplicitXauSymbol(text)) return { ok: false, error: 'not an explicit XAUUSD signal' };
  if (meta.source === 'telegram' && sig.symbol !== 'XAUUSDT') return { ok: false, error: 'not XAUUSD' };
  if (!sig.ok) {
    if (sig.looksLikeSignal) {
      await addHistory({ id: newId(), time: Date.now(), source: meta.source, chat: meta.chat, text, status: 'invalid', error: sig.error });
    }
    return { ok: false, error: sig.error, signal: sig };
  }

  if (meta.source === 'telegram') {
    // duplicate check: the same message edited again, or the same signal posted again
    const dup = await withLock(async () => {
      const { seen = {} } = await chrome.storage.local.get('seen');
      const now = Date.now(), hashKeep = Number(s.dedupeHours) * 3600e3;
      for (const k of Object.keys(seen)) if (now - seen[k] > Math.max(hashKeep, 48 * 3600e3)) delete seen[k];
      const hashKey = 'h:' + sig.hash, msgKey = 'm:' + meta.msgKey;
      const isDup = !!seen[msgKey] || (seen[hashKey] && now - seen[hashKey] < hashKeep);
      seen[hashKey] = now;
      seen[msgKey] = now;
      await chrome.storage.local.set({ seen });
      return isDup;
    });
    if (dup) return { ok: false, error: 'duplicate' };

    // too old (PC was asleep, connection was down...)
    if (meta.ageSec > Number(s.maxSignalAgeSec)) {
      await addHistory({ id: newId(), time: Date.now(), source: meta.source, chat: meta.chat, text, signal: sig, summary: describe(sig), status: 'expired', error: `Signal was ${Math.round(meta.ageSec)} s old, not traded` });
      return { ok: false, error: 'too old' };
    }
  }

  let orders, priceBasis = null;
  const buildSettings = orderSettings(s, text, meta);
  try {
    if (s.autoPriceConversion && !isCopiedOrder(text)) {
      priceBasis = await readPriceBasis(s, sig.symbol);
      buildSettings.priceOffset = priceBasis.offset;
    }
    orders = TSParser.buildOrders(sig, buildSettings);
  }
  catch (e) {
    await addHistory({ id: newId(), time: Date.now(), source: meta.source, chat: meta.chat, text, signal: sig, status: 'invalid', error: e.message });
    return { ok: false, error: e.message };
  }

  const autoRun = !!(meta.execute || s.mode === 'auto');
  const zone = orders[0] && orders[0].zone ? orders[0].zone : null;
  const entry = { id: newId(), time: Date.now(), source: meta.source, chat: meta.chat || '', chatId: meta.chatId || 'manual', text, signal: sig, summary: describe(sig), orders, zone, priceBasis, status: autoRun ? 'queued' : 'pending', log: [] };
  if (meta.source === 'telegram') entry.username = meta.username;
  await addHistory(entry);

  if (autoRun) {
    startEntry(entry.id);
  } else {
    chrome.notifications.create('sig_' + entry.id, {
      type: 'basic', iconUrl: ICON, priority: 2, requireInteraction: true,
      title: `New signal: ${sig.side.toUpperCase()} ${sig.symbol}`,
      message: `${formatXauSignal(sig)}\n\nLeverage ${s.leverage}x`,
      buttons: [{ title: 'Place order' }, { title: 'Ignore' }]
    });
    await alertNewSignal(s);
  }
  return { ok: true, id: entry.id, signal: sig, orders };
}

// ---------- open trades per channel ----------
// Cwallet merges all XAUUSDT trades into one position, so the extension remembers which
// channel opened which trade: a close message only acts on its own channel's trade.
const TRADE_KEEP_MS = 48 * 3600e3;
async function getTrades() {
  const { trades = [] } = await chrome.storage.local.get('trades');
  return trades.filter(t => Date.now() - t.time < TRADE_KEEP_MS);
}
function setTrades(fn) {
  return withLock(async () => {
    const trades = fn(await getTrades());
    await chrome.storage.local.set({ trades });
    return trades;
  });
}
const recordTrade = entry => setTrades(tr => [{ id: entry.id, chatId: entry.chatId || 'manual', chat: entry.chat || 'manual', side: entry.signal.side, symbol: entry.signal.symbol, time: Date.now(), open: true }, ...tr].slice(0, 200));
const closeTrades = ids => setTrades(tr => tr.map(t => ids.includes(t.id) ? { ...t, open: false } : t));

// ---------- close messages ----------
const actionLabel = actions => actions.map(a => a.kind === 'sl_to_entry' ? 'Move SL to entry' : a.percent >= 100 ? 'Close all' : `Close ${a.percent}%`).join(' + ');

// Name of a channel without emojis, punctuation and words like "official" / "vip": channels of the
// same trader then share one key (title or @username).
function traderKeys(title, username) {
  const k = v => String(v || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(?:official|officials|vip|free|premium|channel|group|chat)\b/g, ' ').replace(/\s+/g, '')
    .replace(/(?:official|vip|free|premium|channel)$/, '');
  return [k(title), k(username)].filter(x => x.length >= 4);
}
function sameTraderFn(s, meta) {
  const chats = s.watchChats || [];
  const keysOf = (chatId, title) => { const c = chats.find(x => String(x.id) === String(chatId)); return traderKeys(title || (c && c.title), c && c.username); };
  const mineKeys = new Set(keysOf(meta.chatId, meta.chat));
  return t => t.chatId === String(meta.chatId) || keysOf(t.chatId, t.chat).some(k => mineKeys.has(k));
}

async function handleAction(text, act, meta, s) {
  if (meta.source === 'telegram') {
    const dup = await withLock(async () => {
      const { seen = {} } = await chrome.storage.local.get('seen');
      const key = 'm:' + meta.msgKey, was = !!seen[key];
      seen[key] = Date.now();
      await chrome.storage.local.set({ seen });
      return was;
    });
    if (dup) return { ok: false, error: 'duplicate' };
    if (meta.ageSec > Number(s.maxSignalAgeSec)) {
      await addHistory({ id: newId(), time: Date.now(), source: meta.source, chat: meta.chat, text, type: 'action', actions: act.actions, summary: act.label, status: 'expired', error: `Message was ${Math.round(meta.ageSec)} s old, not done` });
      return { ok: false, error: 'too old' };
    }
  }
  // which trade does this message talk about? Only the one its own channel opened.
  const open = (await getTrades()).filter(t => t.open && t.symbol === s.defaultSymbol);
  const fromTelegram = meta.source === 'telegram';
  // A trader's channels ("Tania Trading Academy ☀️" and "Tania Trading Academy 👑") count as one source.
  const sameTrader = sameTraderFn(s, meta);
  const mine = fromTelegram ? open.filter(sameTrader) : open;
  // No trade recorded from this channel (opened by hand, by a pasted signal, from another channel, or before
  // the extension kept a record): still done (automatically when the user chose "auto"), with a warning in the entry.
  const unknown = fromTelegram && !mine.length;
  const side = mine.length ? mine[0].side : null;
  const shared = fromTelegram ? [...new Set(open.filter(t => !sameTrader(t)).map(t => t.chat))] : [];

  const modeOf = a => s['act' + (a.rule || (a.kind === 'sl_to_entry' ? 'SlEntry' : a.percent >= 100 ? 'CloseAll' : 'Partial'))] || 'ask';
  const groups = { auto: [], ask: [] };
  for (const a of act.actions) {
    let m = meta.execute ? 'auto' : modeOf(a);
    if (groups[m]) groups[m].push({ ...a, ...(side ? { side } : {}) });
  }
  if (!groups.auto.length && !groups.ask.length) {
    await addHistory({ id: newId(), time: Date.now(), source: meta.source, chat: meta.chat, text, type: 'action', actions: act.actions, summary: act.label, status: 'rejected', error: 'Ignored (your setting for close messages)' });
    return { ok: false, error: 'ignored by your settings' };
  }
  const ids = [];
  for (const kind of ['auto', 'ask']) {
    const actions = groups[kind];
    if (!actions.length) continue;
    const entry = { id: newId(), time: Date.now(), source: meta.source, chat: meta.chat || '', chatId: meta.chatId || 'manual', text, type: 'action', actions, symbol: s.defaultSymbol,
      summary: actionLabel(actions), tradeIds: mine.map(t => t.id), side, sharedWith: shared, status: kind === 'auto' ? 'queued' : 'pending', log: [],
      ...(unknown ? { error: `No trade from this channel was placed by the extension${shared.length ? ` (open trades come from ${shared.join(', ')})` : ''}. Do it only if the Cwallet position belongs to this signal.` }
        : shared.length ? { error: `The Cwallet position also holds a trade from ${shared.join(', ')}. Closing affects it too.` } : {}) };
    await addHistory(entry);
    ids.push(entry.id);
    if (kind === 'auto') queueExecute(entry.id);
    else {
      chrome.notifications.create('sig_' + entry.id, {
        type: 'basic', iconUrl: ICON, priority: 2, requireInteraction: true,
        title: `Close message: ${entry.summary}`,
        message: (unknown ? 'No trade from this channel! ' : shared.length ? `Shared with ${shared.join(', ')}! ` : '') + `${s.defaultSymbol}${side ? ' ' + side.toUpperCase() : ''} · ${String(text).replace(/\s+/g, ' ').slice(0, 120)}`,
        buttons: [{ title: 'Do it' }, { title: 'Ignore' }]
      });
      await alertNewSignal(s);
    }
  }
  return { ok: true, ids, action: act };
}

// ---------- alerts ("Ask me first") ----------
function sound(cmd, extra = {}) {
  return ensureOffscreen()
    .then(() => chrome.runtime.sendMessage({ target: 'offscreen-sound', cmd, ...extra }))
    .catch(() => null);
}

async function openAlertWindow(demo) {
  const url = chrome.runtime.getURL('alert/alert.html' + (demo ? '?demo=1' : ''));
  const { alertWindowId } = await chrome.storage.session.get('alertWindowId');
  if (alertWindowId != null && !demo) {
    try {
      await chrome.windows.update(alertWindowId, { focused: true, drawAttention: true, state: 'normal' });
      return alertWindowId;
    } catch { /* closed */ }
  }
  const w = await chrome.windows.create({ url, type: 'popup', width: 400, height: 470, focused: true });
  if (!demo) await chrome.storage.session.set({ alertWindowId: w.id });
  return w.id;
}
chrome.windows.onRemoved.addListener(async id => {
  const { alertWindowId } = await chrome.storage.session.get('alertWindowId');
  if (id === alertWindowId) await chrome.storage.session.remove('alertWindowId');
});

async function alertNewSignal(s) {
  if (s.alertSound) {
    sound('play', { kind: 'signal', volume: s.alertVolume, repeat: !!s.alertRepeat, everyMs: 6000, repeatForMs: Number(s.confirmTimeoutMin) * 60e3 });
  }
  if (s.alertWindow) await openAlertWindow(false).catch(e => console.error('alert window:', e));
}

// ---------- execution on Cwallet ----------
let execChain = Promise.resolve();
function queueExecute(id) {
  execChain = execChain.then(() => executeEntry(id)).catch(e => console.error(e));
  return execChain;
}
// A "zone" signal first waits for its price (not in the order queue, so it never waits behind another order);
// everything else goes to the order queue.
async function startEntry(id) {
  const e = (await getHistory()).find(x => x.id === id);
  if (!e || !(e.type !== 'action' && e.zone && !e.zoneHit)) return queueExecute(id);
  if (e.status !== 'pending' && e.status !== 'queued') return;
  chrome.notifications.clear('sig_' + id);
  const s = await getSettings();
  if (Date.now() - e.time > Number(s.confirmTimeoutMin) * 60e3) { await updateHistory(id, { status: 'expired' }); return; }
  await updateHistory(id, { status: 'watching', watchSince: Date.now(), error: null });
  await syncWatches();
  ensureCwalletTab(s, e.signal.symbol).then(syncWatches).catch(err => console.warn('Cwallet tab:', err));
}

async function prepareGoldEntry(tabId, entry, settings, log) {
  const symbol = entry.signal.symbol;
  const open = (await getTrades()).filter(t => t.open && t.symbol === symbol);
  const side = open[0]?.side;
  const owned = open.length > 0 && open.every(t => String(t.chatId) === entry.chatId && t.side === side);
  const tab = await chrome.tabs.get(tabId);
  const [back] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (!tab.active) {
    await chrome.tabs.update(tabId, { active: true });
    await sleep(400);
  }
  try {
    const result = await sendToTab(tabId, {
      type: 'EXECUTE_ACTION',
      action: { kind: 'closeBeforeEntry', percent: 100, owned, side },
      cfg: { symbol, selectors: settings.selectors, stepDelay: settings.stepDelay }
    }, 60000);
    log.push(...(result.log || []));
    if (!result.ok || !result.flat) throw new Error(result.error || 'Could not verify the previous position closed.');
    if (open.length) await closeTrades(open.map(t => t.id));
  } finally {
    if (back && back.id !== tabId) await chrome.tabs.update(back.id, { active: true }).catch(() => {});
  }
}

async function executeEntry(id) {
  const s = await getSettings();
  const entry = (await getHistory()).find(e => e.id === id);
  if (!entry || (entry.status !== 'pending' && entry.status !== 'queued')) return; // queued = runs automatically, no alert
  chrome.notifications.clear('sig_' + id);
  if (!entry.zoneHit && Date.now() - entry.time > Number(s.confirmTimeoutMin) * 60e3) {
    await updateHistory(id, { status: 'expired' });
    return;
  }
  if (entry.type !== 'action' && entry.zone && !entry.zoneHit) return startEntry(id); // waits for the price first
  await updateHistory(id, { status: 'running' });

  const log = [];
  let ok = true, error = null;
  const isAction = entry.type === 'action';
  let needsConfirm = false;
  try {
    const tabId = await ensureCwalletTab(s, isAction ? entry.symbol : entry.signal.symbol);
    if (isAction) {
      // Cwallet's Market Close / TP/SL windows need a visible tab (Chrome pauses drawing in background tabs):
      // show the Cwallet tab while the action runs, then go back to the tab you were on.
      const cwTab = await chrome.tabs.get(tabId);
      const [back] = await chrome.tabs.query({ active: true, windowId: cwTab.windowId });
      if (!cwTab.active) { await chrome.tabs.update(tabId, { active: true }); await sleep(400); }
      try {
        for (const action of entry.actions) {
          const res = await sendToTab(tabId, { type: 'EXECUTE_ACTION', action: { side: entry.side, ...action }, cfg: { selectors: s.selectors, stepDelay: s.stepDelay, symbol: entry.symbol, priceDecimals: s.priceDecimals } }, 60000);
          log.push(...(res.log || []));
          if (!res.ok) { ok = false; error = res.error; log.push('ERROR: ' + res.error); break; }
          await sleep(600);
        }
      } finally {
        if (back && back.id !== tabId) await chrome.tabs.update(back.id, { active: true }).catch(() => {});
      }
    }
    let ordersToExecute = entry.orders || [];
    if (!isAction && s.autoPriceConversion && !isCopiedOrder(entry.text)) {
      const basis = await readPriceBasis(s, entry.signal.symbol, tabId);
      const buildSettings = { ...orderSettings(s, entry.text, entry), priceOffset: basis.offset };
      ordersToExecute = TSParser.buildOrders(entry.signal, buildSettings);
      await updateHistory(id, { orders: ordersToExecute, zone: ordersToExecute[0]?.zone || null, priceBasis: basis });
      log.push(`Live price conversion: TaniaSmart XAUUSD ${basis.source} → Cwallet XAUUSDT ${basis.target}; applied ${basis.offset >= 0 ? '+' : ''}${basis.offset} to entry, SL and TP`);
    }
    if (!isAction && entry.source === 'telegram' && entry.username === 'goldsnipers11') {
      if (!s.enabled || !s.watchChats.some(c => String(c.id) === entry.chatId)) throw new Error('Gold Snipers is no longer watched.');
      if (entry.signal.symbol !== 'XAUUSDT' || !ordersToExecute.length) throw new Error('No valid XAUUSDT order to enter.');
      await prepareGoldEntry(tabId, entry, s, log);
    }
    for (let i = 0; !isAction && i < ordersToExecute.length; i++) {
      if (ordersToExecute.length > 1) log.push(`--- Order ${i + 1} of ${ordersToExecute.length} ---`);
      const res = await sendToTab(tabId, {
        type: 'EXECUTE_ORDER',
        order: ordersToExecute[i],
        cfg: {
          selectors: s.selectors, dryRun: false, stepDelay: s.stepDelay, autoConfirm: s.autoConfirm !== false,
          percentMethod: s.percentMethod, percentTimesLeverage: s.percentTimesLeverage, sizeDecimals: s.sizeDecimals
        }
      }, 90000);
      log.push(...(res.log || []));
      if (!res.ok) { ok = false; error = res.error; log.push('ERROR: ' + res.error); break; }
      if (res.needsConfirm) needsConfirm = true;
      if (i < entry.orders.length - 1) await sleep(1000);
    }
  } catch (e) {
    ok = false; error = e.message; log.push('ERROR: ' + e.message);
  }

  const status = !ok ? 'failed' : isAction ? 'done' : needsConfirm ? 'confirm' : 'placed';
  await updateHistory(id, { status, log, error: needsConfirm ? 'Confirm the order on the Cwallet page' : error, doneAt: Date.now() });
  if (!isAction && ok) await recordTrade(entry);
  if (isAction && entry.tradeIds && entry.tradeIds.length) {
    const closedAll = ok && entry.actions.some(a => a.kind === 'close' && a.percent >= 100);
    const gone = !ok && /No open .* position/.test(error || '');
    if (closedAll || gone) await closeTrades(entry.tradeIds);
  }
  chrome.notifications.create('res_' + id, {
    type: 'basic', iconUrl: ICON, priority: 1,
    title: status === 'failed' ? (isAction ? `FAILED: ${entry.summary}` : 'Order FAILED') : isAction ? `Done on Cwallet: ${entry.summary}` : needsConfirm ? 'Confirm the order on Cwallet' : 'Order placed on Cwallet',
    message: status === 'failed' ? error : entry.summary
  });
  if (s.alertSound) sound('play', { kind: status === 'failed' ? 'failed' : 'placed', volume: s.alertVolume });
}

async function waitTabLoaded(tabId, timeout = 30000) {
  const end = Date.now() + timeout;
  await sleep(500);
  while (Date.now() < end) {
    const t = await chrome.tabs.get(tabId);
    if (t.status === 'complete') return;
    await sleep(300);
  }
}

async function ensureCwalletTab(s, symbol) {
  const hasTemplate = s.tradeUrl.includes('{symbol}');
  const url = s.tradeUrl.replace('{symbol}', encodeURIComponent(symbol || s.defaultSymbol));
  const tabs = await chrome.tabs.query({ url: CWALLET_URLS });
  let tab = tabs.find(t => t.url && t.url.startsWith(url)) || null;

  if (!tab && tabs.length && !hasTemplate) tab = tabs[0];
  if (!tab && tabs.length && hasTemplate) {
    tab = await chrome.tabs.update(tabs[0].id, { url });
    await waitTabLoaded(tab.id);
    await sleep(2500);
  }
  if (!tab) {
    tab = await chrome.tabs.create({ url, active: false });
    await waitTabLoaded(tab.id);
    await sleep(3000);
  }
  await ensureContentScript(tab.id);
  return tab.id;
}

async function ensureContentScript(tabId) {
  try {
    const r = await chrome.tabs.sendMessage(tabId, { type: 'PING' }, { frameId: 0 });
    if (r && r.ok) return;
  } catch { /* not injected yet */ }
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content/cwallet.js'] });
}

async function ensureTaniaContentScript(tabId) {
  try {
    const r = await chrome.tabs.sendMessage(tabId, { type: 'PING_TANIA' }, { frameId: 0 });
    if (r && r.ok) return;
  } catch { /* not injected yet */ }
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content/taniasmart.js'] });
}

async function readPriceBasis(s, symbol, knownCwalletTabId = null, timeout = 15000) {
  if (!/^XAU/i.test(symbol || '')) throw new Error('Live price conversion is only available for XAUUSD signals.');
  const tabs = await chrome.tabs.query({ url: TANIA_URLS });
  const taniaTab = tabs.find(t => t.active) || tabs[0];
  if (!taniaTab) throw new Error('Open TaniaSmart’s XAUUSD chart to read its live price before placing this signal.');
  await ensureTaniaContentScript(taniaTab.id);
  const source = await chrome.tabs.sendMessage(taniaTab.id, { type: 'READ_TANIA_PRICE', selector: s.taniaPriceSelector || '' }, { frameId: 0 });
  if (!source?.ok || !(Number(source.price) > 0)) throw new Error(source?.error || 'Could not read the TaniaSmart XAUUSD quote. Use “Pick on TaniaSmart” in settings to select its price.');

  const cwTabId = knownCwalletTabId || await ensureCwalletTab(s, symbol);
  const target = await sendToTab(cwTabId, { type: 'READ_PRICE', selectors: s.selectors, ref: Number(source.price) }, timeout);
  if (!target?.ok || !(Number(target.price) > 0)) throw new Error(target?.error || 'Could not read the live Cwallet XAUUSDT quote. Open/reload the Cwallet futures page and set its price selector if needed.');
  const offset = Number((Number(target.price) - Number(source.price)).toFixed(Number(s.priceDecimals) || 2));
  return { source: Number(source.price), target: Number(target.price), offset, at: Date.now() };
}

function sendToTab(tabId, msg, timeout = 30000) {
  return Promise.race([
    chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }),
    sleep(timeout).then(() => { throw new Error('Cwallet page did not answer in time'); })
  ]).then(r => r || { ok: false, error: 'No answer from Cwallet page (reload the Cwallet tab)' });
}

async function getStatus() {
  const [cw, sess] = await Promise.all([chrome.tabs.query({ url: CWALLET_URLS }), chrome.storage.session.get('tg')]);
  return { cwalletTabs: cw.length, tg: sess.tg || null };
}

// ---------- messages ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'offscreen' || msg.target === 'offscreen-sound') return;
  (async () => {
    switch (msg.type) {
      // --- from the Telegram connection (offscreen) ---
      case 'TG_OFFSCREEN_READY':
        return { cfg: await tgConfig() };

      case 'TG_CLIENT_STATUS':
        if (msg.status === 'connected' || msg.status === 'logged_out') loginRequested = false;
        await setTgStatus({ status: msg.status, detail: msg.detail, me: msg.me, source: msg.source, watching: msg.watching });
        return { ok: true };

      case 'TG_SESSION':
        await chrome.storage.local.set({ tgSession: msg.session || '' });
        return { ok: true };

      case 'TG_TITLES': {
        const s = await getSettings();
        const watchChats = (s.watchChats || []).map(c => msg.titles[String(c.id)] ? { ...c, title: msg.titles[String(c.id)] } : c);
        await saveSettings({ watchChats });
        return { ok: true };
      }

      case 'TG_CHAT_SEEN': {
        await withLock(async () => {
          const { tgSeenChats = [] } = await chrome.storage.local.get('tgSeenChats');
          const i = tgSeenChats.findIndex(c => c.id === msg.chat.id);
          if (i >= 0 && tgSeenChats[i].title === msg.chat.title) return;
          if (i >= 0) tgSeenChats.splice(i, 1);
          tgSeenChats.unshift(msg.chat);
          await chrome.storage.local.set({ tgSeenChats: tgSeenChats.slice(0, 200) });
        });
        return { ok: true };
      }

      case 'TG_SIGNAL_MESSAGE':
        return handleTelegram(msg);

      // --- from the settings page ---
      case 'TG_LOGIN':
        loginRequested = true;
        await chrome.storage.local.set({ tgSession: '' });
        await restartTelegram();
        return { ok: true };

      case 'TG_INPUT':
        return toOffscreen('input', { kind: msg.kind, value: msg.value });

      case 'TG_LOGOUT':
        loginRequested = false;
        await toOffscreen('logout');
        await chrome.storage.local.set({ tgSession: '' });
        return { ok: true };

      case 'TG_RECONNECT':
        await restartTelegram();
        return { ok: true };

      case 'TG_RESOLVE': {
        const s = await getSettings();
        if (s.tgSource === 'bot') return { ok: false, error: 'Adding by link needs "My Telegram account" mode' };
        return toOffscreen('resolve', { link: msg.link });
      }

      case 'TG_CHATS': {
        const s = await getSettings();
        if (s.tgSource === 'bot') {
          const { tgSeenChats = [] } = await chrome.storage.local.get('tgSeenChats');
          return { ok: true, chats: tgSeenChats };
        }
        return toOffscreen('chats');
      }

      // --- popup / options ---
      case 'MANUAL_SIGNAL':
        return handleIncoming(msg.text, { source: 'manual', chat: 'manual', execute: !!msg.execute });

      case 'PARSE_ONLY': {
        const s = await getSettings();
        const sig = TSParser.parseSignal(msg.text, { defaultSymbol: s.defaultSymbol, aliases: TSParser.parseAliases(s.symbolAliases) });
        let orders = null, error = sig.error;
        if (sig.ok) { try { orders = TSParser.buildOrders(sig, orderSettings(s, msg.text)); } catch (e) { error = e.message; } }
        if (!sig.ok) {
          const act = TSParser.parseAction(msg.text, s);
          if (act) return { signal: sig, action: act, summary: act.label };
        }
        return { signal: sig, orders, error, summary: sig.ok ? describe(sig) : null };
      }

      case 'EXECUTE_PENDING':
        await startEntry(msg.id);
        return { ok: true };

      case 'REJECT_PENDING': {
        const was = (await getHistory()).find(x => x.id === msg.id);
        await updateHistory(msg.id, { status: 'rejected', ...(was && was.status === 'watching' ? { error: 'Stopped by you, no order placed' } : {}) });
        chrome.notifications.clear('sig_' + msg.id);
        await syncWatches();
        return { ok: true };
      }

      case 'GET_WATCHES': {
        const s = await getSettings();
        return { ok: true, watches: await getWatches(), selectors: s.selectors };
      }

      case 'ZONE_HIT':
        return { ok: await zoneHit(msg.id, msg.price, msg.from) };

      case 'ENTER_NOW': { // "Enter now" on a watching entry: skip the wait, market order now
        const e = (await getHistory()).find(x => x.id === msg.id);
        if (!e || e.status !== 'watching') return { ok: false, error: 'not waiting' };
        return { ok: await zoneHit(msg.id, 'now', 'entered by you') };
      }

      case 'PRICE_TICK':
        await chrome.storage.session.set({ price: { value: msg.price, from: msg.from, time: Date.now() } });
        return { ok: true };

      case 'GET_PRICE_BASIS': {
        const s = await getSettings();
        if (!s.autoPriceConversion) return { ok: false, disabled: true, error: 'Live conversion is turned off.' };
        const [cwTabs, taniaTabs] = await Promise.all([chrome.tabs.query({ url: CWALLET_URLS }), chrome.tabs.query({ url: TANIA_URLS })]);
        if (!cwTabs.length) return { ok: false, error: 'Open the Cwallet XAUUSDT futures page.' };
        if (!taniaTabs.length) return { ok: false, error: 'Open TaniaSmart with its XAUUSD price.' };
        const cwTabId = (cwTabs.find(t => t.active) || cwTabs[0]).id;
        try {
          await ensureContentScript(cwTabId);
          return { ok: true, ...(await readPriceBasis(s, s.defaultSymbol, cwTabId, 2500)) };
        }
        catch (e) { return { ok: false, error: e.message }; }
      }

      case 'ALERT_STOP':
        await sound('stop');
        return { ok: true };

      case 'TEST_ALERT': {
        const s = await getSettings();
        const res = await sound('play', { kind: 'signal', volume: s.alertVolume });
        await openAlertWindow(true);
        chrome.notifications.create('test_' + Date.now(), { type: 'basic', iconUrl: ICON, priority: 2, title: 'Test alert', message: 'This is how a new signal is announced.' });
        return { ok: true, sound: res };
      }

      case 'DELETE_HISTORY': {
        const left = await withLock(async () => {
          const { history = [] } = await chrome.storage.local.get('history');
          const next = history.filter(e => e.id !== msg.id);
          await chrome.storage.local.set({ history: next });
          return next;
        });
        await updateBadge(left);
        await syncWatches();
        return { ok: true };
      }

      case 'CLEAR_HISTORY':
        await chrome.storage.local.set({ history: [] });
        await syncWatches();
        await updateBadge([]);
        return { ok: true };

      case 'GET_STATE': {
        await expirePending();
        const [settings, history, status, { price = null } = {}] = await Promise.all([getSettings(), getHistory(), getStatus(), chrome.storage.session.get('price')]);
        await syncKeepAwake(settings);
        return { settings, history, status, price };
      }

      case 'SAVE_SETTINGS': {
        const { prev, next } = await saveSettings(msg.settings);
        await syncKeepAwake(next);
        if (ORDER_KEYS.some(k => String(prev[k]) !== String(next[k]))) await rebuildPending(next);
        if (String(prev.zoneBetter) !== String(next.zoneBetter)) await syncWatches();
        if (TG_KEYS.some(k => String(prev[k]) !== String(next[k]))) {
          await restartTelegram();
        } else if (JSON.stringify(prev.watchChats) !== JSON.stringify(next.watchChats)) {
          await toOffscreen('watch', { watchIds: (next.watchChats || []).map(c => String(c.id)), watchChats: next.watchChats || [] });
        }
        let leverageResult = null;
        if (Object.prototype.hasOwnProperty.call(msg.settings || {}, 'leverage')) {
          const tabs = await chrome.tabs.query({ url: CWALLET_URLS });
          const tab = tabs.find(t => t.active) || tabs[0];
          if (!tab) leverageResult = { ok: false, error: 'Open the Cwallet trading page to apply leverage.' };
          else {
            // Cwallet's leverage window only opens in a visible tab (Chrome pauses drawing in
            // background tabs), so show the Cwallet tab for a moment, then go back.
            const back = sender.tab ? { tabId: sender.tab.id, windowId: sender.tab.windowId } : null;
            try {
              await chrome.tabs.update(tab.id, { active: true });
              await chrome.windows.update(tab.windowId, { focused: true });
              await sleep(400);
              await ensureContentScript(tab.id);
              leverageResult = await sendToTab(tab.id, {
                type: 'SET_LEVERAGE', leverage: next.leverage, selectors: next.selectors, stepDelay: next.stepDelay
              });
            } finally {
              if (back) {
                await sleep(300);
                await chrome.tabs.update(back.tabId, { active: true }).catch(() => {});
                await chrome.windows.update(back.windowId, { focused: true }).catch(() => {});
              }
            }
          }
        }
        return { ok: true, settings: next, leverageResult };
      }

      case 'START_PICKER': {
        const s = await getSettings();
        const tabId = await ensureCwalletTab(s, s.defaultSymbol);
        const tab = await chrome.tabs.update(tabId, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
        await chrome.tabs.sendMessage(tabId, { type: 'START_PICKER', key: msg.key, label: msg.label, kind: msg.kind }, { frameId: 0 });
        return { ok: true };
      }

      case 'START_TANIA_PRICE_PICKER': {
        const tabs = await chrome.tabs.query({ url: TANIA_URLS });
        const tab = tabs.find(t => t.active) || tabs[0];
        if (!tab) return { ok: false, error: 'Open TaniaSmart’s XAUUSD chart first.' };
        await ensureTaniaContentScript(tab.id);
        const active = await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows.update(active.windowId, { focused: true });
        await chrome.tabs.sendMessage(tab.id, { type: 'START_TANIA_PRICE_PICKER' }, { frameId: 0 });
        return { ok: true };
      }

      case 'TANIA_PRICE_PICKED': {
        await saveSettings({ taniaPriceSelector: msg.selector || '' });
        chrome.notifications.create('tania_pick_' + Date.now(), { type: 'basic', iconUrl: ICON, title: 'TaniaSmart price selected', message: msg.selector || '' });
        return { ok: true };
      }

      case 'PICKED': {
        const s = await getSettings();
        await saveSettings({ selectors: { ...s.selectors, [msg.key]: msg.selector } });
        const label = (TS_SELECTOR_KEYS.find(k => k.key === msg.key) || {}).label || msg.key;
        chrome.notifications.create('pick_' + Date.now(), { type: 'basic', iconUrl: ICON, title: `Saved: ${label}`, message: msg.selector });
        return { ok: true };
      }

      case 'TEST_ELEMENTS': {
        const s = await getSettings();
        const tabId = await ensureCwalletTab(s, s.defaultSymbol);
        const tab = await chrome.tabs.update(tabId, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
        return sendToTab(tabId, { type: 'TEST_ELEMENTS', selectors: s.selectors, keys: TS_SELECTOR_KEYS.map(k => k.key) });
      }
    }
    return { ok: false, error: 'unknown message' };
  })().then(sendResponse, e => sendResponse({ ok: false, error: e.message }));
  return true;
});

chrome.notifications.onClicked.addListener(id => {
  if (id.startsWith('sig_')) openAlertWindow(false).catch(() => {});
});

chrome.notifications.onButtonClicked.addListener(async (notifId, btn) => {
  if (!notifId.startsWith('sig_')) return;
  const id = notifId.slice(4);
  if (btn === 0) startEntry(id);
  else { await updateHistory(id, { status: 'rejected' }); chrome.notifications.clear(notifId); }
});

// Keep the Telegram connection alive: re-create the offscreen page if Chrome closed it.
chrome.alarms.onAlarm.addListener(a => {
  if (a.name !== 'tg-keepalive') return;
  ensureOffscreen().catch(() => {});
  expirePending().then(syncWatches).catch(() => {}); // also re-sends the zones after a Cwallet page reload
});
chrome.runtime.onStartup.addListener(() => ensureOffscreen().catch(() => {}));
chrome.runtime.onInstalled.addListener(async () => {
  const { settings: raw = {} } = await chrome.storage.local.get('settings');
  const s = await getSettings();
  // v2.1: one rule per close-message type, from the old three settings
  if (raw.actHalf == null && (raw.closePartialAction || raw.slEntryAction || raw.closeAllAction)) {
    if (raw.closePartialAction) s.actHalf = s.actPartial = raw.closePartialAction;
    if (raw.slEntryAction) s.actSlEntry = raw.slEntryAction;
    if (raw.closeAllAction) s.actCloseAll = raw.closeAllAction;
    s.actBook = raw.bookProfitsClose ? (raw.closePartialAction || 'ask') : 'ignore';
    if (Number(raw.closePartialPct) > 0) s.pctPartial = Number(raw.closePartialPct);
  }
  for (const k of ['closePartialAction', 'slEntryAction', 'closeAllAction', 'closePartialPct', 'bookProfitsClose']) delete s[k];
  delete s.chatFilter; // v1 setting (Telegram Web), no longer used
  if (Number(s.stepDelay) === 400) s.stepDelay = 150; // old default, slower than needed
  if (!raw.zoneV3) { s.zoneWaitMin = 15; s.zoneV3 = true; delete s.zoneGap; } // v2.3: small entry window, 15 min
  if (!raw.zoneMigrated) { if (!raw.entryMode || raw.entryMode === 'limit_best') s.entryMode = 'zone'; s.zoneMigrated = true; } // v2.2: wait for the zone
  s.sizeMode = 'percent'; s.size = '100'; // no size setting: every order uses 100% of the available balance
  await chrome.storage.local.set({ settings: s });
  await chrome.alarms.create('tg-keepalive', { periodInMinutes: 1 });
  await ensureOffscreen();
});
chrome.action.onClicked.addListener(tab => {
  if (tab.windowId != null) chrome.sidePanel.open({ windowId: tab.windowId }).catch(e => console.error('Could not open Signal Trader side panel:', e));
});
ensureOffscreen().catch(() => {});
