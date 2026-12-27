# Self-Hosting Guide

This guide covers running a local, LAN, or public NestrisChamps server. If you just want to capture and stream, use [nestrischamps.io](https://nestrischamps.io) instead.

## Requirements

- Node.js 24.x (`Dockerfile` uses 24.x; CI tests run on 22.x)
- PostgreSQL

Alternatively, use Docker and Docker Compose (see below).

## Manual Setup

1. Clone the repository and install dependencies:

   ```bash
   git clone https://github.com/nestrischamps/nestrischamps.git
   cd nestrischamps
   npm install
   ```

2. Create a PostgreSQL database and load [setup/db.sql](../setup/db.sql):

   ```bash
   psql "$DATABASE_URL" -f setup/db.sql
   ```

3. Create a `.env` file in the project root from `.env.example`:

   ```bash
   cp .env.example .env
   ```

   Defaults in `.env.example`:

   ```env
   DATABASE_URL=postgres://nestrischamps:nestrischamps@localhost:5432/nestrischamps?sslmode=disable
   SESSION_SECRET=change-me-to-a-random-string
   IS_PUBLIC_SERVER=false
   FF_SAVE_GAME_FRAMES=1
   PORT=5000
   ```

   Keep `?sslmode=disable` when connecting to a local PostgreSQL instance without SSL.

4. Start the server:

   ```bash
   npm start
   ```

   For local development with auto-reload, run `npm run dev`.

5. Open the app in a browser:

   - Producer: `http://localhost:5000/room/producer` (in private/local mode, click `Login as Player 1` to start a session)
   - Web emulator: `http://localhost:5000/room/emu` (quick way to test connectivity and renderers end-to-end without capture hardware; requires providing a clean US NTSC NES Tetris ROM, which is patched to TetrisGYM in-browser)
   - Renderers: `http://localhost:5000/renderers`
   - Match room admin: `http://localhost:5000/room/admin`

### LAN and Remote Access

For local events, players on the LAN can connect to your server IP, or you can expose it over the internet via port forwarding or a reverse proxy.

Browser webcam feeds and Web Serial capture (EverDrive N8 Pro) require a secure context (`https://` or `localhost`). When serving non-localhost clients on a LAN or over the internet, terminate TLS via a reverse proxy or configure `TLS_CERT` and `TLS_KEY`.

For running a tournament server at a live venue, see [Live Event Networking](./live_event_networking.md) for router isolation and venue network checks.

## Docker Compose

A multi-container setup (app, PostgreSQL 17 initialized from [setup/db.sql](../setup/db.sql), PeerJS signaling server, and coturn STUN/TURN server) is defined in [compose.yml](../compose.yml) and [Dockerfile](../Dockerfile). Player webcams work fully offline on a LAN without `0.peerjs.com` or external STUN servers.

Start all services from the repository root:

```bash
docker compose up --build
```

Then open `http://localhost:5000/auth`.

- For live-reloading development in Docker, run `docker compose up --build --watch`.
- To run only PostgreSQL in Docker while running Node locally, run `docker compose up -d db`.
- PeerJS is exposed directly on port `9000` (matching the Raspberry Pi setup in [setup/local_rpi/setup.sh](../setup/local_rpi/setup.sh)) so the `nc` session cookie never crosses into the signaling server.
- For LAN HTTPS (needed for non-localhost capture/webcam clients), mount the same certificate directory to `/certs:ro` on both `nc` (set `TLS_CERT` and `TLS_KEY`) and `peerjs` (uncomment `--sslkey`/`--sslcert`) in [compose.yml](../compose.yml). Because browsers scope self-signed certificate exceptions per `host:port`, either use a locally trusted CA (such as `mkcert`) or accept the certificate on both `https://<host>:5000` and `https://<host>:9000`.
- For LAN events where clients need TURN relay across subnets or firewalls, set `TURN_EXTERNAL_IP=<server-lan-ip>` and replace the default `TURN_SECRET`. Dedicated Linux/Raspberry Pi hosts can alternatively run `coturn` with `network_mode: host` to avoid bridge NAT and UDP port-mapping overhead.
- Note that the CI Docker smoke test verifies STUN connectivity against `coturn`, not a full TURN relay allocation (loopback peers stay disabled by default).

For an Ubuntu + systemd production example with PostgreSQL and TLS, see [setup/ec2_ubuntu/setup.sh](../setup/ec2_ubuntu/setup.sh). For a dedicated Raspberry Pi LAN tournament server, see [setup/local_rpi/readme.md](../setup/local_rpi/readme.md).

## Environment Variables

All configuration options are validated at startup in [modules/config.js](../modules/config.js).

### Core

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | `""` | PostgreSQL connection URI |
| `SESSION_SECRET` | `""` | Cookie session encryption secret |
| `PORT` | `5000` | HTTP/HTTPS listen port |
| `IS_PUBLIC_SERVER` | `false` | `false` enables local player logins; `true` enables OAuth logins |
| `TLS_CERT` | `""` | Path to TLS certificate file |
| `TLS_KEY` | `""` | Path to TLS private key file |
| `SERVER_MAX_PAGE` | `100` | Maximum page size for paginated APIs |

### Game Frame Storage

| Variable | Default | Description |
| --- | --- | --- |
| `FF_SAVE_GAME_FRAMES` | `true` | Save `.ngf` game frame files (`0` or `false` to disable). Stored under `games/` locally unless S3 is configured |
| `GAME_FRAMES_BUCKET` | `""` | S3 bucket name for game frames |
| `GAME_FRAMES_REGION` | `""` | S3 region for game frames |
| `GAME_FRAMES_BASEURL` | `""` | Public base URL for serving S3 game frames |

### OAuth (Public Server Mode)

Used when `IS_PUBLIC_SERVER=true`:

| Variable | Default | Description |
| --- | --- | --- |
| `TWITCH_CLIENT_ID` | `""` | Twitch OAuth client ID |
| `TWITCH_CLIENT_SECRET` | `""` | Twitch OAuth client secret |
| `TWITCH_CHAT_ENABLED` | `false` | Enable Twitch chat integration |
| `DISCORD_CLIENT_ID` | `""` | Discord OAuth client ID |
| `DISCORD_CLIENT_SECRET` | `""` | Discord OAuth client secret |
| `GOOGLE_AUTH_CLIENT_ID` | `""` | Google OAuth client ID |
| `GOOGLE_AUTH_CLIENT_SECRET` | `""` | Google OAuth client secret |
| `GOOGLE_AUTH_REDIRECT_URL` | `""` | Google OAuth callback URL |

### Local User Import (Event Mode)

See [Local Event User Import](./event_users.md) for the Google Sheet format, CSV setup, and profile card QC steps.

| Variable | Default | Description |
| --- | --- | --- |
| `LOCAL_USERS_ALLOW_IMPORT` | `false` | Allow importing local player records from CSV |
| `LOCAL_USERS_CSV_URL` | `""` | CSV URL for player import |
| `LOCAL_USERS_REFRESH` | `0` | Refresh interval in seconds (`0` disables periodic refresh) |

### Self-Hosted PeerJS and TURN

Dynamic serving of `/js/peerjsOptions.js` turns on when `PEERJS_HOST`, `PEERJS_PORT` (`> 0`), `TURN_HOST`, `TURN_PORT` (`> 0`), `TURN_SECRET`, or both `EXPRESSTURN_*` variables are set. Leaving all of them unset falls back to the static `public/js/peerjsOptions.js` file on disk.

| Variable | Default | Description |
| --- | --- | --- |
| `PEERJS_HOST` | `""` | Browser-facing PeerJS host (empty uses `window.location.hostname` when self-hosted) |
| `PEERJS_PORT` | `0` | Browser-facing PeerJS port (`0` uses `443`/`80` depending on protocol) |
| `PEERJS_PATH` | `/` | PeerJS server mount path |
| `PEERJS_SECURE` | `""` | Force TLS (`true`/`false`/`1`/`0`; empty follows `window.location.protocol`) |
| `TURN_HOST` | `""` | Browser-facing STUN/TURN host (empty uses `window.location.hostname` when enabled) |
| `TURN_PORT` | `0` | STUN/TURN port (for example `3478`) |
| `TURN_TLS_PORT` | `0` | Optional TURNS (TLS) port (for example `5349`; not forwarded by `compose.yml`) |
| `TURN_SECRET` | `""` | Shared `static-auth-secret` for coturn HMAC-SHA1 time-limited credentials |
| `TURN_USERNAME` | `nestrischamps` | Base username embedded in generated coturn credentials (not forwarded by `compose.yml`) |
| `TURN_TTL` | `86400` | TTL in seconds for generated coturn credentials (not forwarded by `compose.yml`) |
| `TURN_EXTERNAL_IP` | `""` | Compose-only: coturn `--external-ip` value for LAN/NAT relay |
| `TURN_REALM` | `nestrischamps.local` | Compose-only: coturn `--realm` value |

### WebRTC TURN (ExpressTURN)

| Variable | Default | Description |
| --- | --- | --- |
| `EXPRESSTURN_USERNAME` | `""` | ExpressTURN username for WebRTC relays |
| `EXPRESSTURN_SECRET_KEY` | `""` | ExpressTURN secret key |
