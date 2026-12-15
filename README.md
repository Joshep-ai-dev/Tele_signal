# Telegram → Cwallet Signal Trader (Chrome extension)

Receives trading signals **directly from Telegram** (no Telegram Web, no scraping) and places the order on **Cwallet**:
entry price, size (% of balance), leverage, Take-Profit and Stop-Loss.

```
Sell: 3714 - 3718        ->  SELL limit 3722  (best price of the zone + offset 4)
SL: 3725                 ->  Stop-loss 3729
TP1: 3707                ->  Take-profit 3711 (or TP2, or one order per TP)
TP2: 3690
```

## How Telegram is connected

Choose one on the settings page:

| | **My Telegram account** (recommended) | **Bot** |
|---|---|---|
| Works with | any channel you joined, also private VIP channels | only channels/groups where you can add your bot as admin |
| Needs | `api_id` + `api_hash` from my.telegram.org, your phone number, a login code | a bot token from @BotFather |
| How | MTProto, the same protocol as the Telegram app ([teleproto](https://www.npmjs.com/package/teleproto)) | Bot API |

The connection runs in a hidden extension page, so no Telegram tab is needed. It reconnects by itself.
Only the channels you tick are read. Messages older than 5 minutes are ignored, for example after the PC was asleep.

## Install

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the **`Tele_signal`** folder (the one with `manifest.json`).
4. Pin the extension (puzzle icon → pin "Signal Trader"). Click its toolbar icon to open Signal Trader in Chrome's side panel beside Telegram Web.

## Setup (one time)

**Telegram (account):**
1. Go to <https://my.telegram.org/apps>, log in with your phone, and create an app (any name, e.g. "signals").
   Copy **api_id** and **api_hash**.
2. Extension icon → **Settings & Cwallet setup** → **Telegram**: paste api_id, api_hash and your phone (`+82…`). Click **Log in**.
3. Telegram sends a code to your Telegram app. Type it in the box that appears. If you use 2-step verification, the password box appears next.
4. Click **Load my chats** and tick your signal channel.

**Telegram (bot):** choose **Bot**, paste the token, click **Save & connect**, post one message in the channel, then **Load my chats** and tick it.

**Cwallet:**
1. Open Cwallet's **futures trading page** for your pair and log in. Copy its address into **Cwallet trading page URL**.
2. Under **Cwallet page setup**, click **Pick** on each row and click that element on the Cwallet page. Then click **Test all**.
3. Keep **Dry run** ON. Paste a signal in the popup and click **Send to Cwallet**. The form is filled and the button is highlighted, but no order is placed.
4. When everything is correct, turn **Dry run** OFF.

## Settings

| Setting | Meaning |
|---|---|
| Size type / Size | **% of available balance** (default, e.g. `10` = 10%) or a fixed amount |
| How to apply the % | Auto tries: your % box → the exact "25%" button → the % slider → balance × % typed into the size box |
| Leverage | Set before every order (skipped if it is already right) |
| Price offset | Added to every signal price before it goes to Cwallet (default **+4**). Negative numbers subtract |
| Entry | `best` = Sell at top / Buy at bottom of the zone, `middle`, `worst` (fills faster), or `market` |
| Take profit | TP1, TP2, last TP, or **split**: one order per TP |
| Ask first / Auto trade | Ask = notification with **Place order / Ignore**. Auto = place right away |
| Dry run | Fill everything, but never click the final Buy/Sell button |

## Safety

- Only messages from the chats you ticked are used. The same message (also when edited) is traded only once.
- Old messages (more than 300 s, adjustable) are never traded.
- The signal is rejected if TP/SL do not match the side.
- An order is **never** placed if the Stop-Loss cannot be filled. All boxes are checked again before submit.
- Your Telegram login stays only in this browser profile. The extension only reads messages; it never sends any.
  **Log out** in the settings, or end the session in Telegram → Settings → Devices, to remove it.

## Development

```
cd dev
npm install          # teleproto (Telegram client) + esbuild
npm run build        # builds offscreen/telegram.bundle.js from dev/src/offscreen-telegram.js
npm test             # parser + Cwallet form tests + end-to-end test of the extension (uses Microsoft Edge)
```

```
Tele_signal/               <- load this folder in Chrome
  manifest.json
  background.js            signals → ask you → Cwallet tab; keeps the Telegram page alive
  offscreen/               hidden page with the Telegram connection (built bundle)
  content/cwallet.js       fills the Cwallet order form, element picker
  lib/parser.js            reads the signal text, builds the orders (offset, size, TP)
  lib/defaults.js          default settings
  popup/  options/  ui/  icons/
  dev/                     developer tools only (not needed to use the extension)
    src/offscreen-telegram.js  Telegram client source (account + bot)
    test/                      tests
```

## Limits

- Cwallet has no public trading API. The extension clicks and types on the Cwallet web page, so the Cwallet tab must be open and logged in.
  If Cwallet changes its page, use **Pick** again.
- Chrome must be running. The Telegram connection lives in the browser.

**Trading with leverage is risky. Test with Dry run and a small size first.**
