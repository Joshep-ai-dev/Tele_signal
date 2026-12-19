// Runs inside the extension's offscreen document and keeps the Telegram connection open.
// Two sources:
//   account - your own Telegram account (MTProto, like the official app): works with any channel you joined
//   bot     - a bot token (Bot API): works in channels/groups where your bot was added
// New/edited messages from the watched chats are sent to the background script as TG_SIGNAL_MESSAGE.
// Built into extension/offscreen/telegram.bundle.js by `npm run build`.
import { TelegramClient, Api, utils } from 'teleproto';
import { StringSession } from 'teleproto/sessions';

const S = {
  gen: 0,
  status: 'idle',
  detail: '',
  me: null,
  cfg: null,
  client: null,
  stopWatch: null,
  bot: null,
  waiters: {},
  titles: new Map(),
  usernames: new Map(),
  watching: 0,
  lastError: ''
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const send = msg => chrome.runtime.sendMessage(msg).catch(() => {});

function report(status, detail = '') {
  S.status = status;
  S.detail = detail;
  send({ type: 'TG_CLIENT_STATUS', status, detail, me: S.me, source: S.cfg && S.cfg.tgSource, watching: S.watching });
}

function connectedDetail() {
  return S.watching ? `Watching ${S.watching} chat${S.watching > 1 ? 's' : ''}` : 'Connected. Now choose the channels to watch.';
}

function emit(chatId, chat, msgId, text, edited, date, username) {
  if (!text || !text.trim()) return;
  send({ type: 'TG_SIGNAL_MESSAGE', chatId: String(chatId), chat, msgId, text, edited, date, username });
}

// ---------- login questions (answered from the settings page) ----------
function ask(kind, detail) {
  report('need_' + kind, (S.lastError ? `${S.lastError}. ` : '') + detail);
  S.lastError = '';
  return new Promise((resolve, reject) => { S.waiters[kind] = { resolve, reject }; });
}

async function stop() {
  for (const w of Object.values(S.waiters)) w.reject(new Error('cancelled'));
  S.waiters = {};
  if (S.stopWatch) { try { S.stopWatch(); } catch { /* ignore */ } S.stopWatch = null; }
  if (S.client) { const c = S.client; S.client = null; try { await c.destroy(); } catch { /* ignore */ } }
  if (S.bot) { S.bot.abort(); S.bot = null; }
  S.me = null;
  S.watching = 0;
}

async function start(cfg) {
  const gen = ++S.gen;
  await stop();
  if (gen !== S.gen) return;
  S.cfg = cfg;
  try {
    if (cfg.tgSource === 'bot') await startBot(cfg, gen);
    else await startAccount(cfg, gen);
  } catch (e) {
    if (gen !== S.gen) return;
    const msg = S.lastError || e.errorMessage || e.message;
    report(/cancel/i.test(msg) ? 'logged_out' : 'error', msg);
  }
}

// ---------- account (MTProto) ----------
async function startAccount(cfg, gen) {
  const apiId = Number(cfg.apiId);
  if (!apiId || !cfg.apiHash) return report('not_configured', 'Enter api_id and api_hash on the settings page');
  if (!cfg.session && !cfg.login) return report('logged_out', 'Not logged in. Click "Log in" on the settings page.');

  report('connecting', 'Connecting to Telegram…');
  const client = new TelegramClient(new StringSession(cfg.session || ''), apiId, cfg.apiHash, {
    connectionRetries: 10,
    autoReconnect: true,
    catchUp: false            // never trade signals that were posted while the browser was closed
  });
  if (client.setLogLevel) client.setLogLevel('error');
  S.client = client;

  if (cfg.session) {
    await client.connect();
    if (!(await client.checkAuthorization())) {
      send({ type: 'TG_SESSION', session: '' });
      await stop();
      return report('logged_out', 'Your Telegram login has ended. Log in again.');
    }
  } else {
    S.lastError = '';
    await client.start({
      phoneNumber: cfg.phone ? cfg.phone : () => ask('phone', 'Enter your phone number'),
      phoneCode: viaApp => ask('code', viaApp ? 'Telegram sent a login code to your Telegram app' : 'Telegram sent a login code by SMS'),
      password: hint => ask('password', 'Enter your 2-step verification password' + (hint ? ` (hint: ${hint})` : '')),
      onError: async err => {
        const m = err.errorMessage || err.message || String(err);
        S.lastError = m;
        if (/cancel/i.test(m)) return true;
        return !/CODE_INVALID|CODE_EMPTY|PASSWORD_HASH_INVALID|PASSWORD_EMPTY/i.test(m); // wrong code/password: ask again
      }
    });
    if (gen !== S.gen) return;
    send({ type: 'TG_SESSION', session: client.session.save() });
  }
  if (gen !== S.gen) return;

  const me = await client.getMe();
  S.me = { name: utils.getDisplayName(me), username: me.username || '' };
  await applyWatch(cfg.watchIds);
  report('connected', connectedDetail());
}

async function applyWatch(ids) {
  if (S.stopWatch) { S.stopWatch(); S.stopWatch = null; }
  S.watching = 0;
  const client = S.client;
  ids = (ids || []).map(String);
  if (!client || !ids.length) return;
  const dialogs = await client.getDialogs({ limit: 500 });
  const entities = [];
  const found = new Set();
  for (const d of dialogs) {
    const id = String(d.id);
    if (ids.includes(id) && d.entity) {
      entities.push(d.entity);
      found.add(id);
      S.titles.set(id, d.title || d.name || id);
      S.usernames.set(id, d.entity.username || '');
    }
  }
  // chats added by ID before logging in only know their ID: send the real names
  const named = {};
  for (const c of (S.cfg && S.cfg.watchChats) || []) {
    const id = String(c.id);
    if (found.has(id) && String(c.title) === id) named[id] = S.titles.get(id);
  }
  if (Object.keys(named).length) send({ type: 'TG_TITLES', titles: named });
  // chats added by link/@username that are not in the chat list yet
  for (const c of (S.cfg && S.cfg.watchChats) || []) {
    if (found.has(String(c.id)) || !ids.includes(String(c.id)) || !c.username) continue;
    try {
      const e = await client.getEntity(c.username);
      entities.push(e);
      S.titles.set(String(c.id), c.title);
      S.usernames.set(String(c.id), e.username || '');
    } catch { /* not reachable now */ }
  }
  S.watching = entities.length;
  if (!entities.length) return;
  // watch() also polls the channels, so signals arrive even when Telegram does not push them.
  S.stopWatch = client.updates.watch(entities, onUpdate, {
    events: ['newMessage', 'newChannelMessage', 'editMessage', 'editChannelMessage'],
    backfill: 20   // after a long gap, still deliver its last 20 messages (too old ones are dropped by age)
  });
}

function onUpdate(update) {
  // `missed` updates were not pushed live: fetched by polling the channel (Telegram often does not push busy
  // channels), after a reconnect or a restart. They are kept: the background drops old messages (maxSignalAgeSec,
  // logged as "expired") and the same message twice (chat:message id).
  const m = update.message;
  if (!m || m.className !== 'Message' || !m.peerId) return;
  // In a private chat (e.g. with a signal bot) only the other side's messages count, not what you type.
  // (In your own channel your posts are "out" too, so only skip them in private chats.)
  if (m.out && m.peerId.className === 'PeerUser') return;
  const chatId = utils.getPeerId(m.peerId);
  const edited = /edit/i.test(update.className || '');
  emit(chatId, S.titles.get(chatId) || chatId, m.id, m.message, edited, edited ? (m.editDate || m.date) : m.date, S.usernames.get(String(chatId)));
}

async function listChats() {
  if (!S.client || S.status !== 'connected') throw new Error('Log in to Telegram first');
  const dialogs = await S.client.getDialogs({ limit: 500 });
  return dialogs
    .filter(d => d.entity && d.id != null)
    .map(d => ({
      id: String(d.id),
      title: d.title || d.name || String(d.id),
      username: d.entity.username || '',
      type: d.isChannel && !d.isGroup ? 'channel' : d.isGroup ? 'group' : d.entity.bot ? 'bot' : 'user'
    }));
}

// "https://t.me/TaniaSmartAlertsBot", "t.me/name", "@name" or "name" -> chat to watch
function usernameFromLink(link) {
  const s = String(link || '').trim();
  const m = s.match(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.(?:me|dog)\/([A-Za-z0-9_]{4,32})(?:[/?#].*)?$/i) || s.match(/^@?([A-Za-z][A-Za-z0-9_]{3,31})$/);
  return m ? m[1] : null;
}

async function resolveChat(link) {
  if (!S.client || S.status !== 'connected') throw new Error('Log in to Telegram first');
  if (/t\.me\/(\+|joinchat)/i.test(link)) throw new Error('This is an invite link. Join the channel in Telegram first, then use "Load my chats".');
  // a chat ID such as -1003136521125 (private channels have no link): find it in your chats
  const idText = String(link || '').trim();
  if (/^-?\d{5,}$/.test(idText)) {
    const dialogs = await S.client.getDialogs({ limit: 500 });
    const want = idText.replace(/^-100/, '').replace(/^-/, '');
    const d = dialogs.find(x => { const pid = String(utils.getPeerId(x.entity)); return pid === idText || pid.replace(/^-100/, '').replace(/^-/, '') === want; });
    if (!d) throw new Error(`No chat with ID ${idText} in your Telegram. Join that channel first.`);
    const e = d.entity;
    const type = e.className === 'User' ? (e.bot ? 'bot' : 'user') : e.className === 'Channel' ? (e.broadcast ? 'channel' : 'group') : 'group';
    return { id: utils.getPeerId(e), title: utils.getDisplayName(e) || idText, type, ...(e.username ? { username: e.username } : {}) };
  }
  const username = usernameFromLink(link);
  if (!username) throw new Error('Paste a link like https://t.me/name, @name, or a chat ID like -1003136521125');
  let e;
  try { e = await S.client.getEntity(username); }
  catch (err) { throw new Error(`Telegram does not know "${username}" (${err.errorMessage || err.message})`); }
  const type = e.className === 'User' ? (e.bot ? 'bot' : 'user') : e.className === 'Channel' ? (e.broadcast ? 'channel' : 'group') : 'group';
  return { id: utils.getPeerId(e), title: utils.getDisplayName(e) || username, type, username };
}

async function logout() {
  if (S.client && S.status === 'connected') {
    try { await S.client.invoke(new Api.auth.LogOut()); } catch { /* ignore */ }
  }
  ++S.gen;
  await stop();
  send({ type: 'TG_SESSION', session: '' });
  report('logged_out', 'Logged out');
}

// ---------- bot (Bot API long polling) ----------
async function startBot(cfg, gen) {
  const token = String(cfg.botToken || '').trim();
  if (!/^\d+:[\w-]{20,}$/.test(token)) return report('not_configured', 'Enter your bot token (from @BotFather) on the settings page');
  const ctl = new AbortController();
  S.bot = ctl;
  const api = async (method, params = {}) => {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params), signal: ctl.signal
    });
    const j = await r.json();
    if (!j.ok) throw new Error(j.description || `HTTP ${r.status}`);
    return j.result;
  };

  report('connecting', 'Connecting the bot…');
  const me = await api('getMe');
  S.me = { name: me.first_name, username: me.username || '' };

  // skip everything that arrived before now
  let offset = 0;
  const old = await api('getUpdates', { offset: -1, timeout: 0 });
  if (old.length) offset = old[old.length - 1].update_id + 1;

  S.watching = (cfg.watchIds || []).length;
  report('connected', connectedDetail());
  while (S.bot === ctl && gen === S.gen) {
    try {
      const updates = await api('getUpdates', {
        offset, timeout: 50, allowed_updates: ['message', 'channel_post', 'edited_message', 'edited_channel_post']
      });
      if (S.status !== 'connected') report('connected', connectedDetail());
      for (const u of updates) {
        offset = u.update_id + 1;
        const m = u.message || u.channel_post || u.edited_message || u.edited_channel_post;
        if (!m || !m.chat) continue;
        const id = String(m.chat.id);
        const title = m.chat.title || [m.chat.first_name, m.chat.last_name].filter(Boolean).join(' ') || m.chat.username || id;
        send({ type: 'TG_CHAT_SEEN', chat: { id, title, type: m.chat.type } });
        if (!(S.cfg.watchIds || []).map(String).includes(id)) continue;
        const edited = !!(u.edited_message || u.edited_channel_post);
        emit(id, title, m.message_id, m.text || m.caption || '', edited, edited ? (m.edit_date || m.date) : m.date, m.chat.username || '');
      }
    } catch (e) {
      if (ctl.signal.aborted) return;
      report('error', `${e.message} (retrying in 5 s)`);
      await sleep(5000);
    }
  }
}

// ---------- commands from the background script ----------
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'offscreen') return;
  (async () => {
    switch (msg.cmd) {
      case 'start':
        start(msg.cfg);                 // not awaited: login waits for the user's code
        return { ok: true };
      case 'input': {
        const w = S.waiters[msg.kind];
        if (!w) throw new Error(`Telegram is not asking for the ${msg.kind} right now`);
        delete S.waiters[msg.kind];
        report('connecting', 'Checking…');
        w.resolve(String(msg.value || '').trim());
        return { ok: true };
      }
      case 'watch':
        if (S.cfg) { S.cfg.watchIds = msg.watchIds || []; S.cfg.watchChats = msg.watchChats || []; }
        if (S.status === 'connected') {
          if (S.cfg.tgSource === 'bot') S.watching = S.cfg.watchIds.length;
          else await applyWatch(S.cfg.watchIds);
          report('connected', connectedDetail());
        }
        return { ok: true };
      case 'resolve':
        return { ok: true, chat: await resolveChat(msg.link) };
      case 'chats':
        return { ok: true, chats: await listChats() };
      case 'logout':
        await logout();
        return { ok: true };
      case 'status':
        return { ok: true, status: S.status, detail: S.detail, me: S.me };
    }
    return { ok: false, error: 'unknown command' };
  })().then(sendResponse, e => sendResponse({ ok: false, error: e.errorMessage || e.message }));
  return true;
});

// Ask the background script for the settings and connect.
chrome.runtime.sendMessage({ type: 'TG_OFFSCREEN_READY' })
  .then(r => { if (r && r.cfg) start(r.cfg); })
  .catch(() => {});
