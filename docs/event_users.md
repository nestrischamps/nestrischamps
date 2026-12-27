# Local Event User Import

In a local tournament, players typically do not log into personal NESTrisChamps accounts. Instead, you can populate the local database from a published Google Sheet CSV so operators can pick players from a dropdown in the admin UI with their display name, country, seed, and profile card data already filled in.

## Preparing the Spreadsheet

Make a copy of [this template spreadsheet](https://docs.google.com/spreadsheets/d/1IMLp8yAkqAZUWCFGE_gXwZx-sRjwyHDT3LFy0SdqjzA/edit?usp=sharing) into your Google account.

Keep the exact column order expected by [modules/LocalUsers.js](../modules/LocalUsers.js):

1. `Seed` — integer (leave empty before qualifiers finish)
2. `Display Name` — short name, max 10 characters (warns over 11)
3. `Full Name` — shown at the top of the profile card
4. `Twitch` — Twitch username (e.g. `gwafey`)
5. `Country Code` — 2-letter uppercase [ISO-3166](https://en.wikipedia.org/wiki/List_of_ISO_3166_country_codes) code
6. `State Code` — 2-letter state code (typically US)
7. `Age` — integer
8. `Profession` — string
9. `Achievements` — string
10. `Num of Maxouts` — integer (`<= 10000`)
11. `Playstyle` — one of `roll`, `tap`, `das`, `hybrid`
12. `18 PB` — integer
13. `19 PB` — integer
14. `29 PB` — integer
15. `Rival` — string (text after `,`, `;`, `(`, `.`, `!`, `because`, `cause`, or `but` is split into the rival reason)
16. `Interests1` — string
17. `Interests2` — string
18. `Interests3` — string
19. `Interests4` — string
20. `Pronouns` — string
21. `Controller` — one of `nes`, `goofy-foot`, `hyperkin-cadet`, `padless`, `keyboard`, `other`

## Publishing as CSV

1. In Google Sheets, open `File -> Share -> Publish to web`.
2. Select the sheet tab and choose `Comma-separated values (.csv)`.
3. Click `Publish` and copy the generated CSV URL.

## Importing & Managing Players (Event Console)

In local mode (`IS_PUBLIC_SERVER=false`), open `/events` (also linked as `Event Console` from `/room/admin`). It opens on the **Roster** tab by default and does not require creating a qualifier event to manage players or check profile cards.

1. Click **Import CSV**, then upload a `.csv` file, paste CSV text, or paste the published Google Sheet CSV URL.
2. Review the dry-run diff (`New`, `Updated`, `Unchanged`, `Errors`) and any unmapped CSV headers (with dropdowns to remap and re-preview if column names differ).
3. Click **Import** to upsert players non-destructively by stable key (`external_id`, Twitch login, name key, or unique `full_name`). Existing players and scores are never deleted, and blank CSV cells do not clear existing values unless explicitly enabled.
4. After updating the Google Sheet (for example, adding seeds after qualifiers), click **Re-sync Sheet** in the Roster toolbar to jump straight back to the diff preview for the last imported URL.

Seeds are stored in `users.seed` instead of being prefixed onto `display_name`, so prefix search in `/room/admin` matches player names cleanly while broadcast overlays automatically render `<seed>. <display_name>`.

## Legacy Server Configuration (`.env`)

Automatic startup/interval CSV syncing via `.env` is still supported and now uses the same non-destructive upsert logic:

```env
LOCAL_USERS_ALLOW_IMPORT=1
LOCAL_USERS_REFRESH=60
LOCAL_USERS_CSV_URL=<published CSV URL>
```

- `LOCAL_USERS_ALLOW_IMPORT=1` enables CSV import on startup.
- `LOCAL_USERS_REFRESH=60` re-fetches the sheet every 60 seconds (only re-importing when the CSV hash changes).
- `LOCAL_USERS_CSV_URL` is the published CSV link.

## Quality Control on Profile Cards

Use the **Roster** tab on `/events` to preview profile cards at exact 1:1 broadcast dimensions (`CTWC 23 (342×682)`, `CTWC Classic (243×483)`, or custom) with scrollbars disabled:

1. Select a player row (or step with the Up/Down arrow keys) to render their live card preview with the red dashed safe-zone line above the Twitch pill.
2. Click **Check All Cards** to scan the full roster automatically for vertical overflow, Twitch-bar collisions, and horizontal text clipping.
3. Filter by **Overflow**, trim overflowing fields directly in the inspector, and click **Save & Next** to move through the queue.

![BIDWELL profile card fitting cleanly in Event Console](./assets/event_roster_fit.webp)

![IBALL profile card flagged for overflow in Event Console](./assets/event_roster_overflow.webp)

## Updating Seeds After Qualifiers

Once qualifiers finish, either fill in the `Seed` column in the Google Sheet and click **Re-sync Sheet**, edit seeds inline in the Roster inspector, or click **Apply Seeds** in the Standings tab if tracking qualifiers in NTC.
