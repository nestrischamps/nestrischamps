# RFC: Live Move Accuracy Metric for Classic NES Tetris

- **Status**: Draft (open for community feedback)
- **Reference engine**: [StackRabbit](https://github.com/GregoryCannon/StackRabbit) (evaluated against [timotheeg/StackRabbit@bef31fa](https://github.com/timotheeg/StackRabbit/tree/bef31fa94f6bfa3c91eea9d37f153e34854b2073))

## 1. Motivation

Tetris Rate (TRT) and Efficiency tell viewers *what* a player scored, not *how cleanly* they stacked to get there. In chess broadcasts, live engine evaluation and accuracy metrics give commentators a quick way to contrast textbook engine-like play against creative, risky, or scrambling games.

Classic NES Tetris has a natural equivalent using StackRabbit's `rateMove` evaluation, with two broadcast constraints that chess does not have:

- Pieces lock at 1.5 to 3 pieces per second, far too fast for casual viewers to compare a player's placement against a recommended ghost piece on every drop.
- A live number needs to highlight interesting contrasts, such as:
  - Textbook pro play near `~94%`
  - Creative stacking scoring well around `~86%`
  - Solid intermediate-plus play around `~70%`
  - Scrambling games dropping near `~50%`

This RFC proposes a platform-independent definition of move accuracy for Classic NES Tetris so broadcasts, trainers, and replay tools (whether NestrisChamps, nestris.org, or others) can speak the same language. Implementation details specific to NestrisChamps are in the [Addendum](#addendum-nestrischamps-implementation) at the end.

## 2. Design Principles

1. **Explainable in one sentence**: A commentator should be able to explain what `100%` and `85%` mean to a casual viewer without referencing formulas.
2. **Consistent and deterministic**: Like TRT and Efficiency, the same game evaluated under the same rules must always produce the same number. Settings that silently shift the benchmark (like aggression level) undermine trust in the stat.
3. **Style-tolerant, blunder-sensitive**: Moves within ~1 to 3 eval points of StackRabbit's top line are often sound stylistic alternatives and should not be penalized like mistakes. Buried holes, bad dependencies, and survival blunders should pull the score down noticeably.
4. **Uniform match rules, individualized physical reach**: In a head-to-head match, both players should be graded with the same lookahead, aggression, and scoring curve. Only the player's fixed physical movement profile (DAS vs tap Hz vs roll Hz) should differ, so each player is judged against moves they can actually reach.
5. **Compact broadcast display**: Values map cleanly to a `0%` to `100%` percentage (fitting compact 3-character stat boxes alongside TRT).

## 3. Inspiration from Chess Accuracy

Two widely used chess accuracy designs inform this proposal:

- **[Lichess accuracy](https://lichess.org/page/accuracy)** (open-source): Converts Stockfish centipawns to Win% via a logistic curve, then maps each move's Win% drop to a 0 to 100% score using an exponential decay (`103.1668 * exp(-0.04354 * winDrop) - 3.1669`). Game accuracy combines a volatility-weighted mean and a harmonic mean so sharp tactical positions weigh more than trivial moves.
- **[Chess.com CAPS2](https://support.chess.com/en/articles/8708970-how-does-accuracy-work)** (proprietary): Replaced CAPS v1's compressed normal curve with a school-grade spread where competitive human games mostly land between 50% and 95%, weighting critical positions higher than routine ones.

What carries over cleanly to NES Tetris:

- Smooth exponential decay from evaluation loss keeps every move bounded in `[0, 1]` without abrupt score cliffs around fixed thresholds.
- Targeting a ~60% to 95% spread for competitive games gives useful separation without clustering top players at 99.9%.

What differs in NES Tetris:

- StackRabbit's evaluation is in board-value points (not zero-sum win probability), so there is no universal Win% conversion.
- Live overlays update piece-by-piece in real time; a simple cumulative mean is easy to compute incrementally and easy for viewers to understand, whereas post-hoc volatility weighting is harder to explain live.

## 4. Proposed Computation

### Evaluation pipeline

```mermaid
flowchart LR
    A["Piece i spawns<br/>(board B_i, piece P_i)"] --> B["Piece i+1 spawns<br/>(board B_i+1)"]
    B --> C["StackRabbit rateMove<br/>(B_i -> B_i+1, player profile)"]
    C --> D{"Match found?"}
    D -- "No (unmatched transition)" --> E["Skip move"]
    D -- "Yes" --> F["evalLoss = max(0, best - player)<br/>(AfterAdjustment, or NoAdjustment for NNB)"]
    F --> G["penalizedLoss = min(30, max(0, evalLoss - 1))"]
    G --> H["meanLoss = running mean of penalizedLoss"]
    H --> I["overall = exp(-meanLoss / 12)"]
    I --> J["Display as 0% to 100%"]
```

### Loss aggregation and accuracy formula

When piece `i + 1` spawns, StackRabbit `rateMove` evaluates the board transition from piece `i` (`B_i`) to piece `i + 1` (`B_{i+1}`):

- With next-box preview: `evalLoss = max(0, bestMoveAfterAdjustment - playerMoveAfterAdjustment)`.
- Without next-box preview (`preview === null`): falls back to `bestMoveNoAdjustment - playerMoveNoAdjustment`.
- Unmatched transitions (for example due to a dropped frame or capture glitch): skipped rather than penalized.

Each rated move records a capped error term, `penalizedLoss`, and game accuracy maps the running average error to `[0, 1]`:

```text
penalizedLoss = min(30, max(0, evalLoss - 1))
meanLoss = (1 / N) * sum(penalizedLoss)
overall = exp(-meanLoss / 12)
```

Three constants control the curve:

- `ACCURACY_BEST_TOLERANCE = 1`: loss within 1 eval point adds `0` error. This matches Greg Cannon's "best move" band (`<= 1`) and absorbs minor playout noise.
- `ACCURACY_LOSS_CAP = 30`: any single move's error is capped at `30` points. This prevents the last 4 to 5 pieces of a top-out death spiral (where eval loss can spike to 200 to 800+) from wrecking the score of an otherwise clean game.
- `ACCURACY_DECAY_SCALE = 12`: controls how steeply average error pulls accuracy down. An average penalized loss of `8.3` points maps to `50%`, and `12` points maps to `37%`.

Commentator one-liner: "Moves within 1 point of StackRabbit's best placement count as zero error. Larger mistakes add to the average error per piece, capped at 30 points on a single drop, and lower average error means higher accuracy."

### Why aggregate loss before mapping to percentage

An earlier draft averaged per-move exponential scores (`mean(exp(-loss / 12))`) across the game. Testing on real replays revealed two structural flaws with per-move averaging:

- Routine-move floor near 65%: in NES Tetris, roughly 60% to 65% of placements are routine moves (such as dropping an I in the well or an O on a flat surface) where most intermediate-and-up players match StackRabbit's #1 choice (`evalLoss = 0`). Even if every remaining placement is a bad mistake, averaging per-move scores keeps the final number compressed above 65%.
- Blunder saturation: under per-move exponential decay, a 25-point inaccuracy and a 200-point buried hole both score near `0%` for that single piece. A major stack-wrecking blunder only dents the overall total by `1 / N`, making messy games read close to clean ones.

Aggregating `penalizedLoss` first fixes both problems:

- Breaking the routine-move floor: mistakes raise `meanLoss` directly instead of hitting a floor set by routine drops, separating intermediate, strong, and elite games across a wider percentage range.
- Proportional blunder weight: a 30-point mistake contributes 6x as much error as a 5-point inaccuracy instead of saturating to the same `~0%` per-move floor.
- Capping late-game noise: the `30`-point per-move cap keeps unavoidable top-out spirals (where the board is already dead and `bestValue` drops below `-1000`) from swinging the full-game stat wildly on the final 3 pieces.

### Accuracy curve

```mermaid
xychart-beta
    title "Game accuracy vs mean penalized eval loss"
    x-axis "Mean penalized eval loss (points)" [0, 0.5, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30]
    y-axis "Game accuracy (%)" 0 --> 100
    line [100, 96, 92, 85, 78, 72, 66, 61, 51, 43, 37, 29, 19, 12, 8]
```

Reference points on the curve:

| Mean penalized loss | Typical game profile | Accuracy |
| --- | --- | --- |
| 0.0 | Zero error beyond 1-point tolerance | 100% |
| 0.8 | Elite textbook play | 94% |
| 1.8 | Creative pro (frequent 2 to 4 pt departures, few mistakes) | 86% |
| 3.0 | Strong competitive game | 78% |
| 4.5 | Solid intermediate-plus game | 69% |
| 8.0 | Scrambling / blunder-heavy game | 51% |
| 12.0 | Severe breakdown | 37% |
| 30.0 | Every move hits the 30-point cap | 8% |

## 5. Multi-Piece Evolution Examples

The three 10-piece sequences below show how cumulative accuracy evolves placement by placement.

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

### Sequence B: Unconventional / creative stacking

Frequent 2 to 4 point stylistic departures from StackRabbit's top line, with zero blunders. The score settles at `90%`, visibly below textbook play (`96%`) without reading like a mistake-heavy game.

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

Clean opening, then a 12-point mistake and a 45-point buried hole (capped at 30), followed by 5 clean recovery pieces.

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

### Full-game player tiers

| Player archetype | Typical mean penalized loss | Expected accuracy |
| --- | --- | --- |
| Textbook pro | ~0.8 | ~94% |
| Creative / unconventional pro | ~1.8 | ~86% |
| Solid intermediate-plus (500k+ transition) | ~3.5 to 4.5 | ~69% to 75% |
| Scrambling / blunder-heavy | ~8.0 | ~51% |

## 6. Engine Configuration, Determinism, and Playstyles

### Canonical engine profile

For `playoutLength <= 3`, StackRabbit runs exhaustive playouts (`7^playoutLength` sequences, zero randomness), so a fixed configuration is deterministic for a given StackRabbit commit:

- **Aggression**: Lock to `'safe'` for canonical accuracy. Exposing `aggro` or `hyper` as a broadcast knob changes the reference line and breaks comparability across games.
- **Playout depth**: Pin a single canonical depth (`playoutLength = 1` runs 7 playouts in ~5 to 15ms; `playoutLength = 2` runs 49 playouts in ~35 to 45ms). Any depth change or StackRabbit engine upgrade should be treated as a new metric version, similar to Chess.com CAPS v1 to CAPS2 or Stockfish upgrades on Lichess.
- **Pruning breadth**: Default `12`.

### Player movement profile input

The metric takes a fixed per-player movement profile as input (DAS, or a fixed tapping/rolling cadence in Hz), representing the player's expected baseline capability. Each placement is graded against the best move physically reachable under that profile.

Suggested baseline defaults when only a broad playstyle category is known:

- `das` -> StackRabbit DAS mode
- `tap` -> 12 Hz timeline
- `hybrid` -> 13.5 or 15 Hz timeline
- `roll` -> 20 Hz timeline (supporting level 29+ play)
- Optional explicit Hz override for players with a known speed (for example 11 Hz tap or 24 Hz roll).

Live auto-detection of input speed from game frames is intentionally rejected:

- **Wrong-piece lag**: Speed can only be measured after a placement lands (or over trailing pieces), so a temporary fumble shifts the speed assumption for the *next* piece instead of the piece where the slip occurred.
- **Moving the goalposts**: Lowering the engine's assumed speed after an execution slip excuses execution errors instead of measuring against the player's baseline capability.
- **Unstable ruler**: Changing the engine speed mid-game makes identical board states incomparable within the same game.

### How StackRabbit currently models DAS

In StackRabbit ([main.cpp](https://github.com/timotheeg/StackRabbit/blob/bef31fa94f6bfa3c91eea9d37f153e34854b2073/src/backend/main.cpp#L334-L342) and [utils.hpp](https://github.com/timotheeg/StackRabbit/blob/bef31fa94f6bfa3c91eea9d37f153e34854b2073/src/backend/utils.hpp#L209-L224)):

- Frame-exact single-piece DAS charge simulation (`0..16`, documented in [DAS_explainer.md](https://github.com/timotheeg/StackRabbit/blob/bef31fa94f6bfa3c91eea9d37f153e34854b2073/docs/DAS_explainer.md)) is only used by `GET_LOCK_VALUE_LOOKUP_DAS`, which is not currently bound in [wasm.cpp](https://github.com/timotheeg/StackRabbit/blob/bef31fa94f6bfa3c91eea9d37f153e34854b2073/src/backend/wasm.cpp).
- In `rateMove`, passing `dasCharge >= 0` switches the evaluation timeline to `getDasEquivalentInputTimeline(inputFrameTimeline)` (10 Hz charged DAS, or ~11 to 12 Hz with quicktap), regardless of whether `dasCharge` is `0` or `16`.

## 7. Open Questions for Community Discussion

Feedback on any of these questions is welcome directly on this PR:

1. What should `0%` mean? With `cap = 30` and `scale = 12`, a game where every single move hits the 30-point cap lands at `exp(-30 / 12) = 8%`. Should we:
   - Keep the unshifted exponential (accepting `8%` as the practical floor, similar to Lichess and Chess.com where real games never reach `0%`), or
   - Linearly rescale `[8%, 100%]` to `[0%, 100%]` so hitting the error cap on every piece displays `00%`?
2. Curve calibration (`tolerance = 1`, `cap = 30`, `scale = 12`): once tested across a larger batch of CTWC/CTM replays across skill tiers, do these defaults give the cleanest separation between beginner, intermediate, pro, and elite games, or should `cap` or `scale` change?
3. The DAS loss conundrum: if StackRabbit WASM later exposes frame-exact `dasCharge` (`0..16`) for `rateMove`, how should a low-DAS spawn be judged?
   - Option A: judge against what is reachable from the spawned `dasCharge`.
   - Option B: always judge against charged DAS.
   - Tradeoff: losing DAS during a tuck is normal DAS play, while losing DAS from a mistimed tap is an execution mistake, and board state alone cannot cleanly separate them.
4. Canonical `aggressionLevel` and `playoutLength`: should the official metric permanently pin `aggressionLevel = 'safe'` and a single `playoutLength` (`1` vs `2`) for full determinism, or allow event-level configuration?
5. Cumulative vs rolling window: is game-wide cumulative accuracy (matching TRT) the right headline stat, or would a rolling window (for example last 20 to 30 pieces) tell a better live story during long games?
6. Position weighting: on an empty board an `O` piece has almost no bad moves (~4 point max spread), while a high-stack dig can swing 50+ points. Is unweighted mean capped loss better for simplicity and explainability, or should critical positions carry extra weight?

---

## Addendum: NestrisChamps Implementation

How NestrisChamps specifically computes, transports, and renders this metric:

- Reference implementation: [nestrischamps#275](https://github.com/nestrischamps/nestrischamps/pull/275) merged the StackRabbit accuracy pipeline in `BaseGame` and wired it into the 1-player `jdish` layout and the 4-player `accuracy` layout without affecting event layouts.
- Game state and seekable replays: `BaseGame` stays synchronous and worker-free so Node.js tools and tests keep working. Async StackRabbit ratings attach to `game.pieces[i].rating`, reusing the existing `frame.pieces` `ArrayView` with zero extra per-frame memory and no spoilers when seeking through replays.
- Parallel WASM execution: `StackRabbitPool` runs a pool of WASM workers up to `navigator.hardwareConcurrency` (defaulting to 4) and routes each RPC to the least-busy worker, trading RAM for multi-core throughput in multi-player layouts and sped-up replays.
- Display formatting: rendered through `getPercent()` (`00%` to `99%`, `100`, or `---` before the first rated move), matching existing 3-character TRT boxes.
- Per-player movement profiles in match rooms: NestrisChamps already stores `user.style` (`das`, `tap`, `roll`, `hybrid`) on user profiles. Match rooms can propagate it per slot alongside `display_name` and `country_code` (covering both remote players and local producers assigned to registered DB users), with an optional admin slot override for guests and an optional profile Hz override.
- OCR resilience: unmatched transitions (`player move not found`) are skipped cleanly so capture glitches do not distort the running average.
