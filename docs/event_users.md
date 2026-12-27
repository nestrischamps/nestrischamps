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

## Server Configuration

Add these variables to `.env` at the project root and restart the server:

```env
LOCAL_USERS_ALLOW_IMPORT=1
LOCAL_USERS_REFRESH=60
LOCAL_USERS_CSV_URL=<published CSV URL>
```

- `LOCAL_USERS_ALLOW_IMPORT=1` enables CSV import on startup.
- `LOCAL_USERS_REFRESH=60` re-fetches the sheet every 60 seconds (only re-importing when the CSV hash changes).
- `LOCAL_USERS_CSV_URL` is the published CSV link.

> [!WARNING]
> Importing wipes existing imported local users in the database and replaces them with the sheet contents.

## Quality Control on Profile Cards

Because the profile card font is not monospaced, text length limits are approximate and should be checked visually for overflow before the event:

1. Open the `ctwc23` renderer locked to match 0 (e.g. `http://nestrischamps.local/view/ctwc23/PLAYER1?bg=2&match=0`).
2. Connect a producer to the room, then open `/room/admin` and select a user for player 1.
3. Enable `Show Profile Card: Match 0`.
4. Open the player selection dropdown, pick a player, and leave focus on the dropdown.
5. Step through the roster with the keyboard Up/Down arrow keys — each selection refreshes the profile card in the renderer.
6. Trim any overflowing fields in the spreadsheet. Note that Google caches published CSVs briefly, so edits take a minute or two to appear after the next refresh.

## Updating Seeds After Qualifiers

Once qualifiers finish, fill in the `Seed` column in the Google Sheet. The next refresh updates player seeds in the database automatically.
