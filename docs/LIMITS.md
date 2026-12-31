# Limits worth knowing

What this app does not do, and where the things it does do stop being
reliable. Read this before trusting a number.

Related: [what it tells you](WHAT-IT-TELLS-YOU.md) ·
[connecting accounts](CONNECTING-ACCOUNTS.md) · [security](SECURITY.md) ·
[system design](SYSTEM-DESIGN.md)

---

- **The Mac app asks to be trusted.** Unless a release was signed with an Apple
  Developer ID, macOS asks before opening it the first time
  ([what to press](INSTALL.md)). It needs macOS 13.5, and doesn't look for new
  versions by itself. Its data folder is separate from the
  repo's `.data/`. Its notifications arrive only while it is running, in
  view or not.
- **Categorization is rules, not magic.** A shop the rules don't know takes
  the category in the card's own file, if it has one; otherwise it lands in
  *Other*. Adding a line to the rules list fixes it permanently. When the
  built-in rules learn a merchant (PG&E paying as "PGANDE WEB ONLINE", Duke
  Energy, Lowe's), rows already stored in Other are re-read on the next
  start; a category you chose yourself is never touched. The card's own
  category isn't kept, so for rows imported before 1.6.9 bring the same file in
  again: nothing is added twice, and what was in Other is sorted.
- **"Unusual" needs a usual.** A category is only flagged as running high
  once there are two full months to compare against; with one, it would be
  measuring against a single month. Until then the Overview says what it
  can't check yet rather than "All clear", and the category comparison says
  what it compares with ("vs last month, the only full one so far").
- **Recurring detection needs history.** Three charges normally, or two for
  annual plans, bills that come twice a year and estimated tax (marked *seen
  only twice so far*). A brand-new subscription won't be spotted until it has
  billed a few times. Property tax in two halves is expected once both
  have been paid. A yearly bill paid only once isn't known to be yearly, so
  the second one comes as a surprise.
- **Pay in 4 shows from its second payment.** The first looks like any other
  purchase, so the three still to come aren't expected until the next one is in.
  A first cash advance has no earlier one to say when it's paid back.
- **Balances are only as good as the source.** An imported statement with a
  running Balance column (Chase's does) sets the account's balance, and so
  does a [Quicken file](CONNECTING-ACCOUNTS.md#quicken-files). Citi's
  card CSV and Fidelity's activity download carry none, so those accounts
  read "balance not known" and net worth names them as left out ("net worth,
  without Citi Custom Cash and Fidelity ····5678") rather than counting them
  as zero. Fidelity's Positions download fills its value in; a card's is
  typed from the bank's site once and carried forward through the rows
  imported after it, so a charge still pending when you typed it, which
  posts later under an earlier date, is missed by both. Type it again now
  and then. A synced card in credit still reads as debt: providers disagree
  on the sign of a card balance, so only a figure you typed is trusted to
  mean "owed" when positive.
- **Downloads are capped, and the cap is silent.** Chase and Citi put at most
  1,000 transactions in one download and drop the oldest past that; Fidelity
  gives about 90 days at a time. A file of exactly 1,000 rows is flagged as
  probably cut short, and a hole between two downloads is named, but rows a
  bank never put in any file can't be noticed. These limits come from guides
  written by others; none of the banks publishes them.
- **Everything counts only what has been imported.** With files a week or more
  old, the Overview says so and holds back what's safe to spend and the month's
  projection rather than reading them off a month missing its latest weeks;
  the rest of the page still describes the data as it stands.
- **Income is a typical month, not an average.** It is the median of the last
  three whole months, so one bonus doesn't set it. Paid every two weeks, that
  is two paychecks: the two months a year with a third read as a good month,
  and the allowance sits about a thirteenth below your yearly average, on the
  cautious side. Set your income in Settings to use a different figure.
- **Twice a month needs five paychecks to tell apart from every two weeks.**
  Until then pay on the 1st and 15th reads as every two weeks, and the next
  payday can be expected a few days early. A paycheck is called late only
  when the account it lands in has rows from more than five days after it
  was due, so an import that hasn't reached payday yet never says so.
- **An account you've left is quiet only once it's empty.** Emptied to $0.00,
  as the bank's own file shows, it isn't asked about again. If its file gives
  no balance (Citi's don't), the app asks for its latest weeks for up to four
  months; removing the account takes its history with it, so leave it be.
- **Citi's checking and card files have the same columns.** Checking is told by
  Citi's own words on its rows ("ACH Electronic Debit", "Debit PIN Purchase").
  A file with none of them is read as a card; Accounts & data changes that.
- **A move is noticed once the old rent is five days late.** Until then the old
  amount is expected, since nothing says you won't pay both. Rent in two homes
  at once is two bills. A deposit you pay counts as an extra in the month it
  leaves, and one handed back comes off Housing in the month it arrives.
- **A new job's pay is judged from very little.** One smaller paycheck is taken
  to come as often as the old pay did, so if the first is for part of the time,
  or the new job pays monthly, the figure is off until the second.
- **Pay that stops is noticed ten days after it was due**, or fifteen if it
  comes monthly. Until then the old figure stands. Severance looks like pay,
  so it puts this off. Unemployment pay counts once it has come twice.
- **A return is matched only when it is certain**: the same merchant, card
  and amount to the cent, within 90 days. A partial refund, or a return
  credited under a different name than the purchase, counts in the month it
  arrives, and can make that month look cheaper than it was.
- **Work costs paid back are known by the bank's words.** "EXP REIMB",
  "EXPENSIFY" or "CONCUR" isn't pay: it comes off Travel, in the month of the
  last travel you bought before it. All of it comes off Travel, though some was
  meals and rides. If your employer's line says something else ("AP PAYMENT"), it
  counts as income until you file it under Travel; after two, the app offers to
  do the rest. Until a trip is paid back, it counts as your own spending.
- **A check has no payee.** Chase's file says "CHECK 1043" and nothing more,
  so it lands in Other until you recategorise it. One for the same amount
  each month is taken for a bill, and as rent from $400 up, and asked about.
- **Pay by wire isn't counted by itself.** An incoming wire could be a client or
  your own account elsewhere, so it stays a transfer until you file it under
  Income.
- **Zelle, Venmo and Cash App payments wait for your answer.** A bank file
  can't tell a payment to a friend from one to your own account elsewhere, so
  they stay out of spending until you say, once per person, on the Overview.
  Money that comes in the same way waits too, and is asked about once someone
  has sent you $200 more than you sent them; less than that stays uncounted.
  The question says how much is waiting, and when it comes to a tenth of your
  income or more, no daily figure is given until you answer. A person has one
  answer: a flatmate who pays you for rent and for power has both come off
  Housing unless you change a payment in Transactions. The answer goes by the name on the
  bank's line: a payment that names nobody ("VENMO PAYMENT") shares one answer
  with every other like it, and two people with the same name share theirs. A
  payment to a name that reads as housing ("… MGMT", "PROPERTIES", "LEASING",
  "APARTMENTS") counts as Housing without asking.
- **"Left by payday" is an estimate.** It is the balances the app knows, less
  the bills it expects and a usual month's everyday spending for the days
  between. A bill it hasn't seen three times yet isn't in it. One due since
  your last download, or a few days past its day, comes off until it's seen to
  leave, and pay due since then counts as arrived. A regular transfer to
  anywhere but checking or savings here comes off too, once the same amount has
  gone out three times; change the amount and it has to be learned again. A
  card payment is in it,
  once you've paid that card about monthly three times running: around its
  usual day, for what was bought up to the closing day your past payments
  point to, or your usual payment when they don't point to one. The app can't
  see your statement, so go by the bank for the exact amount and due date.
- **Only a file with balances can be checked by itself.** Chase checking gives
  one after every row. A Quicken file gives only the latest one, so the check
  starts with the second file for that account. Citi's and most cards' CSVs give
  none, so for those the statement is the check. It says by how much and between which days, not
  what: several missing rows show as one net amount.
- **A statement check compares totals.** It can name the one charge that
  explains a difference; two or three that add up to it, it can't.
- **A transfer is matched by amount and date.** With vague wording on both
  sides it is asked about, not assumed, and counts twice until you answer. It
  goes unnoticed if a fee made the amounts differ, it took more than four
  days, or only one of the two accounts is in the app. Change such a row to
  Transfer yourself.
- **It can't see cash.** ATM withdrawals show as *Cash*; what happened next is
  invisible.
- **"Unused" only covers what leaves a trace.** Memberships with companion
  spending can be judged; a streaming service cannot. The app never pretends
  otherwise, which is why the savings figure excludes them.
- **It cannot cancel anything for you.** No app can, without your login at each
  merchant. It gets you to the cancel button and verifies the outcome.
- **Synced data is only as good as the Bridge.** SimpleFIN refreshes from its
  aggregator on its own schedule, so syncing more than once or twice a day
  gains nothing, and a bank that needs re-authenticating must be fixed there.
- **Sharing is one install, not a cloud.** Two people at one kitchen table
  share these books with their own passphrases. Two people on two laptops do
  not — there is no sync service, which is the point and also the limit.
- **Migration covers four apps.** Mint, YNAB, Monarch and Copilot. Anything
  else falls through to the generic CSV importer, which keeps the date,
  description and amount but not categories or notes.
- **Chase, Citi and Fidelity formats come from reports, not documentation.**
  None of them publishes its export layout, so the parsers are built from published
  import guides and reported files and tested against samples of those; a
  changed layout shows up in the import note. Fidelity positions are a
  snapshot as of the download, not history. The same goes for Bank of
  America, Wells Fargo, Amex, Discover, Capital One, Apple Card and US Bank,
  tested against samples built from those reports, not real downloads.
- **Past net worth is an estimate until the app has watched it.** Earlier
  months are worked back from today's balances through each account's own rows, so a
  market rise or fall, a change in a house's value, or a transaction never
  imported is missing from them. They are dashed and labelled, and stop at
  the month the newest-starting account's history begins. A row you've hidden is
  missing from them too. Where an account here
  has a balance but no rows for that month, money sent off is taken to have gone
  there, unless the bank's words say otherwise ("to SAV ...9876", a Zelle).
  Money sent to an account that isn't here is outside net
  worth, then and now, until you add that account.
- **Goals not tied to an account share one pace.** Without an account to
  follow, every such goal is measured against all the money moved into
  savings, so two goals can each look on track on the same $500. Tie each to
  its own account to keep them apart.
- **A file with no header is read by guesswork.** Wells Fargo's is: the column
  that is mostly dates, the first that is mostly money, the longest text. A
  headerless file from anywhere else with two amount columns takes the first.
- **A bank file says nothing about which of your accounts it is**, beyond its
  name. Two downloads that are both `stmt.csv` land on one account; rename one
  before importing. The other way round, a second account named like a copy
  of the first ("Savings 2" beside "Savings") joins it; rename the file, or
  the first account, before importing.
- **Towns are dropped from merchant names by pattern, not by a gazetteer.** A
  trailing state code goes, and so does the town before it when a store number
  or web address marks where the name ends, or when the town opens with a word
  like *San* or *New*, or is one of about 80 large US cities. A small town with
  no such marker stays ("JOE'S DINER WINSLOW"), and the merchant then differs
  from the same shop seen elsewhere. **Rename** joins them.
- **Exchange rates are daily, not intraday**, and only for pairs you have a
  rate for. No receipt attachments.
- **The investment mix is read from names.** "Vanguard Total Bond Market"
  is bonds and "Apple Inc" a single stock, but a fund with a name that says
  nothing ("Growth Portfolio II") or an unfamiliar ticker shows as not known.
  A stock-and-bond fund isn't split into its parts, and an individual company
  isn't sorted into US or international.
- **Investment return is against cost basis**, which is what a brokerage
  statement means by it — not a time-weighted return. That needs every
  contribution priced on the day it landed, which SimpleFIN doesn't reliably
  report, so it isn't claimed.
- **It is not financial advice.** It reports what your own data says. It
  doesn't follow the news or the markets, and never says to buy or sell.
- **A desktop notification needs a desktop.** The server has to be running as
  you, in a graphical session. In Docker there is no Notification Center and no
  `notify-send`, so there are none. **Send a test** in Settings
  proves it either way.
- **Out-of-band notifications are checked hourly** (`SSF_NOTIFY_MINUTES`), and
  a sync raises them immediately on top of that. A flag that becomes true at
  10:05 is not necessarily delivered at 10:05.
- **A locked app does not notify.** Alerts are computed from decrypted data,
  so with a passphrase set and the vault closed — after a restart, say —
  nothing is delivered until you unlock it. That is the encryption working.
- **Forget the passphrase and the recovery key, and the data is gone.** That is
  what encryption at rest means. Write the recovery key down.
- **Without a passphrase, the key is kept beside the data.** Anyone signed in as
  you can open it, and so can anyone with a copy of the whole folder: a backup
  of the computer, or a stolen disk that isn't encrypted. If that matters
  to you, set a passphrase. A backup made before you do
  [still opens what was in it then](SECURITY.md#how-your-data-is-protected).

