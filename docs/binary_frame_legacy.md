# BinaryFrame V1-V3: Legacy OCR Frame Formats

`BinaryFrame` Versions 1, 2, and 3 are obsolete OCR frame formats. No producer encodes them anymore, but [BinaryFrame.js](../public/js/BinaryFrame.js) still parses all three to replay archived `.ngf` games. Active formats are documented in [BinaryFrame V4](./binary_frame_v4.md) (OCR) and [BinaryFrame V5](./binary_frame_v5.md) (direct memory).

---

## Version Evolution

| Property | Version 1 | Version 2 | Version 3 |
|---|---|---|---|
| Frame size (all `game_type`s) | 71 bytes | 72 bytes | 73 bytes |
| Header (byte `0`) | `3b version \| 2b game_type \| 3b player_num` | Same | Same |
| `player_num` | `0..7` (3 bits) | Same | Same |
| `score` | 21 bits (`0..2,097,150`, `0x1fffff` = `null`) | 24 bits (`0..16,777,214`, `0xffffff` = `null`) | Same as V2 |
| `lines` | 9 bits (`0..510`, `0x1ff` = `null`) | 12 bits (`0..4,094`, `0xfff` = `null`) | Same as V2 |
| `level` | 6 bits (`0..62`, `0x3f` = `null`) | 8 bits (`0..254`, `0xff` = `null`) | Same as V2 |
| Order of `score`/`lines`/`level` | `score`, `lines`, `level` | `lines`, `level`, `score` | Same as V2 |
| Piece counts (`T..I`) | 8 bits each (`0..254`, `0xff` = `null`), 7 bytes | 9 bits each (`0..510`, `0x1ff` = `null`), 8 bytes (1 pad bit) | 10 bits each (`0..1022`, `0x3ff` = `null`), 9 bytes (2 pad bits) |
| Trailing byte | 1 unused `0x00` terminator (byte `70`) | None | None |

---

## Shared Conventions (V1-V3)

- **1-byte header**: bit `7` of byte `0` is always `0` (versions `1..3` occupy bits `7..5`), which lets parsers distinguish V1-V3 from V4+ (where bit `7` is `1`). `player_num` sits in bits `2..0` (`0..7`) and is updated in place by `BinaryFrame.setPlayerIndex()`.
- **Fixed size regardless of `game_type`**: unlike V4, V1-V3 transmit every field for all game types (`0` `MINIMAL`, `1` `CLASSIC`, `2` `DAS_TRAINER`). Fields that do not apply are encoded as `null`.
- **Big-endian integers and all-ones `null` sentinels**: all multi-byte values are big-endian, and nullable numeric fields reserve their all-ones bit pattern for `null`.
- **DAS and piece encoding**: `instant_das` and `cur_piece_das` use 5 bits (`0..30`, `31` = `null`). `preview` and `cur_piece` use 3 bits (`0..6` = `T,J,Z,O,S,L,I`, `7` = `null`).
- **50-byte `field` tail and trailing zero-padding**: 200 rendered playfield cells packed 4 cells per byte (2 bits/cell: `0` empty, `1` color 1 / white, `2` color 2, `3` color 3), row-major top-to-bottom. `BinaryFrame.getFrameFromBuffer()` zero-pads short frames missing up to 51 trailing zero bytes (50-byte `field` + 1 byte).

---

## Version 1 (71 Bytes)

```mermaid
---
title: "BinaryFrame V1 Metadata (Bytes 0-19)"
---
packet-beta
0-2: "ver (1)"
3-4: "type"
5-7: "plr"
8-23: "gameid"
24-51: "ctime"
52-72: "score (21b)"
73-81: "lines (9b)"
82-87: "level"
88-92: "instant_das"
93-95: "prev"
96-100: "cur_piece_das"
101-103: "cur"
104-111: "T (8b)"
112-119: "J (8b)"
120-127: "Z (8b)"
128-135: "O (8b)"
136-143: "S (8b)"
144-151: "L (8b)"
152-159: "I (8b)"
```

- Bytes `20-69` (`400` bits) store `field`, and byte `70` is a trailing `0x00` terminator byte.
- Abbreviations: `ver` = `version`, `type` = `game_type`, `plr` = `player_num`, `prev` = `preview`, `cur` = `cur_piece`.

| Byte(s) | Bits | Field | Notes |
|---:|---|---|---|
| `0` | `7..5`<br>`4..3`<br>`2..0` | `version` (`1`, `001`)<br>`game_type` (`0..2`)<br>`player_num` (`0..7`) | 1-byte header (bit `7` is `0`) |
| `1-2` | `15..0` | `gameid` | 16-bit unsigned game ID |
| `3-6` | `31..4`<br>`3..0` | `ctime` (28 bits)<br>`score[20..17]` | `getCTime()` reads upper 28 bits (~74.5 h) |
| `7-8` | `15..0` | `score[16..1]` | Middle 16 bits of 21-bit `score` |
| `9` | `7`<br>`6..0` | `score[0]`<br>`lines[8..2]` | Completes 21-bit `score` (`0..2,097,150`, `0x1fffff` = `null`) |
| `10` | `7..6`<br>`5..0` | `lines[1..0]`<br>`level` | Completes 9-bit `lines` (`0..510`, `0x1ff` = `null`); 6-bit unsigned `level` (`0..62`, `0x3f` = `null`) |
| `11` | `7..3`<br>`2..0` | `instant_das`<br>`preview` | 5-bit instant DAS + 3-bit preview piece |
| `12` | `7..3`<br>`2..0` | `cur_piece_das`<br>`cur_piece` | 5-bit current piece DAS + 3-bit current piece |
| `13-19` | `7..0` each | `T, J, Z, O, S, L, I` | 1 byte per piece, 8-bit unsigned (`0..254`, `0xff` = `null`) |
| `20-69` | `-` | `field` (rendered playfield) | 200 cells x 2 bits, 4 cells per byte, row-major top-to-bottom |
| `70` | `7..0` | `0x00` | Trailing null-terminator byte, ignored by parser |

---

## Version 2 (72 Bytes)

Compared to V1, V2 reorders `lines`, `level`, and `score` and widens them to 12, 8, and 24 bits (supporting post-maxout scores and high-level play), widens piece counters from 8 to 9 bits, and drops the trailing null-terminator byte.

```mermaid
---
title: "BinaryFrame V2 Metadata (Bytes 0-21)"
---
packet-beta
0-2: "ver (2)"
3-4: "type"
5-7: "plr"
8-23: "gameid"
24-51: "ctime"
52-63: "lines (12b)"
64-71: "level"
72-95: "score (24b)"
96-100: "instant_das"
101-103: "prev"
104-108: "cur_piece_das"
109-111: "cur"
112-120: "T (9b)"
121-129: "J (9b)"
130-138: "Z (9b)"
139-147: "O (9b)"
148-156: "S (9b)"
157-165: "L (9b)"
166-174: "I (9b)"
175: "p"
```

- Bytes `22-71` (`400` bits) store `field`.
- `p` = 1 unused trailing bit (`0`).

| Byte(s) | Bits | Field | Notes |
|---:|---|---|---|
| `0` | `7..5`<br>`4..3`<br>`2..0` | `version` (`2`, `010`)<br>`game_type` (`0..2`)<br>`player_num` (`0..7`) | 1-byte header (bit `7` is `0`) |
| `1-2` | `15..0` | `gameid` | 16-bit unsigned game ID |
| `3-6` | `31..4`<br>`3..0` | `ctime` (28 bits)<br>`lines[11..8]` | `getCTime()` reads upper 28 bits (~74.5 h) |
| `7` | `7..0` | `lines[7..0]` | Completes 12-bit `lines` (`0..4,094`, `0xfff` = `null`) |
| `8` | `7..0` | `level` | 8-bit unsigned level (`0..254`, `0xff` = `null`) |
| `9-11` | `23..0` | `score` | 24-bit unsigned score (`0..16,777,214`, `0xffffff` = `null`) |
| `12` | `7..3`<br>`2..0` | `instant_das`<br>`preview` | 5-bit instant DAS + 3-bit preview piece |
| `13` | `7..3`<br>`2..0` | `cur_piece_das`<br>`cur_piece` | 5-bit current piece DAS + 3-bit current piece |
| `14-21` | `63..1`<br>`0` | `T, J, Z, O, S, L, I` (7 x 9 bits)<br>`0` (padding) | Piece counters (`0..510`, `0x1ff` = `null`), packed big-endian with bit `0` of byte `21` unused |
| `22-71` | `-` | `field` (rendered playfield) | 200 cells x 2 bits, 4 cells per byte, row-major top-to-bottom |

---

## Version 3 (73 Bytes)

Bytes `0-13` are unchanged from V2 except `version = 3`. V3 widens piece counters from 9 bits (`0..510`) to 10 bits (`0..1022`) to handle long killscreen and rebirth games, growing the piece-counter block from 8 to 9 bytes (with 2 unused trailing bits).

```mermaid
---
title: "BinaryFrame V3 Metadata (Bytes 0-22)"
---
packet-beta
0-2: "ver (3)"
3-4: "type"
5-7: "plr"
8-23: "gameid"
24-51: "ctime"
52-63: "lines (12b)"
64-71: "level"
72-95: "score (24b)"
96-100: "instant_das"
101-103: "prev"
104-108: "cur_piece_das"
109-111: "cur"
112-121: "T (10b)"
122-131: "J (10b)"
132-141: "Z (10b)"
142-151: "O (10b)"
152-161: "S (10b)"
162-171: "L (10b)"
172-181: "I (10b)"
182-183: "pad"
```

- Bytes `23-72` (`400` bits) store `field`.
- `pad` = 2 unused trailing bits (`00`).

| Byte(s) | Bits | Field | Notes |
|---:|---|---|---|
| `0` | `7..5`<br>`4..3`<br>`2..0` | `version` (`3`, `011`)<br>`game_type` (`0..2`)<br>`player_num` (`0..7`) | 1-byte header (bit `7` is `0`) |
| `1-2` | `15..0` | `gameid` | 16-bit unsigned game ID |
| `3-6` | `31..4`<br>`3..0` | `ctime` (28 bits)<br>`lines[11..8]` | `getCTime()` reads upper 28 bits (~74.5 h) |
| `7` | `7..0` | `lines[7..0]` | Completes 12-bit `lines` (`0..4,094`, `0xfff` = `null`) |
| `8` | `7..0` | `level` | 8-bit unsigned level (`0..254`, `0xff` = `null`) |
| `9-11` | `23..0` | `score` | 24-bit unsigned score (`0..16,777,214`, `0xffffff` = `null`) |
| `12` | `7..3`<br>`2..0` | `instant_das`<br>`preview` | 5-bit instant DAS + 3-bit preview piece |
| `13` | `7..3`<br>`2..0` | `cur_piece_das`<br>`cur_piece` | 5-bit current piece DAS + 3-bit current piece |
| `14-22` | `71..2`<br>`1..0` | `T, J, Z, O, S, L, I` (7 x 10 bits)<br>`00` (padding) | Piece counters (`0..1022`, `0x3ff` = `null`), packed big-endian across bytes `14-18` (`T,J,Z,O`) and `19-22` (`S,L,I`, with bits `1..0` of byte `22` unused) |
| `23-72` | `-` | `field` (rendered playfield) | 200 cells x 2 bits, 4 cells per byte, row-major top-to-bottom |
