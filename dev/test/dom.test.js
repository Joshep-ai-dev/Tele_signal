// Run: node test/dom.test.js   (needs Google Chrome installed)
// Loads the content scripts into mock pages in headless Chrome (via DevTools protocol) and checks the results.
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path');
const os = require('os');
const projectDir = path.join(__dirname, '..', '..');
const scratch = __dirname;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9333;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const shim = `window.chrome = { runtime: { id: 'test', __l: null, onMessage: { addListener(f) { chrome.runtime.__l = f; } },
  sendMessage(m) { (window.__sent = window.__sent || []).push(m); return Promise.resolve({}); } } };`;

(async () => {
  const proc = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'ts-test-'))}`, '--no-first-run', '--window-size=1280,900', 'about:blank']);
  let page;
  for (let i = 0; i < 50 && !page; i++) {
    await sleep(200);
    try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page'); } catch {}
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));
  let id = 0; const waiting = new Map();
  ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } });
  const cdp = (method, params = {}) => new Promise(r => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async expr => {
    const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
    return r.result.result.value;
  };
  const open = async file => { await cdp('Page.navigate', { url: 'file:///' + path.join(scratch, file).replace(/\\/g, '/') }); await sleep(800); };
  let fails = 0;
  const check = (name, cond, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) { fails++; if (extra) console.log(JSON.stringify(extra, null, 2)); } };

  // ---- Cwallet: auto-detect, live order ----
  const cw = fs.readFileSync(path.join(projectDir, 'content/cwallet.js'), 'utf8');
  await open('mock-cwallet.html');
  await evaluate(shim + cw);
  const exec = (order, cfg) => evaluate(`new Promise(r => chrome.runtime.__l(${JSON.stringify({ type: 'EXECUTE_ORDER', order, cfg })}, {}, r))`);
  const sell = { symbol: 'XAUUSDT', side: 'sell', type: 'limit', price: '3718', size: '10', tp: '3707', sl: '3725', leverage: 20 };
  let r = await exec(sell, { selectors: {}, dryRun: false, stepDelay: 150, setLeverage: true });
  let placed = await evaluate('window.__placed');
  check('sell limit placed with auto-detection', r.ok && placed.length === 1, r);
  const p = placed[0] || {};
  check('values correct, leverage not touched by the order', p.side === 'sell' && p.lev === 10 && !r.log.some(l => /leverage/i.test(l)) && p.type === 'limit' && p.price === '3718' && p.amount === '10' && p.tp === '3707' && p.sl === '3725' && p.tpsl === true, { p, log: r.log });

  // ---- second order: leverage already set, TP/SL already open ----
  r = await exec({ ...sell, side: 'buy', price: '3714', tp: '3730', sl: '3705' }, { selectors: {}, dryRun: false, stepDelay: 150, setLeverage: true });
  placed = await evaluate('window.__placed');
  check('second (buy) order placed', r.ok && placed.length === 2 && placed[1].side === 'buy' && placed[1].tp === '3730', { r, placed });
  // leverage is set only from the settings page (SET_LEVERAGE message)
  const setLev = lev => evaluate(`new Promise(r => chrome.runtime.__l(${JSON.stringify({ type: 'SET_LEVERAGE', leverage: lev, selectors: {}, stepDelay: 150 })}, {}, r))`);
  let lr = await setLev(20);
  check('settings page sets leverage on Cwallet (20x)', lr.ok && (await evaluate('state.lev')) === 20, lr);
  lr = await setLev(20);
  check('leverage step skipped when already set', lr.ok && lr.log.some(l => /already 20x/.test(l)), lr);

  // ---- dry run: nothing placed ----
  r = await exec({ ...sell, type: 'market', price: null }, { selectors: {}, dryRun: true, stepDelay: 150, setLeverage: false });
  placed = await evaluate('window.__placed');
  check('dry run fills form but places nothing', r.ok && r.dryRun && placed.length === 2, r);

  // ---- saved selectors (as produced by Pick) ----
  r = await exec({ ...sell, leverage: 25 }, { selectors: { sizeInput: '#amount', priceInput: '#priceRow', sellSubmit: '#sellBtn', leverageButton: '#levBtn' }, dryRun: false, stepDelay: 150, setLeverage: true });
  placed = await evaluate('window.__placed');
  check('saved selectors work (container selector -> inner input)', r.ok && placed.length === 3 && placed[2].lev === 20 && placed[2].price === '3718', r);

  // ---- size "none": the size already on Cwallet is used, never typed ----
  await evaluate(`(() => { const a = document.querySelector('#amount input') || document.getElementById('amount'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(a, '7'); a.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  r = await exec({ ...sell, sizeMode: 'none', size: null }, { selectors: {}, dryRun: false, stepDelay: 150 });
  placed = await evaluate('window.__placed');
  check('size "none": order placed with the size set on Cwallet (7), size not typed', r.ok && placed.length === 4 && placed[3].amount === '7' && r.log.some(l => /Size not changed/.test(l)) && !r.log.some(l => /^Size:|Size =|Size →/.test(l)), r);

  // ---- leverage windows of other shapes ----
  const levCase = async (setup, lev) => {
    await open('mock-cwallet.html');
    await evaluate(shim + cw + ';' + setup);
    const res = await setLev(lev);
    return { res, lev: await evaluate('state.lev') };
  };
  // plain overlay (no dialog role/class), read-only box, + / - buttons
  let lc = await levCase(`const m = document.getElementById('levModal'); m.removeAttribute('role'); m.className = 'hide'; m.style.cssText = 'position:fixed;top:30%;left:30%;background:#eee;padding:20px';
    const inp = document.getElementById('levInput'); inp.readOnly = true; inp.value = '10';
    const mk = t => { const b = document.createElement('span'); b.textContent = t; b.style.cssText = 'display:inline-block;padding:4px'; return b; };
    const minus = mk('-'), plus = mk('+'); inp.before(minus); inp.after(plus);
    plus.addEventListener('click', () => { inp.value = String(Number(inp.value) + 1); levVal = inp.value; });
    minus.addEventListener('click', () => { inp.value = String(Number(inp.value) - 1); levVal = inp.value; });
    document.getElementById('levOk').textContent = 'Confirm';`, 25);
  check('leverage: unlabelled window, read-only box with +/- buttons -> 25x', lc.res.ok && lc.lev === 25, lc);
  // only a slider in the window
  lc = await levCase(`const inp = document.getElementById('levInput'); const r = document.createElement('input'); r.type = 'range'; r.min = 1; r.max = 100; r.value = 10;
    r.addEventListener('input', () => { levVal = r.value; }); inp.replaceWith(r);`, 50);
  check('leverage: window with only a slider -> 50x', lc.res.ok && lc.lev === 50, lc);
  // nothing usable: clear error + the window's HTML in the log
  lc = await levCase(`document.getElementById('levInput').remove();`, 30);
  check('leverage: no box in window -> clear error with window HTML in details', !lc.res.ok && /could not set 30x/.test(lc.res.error) && lc.res.log.some(l => /Leverage window HTML/.test(l)), lc);
  await open('mock-cwallet.html'); await evaluate(shim + cw);

  // ---- confirm window after Buy/Sell without dialog role/class, button says "Sell" ----
  await open('mock-cwallet.html');
  await evaluate(shim + cw + `;const m = document.getElementById('confModal'); m.removeAttribute('role'); m.className = 'hide';
    m.style.cssText = 'position:fixed;top:30%;left:30%;background:#eee;padding:20px';
    m.querySelector('div').textContent = 'Order confirmation · Price 3718 · Amount 10';
    document.getElementById('confOk').textContent = 'Sell';
    document.getElementById('sellBtn').addEventListener('click', () => { m.className = ''; });
    window.__sellClicks = 0; document.getElementById('sellBtn').addEventListener('click', () => window.__sellClicks++);`);
  r = await exec(sell, { selectors: {}, dryRun: false, stepDelay: 120 });
  placed = await evaluate('window.__placed');
  check('confirm window (no dialog role, button "Sell") is confirmed once, Sell clicked only once', r.ok && placed.length === 1 && (await evaluate('window.__sellClicks')) === 1 && r.log.some(l => /Confirmed the order window/.test(l)), { r, placed });
  await open('mock-cwallet.html'); await evaluate(shim + cw);

  // ---- zone entry: the page reports when the price is in the zone ----
  await open('mock-cwallet.html');
  await evaluate(shim + cw + `;document.body.insertAdjacentHTML('afterbegin', '<div class="hdr" style="display:flex;gap:20px"><div><div>Mark Price</div><div id="mp">3,720.00</div></div><div><div>Oracle Price</div><div>3,719.80</div></div></div>');`);
  const msgTo = m => evaluate(`new Promise(r => chrome.runtime.__l(${JSON.stringify(m)}, {}, r))`);
  const rp = await msgTo({ type: 'READ_PRICE', selectors: {}, ref: 3711 });
  check('reads the live price from the "Mark Price" header (3720)', rp.price === 3720 && /mark/.test(rp.from), rp);
  await msgTo({ type: 'WATCH_SYNC', watches: [{ id: 'w1', side: 'buy', low: 3709.5, high: 3712.5, gap: 1 }, { id: 'w2', side: 'sell', low: 3693.94, high: 3693.94, gap: 1 }], selectors: {} });
  await sleep(800);
  const hits0 = await evaluate(`(window.__sent || []).filter(m => m.type === 'ZONE_HIT')`);
  await evaluate(`document.getElementById('mp').textContent = '3,713.20'`);
  await sleep(800);
  const hits1 = await evaluate(`(window.__sent || []).filter(m => m.type === 'ZONE_HIT')`);
  await evaluate(`document.getElementById('mp').textContent = '3,694.50'`);
  await sleep(800);
  const hits2 = await evaluate(`(window.__sent || []).filter(m => m.type === 'ZONE_HIT')`);
  check('zone watch: 3720 outside -> nothing; 3713.2 within the 1-point gap -> ZONE_HIT for the BUY only; 3694.5 -> the SELL', hits0.length === 0 && hits1.length === 1 && hits1[0].id === 'w1' && hits1[0].price === 3713.2 && hits2.length === 2 && hits2[1].id === 'w2', { hits0, hits1, hits2 });
  await evaluate(`document.getElementById('mp').textContent = '3,711.00'`);
  await sleep(700);
  check('zone watch: a zone that fired is not reported twice', (await evaluate(`(window.__sent || []).filter(m => m.type === 'ZONE_HIT').length`)) === 2, null);

  // better price: BUY window 3694.57 – 3695.57, price 3694.17 (0.4 lower) -> enters; 1.6 lower -> waits; at the SL -> never
  await open('mock-cwallet.html');
  await evaluate(shim + cw + `;document.body.insertAdjacentHTML('afterbegin', '<div><div>Mark Price</div><div id="mp">3,694.17</div></div>');`);
  await msgTo({ type: 'WATCH_SYNC', watches: [{ id: 'b1', side: 'buy', low: 3694.57, high: 3695.57, gap: 0, better: 1, sl: 3685.07 }, { id: 's1', side: 'sell', low: 3700, high: 3701, gap: 0, better: 1, sl: 3701.5 }], selectors: {} });
  await sleep(700);
  const bh = await evaluate(`(window.__sent || []).filter(m => m.type === 'ZONE_HIT').map(m => m.id + '@' + m.price)`);
  await evaluate(`document.getElementById('mp').textContent = '3,701.60'`);   // SELL: above the window but past its SL 3701.5
  await sleep(700);
  const sh1 = await evaluate(`(window.__sent || []).filter(m => m.type === 'ZONE_HIT').length`);
  await evaluate(`document.getElementById('mp').textContent = '3,701.40'`);   // SELL: 0.4 higher than the window, before the SL
  await sleep(700);
  const sh2 = await evaluate(`(window.__sent || []).filter(m => m.type === 'ZONE_HIT').map(m => m.id + '@' + m.price)`);
  check('better price: BUY 0.4 below its window enters; SELL past its SL never; SELL 0.4 above its window enters', bh.join() === 'b1@3694.17' && sh1 === 1 && sh2.join() === 'b1@3694.17,s1@3701.4', { bh, sh1, sh2 });
  await open('mock-cwallet.html');
  await evaluate(shim + cw + `;document.body.insertAdjacentHTML('afterbegin', '<div><div>Mark Price</div><div id="mp">3,693.40</div></div>');`);
  await msgTo({ type: 'WATCH_SYNC', watches: [{ id: 'b2', side: 'buy', low: 3694.57, high: 3695.57, gap: 0, better: 1, sl: 3685.07 }], selectors: {} });
  await sleep(700);
  check('better price: BUY 1.17 below its window (more than 1) keeps waiting', (await evaluate(`(window.__sent || []).filter(m => m.type === 'ZONE_HIT').length`)) === 0, null);

  // ---- the open position's "Limit" / "Market" close buttons are never used as the order form's tabs ----
  await open('mock-cwallet-positions.html');
  await evaluate(shim + cw + `;document.getElementById('tabPos').click(); const f = document.querySelector('.form'); document.body.append(f);
    window.__formTab = []; f.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => window.__formTab.push(t.textContent)));`);
  for (const type of ['limit', 'market']) await exec({ ...sell, side: 'buy', type, price: type === 'limit' ? '3700' : null, sizeMode: 'none', size: null }, { selectors: {}, dryRun: true, stepDelay: 60 });
  const tabs = { form: await evaluate('window.__formTab'), posLimit: await evaluate('!!window.__limitClicked'), closeWin: await evaluate(`!document.getElementById('closeModal').classList.contains('hide')`) };
  check('Limit / Market tabs are taken from the order form, never the position row (no close window opened)', tabs.form.includes('Limit') && tabs.form.includes('Market') && !tabs.posLimit && !tabs.closeWin, tabs);

  // ---- Cwallet's real shape: button turns into a spinner, window comes after 2.5 s with a green "Buy" tag ----
  await open('mock-cwallet.html');
  await evaluate(shim + cw + `;document.getElementById('amount').closest('.field').remove();
    const m = document.getElementById('confModal'); m.removeAttribute('role'); m.className = 'hide';
    m.style.cssText = 'position:fixed;top:20%;left:30%;background:#222;padding:20px';
    m.querySelector('div').innerHTML = '<h3>Order Confirmation</h3><div><span>XAU/USDT</span> <span class="tag">Buy</span></div><div>Price Market · Amount 11.12</div><label><input type="checkbox"> Don\\'t show again</label>';
    const b = document.getElementById('buyBtn'), mm = m;
    b.addEventListener('click', () => { b.dataset.t = b.textContent; b.innerHTML = '<i class="spin"></i>'; mm.classList.add('hide'); setTimeout(() => { mm.className = ''; }, 2500); }, true);
    window.__buyClicks = 0; b.addEventListener('click', () => window.__buyClicks++);`);
  r = await exec({ ...sell, side: 'buy', type: 'market', price: null, tp: '3727.59', sl: '3697.29', sizeMode: 'none', size: null }, { selectors: {}, dryRun: false, stepDelay: 120 });
  placed = await evaluate('window.__placed');
  check('confirm window with "Buy" tag, spinner button, 2.5 s delay -> Confirm clicked once', r.ok && placed.length === 1 && placed[0].side === 'buy' && (await evaluate('window.__buyClicks')) === 1 && r.log.some(l => /Confirmed the order window \("Confirm"\)/.test(l)), { r, placed });
  await open('mock-cwallet.html'); await evaluate(shim + cw);

  // ---- confirm click switched off: the confirm window is left open ----
  r = await exec(sell, { selectors: {}, dryRun: false, stepDelay: 120, autoConfirm: false });
  check('auto-confirm off: Sell clicked, confirm window left for the user, nothing placed yet', r.ok && r.needsConfirm && (await evaluate('window.__placed')).length === 0 && (await evaluate(`!document.getElementById('confModal').classList.contains('hide')`)), r);
  await open('mock-cwallet.html'); await evaluate(shim + cw);

  // ---- size as % of balance ----
  const pctOrder = { ...sell, sizeMode: 'percent' };
  const cfgP = (extra = {}) => ({ selectors: {}, dryRun: false, stepDelay: 120, setLeverage: false, percentMethod: 'auto', sizeDecimals: 2, ...extra });
  const runPct = async (setup, order, cfg) => {
    await open('mock-cwallet.html');
    await evaluate(shim + cw + ';' + (setup || ''));
    const res = await exec(order, cfg);
    return { res, placed: await evaluate('window.__placed') };
  };
  // Cwallet-like slider: 5 dots, no role/handle classes; box shows "0" + "USDT" until the slider moves,
  // then the value becomes "100" and the unit "%". Variant A reacts to a click on a dot, variant B only to a drag.
  const dotSlider = mode => `document.querySelectorAll('.pcts, .rangeRow, #divSlider').forEach(e => e.remove());
    const amt = document.getElementById('amount'); amt.value = '0'; amt.nextElementSibling.textContent = 'USDT';
    const bar = document.createElement('div'); bar.style.cssText = 'position:relative;width:240px;height:14px;margin:8px 0';
    bar.innerHTML = '<div style="position:absolute;top:6px;left:0;right:0;height:2px;background:#888"></div>' +
      [0,25,50,75,100].map((p, i) => '<div class="d" data-p="' + p + '" style="position:absolute;top:' + (i ? 3 : 1) + 'px;left:' + (p * 2.3) + 'px;width:' + (i ? 8 : 12) + 'px;height:' + (i ? 8 : 12) + 'px;border-radius:50%;background:#fff"></div>').join('');
    amt.closest('.field').after(bar);
    const setP = p => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(amt, p ? String(p) : '0'); amt.nextElementSibling.textContent = p ? '%' : 'USDT'; state.amount = p ? String(BAL * p / 100) : ''; };
    ${mode === 'none' ? '' : mode === 'dot'
      ? `bar.querySelectorAll('.d').forEach(d => d.addEventListener('click', () => setP(+d.dataset.p)));`
      : `let drag = false; const h = bar.querySelector('.d');
         h.addEventListener('mousedown', () => { drag = true; });
         document.addEventListener('mousemove', e => { if (!drag) return; const r = bar.getBoundingClientRect(); window.__p = Math.max(0, Math.min(100, Math.round((e.clientX - r.left) / r.width * 100 / 25) * 25)); });
         document.addEventListener('mouseup', () => { if (drag) { drag = false; setP(window.__p || 0); } });`}`;
  let t1 = await runPct(dotSlider('dot'), { ...pctOrder, size: '100' }, cfgP());
  check('Cwallet slider (dots, click): 100% -> clicks the last dot, box shows 100', t1.res.ok && t1.placed[0]?.amount === '1000' && t1.res.log.some(l => /slider dot at 100%/.test(l)), t1);
  // real Cwallet: the slider's result cannot be read -> type the max order value shown for the side
  const cwMax = (buy, sell, extra = '') => dotSlider('none') + `;
    const bar2 = document.querySelector('.d').parentElement;
    bar2.insertAdjacentHTML('afterend', '<div style="display:flex;justify-content:space-between;width:240px"><span>Buy ${buy} USDT</span><span>Sell ${sell} USDT</span></div>');
    document.getElementById('sellBtn').insertAdjacentHTML('afterend', '<div style="display:flex;justify-content:space-between;width:240px"><span>Max ${buy} USDT</span><span>Max ${sell} USDT</span></div>');
    window.__dotClicks = 0; document.querySelectorAll('.d').forEach(d => d.addEventListener('click', () => window.__dotClicks++)); ${extra}`;
  t1 = await runPct(cwMax('11.12', '22.25'), { ...pctOrder, side: 'buy', size: '100' }, cfgP());
  check('Cwallet "Buy 11.12 USDT": 100% BUY -> types 11.12 in the Size box (USDT), no slider needed', t1.res.ok && t1.placed[0]?.amount === '11.12' && t1.res.log.some(l => /100% of 11.12 USDT/.test(l)), t1);
  t1 = await runPct(cwMax('11.12', '22.25'), { ...pctOrder, side: 'sell', size: '100' }, cfgP());
  check('Cwallet "Sell 22.25 USDT": 100% SELL -> 22.25', t1.res.ok && t1.placed[0]?.amount === '22.25', t1);
  t1 = await runPct(cwMax('11.12', '22.25', `document.querySelectorAll('span').forEach(x => { if (/^(Buy|Sell) /.test(x.textContent)) x.remove(); });`), { ...pctOrder, side: 'sell', size: '100' }, cfgP());
  check('only "Max … USDT" lines: SELL takes the right one (22.25)', t1.res.ok && t1.placed[0]?.amount === '22.25', t1);

  t1 = await runPct(dotSlider('drag'), { ...pctOrder, size: '100' }, cfgP());
  check('Cwallet slider (drag only): 100% -> dragged, box shows 100', t1.res.ok && t1.placed[0]?.amount === '1000' && t1.res.log.some(l => /Dragged the size slider to 100%/.test(l)), t1);

  t1 = await runPct('', { ...pctOrder, size: '25' }, cfgP());
  check('25% -> clicks the 25% button (amount 250)', t1.res.ok && t1.placed[0]?.amount === '250' && t1.res.log.some(l => /25% button/.test(l)), t1);
  t1 = await runPct('', { ...pctOrder, size: '10' }, cfgP());
  check('10% (no button) -> range slider (amount 100)', t1.res.ok && t1.placed[0]?.amount === '100' && t1.res.log.some(l => /slider/.test(l)), t1);
  t1 = await runPct(`document.querySelector('.rangeRow').remove(); document.getElementById('divSlider').classList.remove('hide');`, { ...pctOrder, size: '10' }, cfgP({ percentMethod: 'slider' }));
  check('div slider (rc-slider style) -> amount 100', t1.res.ok && t1.placed[0]?.amount === '100', t1);
  // Cwallet style: the slider leaves the box value empty and shows "10 %" as placeholder / overlay text
  const cwSlider = mode => `document.querySelector('.pcts').remove();
    const amt = document.getElementById('amount'), ov = document.createElement('span'); amt.after(ov);
    document.getElementById('range').addEventListener('input', e => { amt.value = ''; state.amount = e.target.value + '%';
      ${mode === 'placeholder' ? "amt.placeholder = e.target.value + ' %';" : "ov.textContent = e.target.value + ' %';"} });`;
  t1 = await runPct(cwSlider('placeholder'), { ...pctOrder, size: '10' }, cfgP());
  check('slider shows "10 %" as placeholder -> accepted', t1.res.ok && t1.placed[0]?.amount === '10%', t1);
  t1 = await runPct(cwSlider('overlay'), { ...pctOrder, size: '10' }, cfgP());
  check('slider shows "10 %" as overlay text -> accepted', t1.res.ok && t1.placed[0]?.amount === '10%', t1);
  // no amount input at all: Cwallet shows "Size 10 %" as plain text after the slider
  t1 = await runPct(`document.querySelector('.pcts').remove();
    const box = document.getElementById('amount').closest('.field'); box.innerHTML = '<div class="lbl">Size</div><div id="disp">0 %</div>';
    document.getElementById('range').addEventListener('input', e => { document.getElementById('disp').textContent = e.target.value + ' %'; state.amount = e.target.value + '%'; });`,
    { ...pctOrder, size: '10' }, cfgP());
  check('no size input, "Size 10 %" display -> order placed', t1.res.ok && t1.placed[0]?.amount === '10%' && t1.placed[0]?.sl === '3725', t1);
  // "25%" is only a slider mark that does nothing when clicked -> falls back to the slider
  t1 = await runPct(`const p = document.querySelector('.pcts'); p.replaceWith(p.cloneNode(true));`, { ...pctOrder, size: '25' }, cfgP());
  check('% label that does nothing -> falls back to the slider (amount 250)', t1.res.ok && t1.placed[0]?.amount === '250' && t1.res.log.some(l => /trying the slider/.test(l)), t1);
  // Cwallet style: the slider moves, but the size is not shown anywhere as text -> trust the slider's own value
  t1 = await runPct(`document.querySelector('.rangeRow').remove(); document.querySelector('.pcts').remove();
    const ds0 = document.getElementById('divSlider'); const ds2 = ds0.cloneNode(true); ds0.replaceWith(ds2); ds2.classList.remove('hide');
    const hd = ds2.querySelector('[role=slider]'); hd.setAttribute('aria-valuenow', '0');
    ds2.addEventListener('mousedown', e => { const r = ds2.getBoundingClientRect(); const v = Math.round((e.clientX - r.left) / r.width * 100); hd.setAttribute('aria-valuenow', String(v)); state.amount = v + '%'; });`,
    { ...pctOrder, size: '100' }, cfgP());
  check('slider moved but size not shown as text -> accepted from the slider (100%)', t1.res.ok && t1.placed[0]?.amount === '100%' && t1.res.log.some(l => /slider shows 100%/.test(l)), t1);
  // "Size [100]" where the "%" is drawn by CSS (::after), so it is not in the page text
  t1 = await runPct(`document.querySelector('.pcts').remove();
    const box = document.getElementById('amount').closest('.field');
    box.innerHTML = '<style>#pctWrap::after{content:"%"}</style><div class="lbl">Size</div><span id="pctWrap"><input id="amt2" type="text" placeholder="Min 0.01"></span>';
    document.getElementById('range').addEventListener('input', e => { document.getElementById('amt2').value = e.target.value; state.amount = e.target.value + '%'; });`,
    { ...pctOrder, size: '100' }, cfgP());
  check('"Size 100" with the % drawn by CSS -> accepted', t1.res.ok && t1.placed[0]?.amount === '100%', t1);
  t1 = await runPct(`document.getElementById('range').replaceWith(document.getElementById('range').cloneNode());`, { ...pctOrder, size: '10' }, cfgP({ percentMethod: 'slider' }));
  check('slider that changes nothing -> still aborted (25% buttons not mistaken for size)', !t1.res.ok && t1.placed.length === 0 && /still empty/.test(t1.res.error), t1);
  t1 = await runPct('', { ...pctOrder, size: '10', leverage: 20 }, cfgP({ percentMethod: 'balance', percentTimesLeverage: true }));
  check('balance method: 1000 × 10% × 20x = 2000', t1.res.ok && t1.placed[0]?.amount === '2000', t1);
  t1 = await runPct(`document.querySelectorAll('.pcts, .rangeRow, .avail').forEach(e => e.remove());`, { ...pctOrder, size: '10' }, cfgP());
  check('no % control and no balance -> aborted, nothing placed', !t1.res.ok && t1.placed.length === 0, t1);

  // ---- missing SL box must abort ----
  await open('mock-cwallet.html');
  await evaluate(shim + cw + `;document.getElementById('sl').closest('.field').remove();`);
  r = await exec(sell, { selectors: {}, dryRun: false, stepDelay: 100, setLeverage: false });
  placed = await evaluate('window.__placed');
  check('no SL box -> order aborted', !r.ok && placed.length === 0, r);

  // ---- close messages on the open position ----
  const actOn = async (setup, action) => {
    await open('mock-positions.html');
    await evaluate(shim + cw + ';' + (setup || ''));
    const res = await evaluate(`new Promise(r => chrome.runtime.__l(${JSON.stringify({ type: 'EXECUTE_ACTION', action, cfg: { selectors: {}, stepDelay: 100, symbol: 'XAUUSDT', priceDecimals: 2 } })}, {}, r))`);
    return { res, closes: await evaluate('window.__closes'), pos: await evaluate('window.__pos') };
  };
  let a = await actOn('', { kind: 'close', percent: 50 });
  check('close half: opens Positions, clicks 50% (0.025 of 0.05) and confirms', a.res.ok && a.closes.length === 1 && a.closes[0].qty === 0.025 && a.closes[0].market, a);
  a = await actOn('', { kind: 'sl_to_entry' });
  check('move SL to entry: reads entry 3700.50 from the column, sets SL 3700.5', a.res.ok && a.pos.sl === '3700.5', a);
  a = await actOn('', { kind: 'close', percent: 100 });
  check('close all: 100% closed', a.res.ok && a.closes[0]?.qty === 0.05, a);
  a = await actOn(`document.getElementById('posRow').remove();`, { kind: 'close', percent: 50 });
  check('no open position -> clear error, nothing closed', !a.res.ok && /No open XAUUSDT position/.test(a.res.error) && a.closes.length === 0, a);
  a = await actOn(`document.querySelectorAll('.p').forEach(x => x.remove());`, { kind: 'close', percent: 30 });
  check('close 30% without % buttons -> types 0.01 (30% of 0.05, rounded down) in the amount box', a.res.ok && a.closes[0]?.qty === 0.01, a);
  // ---- the real Cwallet layout: "B XAU 5x" row, Limit/Market buttons, pencil TP/SL, Update button ----
  const actReal = async action => {
    await open('mock-cwallet-positions.html');
    await evaluate(shim + cw);
    const res = await evaluate(`new Promise(r => chrome.runtime.__l(${JSON.stringify({ type: 'EXECUTE_ACTION', action, cfg: { selectors: {}, stepDelay: 100, symbol: 'XAUUSDT', priceDecimals: 2 } })}, {}, r))`);
    return { res, closes: await evaluate('window.__closes'), pos: await evaluate('window.__pos'), limit: await evaluate('!!window.__limitClicked'), all: await evaluate('!!window.__closeAllClicked') };
  };
  a = await actReal({ kind: 'close', percent: 100, side: 'buy' });
  check('Cwallet layout: close all via "Market" -> Market Close window, 0.003 confirmed', a.res.ok && a.closes.length === 1 && a.closes[0].qty === 0.003 && !a.limit && !a.all, a);
  a = await actReal({ kind: 'close', percent: 50, side: 'buy' });
  check('Cwallet layout: close half of 0.003 -> 0.001 (rounded down to 3 decimals)', a.res.ok && a.closes[0]?.qty === 0.001, a);
  a = await actReal({ kind: 'sl_to_entry', side: 'buy' });
  check('Cwallet layout: pencil -> TP/SL list -> Modify -> SL 3708.44, TP kept 3727, Update clicked', a.res.ok && a.pos.sl === '3708.44' && a.pos.tp === '3727', a);
  // close half, then move SL: the TP/SL window still says 0.003, must become the remaining 0.002
  await open('mock-cwallet-positions.html');
  await evaluate(shim + cw);
  const runA = action => evaluate(`new Promise(r => chrome.runtime.__l(${JSON.stringify({ type: 'EXECUTE_ACTION', action, cfg: { selectors: {}, stepDelay: 100, symbol: 'XAUUSDT', priceDecimals: 2 } })}, {}, r))`);
  const replace = { kind: 'closeBeforeEntry', percent: 100, owned: true, side: 'buy' };
  const shared = await runA({ ...replace, owned: false });
  check('shared or unknown position blocks replacement without a close', !shared.ok && await evaluate('window.__closes.length === 0'), shared);
  const replaced = await runA(replace);
  check('replacement waits for a full close', replaced.ok && replaced.flat && await evaluate('window.__closes.length === 1 && !document.getElementById("posRow")'), replaced);
  const flat = await runA({ ...replace, owned: false });
  check('empty positions allow entry without another close', flat.ok && flat.flat && await evaluate('window.__closes.length === 1'), flat);
  await open('mock-cwallet-positions.html');
  await evaluate(shim + cw);
  const r1 = await runA({ kind: 'close', percent: 50, side: 'buy' });
  const r2 = await runA({ kind: 'sl_to_entry', side: 'buy' });
  const pAfter = await evaluate('window.__pos');
  check('close half then SL to entry: position amount 0.003 -> remaining 0.002, SL 3708.44 accepted', r1.ok && r2.ok && pAfter.amt === '0.002' && pAfter.sl === '3708.44', { r1, r2, pAfter });
  // Cwallet refuses the update -> clear error, not "Done"
  await open('mock-cwallet-positions.html');
  await evaluate(shim + cw + `;document.getElementById('tpslOk').addEventListener('click', e => { e.stopImmediatePropagation(); document.getElementById('amtErr').textContent = 'SL must be lower than the mark price'; document.getElementById('amtErr').classList.remove('hide'); }, true);`);
  const r3 = await runA({ kind: 'sl_to_entry', side: 'buy' });
  check('Cwallet refuses the new SL -> failed with its message', !r3.ok && /did not accept the new stop loss: .*lower than the mark price/.test(r3.error), r3);

  a = await actReal({ kind: 'close', percent: 50, side: 'sell' });
  check('Cwallet layout: "B" badge = LONG, a SELL channel trade is not touched', !a.res.ok && /is LONG/.test(a.res.error) && a.closes.length === 0, a);
  await open('mock-cwallet.html'); await evaluate(shim + cw);

  // ---- picker builds a working selector ----
  await open('mock-cwallet.html');
  await evaluate(shim + cw);
  await evaluate(`chrome.runtime.__l({type:'START_PICKER', key:'sizeInput', label:'Size', kind:'input'}, {}, () => {})`);
  await evaluate(`(() => { const el = document.querySelector('#amount').parentElement; el.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true})); })()`);
  const picked = await evaluate(`(window.__sent||[]).find(m => m.type==='PICKED')`);
  check('picker saved a selector for the size input', picked && (await evaluate(`document.querySelector(${JSON.stringify(picked.selector)}) === document.getElementById('amount')`)), picked);

  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  ws.close(); proc.kill();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
