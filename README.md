# House Ledger

Meals, bazar, rent and bills for a shared house, as an Android app. Housemates view without signing in; only the mess manager can change anything and download the monthly PDF report (Overview tab).

## Backend

Supabase project `house-ledger` (ref `lismiavpgtavefmzdxtw`, Singapore), linked in `supabase/`.

- Schema: `supabase/migrations/`. Change it by adding a new migration file, then `npx supabase db push`.
- Auth settings: `supabase/config.toml` mirrors the live project; public sign-ups are off. After editing, `npx supabase config diff` then `npx supabase config push`.
- The CLI needs `npx supabase login` once per computer.

Who can do what (enforced in the database, not just the UI):

| | Read house data | Add / edit / delete |
|---|---|---|
| Anyone with the app | yes | no |
| Signed-in manager | yes | yes |

The list of manager emails is never readable by the public.

### Manager accounts

1. Dashboard → **Authentication → Users → Add user → Create new user**: email + password, tick *Auto Confirm User*.
2. Dashboard → **SQL Editor**: `insert into managers (email) values ('new.manager@example.com');` (lowercase).

Handing over: add the new manager as above, then `delete from managers where email = 'old.manager@example.com';`.

Free-plan projects pause after about a week with no activity; restore from the dashboard if that happens.

## Build the APK

```sh
npm install
npm run apk        # → HouseLedger.apk
```

Needs JDK 21 and the Android SDK in `~/Android` (see `android/local.properties`). APK updates must be signed with the same key, so build on the same computer or keep a copy of `~/.android/debug.keystore`.

## Work on the UI

```sh
python3 -m http.server 5173 -d www   # then open http://localhost:5173
```

To use demo data instead of the live project, set `SUPABASE_URL` in `www/config.js` to `'https://YOUR-PROJECT.supabase.co'`. Demo manager login: `manager@demo`, any password.

## Test

```sh
npm test
```

`calc.test.mjs` checks the month-end settlement. `schema.test.mjs` runs the migration on in-process Postgres and checks the access rules. `report.test.mjs` builds the monthly PDF from demo data and an empty month (`OUT=some/dir npm test` also writes the PDFs so you can look at them).
