# Барва

A card game that runs entirely in the browser: the engine is written in
[Blood](https://github.com/anomalyco/blood) and compiled to WebAssembly, and friends play
peer to peer. There is no game server. The UI is in Ukrainian; the game has its own name, cards
and table and follows Uno-like rules.

## Run

`docs/` is the whole site, ready to be served by any static host (GitHub Pages: branch `main`,
folder `/docs`). Locally:

```bash
python3 -m http.server 8737 --bind 127.0.0.1 -d docs
```

Then open http://127.0.0.1:8737. Opening `index.html` as a file does not work: browsers only load
workers and WebAssembly over HTTP(S).

## Build and test

`docs/barva.wasm` is committed, so only changes in `engine/` need a build. It takes Blood
(tested with 0.0.28, which is pre-alpha) and a `wasm-ld` linker: the one inside a Rust toolchain
is found automatically, otherwise install LLVM's `lld` or set `BLOOD_WASM_LD`.

```bash
./build.sh
```

For a host that serves pages in a CSP sandbox, or behind a password in the address, `node
single.mjs` packs the whole game into one file, `dist/index.html`; a built copy is in the repository,
so build it again after changing anything under `docs/`. There the browser keeps no
storage, so names and settings are not remembered.

```bash
node --test tests/engine.test.mjs
```

| File | |
|---|---|
| `engine/game.blood` | the rules |
| `engine/policy.blood`, `engine/search.blood` | how the bots think |
| `engine/table.blood` | one match, as a list of events per action |
| `engine/rooms.blood` | a room of people and bots |
| `engine/api.blood` | the JSON doors into the module |
| `docs/api.js`, `docs/worker.js`, `docs/engine.js` | runs the engine in a worker |
| `docs/post.js`, `docs/peer.js` | introductions and direct links between browsers |
| `docs/app.js`, `docs/scene.js`, `docs/art.js` | game flow, WebGL2 table, card art |

Opened with `?manual` the page stops its own clock and exposes `window.barva.step(ms)`, so single
frames can be captured.

## Playing

One person against one to three bots at three strengths, for one round or to 200 / 500 points.
Click a card to play it, the deck to draw; `H` asks the engine for advice. Keys: arrows and
Enter, `D`, `P`, `U` (last card), `C` (catch), `M` (sound).

## Playing with friends

Choose "З друзями", create a room and send the invite link. Up to four people share a table and
bots take the empty seats. A player who stays away for 30 seconds is played by a bot until they
return.

- **The room lives in the tab of whoever created it.** Closing or reloading that tab ends the
  game. A guest may reload and returns to the same chair.
- **Introductions use public services.** Two browsers cannot find each other on their own, so
  they swap connection details (which include IP addresses) through two public MQTT brokers,
  `broker.emqx.io` and `broker.hivemq.com`, encrypted with a key derived from the room code.
  Public STUN servers of Google and Cloudflare tell each browser its own address, so they see it
  too. Cards and moves travel only between the browsers. All of these are free services with no
  promise of staying up.
- **No relay (TURN) server.** Some mobile and corporate networks do not allow a direct
  connection; the game says so.
- **The creator has to be trusted.** Their browser shuffles and holds every hand. Guests are
  sent only their own cards, but the creator could read the others, or rig a deal, by changing
  their own copy of the page.
- **The room code is the key, so send it only to friends.** Anyone who has it can take a free
  seat until the game starts, and could even answer a newcomer pretending to be the creator.

## Rules

108 cards, 7 each, 2-4 players. With two players Reverse acts as Skip. Draw Two and Wild Draw
Four do not stack; the victim draws and loses the turn. Wild Draw Four is legal only with no card
of the current colour (no bluffing, no challenges). A player may draw with a playable card in
hand, and may then play only the drawn card. The winner scores the other hands: numbers at face
value, actions 20, wilds 50. A player who forgets to call the last card can be caught and draws
two.

## How the strong bot plays

1. **Sampling.** Hidden hands are dealt many times over from the unseen cards. A player who drew
   instead of following a colour is assumed to lack it, apart from cards drawn since.
2. **Search.** Every legal move is tried on the same sampled deals with the same random seed, and
   played to the end by the heuristic. Moves that are clearly worse are dropped early.
3. **Heuristic.** 28 features per move (card counting, blocking a short opponent, wild management
   and so on), with separate weights for heads-up and larger tables, tuned by self-play.

Round win rate of one seat against identical opponents in all the others, measured on the Rust
implementation this engine was ported from (they give the same moves for the same deals):

| Matchup | 2 players (fair 50%) | 4 players (fair 25%) | Games |
|---|---|---|---|
| heuristic vs random | 98.3% | 92.4% | 400 000 |
| heuristic vs greedy (dumps its most expensive card) | 65.6% | 35.0% | 400 000 |
| search vs heuristic | 53.2% | 25.4% | 6 000 (+-1.3) at 2, 24 000 (+-0.6) at 4 |

The game is mostly luck, so these margins are what skill is worth over one round. At four players
the search has shown no measurable gain over the heuristic alone. The Rust version, with its
tuning and arena tools, is in the git history.
