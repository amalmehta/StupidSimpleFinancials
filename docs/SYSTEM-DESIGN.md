# Stupid Simple Financials — System Design

Written 2026-10-21 from the source code, originally as Part 1 of the system-design
document for the `archived-2026-projects` repo. Moved here on 2026-12-05 when this
project was unarchived into its own repository. File references are relative to this
repo's root, e.g. `server/store.js:276`.

## 1.1 Architecture

One Node.js process (ESM, Node ≥ 20) with **zero npm dependencies**. It serves a vanilla-JS single-page app and a JSON API. Everything stays on the machine unless the user connects a bank or fetches FX rates.

```mermaid
flowchart TB
    Browser["Browser<br/>public/index.html + app.js<br/>localStorage: view, notify pref"]

    subgraph Server["Node process (server/index.js)"]
        direction TB
        Pipe["Request pipeline<br/>rate limit → Host/Origin → CSRF → route → auth gate"]
        Router["routes/ (about 70 routes,<br/>a file per part of the app)"]
        Sched["Scheduler<br/>5-min tick, autoSync"]
        Dash["dashboard.js<br/>memoised payload"]
        Store["store.js<br/>state document, mutate queue,<br/>derived txn view, flush"]
        Vault["vault.js + crypto.js<br/>DEK wrapping, AES-256-GCM, scrypt"]
        Secrets["secrets.js<br/>sealed provider credentials"]
        Profiles["profiles.js"]

        subgraph Ingest["ingest/"]
            Parsers["migrate.js · ofx.js · csv.js"]
            Dedupe["dedupe.js"]
            SFIN["simplefin.js"]
            Down["downloads.js"]
            Demo["demo.js"]
        end

        subgraph Analysis["analysis/ (pure functions)"]
            Cat["categorize · learn"]
            Rep["report · budget · networth · portfolio"]
            Flags["alerts · bloat · recurring · usage"]
            Asked["people · adds-up · statement-check"]
            Ins["insights · transfers"]
        end

        FX["currency.js"]
    end

    Disk[("DATA_DIR (.data/ or /data)<br/>vault.json · local.key · state*.json<br/>simplefin-access<br/>profiles.json · backups/")]
    SFAPI["SimpleFIN Bridge"]
    Frank["api.frankfurter.app"]

    Browser -->|"fetch /api/*, x-csrf-token"| Pipe --> Router
    Router --> Store
    Router --> Dash
    Router --> Parsers --> Cat
    Router --> Dedupe
    Router --> Down
    Router --> SFIN
    Router --> Profiles
    Router --> FX
    Router --> Vault
    Sched --> SFIN
    Sched --> Store
    Dash --> Store
    Dash --> Rep
    Dash --> Flags
    Dash --> Ins
    Store --> Vault
    Store --> Demo
    SFIN --> Secrets
    Secrets --> Vault
    Store --> Disk
    Vault --> Disk
    Secrets --> Disk
    Profiles --> Disk
    SFIN -.-> SFAPI
    FX -.-> Frank
```

## 1.2 Components

### Server core

| Component | Job |
|---|---|
| `server/index.js` | Starts and stops the server: reads env, puts the route files in one table, runs the request pipeline, serves static files, shuts down cleanly. |
| `server/context.js` | What every route works on: the vault, the open `Store`, the errors a route may throw, reading a request, undo tokens, the `exclusiveSync` single-flight guard. |
| `server/session.js` | In-memory sessions and their cookies, rate limits, which origins may write. |
| `server/background.js` | The sync scheduler and the hourly notification check, and `applySync`, the one step every sync writes through. |
| `server/routes/*.js` | About 70 handlers keyed `'METHOD /path'`, in eight files: auth, transactions, imports, simplefin, accounts, planning, reports, settings. |
| `server/notify.js` | One desktop notification through `osascript` or `notify-send`, never a shell. |
| `server/store.js` | `Store` class: one JSON state document per profile. Loads, decrypts and migrates it, quarantines corrupt files, restores from backup, serialises mutations through a queue, keeps a revision counter, memoises the derived transaction view, and flushes atomically. Holds every domain mutator: transactions, rules, overrides, budgets, goals, manual accounts, snapshots, metadata, aliases, cleanup, alert bookkeeping, import history and undo. |
| `server/vault.js` | Key management. One random data-encryption key (DEK), wrapped either by scrypt-derived keys (one slot per household member plus a recovery slot) or by a local key file. |
| `server/crypto.js` | `node:crypto` primitives: AES-256-GCM JSON envelope, scrypt, constant-time compare, atomic owner-only `writeFileSecure`, recovery key generator. |
| `server/secrets.js` | Seals and unseals the SimpleFIN credential file with the vault's DEK. |
| `server/profiles.js` | `profiles.json`: profile list, active profile, and profile → store filename mapping. |
| `server/http-security.js` | CSP and security headers, cookie parsing, double-submit CSRF, fixed-window rate limiter. |
| `server/scheduler.js` | Background sync timer: ticks every 5 min and runs when `autoSync` is on and the interval (default 6 h, min 1 h) has passed. |
| `server/dashboard.js` | Builds the single dashboard payload from the store, memoised on `mode:revision:date`. Also works out which notifications are due and builds the digest. |
| `server/money.js` | Integer-cent sums and comparisons. |
| `server/currency.js` | Dated FX table, conversion with inverse and cross rates, manual rates, frankfurter fetch. |
| `server/util.js` | Date arithmetic, formatting, `normalizeMerchant`, 32-bit FNV-1a `hashId` for alert and cleanup keys, 64-bit content-addressed `rowId`s for transactions, seeded PRNG. |
| `server/logger.js` | Levelled logger that scrubs credentials. Only the scheduler uses it. |

### Ingest (`server/ingest/`)

| Component | Job |
|---|---|
| `migrate.js` | Detects Mint, Monarch, YNAB and Copilot exports by header signature. Maps their categories and carries notes, tags and hidden flags across. |
| `ofx.js` | Tolerant OFX/QFX reader: the accounts in a file, each with its bank, kind, balance and rows. Uses FITID for ids, unless the bank gave one FITID to different rows. |
| `csv.js` | Generic CSV parser. Sniffs the delimiter, maps header synonyms, infers DD/MM dates, handles European amounts and parenthesised negatives, and infers the sign convention. |
| `dedupe.js` | Finds near-duplicates across sources: same cents and sign, within ±2 days, matching merchant, different source or account. |
| `which.js` | Matches a file that doesn't name its account to one that is here. A bank's download holds everything for its dates, so an account with other rows in them is another account; one it repeats is the same. Neither: `importContent` returns `which` and the page asks. |
| `simplefin.js` | SimpleFIN setup-token claim, account fetch, mapping, holdings. |
| `downloads.js` | Finds bank files at the top of the Downloads folder, only when `settings.watchDownloads` is on. Follows no links; what was added or turned down is remembered by content hash (`seenFiles`). |
| `demo.js` | Deterministic 25-month dataset with planted anomalies. |

### Analysis (`server/analysis/`)

These are pure functions over the effective transaction array.

| Component | Job |
|---|---|
| `categorize.js` | Built-in category table and regex rules. Compiles user rules and applies overrides, hidden flags, splits and aliases on read. |
| `learn.js` | Turns repeated user corrections (≥ 2, ≥ 75 % consistent) into suggested visible rules. |
| `told.js` | Puts every rule and answer (`rules`, `people`, `moves`, `cards`, `notBills`, `aliases`) into words for `GET /api/told`. Forgetting one goes through the route that set it, so each has its Undo. |
| `join.js` | Joins one account into another. A row's id is made from its account, so each moved row gets the id it would have had there, or the next download would add it again; overrides, notes, splits, dismissed flags, goals and imports follow. The old name is kept (`alsoNamed`), so later files under it come here. Not from an account a sync or Fidelity's numbering would make again. |
| `checks.js` | A bank gives a check a number, not a payee. One for the same amount in two months or more becomes a merchant of its own, a bill rather than a subscription, and Housing from $400 up until you answer (`state.people`, by amount). `guessBills` does the same for a payee left in Other that takes $400 or more about the same day each month (answers under `bill:<merchant>`), after your rules and before your answers. |
| `home.js` | A usual month is the middle of three, so a move took months to show in it. Once the old rent is five days past due and another payee has taken over, the months behind are read as if at the new place (only to find what is usual; what was spent stays), and the new rent is a bill from its first whole payment. |
| `people.js` | Reads the person out of a Venmo, Zelle or Cash App row and applies your answer for them (`state.people`) on read, below a per-row override. |
| `adds-up.js` | Follows a file's balance column day by day (`readBalances`, called by `csv.js`), keeps what it shows on the account as stretches of `{from, to, open, close}` (`account.balances`, joined where files overlap), and holds the account's rows against them on every build (`addsUp`). A Quicken file's one balance makes a stretch as well (`stretchOf` in `ofx.js`, `by: 'ofx'`), which counts only once it has met another file's. The import log keeps the balance from before each file, for Undo. |
| `statement-check.js` | Compares an account's money out between two dates with a typed total, and names what would explain the difference. |
| `recurring.js` | Detects cadence (weekly to annual) and price steps. |
| `alerts.js` | Flag engine with 17 alert types: over budget, a card you pay that isn't here, rows missing by the bank's own balance, pace, runway, large purchase, category spike, price increase, trial converted, new recurring, annual renewal, overlapping subscriptions, duplicate charge, new merchant, fees, missing income, and more. |
| `card-payments.js` | The next payment to each card paid monthly from an account here: its usual day, and the bill the card's own rows add up to, or the usual payment. `regularMoves` finds transfers out on a rhythm, with the bill detector |
| `bloat.js` / `usage.js` | Waste detection, the cleanup queue, cancellation routes, "zombie" charges that continue after cancellation, and the user's own used/unused answers for subscriptions bank data can't judge (stored in the cleanup map under a `judge` id). |
| `leakage.js` | Habits (frequent small discretionary purchases), the delivery premium against the user's own eat-out tickets, the opt-in watch list (`settings.avoidGroups`), and one leak total. Runs after `bloat.js` and skips every merchant Cleanup already lists, and claims transaction ids as it goes, so nothing is counted twice. |
| `report.js` | Default settings, monthly buckets, affordability. |
| `budget.js` | Envelopes with rollover, goals, suggested budgets. |
| `networth.js` / `portfolio.js` | Net worth (FX-converted balances), its past worked back account by account from their rows, debt payoff, snapshots; holdings and return against cost basis. |
| `insights.js` / `transfers.js` | Cash flow, comparisons, upcoming bills, runway, merchant trends, year review; pairing of transfers between accounts, and the vaguely worded pairs to ask about (`movesToAsk`; the answers, in `state.moves`, are applied on read by `applyMoves`, below a per-row category). Also the cards paid from here that aren't here (`cardsNotHere`), and counting their bills as spending when you say so (`applyCards`, from `state.cards`): never a payment that meets its other half on a card here, and not once another card is added, so purchases and the bill that paid for them are never both counted. |

### Front end (`public/`)

`index.html` + `app.js`, which starts the app and imports one ES module per screen or dialog from `js/` (about 4,800 lines of vanilla JS in all, no build step) + `styles.css` + a PWA manifest (no service worker).
- `js/base.js` holds the shared state and imports nothing but `views.js`, so it is ready before any other module runs. Other modules read its values live and change them only through its setters (`setData`, `setCurrency`…): an ES module cannot assign another module's binding.
- Undo: each change route that doesn't confirm first (categorize, bulk, meta, rename, rules/add, learning/accept, people/answer, moves/answer, cards/answer, bills/not, budget/set and /remove, alerts/dismiss, backup/restore) copies the entries it is about to change (`overrides`, `txnMeta`, `corrections` under the normalised merchant, `alertState`, one category's budget rows) and returns a one-time `undo` token (loading a backup keeps the whole state). `POST /api/undo` puts those entries back and nothing else. Tokens are kept in memory, the last 20, tied to the open set of books, and cleared on lock.
- A refresh draws only the screen in view; the Overview's cards are marked behind and drawn when it is opened.
- The `api()` wrapper echoes the CSRF cookie in a header.
- It renders with `innerHTML` through an `esc()` helper.
- It polls `/api/notifications/poll` every 60 s and raises browser notifications.
- It reloads the dashboard every 5 min.

### The look

All of it is in `styles.css`:

- **Layout.** From 920px up, a 232px sidebar holds the name, Search, the
  sections, each with its drawing, Accounts & data and Settings, and at the
  foot the shield that says how the data is protected. Between a
  phone and that it is a top bar with the rest behind ⋯; on a phone
  four sections and More go along the bottom, and More opens that same menu
  with the other sections at its top. The highlight under the open section is one
  element (`.navpill`) that `app.js` measures from the button it sits under,
  so it slides in all three.
- **A screen** opens with its name (`.page-head`, the only `h1` in view) and
  one plain line under it, then cards.
- **Surfaces.** A cool, near-white page (`#f6f8fa`, or `#0f1419` at night)
  with white cards on a hairline and barely a shadow. A list is rows in one card with a
  hairline between them, never boxes in a box and never a table.
- **A row** is a small grey tile with a line drawing of its category
  (`icons.js`), the name, one plain line, and the money. What a row compares
  with is one phrase in dollars. A tag is only for what is out of the ordinary, and
  about usual is not said.
- **Asked for, then shown.** An alert opens to its advice, a form waits behind
  its button (`.add-fold`), a saving to its reason and buttons, and a long
  list shows its first few and says what the rest come to. The Overview has
  one big figure and four cards; what has a screen of its own waits under
  `#overview-more`, whose state is kept in `localStorage`. Each is a `<details data-key>`, which `load.js` keeps open across a
  redraw.
- **Colour means something**, and is rare: red
  for money overspent or what to see to first, amber for something to check, green for money
  kept. It is a dot, a figure or a pale panel, never a stripe down one side. The one accent is navy (`#1d4f80`): a warm one beside the red of an
  overspend would blur the one colour that has to be plain.
- **Few parts, used everywhere.** Two corners (`--r` for what you press,
  `--radius` for what holds things), type in whole pixels, one solid button for
  the next step, and one arrow for everything that opens, drawn once on
  `summary`. Checkboxes and switches are drawn in CSS on the real inputs, so
  the keyboard and screen readers get the ordinary control.
- **Security is said as it stands.** The shield's line comes from
  `/api/auth/status`: with a passphrase or not yet. Its panel never says
  "locked" when the app opens without one, or "not connected" once SimpleFIN is.
- **Type.** Newsreader for a screen's name and nothing else; Inter for
  everything else, figures included. Labels are in sentence case, never
  capitals. Both fonts are served from `public/fonts/` with their SIL OFL
  licences, so the CSP's `font-src 'self'` holds and nothing is fetched from a
  font host.
- **Three sets of values, not three stylesheets.** Every colour, the charts
  included, comes from the custom properties at the top: day, night from the
  system, and night chosen in Settings (`data-theme` on `<html>`). A test
  works out the contrast of each ink on each surface in all three and fails
  under 4.5:1.

"Not known" is grey italic, since missing information is not a warning. Every
input, select and textarea takes one last rule (the card's colour, a hairline
border, a blue focus ring), so a field never reads as a filled,
disabled-looking block.

### Mac app (`mac/`)

A Swift window (`WKWebView`, AppKit, no Xcode project: Swift Package Manager
and `build-app.sh`, the same pattern as the other Mac apps) around the same
server and page. `build-app.sh` copies `server/`, `public/` and
`package.json` into `Contents/Resources/app`, renders `AppIcon.svg` into an
`.icns` and signs the bundle ad hoc.

```mermaid
flowchart LR
    App["Mac app<br/>main.swift"] -->|"PORT=0, SSF_HOST=127.0.0.1,<br/>SSF_DATA_DIR=Application Support"| Node["node server/index.js<br/>(the bundled copy)"]
    Node -->|"prints http://127.0.0.1:port"| App
    App -->|loads| Web["WKWebView<br/>the same page"]
    Web -->|"Notification shim"| Notes["macOS notifications"]
    Web -->|"download, confirm, prompt, file input"| Panels["save panel, NSAlert, open panel"]
```

- **Its own Node**: `Contents/Helpers/node`, a pinned version that
  `build-app.sh` downloads and checks by SHA-256, joined for both kinds of
  Mac. It is signed with only the two permissions a JavaScript engine needs
  (`node.entitlements`). Run with `swift run`, the app uses the Mac's own.
- **Start-up**: starts the server on port 0 and reads the port it bound from
  its first line of output. No fixed port, so it can't collide with
  `npm start` or another copy. A slow start is left to finish: after 10 s the
  window says so, and after a minute it offers to start again. Only a server
  that has stopped is a problem, and each kind says what to do about it. Until
  the page is there, the window's messages use the page's colours and type.
- **Shutdown**: SIGTERM on quit, which the server answers by flushing; SIGKILL
  only after 3 s. If the app dies without quitting, the server sees its input
  close (`SSF_STOP_WITH_STDIN`) and stops too.
- **What a browser gives for free and a web view doesn't**, each handled:
  `confirm()` (without a handler every confirm answered Cancel, so Start over
  and Remove did nothing; the page now asks in its own dialog instead),
  `prompt()` (also replaced by that dialog, with a box to type in), `alert()`, the file input, blob
  downloads (to a save panel), and `Notification` (a small script turns the
  page's calls into `UNUserNotificationCenter` ones).
- **Links** to anything but the app's own server open in the browser.
- **View menu**: the sidebar's screens; the page posts `{type: 'investments', has}`
  so Investments can be chosen when there are some.
- **Dock badge**: the page posts `{type: 'badge', count}` to the `ssf`
  message handler whenever it redraws the header; the count is the same one
  as "N things to look at", 0 when locked or on sample data.
- **Files from Finder** (Open With, the Dock icon): `Info.plist` declares CSV,
  TSV, OFX and QFX at rank Alternate; `application(_:open:)` reads each file,
  waits for the page if it is still loading, and passes it in base64 to
  `window.ssfOpenFiles`, which goes through the same import as a drop.

## 1.3 Main flows

### Start-up (`server/index.js`)
1. Read env. Create the `Vault` and register it with `secrets.js`.
2. Bootstrap the vault:
   - New install with `SSF_PASSPHRASE` → passphrase mode.
   - New install in demo mode or with `SSF_NO_PASSPHRASE=1` → local-key mode.
   - Existing local vault → unlock from `local.key`.
   - Existing passphrase vault with `SSF_PASSPHRASE` → unlock.
   - Otherwise stay locked and let the UI ask.
3. Open the active profile's `Store`. It loads only if the vault is unlocked:
   1. Decrypt the file, or accept legacy plaintext and mark it for re-sealing.
   2. Merge defaults and run migrations.
   3. If the file is damaged, quarantine it and restore the newest backup that opens.
4. If `running.json` in the data folder names a server that still answers with the same `instance`, say so and exit with code 3. Two servers on one folder overwrite each other.
5. Wire the scheduler and signal handlers. Listen on `127.0.0.1:4173` unless `SSF_NO_LISTEN` is set, and write `running.json`.

### Request pipeline (every `/api/*` call)
1. **Rate limit** per route class and remote address:
   - unlock/setup: 20 per 15 min
   - bulk: 30 per min
   - write: 240 per min
   - read: 1,200 per min
2. **Host/Origin**: must be loopback, so a page elsewhere can neither write nor, by DNS rebinding, read.
3. **CSRF** (non-GET): the `ssf_csrf` cookie must match the `x-csrf-token` header. Requests with no cookies pass, so curl and tests work.
4. **Route lookup**, then the **auth gate**. Local mode is always authorised; passphrase mode needs a live session.
5. Run the handler. Respond with JSON, `no-store` and the security headers. `finally`: `store.flush()`.

### Statement import (`POST /api/import`)
1. The browser reads the file and POSTs `{filename, content, accountName, signHint, dayFirst, allowDuplicates}` as JSON (25 MB limit).
2. Parser cascade: `migrate` (known exporters) → `banks` (Fidelity activity and positions) → `ofx` → `csv`. A positions file becomes holdings, not transactions. Each row is categorised with the built-in rules and given a stable id:
   - OFX: FITID, or the content hash below when the same FITID names different rows, in this file or already stored. A file with several accounts runs steps 2 to 4 once for each and answers with `parts`. The account is found by `ofx` (its last four digits and a short check), then by its last four, then by its rows.
   - Otherwise a content hash of account, date, normalised merchant, amount and occurrence number.
3. Inside `store.mutate`:
   1. Hold back cross-source near-duplicates unless `allowDuplicates` is set.
   2. `addTransactions` per account: new ids are appended; changed rows with a known id are updated in place.
   3. Record the import so it can be undone. The last 5 imports keep their added ids.
4. Return a summary plus the fresh dashboard. `POST /api/import/undo` removes exactly the added ids.

**A backup is a file too.** `Save a full backup` writes the whole state document. Given one, `POST /api/import` adds nothing and answers with what is in it and what is here; `POST /api/backup/restore` then replaces the open books, keeping only the keys and settings this version knows, and keeps what was there as an undo. Backups from before December 2026 held rows as shown rather than as stored, and still load.

User rules, overrides, splits, aliases and hidden flags are **never written into stored rows**. They are applied on read by the memoised `store.transactions` getter, so a new rule changes history retroactively.

### Bank sync

```mermaid
sequenceDiagram
    participant UI as Browser
    participant API as index.js
    participant Ad as simplefin.js
    participant Sec as secrets.js
    participant Bank as SimpleFIN
    participant St as Store

    UI->>API: POST /api/simplefin/claim {setupToken}
    API->>Ad: claimSetupToken
    Ad->>Bank: POST claim URL
    Bank-->>Ad: Access URL (with credentials)
    Ad->>Sec: seal → .data/simplefin-access
    UI->>API: POST /api/simplefin/sync
    API->>API: exclusiveSync (409 if already running)
    API->>Ad: sync (outside the write lock)
    Ad->>Bank: GET /accounts (Basic auth)
    Bank-->>Ad: accounts, transactions, holdings, balances
    Ad-->>API: normalised rows
    API->>St: mutate: applySync: cross-source dedupe,<br/>addTransactions, refresh balances, recordImport
    St-->>API: flush (encrypted)
    API-->>UI: summary + dashboard
```

- **SimpleFIN.** The setup token is a base64 claim URL. The app POSTs to it once and gets an Access URL with credentials embedded, which it seals to disk. A sync GETs `/accounts` with a 7-day overlap since the last sync (730 days on the first sync).
- **Scheduler.** Runs when `settings.autoSync` is on, the vault is unlocked and a provider is configured. There is no UI toggle for `autoSync`; it is set through `POST /api/settings`.

### Dashboard (`GET /api/dashboard`)
1. Return the memo if `mode:revision:today` is unchanged.
2. Otherwise compute in one pass:
   1. effective transactions
   2. recurring detection, shared by later steps
   3. report buckets
   4. alerts and bloat; auto-queue high-confidence bloat
   5. alert bookkeeping
   6. budgets and goals
   7. net worth with FX
   8. upcoming bills, runway, transfer pairs
   9. a once-a-day net-worth snapshot
3. Steps 4, 5 and 9 **mutate the store**, so a GET can dirty state; the `finally` flush persists it.
4. Heavier reports (`/api/reports/*`) are computed on demand and not cached.
5. `POST /api/notifications/poll` rebuilds the dashboard and returns the alerts that are due: notify flag set, not dismissed, cooldown passed.

### Unlock and sessions
- **Setup** creates a 32-byte DEK and wraps it:
  - Passphrase mode: AES-256-GCM under scrypt (N = 32768, r = 8, p = 1) of the passphrase, with an owner slot and a recovery-key slot. The recovery key is shown once.
  - Local mode: a random key in `local.key` (0600).
- **Unlock** tries each member slot, then the recovery slot. A failure sleeps 400 ms and returns 401.
- **Setting a passphrase on a local vault** (`vault.setPassphrase`, reached by `POST /api/auth/passphrase` with no `current`) makes a new DEK, wraps it under scrypt, and mints a recovery key. It writes the new record first, with the old DEK sealed inside it (`previous`), then deletes `local.key` and re-encrypts every file: all books, `backups/`, the SimpleFIN secret. Then `previous` is dropped. Until it is, reads try both keys, and any unlock resumes the move (`finishRekey`), so a crash at any point loses nothing. Before 1.4.0 the DEK was only re-wrapped, so a copy of the folder from before opened everything saved after; `olderCopiesOpen` spots those vaults and the protection panel says so. The route issues a session, because local mode needed none and passphrase mode does. There is no reverse.
- **Sessions** are an in-memory map of random tokens with a 30-minute sliding idle timeout, which the page's own timers (`x-ssf-background`) don't extend. The cookie has no expiry of its own and is `ssf_session`, HttpOnly, SameSite=Strict. A restart re-locks.
- **Lock** clears all sessions and drops the DEK.

### Profiles and demo
- **Profiles** are separate sets of books (`state.json`, `state-<id>.json`) under one vault. Switching flushes the current store and opens the other.
- **Demo mode** (`npm run demo`, port 4174) runs entirely inside `DATA_DIR/demo`: its own vault, its own `demo.json`, its own backups. It auto-initialises a local vault there and reseeds the deterministic dataset once a day.
- The two modes **shared a directory, and therefore a vault**, until 2026-12-05. The demo initialised that vault in local mode without asking, and a later `npm start` adopted it silently — so anyone who tried the demo first was never asked how their own money should be protected. Sample data must not be able to answer that question. A `demo.json` left in the base directory by an earlier version is orphaned: never read, never written, never deleted.

## 1.4 Where data lives

All persistent state lives under `DATA_DIR`: `$SSF_DATA_DIR`, or `<repo>/.data`, or `/data` in Docker, or `~/Library/Application Support/Stupid Simple Financials` (0700) in the Mac app — and one level down, in `DATA_DIR/demo`, when `SSF_MODE=demo` (`store.js:dataDirFor`). The adapters in `ingest/` resolve the same path per call rather than at import, so a test can move it after loading the module.

| File | Contents | Protection |
|---|---|---|
| `vault.json` | KDF params, wrapped DEK, member slots, recovery slot | Plain JSON with no secrets in clear; 0600 |
| `local.key` | Key wrapping the DEK (local mode only) | 0600 |
| `state.json`, `state-<id>.json`, `demo*.json` | The entire state document: settings, accounts, transactions, rules, overrides, budgets, goals, snapshots, metadata, FX rates, alert state, cleanup queue, answers about people and moves between accounts, what isn't a bill, statement checks, files already seen, import history, sync status, revision | AES-256-GCM envelope `{ssf:1, iv, tag, ct, aad:'store'}`; 0600; atomic tmp + rename |
| `backups/<base>-YYYY-MM-DD.json` | First pre-overwrite copy each day; 30 kept | Same ciphertext |
| `*.corrupt-<ts>` (+ `.txt`) | Quarantined damaged store and reason | — |
| `simplefin-access` | SimpleFIN Access URL (contains credentials) | Envelope (`aad:'secret'`) |
| `profiles.json` | Profile list and active id | Plain, 0600, not atomic |

**In memory:**
- the decrypted state document
- the derived-transactions memo (per revision)
- a single dashboard memo
- the sessions map
- rate-limit windows
- the in-flight sync set
- the DEK and current member
- scheduler state (not persisted)

**Browser:**
- `localStorage` holds `ssf-view` and `ssf-notify`.
- Cookies: `ssf_csrf` (readable by JS) and `ssf_session` (HttpOnly).
- Exports are Blob downloads.

**Money:**
- Amounts are stored as 2-dp floats; negative means money out.
- Sums and equality go through integer cents (`money.js`).
- Transaction ids are the first 64 bits of a SHA-256, in hex. They were 32-bit FNV-1a until December 2026; a row stored under one keeps it, and `keepKnownIds` matches the same row to it when it arrives again.

**Configuration:** env vars, all optional:
- Server: `PORT`, `SSF_HOST`, `SSF_MODE`, `SSF_DATA_DIR`, `SSF_LOCK_MINUTES`, `SSF_SYNC_MINUTES`, `SSF_NOTIFY_MINUTES`, `SSF_DOWNLOADS_DIR`, `SSF_NO_LISTEN`
- Vault: `SSF_PASSPHRASE`, `SSF_NO_PASSPHRASE`
- Logging: `SSF_QUIET`, `SSF_LOG_LEVEL`, `SSF_LOG_FORMAT`
- SimpleFIN: `SIMPLEFIN_ACCESS_URL`, `SIMPLEFIN_TIMEOUT_MS`

User settings live in the state document (defaults in `analysis/report.js`).

## 1.5 Key decisions

| Decision | Reasoning (from code comments / README) |
|---|---|
| Zero runtime dependencies, Node built-ins only, no build step | "The best security feature this codebase has", especially for crypto. Enforced by a CI job. |
| Bind to loopback by default | In local mode the process serves all your finances with no authentication. |
| One JSON document per profile, not a database | Inspectable format. Simple batched atomic writes, a serialised mutation queue, and a revision counter for cache invalidation. |
| Envelope encryption with a wrapped DEK | A passphrase change rewrites one small file. Multiple wraps give household sharing and a recovery key without sharing a secret. |
| Sessions in memory | A restart re-locks the app. |
| Network calls outside the write lock; single-flight 409 | A slow bank API never blocks other writes, and two syncs can't interleave. |
| Content-addressed transaction ids | Re-importing overlapping statements is idempotent; genuine double charges stay distinct. |
| Rules and overrides applied on read | Corrections are retroactive and stored rows are never rewritten. |
| Built-in rule changes re-read stored rows once, by version | Categories and merchant names are fixed when a row arrives, so a change to the built-in rules (refunds netting against spending, brokerage dividends staying invested, towns dropped from merchants) would otherwise reach only new imports. `Store.migrateRules` brings older rows up to date once, keyed on `rulesVersion`; hand-made categories and names are left alone, and ids never change. |
| Refunds net against their category | A refund counted as income made a month look both richer and more spent. A credit in a spending category subtracts from it; a category or month never goes below zero. |
| Regex rules plus "learned" rules made visible | Categorisation stays boring and inspectable; there is no hidden model. |
| Hold back cross-source duplicates, never drop silently | The user decides; syncs compare only across sources. |
| Exclude foreign-currency rows from spend totals | "A smaller, correct total beats a larger wrong one." |
| Quarantine, never delete, damaged data; daily backups | Recoverability over tidiness. |
| Ask once, about what a bank file can't say | Whether a Venmo was dinner or your own money is not in the data. Guessing would make the month wrong without saying so; one answer per person settles it, and the total left out is on the card meanwhile. |
| SimpleFIN is the only connection | Plaid needed developer keys, tokens made outside the app and approval per bank. Market watch sent your tickers to a third party. Both went in December 2026: neither was used, and without them the app talks to two places at most. |
| Six settings | Everything else has a default that works, and a control nobody changes is one more thing to read. Values chosen before the controls went still apply. |
| Never cancel subscriptions | The app queues them and verifies afterwards; the user acts. |
| `style-src 'unsafe-inline'` in CSP | A deliberate trade-off for ~70 inline style attributes. |
| The portfolio's palette and type, self-hosted | A default-looking page (system font, bright blue, grey tiles, drop shadows) read as generic. The design values are copied from the portfolio and Useful Apps rather than invented, and the fonts ship in the repo so no request leaves the machine to draw a letter. |
| Mac app as a native window around the same server, not Electron | No dependencies stays true, the bundle is small, and there is one code path for the page: the app and `npm start` can't drift. The cost: Node has to be installed. |

## 1.6 Known limits

**Sync correctness**
- **Credentials are global, data is per profile.** The SimpleFIN connection is shared across profiles, so syncing in a second profile pulls the same bank data into it.

**Security**
- **In Docker** (`SSF_HOST=0.0.0.0`), publish the port to 127.0.0.1 only. The `Host` check stops a browser on another machine, not a program that sends whatever `Host` it likes.
- **Sessions aren't bound to a household member.** "Who am I" is whoever unlocked last. Roles aren't enforced, and `POST /api/auth/lock` is open to any local caller.
- **A change that finishes after a lock is dropped**, not saved. In practice that is a sync, which fetches the same week again next time.

**Durability and scale**
- Every flush re-serialises and re-encrypts the whole state synchronously, blocking the event loop.
- The one-server-per-folder check goes by a local address, so two containers sharing one volume don't see each other, and two started in the same instant could both pass.
- Backups are daily, so a restore can lose up to a day of changes.
- The dashboard is recomputed on every revision, and almost every POST returns it. Reports and `/api/transactions` are uncached linear scans.

**Feature gaps**
- FX is half-wired: `convertTransactions` is never called and only net-worth balances are converted.
- No opening balances for imported statements.
- No multi-device sync.
- Investment return is against cost basis only.
- No UI toggle for `autoSync`.
- Scheduler state isn't persisted, so a restart triggers an immediate sync.
- Server time zone decides "today" (UTC in the Alpine image).
- Losing both the passphrase and the recovery key loses the data.

## 1.7 Build, test, deploy
- `npm start` (127.0.0.1:4173), `npm run demo` (4174), `npm test` (`node --test`, 638 tests), `npm run ci` (tests + the docs check + the zero-deps assertion).
- Setting it up and using it: [INSTRUCTIONS.md](INSTRUCTIONS.md). What's in which file: [FILE-STRUCTURE.md](FILE-STRUCTURE.md).
- **Docker:** `node:24-alpine`, non-root `ssf` user, `/data` volume, `SSF_HOST=0.0.0.0`, healthcheck on `/api/health`. Recommended run: `-p 127.0.0.1:4173:4173`. No TLS or reverse-proxy setup.
- **CI** (GitHub Actions, push and PR) has four jobs:
  - tests on Node 20, 22 and 24
  - assert no dependencies
  - assert the docs still match the repo (`scripts/check-docs.mjs`)
  - `npm audit`

  There is no lint, coverage or image build.

