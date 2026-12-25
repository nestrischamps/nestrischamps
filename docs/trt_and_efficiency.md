# Tetris Rate and Efficiency

NestrisChamps tracks two core line-clear quality metrics during every classic NES Tetris game: Tetris Rate (`TRT`) and Efficiency (`EFF`). Both measure how well a player converts lines into points, independent of level, but they answer different questions.

## At a glance

- Tetris Rate (`TRT`) measures the share of cleared lines that came from tetrises (4-line clears). Every non-tetris clear (single, double, triple) pulls `TRT` down equally.
- Efficiency (`EFF`) measures the average normalized points earned per cleared line. Singles, doubles, and triples carry different weights because a triple is worth much more per line than three singles.
- Display format: both metrics fit into 3 characters on NestrisChamps layouts (`00%` to `99%`, and `100` at 100%).

## Why both metrics exist

In classic NES Tetris, clearing lines at once yields super-linear points relative to line count:

| Clear type | Lines (`c`) | Base points (`L=0`) | Normalized points per line (`v(c)`) |
| --- | --- | --- | --- |
| Single | 1 | 40 | 40 |
| Double | 2 | 100 | 50 |
| Triple | 3 | 300 | 100 |
| Tetris | 4 | 1200 | 300 |

Actual in-game clear points scale linearly by `(level + 1)`. By dividing out `(level + 1)`, both `TRT` and `EFF` compare line-clear decisions fairly across level 18, level 19, and level 29.

### What Tetris Rate misses

`TRT` only rewards 4-line clears. Any burn is treated the same whether it was a single, a double, or a triple.

Consider three players who each clear 7 lines in one sequence:

1. Player A: tetris, single, single, single
2. Player B: tetris, double, single
3. Player C: tetris, triple

All three players cleared 4 out of 7 lines in tetrises, so all three have the exact same Tetris Rate (`4 / 7 = 57%`). Yet Player C scored substantially more points from those 3 burned lines than Player A:

| Sequence | Total base points (`L=0`) | `TRT` | Raw `EFF` (`pts / line`) | `EFF` percentage |
| --- | --- | --- | --- | --- |
| tetris, single, single, single | `1200 + 40 + 40 + 40 = 1320` | `57%` | `1320 / 7 = 188.6` | `57%` |
| tetris, double, single | `1200 + 100 + 40 = 1340` | `57%` | `1340 / 7 = 191.4` | `58%` |
| tetris, triple | `1200 + 300 = 1500` | `57%` | `1500 / 7 = 214.3` | `67%` |

Efficiency separates these three sequences cleanly. A player who burns cleanly with doubles and triples preserves scoring pace much better than a player forced into singles.

Notice Player A: `TRT` and `EFF%` are both `57%`. When a player clears only tetrises and singles, `TRT` and `EFF%` are strictly identical. They only diverge once doubles or triples are scored.

For commentators and viewers, the takeaway is simple:

- `TRT` grows only on tetrises; every burn reduces it equally.
- `EFF` still drops on burns, but reflects how costly those burns were.

## Mathematical definitions

Let a game consist of line-clear events `k = 1, ..., m`, where clear `k` removes `c_k in {1, 2, 3, 4}` lines, with total cleared lines `L = sum(c_k)`.

### Tetris Rate (`TRT`)

Let `L_4` be the total number of lines cleared in tetrises (`c_k = 4`):

```text
TRT = L_4 / L    (for L > 0; 0 when L = 0)
```

`TRT` lies in `[0, 1]` and is displayed as a percentage (`Math.round(TRT * 100)`).

### Efficiency (`EFF`)

The Efficiency metric was introduced by Eric Anderson (`ejona86`) in [TAUS](https://github.com/ejona86/taus).

For each clear of `c` lines, its level-0 point value is `SCORE_BASES[c]` (`40, 100, 300, 1200`), which equals `c * EFF_LINE_VALUES[c]` where `EFF_LINE_VALUES[c]` (`40, 50, 100, 300`) is the normalized points per line.

Accumulate normalized score across all clears:

```text
S_norm = sum(SCORE_BASES[c_k]) = sum(c_k * EFF_LINE_VALUES[c_k])
```

Raw efficiency is the average normalized points per cleared line:

```text
EFF_raw = S_norm / L    (for L > 0; 0 when L = 0)
```

Because `1 <= c_k <= 4`, for any game with at least one line clear (`L > 0`):

```text
40 <= EFF_raw <= 300
```

- `EFF_raw = 40` when every line was cleared as a single.
- `EFF_raw = 300` when every line was cleared as a tetris.

### Normalizing Efficiency to a percentage

Raw values between `40` and `300` are unintuitive on a broadcast overlay: seeing `214` does not immediately tell a casual viewer how close that is to optimal play.

Mapping the `[40, 300]` floor-to-ceiling interval linearly onto `[0, 1]` gives an efficiency percentage where all-singles is `0%` and all-tetrises is `100%`:

```text
EFF_ratio = clamp((EFF_raw - 40) / (300 - 40), 0, 1)
          = clamp((EFF_raw - 40) / 260, 0, 1)
```

Display percentage is `Math.round(EFF_ratio * 100)` formatted with [`getPercent`](../public/views/utils.js) (`00%` through `99%`, and `100` for `100%`).

Note that before any line is cleared (`L = 0`), `EFF_raw = 0`, which clamps below the `40` floor to `0%` (`00%` on screen).

### How `EFF%` relates to `TRT`

Let `L_1`, `L_2`, `L_3`, and `L_4` be the lines cleared via singles, doubles, triples, and tetrises (`L = L_1 + L_2 + L_3 + L_4`). Subtracting the 40-point-per-line single baseline gives:

```text
EFF_raw   = 40 + (10 * L_2 + 60 * L_3 + 260 * L_4) / L
EFF_ratio = (EFF_raw - 40) / 260
          = TRT + (1 / 26) * (L_2 / L) + (3 / 13) * (L_3 / L)
```

For any game with at least one line clear (`L > 0`):

- When a player clears only tetrises and singles (`L_2 = 0` and `L_3 = 0`), `EFF_ratio` and `TRT` are strictly identical.
- `EFF%` is always greater than or equal to `TRT`.
- Any gap between `EFF%` and `TRT` comes entirely from doubles (`1/26`, about `3.8%` of a tetris line above a single) and triples (`3/13`, about `23.1%` of a tetris line above a single). Comparing the two curves side-by-side shows how much burning used doubles and triples rather than singles.

## Raw vs percentage in NestrisChamps

NestrisChamps keeps `EFF_raw` (`40` to `300`) internally in [`BaseGame`](../public/views/BaseGame.js) and exposes `EFF_ratio` for display via `getEfficiencyPercent()` and [`getEfficiencyRatio`](../public/views/constants.js).

Keeping the raw value internally matters for two reasons:

1. Score projections and runways: if a player plays at constant level `N` (where a tetris is worth `300 * (N + 1)` points per line), their line-clear score for `L` lines is directly proportional to `EFF_raw / 300`. In [`BaseGame`](../public/views/BaseGame.js), projected threshold scores scale the max-out/runway line value by `EFF_raw / 300`. You cannot plug `EFF_ratio` directly into a linear projection without undoing the `- 40` offset, because an all-singles game (`0%` `EFF_ratio`) still earns `40 / 300 = 13.3%` of theoretical line-clear points.
2. Exact statistical reference: layouts such as the [commentator view](../public/views/mp/commentator.html) show both raw `EFF` and `EFF%` across rolling 20-line and 50-line windows alongside full-game efficiency.

Meanwhile, all standard broadcast layouts render `EFF%` so viewers can read `TRT` and `EFF` side-by-side on the same `0%` to `100%` scale.

## Subtle details and edge cases

### NestrisChamps client-side limitations

NestrisChamps computes `TRT` and `EFF` client-side in the renderer ([`BaseGame`](../public/views/BaseGame.js)) by accumulating line clears as frames arrive and dividing by the reported total line count (`data.lines`). Because the renderer does not know about clears that happened before it started observing the game:

1. Mid-game capture: games captured after they have already started show inaccurate `TRT` and `EFF` values, because earlier line clears are unknown while `data.lines` still includes those lines.
2. Mid-game layout refresh: refreshing a layout mid-game (for example, to fix a player camera bug) resets the renderer state and restarts tracking from that point, producing inaccurate `TRT` and `EFF` values for the rest of that game.

### General metric properties

- Drop points are excluded: soft-drop pushdown points depend on play style and board height rather than line-clear efficiency, so `S_norm` sums only `SCORE_BASES[cleared]`.
- Level transitions do not skew the metric: clearing a tetris on level 18 counts identically to clearing a tetris on level 19 or level 29.
- Two games with the same `EFF_raw` on the same level distribution: as noted in [TAUS](https://github.com/ejona86/taus), two games played over the same sequence of levels that finish with the same `EFF_raw` and line count earn the exact same line-clear score.
