# Game Night

**Secret Hitler · Mafia · Texas Hold’em · Teen Patti · Blackjack · Liar’s Deck**, played on the phones in the room. One person creates a room and everyone else scans a QR code. There's no app to install.

It works two ways:

| | **Online mode** | **Offline mode** |
|---|---|---|
| Where it runs | The browser, from GitHub Pages | A small server on a laptop or an Android phone |
| Internet | Needed to connect (phones then talk directly) | **Not needed.** Everyone joins one Wi‑Fi or hotspot |
| Who keeps the game | The host's phone, which has to stay open | The server, so every phone can lock its screen |
| Setup | Open the link | `node server.js` |

The same `index.html` is used for both and detects which mode it's in.

---

## Online mode

Open **https://dhrumilraval.github.io/game-night/** on any phone.

1. **Host:** type your name and tap **Create a room**. A room code and a QR code appear.
2. **Everyone else:** scan the QR code, or open the link and type the 4‑letter code.
3. Keep the host's phone on this page with the screen on. If it locks, the game pauses until it's opened again.

---

## Offline mode (no internet)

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
| **Texas Hold’em** | 2–10 | No‑limit, side pots, rebuys. Blinds from 5/10 to 50/100 |
| **Teen Patti** | 2–10 | Blind/seen, chaal, raise, pack, show, side show, boot and pot limit. Whoever asks for a show or side show loses a tie |
| **Liar’s Deck** | 2–6 | The bluffing card game from *Liar’s Bar*: play 1–3 cards face down as the table card, call “Liar!”, and the loser pulls the trigger on their own 6‑chamber revolver. Jokers are wild. Last one standing wins |
| **Blackjack** | 1–7 | Everyone plays the dealer at the same time. Hit, stand, double, split (up to 4 hands). Blackjack pays 3:2. The dealer peeks for blackjack. Host sets decks (1–8), minimum bet and soft‑17 rule |

Card games use **play chips only**. Stacks carry over between hands and a chip count tracks who's up. The host can fold (or, in Blackjack, stand) for anyone who wanders off mid‑hand, and late arrivals can **Sit down** between hands.

---

## For developers

```
index.html        built single-file app (served by GitHub Pages and by server.js)
server.js         offline server: zero dependencies, runs the same engine
src/engine.js     rooms + Secret Hitler + Mafia (pure logic, works in browser and Node)
src/cards.js      Texas Hold'em, Teen Patti and Blackjack (hand evaluators, betting, side pots, dealer)
src/liars.js      Liar's Deck (bluffing + revolver roulette)
src/app.js        UI and networking (PeerJS online / server-sent events offline)
src/style.css
build.js          inlines everything into index.html
test/             rule fuzz tests and multi-phone browser tests
```

```sh
npm install           # only for building and testing
npm run build         # regenerate index.html after editing src/
npm test              # rule fuzzing: ~9k games, ~15k poker/teen patti hands, ~8k blackjack rounds
npm run test:offline  # 6 headless phones, internet blocked, server restart mid-game
```

Online mode uses [PeerJS](https://peerjs.com) (MIT) for WebRTC. Its free public server is only used for the initial handshake. QR codes come from [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT).

*Secret Hitler* is designed by Goat, Wolf & Cabbage and licensed CC BY‑NC‑SA 4.0. *Liar’s Deck* recreates the rules of the card mode from *Liar’s Bar* (Curve Animation) with original visuals. This project isn’t affiliated with either. It's a fan‑made helper for personal, non‑commercial play.
