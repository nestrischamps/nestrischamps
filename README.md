# NESTrisChamps

NESTrisChamps is a browser-based game capture and rendering system for NES classic Tetris.

It is available online under the domain [`nestrischamps.io`](https://nestrischamps.io).

NESTrisChamps is composed of 3 main parts:
1. A browser-based capture system
2. A server to which captured game data is sent, and which rebroadcasts data to renderers
3. A collection of renderers to redraw gameplay from scratch
	* Crisp, pixel-perfect rendering
	* Many stats computed in real time
		* For reviewing one's own game footage after the fact
		* For the audience to understand more about the game in real time
		* For match commentators to make better commentary in real time

Basically, when we have Tetris game data (as opposed to images), the Tetris game can be re-rendered with custom layouts, and various statistics can be computed. When data from multiple players is used, a competition UI can be built with score differentials and other comparative stats, and entirely new competition modes can be devised (e.g. score aggregation for team play).

## What It Does

### Game Capture

#### OCR Capture
NESTrisChamps can process a video stream and read data from the video frames themselves. For NES Tetris, the extracted data includes `score`, `lines`, `level`, `next_piece`, and `board`. OCR capture requires calibration for each setup, and is most reliable with quality equipment (e.g. active signal duplication, good quality capture card).

Details:
- From a capture card
- From screen capture (if you capture emulator rendering, favour using the emulator connector instead - see below)
- Supports tile-based multi-viewer capture to enable capturing several consoles in one go (useful for in-person events)
- Multiple OCR processing implementations (CPU, WebGL, and WebGPU) supporting Classic NES Tetris, [TetrisGYM](https://github.com/kirjavascript/TetrisGYM), and [DAS Trainer](https://www.romhacking.net/hacks/3761/).

#### Direct Memory Capture
OCR is notoriously fragile. Between poor input quality, bad calibration, interlacing issues, etc., accuracy can suffer and getting a clean setup can be an involved operation. As an alternative, NESTrisChamps offers direct memory capture for systems that support it, where game data is read straight from the game itself.

Details:
- Uses the [BinaryFrame V5](./docs/binary_frame_v5.md) format to transmit data from the console
- Available with [EverDrive N8 Pro](./docs/everdrive_capture.md) (Web Serial over USB)
- Available with the [FCEUX](https://fceux.com/), [Mesen](https://www.mesen.ca/), and [BizHawk](https://tasvideos.org/Bizhawk) emulators via the [nestrischamps-emulator-connector](https://github.com/Stabyourself/nestrischamps-emulator-connector)
- Available with the [built-in, browser-based NES emulator](https://nestrischamps.io/room/emu) (basically embedding the [Rustico](https://github.com/zeta0134/rustico) NES emulator). That is handy as a zero-hardware way to play or test a setup.

### Server & Competition Rooms
- Solo private rooms and multi-player match rooms.
- [Competition admin UI](https://nestrischamps.io/room/admin) with player management, remote OCR calibration, and 2-way EverDrive console controls (e.g. seed pushing).
- Any 2 players connected to a match room can be assigned as opponents in a head-to-head match display.

### Renderers & Stats
- 720p and 1080p layouts implemented as vanilla web pages (HTML/CSS/JS)
- Variety of 1-player layouts for single-player streaming from home
- Variety of 1v1 competition layouts - good for matches being managed and broadcast by a game host, and also good for in-person events
- Variety of multi-player layouts for 2v2, 3v3, and 4v4 matches, as well as custom play mode layouts (`teams`, `pairs`, `boss`, `battleroyale`, `rushroyale`, etc.)
- Includes Invisible Tetris rendering, so an audience can see on stream what a player keeps in their head as they play.
- Lots of real-time stats including score and Tetris differentials, Tetris rate (TRT), pace, droughts, and DAS.
- Computation and display of runway stats (max possible score achievable at threshold levels 19, 29, and 39)
- Detection (and cheeky rendering) of simul-tetris in matches
- [StackRabbit](./docs/stackrabbit.md) integration to show live move recommendations and move ratings.

### Game Replays
All games captured in NTC are recorded by the server into a database, and can be replayed.
- Uses a custom `.ngf` file format to store game frames (`ngf` stands for "NESTrisChamps Game Frames").
- A game can be replayed in any layout later on, so even if a player live-streamed in a simple layout, they can later replay that game in a stats-rich layout to see more details and StackRabbit recommendations for each move.
- Games are recorded independently, so any 2 games can be replayed together in any match layout after the fact.

### Broadcast & Event Tooling
- Native player webcam support via VDO.Ninja and WebRTC
- Player profile cards (`/view/profile_card/:login` showing country, play style, controller, PB, and rival)
- Frame buffering (`buffer_time`) to smooth out jittery network connections, plus synchronized game starts in modes like `rushroyale`
- Tournament host utilities: Lock After Top-Out (to ignore practice games between match games), local CSV player import for LAN events, and standalone overlay tools (timers, cycling footers, camera grids)
- Audio and accessibility options: configurable Tetris flash styles (including no-flash and fade for light sensitivity), optional Tetris sound effects, Twitch chat TTS, and a speech-synthesis commentary bot (`combot`)

### Player Stats, Accounts & APIs
- Score history, personal bests, and progress tracking backed by the server database
- OAuth-only login via Twitch, Discord, and Google with account linking on `nestrischamps.io` — NESTrisChamps stores no passwords by design; private and LAN servers use local accounts with no OAuth required
- HTTP and RPC APIs ([User APIs](./docs/user_apis.md), [Admin APIs](./docs/admin_apis.md)) for bots, bracket automation, and external tools



## Sample Screenshots

### CTWC Competition Layout (`ctwc23`)

![CTWC Competition Layout 1v1](./public/views/mp/ctwc23.2.webp)

Includes score and Tetris differentials, Tetris rate, hearts, and flags. `ctwc23` also supports a 2-match 4-player layout ([preview](./public/views/mp/ctwc23.1.webp)).

This layout has been the official competition layout for the [Classic Tetris World Championship](https://thectwc.com/) since 2023.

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

Both the built-in browser emulator (`/room/emu`) and EverDrive N8 Pro direct capture require you to provide a clean US NTSC NES Tetris ROM (`Tetris (U) [!].nes`). NESTrisChamps stores it locally in your browser and patches it to TetrisGYM client-side (never uploaded to the server).

## Documentation

- [Self-Hosting Guide](./docs/self_hosting.md) — running a local, LAN, or public server
- [Live Event Networking](./docs/live_event_networking.md) — router isolation and venue network checklist
- [Raspberry Pi Local Server](./setup/local_rpi/readme.md) — dedicated LAN tournament server setup and load testing
- [Local Event Users](./docs/event_users.md) — importing player profiles and seeds from Google Sheets
- [Contributing Guide](./CONTRIBUTING.md) — local dev workflow, repo layout, tests, and PR guidelines
- [Query String Arguments](./docs/query_string_args.md) — producer and renderer URL options
- [OCR Signal & Brightness](./docs/ocr_signal_and_brightness.md) — passive vs active splitters and Brightness calibration
- [EverDrive Capture](./docs/everdrive_capture.md) — direct USB serial capture and ROM patching
- [Multiviewer Capture](./docs/multiviewer_capture.md) — multi-player tournament capture setup
- [BinaryFrame V5](./docs/binary_frame_v5.md) — direct memory frame wire format
- [StackRabbit](./docs/stackrabbit.md) — WASM engine maintenance and worker setup
- [Tetris Rate and Efficiency](./docs/trt_and_efficiency.md): definitions, formulas, and rationale for TRT and Efficiency
- [Piece Distribution Deviation](./docs/piece_deviation.md): RNG difficulty, DEV 28/56/all formulas, and per-piece droughts
- [Admin APIs](./docs/admin_apis.md) and [User APIs](./docs/user_apis.md) — HTTP/RPC endpoints

## Related Projects

- [nestrischamps-emulator-connector](https://github.com/Stabyourself/nestrischamps-emulator-connector)
- [TetrisGYM](https://github.com/kirjavascript/TetrisGYM)
- [StackRabbit](https://github.com/GregoryCannon/StackRabbit)
- [NESTrisOCR](https://github.com/alex-ong/NESTrisOCR)

