# File structure

What's where. One line per file or folder that matters.

About 14,200 lines of server, 10,300 of tests and 7,000 of front end — no build
step, no bundler, no runtime dependencies. If a file isn't listed here, it
isn't in the repo.

```
StupidSimpleFinancials/
├── server/          the Node process: API, store, crypto, ingest, analysis
├── public/          the front end, served as-is
├── mac/             the Mac app: a native window that runs the same server and page
├── test/            node --test suites, 647 tests
├── scripts/         the one build-time check that is not a test
├── docs/            the instructions, the reference docs, the system design, screenshots
├── Dockerfile       single-stage image, non-root, /data volume
├── package.json     scripts and engines — the dependencies list is empty on purpose
└── README.md        what the app is, two screenshots, the source tree, and links
```

---

## Root

| Path | What it is |
| --- | --- |
| [`README.md`](../README.md) | What the app is, two screenshots, a summary of what it does, a one-line-per-module source tree, and the links into `docs/` |
| [`package.json`](../package.json) | `start`, `demo`, `test`, `ci` scripts; Node ≥ 20; **no dependencies** — CI fails the build if one appears |
| [`package-lock.json`](../package-lock.json) | 15 lines, because there is nothing to lock |
| [`Dockerfile`](../Dockerfile) | `node:24-alpine`, non-root `ssf` user, `/data` volume, healthcheck on `/api/health` |
| [`LICENSE`](../LICENSE) | MIT |
| [`.gitignore`](../.gitignore) | `.data/`, `node_modules/`, and every `*.csv`/`*.ofx`/`*.qfx` so real statements can't be committed by accident |
| `.github/ISSUE_TEMPLATE/` | The form for reporting a problem, which asks people to leave out their real figures |
| `.github/workflows/ci.yml` | Four jobs: tests on Node 20/22/24, assert zero dependencies, assert the docs match the repo, `npm audit` |
| `.data/` | Created at runtime, never committed — the encrypted store, vault, backups and provider credentials |

## `docs/`

| Path | What it is |
| --- | --- |
| [`INSTRUCTIONS.md`](INSTRUCTIONS.md) | Set it up, run it, use it — each step checked by following it |
| [`INSTALL.md`](INSTALL.md) | For anyone with a Mac: download, first run, updating, backing up, uninstalling |
| [`PRIVACY.md`](PRIVACY.md) | What the app keeps, what it ever sends and to whom |
| [`RELEASING.md`](RELEASING.md) | Signing with Apple, building and publishing a version |
| [`WHAT-IT-TELLS-YOU.md`](WHAT-IT-TELLS-YOU.md) | Every report and every flag, the budget model, cleanup, notifications, and the reasoning behind each |
| [`CONNECTING-ACCOUNTS.md`](CONNECTING-ACCOUNTS.md) | Statement files, migrating from another app, SimpleFIN, Downloads, checking a statement, and why no route can move money |
| [`SECURITY.md`](SECURITY.md) | How the data is protected, what survives things going wrong, the network surface, and sharing a set of books |
| [`LIMITS.md`](LIMITS.md) | What the app does not do, and where the things it does do stop being reliable |
| [`SYSTEM-DESIGN.md`](SYSTEM-DESIGN.md) | Architecture diagram, component jobs, main flows, where data lives, key decisions, known limits |
| [`FILE-STRUCTURE.md`](FILE-STRUCTURE.md) | This file |
| `images/` | Screenshots used by the README and the instructions, captured in Chrome on made-up Chase, Citi and Fidelity data |

## `scripts/`

| File | What it does |
| --- | --- |
| [`check-docs.mjs`](../scripts/check-docs.mjs) | Asserts the README's file tree lists every source file exactly once and that every test count in the docs matches the tests there are. Run by `npm run check:docs` and by CI |

## `server/` — the process

### Core

| File | Lines | What it does |
| --- | --- | --- |
| [`index.js`](../server/index.js) | 258 | Starts and stops the server. Static files, and the checks every request passes: rate limit → CSRF → Host/Origin → route → auth gate |
| [`context.js`](../server/context.js) | 144 | What every route works on: the vault, the open books, the errors a route may throw, reading a request, undo |
| [`session.js`](../server/session.js) | 118 | Who is asking: sessions, their cookies, which origins may write |
| [`background.js`](../server/background.js) | 127 | What happens without a click: syncing on a schedule, and the hourly notification check |
| [`store.js`](../server/store.js) | 1372 | The local JSON store. Batched atomic writes, a serialised mutation queue, a revision counter, daily backups and quarantine for damaged files |
| [`dashboard.js`](../server/dashboard.js) | 311 | Turns a store into the one payload the UI renders, memoised on the store revision, and decides which alerts are due to be pushed |
| [`vault.js`](../server/vault.js) | 421 | Key management. One data-encryption key wrapped by a passphrase (scrypt) or a local key file, with member slots and a recovery slot. Re-wrapping is how a passphrase is changed or shared without touching the store; adding the first one makes a new key and re-encrypts everything |
| [`crypto.js`](../server/crypto.js) | 121 | AES-256-GCM envelopes and scrypt derivation, Node's own `crypto` only |
| [`secrets.js`](../server/secrets.js) | 56 | Writes provider credentials under the same key, envelope and permissions as the store |
| [`http-security.js`](../server/http-security.js) | 129 | Response headers, CSRF tokens and rate limiting |
| [`profiles.js`](../server/profiles.js) | 99 | Separate sets of books — personal and business — sharing one vault |
| [`scheduler.js`](../server/scheduler.js) | 101 | The 5-minute tick that syncs configured providers in the background |
| [`notify.js`](../server/notify.js) | 237 | One notification from this computer when the page is closed: when, what it says, and never through a shell |
| [`currency.js`](../server/currency.js) | 157 | FX conversion and rate fetching. The only outbound call the app makes on its own |
| [`money.js`](../server/money.js) | 55 | Sums and comparisons through integer cents, so a thousand floats don't drift |
| [`util.js`](../server/util.js) | 410 | Dates, rounding, merchant normalisation, stable content-addressed ids, a seeded PRNG |
| [`logger.js`](../server/logger.js) | 43 | Levelled, machine-readable logging with a request id |

### `server/ingest/` — getting money in

| File | Lines | What it does |
| --- | --- | --- |
| [`csv.js`](../server/ingest/csv.js) | 471 | CSV import. Sniffs the delimiter and the bank by layout, maps headers by synonym (or by content when there is no header), infers which sign means "money out", and reports what it decided |
| [`ofx.js`](../server/ingest/ofx.js) | 219 | OFX/QFX import: each account in the file, with its bank, kind, balance and rows. Read with tolerant regexes because the format is SGML-ish with unclosed tags |
| [`migrate.js`](../server/ingest/migrate.js) | 293 | Mint, YNAB, Monarch and Copilot exports — keeps the categories, notes and tags a generic CSV import would throw away |
| [`banks.js`](../server/ingest/banks.js) | 276 | Fidelity's activity file (merchant from *Action*, accounts split out, trades and dividends kept out of spending and income) and its positions file (holdings, not transactions) |
| [`dedupe.js`](../server/ingest/dedupe.js) | 87 | Holds back the same transaction arriving from a *different* source, rather than silently doubling it |
| [`which.js`](../server/ingest/which.js) | 97 | Which account a file belongs to when its name doesn't say, from the rows it repeats or lacks; otherwise the page asks |
| [`simplefin.js`](../server/ingest/simplefin.js) | 449 | SimpleFIN Bridge adapter: claim a Setup Token, sync read-only. No credentials ever reach this machine |
| [`downloads.js`](../server/ingest/downloads.js) | 91 | Bank files waiting in your Downloads folder: looked for only when turned on, and only offered |
| [`demo.js`](../server/ingest/demo.js) | 201 | The deterministic demo dataset — one of every thing the alert engine is meant to catch |

### `server/analysis/` — pure functions over transactions

| File | Lines | What it does |
| --- | --- | --- |
| [`categorize.js`](../server/analysis/categorize.js) | 613 | Rule-based categorisation. Deliberately boring and readable: you can see exactly why a charge landed where it did |
| [`learn.js`](../server/analysis/learn.js) | 203 | Turns repeated manual corrections into proposed rules, so fixing the same merchant twelve times teaches it something |
| [`report.js`](../server/analysis/report.js) | 667 | Monthly buckets, trends, and the affordability arithmetic behind the single "safe to spend" number |
| [`budget.js`](../server/analysis/budget.js) | 272 | Per-category budgets with rollover and goals |
| [`recurring.js`](../server/analysis/recurring.js) | 529 | Recurring-charge detection. Allows one price step — which is exactly what a price rise and a converted trial look like |
| [`card-payments.js`](../server/analysis/card-payments.js) | 179 | When the next payment to each card leaves the bank, and about how much, from past payments and what was bought; and the transfers you make regularly |
| [`bloat.js`](../server/analysis/bloat.js) | 685 | Recurring money that has stopped buying anything, the cancellation queue, the later check that a cancellation actually took, and your own "I don't use this" answers |
| [`usage.js`](../server/analysis/usage.js) | 151 | The registries that make "unused subscription" a fact: a membership fee with no spending behind it |
| [`alerts.js`](../server/analysis/alerts.js) | 487 | The flag engine. Every rule answers a question a person would ask, and every alert carries its evidence |
| [`coach.js`](../server/analysis/coach.js) | 480 | A spending run caught while it can still be changed, plus the arithmetic for changing it |
| [`leakage.js`](../server/analysis/leakage.js) | 333 | Money that leaves a little at a time: habits, what delivery costs over picking up, the watch list you choose, and one total that counts each transaction once |
| [`insights.js`](../server/analysis/insights.js) | 591 | Year-level and merchant-level reports, and forward-looking ones |
| [`transfers.js`](../server/analysis/transfers.js) | 227 | Pairs the two halves of a transfer between your own accounts, so moving money isn't counted as spending, and finds the vaguely worded ones to ask about |
| [`told.js`](../server/analysis/told.js) | 55 | Every rule and answer you've given, in words, for *What you've told it* in Settings |
| [`join.js`](../server/analysis/join.js) | 154 | Two accounts that are really one: which could be, moving the rows with your categories and notes, and taking it back |
| [`checks.js`](../server/analysis/checks.js) | 94 | A check for the same amount each month: named for it, counted as a bill (Housing when rent-sized) until you say what it's for |
| [`home.js`](../server/analysis/home.js) | 104 | A move, or a mortgage passed to another company: who you pay now, how much, and the months before as they would be at the new place |
| [`people.js`](../server/analysis/people.js) | 176 | Who a Venmo, Zelle or Cash App payment went to, your answer for them, and who is still to ask about |
| [`adds-up.js`](../server/analysis/adds-up.js) | 200 | Whether the rows move the bank's own balance the way its files say, and where they don't |
| [`statement-check.js`](../server/analysis/statement-check.js) | 58 | Compares what is here with a statement's total and says what explains the difference |
| [`networth.js`](../server/analysis/networth.js) | 366 | Everything you own minus everything you owe, including manually tracked assets, over time |
| [`portfolio.js`](../server/analysis/portfolio.js) | 258 | Holdings combined across accounts, unrealised gain against cost basis, allocation |

### `server/routes/` — one file per part of the app

Each exports its routes as `'METHOD /path': handler`; `index.js` puts them in one table.

| File | Lines | What it does |
| --- | --- | --- |
| [`auth.js`](../server/routes/auth.js) | 99 | First run, unlocking, locking, changing the passphrase |
| [`transactions.js`](../server/routes/transactions.js) | 372 | The list and everything you can change about a row: category, name, note, whether it counts, the person it went to. And undo |
| [`imports.js`](../server/routes/imports.js) | 467 | Adding a file, dropped or found in Downloads; undoing an import; saving a copy and loading a backup |
| [`simplefin.js`](../server/routes/simplefin.js) | 88 | Connecting, syncing, disconnecting |
| [`accounts.js`](../server/routes/accounts.js) | 209 | Accounts, statement checks, holdings, other currencies, separate books, who can open them |
| [`planning.js`](../server/routes/planning.js) | 148 | Budgets, goals, what to cancel, dismissing an alert, not a bill |
| [`reports.js`](../server/routes/reports.js) | 35 | The Reports screen's figures, worked out when it is opened |
| [`settings.js`](../server/routes/settings.js) | 94 | The dashboard payload, settings, notifications, starting over |

## `public/` — the front end

| File | Lines | What it is |
| --- | --- | --- |
| [`index.html`](../public/index.html) | 388 | The whole markup: eight views, the first-run gate, the settings and data dialogs, the command palette |
| [`app.js`](../public/app.js) | 184 | Starts the app: imports every module, opens the lock screen or the last screen, sets the polls. Vanilla ES modules, no framework and no build |
| [`js/base.js`](../public/js/base.js) | 94 | Formatting, the shared state and the helpers every screen uses. Imports nothing but `views.js`, so it is ready before any other module runs; the few values other modules change go through its setters |
| [`js/load.js`](../public/js/load.js) | 117 | Talking to the server: the dashboard, the lists behind it, and keeping a redraw from losing your scroll, focus or open sections |
| [`js/gate.js`](../public/js/gate.js) | 164 | The lock screen: first run, the passphrase, the recovery key; and how the data is protected |
| [`js/overview.js`](../public/js/overview.js) | 813 | The Overview's cards: the big figures, Worth a look, where it went, coming up, ways to save, the trend. And the Bills list |
| [`js/asks.js`](../public/js/asks.js) | 253 | What the app asks on the Overview: a file found in Downloads, whether you moved some money yourself, and whether money sent to someone was spending |
| [`js/save.js`](../public/js/save.js) | 322 | The Ways to save screen: what to cancel, habits, the watch list |
| [`js/icons.js`](../public/js/icons.js) | 39 | A small line drawing for each category |
| [`js/render.js`](../public/js/render.js) | 273 | Recent activity, and the redraw after every refresh. Only the screen in view is drawn; the Overview catches up when it is opened |
| [`js/settings.js`](../public/js/settings.js) | 181 | The Settings dialog |
| [`js/accounts.js`](../public/js/accounts.js) | 698 | Accounts & data: the account list, checking a statement, importing files, loading a backup, undoing an import, syncing |
| [`js/notifications.js`](../public/js/notifications.js) | 263 | Notifications, toasts, the in-app ask() dialog, and switching screens |
| [`js/budget.js`](../public/js/budget.js) | 334 | The Budget screen and goals |
| [`js/networth.js`](../public/js/networth.js) | 273 | The Net worth screen |
| [`js/browser.js`](../public/js/browser.js) | 457 | The Transactions screen: filters, paging, a category in place, the box that renames a shop or adds a note, bulk changes |
| [`js/reports.js`](../public/js/reports.js) | 664 | Reports, Investments, sharing and separate books |
| [`js/palette.js`](../public/js/palette.js) | 238 | Light and dark, Search and keyboard shortcuts |
| [`views.js`](../public/views.js) | 84 | The eight tabs and the `#links` that open them (`#overview`, `#net-worth`), apart from the rest so the tests can import it |
| [`styles.css`](../public/styles.css) | 1248 | One stylesheet: the colours, type and controls. CSS custom properties drive light and dark |
| [`icon.svg`](../public/icon.svg) | 15 | The app's icon (a receipt with its total), used as the favicon, in the header and as the touch icon |
| `fonts/` | — | Inter and Newsreader (latin, woff2) with their SIL OFL licences, so the page draws its type without a font host |
| [`manifest.webmanifest`](../public/manifest.webmanifest) | 12 | Installable-web-app metadata |

## `mac/` — the Mac app

| File | Lines | What it is |
| --- | --- | --- |
| [`main.swift`](../mac/Sources/StupidSimpleFinancials/main.swift) | 642 | The app: starts the server, the window, menus and shortcuts, save and open panels, native confirm and prompt, Mac notifications |
| [`build-app.sh`](../mac/build-app.sh) | 113 | Builds the universal app into `mac/build/`, with its own Node, `server/` and `public/`; `--install` copies it to Applications, `--dmg` makes the download, signed and notarized if you have the certificate |
| [`node.entitlements`](../mac/node.entitlements) | 8 | The two permissions Node needs to run under Apple's hardened runtime |
| [`Package.swift`](../mac/Package.swift) | 10 | Swift Package Manager target, macOS 13+ |
| [`Info.plist`](../mac/Info.plist) | 58 | Bundle name, id, icon, finance category, local networking only |
| [`AppIcon.svg`](../mac/AppIcon.svg) | 17 | The icon on the macOS grid; `build-app.sh` renders it to `.icns` |

## `test/` — 647 tests, `node --test`

Every suite runs offline against a temporary data directory; nothing touches
`.data/` or the network.

| File | Lines | What it covers |
| --- | --- | --- |
| [`engine.test.js`](../test/engine.test.js) | 1677 | Parsers, categorisation, recurring detection, the report arithmetic |
| [`api.test.js`](../test/api.test.js) | 783 | Routing, validation, status codes, the cross-origin guard, persistence, concurrency |
| [`security.test.js`](../test/security.test.js) | 985 | One test per critical finding: silent corruption loss, no auth, plaintext at rest, plaintext credentials, no backups, writes lost on exit |
| [`notify.test.js`](../test/notify.test.js) | 412 | Flags marked sent when delivery failed, 4am pop-ups, forged notification bodies |
| [`simplefin.test.js`](../test/simplefin.test.js) | 1081 | The whole SimpleFIN protocol surface against an injected `fetch` |
| [`product.test.js`](../test/product.test.js) | 1333 | Envelopes, goals, net worth, debt payoff, cash flow, forecasting, transfer pairing |
| [`competing.test.js`](../test/competing.test.js) | 538 | Migration, household sharing, profiles, currency conversion, learned categorisation, investment performance |
| [`coach.test.js`](../test/coach.test.js) | 375 | That a detected run arrives while it can still be changed, with something to do about it |
| [`leakage.test.js`](../test/leakage.test.js) | 355 | Habits, delivery, the watch list, that nothing is counted twice, and the "I don't use this" round trip |
| [`banks.test.js`](../test/banks.test.js) | 886 | Fidelity, Citi, Chase, Bank of America, Wells Fargo, Amex, Discover, Capital One, Apple Card and US Bank exports, parsed and imported end to end |
| [`overview.test.js`](../test/overview.test.js) | 218 | That the Overview says each thing once: a flagged purchase left out of its category's spike, cancelled services out of overlaps, big new commitments raised, flags Cleanup already covers folded into it |
| [`answers.test.js`](../test/answers.test.js) | 475 | What you tell the app: people, your own money moving, not a bill, renaming, statement checks, Downloads, and a backup that loads back whole |
| [`screens.test.js`](../test/screens.test.js) | 853 | What you add, answer and change, clicked and typed in a real Chrome |
| [`chrome.js`](../test/chrome.js) | 177 | Starts the app and a headless Chrome for the two browser suites, with the helpers they share |
| [`browser.test.js`](../test/browser.test.js) | 637 | The app as someone uses it, in a real headless Chrome over the DevTools protocol with no dependency: first run, importing two downloads through the file picker, every screen drawing, search, a category change, creating the budget, Settings saved unchanged, no screen wider than a phone, no page errors. Skipped where there is no Chrome |
