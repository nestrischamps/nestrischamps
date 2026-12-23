# BinaryFrame V4: OCR Frame Format

`BinaryFrame` Version 4 is a variable-size binary frame format (64, 65, or 74 bytes depending on `game_type`) used by OCR-based capture sources in NestrisChamps (browser OCR capture, multiviewer capture, and compatible external OCR tools). Direct memory-capture sources use [BinaryFrame V5](./binary_frame_v5.md).

---

## Frame Sizes by Game Type

| `game_type` | Value | Size | Included sections |
|---|---:|---:|---|
| `MINIMAL` | `0` (`00`) | 64 bytes | Common metadata (`0-13`) + `field` (`14-63`) |
| `CLASSIC` | `1` (`01`) | 74 bytes | Common metadata (`0-13`) + current piece (`14`) + piece counts (`15-23`) + `field` (`24-73`) |
| `DAS_TRAINER` | `2` (`10`) | 65 bytes | Common metadata (`0-13`) + current piece (`14`) + `field` (`15-64`) |

---

## Bit Allocation (Metadata, Bytes 0-23)

```mermaid
---
title: "BinaryFrame V4 CLASSIC Metadata (Bytes 0-23)"
---
packet-beta
0: "1"
1-5: "version (4)"
6-7: "type"
8-12: "player_num"
13: "L12"
14-15: "S25:24"
16-31: "gameid"
32-59: "ctime"
60-71: "lines[11:0]"
72-79: "level"
80-103: "score[23:0]"
104-108: "instant_das"
109-111: "prev"
112-116: "cur_piece_das"
117-119: "cur"
120-129: "T (10b)"
130-139: "J (10b)"
140-149: "Z (10b)"
150-159: "O (10b)"
160-169: "S (10b)"
170-179: "L (10b)"
180-189: "I (10b)"
190-191: "pad"
```

- `MINIMAL` ends metadata at bit `111` (byte `13`), `DAS_TRAINER` ends at bit `119` (byte `14`), and `CLASSIC` uses all 24 metadata bytes (`0-23`, bits `0-191`).
- Immediately after the metadata, all variants append the 50-byte (`400`-bit) `field` (200 playfield cells, 2 bits per cell, 4 cells per byte, row-major top-to-bottom).
- Abbreviations: `type` = `game_type`, `L12` = `lines[12]` (MSB of 13-bit `lines`), `S25:24` = `score[25..24]` (top 2 MSBs of 26-bit `score`), `prev` = `preview`, `cur` = `cur_piece`, `pad` = 2 unused trailing bits (`00`).

---

## Byte Layout

All multi-byte integers are big-endian (matching `BinaryFrame` V1-V3 and V5), and nullable fields encode `null` as all `1`-bits.

| Byte(s) | Bits | Field | Notes |
|---:|---|---|---|
| `0` | `7`<br>`6..2`<br>`1..0` | `1`<br>`version` (`4`)<br>`game_type` (`0..2`) | Version >= 4 marker (`1`), 5-bit version (`00100`), 2-bit `game_type` (`00` `MINIMAL`, `01` `CLASSIC`, `10` `DAS_TRAINER`) |
| `1` | `7..3`<br>`2`<br>`1..0` | `player_num` (`0..31`)<br>`lines[12]`<br>`score[25..24]` | `setPlayerIndex()` preserves bits `2..0`; lower 3 bits extend `lines` to 13 bits and `score` to 26 bits |
| `2-3` | `15..0` | `gameid` | 16-bit unsigned game ID |
| `4-7` | `31..4`<br>`3..0` | `ctime` (28 bits)<br>`lines[11..8]` | `getCTime()` reads upper 28 bits (~74.5 h); lower 4 bits hold `lines[11..8]` |
| `8` | `7..0` | `lines[7..0]` | Combined with byte `1` bit `2` and byte `7` bits `3..0` for 13-bit unsigned `lines` (`0..8190`, `0x1fff` = `null`) |
| `9` | `7..0` | `level` | 8-bit unsigned level (`0..254`, `0xff` = `null`) |
| `10-12` | `23..0` | `score[23..0]` | Combined with byte `1` bits `1..0` for 26-bit unsigned `score` (`0..67,108,862`, `0x3ffffff` = `null`) |
| `13` | `7..3`<br>`2..0` | `instant_das` (`0..30`, `31` = `null`)<br>`preview` (`0..6` = `T,J,Z,O,S,L,I`, `7` = `null`) | 5-bit instant DAS + 3-bit preview piece |
| `14`<br>(`CLASSIC`, `DAS_TRAINER`) | `7..3`<br>`2..0` | `cur_piece_das` (`0..30`, `31` = `null`)<br>`cur_piece` (`0..6` = `T,J,Z,O,S,L,I`, `7` = `null`) | Omitted in `MINIMAL` |
| `15-23`<br>(`CLASSIC` only) | `71..2`<br>`1..0` | `T, J, Z, O, S, L, I` (7 x 10 bits)<br>`00` (padding) | Piece counters (`0..1022`, `0x3ff` = `null`), packed big-endian across bytes `15-19` (`T,J,Z,O`) and `20-23` (`S,L,I`, with bits `1..0` of byte `23` unused); omitted in `MINIMAL` and `DAS_TRAINER` |
| `14-63` (`MINIMAL`)<br>`15-64` (`DAS_TRAINER`)<br>`24-73` (`CLASSIC`) | `-` | `field` (rendered playfield) | 200 playfield cells packed 4 cells per byte (2 bits/cell: `0` empty, `1` color 1 / white, `2` color 2, `3` color 3), row-major top-to-bottom |

---

## Key Design Decisions

### 1. Extended 2-Byte Header and 32-Player Support
Setting bit `7` of byte `0` (`0b10000000`) marks version >= 4 formats. That expands `version` from 3 to 5 bits and moves `player_num` into byte `1` at 5 bits, supporting up to 32 concurrent players instead of 8.

The remaining 3 bits of byte `1` extend `lines` to 13 bits (up to `8,190`) and `score` to 26 bits (up to `67,108,862`). Adding a third header byte just to carry a single 7-digit-score flag was rejected as wasteful, and a new version can always be added if more header flags are needed.

### 2. Variable Frame Size by Game Type
Unlike V1-V3, which always transmitted a fixed-size frame containing every field, V4 drops unused OCR sections based on `game_type`. `MINIMAL` (64 bytes) omits `cur_piece_das`, `cur_piece`, and piece counts; `DAS_TRAINER` (65 bytes) omits piece counts; `CLASSIC` (74 bytes) includes all fields.

### 3. All-Ones Null Sentinels and Trailing Zero-Padding
Because OCR fields can be unreadable or absent between games or for uncalibrated regions, every nullable field reserves its all-ones bit pattern for `null`: `score` (`0x3ffffff`), `lines` (`0x1fff`), `level` (`0xff`), `instant_das` / `cur_piece_das` (`0x1f`), `preview` / `cur_piece` (`0x7`), and `T..I` (`0x3ff`).

On the wire, `BinaryFrame.getFrameFromBuffer()` accepts short frames that omit trailing zero bytes (up to 51 bytes, covering the 50-byte `field` plus 1 byte) and zero-pads them back to the expected size.

### 4. Rendered Playfield vs. Pure Locked Stack
V4 stores the 200-cell rendered playfield directly as seen in the captured video (with the falling piece and line-clear animation baked in), matching how OCR works. For direct memory capture, [BinaryFrame V5](./binary_frame_v5.md) replaces this with the pure `$0400` locked stack plus separate active piece coordinates and orientation.
