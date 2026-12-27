# Contributing

Open issues and ideas are tracked on [GitHub Issues](https://github.com/nestrischamps/nestrischamps/issues). For larger changes or new layouts, ask on [Discord](https://discord.gg/Wzr4YdQWa4) before starting work.

## Local Development

The server listens on `http://localhost:5000` by default. Open `/auth`, click `Login as Player 1`, then open `/room/emu` or `/renderers` to test end-to-end.

### Option 1: Native Node + Docker PostgreSQL

If you prefer running Node directly without managing a local PostgreSQL install:

```bash
docker compose up -d db
cp .env.example .env
npm install
npm run dev
```

### Option 2: Full Docker (Live Reload)

Run PostgreSQL, PeerJS, coturn, and the app in containers with file watching (includes self-hosted signaling and STUN/TURN for local player cams):

```bash
docker compose up --build --watch
```

Or build and run without live reload via `docker compose up --build`.

### Option 3: Fully Native (Local PostgreSQL)

Follow the Manual Setup steps in [docs/self_hosting.md](./docs/self_hosting.md), copy `.env.example` to `.env`, and run `npm run dev` (uses Node's built-in `--watch`).

## Codebase Layout

- `server.js` — Express and WebSocket server entry point
- `routes/` — HTTP, OAuth, REST API, and WebSocket route handlers
- `domains/` — room and session models (`Room`, `MatchRoom`, `PrivateRoom`, `Producer`, `User`, `Replay`, `ScoreService`)
- `modules/` — configuration (`config.js`), server-side game tracking (`Game.js`), layout registry, middleware
- `daos/` — PostgreSQL data access objects
- `views/` — EJS templates (admin, renderers, replays, landing pages)
- `public/producer/` — browser capture, OCR (CPU/WebGL/WebGPU), calibration, and EverDrive Web Serial capture
- `public/emu/` — built-in Rustico WASM NES emulator
- `public/views/` — OBS renderer layouts (`1p/` contains single player layouts, `mp/` contains multi-players layouts), `BaseGame.js`, `Player.js`, and StackRabbit worker assets (`stackrabbit/`)
- `public/js/` — shared client/server frame codecs (`BinaryFrame.js`, `MemoryFrame.js`, `connection.js`)
- `scripts/` — maintenance and event scripts (`update_stackrabbit.js`, `rerun.js`, `concat_games.js`)
- `tests/` — Jest test suite

## Tests, Linting, and Formatting

Run the test suite and linters before opening a pull request:

```bash
npm test
npm run lint
```

`npm run lint` runs both `npm run lint-be` (backend) and `npm run lint-fe` (`public/`).

Formatting uses Prettier (configured in [.prettierrc.json](./.prettierrc.json)) and runs automatically via Husky on pre-commit. Note that `docs/` and `*.md` are listed in [.prettierignore](./.prettierignore).

To verify or update the vendored StackRabbit WASM build:

```bash
npm run stackrabbit:check
npm run stackrabbit:update
```

See [docs/stackrabbit.md](./docs/stackrabbit.md) for details.

## Pull Request Conventions

- Open PRs from a feature branch (for example `feat/short-name` or `fix/...`), not from your fork's `main`, so you can pull upstream `main` cleanly after merge.
- Keep commits clean, meaningful, and descriptive. Squash or rebase experiments, reverts, and fixups before opening the PR: external contributions are usually merged with merge commits rather than squashed so contributors keep attribution, which means every commit in the branch lands in `main`.
- Use [conventional commit subjects](https://www.conventionalcommits.org/) (`feat(scope): ...`, `fix(scope): ...`, `docs: ...`).
- Keep one concern per PR and avoid reformatting unrelated files.
- Verify `npm test` and `npm run lint` pass locally.

## Layouts and Assets

- Layouts in `public/views/` are standalone client-side sandboxes meant to be easy to copy and experiment with. Duplicating code across layouts is fine, but keep code within a single layout clean and [DRY](https://en.wikipedia.org/wiki/Don%27t_repeat_yourself).
- Follow existing extension patterns instead of adding special-case query parameters tied to a single option (for example, add a new curtain slot instead of a flag that modifies one specific curtain).
- Use [WebP](https://en.wikipedia.org/wiki/WebP) for new images (logos, layout screenshots) to keep file sizes small.
- Keep NestrisChamps attribution intact in mainline layouts. Custom event logos are already supported from the Admin page when no `curtain` query parameter is set; for events with strict no-logo rules, run a local self-hosted copy and customize the layout there.

## Technical Reference

- [BinaryFrame V5](./docs/binary_frame_v5.md) — direct memory frame format
- [StackRabbit](./docs/stackrabbit.md) — WASM build and worker integration
- [ArrayView](./docs/ArrayView.md) — seekable replay frame snapshots
- [Admin APIs](./docs/admin_apis.md) — host RPC and match room APIs
- [User APIs](./docs/user_apis.md) — player score APIs
