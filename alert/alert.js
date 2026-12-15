const $ = id => document.getElementById(id);
const send = msg => chrome.runtime.sendMessage(msg);
const demo = new URLSearchParams(location.search).has('demo');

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

const DEMO = {
  id: 'demo', time: Date.now(), chat: 'Test', status: 'pending',
  signal: { side: 'sell', symbol: 'XAUUSDT' },
  orders: [{ side: 'sell', type: 'limit', price: '3722', tp: '3711', sl: '3729', sizeMode: 'none', size: null, leverage: 20, offset: 4 }]
};

let timeoutMin = 10;

function actionCard(e) {
  const left = Math.max(0, Math.round((e.time + timeoutMin * 60e3 - Date.now()) / 1000));
  return h('div', { class: 'sig close' },
    h('div', { class: 'row' },
      h('span', { class: 'side', style: 'color:var(--amber)' }, 'CLOSE'),
      h('span', { class: 'grow', style: 'font-weight:700' }, e.symbol || ''),
      h('span', { class: 'meta' }, e.chat || '')),
    h('div', { style: 'font-size:16px;font-weight:700;margin:12px 0 6px' }, e.summary),
    h('div', { class: 'meta', style: 'margin-bottom:8px' }, '“' + String(e.text || '').replace(/\s+/g, ' ').slice(0, 140) + '”'),
    h('div', { class: 'left' }, `expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`),
    h('div', { class: 'actions' },
      h('button', { class: 'green grow', onclick: () => act('EXECUTE_PENDING', e.id) }, 'Do it'),
      h('button', { onclick: () => act('REJECT_PENDING', e.id) }, 'Ignore')));
}

function card(e) {
  if (e.type === 'action') return actionCard(e);
  const o = e.orders[0];
  const buy = e.signal.side === 'buy';
  const left = Math.max(0, Math.round((e.time + timeoutMin * 60e3 - Date.now()) / 1000));
  const tps = e.orders.map(x => x.tp).join(' / ');
  return h('div', { class: 'sig ' + (buy ? 'buy' : 'sell') },
    h('div', { class: 'row' },
      h('span', { class: 'side ' + (buy ? 'side-buy' : 'side-sell') }, buy ? 'BUY' : 'SELL'),
      h('span', { class: 'grow', style: 'font-weight:700' }, e.signal.symbol),
      h('span', { class: 'meta' }, e.chat || '')),
    h('div', { class: 'prices' },
      h('div', {}, 'Entry'), h('div', {}, o.type === 'limit' ? 'LIMIT ' + o.price : o.zone ? `at ${o.zone.low === o.zone.high ? o.zone.low : o.zone.low + ' – ' + o.zone.high} → market` : 'MARKET now'),
      h('div', {}, 'Take profit'), h('div', { class: 'side-buy' }, tps),
      h('div', {}, 'Stop loss'), h('div', { class: 'side-sell' }, o.sl),
      h('div', {}, 'Leverage'), h('div', {}, o.leverage ? o.leverage + 'x' : '—')),
    h('div', { class: 'left' }, o.offset ? `Cwallet prices (signal ${o.offset > 0 ? '+' : ''}${o.offset}) · ` : '', `expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`),
    h('div', { class: 'actions' },
      h('button', { class: 'green grow', onclick: () => act('EXECUTE_PENDING', e.id) }, 'Place order'),
      h('button', { onclick: () => act('REJECT_PENDING', e.id) }, 'Ignore')));
}

async function act(type, id) {
  if (demo) { send({ type: 'ALERT_STOP' }); window.close(); return; }
  await send({ type, id });
  render();
}

async function render() {
  if (demo) { $('demo').classList.remove('hidden'); $('list').replaceChildren(card(DEMO)); return; }
  const state = await send({ type: 'GET_STATE' });
  timeoutMin = Number(state.settings.confirmTimeoutMin) || 10;
  const pend = state.history.filter(e => e.status === 'pending' && ((e.orders && e.orders.length) || e.type === 'action'));
  if (!pend.length) { window.close(); return; }
  document.title = `${pend.length} new signal${pend.length > 1 ? 's' : ''} – Signal Trader`;
  $('list').replaceChildren(...pend.map(card));
}

$('mute').addEventListener('click', () => { send({ type: 'ALERT_STOP' }); $('mute').textContent = 'Sound stopped'; $('mute').disabled = true; });
$('close').addEventListener('click', () => window.close());
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.history) render(); });
setInterval(render, 1000); // countdown
render();
