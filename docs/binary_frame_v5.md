# BinaryFrame V5 — Direct Memory Frame Format

`BinaryFrame` **Version 5** is a fixed **73-byte**, flat, self-contained binary frame format used by all direct memory-capture sources in NestrisChamps (Web Emulator, EverDrive N8 Pro, GymP2, and compatible external connectors). OCR-based capture continues to use [Version 4](./binary_frame_v4.md).

---

## Bit Allocation (Metadata, Bytes 0-22)

```mermaid
---
title: "BinaryFrame V5 Metadata (Bytes 0-22)"
---
packet-beta
0: "1"
1-5: "version (5)"
6-7: "sub"
8-12: "player_num"
13: "PAL"
14: "inv"
15: "np"
16-31: "gameid"
32-59: "ctime"
60: "rdy"
61-63: "mode"
64-67: "modeState"
68-71: "playState"
72-87: "frameCounter"
88-119: "score"
120-135: "lines"
136-143: "level"
144-148: "autoRepeatX"
149-151: "prev"
152-156: "orient"
157-159: "clrX"
160-167: "tetriminoCell"
168-172: "clearBaseRow"
173-175: "mask"
176-183: "heldButtons"
```

- Followed by bytes `23-72` (`400` bits): `field`, packing 200 locked playfield cells at 2 bits per cell (4 cells per byte, row-major top-to-bottom).
- Abbreviations: `sub` = `subtype`, `PAL` = `is_pal`, `inv` = `is_invisible`, `np` = `no_next_piece`, `rdy` = `is_ready`, `mode` = `gameMode`, `modeState` = `gameModeState`, `prev` = `preview`, `orient` = `tetriminoOrientation`, `clrX` = `completedRowXClear`, `mask` = `clearExtraMask`.

---

## Byte Layout (73 Bytes Total)

All multi-byte integers are **big-endian** (matching `BinaryFrame` V1–V4).

| Byte(s) | Bits | Field | Notes |
|---:|---|---|---|
| `0` | `7`<br>`6..2`<br>`1..0` | `1`<br>`version` (`5`)<br>`subtype` (`0`) | Version ≥ 4 marker (`1`), 5-bit version (`00101`), 2-bit subtype (`00`) |
| `1` | `7..3`<br>`2`<br>`1`<br>`0` | `player_num` (`0..31`)<br>`is_pal`<br>`is_invisible`<br>`no_next_piece` | `setPlayerIndex()` preserves bits `2..0`; flags indicate PAL timing, invisible playfield mode, and hidden preview |
| `2–3` | `15..0` | `gameid` | 16-bit unsigned game ID |
| `4–7` | `31..4`<br>`3`<br>`2..0` | `ctime` (28 bits)<br>`is_ready`<br>`gameMode` (`0..7`) | `getCTime()` reads upper 28 bits (~74.5 h); bit 3 reports TetrisGYM `$0767` ready state when on level menu (`gameMode === 3`); lower 3 bits store NES `gameMode` (`4` = gameplay) |
| `8` | `7..4`<br>`3..0` | `gameModeState` (`0..15`)<br>`playState` (`0..15`) | `gameModeState` (`0`/`1` init, `2` play, `3` game over, `7` pause); `playState` (`1` active, `2` lock, `3` check rows, `4` clear anim, `8` spawn, `10` curtain) |
| `9–10` | `15..0` | `frameCounter` | Raw 16-bit NES `$00B1..$00B2` frame counter |
| `11–14` | `31..0` | `score` | 32-bit unsigned score (`binScore`, up to 4.29B — Rebirth / AI-bot safe) |
| `15–16` | `15..0` | `lines` | 16-bit unsigned line count (up to 65,535) |
| `17` | `7..0` | `level` | Raw 8-bit `levelNumber` (`0..255`, wraps naturally on Rebirth) |
| `18` | `7..3`<br>`2..0` | `autoRepeatX` (`0..30`, `31` = null)<br>`preview` (`0..6` = `T,J,Z,O,S,L,I`, `7` = null) | 5-bit horizontal DAS + 3-bit preview piece |
| `19` | `7..3`<br>`2..0` | `tetriminoOrientation` (`0..18`, `19` = none)<br>`completedRowXClear` (`0..4`) | Active piece orientation ID + symmetric line-clear step `rowY` |
| `20` | `7..0` | `tetriminoCell` | Active piece anchor `tetriminoY * 10 + tetriminoX` (`0..199`), or `255` when none / off-grid |
| `21` | `7..3`<br>`2..0` | `clearBaseRow` (`0..19`, `31` = none)<br>`clearExtraMask` | Top-most clearing row (implicitly cleared) + 3-bit mask for `baseRow + 1`, `+2`, `+3` |
| `22` | `7..0` | `heldButtons` | Raw NES controller byte (`$00F7`: `A,B,Sel,Start,U,D,L,R`; defaults to `0x00` if source ROM omits it) |
| `23–72` | — | `field` (pure locked stack) | 200 playfield cells (`$0400..$04C7`) packed 4 cells per byte (2 bits/cell: `0` empty, `1` `$7B` / curtain `$4F`, `2` `$7D`, `3` `$7C`), row-major top-to-bottom |

---

## Key Design Decisions

### 1. Self-Contained Frames (Not Cross-Frame Deltas)
Every V5 frame is 100% self-contained: a live view joining mid-game, a reconnect after packet loss, or a seekable `.ngf` replay can decode any single 73-byte frame independently without reconstructing missing `vramRow` slices or waiting for the next piece spawn to learn `preview`.

Hardware-specific wire formats optimised for NES NMI cycles (`0x43` `CMD_SEND_V5_SLICE` on EverDrive N8 Pro, `0x44` packed V5 / future `0x43` slice on GymP2) belong on the producer driver side, reassembling into canonical `GymMemoryState` before encoding V5.

### 2. Pure Locked Stack vs. Rendered Field
Unlike V4 (which stores the falling piece and clear animation baked into the 200-cell field), V5 stores the **pure `$0400` locked stack** separately from `(tetriminoX, tetriminoY, tetriminoOrientation)`. This preserves exact piece placement and rotation for tuck/spin analysis, accurate StackRabbit evaluation, and clean Invisible Tetris rendering.

For backwards compatibility with existing renderers, `MemoryFrameProjector` (wired in `public/js/connection.js`, `public/views/replay.js`, `modules/Game.js`, `modules/game_corrector.js`, and the CLI `.ngf` scripts in `scripts/`) reconstructs the legacy rendered `field`, `cur_piece_das`, and unlimited running `T..I` piece counts on top of `frame.memory`.

### 3. Producer Deduplication (`isSameV5Frame`)
Because `frameCounter` increments at 60 Hz even when nothing changes on screen, producers (`Player.js` and `emu/main.js`) compare V5 frames with `isSameV5Frame()`—ignoring `ctime` and `frameCounter` while preserving the 1 fps heartbeat. When a frame *is* sent, it carries the current 16-bit `frameCounter` so `.ngf` archives remain compact while retaining frame-accurate timing on state changes.
