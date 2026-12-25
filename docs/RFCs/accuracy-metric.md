# RFC: Live Move Accuracy Metric for Classic NES Tetris

- Status: Draft (open for community feedback)
- Reference engine: [StackRabbit](https://github.com/GregoryCannon/StackRabbit) (evaluated against `master@a1dba35` plus [StackRabbit#47](https://github.com/GregoryCannon/StackRabbit/pull/47) for `skipNnb` and `playerSiblingBreadth`)

## Summary

This RFC defines a live move accuracy metric (`0%` to `100%`) for Classic NES Tetris. It is platform-independent so broadcasts, trainers, and replay tools (such as NestrisChamps or nestris.org) can compute the same number.

- Every placed piece is compared against StackRabbit's best reachable move for that player's movement profile (DAS, tap Hz, or roll Hz).
- Each move's error is capped and averaged across the game, then turned into a `0%` to `100%` score using a smooth exponential decay curve.
- Recommended engine settings are fixed (`aggressionLevel = 'safe'`, `200x5` playouts, `pruningBreadth = 6`, `playerSiblingBreadth = 6`, `skipNnb = true` when next-box preview is visible) so scores stay comparable across matches.
- Implementation details specific to NestrisChamps are separated into the [Addendum](#addendum-nestrischamps-implementation).

## 1. Motivation

Tetris Rate (TRT) and Efficiency tell viewers what a player scored. They do not tell viewers how cleanly the player stacked to get there.

In chess broadcasts, engine accuracy gives commentators a quick way to contrast textbook play against creative, risky, or scrambling games. Classic NES Tetris can do the same using StackRabbit, with two broadcast constraints:

- Pieces lock at 1.5 to 3 pieces per second. Casual viewers cannot compare every drop against a ghost recommendation in real time.
- A live number needs clear separation between play levels:
  - Textbook pro play near `~94%`
  - Creative stacking scoring well around `~86%`
  - Solid intermediate-plus play around `~70%`
  - Scrambling games dropping near `~50%`

## 2. Design Principles

1. Explainable in one sentence: a commentator should be able to explain `100%` and `85%` without quoting formulas.
2. Consistent and deterministic: the same game evaluated under the same rules must always produce the same number.
3. Style-tolerant, blunder-sensitive: moves within 1 to 3 eval points of StackRabbit's top line are often fine stylistic choices. Buried holes and survival blunders should pull the score down clearly.
4. Uniform match rules, individualized physical reach: in a match, both players share the same engine settings and scoring curve. Only the player's fixed physical speed (DAS, tap Hz, or roll Hz) differs.
5. Compact broadcast display: output maps cleanly to `0%` to `100%` (fitting 3-character stat boxes alongside TRT).

## 3. Key StackRabbit Terms

If you play Tetris but do not follow engine internals, here is what each StackRabbit term means:

- Board evaluation: StackRabbit assigns a numeric score to any board state. Higher scores mean cleaner, more Tetris-ready stacks with fewer dependencies. Lower scores mean holes, overhangs, or high-stack danger.
- `evalLoss`: the gap between StackRabbit's best move and the move the player actually made. `evalLoss = 0` means the player matched StackRabbit's #1 choice. `evalLoss = 20` means the player gave up 20 board-value points.
- `AfterAdjustment` vs `NoAdjustment`: when a next-box preview is visible, StackRabbit scores how well your move sets up the known next piece (`AfterAdjustment`). In No-Next-Box (NNB) games, there is no next piece to adjust for, so it uses `NoAdjustment`.
- Playout depth (`playoutLength`) and count (`playoutCount`): how many future pieces ahead StackRabbit simulates after placing the current and next pieces, and how many sequences it plays out. `playoutLength <= 3` runs all `7^playoutLength` sequences exhaustively (`7x1`, `49x2`, `343x3`). For `playoutLength > 3`, StackRabbit pulls from a fixed static table (`canonical_sequences`), so `200x5` runs 200 deterministic 5-piece sequences with no RNG.
- Pruning breadth (`pruningBreadth`, `b`): StackRabbit first does a fast scan of every legal drop on the board. To stay fast, it keeps only the top `b` candidate pairs (proposed: `6`, down from the default `12`) for the deeper playout simulation to find the best move.
- Player-sibling breadth (`playerSiblingBreadth`, `K`): how many next-piece continuations starting from the player's actual first-piece placement get deep playouts, ranked by static eval (proposed: `6`, instead of playing out all 20 to 35 legal follow-ups).
- Aggression level (`safe`, `aggro`, `hyper`): how willing StackRabbit is to stack high for Tetrises instead of burning early.
- Movement profile (DAS or Hz): the assumed shifting speed (for example 10 Hz charged DAS, 12 Hz tap, or 20 Hz roll). It decides which board placements are physically reachable for that player.

## 4. Proposed Accuracy Metric

### End-to-end pipeline

There are two separate parts below. StackRabbit only produces a single error number (`evalLoss`) for each placement. This RFC defines how those errors become a game accuracy percentage.

```mermaid
flowchart LR
    subgraph StackRabbit["1. StackRabbit engine (external input)"]
        A["Piece i spawns<br/>(board B_i, piece P_i)"] --> B["Piece i+1 spawns<br/>(board B_i+1)"]
        B --> C["rateMove<br/>(B_i -> B_i+1, player profile)"]
        C --> D{"Match found?"}
        D -- "No" --> E["Skip move"]
        D -- "Yes" --> F["evalLoss = max(0, best - player)"]
    end

    subgraph Metric["2. Accuracy metric (this RFC)"]
        F --> G["scaleFactor = clamp(1 - min(0, best) / 100, 1, 4)<br/>adjustedLoss = evalLoss / scaleFactor"]
        G --> H["penalizedLoss = min(LOSS_CAP,<br/>max(0, adjustedLoss - BEST_TOLERANCE))"]
        H --> I["meanLoss = average of<br/>penalizedLoss over N moves"]
        I --> J["accuracy = exp(-meanLoss / DECAY_SCALE)"]
        J --> K["Display as 0% to 100%"]
    end
```

### How StackRabbit produces `evalLoss`

When piece `i + 1` spawns, StackRabbit `rateMove` evaluates the board change from `B_i` to `B_{i+1}`:

- With next-box preview: `evalLoss = max(0, bestMoveAfterAdjustment - playerMoveAfterAdjustment)`.
- Without next-box preview (`preview === null`): `evalLoss = max(0, bestMoveNoAdjustment - playerMoveNoAdjustment)`.
- Unmatched transitions (for example from a dropped frame or OCR glitch): skipped instead of scored as a blunder.

### The accuracy formula (this RFC)

These four equations are the accuracy metric itself. They are not StackRabbit internals:

```text
// Step 1: Normalize evalLoss for board health (1.0x when best >= 0, up to 4.0x at best <= -300)
scaleFactor_i   = clamp(1 - min(0, best_i) / BOARD_SCALE_DIVISOR, 1, BOARD_SCALE_MAX)
adjustedLoss_i  = evalLoss_i / scaleFactor_i

// Step 2: Apply tolerance deadzone and per-move cap
penalizedLoss_i = min(LOSS_CAP, max(0, adjustedLoss_i - BEST_TOLERANCE))

// Step 3: Average the error across all N rated moves so far
meanLoss = (1 / N) * (penalizedLoss_1 + ... + penalizedLoss_N)

// Step 4: Convert average error into accuracy in (0, 1]
accuracy = exp(-meanLoss / DECAY_SCALE)
```

Symbols and proposed default values:

| Symbol | Role | Default | What it does |
| --- | --- | --- | --- |
| `best_i` | Input from StackRabbit | - | Eval score of StackRabbit's #1 move on position `i`. |
| `evalLoss_i` | Input from StackRabbit | - | Raw eval points lost on move `i` compared to `best_i`. |
| `scaleFactor_i` | Board-health scaler | - | `1.0` on healthy boards (`best_i >= 0`), ramping linearly to `4.0` when `best_i <= -300`. |
| `adjustedLoss_i` | Normalized move loss | - | `evalLoss_i / scaleFactor_i`, putting clean and messy boards on the same scale. |
| `penalizedLoss_i` | Per-move error | - | Adjusted loss after applying the tolerance deadzone and cap. |
| `meanLoss` | Game error | - | Running average of `penalizedLoss` across all rated moves. |
| `accuracy` | Output metric | - | Final score in `(0, 1]`, displayed as `0%` to `100%`. |
| `BOARD_SCALE_DIVISOR` | Tuning constant | `100` | Every 100 points below `0` adds `1.0x` to `scaleFactor_i` (matching TetrisTrainer's `getAutopauseScaleFactor`). |
| `BOARD_SCALE_MAX` | Tuning constant | `4` | Caps `scaleFactor_i` at `4.0x` (`best_i <= -300`). |
| `BEST_TOLERANCE` | Tuning constant | `1` | Adjusted loss within 1 point counts as `0` error. Absorbs minor playout noise and matches StackRabbit's "best move" band. |
| `LOSS_CAP` | Tuning constant | `30` | Caps any single move's error at 30 points. Safety net for dying boards (`best_i <= -1000`) where raw eval gaps spike to 200 to 800+. |
| `DECAY_SCALE` | Tuning constant | `12` | Controls how quickly average error lowers the percentage. Higher values make the curve gentler. Lower values make it harsher. |

Why scale `evalLoss` by board score:

- StackRabbit's eval swings much wider on negative dig boards than on clean stacks.
- Dividing by `scaleFactor` acts like Win% normalization in chess: losing `12` points on a clean board (`1.0x`) is a mistake, while losing `12` points on a `-200` dig board (`3.0x`) scales down to `4.0` adjusted points.
- `LOSS_CAP = 30` remains as a final safety net for the last few pieces of a top-out spiral.

Optional move-grade cutoffs (aligned with TetrisTrainer's adjusted `5 / 10 / 20` bands):

- Best: `adjustedLoss <= 1`
- Excellent: `1 < adjustedLoss <= 5`
- Inaccuracy: `5 < adjustedLoss <= 10`
- Mistake: `10 < adjustedLoss <= 20`
- Blunder: `adjustedLoss > 20`

### How the decay curve works

Step 4 (`exp(-meanLoss / DECAY_SCALE)`) is an exponential decay curve. It converts average error into a smooth percentage between `0%` and `100%`:

- Zero average error (`meanLoss = 0`) gives `100%`.
- There are no abrupt cliff edges where losing 0.1 extra points causes a sudden grade jump.
- The decay is over error size, not over time. Every rated piece from piece 1 to piece `N` carries equal `1 / N` weight in `meanLoss` (matching full-game TRT and Efficiency), so older moves do not fade out.
- With `DECAY_SCALE = 12`:
  - `meanLoss = 2` gives `85%`.
  - `meanLoss = 8.3` gives `50%`.
  - `meanLoss = 12` gives `37%` (`1 / e`).
  - `meanLoss = 30` (every single move hits `LOSS_CAP`) gives `8%`.

```mermaid
xychart-beta
    title "Game accuracy vs mean penalized eval loss (DECAY_SCALE = 12)"
    x-axis "Mean penalized eval loss (points)" [0, 0.5, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30]
    y-axis "Game accuracy (%)" 0 --> 100
    line [100, 96, 92, 85, 78, 72, 66, 61, 51, 43, 37, 29, 19, 12, 8]
```

Reference points on the curve:

| Mean penalized loss | Typical game profile | Accuracy |
| --- | --- | --- |
| 0.0 | Zero error beyond `BEST_TOLERANCE` | 100% |
| 0.8 | Elite textbook play | 94% |
| 1.8 | Creative pro (frequent 2 to 4 pt departures, few mistakes) | 86% |
| 3.0 | Strong competitive game | 78% |
| 4.5 | Solid intermediate-plus game | 69% |
| 8.0 | Scrambling / blunder-heavy game | 51% |
| 12.0 | Severe breakdown | 37% |
| 30.0 | Every move hits `LOSS_CAP` | 8% |

Commentator one-liner: "Moves within 1 point of StackRabbit's best placement count as zero error. Larger mistakes add to the average error per piece, capped at 30 points on a single drop. Lower average error means higher accuracy."

### Why average error first instead of averaging per-move percentages

There are two ways to combine per-move losses into one game percentage:

```text
// Alternative (not proposed): turn each move into a %, then average
moveScore_i = exp(-max(0, evalLoss_i - BEST_TOLERANCE) / DECAY_SCALE)
accuracy    = (1 / N) * sum(moveScore_i)

// Proposed: average capped error first, then turn into a %
penalizedLoss_i = min(LOSS_CAP, max(0, evalLoss_i - BEST_TOLERANCE))
accuracy        = exp(-mean(penalizedLoss) / DECAY_SCALE)
```

Averaging per-move percentages looks natural, but it breaks down on real NES Tetris games for two reasons:

- Routine-move floor near 65%: roughly 60% to 65% of placements in NES Tetris are easy routine drops (an I in the well, an O on a flat surface) where most intermediate-and-up players match StackRabbit's #1 choice (`evalLoss = 0`). Under per-move averaging, those routine moves lock in a floor near 65% even when the remaining moves are rough.
- Blunder saturation: under per-move exponential decay, a 25-point mistake and a 200-point buried hole both score near `0%` for that single piece. A major stack-wrecking blunder costs nearly the same `1 / N` as a minor mistake.

Averaging capped error first fixes both issues:

- Breaks the routine-move floor: mistakes raise `meanLoss` directly, giving clear separation between intermediate, strong, and elite games.
- Proportional blunder weight: a 30-point mistake adds 6x as much error as a 5-point inaccuracy instead of flattening to `0%`.
- Controls late-game noise: `LOSS_CAP = 30` stops unavoidable top-out spirals (where the board is already dead and eval drops below `-1000`) from swinging the full-game number on the final 3 pieces.

## 5. Multi-Piece Examples

The three 10-piece sequences below use the proposed defaults (`BEST_TOLERANCE = 1`, `LOSS_CAP = 30`, `DECAY_SCALE = 12`).

### Sequence A: Textbook play

Mostly best moves with one excellent alternative and one small inaccuracy.

| Piece | Move type | Eval loss | Penalized loss | Mean penalized loss | Running accuracy (exact) |
| --- | --- | --- | --- | --- | --- |
| 1 | Best | 0.0 | 0.0 | 0.00 | `100%` (100.0%) |
| 2 | Best | 0.4 | 0.0 | 0.00 | `100%` (100.0%) |
| 3 | Best | 0.8 | 0.0 | 0.00 | `100%` (100.0%) |
| 4 | Excellent | 2.5 | 1.5 | 0.38 | `97%` (96.9%) |
| 5 | Best | 0.2 | 0.0 | 0.30 | `98%` (97.5%) |
| 6 | Best | 0.0 | 0.0 | 0.25 | `98%` (97.9%) |
| 7 | Inaccuracy | 4.5 | 3.5 | 0.71 | `94%` (94.2%) |
| 8 | Best | 0.6 | 0.0 | 0.63 | `95%` (94.9%) |
| 9 | Best | 1.0 | 0.0 | 0.56 | `95%` (95.5%) |
| 10 | Best | 0.3 | 0.0 | 0.50 | `96%` (95.9%) |

### Sequence B: Creative stacking (zero blunders)

Frequent 2 to 4 point departures from StackRabbit's top line, with no blunders. Accuracy settles at `90%`, visibly below textbook play (`96%`) without reading like a mistake-heavy game.

| Piece | Move type | Eval loss | Penalized loss | Mean penalized loss | Running accuracy (exact) |
| --- | --- | --- | --- | --- | --- |
| 1 | Best | 0.5 | 0.0 | 0.00 | `100%` (100.0%) |
| 2 | Stylistic | 2.4 | 1.4 | 0.70 | `94%` (94.3%) |
| 3 | Stylistic | 3.2 | 2.2 | 1.20 | `90%` (90.5%) |
| 4 | Excellent | 1.8 | 0.8 | 1.10 | `91%` (91.2%) |
| 5 | Stylistic | 4.0 | 3.0 | 1.48 | `88%` (88.4%) |
| 6 | Best | 0.3 | 0.0 | 1.23 | `90%` (90.2%) |
| 7 | Stylistic | 2.8 | 1.8 | 1.31 | `90%` (89.6%) |
| 8 | Stylistic | 3.5 | 2.5 | 1.46 | `89%` (88.5%) |
| 9 | Best | 0.9 | 0.0 | 1.30 | `90%` (89.7%) |
| 10 | Excellent | 2.2 | 1.2 | 1.29 | `90%` (89.8%) |

### Sequence C: Mistake, buried hole, and recovery

Clean opening, then a 12-point mistake and a 45-point buried hole (capped at `30`), followed by 5 clean recovery pieces.

| Piece | Move type | Eval loss | Penalized loss | Mean penalized loss | Running accuracy (exact) |
| --- | --- | --- | --- | --- | --- |
| 1 | Best | 0.2 | 0.0 | 0.00 | `100%` (100.0%) |
| 2 | Best | 0.5 | 0.0 | 0.00 | `100%` (100.0%) |
| 3 | Excellent | 2.0 | 1.0 | 0.33 | `97%` (97.3%) |
| 4 | Mistake | 12.0 | 11.0 | 3.00 | `78%` (77.9%) |
| 5 | Buried hole | 45.0 | 30.0 (capped) | 8.40 | `50%` (49.7%) |
| 6 | Excellent | 3.0 | 2.0 | 7.33 | `54%` (54.3%) |
| 7 | Best | 0.4 | 0.0 | 6.29 | `59%` (59.2%) |
| 8 | Best | 0.0 | 0.0 | 5.50 | `63%` (63.2%) |
| 9 | Best | 0.8 | 0.0 | 4.89 | `67%` (66.5%) |
| 10 | Best | 0.5 | 0.0 | 4.40 | `69%` (69.3%) |

Note on board-score scaling: Sequences A, B, and C assume healthy boards (`best >= 0`, so `scaleFactor = 1.0`). On a rough `-200` dig board (`scaleFactor = 3.0`), a `12.0`-point raw eval loss becomes `4.0` adjusted loss and `3.0` penalized loss instead of `11.0`.

### Full-game player tiers

| Player archetype | Typical mean penalized loss | Expected accuracy |
| --- | --- | --- |
| Textbook pro | ~0.8 | ~94% |
| Creative / unconventional pro | ~1.8 | ~86% |
| Solid intermediate-plus (500k+ transition) | ~3.5 to 4.5 | ~69% to 75% |
| Scrambling / blunder-heavy | ~8.0 | ~51% |

## 6. Recommended Engine Configuration and Playstyles

### Canonical engine profile

All playout depths in StackRabbit are deterministic for a given commit:

- `playoutLength <= 3` runs exhaustive sequences (`7^playoutLength`).
- `playoutLength > 3` reads from the static `canonical_sequences` table with no randomness.

Recommended settings for this RFC (using the two optional `RATE_MOVE` fields proposed in [StackRabbit#47](https://github.com/GregoryCannon/StackRabbit/pull/47)):

| Setting | Recommended value | Rationale |
| --- | --- | --- |
| `aggressionLevel` | `'safe'` | Keeps one fixed benchmark across all broadcasts. Exposing `aggro` or `hyper` shifts the target move and breaks comparability. |
| `playoutLength` | `5` | Captures longer-term stacking structure that `7x1` and `49x2` miss. |
| `playoutCount` | `200` | Matches `400x5` grades closely while staying inside a live WASM budget. |
| `pruningBreadth` (`b`) | `6` | Cuts top-candidate playouts in half with minimal drift, since the player's move is evaluated separately. |
| `playerSiblingBreadth` (`K`) | `6` | Caps next-piece continuations after the player's placement to the top 6 by static eval instead of all 20 to 35 legal drops. |
| `skipNnb` | `true` (when preview is visible) | Skips unused No-Next-Box playouts when `nextPiece` is known. Must be `false` for NNB games (`preview === null`). |

Why unmodified `rateMove` was too slow at depth 5:

- Unmodified `rateMove` ran ~5 to 7x slower than `getMove` at the same depth.
- It ran NNB playouts even when `nextPiece` was known and only `AfterAdjustment` scores were used.
- Its `isPlayerSibling` loop ran full playouts on every legal second-piece placement after the player's move (typically 20 to 35), ignoring `pruningBreadth`.

V8 WASM benchmark timings (100 sampled moves across games `692278` and `692297`, `-O3`, Core Ultra 9 275HX, 12 Hz, compared against unmodified `400x5 b=12`):

| Config | avg ms | max ms | pts avg diff (cap 30) | Exact grade | Within 1 grade |
| --- | ---: | ---: | ---: | ---: | ---: |
| `400x5 b=12` (unmodified) | 724.2 | 1167.2 | 0.00 | 100% | 100% |
| `400x5 b=6 skipNnb=1 K=6` | 139.1 | 217.0 | 0.17 | 95% | 98% |
| `200x5 b=6 skipNnb=1 K=6` | 70.3 | 110.2 | 0.42 | 93% | 98% |
| `150x5 b=6 skipNnb=1 K=6` | 52.9 | 82.6 | 0.46 | 91% | 98% |
| `49x2 b=12` (unmodified) | 34.3 | 56.7 | 1.22 | 79% | 94% |
| `7x1 b=12` (unmodified) | 3.1 | 5.5 | 1.46 | 76% | 92% |

Any change to `playoutLength`, `playoutCount`, `pruningBreadth`, `playerSiblingBreadth`, `aggressionLevel`, or the StackRabbit commit (including future self-distilled eval weights) should be treated as a new metric version (just like Stockfish upgrades on Lichess or CAPS v1 to CAPS2 on Chess.com).

### Player movement profile input

Each placement is judged against the best move physically reachable for that player's fixed baseline capability. Suggested defaults when only a broad playstyle is known:

- `das`: StackRabbit DAS mode
- `tap`: 12 Hz timeline
- `hybrid`: 13.5 or 15 Hz timeline
- `roll`: 20 Hz timeline (supporting level 29+ play)
- Optional explicit Hz override for players with a known speed (for example 11 Hz tap or 24 Hz roll).

Live auto-detection of input speed from game frames is rejected:

- Wrong-piece lag: speed can only be measured after a piece lands. A temporary fumble changes the assumed speed for the next piece, not the piece where the slip happened.
- Moving the goalposts: lowering the engine's assumed speed after a slip excuses execution mistakes instead of measuring against baseline capability.
- Unstable ruler: changing speed mid-game makes identical board states incomparable within the same game.

### How StackRabbit currently models DAS

In StackRabbit ([main.cpp](https://github.com/timotheeg/StackRabbit/blob/bef31fa94f6bfa3c91eea9d37f153e34854b2073/src/backend/main.cpp#L334-L342) and [utils.hpp](https://github.com/timotheeg/StackRabbit/blob/bef31fa94f6bfa3c91eea9d37f153e34854b2073/src/backend/utils.hpp#L209-L224)):

- Frame-exact single-piece DAS charge simulation (`0..16`, documented in [DAS_explainer.md](https://github.com/timotheeg/StackRabbit/blob/bef31fa94f6bfa3c91eea9d37f153e34854b2073/docs/DAS_explainer.md)) is only used by `GET_LOCK_VALUE_LOOKUP_DAS`. That function is not currently bound in [wasm.cpp](https://github.com/timotheeg/StackRabbit/blob/bef31fa94f6bfa3c91eea9d37f153e34854b2073/src/backend/wasm.cpp).
- In `rateMove`, passing `dasCharge >= 0` switches to `getDasEquivalentInputTimeline(inputFrameTimeline)` (10 Hz charged DAS, or ~11 to 12 Hz with quicktap), regardless of whether `dasCharge` is `0` or `16`.

## 7. Prior Art: Chess Accuracy

Two widely used chess accuracy designs inform this proposal:

- [Lichess accuracy](https://lichess.org/page/accuracy) (open-source): converts Stockfish centipawns to Win% using a logistic curve, then maps each move's Win% drop through exponential decay (`103.1668 * exp(-0.04354 * winDrop) - 3.1669`). Game accuracy blends a volatility-weighted mean and a harmonic mean so sharp tactical positions weigh more than routine moves.
- [Chess.com CAPS2](https://support.chess.com/en/articles/8708970-how-does-accuracy-work) (proprietary): uses a school-grade spread where competitive human games mostly land between 50% and 95%, weighting critical positions higher than routine ones.

What carries over to NES Tetris:

- Smooth exponential decay turns evaluation loss into a bounded percentage without sudden threshold cliffs.
- A competitive spread roughly from 50% to 95% separates play styles without clustering top players at 99.9%.

What differs in NES Tetris:

- StackRabbit outputs board-value points rather than zero-sum win probability. There is no universal Win% conversion.
- Live overlays update piece by piece in real time. A running average of capped error is trivial to compute incrementally and simple for viewers to follow.

## 8. Open Questions for Community Discussion

Feedback on any of these questions is welcome directly on this PR:

1. What should `0%` mean? With `LOSS_CAP = 30` and `DECAY_SCALE = 12`, hitting the cap on every single move lands at `exp(-30 / 12) = 8%`. Should we:
   - Keep the unshifted exponential (accepting `8%` as the practical floor, like Lichess and Chess.com where real games never hit `0%`), or
   - Linearly rescale `[8%, 100%]` to `[0%, 100%]` so hitting the error cap on every piece displays `00%`?
2. Tuning constants (`BEST_TOLERANCE = 1`, `LOSS_CAP = 30`, `DECAY_SCALE = 12`): once calibrated across a larger set of CTWC/CTM replays across skill tiers, do these defaults give clear separation between beginner, intermediate, pro, and elite games?
3. The DAS loss conundrum: if StackRabbit WASM later exposes frame-exact `dasCharge` (`0..16`) in `rateMove`, how should a low-DAS spawn be judged?
   - Option A: judge against what is reachable from the spawned `dasCharge`.
   - Option B: always judge against charged DAS.
   - Tradeoff: losing DAS during a tuck is normal DAS play, while losing DAS from a mistimed tap is an execution mistake. Board state alone cannot cleanly separate them.
4. Depth-5 profile budget (`200x5` vs `150x5` vs self-distillation): is `200x5 b=6 K=6` (~70 ms avg in V8 WASM on a fast desktop) the right canonical profile for live multi-player broadcasts, or should slower/OBS-loaded rigs target `150x5` (~53 ms)? This should also be revisited once StackRabbit's self-distilled eval weights land.
5. Cumulative vs rolling window vs exponential moving average (EMA):
   - Cumulative `meanLoss` (proposed): weights every piece in the game equally, matching full-game TRT and Efficiency.
   - Fixed rolling window (for example last 20 to 30 pieces): highlights recent form, though values jump slightly as old mistakes exit the window.
   - Exponential moving average (`emaLoss_t = alpha * penalizedLoss_t + (1 - alpha) * emaLoss_{t-1}`): gives a single live number that weights recent play more heavily while fading earlier mistakes smoothly.
6. Position weighting: on an empty board an `O` piece has almost no bad moves (~4 point max spread), while a high-stack dig can swing 50+ points. Is unweighted `meanLoss` better for simplicity, or should critical positions carry extra weight?

---

## Addendum: NestrisChamps Implementation

How NestrisChamps specifically computes, transports, and renders this metric:

- Reference implementation:
  - [nestrischamps#275](https://github.com/nestrischamps/nestrischamps/pull/275) added the StackRabbit accuracy pipeline in `BaseGame` and wired it into `jdish` (1p) and `accuracy` (4p).
  - [nestrischamps#278](https://github.com/nestrischamps/nestrischamps/pull/278) switched aggregation to mean capped eval loss.
  - [nestrischamps#284](https://github.com/nestrischamps/nestrischamps/pull/284) and [nestrischamps#286](https://github.com/nestrischamps/nestrischamps/pull/286) added and refined the 1080p `stats` layout with live eval loss and running accuracy timelines.
  - [nestrischamps#285](https://github.com/nestrischamps/nestrischamps/pull/285) added board-score scaling (`1x` to `4x`) and aligned move grades to `1 / 5 / 10 / 20` adjusted loss.
  - [nestrischamps#287](https://github.com/nestrischamps/nestrischamps/pull/287) added timeline optimizations and panel layout updates in `stats`.
  - [nestrischamps#288](https://github.com/nestrischamps/nestrischamps/pull/288) upgraded live and replay move rating to `200x5 b=6 K=6` with `skipNnb`, built from [StackRabbit#47](https://github.com/GregoryCannon/StackRabbit/pull/47).
- Default move-rating profile (`public/views/StackRabbit.js`): `DEFAULT_RATE_MOVE_PROFILE` sets `playoutLength: 5`, `playoutCount: 200`, `pruningBreadth: 6`, and `playerSiblingBreadth: 6`. Both `Player.js` and `replay.js` pass `skipNnb: nextPiece !== null`, while ghost-piece recommendations (`getMove`) remain at `49x2` (`playoutLength: 2`).
- Code constant mapping (`public/views/accuracy.js`):
  - `BOARD_SCALE_DIVISOR` -> `ACCURACY_BOARD_SCALE_DIVISOR` (`100`)
  - `BOARD_SCALE_MAX` -> `ACCURACY_BOARD_SCALE_MAX` (`4`)
  - `BEST_TOLERANCE` -> `ACCURACY_BEST_TOLERANCE` (`1`)
  - `LOSS_CAP` -> `ACCURACY_LOSS_CAP` (`30`)
  - `DECAY_SCALE` -> `ACCURACY_DECAY_SCALE` (`12`)
- Game state and seekable replays: `BaseGame` stays synchronous and worker-free so Node.js tools and tests keep working. Async StackRabbit ratings attach to `game.pieces[i].rating`, reusing the existing `frame.pieces` `ArrayView` with zero extra per-frame memory and no spoilers when seeking through replays.
- Parallel WASM execution: `StackRabbitPool` runs a pool of WASM workers up to `navigator.hardwareConcurrency` (defaulting to 4) and routes each RPC to the least-busy worker, trading RAM for multi-core throughput in multi-player layouts and sped-up replays.
- Display formatting: rendered through `getPercent()` (`00%` to `99%`, `100`, or `---` before the first rated move), matching existing 3-character TRT boxes.
- Per-player movement profiles in match rooms: NestrisChamps stores `user.style` (`das`, `tap`, `roll`, `hybrid`) on user profiles. Match rooms can propagate it per slot alongside `display_name` and `country_code` (covering both remote players and local producers assigned to registered DB users), with an optional admin slot override for guests and an optional profile Hz override.
- OCR resilience: unmatched transitions (`player move not found`) are skipped cleanly so capture glitches do not distort the running average.
