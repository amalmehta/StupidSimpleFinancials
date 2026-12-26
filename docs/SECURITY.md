# Running it safely

How your data is protected, what the app exposes on the network, and what
sharing a set of books with someone else actually does.

Related: [instructions](INSTRUCTIONS.md) ·
[connecting accounts](CONNECTING-ACCOUNTS.md) · [limits](LIMITS.md) ·
[system design](SYSTEM-DESIGN.md)

---

## How your data is protected

On first run the app asks one question: passphrase, or this machine only.

**Passphrase.** Everything on disk is encrypted with a key derived from it
(scrypt, then AES-256-GCM). Nothing opens the store without it — not another
user, not a copy of the file, not a stolen disk image. The app locks after 30
minutes idle (`SSF_LOCK_MINUTES`; the page checking for news on its own
doesn't count as use) and every data route refuses until you unlock. Locking it
yourself also clears the data from memory, and nothing is written while locked. A **recovery key** is shown once at setup and is the only other way
in; it is not stored anywhere readable, so write it down. It also sets a new
passphrase, under **Accounts & data → Passphrase and sharing**.

**Just keep it on this computer** (called "This machine only" before). The same
encryption, but the key sits in a `0600` file (`local.key`) in the same folder
as the data. There is no passphrase to type, and the data file is unreadable on
its own. It is not protection from anyone who has the whole folder: another
program or person signed in as you, a Time Machine or other backup that includes
it, a synced copy, or a stolen disk that FileVault doesn't encrypt. A passphrase
closes those from then on. (Until 1.3.0 these pages said that a backup or a
stolen disk couldn't be read without one. That was wrong.)

**Adding a passphrase later** makes a new data key and re-encrypts everything
with it: every set of books, the daily backups and the bank connection. If it is
cut short, the next unlock finishes it. A copy of the folder from before then
still opens what was in it at the time, and nothing saved since. If SimpleFIN was
connected, that includes the link it reads your accounts with, so also turn that
connection off at SimpleFIN and make a new one.

**If you added yours before 1.4.0,** the key stayed the same, so a copy from
before it opens today's data too. The shield says so when this is you. To get a
new key:

1. In **Accounts & data**, press **Save a full backup**. If you keep separate
   books, save one for each.
2. Quit the app and rename its data folder, for example by adding "old" to the
   end. On a Mac it is `~/Library/Application Support/Stupid Simple Financials`.
3. Open the app and choose a passphrase. Write down the new recovery key.
4. Load the backup in **Accounts & data**, and connect your bank again if it was.
5. Once everything is there, delete the renamed folder and the backup you saved,
   and empty the Trash. That backup is an ordinary file anyone can read.

Older backups of the computer still open what was in them.

The shield at the foot of the sidebar says which of the two you have, and opens
to what it means.

The first answer is not the last one: **Accounts & data → Passphrase and sharing** puts a
passphrase on a vault that has none.
Demo mode keeps its own vault in `.data/demo/`, so sample data can never
answer this question on your behalf.

Either way: one data key encrypts the store, and the SimpleFIN access URL,
every file is written `0600`, and the key is never stored in the
clear. Changing the passphrase re-wraps the key and rewrites one small file
rather than the whole store. An install from before encryption is read as
plaintext once and sealed on the next write.

For headless or container use, `SSF_PASSPHRASE` unlocks at startup and
`SSF_NO_PASSPHRASE=1` selects local mode without the prompt.

## Your data survives things going wrong

A damaged store used to be discarded silently: the loader caught the parse
error, started empty, and the next write overwrote the evidence. Now a file
that will not open is **moved aside**, never deleted, and the newest working
backup is restored in its place — with what happened reported in the app, not
just the log.

A snapshot is taken before the store is overwritten, once a day, thirty kept
in `.data/backups`.

Writes are batched and flushed at the end of every request, whatever its
method. `SIGINT`, `SIGTERM` and `SIGHUP` stop the listener, flush and exit, so
a Ctrl-C cannot land between a change and its save. Each write reaches the disk
under another name before it replaces the old file, so a power cut leaves one
or the other, whole. Two copies of the app can't share a data folder: the
second one says so and stops.

## The network surface

The server binds to `127.0.0.1` only (`SSF_HOST` to override). The Mac app
starts it the same way, on a port picked at launch, and its window loads
nothing else: any other link opens in the browser. Its data folder,
`~/Library/Application Support/Stupid Simple Financials`, is created 0700. Sessions are
held in memory, so a restart locks the app again; the cookie is `HttpOnly` and
`SameSite=Strict`.

Every request to `/api` passes the first and last of these, and a write all
three:

- **Origin** — any cross-site `Origin` is refused, and the `Host` header is
  checked too, which closes the DNS-rebinding variant for reads as well as
  writes.
- **CSRF token** — a stateless double-submit. The token is in a cookie the
  page reads and must be echoed in `x-csrf-token`. Another origin can do
  neither. A client with no cookies at all (curl, a script) is not a CSRF
  target and passes, which is the same reasoning the Origin check uses.
- **Rate limit** — 20 unlock attempts per quarter hour, 30 imports or syncs a
  minute, reads effectively unlimited. Enough to make guessing a
  scrypt-derived passphrase pointless without locking out someone who
  mistypes their own.

Every response carries `Content-Security-Policy`, `X-Frame-Options: DENY`,
`Referrer-Policy: no-referrer`, `Permissions-Policy` and `nosniff`. The CSP
sets `script-src 'self'` with no `unsafe-inline` — the app has no inline
scripts or event handlers, so an injected `<script>` will not run.
`style-src` does allow inline, because the UI sets style attributes in about
seventy places; that is a deliberate weakening, and the smaller one: injected
CSS can reskin a page, injected JavaScript can read every transaction.

Outbound, the app talks to exactly two places, both only when you ask: the
SimpleFIN Bridge if you connect it, and `api.frankfurter.app` if you press
**Fetch today's rates** (sent currency codes and nothing else). Use neither
and the process never opens a connection. Nothing you hold, spend or are
warned about is sent to anyone. (Until December 2026 there were three more:
Plaid, Yahoo Finance for Market watch, which was sent the tickers you hold,
and a notification webhook.)

It reads one folder you didn't hand it a file from, and only if you turn it
on: the top of your Downloads, for bank files. See
[connecting accounts](CONNECTING-ACCOUNTS.md#files-from-your-downloads-folder).

`SSF_DATA_DIR` moves the store somewhere other than `./.data`.

## Your data is yours to take

**Accounts & data → Save as a spreadsheet / Save a full backup.** The first is
a CSV; the second is everything, as readable JSON, and can be loaded back into
this app here or on another computer. It is not encrypted, so keep it somewhere
private. Fields beginning `=`, `+`, `-`
or `@` are prefixed with an apostrophe so no spreadsheet treats an imported
description as a formula.

## Money and currencies

Amounts are stored as ordinary two-decimal numbers, but every sum and
comparison goes through integer cents, so a total is exact rather than nearly
right and `0.1 + 0.2` equals `0.3`.

The display currency comes from your settings and drives one `Intl`
formatter on both the server and the page — it is no longer a hardcoded
dollar sign.

Foreign amounts are converted **at the rate that applied on their own date**,
not today's: last year's holiday keeps last year's rate. Rates live in
*Accounts & data → Currencies*, one per pair per day. Type one in, or press
**Fetch today's rates** — the single thing in this app that reaches the
internet on its own, and only when you press it. It asks
[frankfurter.app](https://frankfurter.app) (European Central Bank reference
rates, no key, no account) for the currency codes it needs and nothing else:
no amounts, no accounts, no identifiers.

Anything without a rate is still **excluded and named**, never silently mixed
in, because a smaller correct number beats a larger wrong one. The same
applies to account balances in net worth. And changing your display currency
stamps every existing row with the currency it was actually recorded in
first, so two years of dollars cannot quietly become pounds.

## Sharing it with someone

The data key is wrapped, not stored — so it can be wrapped more than once.
**Accounts & data → Passphrase and sharing** adds a person with **their own passphrase**
and their own salt:

- Nobody shares a secret. Two passphrases, one set of books.
- Changing yours re-wraps only your slot, so rotating a passphrase cannot lock
  the rest of the household out.
- Revoking someone takes effect immediately — their passphrase stops working
  here. It doesn't change the data key, so a copy of the folder they made while
  they had access can still open it, and newer copies too.
- A passphrase that already opens the vault is refused, because at unlock time
  it would be indistinguishable from the member who already has it.
- Only someone who can open the vault can share it: granting access requires
  the key in hand.

This is sharing on one install, which is what a couple at one kitchen table
needs. It is not cloud sync across devices, and nothing here pretends it is.
Local mode has no passphrase to share, so the same panel offers to set one.
Nothing is lost: everything is re-encrypted with a new key on the way.

## Reporting a security problem

If you find a way to get at someone's data, please don't open a public issue.
Use [Report a vulnerability](https://github.com/amalmehta/StupidSimpleFinancials/security/advisories/new),
which only the maintainer can read. Say what you did and what you could reach,
with made-up data. Fixes go into the latest version; older ones aren't patched.
