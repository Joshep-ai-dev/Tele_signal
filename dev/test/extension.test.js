// End-to-end test of the real extension in headless Chrome.
// Run: node test/extension.test.js   (needs Microsoft Edge - Chrome 137+ no longer loads unpacked extensions from the command line - and internet)
//  1. extension loads, offscreen Telegram page starts
//  2. account mode reaches the real Telegram servers (fake api_id -> Telegram answers API_ID_INVALID)
//  3. bot mode (mocked Bot API): signal in a watched chat -> pending order; other chats / edits ignored
//  4. settings page renders without errors
const { spawn } = require('child_process');
const path = require('path'), os = require('os'), fs = require('fs');
const EXT = path.join(__dirname, '..', '..');
const PORT = 9341;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) { fails++; if (info !== undefined) console.log('   ', JSON.stringify(info, null, 1).slice(0, 1500)); } };

(async () => {
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-ext-'));
  const proc = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run',
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, 'about:blank']);

  let version;
  for (let i = 0; i < 40 && !version; i++) { await sleep(300); try { version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); } catch {} }
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));
  let id = 0; const waiting = new Map(); const errors = [];
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  });
  const cdp = (method, params = {}, sessionId) => new Promise(r => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  const attach = async pred => {
    for (let i = 0; i < 40; i++) {
      const { result } = await cdp('Target.getTargets');
      const t = result.targetInfos.find(pred);
      if (t) {
        const a = await cdp('Target.attachToTarget', { targetId: t.targetId, flatten: true });
        await cdp('Runtime.enable', {}, a.result.sessionId);
        return { session: a.result.sessionId, url: t.url };
      }
      await sleep(300);
    }
    return null;
  };
  const evaluate = async (session, expr) => {
    const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, session);
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || JSON.stringify(r.result.exceptionDetails));
    return r.result?.result?.value;
  };

  // ---- 1. load ----
  const off = await attach(t => t.url.includes('/offscreen/offscreen.html'));
  check('offscreen Telegram page created', !!off);
  const extId = off.url.split('/')[2];
  const sw = await attach(t => t.type === 'service_worker' && t.url === `chrome-extension://${extId}/background.js`);
  check('extension service worker running', !!sw);
  const getTg = () => evaluate(sw.session, `chrome.storage.session.get('tg').then(r => r.tg)`);
  const waitTg = async (pred, ms = 30000) => { const end = Date.now() + ms; let tg; while (Date.now() < end) { tg = await getTg(); if (tg && pred(tg)) return tg; await sleep(400); } return tg; };
  let tg = await waitTg(t => t.status === 'logged_out' || t.status === 'not_configured', 8000);
  check('fresh install reports "not set up"', tg && tg.status === 'not_configured', tg);

  // ---- 2. account mode reaches Telegram ----
  await evaluate(sw.session, `saveSettings({ tgSource: 'account', apiId: '1', apiHash: '0123456789abcdef0123456789abcdef', phone: '+12025550123' })
    .then(() => { loginRequested = true; return restartTelegram(); })`);
  tg = await waitTg(t => t.status === 'error' || /^need_/.test(t.status), 45000);
  check('account login talks to the real Telegram servers (fake api_id rejected by Telegram)', tg && tg.status === 'error' && /API_ID|api.?id/i.test(tg.detail), tg);

  // ---- 3. bot mode with a mocked Bot API ----
  const now = Math.floor(Date.now() / 1000);
  const signal = 'GOLD Sell: 3714 - 3718\nSL: 3725\nTP1: 3707\nTP2: 3690';
  const batches = [
    [ { update_id: 10, channel_post: { message_id: 5, date: now, chat: { id: -100123, title: 'Gold VIP', type: 'channel' }, text: signal } },
      { update_id: 11, channel_post: { message_id: 6, date: now, chat: { id: -100999, title: 'Other chat', type: 'channel' }, text: signal.replace('3725', '3726') } },
      { update_id: 12, edited_channel_post: { message_id: 5, date: now, edit_date: now, chat: { id: -100123, title: 'Gold VIP', type: 'channel' }, text: signal + '\nTP1 hit ✅' } },
      { update_id: 13, channel_post: { message_id: 7, date: now - 3600, chat: { id: -100123, title: 'Gold VIP', type: 'channel' }, text: 'XAUUSD Buy: 3600 - 3605\nSL: 3590\nTP1: 3620' } } ]
  ];
  await evaluate(off.session, `
    window.__calls = [];
    const batches = ${JSON.stringify(batches)};
    window.fetch = async (url, opts) => {
      const method = url.split('/').pop(); const body = JSON.parse(opts.body || '{}');
      window.__calls.push(method + ' ' + JSON.stringify(body));
      const reply = result => new Response(JSON.stringify({ ok: true, result }));
      if (method === 'getMe') return reply({ id: 1, is_bot: true, first_name: 'Signal Bot', username: 'sig_bot' });
      if (body.offset === -1) return reply([{ update_id: 9 }]);
      if (batches.length) return reply(batches.shift());
      return new Promise((res, rej) => opts.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    };`);
  await evaluate(sw.session, `chrome.storage.local.set({ history: [], seen: {} })
    .then(() => saveSettings({ tgSource: 'bot', botToken: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ012345', watchChats: [{ id: '-100123', title: 'Gold VIP', type: 'channel' }], priceOffset: 4 }))
    .then(() => restartTelegram())`);
  tg = await waitTg(t => t.status === 'connected' && t.source === 'bot', 10000);
  check('bot connects', tg && tg.status === 'connected' && tg.me?.username === 'sig_bot', tg);
  await sleep(1500);
  const calls = await evaluate(off.session, 'window.__calls');
  check('bot skips old updates (starts after update 9)', calls.some(c => /getUpdates \{"offset":10/.test(c)), calls);
  const hist = await evaluate(sw.session, `getHistory()`);
  const pending = hist.filter(e => e.status === 'pending');
  check('signal from watched chat -> exactly one pending order', pending.length === 1 && pending[0].chat === 'Gold VIP', hist);
  // ---- alerts for "Ask me first" ----
  const targetsNow = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  check('alert window opened for the new signal', targetsNow.some(t => /alert\/alert\.html/.test(t.url)), targetsNow.map(t => t.url));
  const snd = await evaluate(sw.session, `chrome.runtime.sendMessage({ target: 'offscreen-sound', cmd: 'status' })`);
  check('alert sound playing and repeating', snd && snd.repeating === true && snd.audio === 'running', snd);
  check('price offset applied (+4: zone 3718 – 3722, SELL enters at 3720.5 – 3721.5, then market; SL 3729, TP 3711)', pending[0] && pending[0].orders[0].type === 'market' && pending[0].zone && pending[0].zone.zoneLow === 3718 && pending[0].zone.zoneHigh === 3722 && pending[0].zone.low === 3720.5 && pending[0].zone.high === 3721.5 && pending[0].orders[0].sl === '3729' && pending[0].orders[0].tp === '3711', pending[0]?.orders);
  check('other chat ignored, edit of same message not traded twice', !hist.some(e => e.chat === 'Other chat') && pending.length === 1, hist.map(e => [e.chat, e.status]));
  check('1-hour-old message not traded', hist.some(e => e.status === 'expired' && /old/.test(e.error)), hist.map(e => [e.status, e.error]));
  const seenChats = await evaluate(sw.session, `chrome.storage.local.get('tgSeenChats').then(r => r.tgSeenChats)`);
  check('bot remembers chats it has seen (for "Load my chats")', seenChats && seenChats.length === 2, seenChats);

  // ---- 4. settings page ----
  const page = await attach(t => t.type === 'page');
  await cdp('Page.enable', {}, page.session);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1250, deviceScaleFactor: 1, mobile: false }, page.session);
  errors.length = 0;
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/options/options.html` }, page.session);
  await sleep(1500);
  const shot = await cdp('Page.captureScreenshot', { format: 'png' }, page.session);
  const out = path.join(os.tmpdir(), 'ts-options.png');
  fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  const ui = await evaluate(page.session, `({ chip: document.getElementById('tgChipText').textContent, watch: document.getElementById('watchList').textContent, bot: !!document.getElementById('botBox') || /\\bBot token\\b/.test(document.body.innerText) })`);
  check('settings page shows Telegram connected + watched channel, no bot option', /Connected/.test(ui.chip) && /Gold VIP/.test(ui.watch) && !ui.bot, ui);
  // every tab renders, and auto-save works
  for (const tab of ['trading', 'cwallet', 'advanced']) {
    await evaluate(page.session, `document.querySelector('.tabs button[data-tab="${tab}"]').click()`);
    await sleep(200);
    const shotT = await cdp('Page.captureScreenshot', { format: 'png' }, page.session);
    fs.writeFileSync(path.join(os.tmpdir(), `ts-options-${tab}.png`), Buffer.from(shotT.result.data, 'base64'));
  }
  await evaluate(page.session, `(() => { const el = document.getElementById('priceOffset'); el.value = '5'; el.dispatchEvent(new Event('change')); })()`);
  await sleep(500);
  const saved = await evaluate(sw.session, `getSettings().then(s => s.priceOffset)`);
  check('settings auto-save (price offset 5)', saved === 5, saved);
  const reparse = await evaluate(page.session, `Promise.all([
    chrome.runtime.sendMessage({ type: 'PARSE_ONLY', text: 'SELL XAUUSDT LIMIT 3696.37\\nSL: 3706.37\\nTP: 3676.37\\nLeverage: 20x' }),
    chrome.runtime.sendMessage({ type: 'PARSE_ONLY', text: 'XAUUSD Sell: 3714 - 3718\\nSL: 3725\\nTP1: 3707' })
  ]).then(([a, b]) => ({ copied: a.orders && a.orders[0], signal: b.orders && b.orders[0] }))`);
  check('pasted "Copy order" text keeps its prices (offset not added twice)', reparse.copied && reparse.copied.price === '3696.37' && reparse.copied.sl === '3706.37' && reparse.copied.tp === '3676.37', reparse);
  check('a Telegram-style signal still gets the offset (+5)', reparse.signal && reparse.signal.zone && reparse.signal.zone.zoneHigh === 3723 && reparse.signal.sl === '3730', reparse);
  const byId = await evaluate(page.session, `(async () => {
    document.querySelector('.tabs button[data-tab="telegram"]').click();
    for (const id of ['-1003136521125', '-1003770637764']) {
      document.getElementById('addLink').value = id;
      document.getElementById('addLinkBtn').click();
      await new Promise(r => setTimeout(r, 700));
    }
    const shown = document.getElementById('watchList').innerText;
    const saved = (await chrome.runtime.sendMessage({ type: 'GET_STATE' })).settings.watchChats.map(c => c.id);
    for (const b of [...document.querySelectorAll('#watchList .source')].filter(x => /-100/.test(x.innerText))) { b.querySelector('button').click(); await new Promise(r => setTimeout(r, 400)); }
    return { shown, saved };
  })()`);
  // ---- close messages: only for the channel that opened the trade ----
  const multi = await evaluate(page.session, `(async () => {
    const tg = (chatId, chat, msgId, text) => chrome.runtime.sendMessage({ type: 'TG_SIGNAL_MESSAGE', chatId, chat, msgId, text, date: Math.floor(Date.now() / 1000) });
    await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: { watchChats: [{ id: '-100123', title: 'Gold VIP', type: 'channel' }, { id: '-100777', title: 'Tania', type: 'channel' }], actHalf: 'auto', actPartial: 'auto' } });
    const out = {};
    // Tania has no open trade yet
    out.noTrade = await tg('-100777', 'Tania', 1, 'XAUUSD CLOSE PARTIAL 107+ PIPS PROFIT');
    // Gold VIP has an open BUY trade
    await chrome.storage.local.set({ trades: [{ id: 't1', chatId: '-100123', chat: 'Gold VIP', side: 'buy', symbol: 'XAUUSDT', time: Date.now(), open: true }] });
    out.mine = await tg('-100123', 'Gold VIP', 2, 'XAUUSD: CLOSE HALF FOR 51+ PIPS PROFIT ✅✅\\nMOVE STOP LOSS TO ENTRY');
    // both channels have open trades -> the position is shared -> always ask
    await chrome.storage.local.set({ trades: [{ id: 't1', chatId: '-100123', chat: 'Gold VIP', side: 'buy', symbol: 'XAUUSDT', time: Date.now(), open: true }, { id: 't2', chatId: '-100777', chat: 'Tania', side: 'buy', symbol: 'XAUUSDT', time: Date.now(), open: true }] });
    out.shared = await tg('-100777', 'Tania', 3, 'XAUUSD CLOSE PARTIAL 107+ PIPS PROFIT');
    const st = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
    out.hist = st.history.filter(e => e.type === 'action').map(e => ({ chat: e.chat, status: e.status, summary: e.summary, side: e.side, shared: e.sharedWith, error: e.error, actions: e.actions }));
    for (const e of st.history.filter(e => e.type === 'action' && e.status === 'pending')) await chrome.runtime.sendMessage({ type: 'REJECT_PENDING', id: e.id });
    await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: { watchChats: [{ id: '-100123', title: 'Gold VIP', type: 'channel' }], actHalf: 'ask', actPartial: 'ask' } });
    await chrome.storage.local.set({ trades: [] });
    return out;
  })()`);
  const hTania = multi.hist.filter(e => e.chat === 'Tania');
  const hGold = multi.hist.filter(e => e.chat === 'Gold VIP');
  check('close message from a channel without a recorded trade, auto on -> runs without asking (warning kept)', multi.noTrade.ok && hTania.some(e => e.status !== 'pending' && !(e.shared || []).length), multi);
  check("close message acts on its own channel's trade (BUY), close 50% runs automatically, SL asks", hGold.some(e => e.summary === 'Close 50%' && e.side === 'buy' && e.status !== 'pending') && hGold.some(e => e.summary === 'Move SL to entry' && e.status === 'pending'), hGold);
  check('shared position (2 channels), auto on -> runs without asking, names the other channel', hTania.some(e => e.status !== 'pending' && e.shared && e.shared.includes('Gold VIP')), hTania);
  check('channel IDs can be added before logging in', /-1003136521125/.test(byId.shown) && byId.saved.includes('-1003136521125') && byId.saved.includes('-1003770637764'), byId);
  check('no JS errors on settings page', errors.length === 0, errors);
  console.log('screenshot:', out);

  // ---- 5. side panel page ----
  errors.length = 0;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 380, height: 900, deviceScaleFactor: 1, mobile: false }, page.session);
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/popup/popup.html` }, page.session);
  await sleep(1200);
  const pshot = await cdp('Page.captureScreenshot', { format: 'png' }, page.session);
  fs.writeFileSync(path.join(os.tmpdir(), 'ts-panel.png'), Buffer.from(pshot.result.data, 'base64'));
  await evaluate(page.session, `chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: { actRunning: 'ask', runningDo: 'close' } })`);
  await sleep(600);
  await evaluate(page.session, `(() => { const d = document.getElementById('rulesBox'); d.open = true; d.scrollIntoView(); })()`);
  const rshot = await cdp('Page.captureScreenshot', { format: 'png' }, page.session);
  fs.writeFileSync(path.join(os.tmpdir(), 'ts-panel-rules.png'), Buffer.from(rshot.result.data, 'base64'));
  await evaluate(page.session, `chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: { actRunning: 'ignore', runningDo: 'sl_entry' } })`);
  await sleep(400);
  await evaluate(page.session, `(() => { document.getElementById('rulesBox').open = false; localStorage.removeItem('rulesOpen'); scrollTo(0, 0); })()`);
  const pui = await evaluate(page.session, `({ tg: document.getElementById('tgText').textContent, pending: document.getElementById('pending').children.length, noSize: !document.getElementById('size'), autoConfirm: document.getElementById('autoConfirm').checked })`);
  const ca = await evaluate(page.session, `(async () => {
    const wait = () => new Promise(r => setTimeout(r, 600));
    const closedFirst = !document.getElementById('rulesBox').open, sum = document.getElementById('rulesSum').textContent;
    document.querySelector('#rulesBox > summary').click(); await wait();
    const rows = document.querySelectorAll('#closeRules .rule').length;
    document.querySelector('#closeRules [data-rule="Running"] button[data-v="auto"]').click(); await wait();
    const running = (await chrome.runtime.sendMessage({ type: 'GET_STATE' })).settings.actRunning;
    const sel = document.getElementById('rule_runningDo'); sel.value = 'close'; sel.dispatchEvent(new Event('change')); await wait();
    const pct = document.getElementById('rule_pctRunning'); pct.value = '20'; pct.dispatchEvent(new Event('change')); await wait();
    document.getElementById('rulesAllAsk').click(); await wait();
    const st = (await chrome.runtime.sendMessage({ type: 'GET_STATE' })).settings;
    const r = { closedFirst, sum, rows, running, runningDo: st.runningDo, pctRunning: st.pctRunning, afterAllAsk: [st.actHalf, st.actRunning, st.actBook] };
    await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: { actRunning: 'ignore', actBook: 'ignore', runningDo: 'sl_entry', pctRunning: 30 } });
    return r;
  })()`);
  check('side panel close rules: closed accordion with summary, 7 types, Ask/Auto/Off + action + % saved, "All ask" keeps Off', ca.closedFirst && /Ask/.test(ca.sum) && ca.rows === 7 && ca.running === 'auto' && ca.runningDo === 'close' && ca.pctRunning === 20 && ca.afterAllAsk.join() === 'ask,ask,ignore', ca);
  check('side panel shows Telegram source + pending signal, no size setting', /Gold VIP/.test(pui.tg) && pui.pending === 1 && pui.noSize && pui.autoConfirm === true, pui);
  const del = await evaluate(page.session, `(async () => {
    const before = document.querySelectorAll('#history .entry').length;
    const links = document.querySelectorAll('#history .entry a').length;
    document.querySelector('#history .entry button[aria-label="Remove"]').click();
    await new Promise(r => setTimeout(r, 800));
    return { before, links, after: document.querySelectorAll('#history .entry').length };
  })()`);
  check('side panel: no extra links, x removes one item', del.links === 0 && del.before >= 1 && del.after === del.before - 1, del);
  const pasted = await evaluate(page.session, `(async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => 'XAUUSD Buy: 3700 - 3703\\nSL: 3690\\nTP1: 3720' }, configurable: true });
    const closedFirst = !document.getElementById('pasteBox').open;
    document.getElementById('pasteBtn').click();
    await new Promise(r => setTimeout(r, 900));
    return { closedFirst, opened: document.getElementById('pasteBox').open, text: document.getElementById('manual').value, preview: document.getElementById('preview').innerText, canSend: !document.getElementById('sendManual').disabled };
  })()`);
  check('paste: closed accordion, Paste in its header opens it, fills the box, shows the preview', pasted.closedFirst && pasted.opened && /Buy: 3700/.test(pasted.text) && /BUY/.test(pasted.preview) && pasted.canSend, pasted);
  const em = await evaluate(page.session, `(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const pend = async () => (await chrome.runtime.sendMessage({ type: 'GET_STATE' })).history.find(x => x.status === 'pending' && x.type !== 'action');
    const before = await pend();
    const sel = document.getElementById('entryMode');
    const shown = sel.value;
    sel.value = 'limit_best'; sel.dispatchEvent(new Event('change')); await wait(900);
    const lim = await pend();
    const chip = (document.querySelector('#pending .entry .otype') || {}).textContent;
    sel.value = 'zone'; sel.dispatchEvent(new Event('change')); await wait(700);
    const back = await pend();
    return { shown, before: before && before.orders[0], lim: lim && { type: lim.orders[0].type, price: lim.orders[0].price, zone: lim.zone }, chip, back: back && { type: back.orders[0].type, zone: !!back.zone } };
  })()`);
  check('side panel Entry = "Limit · best" -> the waiting signal becomes LIMIT 3723 (sell, +5); back to zone works', em.shown === 'zone' && em.lim && em.lim.type === 'limit' && em.lim.price === '3723' && !em.lim.zone && em.chip === 'LIMIT' && em.back && em.back.type === 'market' && em.back.zone, em);
  const zf = await evaluate(page.session, `(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const get = async () => (await chrome.runtime.sendMessage({ type: 'GET_STATE' })).history;
    await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: { mode: 'confirm', entryMode: 'zone', zoneWidth: 1, zoneInset: 0.5 } });
    await chrome.runtime.sendMessage({ type: 'TG_SIGNAL_MESSAGE', chatId: '-100123', chat: 'Gold VIP', msgId: 901, text: 'XAUUSD SELL 3689.94\\n\\nSL:  3699.94\\nTP:  3669.94\\n🔥VIP Trade - Fast', date: Math.floor(Date.now() / 1000) });
    await wait(500);
    let e = (await get()).find(x => /3689.94/.test(x.text || ''));
    const chipPending = [...document.querySelectorAll('#pending .entry')].map(x => (x.querySelector('.otype') || {}).textContent).join();
    await chrome.runtime.sendMessage({ type: 'EXECUTE_PENDING', id: e.id });
    for (let i = 0; i < 40 && (e = (await get()).find(x => x.id === e.id)).status !== 'watching'; i++) await wait(250);
    const watching = e.status;
    const w = await chrome.runtime.sendMessage({ type: 'GET_WATCHES' });
    await chrome.runtime.sendMessage({ type: 'PRICE_TICK', price: 3697.1, from: 'mark price' });
    await wait(900);
    const box = [...document.querySelectorAll('#history .entry')].find(x => x.querySelector('.watch'));
    const ui = box ? { chip: box.querySelector('.otype').textContent, watch: box.querySelector('.watch').innerText, enterNow: /Enter now/.test(box.innerText), stop: box.innerText } : null;
    const hit = await chrome.runtime.sendMessage({ type: 'ZONE_HIT', id: e.id, price: 3695.1, from: 'mark price' });
    await wait(400);
    e = (await get()).find(x => x.id === e.id);
    const after = { status: e.status, zoneHit: !!e.zoneHit, log: (e.log || []).join(' | ') };
    const again = await chrome.runtime.sendMessage({ type: 'ZONE_HIT', id: e.id, price: 3694.2 });
    await chrome.runtime.sendMessage({ type: 'REJECT_PENDING', id: e.id });
    // a second zone signal, stopped by hand while waiting
    await chrome.runtime.sendMessage({ type: 'TG_SIGNAL_MESSAGE', chatId: '-100123', chat: 'Gold VIP', msgId: 902, text: 'XAUUSD BUY 3650\\nSL: 3640\\nTP: 3670', date: Math.floor(Date.now() / 1000) });
    await wait(400);
    let e2 = (await get()).find(x => /BUY 3650/.test(x.text || ''));
    await chrome.runtime.sendMessage({ type: 'EXECUTE_PENDING', id: e2.id });
    await wait(400);
    await chrome.runtime.sendMessage({ type: 'REJECT_PENDING', id: e2.id });
    await wait(300);
    e2 = (await get()).find(x => x.id === e2.id);
    const stopped = { status: e2.status, error: e2.error, watches: (await chrome.runtime.sendMessage({ type: 'GET_WATCHES' })).watches.length };
    return { stopped, chipPending, watching, watches: w.watches, ui, hit, again, after };
  })()`);
  check('zone signal: chip ZONE, Place order -> watching, Cwallet page gets the window 3694.44 – 3695.44 (signal 3689.94 +5)', /ZONE/.test(zf.chipPending) && zf.watching === 'watching' && zf.watches.some(x => x.low === 3694.44 && x.high === 3695.44 && x.side === 'sell'), zf);
  check('zone signal: side panel shows the wait, the live price and "Enter now"', zf.ui && zf.ui.chip === 'ZONE' && /3694\.44 – 3695\.44/.test(zf.ui.watch) && /Stop/.test(zf.ui.stop) && /now 3697\.1/.test(zf.ui.watch) && zf.ui.enterNow, zf.ui);
  check('zone reached -> market order queued once (second hit ignored)', zf.hit.ok && !zf.again.ok && zf.after.zoneHit && zf.after.status !== 'watching' && /reached the entry window/.test(zf.after.log), zf.after);
  check('waiting can be stopped by hand: Stop -> no order, no longer watched', zf.stopped.status === 'rejected' && /Stopped by you/.test(zf.stopped.error) && zf.stopped.watches === 0, zf.stopped);
  check('no JS errors on side panel', errors.length === 0, errors);

  // ---- 6. alert window: Ignore stops the sound ----
  await cdp('Emulation.setDeviceMetricsOverride', { width: 400, height: 470, deviceScaleFactor: 1, mobile: false }, page.session);
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/alert/alert.html` }, page.session);
  await sleep(1200);
  const ashot = await cdp('Page.captureScreenshot', { format: 'png' }, page.session);
  fs.writeFileSync(path.join(os.tmpdir(), 'ts-alert.png'), Buffer.from(ashot.result.data, 'base64'));
  const card = await evaluate(page.session, `document.getElementById('list').innerText`);
  check('alert window shows the signal with Place order / Ignore (prices follow the current offset +5)', /SELL/.test(card) && /Place order/.test(card) && /Stop loss\n3730/.test(card), card);
  await evaluate(page.session, `[...document.querySelectorAll('button')].find(b => b.textContent === 'Ignore').click()`);
  await sleep(1000);
  const snd2 = await evaluate(sw.session, `chrome.runtime.sendMessage({ target: 'offscreen-sound', cmd: 'status' })`);
  check('Ignore stops the repeating sound', snd2 && snd2.repeating === false, snd2);

  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  ws.close(); proc.kill();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
