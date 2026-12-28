# StackRabbit WASM Maintenance & Update Guide

NestrisChamps bundles a WebAssembly build of [GregoryCannon/StackRabbit](https://github.com/GregoryCannon/StackRabbit) to compute real-time placement recommendations and move ratings client-side inside a Web Worker.

---

## Vendored Files & Integration Points

All StackRabbit runtime assets live in `public/views/stackrabbit/`:

| File | Purpose |
| --- | --- |
| `wasmRabbit.wasm` | Compiled StackRabbit C++ engine binary. |
| `wasmRabbit.wasm.br` | Pre-compressed Brotli version of `wasmRabbit.wasm` served over HTTPS/localhost when the client supports `br`. |
| `wasmRabbit.wasm.gz` | Pre-compressed gzip version of `wasmRabbit.wasm` served when the client supports `gzip` (including plain HTTP LAN setups). |
| `wasmRabbit.js` | Emscripten JS loader/glue generated alongside `wasmRabbit.wasm` (ignored by ESLint and Prettier). |
| `wasmRabbit-worker.js` | Web Worker wrapper maintained by NestrisChamps; embeds `WASM_RABBIT_VERSION` (updated in place by `scripts/update_stackrabbit.js`), appends `?v=<short-sha>` to `wasmRabbit.js` and `wasmRabbit.wasm` in browser contexts, formats pipe-delimited requests, calls Emscripten bindings (`getMove`, `rateMove`, `getTopMoves`, `getTopMovesHybrid`, `getLockValueLookup`, `precomputeJson`, `bfsMoveSearch`), and returns parsed JSON. |
| `version.json` | Provenance manifest written by `scripts/update_stackrabbit.js` recording the upstream repo, branch, commit SHA/date/message, upstream worker SHA-256, Emscripten version, and build timestamp. |

Where NestrisChamps uses them:

- `public/views/Player.js`: Spawns `/views/stackrabbit/wasmRabbit-worker.js` during live play/capture when `srabbit=1` (and optionally `srabbit_rate=1`) is enabled.
- `public/views/replay.js`: Spawns `/views/stackrabbit/wasmRabbit-worker.js` for post-game replay analysis (`srabbit !== '0'`).
- `public/views/addStackRabbitRecommendation.js`: Converts `[rotation, xOffset, yOffset]` triples returned by `getMove` into ghost blocks on the 10x20 board.

---

## Prerequisites & Emscripten Setup

Checking for updates only requires **Node.js** and **git**. Recompiling the WASM binary additionally requires **Emscripten (`em++`)** (and Python 3 for `emsdk` itself).

### Automatic Setup (Linux / macOS / Windows)

You can let the update script install and activate `emsdk` (`latest`) into `~/.emsdk` (or a custom directory via `--emsdk-dir`):

```sh
node scripts/update_stackrabbit.js --install-emsdk
```

### Manual Setup by OS

#### Linux

```sh
git clone https://github.com/emscripten-core/emsdk.git ~/.emsdk
cd ~/.emsdk
./emsdk install latest
./emsdk activate latest
source ./emsdk_env.sh
```

#### macOS

```sh
git clone https://github.com/emscripten-core/emsdk.git ~/.emsdk
cd ~/.emsdk
./emsdk install latest
./emsdk activate latest
source ./emsdk_env.sh
```

*(Note: Ensure Xcode Command Line Tools are installed via `xcode-select --install` if `git` or `python3` is not yet available.)*

#### Windows (PowerShell or Command Prompt)

```bat
git clone https://github.com/emscripten-core/emsdk.git %USERPROFILE%\.emsdk
cd %USERPROFILE%\.emsdk
emsdk.bat install latest
emsdk.bat activate latest
emsdk_env.bat
```

Once `~/.emsdk` (or `%USERPROFILE%\.emsdk`) is installed and activated, `scripts/update_stackrabbit.js` automatically discovers `em++` from `--emsdk-dir`, `$EMSDK`, `PATH`, or `~/.emsdk` even in fresh shells without sourcing `emsdk_env`.

---

## npm Scripts & CLI Options

Two npm tasks are configured in `package.json`:

- **Check if an upstream update is available:**
  ```sh
  npm run stackrabbit:check
  ```
- **Download upstream StackRabbit, compile WASM, update `version.json`, and run tests + lint:**
  ```sh
  npm run stackrabbit:update
  ```

### Script Flags (`scripts/update_stackrabbit.js`)

Pass extra flags through npm using `--` (e.g. `npm run stackrabbit:update -- --force`), or invoke `node scripts/update_stackrabbit.js` directly:

| Flag | Description |
| --- | --- |
| `--check` | Compare `public/views/stackrabbit/version.json` against upstream `git ls-remote` and exit (`0` even when behind). |
| `--fail-on-update` | Combine with `--check` to exit `1` when behind or unknown (useful for CI/cron). |
| `--force` | Recompile even if `version.json` already matches the target commit. |
| `--repo <url>` | Target an alternate Git repository URL instead of `GregoryCannon/StackRabbit`. |
| `--ref <ref>` | Target a specific upstream branch, tag, or commit SHA instead of `master`. |
| `--src-dir <path>` | Compile from an existing local StackRabbit checkout instead of cloning from GitHub. |
| `--emsdk-dir <path>` | Explicit path to an `emsdk` directory. |
| `--install-emsdk` | Clone/install/activate `emsdk` (`latest`) automatically if `em++` is not found. |
| `--skip-tests` | Skip running `npm test` and `npm run lint` after staging the compiled files. |
| `-h`, `--help` | Show CLI usage help. |

---

## Recommended Update Workflow

1. **Check for updates:**
   ```sh
   npm run stackrabbit:check
   ```
2. **Compile, compress, test, and lint:**
   ```sh
   npm run stackrabbit:update
   ```
   The script clones StackRabbit into a temporary directory, reads upstream `package.json`'s `wasm_build` flags (overriding `-o` to produce `wasmRabbit.js` and `wasmRabbit.wasm`), generates `wasmRabbit.wasm.br` and `wasmRabbit.wasm.gz`, updates `WASM_RABBIT_VERSION` in `wasmRabbit-worker.js` and writes `version.json`, and runs `npm test` and `npm run lint`.
3. **Watch for worker drift warnings:**
   If upstream `src/wasm/sample_client/wasmRabbit-worker.js` changed since the last update (tracked via `upstreamWorkerSha256` in `version.json`), the script prints a warning so you can inspect upstream's worker and port any wire-format or API changes into `public/views/stackrabbit/wasmRabbit-worker.js`.
4. **Browser smoke test:**
   Start the server (`npm start`) and test a live room or replay with `?srabbit=1` (and `?srabbit=1&srabbit_rate=1` for move ratings) to verify ghost piece rendering and worker initialization in the browser.
5. **Review, commit, and push:**
   ```sh
   git status
   git diff public/views/stackrabbit/version.json public/views/stackrabbit/wasmRabbit-worker.js
   git add public/views/stackrabbit/
   git commit -m "deps: upgrade stackrabbit to <short-sha>"
   git push
   ```

---

## C++ Wire-Format Contract

StackRabbit's `src/backend/main.cpp` parses a pipe-delimited (`|`) string with a trailing delimiter. All 10 non-board fields are mandatory (with `stageBreadths` and `timeBudgetMs` accepting empty strings):

```text
<board>[|<secondBoard>]|<level>|<lines>|<currentPieceIdx>|<nextPieceIdx>|<inputFrameTimeline>|<expectimaxDepth>|<stageBreadths>|<timeBudgetMs>|<aggressionLevel>|<dasCharge>|
```

- `board` / `secondBoard`: 200-character strings of `0` and `1` (`secondBoard` is required for `rateMove` and optional for `getTopMoves` / `getTopMovesHybrid`).
- `currentPieceIdx` / `nextPieceIdx`: `0..6` (`IOLJTSZ`), or `-1` for `nextPieceIdx` when no next box is provided.
- `inputFrameTimeline`: non-empty string of `X` and `.` with at least one `X`.
- `expectimaxDepth`: integer `0..4` (`0` = static `leafValue_1` eval, `1..4` = exact deduplicated expectimax; defaults to `2`). In `LINEOUT` mode (`max5TapHeight < 4`), maps `0..4` to legacy playout tiers.
- `stageBreadths`: empty `""` for calibrated defaults (`[12, 4, 2, 2]` in 1T WASM), or `x`-delimited widths matching `expectimaxDepth` (e.g. `12x8`). Must be empty when `expectimaxDepth` is `0`.
- `timeBudgetMs`: empty `""` for deterministic fixed-depth search, or `1..600000` ms (`0` rejected, requires `expectimaxDepth >= 1`) for iterative-deepening deadline mode.
- `aggressionLevel`: `'safe'`, `'aggro'`, or `'hyper'` (defaults to `'safe'`).
- `dasCharge`: `-1` for tap mode (default) or `0..16` for DAS charge.
- `reactionTime` (`precomputeJson` only): mandatory trailing 11th field (`0..60` frames, with `nextPieceIdx = -1`).

`bfsMoveSearch` does not use the pipe format; it takes positional Embind arguments `(board, level, pieceIndex, dpadCooldown, rotCooldown, returnInputSequences)`.

The compiled WASM binary embeds the `leafValue_1` neural evaluator weights and is built with `-msimd128` (no external weight files or `SharedArrayBuffer` headers required).

---

## Delivery, Compression & Caching

NestrisChamps serves StackRabbit assets through `createWasmStaticMiddleware()` in `modules/wasm_static.js` (mounted in `modules/app.js` right before `express.static('public')`):

- **Pre-compressed `.wasm` negotiation**: For `.wasm` requests, if `Accept-Encoding` includes `br` or `gzip` and the matching `.br`/`.gz` file exists on disk, the middleware rewrites `req.url` so `express.static` streams the pre-compressed file while setting `Content-Encoding`, `Content-Type: application/wasm`, and `Vary: Accept-Encoding`.
- **1-year immutable caching with `?v=<short-hash>`**: `wasmRabbit-worker.js` embeds `WASM_RABBIT_VERSION` (updated in place by `scripts/update_stackrabbit.js`) and appends `?v=<short-hash>` to `wasmRabbit.js` and `wasmRabbit.wasm` over HTTP/HTTPS. When `?v=` is present on `.wasm` or `/views/stackrabbit/*` assets, `createWasmStaticMiddleware()` sets `Cache-Control: public, max-age=31536000, immutable`.

---

## Troubleshooting & Notes

- **Automatic rollback on failure:** Before overwriting `public/views/stackrabbit/`, `scripts/update_stackrabbit.js` backs up `wasmRabbit.js`, `wasmRabbit.wasm`, `wasmRabbit.wasm.gz`, `wasmRabbit.wasm.br`, `wasmRabbit-worker.js`, and `version.json`. If `npm test` or `npm run lint` fails, the previous files are automatically restored so your working tree is not left in a broken state.
- **ESLint and Prettier:** `public/views/stackrabbit/wasmRabbit.js` is Emscripten-generated minified code and is intentionally excluded in `eslint.config.mjs` and `.prettierignore`. Do not remove those ignore entries, or linting/formatting will fail on generated code.
- **Upstream output filename:** Upstream `StackRabbit` names its build output `compiledWasmRabbit.js`/`.wasm`. The update script passes `-o <stagingDir>/wasmRabbit.js` so Emscripten embeds `wasmRabbit.wasm` as the companion binary filename expected by `wasmRabbit-worker.js`.
