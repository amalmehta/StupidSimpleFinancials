# Connecting accounts

How money gets into the app — a statement file or SimpleFIN — what each
route can and can't do, and why neither can move money.

Related: [instructions](INSTRUCTIONS.md) ·
[what it tells you](WHAT-IT-TELLS-YOU.md) · [security](SECURITY.md) ·
[limits](LIMITS.md)

---

## About bank access

**This app never asks for your banking credentials and has no way to accept
them.** Handing login details to a script on your laptop is exactly the thing
you shouldn't do, so there's no field to type them into. Data gets in one of
two ways:

1. **Statement import** (works today, no setup). Download a CSV, OFX or QFX
   export from your bank — every bank offers one — and drop it on the app.
   The parser handles the formats banks actually emit: quoted fields, preamble
   junk above the header, separate debit/credit columns, `(45.00)` negatives,
   European decimals, `MM/DD` vs `DD/MM`, and card exports where charges are
   positive. Which sign means spending is read from the rows themselves
   (deposits, interest, withdrawals, shops it knows), and only when they say
   nothing from how many are positive. It tells you which convention it
   inferred, so you can correct it.

   Offered a choice, a **QFX or OFX** file (often listed as Quicken or
   Quicken Web Connect) says more than a CSV: which account it is, whether
   that is a card, and the bank's own balance. One file can hold several
   accounts, and each gets its own, with its own Undo. See
   [Quicken files](#quicken-files).

2. **Automatic sync via SimpleFIN** (optional, ~$15/year). You sign in to your
   banks inside SimpleFIN's own Bridge; it hands you a one-time Setup Token,
   and only a read-only access key ever reaches this machine. Paste the token
   under **Accounts & data → Update automatically** and it pulls two years of
   history, then syncs incrementally. The protocol has no concept of moving
   money, so the connection cannot initiate a payment even in principle.
   Coverage depends on the bank — see [Fidelity and Citi](#fidelity-and-citi).

Everything is stored in `./.data/` on your machine, encrypted. Nothing is
sent anywhere. `.gitignore` excludes `.data/` and every `*.csv`/`*.ofx`/`*.qfx`
so real statements can't be committed by accident.

## Fidelity and Citi

Statement files are the dependable route for both. Every format below is
recognised on import and has a test against a sample built from the layouts
those files are reported to have; neither bank publishes its export format, so
if yours differs, the import note says what it read.

**How much one download holds.** None of the three banks publishes this, and
guides written by other people put it this way: Chase and Citi put at most
1,000 transactions in one download, and reach back about two years; Fidelity
gives about 90 days of activity at a time, back about five years. For a first
import, take a few months per file and drop them all: overlapping rows are
recognised, and a hole between files is named ("Nothing between … and …", with
the account for a Fidelity file, since one file can fill several; Fidelity's
files weren't checked for holes until December 2026, though its 90-day limit
makes them likeliest there). A
file of exactly 1,000 rows says it was probably cut short and from which date,
since the bank drops the oldest rows past the limit without saying so. Menu
names move; if a step below doesn't match, look for a download icon above the
transaction list.

**Fidelity — activity.** *Accounts & Trade → Activity & Orders → History*,
pick the period (about 90 days at most), then the download icon above the
list.
Fidelity puts the merchant in **Action** and writes "No Description" in the
Description column, so the generic reader would name every debit-card purchase
"No Description"; this reads Action instead and strips the "DEBIT CARD
PURCHASE" prefix and "(Cash)" suffix. An *All accounts* download is split back
into one account per account number (brokerage, Cash Management, IRA…).
Buying, selling, reinvesting, dividends, contributions and transfers of assets
are kept out of spending **and** income: it is money that stayed invested, and
counting a $2,500 share purchase as spending — or a sale as pay — would wreck
the budget. The disclaimer footer is ignored.

A single account's download is named for the account
(`History_for_Account_Z12345678.csv`). That number gives it the account's name
("Fidelity ····5678") and joins it to the same account the positions file
makes. Before December 2026 it became a second account called
"for-account-z", left out of net worth. Money sent from the bank to Fidelity
counts as saved once. Buying a fund with it inside the brokerage, or
reinvesting a dividend, is not counted as saving it again.

How the monthly move from Chase reads once both files are in: Chase's "FID
BKG SVC LLC MONEYLINE" −$500 is savings, Fidelity's "Electronic Funds
Transfer Received" +$500 a transfer, the purchase it pays for ("YOU BOUGHT …")
a trade, and dividends and reinvestments stay invested. None of it counts as
spending or income, and the $500 is counted as saved once. Retirement money
arriving, an IRA's "Contributions" or a 401(k)'s "PARTIC CONTR CURRENT", was
read as income until December 2026; it is savings now, and rows already
imported are corrected on the next start. Fidelity's newer column layout
(Exchange Quantity, Currency, Price without "($)") reads the same as the old.

**Fidelity — positions.** *Positions → Download*. This is what you own, not
what happened, so it becomes holdings on each account — the same shape a
synced brokerage arrives in — and shows under **Investments** and **Net
worth**, dated by the "Date downloaded" line. Importing a newer file replaces
the holdings; there is nothing to undo. Money-market core positions are shown
as cash with no return and never asked what they cost, and an empty sweep ($0.00) isn't listed; "Pending
Activity" counts toward the balance only. A name or type you gave the account
stays, as it does through a sync; until December 2026 the file was copied
over the account, putting Fidelity's name back. An older download than the
one already in leaves that account as it was and says so; one newer than a
figure you typed replaces it. An IRA, Roth or 401(k) is typed Retirement.
With only Fidelity in, the Overview shows what the accounts come to and asks
for the card or bank you spend from, rather than a month of $0.

**Fidelity Visa** (issued by Elan). An ordinary signed card export; it used to
be mistaken for a Copilot migration because it shares Copilot's `Date, Name,
Amount` columns, and that read every payment as spending. Copilot is now only
claimed when a Category column is present too. Paying it from the bank
("FIDELITY VISA PAYMENT", "ELAN FINANCIAL SVC") is a transfer. Money sent from
the bank to a Fidelity brokerage ("FIDELITY INVESTMENTS MONEYLINE") is
Savings. Until December 2026 both were read as Dining, because "FIDELITY"
contains "DELI". Rows already imported are corrected on the next start.

**The card number in a file's name** settles whose it is. "Citi 4821 old.csv"
and "Citi 4821 new.csv" are one card, whatever else you call them. Drop in as
many files at once as you like: past 30 in a minute the page waits, says so,
and carries on.

**One card that became two accounts** can be joined: *Accounts & data*, **Edit**,
then **Same as another account…**. When both names carry the same card number
the app asks by itself. Your categories and notes move too, a purchase in both
is counted once, later files under either name go to the one that stays, and
**Undo** puts it back.

**Citi.** Open the card, then **Download** above the transaction list; pick
the period and CSV. A period in the file's name ("Since Dec 1, 2026", "Year to
date") isn't part of the account's, so each download joins the same "Citi
card". With two Citi cards, the rows tell them apart: a download holds
everything on that card for its dates, so if "Citi card" has other purchases
on those days, you're asked whether this is a different card and what to call
it. Later files find their card by the rows they repeat; one that repeats
nothing is asked about when there are two, and with one card it joins it, with
**From a different card?** beside the result. Separate Debit and Credit
columns, with Credit written negative; both are read correctly. Rows marked
**Pending** are left for your next export, because they often settle at a
different amount, and the import note says how many. A card payment ("ONLINE
PAYMENT, THANK YOU", "AUTOPAY … AUTO-PMT") is a transfer, not income —
otherwise paying the card off would count as earning the money.

Neither Citi's nor Fidelity's card export carries a balance, so the card is
listed under Net worth as left out. Use **add what you owe** beside it and
type the figure from the bank's site, once. It is dated, and every row you
import dated after that day is carried onto it: $1,700 owed on 10 December,
$383.57 spent and $1,483.92 paid since, reads $600, "$1,700 you entered on
2026-12-10, with 6 transactions since". It is marked out of date a month
after the last row carried onto it, and replaced by any later statement that
does carry a balance. A purchase still pending on the day you typed it, and
posted later with an earlier date, is in neither, so the figure can drift by
that much; type it again from the site to bring it back. Debt payoff reads the card's own rows: a card paid
off each month says so, instead of "no repayment observed".

**Chase.** Open the account, then the download icon above *Account
activity*: choose the account, *Spreadsheet (Excel, CSV)*, and the dates. The checking export
starts with a **Details** column (DEBIT or CREDIT) two columns before
**Description**. The reader used to take the first column it recognised, which
read every purchase as "DEBIT": merchant unknown, category Other, and a
$32,000-a-year "habit" at UNKNOWN in Spending leaks. Column names are now
tried in order of preference, so Description wins wherever it sits.

Everyday checking rows were run through the reader as Chase writes them.
Zelle, Venmo and Cash App are transfers, ATM withdrawals Cash, Chase's own
fees Fees, interest and tax refunds Income. A few were wrong until December
2026 and are re-read once on the next start: Fidelity's pull, written "FID
BKG SVC LLC MONEYLINE", sat in Other rather than Savings; CVS was Fuel,
because "76 " matched the end of its store number; T-Mobile's "AUTO PAY" was
read as a loan; Whole Foods' "WHOLEFDS", Apple's bill and YouTube Premium were
Other. Support phone numbers and Chase's "transaction#:" reference are left
out of names. A check is "Check" with no payee, since the file has none;
recategorise it once and the app learns.

The same was done for card rows as Citi writes them. Fixed then, and re-read
once on the next start: Amazon's own "AMZN Mktp US*…" purchases sat in Other;
restaurants paid through Toast ("TST* …") were Other; Citi's "UBER   *EATS"
was Transport rather than Dining; Costco and Safeway gas were Groceries;
airline tickets written as a ticket number ("UNITED 0162…", "SOUTHWES 5262…")
were Other, as were Kaiser and Sutter, FasTrak and Clipper, Eventbrite and
Rover. A name the bank writes twice ("NYTimes*NYTimes") is shown once.
Interest, late, annual and foreign-transaction fees are Fees; cash-back
redemptions count as income.

**Any bank: the account and its balance.** An imported account is named for
the account, not the download. Chase's `Chase1234_Activity_20261219.CSV` becomes
*Chase ··1234*, and dates and "(1)" are dropped from other names, so next
month's export joins the same account instead of starting another. So is what
a second download of the same file gets called: Finder's "copy", and the
"-2" or " 2" Safari and Finder add, when an account without it already
exists and none with it does. Wells Fargo's `Checking1` and `Checking2`
stay two accounts. When a file
has a running **Balance** column, the newest row's balance becomes the
account's balance. An older statement imported later never winds it back.

**Other big banks and cards.** These layouts are read as they are widely
reported to export; none of the banks publishes one, so check the first import.

| Bank | What it does differently | What the app does |
|---|---|---|
| Wells Fargo | No header row at all | Finds the date, amount and description by what the columns hold |
| Bank of America | A summary block above the real header; a *Running Bal.* column | Skips the summary and the beginning-balance line; takes the balance |
| Amex, Discover | Charges positive, payments negative | Reads it as a card from the "PAYMENT – THANK YOU" line, even in a month with refunds |
| Capital One | Separate Debit and Credit columns; "CAPITAL ONE MOBILE PYMT" | The payment is a transfer, not pay |
| Apple Card | A *Type* column (Purchase, Payment, Credit) | Signs from the type; Apple's "Other" category is not taken as an answer |
| US Bank | "WEB AUTHORIZED PMT", "ELECTRONIC DEPOSIT" before the name | Dropped from the merchant |

A file named only for the export (`stmt.csv`, `Checking1.csv`,
`transaction_download.csv`) takes the bank's name from its layout: *Bank of
America*, *Wells Fargo checking 1*, *Capital One card*. To choose a name,
rename the file before importing; whatever you call it is kept. Two Bank of
America accounts both downloaded as `stmt.csv` look the same, so rename one.

After an import or a sync, **Edit** beside an account in *Accounts & data*
renames it, or sets its type when the bank's wording was read wrongly. A
card read as checking would count what you owe as money you have. Later
syncs and imports keep both, and say so ("1 added to Joint checking"), the
bank's own name shows beneath ("was Chase ··1234"), and clearing the name puts
it back.

**Paying a card from the bank.** "CHASE CREDIT CRD AUTOPAY", "AMEX EPAYMENT",
"CAPITAL ONE DES:CRCARDPMT" and the like are transfers, on the bank side as on
the card side. Counted as spending, a card bill was spent twice once the card's
own file was in too: as the purchases, and again as the payment.

**Syncing them instead.** SimpleFIN could not be confirmed for
these two. It connects through MX. Fidelity is reported to work there inconsistently — connections
that need MFA again every couple of weeks and patchy history — since Fidelity
moved aggregators to its own OAuth access. No report confirming Citi was
found. Check SimpleFIN's institution search before paying.

## Moving in from another app

Drop a **Mint, YNAB, Monarch or Copilot** export on the importer and it is
recognised by its column signature. That matters because a generic CSV import
takes the date, description and amount and throws away the part you spent
years building:

- **Categories** are mapped onto this app's list — nested names like
  `Food & Dining: Restaurants` resolve to the leaf, and a few dozen synonyms
  are known. Anything that doesn't map is **kept as a tag** rather than
  dropped, and the import summary tells you which.
- **Notes and tags** come across on the rows they belong to.
- **Accounts** come across as accounts, under the names they had over there —
  a four-account Mint export arrives as four accounts, not one pile.
- **Direction** is read the way each app writes it: Mint exports every amount
  positive and puts the sign in a `Transaction Type` column, YNAB splits it
  across `Outflow` and `Inflow`, and a debit read literally would import as
  income.

Anything unrecognised falls through to the generic parser rather than being
mangled by a guess. Mint's columns are confirmed from a real export; the other
three come from community sources and observed files, so detection is
deliberately conservative.

## SimpleFIN syncing

```
Accounts & data → Update automatically → paste Setup Token → Connect
```

The token is base64 of a one-time claim URL. It is exchanged once for an
Access URL and is then dead — if you need to reconnect, generate a fresh one.

**The Access URL is a credential.** It carries its own username and password,
so it is kept out of `state.json` in `.data/simplefin-access` with `0600`
permissions, and is redacted from every error message and log line the app can
produce. Set `SIMPLEFIN_ACCESS_URL` instead if you would rather supply it from
the environment; disconnecting then tells you to unset it rather than
pretending it worked.

**Syncing is incremental, idempotent, and applies amendments.** Each sync
reaches back a week past the last one, because banks amend and backdate rows —
a tip added to a restaurant charge, a pending amount settling at a different
figure. Those rows are **updated in place**, keeping their identity (and any
category you set on them); re-syncing unchanged data adds nothing.

**Identity is scoped the way the spec defines it.** A SimpleFIN Account `id` is
only unique *within a Connection*, and a Transaction `id` only within an
Account. Both are keyed accordingly, so two institutions that each call an
account "1" stay separate rather than merging into one. Renaming an account at
the bank does not fragment its history. A sync that adds rows is recorded like
any other import, so **Undo** reverses it; a sync that changed nothing is
logged but skipped by Undo.

**Only one sync runs at a time**, and every request carries a 45-second
deadline (`SIMPLEFIN_TIMEOUT_MS`), so a stalled Bridge fails with a message
instead of hanging the button that started it.

**Connection problems are surfaced, not swallowed.** When a bank needs
re-authenticating at the Bridge, SimpleFIN reports it in `errlist` and the app
shows it in the sync panel — otherwise syncing looks fine while quietly
returning nothing new.

### Currencies

Every total in this app adds bare numbers. If a synced account is in a currency
other than your display currency, the sync says so plainly rather than quietly
adding euros to dollars — amounts are **not** converted, and the budget figures
will be wrong until those accounts are removed. Multi-currency support is not
implemented.

### Brokerage accounts

Holdings are **not part of the SimpleFIN spec**. A brokerage arrives as an
ordinary account that happens to carry an undocumented `holdings` array, and
SimpleFIN's own developers say its shape may still change. The adapter reads it
defensively — symbol, shares, market value, cost basis — tolerates it being
absent or malformed, and never fails a sync over it. Expect balances and
holdings to be reliable and buy/sell transaction history not to be.

Securities activity inside an account that holds securities (`PURCHASE VTSAX`,
`SOLD 10 FXAIX`, dividends and their reinvestment, interest earned) is
classified as money staying invested, neither spending nor income. Without that, a $5,000 fund purchase lands in your spend total and
trips the large-purchase alert. The same wording in an ordinary bank account —
`POS PURCHASE WHOLE FOODS` — is still treated as spending.

If you sync an account you have also imported a statement for, the overlapping
rows are held back — the same cross-source check the importer uses, restricted
to matches from a *different* source so two genuine purchases on two synced
accounts are never silently dropped.

A Plaid connection was here until December 2026. It needed your own developer
keys, tokens made outside the app and Plaid's approval for each bank, which is
not something a person who wants to see their spending should have to do.

## Quicken files

Banks offer `.qfx` and `.ofx` downloads for Quicken, and the app reads them:

- **Each account in the file goes to its own.** A download with checking and
  savings fills "Chase ··1234" and "Chase savings ··9876". The bank's number
  for the account decides, so renaming the account here, or the file, changes
  nothing. Only the last four digits are kept, with a two-letter check on the
  rest.
- **The balance comes with it**, dated by the bank. For a card that is what
  you owed.
- **From the second file on, it's checked.** What happened between the two
  balances has to match the rows, and the app says **It all adds up** when it
  does. Ask for dates that end today: an old month that comes with today's
  balance can't be checked.
- **A month with nothing in it is fine** for an account already here. It
  brings the balance up to date.
- **A CSV of the same account fits.** Rows both have are counted once.
- **Every row is read or accounted for.** One whose date or amount can't be
  read is counted out loud ("1 row left out"), never dropped quietly.

An investment download made for Quicken can't be read. Use the CSV: see
[Fidelity and Citi](#fidelity-and-citi).

Until December 2026 a file with several accounts put all of them into one,
called "Imported". If you have one of those, remove it under **Accounts &
data** and add the file again.

## Files from your Downloads folder

**Accounts & data → Look in my Downloads folder for new bank files.** Off until
you turn it on. When you open the app it looks at the top of that one folder
for `.csv`, `.ofx` and `.qfx` files from the last 30 days, reads each to see
whether it is a bank's, and offers the ones that are on the Overview: **Add it**
or **Not this one**. Nothing is added until you say so, a file you have added or
turned down is not offered again, and the file itself is never moved or
changed. Links to files elsewhere are not followed. In the Mac app, macOS asks
once whether the app may see Downloads.

## Checking an account against a statement

**Accounts & data → Edit → Check against a statement**, on a bank or card account. Type the dates and
the money-out total from a statement's first page:

- **It matches, to the cent**, and the account's line says so from then on.
- **It's off**, by how much and in which direction, with the likely reasons: one
  charge of exactly that amount, a charge that appears twice, fees or transfers
  the bank counts on its own line, one that posted a day outside the dates, or
  a file that starts late or stops early.

A brokerage has no such button: its statement totals trades and transfers in
ways that differ from one firm to the next.

## Imports are reversible

Files added together each keep their own result under the drop zone.
Every import records exactly which rows it added, so **Undo this import** takes
those rows back out — and only those. The last five imports stay undoable,
listed under **Recent imports** in *Accounts & data* with an Undo button each
(an import that found nothing new is left off, having nothing to undo),
so an import can be reversed after the dialog is closed or the page reloaded,
not only straight after it lands. Undo asks first and says how many rows it
will remove; an account the import created goes with them. Removing an
account clears its entries from the list, since there is nothing left to undo;
a file that filled several accounts (Fidelity's "All accounts" download)
stays for the ones left. Until December 2026 a Fidelity activity file, or an
export from another app, was logged under the file's name rather than the
accounts it filled, and so never appeared in the list at all.

In the account list, an account whose file carried no balance reads "balance
not known" rather than the sum of its rows: that sum had shown a Fidelity
account holding thousands as "$6 net", since money in and the fund it bought
cancel out. Fidelity accounts are typed from Fidelity's own name for them:
an IRA, Roth or 401(k) as Retirement, Cash Management as Checking, the rest
as Investment.

Removing a card you pay from checking has a catch, and the confirmation names
it: "The $5,239 paid into it from Chase ··1234 stays there, counted as
transfers, not spending." With the card gone, what those payments bought is
counted nowhere, and spending drops by that much. Keep the card, or
recategorise the payments in checking, if you still want that spending seen.

Re-importing a statement that overlaps one you already loaded is safe: a
transaction's identity is its account, date, merchant and amount rather than
its position in the file, so overlapping rows are recognised instead of
duplicated. Genuinely identical same-day charges — a real double-bill — are
still kept apart.

The opposite mistake is a statement that starts too late: a download picked
"from the 20th" after one that ended on the 9th leaves ten days out. The
import says so ("Nothing between Dec 9 and Dec 20, 10 days") when the
gap is longer than a week and longer than the account has gone quiet before,
so a checking account's usual two weeks between paydays is not flagged. To
fill it, export the days in between and drop that file too.

The same transaction arriving from a *different* source (a CSV and an OFX
export of one account) is held back rather than added, with the reason shown
and an **Import them anyway** button, because silently doubling it would both
inflate your spending and manufacture fake double-bill alerts.

