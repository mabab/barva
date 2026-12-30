# uno-engine

A Uno engine: determinized Monte Carlo search over a self-play-tuned heuristic. Rust, no dependencies.

`RULES.md` was not available when this was built, so the engine follows the official Mattel rules
(see "Rules assumed") and defines its own JSON interface. Both are small, separate layers
(`src/game.rs`, `src/protocol.rs`).

## Run

```bash
cargo build --release
```

```bash
echo '{"hand":["R5","RS","W+4","Y3"],"top":"R7","players":[4,2,9],"me":0}' | ./target/release/uno move
```

| Command | What it does |
|---|---|
| `uno move` | Reads one JSON request from stdin, prints the decision. |
| `uno serve` | One request per line in, one reply per line out. |
| `uno play --players 3` | Play against the engine in the terminal. |
| `uno arena --a mc --b heur --games 2000 --players 4` | Strength measurement. Agents: `mc`, `heur`, `heur0` (built-in weights), `greedy`, `random`. |
| `uno tune --players 2 --out w2.txt` | Re-tunes the heads-up weights (`--players 4` for the multiplayer set). |

Options: `--time-ms 300` (per decision), `--worlds N` (cap on sampled deals), `--threads N`,
`--no-infer`, `--w2 FILE`, `--wn FILE`.

## The table (web UI)

```bash
cargo build --release
```

```bash
./target/release/uno ui
```

Then open http://127.0.0.1:8737. `--port` changes the port; `--ui-dir ui` serves the files from
disk instead of the copies built into the binary (for working on them). The UI is in Ukrainian and
is its own game, «Барва», with its own cards and table; it plays by the rules below.

One human against one to three bots, at three strengths (noisy heuristic, heuristic, Monte Carlo
search), for one round or to 200 / 500 points. Click a card to play it, the deck to draw; `H` asks
the engine for advice. Keys: arrows and Enter, `D`, `P`, `U` (last card), `H`, `M` (sound).

The server holds the game and the rules; the page only animates the events it returns. By default it
listens on 127.0.0.1 only; games live in memory (restarting it drops them).

| File | |
|---|---|
| `src/table.rs` | one match against bots, as a list of events per action |
| `src/server.rs` | the HTTP server and JSON endpoints |
| `ui/app.js` | game flow, animation of events, input |
| `ui/scene.js` | WebGL2 renderer: table, cards, shadows, particles |
| `ui/art.js` | card faces, felt and avatars, drawn on canvas |
| `ui/layout.js` | where things sit for wide, square, landscape and upright screens |
| `ui/sound.js` | synthesised sounds |

Opened with `?manual` the page stops its own clock and exposes `window.barva.step(ms)`, so single
frames can be captured; `?seed=7&players=4&level=medium` makes a deal repeatable.

## Playing with friends

In the menu choose "З друзями", create a room and send the invite link. Up to four people share
a table and bots take the empty seats. The server keeps every hand; a browser is sent only its
own cards. Rooms live in memory, so restarting the server ends them. A player who stays away for
30 seconds is played by a bot until they return.

By default the server answers only this computer. To let others in:

```
./target/release/uno ui --host 0.0.0.0 --port 8737
```

Multiplayer needs this server running somewhere: static hosting or a CDN alone cannot do it.
On the public internet put HTTPS in front (tokens travel in request bodies). A reverse proxy on
the same machine must either send `Host: localhost` or the server must be started with `--host`.
Behind a proxy on the same machine solo-game bots may use every core.
There is no rate limiting: someone determined can fill the 200 rooms or keep the processor busy.

## Request

```json
{
  "hand": ["R5", "RS", "W+4", "Y3"],
  "top": "R7",
  "color": "R",
  "players": [4, 2, 9],
  "me": 0,
  "direction": 1,
  "drawn": "R5",
  "discard": ["G7", "B1"],
  "history": [
    {"player": 1, "draw": 1, "color": "G"},
    {"player": 2, "play": "W", "color": "R"},
    {"player": 1, "draw": 2, "penalty": true}
  ],
  "rules": {"wd4_restricted": true, "voluntary_draw": true, "play_drawn": true},
  "time_ms": 300
}
```

- Required: `hand`, `top`, `players` (hand sizes in seat order, yours included), `me`. `color` is
  required when the top card is wild.
- `drawn`: set it right after drawing a card; the answer is then to play it or `pass`.
- `discard` (cards under the top one) and `history` (public events of this round) are optional.
  They let the engine count cards and infer what opponents cannot hold.
- `direction`: `1` follows seat order, `-1` goes against it.

Cards: colour `R Y G B` plus `0`-`9`, `S` (skip), `V` (reverse), `+2`; wilds are `W` and `W+4`.

Reply: `{"action":"play","card":"R5","color":"R","uno":false,"win_rate":0.51,"samples":60200}`,
`{"action":"draw",...}`, `{"action":"pass",...}` or `{"error":"..."}`. `uno: true` means call Uno.

## Rules assumed

108 cards, 7 each, 2-10 players. With two players Reverse acts as Skip. Draw Two and Wild Draw Four
do not stack; the victim draws and loses the turn. Wild Draw Four is legal only with no card of the
current colour (no bluffing, no challenges). A player may draw with a playable card in hand, and may
then play only the drawn card. The winner scores the other hands: numbers at face value, actions 20,
wilds 50. Forgetting to call Uno is not modelled.

## How it plays

1. **Sampling.** Hidden hands are dealt many times over from the unseen cards. A player who drew
   instead of following a colour is assumed to lack it, apart from cards drawn since.
2. **Search.** Every legal move is tried on the same sampled deals with the same random seed, and
   played to the end by the heuristic. Moves that are clearly worse are dropped early.
3. **Heuristic.** 28 features per move (card counting, blocking a short opponent, wild management and
   so on), with separate weights for heads-up and larger tables and an endgame adjustment, tuned by
   cross-entropy self-play.

## Measured strength

Round win rate of one seat against identical opponents in all the others. `greedy` is the naive bot
that dumps its most expensive playable card.

| Matchup | 2 players (fair 50%) | 4 players (fair 25%) | Games |
|---|---|---|---|
| heuristic vs random | 98.3% | 92.4% | 400 000 |
| heuristic vs greedy | 65.6% | 35.0% | 400 000 |
| search vs greedy | 67.0% | 35.2% | 6 000 (+-1.2) |
| search vs heuristic | 53.2% | 25.4% | 6 000 (+-1.3) at 2, 24 000 (+-0.6) at 4 |

Search used 1500 sampled deals per move at two players against greedy and heuristic, 800 (greedy)
and 300 (heuristic) at four.

Uno is mostly luck, so these margins are what skill is worth over a single round. Two limits to
know about:

- At four or more players the search has shown no measurable gain over the heuristic alone.
- The inference from opponents' draws added 0.4 points at two players, within the noise (+-0.8). It
  was measured only against the heuristic, which rarely draws by choice; other opponents may differ.
