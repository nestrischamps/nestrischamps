# NESTrisChamps

NESTrisChamps is a browser-based game capture, real-time server, and OBS renderer system for NES Classic Tetris.

The hosted instance runs at [nestrischamps.io](https://nestrischamps.io), with user documentation at [nestrischamps.io/docs](https://nestrischamps.io/docs) and community support on [Discord](https://discord.gg/Wzr4YdQWa4).

## What It Does

- **Capture & ROMs**:
  - Browser OCR from a capture card, screen capture, or multiviewer (CPU, WebGL, and WebGPU strategies) for Classic NES Tetris, [TetrisGYM](https://github.com/kirjavascript/TetrisGYM), and [DAS Trainer](https://www.romhacking.net/hacks/3761/).
  - Direct memory capture ([BinaryFrame V5](./docs/binary_frame_v5.md)) via [EverDrive N8 Pro](./docs/everdrive_capture.md) (Web Serial), [nestrischamps-emulator-connector](https://github.com/Stabyourself/nestrischamps-emulator-connector) (FCEUX, Mesen, BizHawk), and the built-in browser NES emulator (`/room/emu`, Rustico WASM + TetrisGYM — also handy as a zero-hardware way to play or test a setup).
- **Server & Competition Rooms**:
  - Solo private rooms and multi-player match rooms.
  - Competition admin UI (`/room/admin`) with player management, remote calibration, and 2-way EverDrive console controls (seed pushing, player tags, input).
  - `.ngf` game recording and seekable replays.
  - Webcam feeds via VDO.Ninja or WebRTC.
- **Renderers & Stats**:
  - 720p and 1080p HTML/CSS/JS OBS Browser Source layouts for 1P, 1v1, 2v2, multi-match, Rush Royale, and Invisible Tetris.
  - Real-time stats including score and Tetris differentials, Tetris rate (TRT), pace, runways, droughts, and DAS.
  - Optional [StackRabbit](./docs/stackrabbit.md) live move recommendations and move ratings.

## Sample Screenshots

### CTWC Competition Layout (`ctwc23`)

![CTWC Competition Layout 1v1](./public/views/mp/ctwc23.2.webp)

Includes score and Tetris differentials, Tetris rate, hearts, and flags. `ctwc23` also supports a 2-match 4-player layout ([preview](./public/views/mp/ctwc23.1.webp)).

### DAS Trainer Stats Layout

![DAS Trainer Stats Layout](./public/views/1p/das_trainer.webp)

See the [stats UI breakdown](https://github.com/timotheeg/NESTrisStatsUI/blob/master/docs/stats.md) and a [sample game video](https://www.youtube.com/watch?v=OhNsuIUrRD0).

### Invisible Tetris Renderer

![Invisible Tetris Renderer](./public/views/1p/invisible_tetris.webp)

Renders the locked stack from game data (from OCR piece tracking or direct memory capture). See demos on YouTube: [Game 1](https://www.youtube.com/watch?v=eh2bqVe4wOo), [Game 2](https://www.youtube.com/watch?v=6CLdBgV3DW4).

## Quick Start (`nestrischamps.io`)

NESTrisChamps is tested in Chrome, Chromium, and Firefox. Web Serial capture (EverDrive N8 Pro) requires a Chromium-based browser.

1. Open the [producer page](https://nestrischamps.io/room/producer) (or the [browser emulator](https://nestrischamps.io/room/emu)) in its own visible window. Do not leave the producer in a background tab or the browser will throttle capture.
2. Select your capture source and calibrate if using OCR. Check the [user docs](https://nestrischamps.io/docs/#ocr) and [aGameScout's calibration guide](https://docs.google.com/document/d/1W7g536D6hWxRWWMO667dOY1fOm5HaO3XxskNSq7MA-k/edit) for pixel-perfect alignment.
3. Open [your renderers page](https://nestrischamps.io/renderers) and copy a layout URL (for example `simple_1p`).
4. Add a Browser Source in OBS or Streamlabs using that URL at `1280x720` (or `1920x1080` for `_1080` layouts) with Browser Source hardware acceleration enabled:

   ![OBS Browser Source Hardware Acceleration](./public/docs/obs_browser_source_hardware_acceleration.jpg)

For layout and producer query string options (`bg=0`, `buffer_time`, `srabbit=1`, `timer=1`, `tts=1`, etc.), see [docs/query_string_args.md](./docs/query_string_args.md).

## Capture Hardware & Setups

- **Personal console (OCR)**: an active composite/AV distribution amplifier/splitter (to keep lag-free CRT play) and a USB capture card.
- **Personal console (direct memory)**: an EverDrive N8 Pro over USB — no capture card or OCR calibration needed (see [docs/everdrive_capture.md](./docs/everdrive_capture.md)).
- **Personal emulator**: [nestrischamps-emulator-connector](https://github.com/Stabyourself/nestrischamps-emulator-connector) for FCEUX, Mesen, or BizHawk, or the built-in browser emulator (`/room/emu`).
- **Competition & LAN events**: a 4x1 HDMI multiviewer (with AV-to-HDMI converters per NES) into a 1080p60 USB capture card, or an OBS Virtual Camera grid. One producer captures 2x2, 3x2, or 4x2 grids at once (see [docs/multiviewer_capture.md](./docs/multiviewer_capture.md)). Alternatively, use EverDrive stations.

Both the built-in browser emulator (`/room/emu`) and EverDrive N8 Pro direct capture require you to provide a clean US NTSC NES Tetris ROM (`Tetris (U) [!].nes`). NestrisChamps stores it locally in your browser and patches it to TetrisGYM client-side (never uploaded to the server).

## Documentation

- [Self-Hosting Guide](./docs/self_hosting.md) — running a local, LAN, or public server
- [Contributing Guide](./CONTRIBUTING.md) — local dev workflow, repo layout, tests, and PR guidelines
- [Query String Arguments](./docs/query_string_args.md) — producer and renderer URL options
- [EverDrive Capture](./docs/everdrive_capture.md) — direct USB serial capture and ROM patching
- [Multiviewer Capture](./docs/multiviewer_capture.md) — multi-player tournament capture setup
- [BinaryFrame V5](./docs/binary_frame_v5.md) — direct memory frame wire format
- [StackRabbit](./docs/stackrabbit.md) — WASM engine maintenance and worker setup
- [Admin APIs](./docs/admin_apis.md) and [User APIs](./docs/user_apis.md) — HTTP/RPC endpoints

## Related Projects

- [nestrischamps-emulator-connector](https://github.com/Stabyourself/nestrischamps-emulator-connector)
- [TetrisGYM](https://github.com/kirjavascript/TetrisGYM)
- [StackRabbit](https://github.com/GregoryCannon/StackRabbit)
- [NESTrisOCR](https://github.com/alex-ong/NESTrisOCR)
- [MaxoutClub](https://maxoutclub.com/)
