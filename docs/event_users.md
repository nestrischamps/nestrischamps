# Local Event Roster and Profile Cards

In a local tournament, players typically do not log into personal NESTrisChamps accounts. You can import the participant sheet into the local database, edit fields and seeds from `/events`, and check every player card for overflow before going live.

## Database Migration

On a fresh database, `setup/db.sql` already includes all tables, enum values, and `player1`..`player32`. On an existing 16-station local database, run:

```sh
psql "$DATABASE_URL" -f setup/20261227_event_roster.sql
```

This adds the `padless` controller enum value, creates the `events` and `event_players` tables, and backfills `player17`..`player32` idempotently. It does not add event columns to `users`.

## Preparing the Spreadsheet

Make a copy of [this template spreadsheet](https://docs.google.com/spreadsheets/d/1IMLp8yAkqAZUWCFGE_gXwZx-sRjwyHDT3LFy0SdqjzA/edit?usp=sharing) into your Google account.

The importer in [events/CsvImporter.js](../events/CsvImporter.js) detects columns by header name (with interactive remapping in the UI when headers differ) and falls back to this positional order when headers are absent:

1. `Seed` - integer (leave empty before qualifiers finish)
2. `Display Name` - short name shown on broadcast overlays
3. `Full Name` - shown at the top of the profile card
4. `Twitch` - Twitch username or URL (e.g. `gwafey`)
5. `Country Code` - 2-letter uppercase [ISO-3166](https://en.wikipedia.org/wiki/List_of_ISO_3166_country_codes) code
6. `State Code` - 2-letter state or city code
7. `Age` - integer
8. `Profession` - string
9. `Achievements` - string
10. `Num of Maxouts` - integer (`<= 10000`)
11. `Playstyle` - one of `roll`, `tap`, `das`, `hybrid`
12. `18 PB` - integer
13. `19 PB` - integer
14. `29 PB` - integer
15. `Rival` - string (text after `,`, `;`, `(`, `.`, `!`, `because`, `cause`, or `but` is split into the rival reason)
16. `Interests1` - string
17. `Interests2` - string
18. `Interests3` - string
19. `Interests4` - string
20. `Pronouns` - string
21. `Controller` - one of `nes`, `goofy-foot`, `hyperkin-cadet`, `padless`, `keyboard`, `other`

Overlong text values are truncated to the database `VARCHAR` limits (`external_id` up to 128 chars on `event_players`) so a verbose form answer never aborts the import. If a Twitch handle collides with a station account (`player1`..`player32`) or another user, the importer warns and generates a placeholder login instead of failing.

## Publishing as CSV

1. In Google Sheets, open `File -> Share -> Publish to web`.
2. Select the sheet tab and choose `Comma-separated values (.csv)`.
3. Click `Publish` and copy the generated `https://docs.google.com/spreadsheets/d/...` CSV URL.

## Importing in the Event Console

Open `/events` (also linked from `/room/admin` on private servers):

1. Click `Import CSV`, paste the published Google Sheets CSV URL (or upload/paste CSV content), and preview the diff.
2. Verify any unmapped columns using the column mapper, then apply the import.
3. Imports are transactional and non-destructive: existing users and scores are never deleted. Blank cells do not overwrite existing values unless you opt in.
4. Click `Re-sync Sheet` later to re-import updated seeds or fields from the remembered sheet URL (stored in your browser's `localStorage`).

Optional environment variable on open LANs:

```env
LOCAL_EVENTS_ADMIN_PIN=1234
```

When set, mutating requests under `/events/api/` require the PIN (entered at the top of `/events`).

## Background Sheet Refresh (Optional)

You can also let the server poll a published CSV URL in the background:

```env
LOCAL_USERS_ALLOW_IMPORT=1
LOCAL_USERS_REFRESH=60
LOCAL_USERS_CSV_URL=<published CSV URL>
```

- `LOCAL_USERS_ALLOW_IMPORT=1` enables CSV import on startup.
- `LOCAL_USERS_REFRESH=60` re-fetches the sheet every 60 seconds and only upserts when the CSV hash changes after a successful import.
- `LOCAL_USERS_CSV_URL` is the published CSV link.

## Checking Profile Cards for Overflow

Because the profile card font is not monospaced, text length limits are approximate. In `/events`:

1. Click `Check All Cards` to render every player card offscreen and flag vertical overflow, Twitch-bar collision, or horizontal clipping.
2. Switch to the `Overflow` filter to review only flagged cards.
3. Use `↑`/`↓` arrow keys (or `Prev` / `Next`) to step through players, trim fields, and click `Save` or `Save & Next`.
4. Edits update `users`, `event_players.seed`, and manual `scores` PBs in one transaction, refresh the in-memory user cache, and update any matching seated slot in Match Admin.

![Profile card fitting cleanly in the Event Console](./assets/event_roster_fit.webp)

![Profile card overflow flagged in the Event Console](./assets/event_roster_overflow.webp)

## Seeds on Broadcast Overlays

Seeds and sheet import keys (`external_id`) live in `event_players`, keyed by `(event_id, user_id)`, rather than on `users`. Each player has one whole-event seed per event, and you can create or switch events directly from the header dropdown in `/events` (a `Default Event` is created automatically on first load if no events exist). Match Admin searches by clean name, while broadcast overlays automatically render `<seed>. <name>` when a positive integer seed is set for the active event.

## Qualifier Operations (Optional)

Run the qualifier migration after the roster migration on existing databases:

```sh
psql "$DATABASE_URL" -f setup/20261227_qualifier_ops.sql
```

This adds `events.station_state` and evolves `qual_scores` with audit logs, overrides, and tri-state `pb_approved` (`NULL` pending, `true` approved, `false` ignored). `IDX_scores_manual_scores` is untouched.

![Qualifier operations view in the Event Console](./assets/event_ops.webp)

- Events and waves: create or activate an event in the Event Console header, assign players to stations 1 to 32, and run timed waves with optional grace periods for in-progress games.
- Ranking rules: choose `threshold_kicker` (for example 999,999 maxouts + kicker, 1.1M+, 1.2M+), `tiered_points`, or `top_n` from the Standings tab. Ties on `earliest_achieved_at` use the timestamp of the final counted qualifying game.
- Audit and recovery: edit, reassign, void/restore, or add manual qualifier scores without altering raw game rows. Unlinked station scores can be recovered from the Qualifier Ops tab.
- PB approvals: in `Ask` mode, qualifier scores exceeding a player's PB wait for `Approve` or `Ignore` in the Roster tab. Ignored scores stay dismissed.
- Venue board: open `/view/qual/<slug>` (or append `?mode=obs`) for a live auto-refreshing standings board without Google Tag Manager scripts.
- Google Sheets webhook push: paste the Apps Script Web App template from the `Sync & Export` tab into your tournament sheet. The server sends any configured secret in the JSON body (`data.secret`) and treats only HTTP 2xx responses with `{ "ok": true }` as successful.
- Legacy routes: when qualifier hooks are active on private servers, legacy `/system/qual/:name/*` routes return `410 Gone` so callers do not fail silently.
