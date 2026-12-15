# RFC: Live Move Accuracy Metric for Classic NES Tetris

- **Status**: Draft (open for community feedback)
- **Reference engine**: [StackRabbit](https://github.com/GregoryCannon/StackRabbit) (evaluated against [timotheeg/StackRabbit@bef31fa](https://github.com/timotheeg/StackRabbit/tree/bef31fa94f6bfa3c91eea9d37f153e34854b2073))

## 1. Motivation

Tetris Rate (TRT) and Efficiency tell viewers *what* a player scored, not *how cleanly* they stacked to get there. In chess broadcasts, live engine evaluation and accuracy metrics give commentators a quick way to contrast textbook engine-like play against creative, risky, or scrambling games.

Classic NES Tetris has a natural equivalent using StackRabbit's `rateMove` evaluation, with two broadcast constraints that chess does not have:

- Pieces lock at 1.5 to 3 pieces per second, far too fast for casual viewers to compare a player's placement against a recommended ghost piece on every drop.
- A live number needs to highlight interesting contrasts, such as an unconventional high-scoring player (for example free-moving or Singaporean stacking) scoring well at ~82% accuracy vs a textbook player at ~92% vs a scrambling game at ~60%.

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
    F --> G["moveScore = exp(-max(0, evalLoss - 1) / 12)"]
    G --> H["Running mean -> overall in [0, 1]"]
    H --> I["Display as 0% to 100%"]
```

### Per-move formula

When piece `i + 1` spawns, StackRabbit `rateMove` evaluates the board transition from piece `i` (`B_i`) to piece `i + 1` (`B_{i+1}`):

- With next-box preview: `evalLoss = max(0, bestMoveAfterAdjustment - playerMoveAfterAdjustment)`.
- Without next-box preview (`preview === null`): falls back to `bestMoveNoAdjustment - playerMoveNoAdjustment`.
- If StackRabbit cannot match the transition (for example due to a dropped frame or capture glitch), the placement is skipped rather than scored as 0%.

Each rated move maps `evalLoss` to a continuous score in `[0, 1]`:

```text
moveScore(evalLoss) = exp(-max(0, evalLoss - 1) / 12)
```

- `ACCURACY_BEST_TOLERANCE = 1`: Loss within 1 eval point scores 100%, matching Greg Cannon's "best move" band (`<= 1`) and absorbing minor playout noise.
- `ACCURACY_DECAY_SCALE = 12`: Every 12 eval points lost beyond the 1-point tolerance multiplies the move score by `1/e` (half-life ~8.3 points, so ~9.3 points lost scores 50%).

Game accuracy (`overall`) is the arithmetic mean of `moveScore` across all rated placements, bounded strictly in `[0, 1]`.

**Commentator one-liner**: "Any placement within 1 point of StackRabbit's best move counts as 100%; larger mistakes lose accuracy smoothly based on how much board value they give up, averaged over the game."

### Move-score curve

```mermaid
xychart-beta
    title "Per-move accuracy vs StackRabbit eval loss"
    x-axis "Eval loss (points)" [0, 1, 2, 3, 4, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50]
    y-axis "Move accuracy (%)" 0 --> 100
    line [100, 100, 92, 85, 78, 66, 56, 47, 40, 31, 21, 14, 9, 4, 2]
```

Reference points on the curve:

| Eval loss | Move category | Move score |
| --- | --- | --- |
| <= 1 | Best | 100% |
| 2 | Excellent | 92% |
| 3 | Excellent / stylistic | 85% |
| 6 | Inaccuracy | 66% |
| 10 | Mistake | 47% |
| 15 | Mistake / blunder edge | 31% |
| 25 | Blunder | 14% |
| 50 | Severe blunder | 2% |

## 5. Multi-Piece Evolution Examples

The three 10-piece sequences below show how cumulative accuracy evolves placement by placement.

### Sequence A: Textbook play

Mostly best moves with one excellent alternative and one small inaccuracy.

| Piece | Move type | Eval loss | Move score | Running accuracy (exact) |
| --- | --- | --- | --- | --- |
| 1 | Best | 0.0 | 100.0% | `100%` (100.0%) |
| 2 | Best | 0.4 | 100.0% | `100%` (100.0%) |
| 3 | Best | 0.8 | 100.0% | `100%` (100.0%) |
| 4 | Excellent | 2.5 | 88.2% | `97%` (97.1%) |
| 5 | Best | 0.2 | 100.0% | `98%` (97.6%) |
| 6 | Best | 0.0 | 100.0% | `98%` (98.0%) |
| 7 | Inaccuracy | 4.5 | 74.7% | `95%` (94.7%) |
| 8 | Best | 0.6 | 100.0% | `95%` (95.4%) |
| 9 | Best | 1.0 | 100.0% | `96%` (95.9%) |
| 10 | Best | 0.3 | 100.0% | `96%` (96.3%) |

### Sequence B: Unconventional / creative stacking

Frequent 2 to 4 point stylistic departures from StackRabbit's top line, with zero blunders. The score settles around `90%`, visibly below textbook play (`96%`) without reading like a mistake-heavy game.

| Piece | Move type | Eval loss | Move score | Running accuracy (exact) |
| --- | --- | --- | --- | --- |
| 1 | Best | 0.5 | 100.0% | `100%` (100.0%) |
| 2 | Stylistic | 2.4 | 89.0% | `94%` (94.5%) |
| 3 | Stylistic | 3.2 | 83.2% | `91%` (90.7%) |
| 4 | Excellent | 1.8 | 93.6% | `91%` (91.4%) |
| 5 | Stylistic | 4.0 | 77.9% | `89%` (88.7%) |
| 6 | Best | 0.3 | 100.0% | `91%` (90.6%) |
| 7 | Stylistic | 2.8 | 86.1% | `90%` (90.0%) |
| 8 | Stylistic | 3.5 | 81.2% | `89%` (88.9%) |
| 9 | Best | 0.9 | 100.0% | `90%` (90.1%) |
| 10 | Excellent | 2.2 | 90.5% | `90%` (90.1%) |

### Sequence C: Mistake, buried hole, and recovery

Clean opening, then a 12-point mistake followed by a 45-point buried hole, then 5 clean recovery pieces.

| Piece | Move type | Eval loss | Move score | Running accuracy (exact) |
| --- | --- | --- | --- | --- |
| 1 | Best | 0.2 | 100.0% | `100%` (100.0%) |
| 2 | Best | 0.5 | 100.0% | `100%` (100.0%) |
| 3 | Excellent | 2.0 | 92.0% | `97%` (97.3%) |
| 4 | Mistake | 12.0 | 40.0% | `83%` (83.0%) |
| 5 | Buried hole | 45.0 | 2.6% | `67%` (66.9%) |
| 6 | Excellent | 3.0 | 84.6% | `70%` (69.9%) |
| 7 | Best | 0.4 | 100.0% | `74%` (74.2%) |
| 8 | Best | 0.0 | 100.0% | `77%` (77.4%) |
| 9 | Best | 0.8 | 100.0% | `80%` (79.9%) |
| 10 | Best | 0.5 | 100.0% | `82%` (81.9%) |

### Full-game (~150 pieces) archetype simulation

| Player archetype | Approximate move mix (Best / Exc / Inacc / Mistake / Blunder) | Expected accuracy |
| --- | --- | --- |
| Textbook pro | 57% / 23% / 11% / 7% / 2% | ~90% |
| Creative / unconventional pro | 33% / 32% / 20% / 11% / 3% | ~82% |
| Solid competitive | 32% / 21% / 19% / 18% / 10% | ~74% |
| Scrambling / blunder-heavy | 20% / 16% / 17% / 25% / 21% | ~59% |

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

1. **What should `0%` mean?** Under an exponential decay, `00%` is an asymptotic floor requiring 65+ point blunders on essentially every placement (similar to Lichess and Chess.com, where real games never hit `0%`). Should we keep the exponential, or clamp move score to `0%` at a concrete blunder cutoff (for example `evalLoss >= 15`) so commentators can say "`0%` means every move was a StackRabbit blunder"?
2. **Curve calibration (`tolerance = 1`, `decay = 12`)**: Once tested on real CTWC/CTM replays, does the ~90% textbook / ~82% creative / ~74% solid / ~59% scrambling spread feel intuitive, or should 2 to 4 point stylistic deviations be penalized more or less?
3. **The DAS loss conundrum**: If StackRabbit WASM later exposes frame-exact `dasCharge` (`0..16`) for `rateMove`, should a piece spawned at low DAS charge be judged against what is reachable from that charge, or always against charged DAS? Losing DAS during a tuck is a normal part of DAS play, while losing DAS from a mistimed tap is an execution mistake, and board state alone cannot cleanly tell them apart.
4. **Canonical `aggressionLevel` and `playoutLength`**: Should the official accuracy metric permanently pin `aggressionLevel = 'safe'` and a single `playoutLength` (`1` vs `2`) for full determinism, or is there any case for letting events configure them?
5. **Cumulative vs rolling window**: Is game-wide cumulative accuracy (matching TRT) the right headline number for broadcasts, or would a rolling window (for example last 20 to 30 pieces) tell a better live story during long games?
6. **Position weighting**: On an empty board, an `O` piece has almost no bad moves (~4 point max spread), while a high-stack dig can have a 50+ point swing. Is unweighted mean accuracy better for simplicity and explainability, or should critical positions carry more weight (like Lichess volatility weighting)?

---

## Addendum: NestrisChamps Implementation

How NestrisChamps specifically computes, transports, and renders this metric:

- **Reference prototype**: [nestrischamps#275](https://github.com/nestrischamps/nestrischamps/pull/275) implements the proposed formula in `BaseGame` and exposes an `ACCURACY` box in the 1-player `jdish` layout without affecting competition layouts yet.
- **Game state and seekable replays**: `BaseGame` stays synchronous and worker-free so Node.js tools and tests keep working. Async StackRabbit ratings attach to `game.pieces[i].rating`, reusing the existing `frame.pieces` `ArrayView` with zero extra per-frame memory and no spoilers when seeking through replays.
- **Parallel WASM execution**: `StackRabbitPool` runs a pool of WASM workers up to `navigator.hardwareConcurrency` (defaulting to 4) and routes each RPC to the least-busy worker, trading RAM for multi-core throughput in multi-player layouts and sped-up replays.
- **Display formatting**: Rendered through `getPercent()` (`00%` to `99%`, `100`, or `---` before the first rated move), matching existing 3-character TRT boxes.
- **Per-player movement profiles in match rooms**: NestrisChamps already stores `user.style` (`das`, `tap`, `roll`, `hybrid`) on user profiles. Match rooms can propagate it per slot alongside `display_name` and `country_code` (covering both remote players and local producers assigned to registered DB users), with an optional admin slot override for guests and an optional profile Hz override.
- **OCR resilience**: Unmatched transitions (`player move not found`) are skipped cleanly so capture glitches do not distort the running average.
