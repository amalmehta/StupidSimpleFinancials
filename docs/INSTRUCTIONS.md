# Instructions

Set it up, run it, use it. Everything below was run against this repo on
2026-12-05 (Node 24.13.0, macOS); the two places that weren't are marked.

For what the app *tells* you and why,
[WHAT-IT-TELLS-YOU.md](WHAT-IT-TELLS-YOU.md). For the ways of getting money in,
[CONNECTING-ACCOUNTS.md](CONNECTING-ACCOUNTS.md). For how it works inside,
[SYSTEM-DESIGN.md](SYSTEM-DESIGN.md). For what's in which file,
[FILE-STRUCTURE.md](FILE-STRUCTURE.md).

---

## What you need

To use it on a Mac, just the download: [Install it on a Mac](INSTALL.md).

To run it from the code, Node 20 or newer. That is the whole list.

```bash
node --version
```

There is no `npm install` step, no build step and no database. The app has
**zero runtime dependencies** — `package.json` lists none, and a CI job fails
the build if one ever appears. `npm install` works but does nothing.

---

## On a Mac: the app

```bash
./mac/build-app.sh --install
```

builds **Stupid Simple Financials.app** and copies it to Applications
(`--dmg` makes the disk image to share instead; with no option it stays in
`mac/build/`). Building needs the Xcode command line tools, and the first time
downloads Node from nodejs.org (about 110 MB, checked against its published
checksum). Running it needs nothing: the app carries its own Node and its own
copy of `server/` and `public/`. Rebuild after changing either. To publish a
version, [Releasing](RELEASING.md).

- **Your data** lives in `~/Library/Application Support/Stupid Simple
  Financials` (**Show My Data in Finder** in the app menu). That is apart from
  `npm start`, which uses `.data/` in the repo: the two are separate sets of
  books. `SSF_DATA_DIR` points either one somewhere else.
- **The server** runs inside the app, on 127.0.0.1 and a port picked at
  launch, and stops when you quit. Its log is in
  `~/Library/Logs/Stupid Simple Financials/server.log`.
- **Slow to open?** On a busy Mac it can take half a minute. After ten seconds
  it says so, and after a minute it offers to start again; it opens by itself
  when it's ready.
- **Menus**: ⌘1–⌘8 for the sidebar's screens, in its order (Investments, ⌘7,
  once you have some); ⌘O to add a download from your bank; ⌘, for Settings;
  ⇧⌘S to save a spreadsheet; ⌘F or ⌘K to search; ⌘+ and ⌘− to zoom.
- **Bank files from Finder**: drop a CSV, OFX or QFX on the window or the
  Dock icon, or right-click it → Open With → Stupid Simple Financials. The
  app is never made the default for CSV files.
- **The Dock icon** shows how many things are worth a look, the way Mail
  shows unread mail. It clears when you deal with them, when you lock the
  app, and never counts sample data.
- **Saving** a spreadsheet or backup asks where, with a Mac save panel.
  **Settings → As a notification, too → Turn on** asks macOS once, then alerts
  arrive as Mac notifications.
- **Help** has the instructions, the privacy page, the latest version and a
  place to report a problem. The app doesn't check for updates by itself.
- **Only one copy at a time** can use a data folder; a second says so instead
  of overwriting the first one's changes.

---

## 1. See it working first

```bash
npm run demo
```

Open <http://localhost:4174>. Two years of generated activity, with every
feature live — flags, subscription bloat, trends, recurring charges.

![The Overview: a greeting and how the month is going in one line, then what's safe to spend a day, and a short list of things worth a look](images/overview.png)

The demo data is deterministic and reseeds once a day, so the same numbers come
back. Stop the server with `Ctrl-C`.

The same sample data is a click away in the app itself: on an empty Overview,
**Look around with sample data first → Show me** opens it as a separate set of
books called "Sample data", with a banner on every page saying it is made up
and a **Back to my own** button. Your own books are not touched.

Demo mode keeps everything in `.data/demo/` — its own store and its own vault.
Trying the demo first therefore changes nothing about how your real data is
protected, and `npm start` still asks. (A `demo.json` left in `.data/` by a
version before this separation is ignored, not read and not deleted; delete it
whenever you like.)

---

## 2. Run it on your own data

```bash
npm start
```

Open <http://localhost:4173>. On a first run it asks one question before
anything else:

![The first-run screen: Keep your money private, with Lock it with a passphrase and Just keep it on this computer](images/first-run.png)

| Choice | What it means |
| --- | --- |
| **Lock it with a passphrase** | The store is encrypted under your passphrase. You get a recovery key, shown **once** — write it down. Lose both and the data is unrecoverable; that is what encryption at rest means. Required if you want to share the books with someone else. |
| **Just keep it on this computer** | Encrypted, with the key in `.data/local.key` (mode 0600) in the same folder. The data file alone can't be read, but anyone signed in as you, or with a copy of the whole folder such as a backup of the computer, can open it. |

Pick the passphrase unless you have a reason not to — but the answer is not
final. **Accounts & data → Passphrase and sharing** puts a passphrase on a vault that has
none, and because only the wrapping of the data key changes, your store is
never rewritten and nothing is lost. There is no path back the other way.

### Get your money in

Two ways, from **Accounts & data** in the sidebar (under **More** on a phone, behind the **⋯** button on a small window):

![Accounts & data: Chase, Citi and Fidelity with their transactions, the place to drop a bank download, and Save as a spreadsheet, Save a full backup and Start over](images/accounts-data.png)

**a. Add a download from your bank** — works now, no setup. Download a CSV, OFX or QFX
export from your bank and drop it anywhere on the window (the whole window
says *Drop it to add it to your accounts*), or click the drop zone to choose
it. A file dropped while the app is locked is added once you unlock.
The parser works out the format and the sign convention and tells you which it
inferred, so you can correct it if it guessed wrong: undo the import, open
**Money in and out look swapped?**, answer the question there, and add the file again. Exports from Mint, YNAB, Monarch and Copilot keep
their categories, notes and tags. Fidelity and Citi have their own notes in
[connecting accounts](CONNECTING-ACCOUNTS.md#fidelity-and-citi).

Re-importing a file that overlaps one you already loaded is safe — rows are
identified by account, date, merchant and amount, so they are recognised rather
than duplicated. A file that leaves days out after your last one says which
days, so you can export them. **Undo this import**, offered as soon as an import lands,
reverses the whole batch; the last five stay under *Recent imports*, each with
its own Undo, after the dialog is closed.

Tick **Look in my Downloads folder for new bank files** and the next one is
offered on the Overview when you open the app, with **Add it**. Nothing is
added until you press it.

If the file gives a balance after every row, as Chase checking does, the app
adds everything up against it and says **It all adds up**, or between which
days something is missing. Download those days again and add the file: nothing
is counted twice. A Quicken file (QFX) is checked the same way from the second
one on.

**Edit** beside an account renames it, says what it is, or removes it. **Check
against a statement**, in the same place, compares the two: type the dates and
the money-out total from its first page, and it says whether they match, or
which charge is the difference.

**b. SimpleFIN** (~$15/year) — you sign in to your banks inside SimpleFIN's own
Bridge, which hands you a one-time Setup Token. Paste it under *Update
automatically* (the panel calls it a setup code). Only a read-only access key ever reaches this machine, and the
protocol cannot move money. See **SimpleFIN syncing** in
[CONNECTING-ACCOUNTS.md](CONNECTING-ACCOUNTS.md).

### Tell it what you earn

The shield at the foot of the sidebar says whether a passphrase is set, and
opens to how your data is protected and what is connected.

Press **Settings** in the sidebar, under **More** on a phone, or behind **⋯** on a small window. Each box you leave empty shows, in grey,
the figure the app is using instead: *Monthly income* what your deposits show,
*Fixed living expenses* your own 3-month average plus a share of the bills that don't come every month, *Monthly savings target* what
you already move into savings, and the large-purchase line 5% of income (at
least $150). Type a number to set your own; empty the box to go back. Under
those: whether it tells you when something is worth a look, as a notification
too, and every hour in the background; and light, dark or automatic. That is all there is. Nothing here is required for the app to be useful. Every box that takes an
amount starts with your currency's sign. **Save** names what you changed
("Changed savings target"), and says nothing if you changed nothing.

---

## 3. Using it day to day

Eight screens. Each has a one-key shortcut, a link that reads like its name
(`localhost:4173/#net-worth`), and an entry in **Search** (the button at the
top, a magnifying glass on a phone, or `⌘K`; `Ctrl-K` on Windows and Linux).
Search takes everyday words as well as names: "dark" switches light and dark, "private" how your data is protected,
"export" the spreadsheet, "password" the passphrase, "cancel" Ways to save, and an
account's name (say "citi") opens that account's transactions. A shop's name
says what you spend there a month and this month.

| Screen | Key | What it's for |
| --- | --- | --- |
| Overview | `o` | What's safe to spend, what's worth a look, where it went and the next three charges. The line at the foot opens the biggest ways to save, spending month by month and the latest rows |
| Budget | `b` | Per-category budgets, and what the app would suggest from your own history |
| Bills | `s` | What's due in the next 7 days, then every bill and subscription: what each costs a month and when it's next due. Your next card payments come last, with about how much each will be. Press one for every time it charged you |
| Ways to save | `w` | Subscriptions and fees worth cancelling, with how to, and the habits that add up |
| Transactions | `t` | Everything, a day at a time with what went out and came in that day (once there are two to add), searchable by name, note or amount (`/` jumps here and focuses the box). Tap a row to rename the shop or add a note; **Select** puts a box on each row to change or hide several at once |
| Net worth | `n` | Balances and snapshots over time |
| Investments | `i` | Holdings across accounts — appears only when a brokerage is connected |
| Reports | `r` | Cash flow, the same month last year, by weekday, by merchant |

![The Reports tab: income against spending by month, and spending by weekday](images/reports.png)

**Flags are the point.** Each one says what fired it and, where there's
something to do, carries the arithmetic for doing it. It is one line until you
press it; then what to do is under a heading that fits the flag (*How to calm this down*, *How to get it back*, *What to check*).
**Dismiss** removes a flag you've dealt with.

**Money between your own accounts** shows as one quiet line where both rows
are listed: "Paid Citi Custom Cash · from Chase ··1234 · $1,483.92", or
"Moved to Fidelity", with no plus or minus, because it is neither spending nor
income. Ticking it ticks both rows. Where only one of the two is on screen (a
filter, the next page), that row says where the money went or came from.

**Undo.** A change that doesn't ask first says what it did in a message at the
bottom right, with **Undo** for 15 seconds: a category changed (one row or
many), rows hidden or brought back, a note, a rule, a flag dismissed, a budget
line added or removed. Undo puts back only what that change touched, so
anything you changed since stays as it is, and it forgets what the change
taught the app about that shop. Each Undo works once, and not after the app
restarts or is locked.

**Ways to save** starts with subscriptions and fees: unused memberships,
trials that ended, price rises, services that do the same job. Press one for why and what to do. **Add to my
list** keeps one to deal with, **How to cancel** says where, and once you press
**I cancelled it** it leaves your bills, and the app checks whether the charge actually stopped. It never cancels anything itself and never contacts a merchant —
that stays your click.

**Habits**, under them, is the other half: the small things bought often. Coffee runs, short rides, small online orders and
any merchant you visit every week, each sized to a year with what trimming a
third is worth; what delivery costs you over eating out; and a watch list of
things you'd like less of (alcohol, betting, fast food and so on), which is
empty until you pick from the chips. The figure at the top adds the
two halves, counting each transaction once.

Subscriptions the bank can't judge sit under *only you can judge*. Press
**Don't use it** and it joins the ones to decide on; **I use it** settles it. Either can be taken back.

**Fixing a wrong category** — change it on a transaction. Do it twice for the
same shop and that row asks whether to always do it; say yes and every one,
past and future, follows.

**Renaming a shop** — press its name in Transactions, and type what you call
it. The same box takes a note.

**Money you send people** — Venmo, Zelle and Cash App payments don't say what
they were for, so the Overview asks once per person. Pick a category, or
**No** if it was your own money moving. It asks the same about someone who has
sent you $200 or more than you sent them: a client paying by Zelle is income
once you say **Yes, it's income**. A flatmate's share of the rent isn't: pick
**Paying me back…** and *Housing*, and it comes off what you spent.

**Money you move yourself** — when a transfer between two of your accounts is
worded so vaguely that it reads as spending and income, the Overview asks **Did
you move this money yourself?** Yes makes it neither, this time and after.

**A card that isn't here** — when your bank account pays a card you haven't
added, what you bought with it is missing, so the Overview says you've spent at
least so much and gives no safe-to-spend figure. **Add the card** is best. If
you won't, **Count its bill instead** makes each payment to it spending. Add the
card later and its purchases take over, so nothing is counted twice.

**Changing your mind** — *Settings* → **What you've told it** lists every rule
and answer you've given: shops always filed one way, people, checks, moves,
cards, names, things that aren't bills. **Forget** takes one back, and Undo puts it
back again.

**Not a bill** — at the foot of Bills, **Something here isn't a bill?** puts a
button on each. What you take off stays listed there, with **Put back**.

### Notifications

**Settings → Also when the app is in the background** has this computer notify
you, checked every hour while the app is running. **Send a test**
proves it works. It needs a Mac or Linux desktop, so not Docker. A locked app
does not notify — alerts are worked out from decrypted data. Between 10 pm and
7 am they wait until morning.

---

## 4. Your data

Everything lives in `./.data/` (or `$SSF_DATA_DIR`, or `/data` in Docker) as
files owned by you, mode 0600. Demo mode nests one level down in `.data/demo/`,
with its own vault, so it shares nothing with your real books. `.gitignore`
excludes `.data/` and every `*.csv`, `*.ofx` and `*.qfx`, so real statements
can't be committed by accident.

From **Accounts & data**:

- **Save as a spreadsheet** (CSV) — the transactions, with categories. This file imports back
  into the app, which makes it a working backup as well as a spreadsheet.
  Amounts are plain numbers with two decimals, so a spreadsheet can add them up.
  Text that could run as a formula still gets an apostrophe in front, but a
  negative amount no longer does. The merchant column holds the name the app
  shows ("Amazon", or your own name for it).
- **Save a full backup** (JSON) — the complete record: settings, accounts, rules, overrides,
  budgets, goals, your answers. Drop it on the app, here or on another
  computer, to load it: the app says what is in it and what it would replace,
  and asks first. **Undo** puts back what was there.
- **Start over** — wipes the store. The vault stays.

Anything that can't be undone (Start over, removing an account, undoing an
import, disconnecting SimpleFIN) asks first, in the app, with a button that
says what it will do and **Cancel** first, where Return lands. Typing a
balance, a note or what shares cost uses the same dialog: an amount that
isn't one ("twelve hundred") is said there, and what you typed stays.

The panel is written for someone who isn't a finance or computer person: the
section that adds a passphrase is *Passphrase and sharing*, and *Other
currencies* only appears once something needs converting.

A pre-overwrite backup is kept once a day under `.data/backups/`, 30 deep. A
store that can't be read is quarantined as `*.corrupt-<timestamp>` with a
reason file, never deleted.

---

## 5. Settings you can only reach from the environment

All optional.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `4173` | Port to listen on |
| `SSF_HOST` | `127.0.0.1` | Interface to bind. Loopback on purpose — in local mode the app serves all your finances with no login |
| `SSF_DATA_DIR` | `./.data` | Where the store lives |
| `SSF_MODE` | `live` | `demo` for the generated dataset |
| `SSF_PASSPHRASE` | — | Unlock without the prompt. Ignored if the vault is already in local mode |
| `SSF_NO_PASSPHRASE` | — | `1` sets a new vault up in local mode without asking |
| `SSF_LOCK_MINUTES` | `30` | Idle timeout before the vault re-locks |
| `SSF_SYNC_MINUTES` | `360` | Background sync interval |
| `SSF_NOTIFY_MINUTES` | `60` | Out-of-band notification check interval |
| `SSF_QUIET` | — | `1` silences the startup banner |
| `SSF_LOG_LEVEL`, `SSF_LOG_FORMAT` | — | Logging verbosity and shape |
| `SSF_DOWNLOADS_DIR` | your Downloads | The folder to look in for bank files, when that is turned on |
| `SIMPLEFIN_*` | — | SimpleFIN's address and timeout — see SYSTEM-DESIGN.md §1.4 |

---

## 6. Tests

```bash
npm test     # 644 tests, around 30s on an idle machine (26 of them drive
             # a headless Chrome; they skip where there is none, or set CHROME_PATH)
npm run ci   # the same, plus the docs and zero-dependencies assertions
```

`node --test` against the parsers, the analysis engines, the HTTP API, the
sync adapter and the vault. CI runs it on Node 20, 22 and 24, asserts there
are no runtime dependencies, checks that the docs still describe the repo,
and runs `npm audit`.

```bash
npm run check:docs
```

Every path in the README's file tree, every test count in it, and the total
quoted across these docs, checked against the files themselves. It is the
thing to run after adding or renaming a source file.

---

## 7. Docker

```bash
docker build -t ssf .
```

```bash
docker run -d --name ssf -p 127.0.0.1:4173:4173 -v ssf-data:/data -e SSF_PASSPHRASE=... ssf
```

The image is `node:24-alpine`, runs as a non-root `ssf` user, keeps the store
on a `/data` volume and health-checks `/api/health`. `SSF_HOST` is `0.0.0.0`
inside the image because a container has its own network namespace — which is
why you publish the port to `127.0.0.1` only, as above. There is no TLS and no
reverse-proxy config; don't put this on a public interface. A container's clock
is UTC, so add `-e TZ=America/New_York` (yours) for "today" to mean your today.

*Not run here: no Docker daemon was available on this machine. The commands
come from the [`Dockerfile`](../Dockerfile), which is checked in.*

---

## Troubleshooting

**"Requests from other sites are refused."** You reached the app on a hostname it
doesn't expect. Use `http://localhost:4173` exactly.

**Port already in use.** `PORT=4180 npm start`. Demo mode is on 4174 and live
on 4173 precisely so both can run at once.

**I chose "this machine only" and now want a passphrase.** Open **Accounts &
data → Passphrase and sharing** and set one. Everything is re-encrypted with a new
key and nothing is lost: your transactions, rules, budgets and backups all come
through. A backup of the computer from before then still opens what was in it. You are shown a recovery key once, the key file is
deleted, and the app locks from then on. There is no path back the other way.

**The app opened straight to the dashboard and never asked about a
passphrase.** A vault already exists in the data directory and is in *this
machine only* mode. Set a passphrase as above, or point `SSF_DATA_DIR`
somewhere new to start over.

**I forgot my passphrase.** Type your recovery key where it asks for the
passphrase, then **Accounts & data → Passphrase and sharing → Change your
passphrase**, with the recovery key in the first box. Without either, nobody
can open the data.

**"Already running with this data."** Another copy is open on the same folder.
Use the address it gives, or stop that one first.

**Nothing is categorised properly.** Categorisation is regex rules, not a
model. A shop they don't know takes the category in the card's own file, and
lands in *Other* if there isn't one; correcting one offers to make it
a rule, and the rule is retroactive.

**No recurring charges found.** The detector needs three charges, or two a year
apart for annual plans and two six months apart for a bill like car insurance. Estimated tax needs two payments. Three months of history is usually enough.

**A sync returns 409.** One sync at a time, by design — a second request is
refused rather than interleaved.

---

## What this guide was checked against

Run on 2026-12-05 against this commit, Node 24.13.0:

- `npm test` — 389 passed, 0 failed (re-run 2026-12-19 after adding spending leaks).
- `npm run demo` — served on 4174; Overview, Budget, Transactions and Reports
  all rendered with data.
- The Mac app (2026-12-21, macOS 26.7, Node 24.13.0) on sample Chase, Citi and
  Fidelity data in a test `SSF_DATA_DIR`: it started its server, the
  first-run screen set up a vault, View → Transactions switched sections,
  Save as a Spreadsheet opened a save panel, a note opened a native prompt,
  and Quit stopped the server ("SIGTERM — finishing up"). The screenshots
  above are from that run.
- `npm start` on an empty `SSF_DATA_DIR` — the first-run screen appeared,
  *This machine only* set up a vault, and a seven-row CSV imported through the
  UI and came back categorised (Groceries, Utilities, Fuel, Dining, Income).
- `GET /api/export` in both formats returned content, and the exported CSV
  re-imported cleanly (every row recognised as already present, which is the
  correct result).
- The demo now writes `.data/demo/{vault.json,demo.json,local.key}` and leaves
  `.data/` untouched, checked by running it.
- The local → passphrase move was walked through in the browser on a vault
  holding imported transactions: the recovery key appeared, `local.key` was
  removed, a restart demanded the passphrase, and all three transactions were
  still there afterwards.

**Not checked here:** Docker (no daemon on this machine), SimpleFIN
syncing (it needs a paid account), and desktop notification delivery.
