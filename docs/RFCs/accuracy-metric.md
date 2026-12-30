# RFC: Live Move Accuracy Metric for Classic NES Tetris

- Status: Draft (open for community feedback)
- Reference engine: [GregoryCannon/StackRabbit](https://github.com/GregoryCannon/StackRabbit) `master@709e212` (`leafValue_1` neural evaluator + expectimax over exact NES transition probabilities with stage-breadth pruning, see [rate_move_integration_guide.md](https://github.com/GregoryCannon/StackRabbit/blob/709e212/docs/rate_move_integration_guide.md))

## Summary

This RFC defines a live full-game move accuracy metric (`0%` to `100%`) for Classic NES Tetris. It builds on StackRabbit's calibrated per-move Tetris-equivalent (`Teq`) loss so broadcasts, trainers, and replay tools (such as NestrisChamps, TetrisTrainer, or nestris.org) can compute the same number.

- Every placed piece in `STANDARD` or `DIG` mode is compared against StackRabbit's best reachable move for that player's movement profile (DAS, tap Hz, or roll Hz) in calibrated `Teq` units.
- Each move's Teq loss is `lossAfterAdj` when the next box is visible (`lossNoAdj` for no-next-box games), capped at `1.50 Teq`, and averaged across the game before mapping to `0%` to `100%` via `exp(-meanLoss / 0.35)`. See [Section 5](#5-proposed-v2-move-rating-model-greg-cannon) for Greg Cannon's backend proposal to replace the raw `lossAfterAdj` vs `min()` tradeoff with physics-reachable adjustment evaluation.
- `LINEOUT` moves (slow killscreen where `max5TapHeight < 4`, such as up to 15 Hz tapping or DAS on Level 29) are skipped rather than blended into Teq accuracy.
- Recommended engine settings are fixed (`expectimaxDepth = 2`, default `stageBreadths`, no `timeBudgetMs`, `aggressionLevel = 'safe'`) so scores stay deterministic and comparable across matches while fitting inside a 100 ms per-move WASM budget.
- Implementation details specific to NestrisChamps are separated into the [Addendum](#addendum-nestrischamps-implementation).

## 1. Motivation

Tetris Rate (TRT) and Efficiency tell viewers what a player scored. They do not tell viewers how cleanly the player stacked to get there.

In chess broadcasts, engine accuracy gives commentators a quick way to contrast textbook play against creative, risky, or scrambling games. Classic NES Tetris can do the same using StackRabbit, with two broadcast constraints:

- Pieces lock at 1.5 to 3 pieces per second. Casual viewers cannot compare every drop against a ghost recommendation in real time.
- A live number needs clear separation between play levels:
  - Textbook pro play near `~92%` to `95%`
  - Creative stacking scoring well around `~85%` to `90%`
  - Solid intermediate-plus play around `~70%` to `80%`
  - Scrambling games dropping near `~50%`

## 2. Design Principles

1. Explainable in one sentence: a commentator should be able to explain `100%` and `85%` without quoting formulas.
2. Consistent and deterministic: the same game evaluated under the same rules must always produce the same number across machines and browsers.
3. Physically calibrated and blunder-sensitive: small stylistic differences within a few hundredths of a Tetris should barely move the needle, while buried holes, bad burns, and survival drops should pull the score down clearly.
4. Uniform match rules, individualized physical reach: in a match, both players share the same engine settings and scoring curve. Only the player's fixed physical speed (DAS, tap Hz, or roll Hz) differs.
5. Compact broadcast display: output maps cleanly to `0%` to `100%` (fitting 3-character stat boxes alongside TRT).

## 3. Key StackRabbit Terms

If you play Tetris but do not follow engine internals, here is what each `leafValue_1` StackRabbit term means:

- `Teq` (Tetris-equivalent): the physical unit of StackRabbit's evaluation. `1.00 Teq` equals one Tetris at the current level: `1200 * (level + 1)` NES points (22,800 pts on Level 18; 24,000 pts on Level 19; 36,000 pts on Level 29). Burning a single costs roughly `-0.11` to `-0.18 Teq` net of line opportunity cost (`-0.13` to `-0.18 Teq` on typical L18/L19 play).
- `survivalChance` (`S` in `[0, 1]`): calibrated probability that optimal play recovers from the resulting board to a clean low stack before topping out.
- `advantageTeq` (`A`): expected Tetrises gained or lost along the trajectory to recovery, including immediate line-clear reward (`A = immediateReward + A_leaf`).
- Combined score (`V`): at static leaf evaluation (`expectimaxDepth = 0`), `V = immediateReward + max(0, lambda * S + A_leaf)`, where `lambda` is the death price for `(level, hasNextBox, aggressionLevel)` (`9.45` in NB `safe`, `33.75` in L18 NNB `safe`, `18.90` in L19+ NNB `safe`); at `expectimaxDepth >= 1`, `V` is the expectimax backup over future piece transitions. Because `lambda * S` shifts the baseline, raw `player / best` ratios are meaningless and raw NNB vs NB scores cannot be compared directly; always take within-branch differences (`best - player`).
- `NoAdjustment` vs `AfterAdjustment`: `NoAdjustment` evaluates the placement before knowing the next piece (NNB); `AfterAdjustment` evaluates it with the known next piece (NB). Taking `min(lossNoAdj, lossAfterAdj)` avoids penalizing players who already committed to the optimal NNB placement before reacting to the next box.
- `expectimaxDepth` (`0..4`): depth of expectimax over exact NES piece transition probabilities with stage-breadth pruning (`[12, 4]` default at depth 2; zero Monte Carlo RNG).
- `LINEOUT` mode: slow killscreen regimes (`max5TapHeight < 4`, covering all standard speeds up through 15 Hz and DAS on Level 29, while 18+ Hz stays in Teq mode) fall back to legacy heuristic eval points and omit `*Survival*` and `*Advantage*` keys from `rateMove`.
- Aggression level (`safe`, `aggro`, `hyper`): sets `lambda` (how much avoiding a top-out is worth in Tetrises).
- Movement profile (DAS or Hz): the assumed shifting speed (for example DAS, 12 Hz tap, or 20 Hz roll). It decides which board placements are physically reachable for that player.

## 4. Proposed Accuracy Metric

### End-to-end pipeline

StackRabbit's [rate_move_integration_guide.md](https://github.com/GregoryCannon/StackRabbit/blob/709e212/docs/rate_move_integration_guide.md) defines per-move `lossTeq`, move grades, and the per-move exponential mapping (`exp(-lossTeq / 0.50)`). This RFC standardizes how those single-move ratings are filtered and aggregated into a full-game accuracy percentage for live broadcasts and replays.

```mermaid
flowchart LR
    subgraph StackRabbit["1. StackRabbit leafValue_1 (external input)"]
        A["Piece i spawns<br/>(board B_i, piece P_i)"] --> B["Piece i+1 spawns<br/>(board B_i+1)"]
        B --> C["rateMove<br/>(B_i -> B_i+1, depth 2, player profile)"]
        C --> D{"Match found &<br/>Teq mode?"}
        D -- "No (OCR glitch or LINEOUT)" --> E["Skip move"]
        D -- "Yes" --> F["lossNoAdj = max(0, bestNoAdj - playerNoAdj)<br/>lossAfterAdj = max(0, bestAfterAdj - playerAfterAdj) (if NB)<br/>lossTeq = lossAfterAdj (if NB, else lossNoAdj)"]
    end

    subgraph Metric["2. Full-game accuracy (this RFC)"]
        F --> G["cappedLoss = min(LOSS_CAP, lossTeq)"]
        G --> H["meanLoss = average of<br/>cappedLoss over N rated moves"]
        H --> I["accuracy = exp(-meanLoss / DECAY_SCALE)"]
        I --> J["Display as 0% to 100%"]
    end
```

### Per-move filtering and `lossTeq`

When piece `i + 1` spawns, StackRabbit `rateMove` evaluates the transition from `B_i` to `B_{i+1}`:

- Mode gate: check `typeof res.playerSurvivalNoAdjustment === 'number'`. If absent (`LINEOUT` fallback), skip the move completely so non-Teq legacy killscreen points are never mixed into Teq accuracy. On a transition from Teq into `LINEOUT` (e.g. a <= 15 Hz or DAS player reaching Level 29), overall accuracy holds its final pre-`LINEOUT` value; on an all-`LINEOUT` game (e.g. a 12 Hz Level 29 start), overlays should display an unrated/placeholder state (`UNRATED (LINEOUT)`, `-`, or `--`) rather than a loading spinner.
- Final top-out piece: because `rateMove` evaluates `B_i -> B_{i+1}` when piece `i + 1` spawns, the final piece that tops out the board has no subsequent spawn and is not rated.
- Unmatched transitions (for example from a dropped frame or OCR glitch): skip instead of scoring as a blunder.
- Next-box games (`preview !== null`): `lossTeq = max(0, bestAfterAdj - playerAfterAdj)`. Earlier testing with `min(lossNoAdj, lossAfterAdj)` (from StackRabbit's trainer-oriented integration guide) masked genuine next-box misses whenever the placement happened to match the optimal NNB line: on replay [692278](https://nestrischamps.io/replay/stats/692278?bg=2&speed=2&srabbit=1&srabbit_rate=1), 50 of 387 moves had a meaningfully lower NNB loss, rescuing 13 real next-box errors (including `0.63` to `0.72 Teq` mistakes) to Best and inflating game accuracy from `82.6%` to `92.2%`. Raw `lossAfterAdj` is the live interim baseline while [Section 5](#5-proposed-v2-move-rating-model-greg-cannon) outlines Greg Cannon's physics-reachable adjustment model.
- No-next-box games (`preview === null`): `lossTeq = max(0, bestNoAdj - playerNoAdj)`. Note that NNB uses a higher death price `lambda` (`33.75` on L18 `safe` and `18.90` on L19+ `safe`, vs `9.45` in NB `safe`), so survival drops carry 2x to 3.57x larger Teq penalties in NNB-only games than in NB games.
- Optional coaching diagnostics: expose `survivalDrop = bestSurvival - playerSurvival` and `advantageDrop = bestAdvantage - playerAdvantage` from whichever branch (`AfterAdjustment` or `NoAdjustment`) produced `lossTeq`.

### Full-game accuracy formula

```text
// Step 1: Cap single-move Teq loss so a short top-out spiral cannot dominate a full game
cappedLoss_i = min(LOSS_CAP, max(0, lossTeq_i))

// Step 2: Average capped loss across all N rated Teq moves so far
meanLoss = (1 / N) * (cappedLoss_1 + ... + cappedLoss_N)

// Step 3: Convert mean Teq loss into accuracy in (0, 1]
accuracy = exp(-meanLoss / DECAY_SCALE)
```

Symbols and proposed defaults:

| Symbol | Role | Default | What it does |
| --- | --- | --- | --- |
| `lossTeq_i` | Input from StackRabbit | - | Tetris-equivalents lost on move `i` (`lossAfterAdj` when next box is visible, else `lossNoAdj`). |
| `cappedLoss_i` | Per-move error | - | `lossTeq_i` capped at `LOSS_CAP`. |
| `meanLoss` | Game error | - | Running average of `cappedLoss` across all rated Teq moves. |
| `accuracy` | Output metric | - | Final score in `(0, 1]`, displayed as `0%` to `100%`. |
| `LOSS_CAP` | Tuning constant | `1.50` Teq | Caps any single move's contribution (`exp(-1.50 / 0.35) ≈ 1.4%`), keeping 2-3 fatal top-out moves (`3` to `5+ Teq`) from skewing a 400-piece game. |
| `DECAY_SCALE` | Tuning constant | `0.35` Teq | Calibrated on real replays (`0 -> 100%`, `0.02 -> 94%`, `0.08 -> 80%`, `0.20 -> 56%`, `0.50 -> 24%`, `1.50 -> 1.4%`). |

No board-health rescaling is needed because `leafValue_1` already outputs calibrated Teq values across clean and messy boards.

Move-grade cutoffs (tightened from the initial `[0.02, 0.10, 0.30, 0.75]` guide defaults):

- Best: `lossTeq <= 0.02`
- Good / Excellent: `0.02 < lossTeq <= 0.08`
- Inaccuracy: `0.08 < lossTeq <= 0.20`
- Mistake: `0.20 < lossTeq <= 0.50`
- Blunder: `lossTeq > 0.50`

### How the decay curve works

Step 3 (`exp(-meanLoss / 0.35)`) maps mean capped Teq loss smoothly into `(0, 1]`:

- Zero mean loss (`meanLoss = 0.00 Teq`) gives `100%`.
- Every rated piece carries equal `1 / N` weight (matching full-game TRT and Efficiency), so older moves do not fade out.
- Reference points on the curve:
  - `meanLoss = 0.04 Teq` gives `89%`.
  - `meanLoss = 0.07 Teq` gives `82%`.
  - `meanLoss = 0.12 Teq` gives `71%`.
  - `meanLoss = 0.24 Teq` gives `50%`.
  - `meanLoss = 1.50 Teq` (every single move hits `LOSS_CAP`) gives `1%`.

```mermaid
xychart-beta
    title "Game accuracy vs mean capped loss (DECAY_SCALE = 0.35 Teq)"
    x-axis "Mean capped loss (Teq)" [0, 0.10, 0.20, 0.30, 0.40, 0.50, 0.60, 0.70, 0.80, 0.90, 1.00, 1.10, 1.20, 1.30, 1.40, 1.50]
    y-axis "Game accuracy (%)" 0 --> 100
    line [100, 75, 56, 42, 32, 24, 18, 14, 10, 8, 6, 4, 3, 2, 2, 1]
```

Commentator one-liner: "Every piece is measured in Tetrises of expected value lost compared to StackRabbit's best placement, capped at 1.5 Tetrises on any single drop. Lower average loss per piece means higher accuracy."

### Why average capped loss first instead of averaging per-move percentages

```text
// Alternative (not proposed): turn each move into a %, then average
accuracy = (1 / N) * sum(exp(-lossTeq_i / 0.35))

// Proposed: average capped Teq loss first, then turn into a %
accuracy = exp(-mean(min(1.50, lossTeq)) / 0.35)
```

In a 350-to-400 piece NES Tetris game:

- Routine-move compression: ~60% to 75% of placements on real games match or nearly match StackRabbit (`lossTeq <= 0.02`). Averaging per-move percentages clusters games tightly near 90% to 95% and caps any single blunder's impact at `1 / N` (~0.25%), even if it wrecks the stack.
- Proportional blunder weight: averaging capped Teq loss first lets a `0.50 Teq` blunder carry 5x the weight of a `0.10 Teq` inaccuracy, while `LOSS_CAP = 1.50` stops 2-3 panic pieces during a top-out (which can reach `3` to `5+ Teq` from the `lambda * S` death price) from distorting an otherwise clean 400-piece game.

Full-game calibration sweep across 9 real NestrisChamps replays (`expectimaxDepth = 2`, `cap = 1.50 Teq`, grades at `[0.02, 0.08, 0.20, 0.50]`):

| Game | Speed | Rated | `min@0.50` | `NB@0.50` | Live `NB@0.35` | `NB@0.30` | `meanNB` | Grades (B / G / I / M / Bl) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| [428578](https://nestrischamps.io/replay/stats/428578?speed=2&srabbit_rate=1) (322k suffer, 7% TRT) | 12 Hz | 587 | 86.1% | 80.1% | 72.8% | 69.1% | 0.111 | 60% / 11% / 11% / 11% / 7% |
| [692317](https://nestrischamps.io/replay/stats/692317?speed=2&srabbit_rate=1) (478k, 52% TRT) | 12 Hz | 374 | 92.8% | 88.8% | 84.4% | 82.1% | 0.059 | 71% / 10% / 10% / 6% / 2% |
| [692297](https://nestrischamps.io/replay/stats/692297?speed=2&srabbit_rate=1) (529k, 52% TRT) | 12 Hz | 408 | 90.2% | 85.6% | 80.1% | 77.1% | 0.078 | 67% / 10% / 12% / 8% / 4% |
| [692278](https://nestrischamps.io/replay/stats/692278?speed=2&srabbit_rate=1) (571k, 64% TRT) | 12 Hz | 387 | 92.2% | 87.5% | 82.6% | 80.0% | 0.067 | 70% / 11% / 9% / 5% / 4% |
| [831095](https://nestrischamps.io/replay/stats/831095?speed=2&srabbit_rate=1) (618k L29, 31% TRT) | 12 Hz | 584 | 91.5% | 86.0% | 80.6% | 77.8% | 0.075 | 65% / 12% / 10% / 11% / 3% |
| [684291](https://nestrischamps.io/replay/stats/684291?speed=2&srabbit_rate=1) (631k, 74% TRT) | 12 Hz | 382 | 94.0% | 90.2% | 86.3% | 84.2% | 0.052 | 73% / 12% / 7% / 5% / 2% |
| [684944](https://nestrischamps.io/replay/stats/684944?speed=2&srabbit_rate=1&srabbit_input_speed=20) (887k L29, 55% TRT) | 20 Hz | 606 | 91.5% | 82.4% | 75.8% | 72.4% | 0.097 | 69% / 9% / 7% / 8% / 6% |
| [810085](https://nestrischamps.io/replay/stats/810085?speed=2&srabbit_rate=1&srabbit_input_speed=30) (1.29M L34, 61% TRT) | 20 Hz | 717 | 94.6% | 90.1% | 86.2% | 84.1% | 0.052 | 73% / 11% / 9% / 5% / 2% |
| [810086](https://nestrischamps.io/replay/stats/810086?speed=2&srabbit_rate=1&srabbit_input_speed=30) (1.74M L38, AlexT) | 20 Hz | 783 | 92.3% | 87.6% | 82.8% | 80.2% | 0.066 | 73% / 11% / 8% / 4% / 4% |

Re-evaluating the two high-level roller games at 30 Hz separates pre-L29 stacking from L29+ killscreen survival cleanly:

- `810085` (1.29M L34): pre-L29 `mean = 0.050 Teq` (`86.7%` at `0.35`), post-L29 `mean = 0.084 Teq` (`78.6%` at `0.35`), overall `85.0%`.
- `810086` (1.74M L38, AlexT): pre-L29 `mean = 0.043 Teq` (`88.4%` at `0.35`), post-L29 `mean = 0.122 Teq` (`70.5%` at `0.35`), overall `82.7%`.

## 5. Proposed v2 Move Rating Model (Greg Cannon)

Live testing surfaced a tension between the two simple next-box formulas:

- `min(lossNoAdj, lossAfterAdj)` hides real missed adjustments whenever the player's drop matches the NNB default.
- Raw `lossAfterAdj` can be overly harsh when the globally best NB placement is a cross-map adjustment that is physically unreachable once the player starts moving toward the NNB default (for example `S89` default vs `S12` adjustment).

To solve both sides in the StackRabbit C++ backend so NestrisChamps and TetrisTrainer share identical move categories, Greg Cannon proposed a two-diff model (`Move_Rating.md`):

### Backend inputs

- `NnbDiff`: standard `max(0, bestMoveNoAdjustment - playerMoveNoAdjustment)`.
- `AdjDiff`: `(best move physically reachable from the player's NNB placement) - playerMoveAfterAdjustment`.

### Rough starting cutoffs (pending tuning)

| Constant | Rough value | Notes |
| --- | ---: | --- |
| `EPSILON` | `0.10` | Below this rounds to Best Move |
| `INACC` | `0.25` | |
| `MIS` | `0.50` | |
| `BLUND` | `1.00` | |

### Seven-category switch table

Evaluated top to bottom in the backend and returned directly alongside the numeric diffs:

| Category | Condition |
| --- | --- |
| Best Move | `NnbDiff < EPSILON` and `AdjDiff < EPSILON` |
| Good | `NnbDiff < INACC` and `AdjDiff < INACC` |
| Adjustment Inaccuracy | `NnbDiff < INACC` and `AdjDiff < MIS` |
| Inaccuracy | `NnbDiff < MIS` and `AdjDiff < MIS` |
| Adjustment Mistake | `NnbDiff < MIS` and `AdjDiff >= MIS` |
| Mistake | `NnbDiff < BLUND` |
| Blunder | `else` |

### Mapping to full-game accuracy and compact layouts

- Scalar loss for full-game accuracy: use physics-reachable `AdjDiff` directly (not `max(NnbDiff, AdjDiff)`). When a player reads the next box and executes an optimal adjustment that differs from the NNB default, `AdjDiff` is `0.00` while `NnbDiff` is large; taking `max(NnbDiff, AdjDiff)` wrongly penalizes executed adjustments (dragging AlexT's `810086` pre-L29 from `88.0%` down to `78.7%` in prototype testing). Physics-reachable `AdjDiff` alone gives `0.00` for nailed adjustments, `~0` when an adjustment was unreachable, and full loss for reachable missed adjustments or NNB blunders.
- Compact broadcast displays: layouts with 5-bucket legends (`stats`) or 0..4 streak scales (`jdish`) can collapse `Adjustment Inaccuracy` -> `Inaccurate` and `Adjustment Mistake` -> `Mistake` for summary counts while surfacing the adjustment distinction on per-move callouts, hover inspection, or optional marker styling.

### Prototype findings (`precomputeJson`, `reactionTime = 18`, `d=1`)

Prototyping reachable adjustments on 4 replays (`428578`, `692278`, `684291`, `810086` pre-L29) using StackRabbit's existing `precomputeJson` (`bestNoAdj.byPiece[nextPiece].rawLockValue`) showed:

- Unreachable cross-map adjustments are real but rare: `2.6%` to `5.8%` of moves have an unreachable gap `> 0.05 Teq`, and only 2 to 3 moves per full game save `> 0.20 Teq`. On `692278`, piece `#361` (`Z->I`, L19) dropped from `0.514` (`rawNB`) to `0.038` (`reachAdj`), while the other 6 audited missed adjustments (`#32`, `#33`, `#233`, `#234`, `#293`, `#360`) remained physically reachable and caught (`0.320` to `0.696 Teq`).
- Executed-adjustment edge case in the draft switch table: requiring `NnbDiff < EPSILON` for `Best Move` penalizes players who execute a strong next-box adjustment (`nb = 0.000`, `nnb = 0.26` to `0.42 Teq` on AlexT `810086` pieces `#5`, `#87`, `#141`, `#159`) as `Inaccuracy`. Checking `AdjDiff < EPSILON` (or `rawNbDiff < EPSILON`) first so NB-optimal moves pass immediately fixes this, leaving `NnbDiff` only to separate adjustment errors from pure NNB errors.
- Cutoff sensitivity: Greg's rough `[0.10, 0.25, 0.50, 1.00]` gives `72% Best` / `2% Blunder` even on the 322k 7% TRT suffer game (`428578`) vs `84% Best` / `1% Blunder` on AlexT (`810086` pre-L29). Tighter cutoffs (such as `[0.05, 0.15, 0.35, 0.75]` or `[0.02, 0.08, 0.20, 0.50]`) separate suffer play much more clearly.

### Open details to finalize before implementation

- Deterministic reachability in `rateMove`: because `rateMove` only receives `board` and `secondBoard` (not live button inputs during the drop), "reachable from the player's NNB placement" needs a fixed deterministic definition in C++ (such as branching after a canonical `reactionTime` along the optimal NNB path, mirroring `precomputeJson`).
- Executed next-box adjustments: short-circuit `Best Move` / `Good` when `AdjDiff` (or `rawNbDiff`) is below cutoff so players are never penalized for `NnbDiff` when they play the optimal NB move.
- Boundary condition: row 5 of the draft proposal wrote `AdjDiff > MIS` instead of `>= MIS`, which would let `AdjDiff === MIS` fall through to `Mistake`; the table above normalizes this to `>= MIS`.
- Adjustment blunder cap: in the switch table above, an NNB-optimal play with a massive reachable `AdjDiff` (`>= BLUND`) caps at `Adjustment Mistake` rather than `Blunder`. Worth confirming whether that cap is intentional.
- Cutoff calibration: tune `EPSILON / INACC / MIS / BLUND` on a multi-tier dataset once the backend `AdjDiff` is available.

## 6. Multi-Piece Examples

The three 10-piece sequences below use the live defaults (`LOSS_CAP = 1.50 Teq`, `DECAY_SCALE = 0.35 Teq`, cutoffs `[0.02, 0.08, 0.20, 0.50]`).

### Sequence A: Textbook play

Mostly best moves with one small departure (`0.06 Teq`) and one minor inaccuracy (`0.18 Teq`).

| Piece | Move type | `lossTeq` | Capped loss | Mean loss (Teq) | Running accuracy (exact) |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | Best | 0.00 | 0.00 | 0.000 | `100%` (100.0%) |
| 2 | Best | 0.01 | 0.01 | 0.005 | `99%` (98.6%) |
| 3 | Best | 0.00 | 0.00 | 0.003 | `99%` (99.1%) |
| 4 | Good | 0.06 | 0.06 | 0.018 | `95%` (95.1%) |
| 5 | Best | 0.00 | 0.00 | 0.014 | `96%` (96.1%) |
| 6 | Best | 0.00 | 0.00 | 0.012 | `97%` (96.7%) |
| 7 | Inaccuracy | 0.18 | 0.18 | 0.036 | `90%` (90.3%) |
| 8 | Best | 0.01 | 0.01 | 0.033 | `91%` (91.1%) |
| 9 | Best | 0.00 | 0.00 | 0.029 | `92%` (92.1%) |
| 10 | Best | 0.00 | 0.00 | 0.026 | `93%` (92.8%) |

### Sequence B: Creative stacking (zero blunders)

Frequent `0.06` to `0.14 Teq` stylistic departures with no mistakes or blunders. Accuracy settles near `84%`.

| Piece | Move type | `lossTeq` | Capped loss | Mean loss (Teq) | Running accuracy (exact) |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | Best | 0.01 | 0.01 | 0.010 | `97%` (97.2%) |
| 2 | Good | 0.08 | 0.08 | 0.045 | `88%` (87.9%) |
| 3 | Inaccuracy | 0.12 | 0.12 | 0.070 | `82%` (81.9%) |
| 4 | Good | 0.06 | 0.06 | 0.068 | `82%` (82.5%) |
| 5 | Inaccuracy | 0.14 | 0.14 | 0.082 | `79%` (79.1%) |
| 6 | Best | 0.00 | 0.00 | 0.068 | `82%` (82.3%) |
| 7 | Good | 0.08 | 0.08 | 0.070 | `82%` (81.9%) |
| 8 | Good | 0.07 | 0.07 | 0.070 | `82%` (81.9%) |
| 9 | Best | 0.01 | 0.01 | 0.063 | `83%` (83.4%) |
| 10 | Best | 0.02 | 0.02 | 0.059 | `84%` (84.5%) |

### Sequence C: Mistake, major blunder, and recovery

Clean opening, then a `0.45 Teq` mistake and a `2.80 Teq` misdrop/survival blunder (capped at `1.50`), followed by 5 clean recovery pieces.

| Piece | Move type | `lossTeq` | Capped loss | Mean loss (Teq) | Running accuracy (exact) |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | Best | 0.00 | 0.00 | 0.000 | `100%` (100.0%) |
| 2 | Best | 0.01 | 0.01 | 0.005 | `99%` (98.6%) |
| 3 | Good | 0.05 | 0.05 | 0.020 | `94%` (94.4%) |
| 4 | Mistake | 0.45 | 0.45 | 0.128 | `69%` (69.5%) |
| 5 | Blunder | 2.80 | 1.50 (capped) | 0.402 | `32%` (31.7%) |
| 6 | Good | 0.08 | 0.08 | 0.348 | `37%` (37.0%) |
| 7 | Best | 0.01 | 0.01 | 0.300 | `42%` (42.4%) |
| 8 | Best | 0.00 | 0.00 | 0.263 | `47%` (47.2%) |
| 9 | Best | 0.00 | 0.00 | 0.233 | `51%` (51.3%) |
| 10 | Best | 0.00 | 0.00 | 0.210 | `55%` (54.9%) |

## 7. Recommended Engine Configuration and Playstyles

### Canonical engine profile

StackRabbit's `leafValue_1` expectimax search uses exact NES piece transition probabilities with deterministic stage-breadth pruning (zero RNG) when `timeBudgetMs` is omitted:

| Setting | Recommended value | Rationale |
| --- | --- | --- |
| `expectimaxDepth` | `2` | Fixed 2-ply expectimax with stage-breadth pruning. Matches depth 3 grades 99% of the time while staying well under a 100 ms WASM budget. |
| `stageBreadths` | omitted (`""`, defaults to `[12, 4]`) | Uses StackRabbit's calibrated 1T defaults. |
| `timeBudgetMs` | omitted (`""`) | Fixed-depth mode guarantees identical results across fast and slow machines. |
| `aggressionLevel` | `'safe'` | Keeps one fixed death price `lambda` across all broadcasts. |

V8 WASM benchmark timings (100 sampled moves across games `692278` and `692297`, `-O3 -msimd128`, Core Ultra 9 275HX, 12 Hz, both NNB and NB evaluated inside `rateMove`, compared against `expectimaxDepth = 3`):

| Config | avg ms | p95 ms | max ms | MAE vs `d=3` (Teq) | Exact grade | Within 1 grade |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `d=0` (static `leafValue_1`) | 2.7 | 6.3 | 6.8 | 0.0306 | 84.0% | 95.0% |
| `d=1` (`[12]`) | 17.1 | 21.6 | 23.0 | 0.0208 | 90.0% | 97.0% |
| `d=2` (`[12, 4]`, recommended) | 51.5 | 65.9 | 71.5 | 0.0084 | 99.0% | 100.0% |
| `d=3` (`[12, 4, 2]`) | 184.4 | 255.8 | 276.3 | 0.0000 | 100.0% | 100.0% |
| `d=4`, `timeBudgetMs=100` | 57.0 | 85.0 | 87.0 | 0.0084 | 99.0% | 100.0% |

Any change to `expectimaxDepth`, `stageBreadths`, `aggressionLevel`, or the `leafValue_1` weights should be treated as a new metric version (just like Stockfish upgrades on Lichess or CAPS v1 to CAPS2 on Chess.com).

### Player movement profile and `(level, lines)` normalization

Each placement is judged against the best move physically reachable for that player's fixed baseline capability. Canonical movement profiles when only a broad playstyle is known:

- `das`: `dasCharge = 16` with `inputFrameTimeline = 'X.........'` (6 Hz quick-tap slot, which maps deterministically to StackRabbit's 10 Hz DAS-equivalent timeline; see below).
- `tap`: 12 Hz timeline (`'X....'`).
- `hybrid`: 13.5 Hz (`'X....X...X...'`) or 15 Hz (`'X...'`) timeline (note: both still enter `LINEOUT` on Level 29).
- `roll`: 20 Hz timeline (`'X..'`), which stays in Teq mode on Level 29+.
- Optional explicit Hz override for players with a known speed (for example 11 Hz tap or 24 Hz roll).

Canonical `(level, lines)` normalization for low-level starts:

- StackRabbit only accepts `level >= 18`, so games below Level 18 normalize `level` to `18`.
- Under `lineoutAt29` (speeds up through 15 Hz and DAS), StackRabbit treats any state with `lines >= 230` as past the Level 29 transition (returning constant `{S = 1.0, A = 0.0}`). Because low-level starts (e.g. Level 0-9) reach 230 lines as early as Level 23, any `19 <= level <= 28` whose `lines >= (level - 6) * 10 + 10` is mapped onto `(level - 6) * 10 + (lines % 10)`, preserving exact `lines % 10` transition cadence and lines remaining to Level 29 while leaving 18/19-start games untouched. (Level-locked Level 18 trainers at or above 230 lines map to `120 + (lines % 10)`.)

Live auto-detection of input speed from game frames is rejected:

- Wrong-piece lag: speed can only be measured after a piece lands. A temporary fumble changes the assumed speed for the next piece, not the piece where the slip happened.
- Moving the goalposts: lowering the engine's assumed speed after a slip excuses execution mistakes instead of measuring against baseline capability.
- Unstable ruler: changing speed mid-game makes identical board states incomparable within the same game.

### How StackRabbit currently models DAS

In StackRabbit ([main.cpp](https://github.com/GregoryCannon/StackRabbit/blob/709e212/src/backend/main.cpp), [utils.hpp](https://github.com/GregoryCannon/StackRabbit/blob/709e212/src/backend/utils.hpp#L209-L224), and [engine_endpoints.md](https://github.com/GregoryCannon/StackRabbit/blob/709e212/docs/engine_endpoints.md)):

- Frame-exact single-piece DAS charge simulation (`0..16`, documented in [DAS_explainer.md](https://github.com/GregoryCannon/StackRabbit/blob/709e212/docs/DAS_explainer.md)) is used in `PRECOMPUTE` and `GET_LOCK_VALUE_LOOKUP_DAS`.
- In `rateMove`, passing `dasCharge >= 0` uses `getDasEquivalentInputTimeline(inputFrameTimeline)`, regardless of whether `dasCharge` is `0` or `16`. Because that helper switches on `inputFrameTimeline` length (`X..` -> ~12 Hz, `X...` -> ~11 Hz, `X.........` -> 10 Hz), clients must pin `inputFrameTimeline = 'X.........'` for standard DAS so results stay identical across tools.

## 8. Prior Art: Chess Accuracy

Two widely used chess accuracy designs inform this proposal:

- [Lichess accuracy](https://lichess.org/page/accuracy) (open-source): converts Stockfish centipawns to Win% using a logistic curve, then maps each move's Win% drop through exponential decay (`103.1668 * exp(-0.04354 * winDrop) - 3.1669`). Game accuracy blends a volatility-weighted mean and a harmonic mean so sharp tactical positions and single major blunders (like hanging a queen) pull the game score down noticeably harder than routine slips.
- [Chess.com CAPS2](https://support.chess.com/en/articles/8708970-how-does-accuracy-work) (proprietary): converts eval to expected-point loss and averages per-move scores into a school-grade spread where competitive human games mostly land between 50% and 95%.

What carries over to NES Tetris:

- Smooth exponential decay turns evaluation loss into a bounded percentage without sudden threshold cliffs.
- A competitive spread roughly from 50% to 95% separates play styles without clustering top players at 99.9%.

What differs in NES Tetris:

- A full game lasts 300 to 400 pieces rather than 30 to 40 chess moves, so unweighted averaging of per-move percentages barely reacts to isolated blunders (`~0.25%` max per piece).
- StackRabbit now outputs physically calibrated expected Tetrises (`Teq`) and survival probability (`S`) rather than arbitrary heuristic points, so no board-score rescaling is needed.
- Live overlays update piece by piece in real time; a running average of capped Teq loss is cheap to compute incrementally and simple for viewers to follow.

## 9. Open Questions for Community Discussion

Feedback on any of these questions is welcome directly on this PR:

1. Calibration and curve shape across tournament datasets (Jonas Cup / CTM / skill tiers): on the 9-game sweep above, AlexT pre-L29 averages `0.043 Teq` (`88.4%` at `0.35`) while the 322k 7% TRT suffer game (`428578`) averages `0.111 Teq` (`72.8%` at `0.35`), a `2.6x` ratio in mean loss because even rough suffer games include ~60% routine placements. Because of that ratio, no single pure `exp(-meanLoss / DECAY_SCALE)` can place pro play near `92%` to `95%` and suffer play near `50%` to `55%` at the same time. Sweep results on the 9-game dataset (`NB` = `lossAfterAdj`, `cap = 1.50 Teq`):
   - Per-move deadzone subtraction (`max(0, lossTeq - eps)` matching Greg's `EPSILON` idea): `eps = 0.05, d = 0.18` widens the spread from ~16 points (`72.8%` to `88.4%`) to ~24 points (`59.9%` suffer, `74.5%` on `692278`, `80.5%` on `684291`, `83.6%` on AlexT pre-L29) while staying easy to explain in one sentence.
   - Super-linear error weighting: `loss^1.5` (`d = 0.15`) gives a similar ~24-point spread (`58.4%` to `82.6%`); `loss^2` over-weights capped `1.50 Teq` outliers and flips `810085` above AlexT `810086` pre-L29; RMS compresses the spread (`56.0%` to `70.9%` at `d = 0.45`) and can be ruled out.
   - Keeping pure `exp(-meanLoss / DECAY_SCALE)` and treating accuracy and TRT as orthogonal metrics (a low-TRT suffer game with mostly clean recovery placements can legitimately sit near `65%` to `75%`).
2. How harshly should one misdrop punish accuracy? As Greg raised in Discord, a single bad misdrop or unwise line dependency can genuinely cost 1-2 levels of expected scoring in-game (`1.0` to `3.0+ Teq`), which raises a design question: should accuracy track pure expected-value loss (punishing misdrops hard), or cap/dampen single-piece slips more aggressively so it reflects overall stacking skill rather than one execution error?
3. What should `0%` mean? With `LOSS_CAP = 1.50` and `DECAY_SCALE = 0.35`, hitting the cap on every single move lands at `exp(-1.50 / 0.35) ≈ 1.4%`. Should we keep the unshifted exponential (matching Lichess and Chess.com where real games never hit `0%`) or linearly rescale `[1.4%, 100%]` to `[0%, 100%]`?
4. The DAS loss conundrum: if StackRabbit `rateMove` later models frame-exact `dasCharge` (`0..16`), how should a low-DAS spawn be judged?
   - Option A: judge against what is reachable from the spawned `dasCharge`.
   - Option B: always judge against charged DAS.
   - Tradeoff: losing DAS during a tuck is normal DAS play, while losing DAS from a mistimed tap is an execution mistake. Board state alone cannot cleanly separate them.
5. Cumulative vs rolling window vs exponential moving average (EMA):
   - Cumulative `meanLoss` (proposed): weights every rated move in the game equally, matching full-game TRT and Efficiency.
   - Fixed rolling window (for example last 20, 50, or 100 rated moves, already shown alongside overall accuracy in NTC's `stats` layout): highlights recent form, though values jump slightly as old mistakes exit the window and freeze if subsequent moves are skipped (`LINEOUT`).
   - Exponential moving average (`emaLoss_t = alpha * cappedLoss_t + (1 - alpha) * emaLoss_{t-1}`): gives a single live number that weights recent play more heavily while fading earlier mistakes smoothly.
6. NNB vs NB `lambda` asymmetry: because NNB uses a much larger death price (`33.75` on L18 `safe` and `18.90` on L19+ `safe`, vs `9.45` in NB `safe`), should NNB-only games keep raw `lossTeq` (punishing survival risk 2x to 3.57x harder than NB) or reweight `(S, A)` with a shared grading `lambda` as noted in `rate_move_integration_guide.md`?
7. Position weighting: on an empty board an `O` piece has almost no bad moves, while a high-stack dig can swing several Teq. Is unweighted `meanLoss` better for simplicity, or should high-leverage positions carry extra weight?

---

## Addendum: NestrisChamps Implementation

How NestrisChamps specifically computes, transports, and renders this metric:

- Reference implementation:
  - [nestrischamps#275](https://github.com/nestrischamps/nestrischamps/pull/275) added the StackRabbit accuracy pipeline in `BaseGame` and wired it into `jdish` (1p) and `accuracy` (4p).
  - [nestrischamps#278](https://github.com/nestrischamps/nestrischamps/pull/278) switched aggregation to mean capped eval loss.
  - [nestrischamps#284](https://github.com/nestrischamps/nestrischamps/pull/284), [nestrischamps#286](https://github.com/nestrischamps/nestrischamps/pull/286), and [nestrischamps#287](https://github.com/nestrischamps/nestrischamps/pull/287) added and refined the 1080p `stats` layout with live eval loss and running accuracy timelines.
  - [nestrischamps#285](https://github.com/nestrischamps/nestrischamps/pull/285) and [nestrischamps#288](https://github.com/nestrischamps/nestrischamps/pull/288) iterated on the legacy heuristic engine prior to `leafValue_1`.
  - [nestrischamps#303](https://github.com/nestrischamps/nestrischamps/pull/303) upgraded the vendored WASM engine to `leafValue_1` (`expectimaxDepth = 2`, `-msimd128`), migrated `accuracy.js` and `stats.html` to Teq units (`0` to `-1.50 Teq`), and skipped `LINEOUT` moves cleanly.
  - [nestrischamps#304](https://github.com/nestrischamps/nestrischamps/pull/304) switched next-box move evaluation to `AfterAdjustment`, tightened `MOVE_GRADE_THRESHOLDS` to `[0.02, 0.08, 0.2, 0.5]`, and lowered `ACCURACY_DECAY_SCALE` to `0.35`.
  - [nestrischamps#305](https://github.com/nestrischamps/nestrischamps/pull/305) switched the Eval Loss Y-axis in `stats.html` to a `sqrt` scale with ticks and dashed gridlines driven by `MOVE_GRADE_THRESHOLDS`.
  - [nestrischamps#306](https://github.com/nestrischamps/nestrischamps/pull/306) added replay killscreen speed inference (`inferReplayInputSpeed`, auto-selecting `20` Hz for L29+ starts and games reaching L30+ when `srabbit_input_speed` is unset) and a speed selector in replay controls.
  - [nestrischamps#308](https://github.com/nestrischamps/nestrischamps/pull/308) added synced pointer hover crosshairs and left-rail KPI inspection across aligned clear and piece tracks in `stats.html`.
- Default profile (`public/views/StackRabbit.js`): `DEFAULT_EXPECTIMAX_DEPTH = 2` and `DEFAULT_RATE_MOVE_PROFILE = { expectimaxDepth: 2 }` (omitting `stageBreadths` and `timeBudgetMs` for calibrated deterministic 2-ply expectimax).
- Code constant mapping (`public/views/accuracy.js`):
  - `LOSS_CAP` -> `ACCURACY_LOSS_CAP` (`1.5`)
  - `DECAY_SCALE` -> `ACCURACY_DECAY_SCALE` (`0.35`)
  - Grade thresholds -> `MOVE_GRADE_THRESHOLDS` (`[0.02, 0.08, 0.2, 0.5]`)
- Low-level start line normalization (`public/views/StackRabbit.js`): `normalizeStackRabbitLines` maps out-of-window L19..L28 line counts onto `(level - 6) * 10 + (lines % 10)` (and L18 >= 230 onto `120 + (lines % 10)`) so low-level starts reaching 230 lines at L23..L28 preserve exact `lines % 10` cadence and do not hit StackRabbit's post-230 terminal state.
- Game state and seekable replays: `BaseGame` stays synchronous and worker-free so Node.js tools and tests keep working. Async StackRabbit ratings attach to `game.pieces[i].rating`, reusing the existing `frame.pieces` `ArrayView` with zero extra per-frame memory and no spoilers when seeking through replays.
- Parallel WASM execution: `StackRabbitPool` runs a pool of WASM workers up to `navigator.hardwareConcurrency` (defaulting to 4) and routes each RPC to the least-busy worker, trading RAM for multi-core throughput in multi-player layouts and sped-up replays.
- Display formatting: `getPercent()` formats rated accuracy values (`00%` to `99%`, or `100`), matching existing 3-character TRT boxes; before the first rated move, `Player` renders `-` and `stats` renders `--` (with an `UNRATED (LINEOUT)` hint on all-`LINEOUT` games).
- Per-player movement profiles in match rooms: NestrisChamps stores `user.style` (`das`, `tap`, `roll`, `hybrid`) on user profiles. Match rooms can propagate it per slot alongside `display_name` and `country_code` (covering both remote players and local producers assigned to registered DB users), with an optional admin slot override for guests and an optional profile Hz override.
- OCR and `LINEOUT` resilience: unmatched transitions (`player move not found`) and `LINEOUT` ratings (missing `playerSurvivalNoAdjustment`) are skipped cleanly so capture glitches and slow-killscreen fallback regimes do not distort the running average.
