// Shared defaults (loaded by background, popup and options pages).
/* exported TS_DEFAULTS, TS_SELECTOR_KEYS */

var TS_DEFAULTS = {
  enabled: true,            // listen to Telegram signals
  mode: 'confirm',          // 'confirm' = ask before every order, 'auto' = place immediately
  keepAwake: true,          // prevent Windows sleep while automatic trading is active
  dryRun: false,            // removed from the UI: orders are always real
  tgSource: 'account',      // 'account' = your Telegram account (any channel you joined), 'bot' = Bot API token
  apiId: '',                // from https://my.telegram.org (account mode)
  apiHash: '',
  phone: '',                // international format, e.g. +821012345678
  botToken: '',             // from @BotFather (bot mode)
  watchChats: [],           // [{ id, title, type }] chats whose messages are read as signals
  maxSignalAgeSec: 300,     // ignore messages older than this (e.g. after the PC was asleep)
  defaultSymbol: 'XAUUSDT', // used when the signal has no symbol
  symbolAliases: 'GOLD=XAUUSDT\nXAUUSD=XAUUSDT\nXAU=XAUUSDT',
  tradeUrl: 'https://cwallet.com/',  // Cwallet trading page. May contain {symbol}
  sizeMode: 'percent',      // fixed: every order uses 100% of the available balance (no setting in the UI)
  size: '100',               // percent (e.g. 10 = 10%) or fixed amount, depending on sizeMode
  percentMethod: 'auto',    // auto | input | button | slider | balance  (how the % is applied on Cwallet)
  percentTimesLeverage: false, // balance method only: size box = balance × % × leverage (position value)
  sizeDecimals: 2,
  leverage: 20,
  autoConfirm: true,        // click Cwallet's "confirm order" window after Buy/Sell
  setLeverage: false,       // leverage is never changed while placing an order
  zoneWidth: 1,             // "zone" entry: the entry window is this many points wide...
  zoneInset: 0.5,           // ...and starts this far inside the better edge (BUY: low edge, SELL: high edge)
  zoneBetter: 1,            // also enter at a better price, up to this many points past the window (BUY below, SELL above); never at the SL
  zoneWaitMin: 15,          // "zone" entry: give up when the price has not reached the window in this time
  entryMode: 'zone',        // zone (wait for the price in the entry zone, then market) | limit_best | limit_mid | limit_worst | market. A "LIMIT" message is always a limit order.
  tpMode: 'tp1',            // tp1 | tp2 | last | split
  priceDecimals: 2,
  autoPriceConversion: true, // translate TaniaSmart XAUUSD levels to Cwallet XAUUSDT using live quote difference
  taniaPriceSelector: '',    // optional CSS selector for TaniaSmart's live XAUUSD quote
  priceOffset: 0,            // manual fallback when automatic conversion is disabled
  stepDelay: 150,           // ms to let Cwallet react after a click (tabs, TP/SL checkbox)
  dedupeHours: 12,          // ignore the same signal again within this time
  confirmTimeoutMin: 10,
  // close messages from the signal channel ("CLOSE HALF", "MOVE STOP LOSS TO ENTRY", "CLOSE ALL")
  // Close messages, one rule per message type (see TS_CLOSE_RULES): 'ask' | 'auto' | 'ignore'
  actHalf: 'ask',            // "CLOSE HALF"            -> close pctHalf
  actPartial: 'ask',         // "CLOSE PARTIAL", "close 30%" -> close pctPartial (a % in the message wins)
  actSlEntry: 'ask',         // "MOVE STOP LOSS TO ENTRY"
  actCloseAll: 'ask',        // "CLOSE ALL", "Let's fully close Gold"
  actSmallLot: 'ask',        // "SMALL LOT HOLDERS CAN FULLY CLOSE" -> close all
  actBook: 'ignore',         // "Book some profits"     -> close pctBook
  actRunning: 'ignore',      // "Gold – 65+ pips profit running" -> runningDo
  pctHalf: 50,
  pctPartial: 50,
  pctBook: 30,
  pctRunning: 30,
  runningDo: 'sl_entry',     // 'sl_entry' | 'close' (close pctRunning)
  alertWindow: true,        // "Ask me first": open a window in front with the signal
  alertSound: true,         // play a chime (new signal, order placed / failed)
  alertRepeat: true,        // repeat the chime until the signal is placed / ignored
  alertVolume: 80,          // 0-100    // pending signals expire after this many minutes
  selectors: {}             // key -> CSS selector (set with "Pick" on the options page)
};

// Elements of the Cwallet order form the extension needs.
// kind: 'input' or 'click'.
var TS_SELECTOR_KEYS = [
  { key: 'leverageButton',  kind: 'click', label: 'Leverage button',          help: 'Button that shows the leverage (e.g. "20x") and opens the leverage box.' },
  { key: 'leverageInput',   kind: 'input', label: 'Leverage input',           help: 'Number box inside the leverage box.' },
  { key: 'leverageConfirm', kind: 'click', label: 'Leverage confirm',         help: 'Confirm / OK button of the leverage box.' },
  { key: 'limitTab',        kind: 'click', label: 'Limit tab',                help: 'Tab that switches the form to a Limit order.' },
  { key: 'marketTab',       kind: 'click', label: 'Market tab',               help: 'Tab that switches the form to a Market order.' },
  { key: 'buyTab',          kind: 'click', label: 'Buy/Long side tab',        help: 'Optional. Only if the form has separate Buy / Sell tabs at the top.' },
  { key: 'sellTab',         kind: 'click', label: 'Sell/Short side tab',      help: 'Optional. Only if the form has separate Buy / Sell tabs at the top.' },
  { key: 'priceInput',      kind: 'input', label: 'Price input',              help: 'Limit price box.' },
  { key: 'tpslToggle',      kind: 'click', label: 'TP/SL checkbox',           help: 'Checkbox or switch that shows the Take-Profit / Stop-Loss boxes.' },
  { key: 'tpInput',         kind: 'input', label: 'Take-Profit input',        help: 'Take-profit price box.' },
  { key: 'slInput',         kind: 'input', label: 'Stop-Loss input',          help: 'Stop-loss price box.' },
  { key: 'buySubmit',       kind: 'click', label: 'Buy/Long submit button',   help: 'Final button that places a Buy / Long order.' },
  { key: 'sellSubmit',      kind: 'click', label: 'Sell/Short submit button', help: 'Final button that places a Sell / Short order.' },
  { key: 'confirmButton',   kind: 'click', label: 'Order confirm (popup)',    help: 'Optional. Confirm button of the "are you sure?" box after submit.' },
  { key: 'positionsTab',    kind: 'click', label: 'Positions tab',            help: 'Optional. Tab under the chart that lists your open positions.' },
  { key: 'positionClose',   kind: 'click', label: 'Position close button',    help: 'Optional. The Close / Market close button on your open position.' },
  { key: 'positionTpsl',    kind: 'click', label: 'Position TP/SL button',    help: 'Optional. The button on your open position that edits its TP / SL.' },
  { key: 'lastPrice',       kind: 'text',  label: 'Live price',               help: 'Optional. The live XAU price (e.g. "Mark Price 3,706.55" at the top). Used to wait until the price is in the entry zone.' }
];

// Close-message types shown on the side panel and the settings page.
const TS_CLOSE_RULES = [
  { key: 'Half',     label: 'Close half',              example: '"CLOSE HALF FOR 51+ PIPS PROFIT"',          pct: 'pctHalf', does: 'Closes' },
  { key: 'Partial',  label: 'Close partial',           example: '"XAUUSD CLOSE PARTIAL 106+ PIPS PROFIT", "close 30%"', pct: 'pctPartial', does: 'Closes' },
  { key: 'SlEntry',  label: 'Move SL to entry',        example: '"MOVE STOP LOSS TO ENTRY"',                 does: 'Sets the stop loss to the entry price' },
  { key: 'CloseAll', label: 'Close all',               example: '"CLOSE ALL", "Let\'s fully close Gold"',     does: 'Closes the whole position' },
  { key: 'SmallLot', label: 'Small lot holders close', example: '"SMALL LOT HOLDERS CAN FULLY CLOSE"',        does: 'Closes the whole position' },
  { key: 'Book',     label: 'Book some profits',       example: '"Book some profits"',                       pct: 'pctBook', does: 'Closes' },
  { key: 'Running',  label: 'Profit running',          example: '"Gold – 65+ pips profit running"',          pct: 'pctRunning', doKey: 'runningDo', does: '' }
];
if (typeof self !== 'undefined') self.TS_CLOSE_RULES = TS_CLOSE_RULES;
