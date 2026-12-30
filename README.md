# Stupid Simple Financials

A Mac app (and a local web app) that reads your bank and card activity and
tells you, in plain English, where the money went, what changed, and what's
worth a look — then nudges you when spending outruns what your living expenses
leave room for.

![The Overview on made-up data for Chase checking and a Citi card: "Good morning. You have $838 left for extras in December, with 4 days to go, counting today", then $209 a day safe to spend, $1,170 spent of the $2,008 there is for extras this month, and a short list worth a look](docs/images/overview.png)

No sign-up, no cloud, no ads, free. Your data stays on your computer, encrypted
([privacy](docs/PRIVACY.md)).

**On a Mac:** [download the latest version](https://github.com/amalmehta/StupidSimpleFinancials/releases/latest),
open it, and drag it to Applications. Nothing else to install.
[Step by step](docs/INSTALL.md), including what to do when macOS asks if you
trust it.

**Anywhere else,** or to try it from the code, all you need is Node 20 or newer:

```bash
npm run demo
```

Opens on <http://localhost:4174> with two years of realistic generated data so
you can see every feature working before pointing it at anything real.

```bash
npm start   # your own data, http://localhost:4173
npm test    # 640 tests across the parsers, analysis engines, HTTP API, sync adapters and the vault
```

![The Reports tab: seven months of income against spending, $21,390 kept, and spending by day of the week](docs/images/reports.png)

## Docs

- **[Install it on a Mac](docs/INSTALL.md)** — download, first run, updating, removing. Start here.
- **[Privacy](docs/PRIVACY.md)** — what it keeps, and the three things that ever leave your computer.
- **[Instructions](docs/INSTRUCTIONS.md)** — use it, and run it from the code.
- **[What it tells you](docs/WHAT-IT-TELLS-YOU.md)** — every report and every flag, and the reasoning behind each one.
- **[Connecting accounts](docs/CONNECTING-ACCOUNTS.md)** — statement files, SimpleFIN, and why neither can move money.
- **[Running it safely](docs/SECURITY.md)** — encryption at rest, the network surface, sharing a set of books with someone.
- **[Limits worth knowing](docs/LIMITS.md)** — what it doesn't do, and where the things it does do stop being reliable.
- **[File structure](docs/FILE-STRUCTURE.md)** — what's in which file.
- **[System design](docs/SYSTEM-DESIGN.md)** — architecture, data, decisions.
- **[Releasing](docs/RELEASING.md)** — build, sign and publish a version.

## What it does

- **Reads your activity, read-only.** CSV, OFX or QFX from your bank, or a
  SimpleFIN sync. Fidelity and Citi files are read as they actually
  arrive. Mint, YNAB, Monarch and Copilot exports keep their
  categories, notes and tags. It can offer new bank files from your Downloads
  folder, if you ask it to. Nothing in any of these routes can move money.
- **Says what's safe to spend.** One number, from what you earn, what your
  fixed costs take, and what the month has already spent. And whether what's in
  the bank lasts until payday.
- **Can be checked.** Type the total from a bank statement and it says whether
  the app agrees, and which charge explains it if not.
- **Asks once.** Venmo, Zelle and Cash App payments don't say what they were
  for, so it asks about each person one time and remembers. The same for money
  that may be yours moving between two accounts.
- **Flags what changed.** Each flag states what fired it, carries its evidence,
  and where there's something to do, the arithmetic for doing it.
- **Finds subscription bloat.** Unused memberships, converted trials, price
  rises, duplicate services — then checks whether a cancellation actually took.
- **Finds the leaks.** Coffee runs, short rides, small online orders, what
  delivery costs over picking up, and anything you ask it to watch — sized to a
  year, with what trimming a third is worth, in one total that counts each
  dollar once.
- **Budgets in envelopes.** Rollover in both directions, pacing based on how a
  category actually behaves, and a first budget from your own median spending.
- **Tracks net worth and holdings.** Including assets with no feed, with debt
  payoff projected from repayment actually observed rather than promised.
- **Tells you when you aren't looking.** A notification from this computer,
  checked every hour while the app is open.
- **Keeps the data on your machine, encrypted at rest.** A passphrase or a key
  file beside it. No account anywhere, and no sign-up.

## Layout

```
server/
  index.js              starts the server; every request passes its checks here
  context.js            the vault, the open books, errors and undo, shared by the routes
  session.js            who is asking: sessions, cookies, allowed origins
  background.js         what happens without a click: syncing and notifying
  crypto.js             AES-256-GCM envelopes and scrypt, from node:crypto only
  http-security.js      CSP and friends, CSRF double-submit, rate limiting
  money.js              exact arithmetic in integer cents
  logger.js             structured logging with credential scrubbing
  scheduler.js          background syncing
  notify.js             a notification from this computer when the page is closed
  vault.js              the data key: wrapped by a passphrase or a local key file
  secrets.js            the encrypted SimpleFIN credential file
  store.js              atomic local JSON store (./.data)
  profiles.js           separate sets of books sharing one vault
  currency.js           dated exchange rates; conversion, or an honest refusal
  dashboard.js          composes the payload; decides what's due to notify
  util.js               dates, money, merchant-name normalization
  ingest/
    csv.js              tolerant CSV/TSV parser + column and sign inference
    ofx.js              OFX/QFX parser
    dedupe.js           cross-source duplicate detection
    which.js            which account a file is from, when its name does not say
    simplefin.js        SimpleFIN sync: claim, fetch, map, holdings
    downloads.js        finds bank files waiting in your Downloads folder
    demo.js             deterministic 2-year sample dataset
    migrate.js          importers for Mint, YNAB, Monarch and Copilot exports
    banks.js            Fidelity activity and positions files, read the way
                        they actually arrive
  analysis/
    categorize.js       merchant → category and service-group rules
    recurring.js        recurring-charge and price-step detection
    usage.js            membership-usage links and cancellation routes
    card-payments.js    when each card is next paid, and about how much
    bloat.js            waste detection, cleanup queue, cancellation verification
    report.js           monthly buckets, trends, affordability math
    alerts.js           the flag rules
    budget.js           envelopes, rollover, goals
    networth.js         assets, debts, snapshots, payoff projection
    insights.js         cash flow, comparisons, forecasting, year review
    transfers.js        pairing money moved between your own accounts
    learn.js            turns your corrections into rules you can see
    portfolio.js        holdings combined across accounts, return against cost
    told.js             your rules and answers in words, for Settings to list
    join.js             two accounts that are one: joining them, and back
    checks.js           a check for the same amount each month: a bill, and which
    home.js             a move, or a mortgage passed on: what your home costs now
    people.js           who a Venmo, Zelle or Cash App payment went to, and your answer
    adds-up.js          holds the rows against the bank's own running balance
    statement-check.js  compares what is here with a statement's total
    coach.js            rolling-window spending runs, and what to do per flag
    leakage.js          habits, delivery premium, your watch list, one leak total
  routes/
    auth.js             first run, unlocking, locking, the passphrase
    transactions.js     the list, categories, notes, rules, people, undo
    imports.js          adding files, undoing an import, saving and loading a backup
    simplefin.js        connecting, syncing and disconnecting SimpleFIN
    accounts.js         accounts, statement checks, holdings, currencies, separate books
    planning.js         budgets, goals, what to cancel, alerts, not a bill
    reports.js          the Reports screen's figures
    settings.js         the dashboard, settings, notifications, starting over
public/                 the UI — markup, app.js and a module per screen in js/, one stylesheet, the icon and fonts, no framework
mac/                    the Mac app: a native window that runs the same server and page (build-app.sh builds it)
test/engine.test.js     122 engine and parser tests
test/api.test.js        59 HTTP-level tests (routing, validation, concurrency)
test/security.test.js   45 tests: encryption, auth, CSRF, headers, throttling,
                        backups, corruption recovery, export, shutdown,
                        setting a passphrase on a vault that had none
test/product.test.js    93 tests: budgets, goals, net worth, forecasting, transfers
test/simplefin.test.js  53 adapter tests, incl. an end-to-end sync against a stub Bridge
test/competing.test.js  39 tests: migration, household, profiles, currency,
                        learned categorization, portfolio
test/coach.test.js      27 tests: run detection, bill exclusion, the coaching copy
test/leakage.test.js    25 tests: habits, delivery, the watch list, count-once, judgements
test/notify.test.js     28 tests: delivery, quiet hours, escaping, owed-on-failure
test/banks.test.js      46 tests: Fidelity, Citi, Chase, BofA, Wells Fargo, Amex,
                        Discover, Capital One, Apple Card and US Bank exports
test/overview.test.js   13 tests: each fact said once — no double-counted purchase,
                        no overlap with a cancelled service, flags Cleanup covers
test/browser.test.js     26 tests in a real Chrome: unlock, import through the file
                        picker, search, a category change, the budget, phone width
test/answers.test.js    23 tests: people, moves, not a bill, renaming, statement
                        checks, Downloads, loading a backup
test/screens.test.js    41 tests in a real Chrome of what you add, answer and change
test/chrome.js          starts the app and a headless Chrome for the two above
scripts/check-docs.mjs  asserts this tree and the counts above still match the repo
```

One line per file, with what each one is for, is in
[docs/FILE-STRUCTURE.md](docs/FILE-STRUCTURE.md).

## License

MIT — see [LICENSE](LICENSE).
