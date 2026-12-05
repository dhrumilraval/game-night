# Game Night

**Secret Hitler · Mafia · Texas Hold’em · Teen Patti · Blackjack · Liar’s Deck**, played on the phones in the room. One person creates a room and everyone else scans a QR code. There's no app to install.

It works three ways:

| | **Online** | **No internet, phones only** | **No internet, with a server** |
|---|---|---|---|
| Needs | Internet on every phone | One Wi‑Fi or hotspot (no data) | A laptop or Android phone running `node server.js` |
| How phones join | Scan the room's QR code | Each player pairs with the host by scanning QR codes | Open the server's address |
| Who keeps the game | The host's phone (keep it open) | The host's phone (keep it open) | The server (phones can lock) |
| Works on | Any phone | Any phone, including an iPhone host | Any phone; the server needs a laptop or Android |

The same `index.html` is used for all three.

---

## Online mode

Open **https://dhrumilraval.github.io/game-night/** on any phone.

1. **Host:** type your name and tap **Create a room**. A room code and a QR code appear.
2. **Everyone else:** scan the QR code, or open the link and type the 4‑letter code.
3. Keep the host's phone on this page with the screen on. If it locks, the game pauses until it's opened again.

---

## No internet, phones only (QR pairing)

There's no server and nothing to install except the app itself. The phones connect directly over a hotspot.

**Before you go offline, on every phone:** open https://dhrumilraval.github.io/game-night/ once and add it to the home screen. On iPhone, tap Share → **Add to Home Screen**; on Android, open the Chrome menu → **Install app** or **Add to Home screen**. It then opens with no internet.

**At the table:**

1. Turn on any phone's **hotspot** (mobile data can be off) and put every phone on it, or use any shared Wi‑Fi.
2. **Host:** open Game Night, type your name, and tap **Host without internet**.
3. **Each player:** open Game Night, type their name, and tap **Join without internet**. A QR code appears.
4. **Host:** tap **Add a player** and scan that code. A reply QR appears.
5. **Player:** tap **Next: scan the host's reply** and scan it. They're in. Repeat for each player.

**Good to know**

- **Keep the host's phone awake** with the app open, because it runs the game. Set Auto‑Lock to Never while playing.
- **Why switching apps disconnects you:** with no server, each player's phone holds a direct link to the host's phone. iPhones and Android phones pause a web app as soon as you leave it or lock the screen, and that drops the link. Online mode reconnects by itself; without internet, it takes one scan.
- **A player drops off (one scan):** the host taps **Reconnect ‹name›** on the banner and shows the QR code; the player taps **Scan the host's code**. They get their seat and cards back. If that ever fails, **Pair the long way** (two scans) is still there.
- **The host's app reloads:** the game is restored and players come back the same way, one scan each.
- **Camera won't open?** Each pairing screen has a "use text instead" option. Copy the code and send it to the other phone over Bluetooth, Nearby Share or AirDrop, then paste it in.
- **Updates:** when a new version is published, the installed app shows “A new version of Game Night is ready” the next time it's opened with internet. Tap **Update now**.
- **Some hotspots block phones from talking to each other** ("client isolation"). If pairing never connects, try another phone's hotspot.

---

## No internet, with a server

One device runs the server and every phone joins its Wi‑Fi or hotspot.

### On a laptop (Windows)

1. Install Node.js (LTS) from https://nodejs.org. You only need to do this once.
2. Download this repo: **Code → Download ZIP**, then unzip it.
3. Double‑click **`start-server.bat`**. The window shows an address like `http://192.168.43.120:8000`.
4. Connect every phone to the same Wi‑Fi, or to the laptop's or a phone's hotspot, and open that address.

On Mac or Linux, run `./start-server.sh` or `node server.js` instead.

> The first time, Windows may ask whether Node.js can use the network. Allow **Private networks**.

### On an Android phone (Termux)

No laptop? An Android phone can be the server and the hotspot at the same time.

1. Install **Termux** from F‑Droid. The Play Store version is outdated.
2. Run this once in Termux, while you still have internet:
   ```sh
   pkg install nodejs git
   git clone https://github.com/dhrumilraval/game-night
   ```
3. On game night, turn on that phone's **hotspot** and have everyone connect to it. Then in Termux:
   ```sh
   cd game-night && ./start-server.sh
   ```
4. Open the address it prints on every phone. If it can't detect one, use the hotspot phone's IP from Settings → About phone → Status. It's often `http://192.168.43.1:8000`.

`start-server.sh` keeps the phone awake with `termux-wake-lock`, so the server keeps running with the screen off.

iPhones can join any game, but they can't run the server.

### Good to know

- Games are saved. If the server stops (Ctrl+C, a crash, a reboot), start it again and every phone reconnects to the same game by itself.
- Use a different port with `PORT=9000 node server.js`. On Windows, run `set PORT=9000` first.
- The server needs only Node.js 16 or newer. No `npm install`.

---

## The games

| Game | Players | Notes |
|---|---|---|
| **Secret Hitler** | 5–10 | Official rules: powers, veto, term limits, three failed votes in a row |
| **Mafia** | 4+ | Host sets number of Mafia, Doctor, Detective, and role reveal on death. Everyone taps something at night so special roles stay hidden |
| **Texas Hold’em** | 2–10 | No‑limit with side pots shown live. **Tournament** (default): blinds rise every 5–15 hands, no rebuys, players finish in places, one winner. **Cash game**: fixed blinds and rebuys. Your cards are dealt face down; tap to look |
| **Teen Patti** | 2–10 | Blind/seen, chaal, raise, pack, show, side show, boot and pot limit. Whoever asks for a show or side show loses a tie. **Tournament** (default): the boot rises every 5–15 hands, no rebuys, short stacks play all in, one winner. **Cash game**: fixed boot and rebuys |
| **Liar’s Deck** | 2–6 | The bluffing card game from *Liar’s Bar*: play 1–3 cards face down as the table card, call “Liar!”, and the loser pulls the trigger on their own 6‑chamber revolver. Jokers are wild. Last one standing wins |
| **Blackjack** | 1–7 | Everyone plays the dealer at the same time. Hit, stand, double, split (up to 4 hands). Blackjack pays 3:2. The dealer peeks for blackjack. Host sets decks (1–8), minimum bet and soft‑17 rule |

**New to poker or Teen Patti?** Each player sees a hand-strength helper on their own phone (each player can turn theirs off, and the host can turn it off for everyone): their chance to win against the players still in, a plain label (Weak / Average / Strong / Very strong), the name of their hand, Hold'em draws ("Flush draw: 9 cards complete it") and a tappable hand-rankings cheat sheet. 
Card games use **play chips only**. Stacks carry over between hands and a chip count tracks who's up. The host can fold (or, in Blackjack, stand) for anyone who wanders off mid‑hand, and late arrivals can **Sit down** between hands.

**Someone left for good?** In every game the host can open **Remove a player who left** (under the game) and take them out, so everyone else can keep playing. Players shown with a grey dot are disconnected. In Secret Hitler they count as executed (if they were Hitler, the game ends with no winner); in Mafia they count as dead; in Liar's Deck they're out; at card tables they fold and leave the table (cash game: they keep their chips and can sit back down; tournament: they take the lowest place still open). They stay in the room and can watch.

---

## For developers

```
index.html        built single-file app (served by GitHub Pages and by server.js)
server.js         offline server: zero dependencies, runs the same engine
src/engine.js     rooms + Secret Hitler + Mafia (pure logic, works in browser and Node)
src/cards.js      Texas Hold'em, Teen Patti and Blackjack (hand evaluators, betting, side pots, dealer)
src/liars.js      Liar's Deck (bluffing + revolver roulette)
src/app.js        UI and networking (PeerJS online, QR-paired WebRTC offline, server-sent events with server.js)
sw.js, manifest.webmanifest, icon-*.png   installable app that opens offline
src/style.css
build.js          inlines everything into index.html
test/             rule fuzz tests and multi-phone browser tests
```

```sh
npm install           # only for building and testing
npm run build         # regenerate index.html after editing src/
npm test              # rule fuzzing: ~9k games, ~15k poker/teen patti hands, ~8k blackjack rounds
npm run test:offline  # headless phones with the internet blocked: server mode, and QR pairing with no server
```

Online mode uses [PeerJS](https://peerjs.com) (MIT) for WebRTC. Its free public server is only used for the initial handshake. QR codes come from [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT).

*Secret Hitler* is designed by Goat, Wolf & Cabbage and licensed CC BY‑NC‑SA 4.0. *Liar’s Deck* recreates the rules of the card mode from *Liar’s Bar* (Curve Animation) with original visuals. This project isn’t affiliated with either. It's a fan‑made helper for personal, non‑commercial play.
