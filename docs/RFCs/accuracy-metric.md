# RFC: Live Move Accuracy Metric for Classic NES Tetris

- Status: Draft (open for community feedback)
- Reference engine: [GregoryCannon/StackRabbit](https://github.com/GregoryCannon/StackRabbit) `master@709e212` (`leafValue_1` neural evaluator + exact deduplicated expectimax, see [rate_move_integration_guide.md](https://github.com/GregoryCannon/StackRabbit/blob/709e212/docs/rate_move_integration_guide.md))

## Summary

This RFC defines a live full-game move accuracy metric (`0%` to `100%`) for Classic NES Tetris. It builds on StackRabbit's calibrated per-move Tetris-equivalent (`Teq`) loss so broadcasts, trainers, and replay tools (such as NestrisChamps, TetrisTrainer, or nestris.org) can compute the same number.

- Every placed piece in `STANDARD` or `DIG` mode is compared against StackRabbit's best reachable move for that player's movement profile (DAS, tap Hz, or roll Hz) in calibrated `Teq` units.
- Each move's Teq loss is `min(lossNoAdj, lossAfterAdj)` when the next box is visible, capped at `1.50 Teq`, and averaged across the game before mapping to `0%` to `100%` via `exp(-meanLoss / 0.50)`.
- `LINEOUT` moves (slow killscreen where `max5TapHeight < 4`, such as 10-12 Hz or DAS on Level 29) are skipped rather than blended into Teq accuracy.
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

- `Teq` (Tetris-equivalent): the physical unit of StackRabbit's evaluation. `1.00 Teq` equals one Tetris at the current level: `1200 * (level + 1)` NES points (22,800 pts on Level 18; 24,000 pts on Level 19; 36,000 pts on Level 29). Burning a single costs roughly `-0.16` to `-0.21 Teq` net of line opportunity cost.
- `survivalChance` (`S` in `[0, 1]`): calibrated probability that optimal play recovers from the resulting board to a clean low stack before topping out.
- `advantageTeq` (`A`): expected Tetrises gained or lost along the trajectory to recovery (including any immediate line-clear reward).
- Combined score (`V`): `immediateReward + max(0, lambda * S + A_leaf)`, where `lambda` is the death price for `(level, hasNextBox, aggressionLevel)` (`9.45` in NB `safe`, `33.75` in L18 NNB `safe`, `18.90` in L19+ NNB `safe`). Because `lambda * S` shifts the baseline, raw `player / best` ratios are meaningless and raw NNB vs NB scores cannot be compared directly; always take within-branch differences (`best - player`).
- `NoAdjustment` vs `AfterAdjustment`: `NoAdjustment` evaluates the placement before knowing the next piece (NNB); `AfterAdjustment` evaluates it with the known next piece (NB). Taking `min(lossNoAdj, lossAfterAdj)` avoids penalizing players who already committed to the optimal NNB placement before reacting to the next box.
- `expectimaxDepth` (`0..4`): depth of exact deduplicated expectimax over the NES piece transition distribution (`0` = static `leafValue_1` evaluation; `2` = 2-ply exact expectimax, zero RNG).
- `LINEOUT` mode: slow killscreen regimes (`max5TapHeight < 4`, such as 10-12 Hz tapping or DAS on Level 29) fall back to legacy heuristic eval points and omit `*Survival*` and `*Advantage*` keys from `rateMove`.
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
        D -- "Yes" --> F["lossNoAdj = max(0, bestNoAdj - playerNoAdj)<br/>lossAfterAdj = max(0, bestAfterAdj - playerAfterAdj)<br/>lossTeq = min(lossNoAdj, lossAfterAdj)"]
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

- Mode gate: check `typeof res.playerSurvivalNoAdjustment === 'number'`. If absent (`LINEOUT` fallback), skip the move completely so non-Teq legacy killscreen points are never mixed into Teq accuracy.
- Unmatched transitions (for example from a dropped frame or OCR glitch): skip instead of scoring as a blunder.
- Next-box games (`preview !== null`): `lossTeq = min(max(0, bestNoAdj - playerNoAdj), max(0, bestAfterAdj - playerAfterAdj))`.
- No-next-box games (`preview === null`): `lossTeq = max(0, bestNoAdj - playerNoAdj)`.
- Optional coaching diagnostics: expose `survivalDrop = bestSurvival - playerSurvival` and `advantageDrop = bestAdvantage - playerAdvantage` from whichever branch (`NoAdjustment` or `AfterAdjustment`) produced `lossTeq`.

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
| `lossTeq_i` | Input from StackRabbit | - | Tetris-equivalents lost on move `i` (`min(lossNoAdj, lossAfterAdj)`). |
| `cappedLoss_i` | Per-move error | - | `lossTeq_i` capped at `LOSS_CAP`. |
| `meanLoss` | Game error | - | Running average of `cappedLoss` across all rated Teq moves. |
| `accuracy` | Output metric | - | Final score in `(0, 1]`, displayed as `0%` to `100%`. |
| `LOSS_CAP` | Tuning constant | `1.50` Teq | Caps any single move's contribution (`exp(-1.50 / 0.50) ≈ 5%`), keeping 2-3 fatal top-out moves (`3` to `5+ Teq`) from skewing a 400-piece game. |
| `DECAY_SCALE` | Tuning constant | `0.50` Teq | Matches StackRabbit's per-move curve (`0 -> 100%`, `0.10 -> 82%`, `0.30 -> 55%`, `0.75 -> 22%`, `1.50 -> 5%`). |

Note: unlike the earlier heuristic-eval draft, no negative-board scaling factor or deadzone subtraction is needed because `leafValue_1` already outputs calibrated Teq values across clean and messy boards.

Move-grade cutoffs (from [rate_move_integration_guide.md](https://github.com/GregoryCannon/StackRabbit/blob/709e212/docs/rate_move_integration_guide.md)):

- Best: `lossTeq <= 0.02`
- Good / Excellent: `0.02 < lossTeq <= 0.10`
- Inaccuracy: `0.10 < lossTeq <= 0.30`
- Mistake: `0.30 < lossTeq <= 0.75`
- Blunder: `lossTeq > 0.75` *(open question: Greg noted `0.50 Teq` may be closer to a true blunder)*

### How the decay curve works

Step 3 (`exp(-meanLoss / 0.50)`) maps mean capped Teq loss smoothly into `(0, 1]`:

- Zero mean loss (`meanLoss = 0.00 Teq`) gives `100%`.
- Every rated piece carries equal `1 / N` weight (matching full-game TRT and Efficiency), so older moves do not fade out.
- Reference points on the curve:
  - `meanLoss = 0.04 Teq` gives `92%`.
  - `meanLoss = 0.08 Teq` gives `85%`.
  - `meanLoss = 0.18 Teq` gives `70%`.
  - `meanLoss = 0.35 Teq` gives `50%`.
  - `meanLoss = 1.50 Teq` (every single move hits `LOSS_CAP`) gives `5%`.

```mermaid
xychart-beta
    title "Game accuracy vs mean capped loss (DECAY_SCALE = 0.50 Teq)"
    x-axis "Mean capped loss (Teq)" [0, 0.02, 0.05, 0.10, 0.15, 0.20, 0.30, 0.40, 0.50, 0.75, 1.00, 1.25, 1.50]
    y-axis "Game accuracy (%)" 0 --> 100
    line [100, 96, 90, 82, 74, 67, 55, 45, 37, 22, 14, 8, 5]
```

Commentator one-liner: "Every piece is measured in Tetrises of expected value lost compared to StackRabbit's best placement, capped at 1.5 Tetrises on any single drop. Lower average loss per piece means higher accuracy."

### Why average capped loss first instead of averaging per-move percentages

```text
// Alternative (not proposed): turn each move into a %, then average
accuracy = (1 / N) * sum(exp(-lossTeq_i / 0.50))

// Proposed: average capped Teq loss first, then turn into a %
accuracy = exp(-mean(min(1.50, lossTeq)) / 0.50)
```

In a 350-to-400 piece NES Tetris game:

- Routine-move compression: ~70% to 85% of placements on real games match or nearly match StackRabbit (`lossTeq <= 0.02`). Averaging per-move percentages clusters games tightly near 90% to 95% and caps any single blunder's impact at `1 / N` (~0.25%), even if it wrecks the stack.
- Proportional blunder weight: averaging capped Teq loss first lets a `0.75 Teq` blunder carry 7.5x the weight of a `0.10 Teq` inaccuracy, while `LOSS_CAP = 1.50` stops 2-3 panic pieces during a top-out (which can reach `3` to `5+ Teq` from the `lambda * S` death price) from distorting an otherwise clean 400-piece game.

Full-game comparison on two real Level 18-start NestrisChamps replays (`expectimaxDepth = 2`, 12 Hz, `min(lossNoAdj, lossAfterAdj)`):

| Game | Rated moves | Uncapped `exp(-mean/0.5)` | Proposed `cap=1.50` `exp(-mean/0.5)` | Per-move `mean(exp(-loss/0.5))` | Grades (B / G / I / M / Bl) |
| --- | ---: | ---: | ---: | ---: | --- |
| [692278](https://nestrischamps.io/replay/stats/692278?bg=2&speed=2&srabbit=1&srabbit_rate=1) (571k) | 387 | 91.8% | 91.8% | 94.8% | 83% / 8% / 5% / 3% / 1% |
| [692297](https://nestrischamps.io/replay/stats/692297?bg=2&speed=2&srabbit=1&srabbit_rate=1) (top-out spiral at end) | 408 | 87.8% | 89.6% | 93.5% | 79% / 8% / 8% / 4% / 1% |

## 5. Multi-Piece Examples

The three 10-piece sequences below use the proposed defaults (`LOSS_CAP = 1.50 Teq`, `DECAY_SCALE = 0.50 Teq`).

### Sequence A: Textbook play

Mostly best moves with one small departure (`0.06 Teq`) and one minor inaccuracy (`0.18 Teq`).

| Piece | Move type | `lossTeq` | Capped loss | Mean loss (Teq) | Running accuracy (exact) |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | Best | 0.00 | 0.00 | 0.000 | `100%` (100.0%) |
| 2 | Best | 0.01 | 0.01 | 0.005 | `99%` (99.0%) |
| 3 | Best | 0.00 | 0.00 | 0.003 | `99%` (99.3%) |
| 4 | Good | 0.06 | 0.06 | 0.018 | `97%` (96.6%) |
| 5 | Best | 0.00 | 0.00 | 0.014 | `97%` (97.2%) |
| 6 | Best | 0.00 | 0.00 | 0.012 | `98%` (97.7%) |
| 7 | Inaccuracy | 0.18 | 0.18 | 0.036 | `93%` (93.1%) |
| 8 | Best | 0.01 | 0.01 | 0.033 | `94%` (93.7%) |
| 9 | Best | 0.00 | 0.00 | 0.029 | `94%` (94.4%) |
| 10 | Best | 0.00 | 0.00 | 0.026 | `95%` (94.9%) |

### Sequence B: Creative stacking (zero blunders)

Frequent `0.05` to `0.15 Teq` stylistic departures with no mistakes or blunders. Accuracy settles near `89%`.

| Piece | Move type | `lossTeq` | Capped loss | Mean loss (Teq) | Running accuracy (exact) |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | Best | 0.01 | 0.01 | 0.010 | `98%` (98.0%) |
| 2 | Good | 0.08 | 0.08 | 0.045 | `91%` (91.4%) |
| 3 | Inaccuracy | 0.12 | 0.12 | 0.070 | `87%` (86.9%) |
| 4 | Good | 0.06 | 0.06 | 0.068 | `87%` (87.4%) |
| 5 | Inaccuracy | 0.14 | 0.14 | 0.082 | `85%` (84.9%) |
| 6 | Best | 0.00 | 0.00 | 0.068 | `87%` (87.2%) |
| 7 | Good | 0.09 | 0.09 | 0.071 | `87%` (86.7%) |
| 8 | Good | 0.07 | 0.07 | 0.071 | `87%` (86.7%) |
| 9 | Best | 0.01 | 0.01 | 0.064 | `88%` (87.9%) |
| 10 | Best | 0.02 | 0.02 | 0.060 | `89%` (88.7%) |

### Sequence C: Mistake, major blunder, and recovery

Clean opening, then a `0.45 Teq` mistake and a `2.80 Teq` misdrop/survival blunder (capped at `1.50`), followed by 5 clean recovery pieces.

| Piece | Move type | `lossTeq` | Capped loss | Mean loss (Teq) | Running accuracy (exact) |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | Best | 0.00 | 0.00 | 0.000 | `100%` (100.0%) |
| 2 | Best | 0.01 | 0.01 | 0.005 | `99%` (99.0%) |
| 3 | Good | 0.05 | 0.05 | 0.020 | `96%` (96.1%) |
| 4 | Mistake | 0.45 | 0.45 | 0.128 | `77%` (77.5%) |
| 5 | Blunder | 2.80 | 1.50 (capped) | 0.402 | `45%` (44.8%) |
| 6 | Good | 0.08 | 0.08 | 0.348 | `50%` (49.8%) |
| 7 | Best | 0.01 | 0.01 | 0.300 | `55%` (54.9%) |
| 8 | Best | 0.00 | 0.00 | 0.263 | `59%` (59.2%) |
| 9 | Best | 0.00 | 0.00 | 0.233 | `63%` (62.7%) |
| 10 | Best | 0.00 | 0.00 | 0.210 | `66%` (65.7%) |

## 6. Recommended Engine Configuration and Playstyles

### Canonical engine profile

StackRabbit's `leafValue_1` expectimax search is exact and zero-variance when `timeBudgetMs` is omitted:

| Setting | Recommended value | Rationale |
| --- | --- | --- |
| `expectimaxDepth` | `2` | Fixed 2-ply exact expectimax. Matches depth 3 grades 99% of the time while staying well under a 100 ms WASM budget. |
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

### Player movement profile input

Each placement is judged against the best move physically reachable for that player's fixed baseline capability. Suggested defaults when only a broad playstyle is known:

- `das`: StackRabbit DAS mode
- `tap`: 12 Hz timeline
- `hybrid`: 13.5 or 15 Hz timeline
- `roll`: 20 Hz timeline (supporting Level 29+ play in Teq mode without hitting `LINEOUT`)
- Optional explicit Hz override for players with a known speed (for example 11 Hz tap or 24 Hz roll).

Live auto-detection of input speed from game frames is rejected:

- Wrong-piece lag: speed can only be measured after a piece lands. A temporary fumble changes the assumed speed for the next piece, not the piece where the slip happened.
- Moving the goalposts: lowering the engine's assumed speed after a slip excuses execution mistakes instead of measuring against baseline capability.
- Unstable ruler: changing speed mid-game makes identical board states incomparable within the same game.

### How StackRabbit currently models DAS

In StackRabbit ([main.cpp](https://github.com/GregoryCannon/StackRabbit/blob/709e212/src/backend/main.cpp) and [engine_endpoints.md](https://github.com/GregoryCannon/StackRabbit/blob/709e212/docs/engine_endpoints.md)):

- Frame-exact single-piece DAS charge simulation (`0..16`, documented in [DAS_explainer.md](https://github.com/GregoryCannon/StackRabbit/blob/709e212/docs/DAS_explainer.md)) is used in `PRECOMPUTE` and `GET_LOCK_VALUE_LOOKUP_DAS`.
- In `rateMove`, passing `dasCharge >= 0` uses the DAS-equivalent tapper timeline (`getDasEquivalentInputTimeline`), regardless of whether `dasCharge` is `0` or `16`.

## 7. Prior Art: Chess Accuracy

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

## 8. Open Questions for Community Discussion

Feedback on any of these questions is welcome directly on this PR:

1. Calibration across real tournament datasets (Jonas Cup / CTM / skill tiers): we need to run the proposed formula (`cap = 1.50 Teq`, `decay = 0.50 Teq`) across a broader set of real games spanning beginner, intermediate, pro, and Jonas Cup / CTWC matches to check whether the `0.50` decay scale and `0.02 / 0.10 / 0.30 / 0.75` grade cutoffs give the right spread. Greg also noted `0.50 Teq` may be a more natural Blunder threshold than `0.75 Teq`.
2. How harshly should one misdrop punish accuracy? As Greg raised in Discord, a single bad misdrop or unwise line dependency can genuinely cost 1-2 levels of expected scoring in-game (`1.0` to `3.0+ Teq`), which raises a design question: should accuracy track pure expected-value loss (punishing misdrops hard), or cap/dampen single-piece slips more aggressively so it reflects overall stacking skill rather than one execution error?
3. What should `0%` mean? With `LOSS_CAP = 1.50` and `DECAY_SCALE = 0.50`, hitting the cap on every single move lands at `exp(-1.50 / 0.50) ≈ 5%`. Should we keep the unshifted exponential (matching Lichess and Chess.com where real games never hit `0%`) or linearly rescale `[5%, 100%]` to `[0%, 100%]`?
4. The DAS loss conundrum: if StackRabbit `rateMove` later models frame-exact `dasCharge` (`0..16`), how should a low-DAS spawn be judged?
   - Option A: judge against what is reachable from the spawned `dasCharge`.
   - Option B: always judge against charged DAS.
   - Tradeoff: losing DAS during a tuck is normal DAS play, while losing DAS from a mistimed tap is an execution mistake. Board state alone cannot cleanly separate them.
5. Cumulative vs rolling window vs exponential moving average (EMA):
   - Cumulative `meanLoss` (proposed): weights every piece in the game equally, matching full-game TRT and Efficiency.
   - Fixed rolling window (for example last 20, 50, or 100 pieces, already shown alongside overall accuracy in NTC's `stats` layout): highlights recent form, though values jump slightly as old mistakes exit the window.
   - Exponential moving average (`emaLoss_t = alpha * cappedLoss_t + (1 - alpha) * emaLoss_{t-1}`): gives a single live number that weights recent play more heavily while fading earlier mistakes smoothly.
6. Position weighting: on an empty board an `O` piece has almost no bad moves, while a high-stack dig can swing several Teq. Is unweighted `meanLoss` better for simplicity, or should high-leverage positions carry extra weight?

---

## Addendum: NestrisChamps Implementation

How NestrisChamps specifically computes, transports, and renders this metric:

- Reference implementation:
  - [nestrischamps#275](https://github.com/nestrischamps/nestrischamps/pull/275) added the StackRabbit accuracy pipeline in `BaseGame` and wired it into `jdish` (1p) and `accuracy` (4p).
  - [nestrischamps#278](https://github.com/nestrischamps/nestrischamps/pull/278) switched aggregation to mean capped eval loss.
  - [nestrischamps#284](https://github.com/nestrischamps/nestrischamps/pull/284), [nestrischamps#286](https://github.com/nestrischamps/nestrischamps/pull/286), and [nestrischamps#287](https://github.com/nestrischamps/nestrischamps/pull/287) added and refined the 1080p `stats` layout with live eval loss and running accuracy timelines.
  - [nestrischamps#285](https://github.com/nestrischamps/nestrischamps/pull/285) and [nestrischamps#288](https://github.com/nestrischamps/nestrischamps/pull/288) iterated on the legacy heuristic engine prior to `leafValue_1`.
  - [nestrischamps#303](https://github.com/nestrischamps/nestrischamps/pull/303) upgraded the vendored WASM engine to `leafValue_1` (`expectimaxDepth = 2`, `-msimd128`), migrated `accuracy.js` and `stats.html` to Teq units (`0` to `-1.50 Teq`), and skipped `LINEOUT` moves cleanly.
- Default profile (`public/views/StackRabbit.js`): `DEFAULT_EXPECTIMAX_DEPTH = 2` and `DEFAULT_RATE_MOVE_PROFILE = { expectimaxDepth: 2 }` (omitting `stageBreadths` and `timeBudgetMs` for calibrated deterministic 2-ply expectimax).
- Code constant mapping (`public/views/accuracy.js`):
  - `LOSS_CAP` -> `ACCURACY_LOSS_CAP` (`1.5`)
  - `DECAY_SCALE` -> `ACCURACY_DECAY_SCALE` (`0.5`)
  - Grade thresholds -> `MOVE_GRADE_THRESHOLDS` (`[0.02, 0.1, 0.3, 0.75]`)
- Low-level start L28 guard (`public/views/StackRabbit.js`): `normalizeStackRabbitLines` clamps `lines >= 230` to `229` on Level 28 so low-level starts reaching Level 28 above 230 lines do not hit StackRabbit's post-230 terminal state.
- Game state and seekable replays: `BaseGame` stays synchronous and worker-free so Node.js tools and tests keep working. Async StackRabbit ratings attach to `game.pieces[i].rating`, reusing the existing `frame.pieces` `ArrayView` with zero extra per-frame memory and no spoilers when seeking through replays.
- Parallel WASM execution: `StackRabbitPool` runs a pool of WASM workers up to `navigator.hardwareConcurrency` (defaulting to 4) and routes each RPC to the least-busy worker, trading RAM for multi-core throughput in multi-player layouts and sped-up replays.
- Display formatting: rendered through `getPercent()` (`00%` to `99%`, `100`, or `---` before the first rated move), matching existing 3-character TRT boxes.
- Per-player movement profiles in match rooms: NestrisChamps stores `user.style` (`das`, `tap`, `roll`, `hybrid`) on user profiles. Match rooms can propagate it per slot alongside `display_name` and `country_code` (covering both remote players and local producers assigned to registered DB users), with an optional admin slot override for guests and an optional profile Hz override.
- OCR and `LINEOUT` resilience: unmatched transitions (`player move not found`) and `LINEOUT` ratings (missing `playerSurvivalNoAdjustment`) are skipped cleanly so capture glitches and slow-killscreen fallback regimes do not distort the running average.
