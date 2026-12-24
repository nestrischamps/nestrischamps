# Piece Distribution Deviation

NestrisChamps tracks piece distribution deviation (`DEV`) in the `classic`, `classic_1080`, `das_trainer`, and `das_trainer_1080` layouts. It measures how unevenly pieces arrived compared to a perfectly balanced sequence.

![Piece distribution deviation highlighted in the classic layout](./assets/piece_deviation_classic_overview.webp)

## How it fits the other metrics

Each core stat family in NestrisChamps captures a different part of a Classic NES Tetris game:

- Piece Deviation (`DEV`): how hard the game's RNG was (how unevenly pieces arrived).
- DAS metrics: how well the player controls the game (execution).
- Move Accuracy: how well the player knows their stacking (decisions).
- [Tetris Rate (`TRT`) and Efficiency (`EFF`)](./trt_and_efficiency.md): how effectively cleared lines converted into points (scoring outcome).

## Why Classic NES Tetris has piece skew

Modern Tetris uses a 7-bag randomizer:

- Every group of 7 pieces contains `T`, `J`, `Z`, `O`, `S`, `L`, and `I` exactly once.
- The gap between two identical pieces is guaranteed to be at most 12.
- Over any aligned multiple of 7 pieces, every piece type makes up exactly `1 / 7` (`14.3%`) of the draws, so deviation is `0.0`.

Classic NES Tetris does not use bags. It uses a near-uniform random generator with a single-step reroll check against the previous piece. As a result, any piece can vanish for 15, 25, or 40+ drops while another piece floods the board.

## Why `DEV 28`, `DEV 56`, and `DEV all` exist

The layout shows three deviation numbers side by side:

- `DEV 28`: last 28 pieces (equivalent to 4 modern bags). Flags short-term droughts and floods.
- `DEV 56`: last 56 pieces (equivalent to 8 modern bags). Shows whether uneven RNG is sustained over a longer stretch.
- `DEV all`: all pieces played so far. Summarizes overall RNG fairness for the game.

Because `DEV all` averages across a growing sample size, it shrinks naturally roughly like `1 / sqrt(N)` as a game gets longer. Comparing `DEV 28` and `DEV 56` against `DEV all` lets viewers spot when a recent stretch was much rougher than the game overall.

![Annotated close-up of the piece distribution panel in classic_1080](./assets/piece_deviation_closeup.webp)

### Sliding-window behavior

In [`BaseGame.js`](../public/views/BaseGame.js):

- `DEV 28` and `DEV 56` are sliding windows over the most recent 28 and 56 pieces. They are not snapped to aligned 7-piece bag boundaries.
- Before 28 pieces have spawned, `DEV 28` and `DEV 56` both equal `DEV all`.
- Between 28 and 55 pieces, `DEV 56` equals `DEV 28`.

## Formula

`DEV` is the root-mean-square distance (scaled by 100) between each piece type's observed share and the ideal `1 / 7` share:

$$
\mathrm{DEV}(N) = 100 \times \sqrt{\frac{\sum_{p} \left(\frac{\mathrm{count}_p}{N} - \frac{1}{7}\right)^2}{7}}
$$

| Symbol | Meaning |
| --- | --- |
| `p` | One of the 7 tetromino types (`T`, `J`, `Z`, `O`, `S`, `L`, `I`) |
| `count_p` | Number of times piece `p` appeared in the window |
| `N` | Window size (`28`, `56`, or total pieces so far) |
| `1 / 7` | Ideal uniform share (`~14.29%`) |
| `100 * ...` | Scales the fraction into a readable display value (`00.0`, 1 decimal place) |

In [`main.js`](../public/views/main.js), the raw value is multiplied by `100` and formatted with `.toFixed(1)`.

## Worked examples

| Window | Piece counts (sorted) | `DEV` | What it looks like |
| --- | --- | --- | --- |
| 28 pieces | `4, 4, 4, 4, 4, 4, 4` | `0.0` | Balanced like modern 7-bag draws |
| 28 pieces | `5, 5, 4, 4, 4, 3, 3` | `2.7` | Mild normal wobble |
| 28 pieces | `7, 6, 4, 4, 3, 3, 1` | `6.6` | Noticeable skew (almost dry on one piece) |
| 28 pieces | `6, 6, 6, 5, 3, 2, 0` | `7.9` | One 28-piece drought |
| 28 pieces | `9, 7, 6, 4, 2, 0, 0` | `11.6` | Two droughts plus a heavy flood |
| 330 pieces | `59, 53, 49, 48, 43, 40, 38` | `2.1` | Typical full-game overall distribution |

## How to interpret values in practice

The table below comes from a 50,000-trial simulation of the NES Classic Tetris RNG (uniform draw with single-step repeat reroll):

| Metric | Median (p50) | Typical range (p10 to p75) | Noticeable skew | Severe skew (~top 1%) |
| --- | --- | --- | --- | --- |
| `DEV 28` (4 bags) | `5.4` | `3.8` to `6.6` | `7.0+` (~top 15 to 20%) | `9.7+` |
| `DEV 56` (8 bags) | `3.9` | `2.5` to `4.7` | `5.5+` (~top 10%) | `6.8+` |
| `DEV all` (~300 pieces) | `1.7` | `1.1` to `2.0` | `2.6+` (~top 5%) | `3.0+` |

Quick rules of thumb:

- `0.0` is an even distribution equivalent to modern bags.
- `DEV 28` at `7.0` or higher usually signals one or more droughts or a heavy flood in the recent stretch.
- `DEV 56` staying above `5.5` means the uneven draw is sustained, not just a brief bump.
- Compare `DEV 28` to `DEV 56` and `DEV all` during a game: a sharp spike in `DEV 28` tells viewers the player just hit a tough sequence even if the full-game numbers still look calm.

## Beyond I-piece droughts: per-piece drought tracking

Classic Tetris broadcasts focus heavily on I-piece droughts because an `I` piece is the only piece that can clear four lines at once and score a Tetris. Without it, a player cannot cash in on a ready well and is forced to stack higher or burn.

By convention, an I-piece drought starts at `13` consecutive pieces without an `I`, because modern 7-bag guarantees at most `12` pieces between two `I` pieces.

In actual play, a drought on any piece (`T`, `J`, `Z`, `O`, `S`, or `L`) can hurt just as much. Missing `O` or `L`/`J` pieces breaks clean flat stacking and forces awkward burns even when `I` pieces are arriving normally.

How the NestrisChamps layouts track all 7 pieces (screenshots from [game 692278](https://nestrischamps.io/replay/classic/692278?bg=2&speed=2&ts=192336) at piece `186`, where `S` hit a `36`-piece drought and `L` hit `32` while `I` maxed out at `20`):

- `classic` and `das_trainer` (720p): draw a rolling per-piece timeline (orange bars mark I-piece droughts, grey bars mark droughts on other pieces) and display the current drought count (`DRT`) for every piece type.
- `classic_1080` and `das_trainer_1080` (1080p): display the same timeline and current drought, plus each piece's maximum drought (`MAX`) across the game.

### 720p layouts (current drought per piece)

#### `classic`

![classic 720p layout highlighting per-piece current drought and I-DRT box](./assets/droughts_classic.webp)

#### `das_trainer`

![das_trainer 720p layout highlighting per-piece current drought and I-DRT box](./assets/droughts_das_trainer.webp)

### 1080p layouts (current and max drought per piece)

#### `classic_1080`

![classic_1080 layout highlighting per-piece current and max drought columns](./assets/droughts_classic_1080.webp)

#### `das_trainer_1080`

![das_trainer_1080 layout highlighting per-piece current and max drought columns](./assets/droughts_das_trainer_1080.webp)
