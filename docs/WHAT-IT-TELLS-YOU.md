# What it tells you

The reports, the flags, and the reasoning behind each one. This is the long
answer to "what does this app actually do"; for setting it up and getting
around, read [INSTRUCTIONS.md](INSTRUCTIONS.md).

Related: [connecting accounts](CONNECTING-ACCOUNTS.md) ·
[security](SECURITY.md) · [limits](LIMITS.md) ·
[system design](SYSTEM-DESIGN.md)

---

**The greeting** — the Overview opens with "Good morning." and how the month
is going in one line: "You have $2,393 left to spend in December, with 8 days
to go", or how far over you are. It gives no figure it has no grounds for: with
too little history it says only what has been spent, and with nothing added for
a week or more it says the month can't be judged yet.

**The month so far** — total spent, split into essentials and discretionary,
against the allowance your income and living expenses actually leave. Plus one
number that answers the real question: *how much can I spend today?*

**Trends** — six months of spending, essentials versus everything else, with
each month's total over its bar and income as a dashed line. The line under
every chart says the figures for the month or point you point at, tap or tab
to (each chart is one stop for Tab; the arrow keys go along it): "September 2026: $3,183 spent ($2,975 on essentials, $208 on extras),
$6,400 came in". The net-worth line is labelled where it starts and where it
is now. Categories are compared against *the same days* of previous
months, not a prorated average — so rent paid on the 1st doesn't show up as a
40% overspend on the 22nd.

**Bills and subscriptions** (their own screen; the Overview shows the next three under *Coming up*) — split three ways, each with its true monthly and
annual cost: **subscriptions** (a steady charge for something you chose),
**bills** (housing, utilities, insurance, debt, childcare, fees, or another
essential at a steady price), and **regular spending** (the weekly shop, a
lunch spot, gas). The last group recurs but isn't committed, so its last
column says when you last went ("Dec 17 · 3 days ago") where a bill says
when it is next due ("in 12 days", "today"); a skipped week is not "7d late".
When it was
counted as "fixed bills", a checking account and one card showed $37,224 a
year of bills, most of it groceries and salads. The detector allows for a single price step,
which is how it catches:

- price increases that hide inside normal variation (Netflix $15.49 → $17.99)
- free trials converting to full price ($4 → $17)
- annual plans about to renew, from just two charges a year apart
- genuinely redundant services — four video streamers, two gyms — grouped by
  *kind* of service, not by category label
- bills like electricity that recur reliably at a varying amount, kept separate
  so they don't generate false "price rise" alerts. A charge that has been the
  same to the cent and then changes once is a new price straight away
- regular spending (the weekly shop, gas, a lunch spot) is never given a price
  rise or a trial: a few bigger weeks once read as "Trader Joe's raised its
  price 28%", and with auto-queue on it was queued for cancellation. Its usual
  amount is the median of recent visits. Groceries and fuel are regular
  spending by category; anything else is when its charges are rarely the same
  to the cent, as a lunch spot's never are and a subscription's always are.
  A steady charge of $100 a month or more to someone the app has never heard of
  is a bill, not a subscription: a small daycare or a lease sooner than
  something to cancel. File it under Subscriptions if it is one.
  A new habit doesn't raise "New recurring charge … worth deciding on now".

A merchant is one merchant across its branches: a store number after "#"
("MACY S #12", "#0412") is not part of the name. Stored rows are re-keyed
once (rules version 7), and names you've given the merchant follow.

**Flags** — the things worth acting on:

| Flag | Fires when |
| --- | --- |
| `over_budget` | discretionary spending has passed the allowance |
| `overspend_pace` | you're ≥15% ahead of what these days normally cost, *and* through the allowance faster than through the month (or heading for over 80% of it). Ahead of your usual with most of the allowance unspent is not a budget problem; a category spike says what is unusual |
| `low_runway` | the budget runs out before the month does. It gives what has really gone out a day, not the budget's daily share |
| `large_purchase` | a single purchase above your threshold, escalating if it eats >35% of the month's allowance |
| `category_spike` | a category is well above its own norm for this point in the month, not counting a purchase already flagged on its own |
| `price_increase` / `trial_converted` | a recurring charge went up |
| `new_recurring` / `annual_renewal` | a new commitment, or one about to renew; a new one that costs more a year than a single purchase it takes to be flagged as large is raised as worth checking |
| `overlapping_subscriptions` | two or more services of the same kind, leaving out any you've marked cancelled |
| `subscription_load` | subscriptions have taken over too much of what you have for extras |
| `duplicate_charge` | identical same-day charges — usually a double-bill |
| `new_merchant` | a first-ever charge, large enough to be worth recognising |
| `fees_charged` | bank fees this month (usually refundable if you ask); foreign transaction fees aren't, so they're left to *Ways to save* |
| `interest_charged` | card interest in the last 35 days, with what it has cost over the year. It isn't in `fees_charged` or *Ways to save*: a bank gives a fee back if you ask, and stops charging interest when the balance is paid |
| `income_missing` | a paycheck that lands on a regular cadence hasn't, in rows from after the day it was due (an import that stops before payday says nothing) |
| `income_changed` | a new job, or the same one, pays a different amount from before. See [When your pay or rent changes](#when-your-pay-or-rent-changes) |
| `income_stopped` | regular pay is ten days or more past due (fifteen when it comes monthly), in rows that run past the day, and no other paycheck has taken its place. See [When pay stops](#when-pay-stops) |
| `card_missing` | an account here pays a credit card that isn't here, so what was bought with it is counted nowhere. It asks you to add the card or to count its bill instead, and can't be dismissed: dismissed, it left "$1,150 a day safe to spend" beside a $1,705 bill no total showed. Counted, each payment to that card is spending under *Card bills*, until another card is added and its purchases can count instead. While it stands, the Overview shows what's been spent rather than what's safe to spend, and Reports doesn't say "kept". Not said when it can't be told: the cards here don't have rows from both sides of the payment, or don't list payments |
| `missing_rows` | a bank file gives a balance after every row (Chase checking does), and in the last hundred days that balance moved more than the rows here explain. It says between which days and by how much, and goes by itself once those days are added. Money that left this month is said beside the main figure too. An account a bank connection fills isn't held to this |
| `spending_streak` | a category has run well above its own normal for a fortnight |

**Investments** — if a brokerage or retirement account is connected, the
Investments tab combines every position across accounts (you own 520 shares of
a fund, not 420 in one place and 100 in another) and shows how far each is up or down on what you paid (the gain not yet taken)
against cost basis, allocation, and your largest position. A holding whose
cost basis the provider never sent reports no return rather than appearing to
be up by its entire value, and the amount excluded for that reason is stated.
Its cost reads "unknown · add": enter what you paid, from an old statement or
the transfer paperwork, and it counts in the gain, marked "entered". An
entered cost only fills a gap; a cost the brokerage reports always wins.

When the largest position is a fund, the tile says so and names the single
company you hold most of ("a fund; the most in one company is AAPL, 19.8%"):
a total-market fund at 36% is spread over thousands of companies, and one
company at 20% is the concentration worth seeing.

It also gives the mix: stocks, bonds, cash and the rest as one line ("Stocks
83.7% · Bonds 11.4% · Not known 4.9%" on the demo), then class by class with
the positions in each (US, international and global stock funds, individual
stocks, bonds, cash and money market, stock-and-bond funds, real estate,
gold and commodities, crypto). No provider sends an asset class reliably, and
looking one up would mean sending your tickers somewhere, so each holding is
read from its name and a list of the commonest tickers. A target-date fund
is a line of its own because it holds both stocks and bonds. Anything the
name doesn't place is "not known", never guessed into stocks. On the
Overview, with more than one account, each recent row names its account, so
the two halves of a card payment can be told apart.

**Spending runs** — the monthly rules compare whole months, which means a run
that starts on the 20th stays invisible until the 1st, by which point it is
history rather than something you can still change. A rolling fortnight is
checked against the same categories' own recent norm, so *"you're spending
more on Dining lately: $630 in 14 days"* arrives while the month is still
live. Recurring bills are excluded: rent is one charge a month, so in any
fortnight it is either the whole amount or nothing, and against an average it
would read as a 200% housing spike every month forever.

**And what to do about it.** Every flag that implies an action carries the
arithmetic for taking it, worked from your own figures — not general advice:

> Where it went: DoorDash $441 (12 times), HelloFresh $72 and Sweetgreen $67
> (3 times).
> DoorDash was about $37 each time. Going a little less often will do more than
> spending less each time.
> You've already spent $210 more than a usual month's dining. Anything else this
> month adds to that.

**Cents only where you'd look them up.** One charge is given as it stands on
your statement ("$1,284.99 at Best Buy", "from $15.49 to $17.99"). A total, an
average or an estimate is in whole dollars ("$574 a month, $6,883 a year"),
unless it's under $10. What the flag already says isn't said again in the advice
under it.

The list adds up to the figure in the flag: a refund this month comes off it
("Nordstrom $240, Macy's $180 and Amazon $61, less $45 Amazon gave back" for
$436 of shopping).

**Said in everyday words.** Dates read "Dec 18", with the year only when the
date is more than about five months away ("Jul 4, 2027", "Jun 8, 2025"), so
a charge next week in January reads "Jan 4", on every page and in the alerts, where they
had read "2026-12-18". Schedules read "every 2 weeks" and "twice a month" in
the alerts too ("Charged every month, that's $24 more a year", not "At its
monthly cadence"). The page avoids finance words: *extras* for what
you choose to buy (not "discretionary"), *what you have for extras* for what
there is for them each month (not "allowance"), *a usual month* (not "your 3-month
norm"), *how often: every 2 weeks* (not "Cadence: biweekly"). A flag reads
"You've spent 5× your usual on shopping this month", then "$436 so far this
month. A usual month is about $88 all told (going by your last 3 months)",
where it had given the same figure twice and called it a norm.

A pace warning gives the dollars-per-day that lands the month on budget and
names the one category worth cutting. A duplicate charge explains the
chargeback. A price rise gives what it adds in a year, and under Ways to
save, how to look for a cheaper plan before how to cancel. Each step is a sentence or
two in the words you'd use yourself. A flag that only
measures something gets nothing, because an advice block on every row is the
noise this is meant to cut through.

The advice is headed for what it is: "How to calm this down" for spending
running ahead, "How to get it back" for a double charge or a charge after
cancelling, "What to check" for a name you don't know, "If it wasn't meant"
for a large purchase.
The notification summary counts them as "1 thing to look at", not "1 flag". A habit reads "Sweetgreen: about 4 times a month", not "3.7 a
month".

A utility or insurance bill that went up is not treated as a subscription.
There is no "cancel subscription" setting and no app store behind it, and an
electricity bill moves with use and season. It is still raised in Ways to
save, which says to check whether the rate itself went up, with advice about the plan or tariff
(or a re-quote, for insurance) instead of where to cancel.

Every flag carries the evidence that produced it and can be dismissed. Each
is one line, what it is and when, and opens to say what it means and what to
do. The three most pressing show, with a red dot only on what to see to
first; any more wait behind one line ("5 more, no rush"). Going over for the
month is said at the top of the Overview, with what would help under the
figure, so it isn't a flag there as well.

**Each thing is said once.** A price rise, a converted trial, an annual
renewal, an overlap or bank fees that *Ways to save* already lists, with
how to cancel or get the money back, fold into one line under *Worth a look*
("See how to keep about $4,045 a year") that opens that screen, rather than
being said twice.
They still send notifications; urgent flags never fold. Likewise a $1,285
purchase flagged on its own is left out of its category's spike, so one
television isn't reported again as "Shopping up 2,496%".

## The app

Eight screens, reachable by keyboard (`o`, `b`, `s`, `w`, `t`, `n`, `i`, `r`), by a link
that reads like the tab (`#overview`, `#ways-to-save`; case and dashes don't
matter, and the older `#dashboard` still works), or from the command palette
on `⌘K`. Investments appears only when an
account actually reports holdings. `/` searches transactions and `?` lists
the shortcuts. A letter does nothing while a dialog is open, so typing
behind Settings doesn't switch the screen under it.

The palette finds more than screens. A shop's name answers what it costs:
"trader" gives "Trader Joe's · about $372 a month · $326 this month" first,
rather than five charges there, and opens them all. A category name offers
that category this month, with the figure ("Groceries this month · $326 so
far · usually $366"), or every month. Any two letters offer
a search of the whole history, not just the recent rows. Each opens
Transactions with every other filter cleared, so an earlier filter doesn't
quietly narrow the answer. Actions that can't apply (Lock with no
passphrase, Investments with no holdings) aren't offered.

With nothing imported yet, the Overview is only the way in (import, connect,
or try the demo). Before, it showed a page of $0 under an "All clear" it had
no grounds for. Under the app's name it says "nothing imported yet" rather
than "0 accounts". The other screens say
what will be there and link to adding a download: Budget "No budget yet"
(not a "Use these as my budget" button over an empty list), Transactions "No
transactions yet" (not "nothing matching"), Net worth "Nothing to add up yet"
(not "$0 net worth"), and Reports' merchant list a sentence instead of an
empty card.

After a first import of a month or two, the app says what it can and can't
tell yet. Category spikes wait for two full months, so one November of
groceries doesn't make December "up 132%". A first month that starts after the
7th isn't a usual month: a card's last 30 days begin on November 27th, and
those four days made most of December "new this month" and a budget of $165.
It is charted, and nothing is compared with it. "Worth a look" says "Early
days" and why, instead of "All clear", Ways to save says "Too early to tell"
instead of "Nothing to cut", and both offer to add older statements. Charts
start where your history does, Net worth with no balance known shows only the
box to type one in, a weekday is named only after ten purchases over three
weeks, and the category comparison names its basis.
Bank lines that drop an apostrophe read properly ("TRADER JOE S" is Trader
Joe's, "LOWE S" is Lowe's), and PG&E's "PGANDE WEB ONLINE", Duke Energy,
Southern California Edison and other large utilities are Utilities.

On a phone the top is one line: the name and a magnifying glass for Search.
Overview, Budget, Bills and Activity (Transactions) run along the bottom, each
with a small picture and a word, always in reach of a thumb. **More**, beside
them, has the rest: Ways to save, Net worth, Investments, Reports, Accounts &
data, Settings, notifications, and light or dark. In Ways to save the yearly figure and buttons go under the text. On a window too narrow for
the name, the sections and the buttons in one row, the sections take a row
of their own under them. A popup closes with a tap. Bills and subscriptions are a row each, "every
month · next Jan 8" under the name and what it costs a month beside it. A fixed monthly charge gives its price there
exactly ("$17.99"); one that varies says "amount varies"; a weekly or yearly
one adds what each charge is ("every week · $71.94 each time"). The transactions filters
wait behind **Filter** beside the search, saying how many are on, and stay
open while any is. Transactions are two lines each: the name, then
the account and category, which wrap rather than being cut short, so the
category, which is the control for changing it, is never hidden behind "…". Holdings are a row each too: the name, the shares and what was paid under it,
and what it is worth and how far up or down beside it. Charts are drawn at the width they are shown at, so their
labels stay readable on a phone instead of shrinking with the drawing; a
twelve-month chart labels every third month there.

**Overview** — one figure for the month, what to act on, where it went and
what's coming up. The figure is what's safe to spend a day, or what you've
spent on extras once you're over, beside what you had for them. Today is one
of the days it is shared over, and it is rounded down: spend it every day until
the month ends and you never pass what's left (shared over the days *after*
today, $838 on December 28 read "$279 a day", $1,116 by the 31st). On the last
day it is simply what's left. The whole sum
opens under it, a step to a line: what comes in, what essentials and savings
take, what is held back for bills that don't come every month, what that
leaves, and what is spent. Figures said together add up as
they are shown ($3,205 out of $1,171 is $2,034 over), and an account's balance
is given to the cent, to hold against the bank's. Money sent to people this
month isn't counted until you say what it was, and the figure says how much. The biggest ways to save, month by month and recent
activity wait behind one line at the foot, which stays open if you leave it
open. When
nothing has been imported for a week or more, the month's figure says so. With
nothing of this month in at all, the card says how far your data goes instead
of "$0 spent", and which accounts to download and from what day. If one
account is up to date and another isn't, it names the one that's behind; that
goes by the account's own habits, so savings that move once a month aren't
chased after two weeks. An account whose balance is dated this week is up to
date, however long ago it was last used. A bill due after the download ends is "not added
yet", never late. Without it, January 3 with nothing imported since
December 19 read "$0 spent, $121 a day safe to spend". Until the data
catches up, no daily figure or month-end estimate is given, rather than ones
read off a month missing its latest weeks, and the Budget line adds "nothing imported after …". The
allowance bar turns red for the part spent past the allowance. *Where it
went* compares a category with usual once, in money ("$1,294 more than
usual"), in amber only at half as much again or more, and says nothing when
it is about usual. In flags, a rise past tripling is written as a multiple ("6× your usual") rather than a
percentage nobody can picture ("+499%"). A category with nothing in the last
three months is marked *new*, and one that normally lands later in the month
(fuel, say) says "mostly comes later". Five show, and the rest wait behind a
line that adds them up. Every category there opens its transactions for the month.

**Budget** — an envelope per category. Leftover carries into next month and so
does overspend, which is the difference between a budget and a report. Pacing
comes from how a category *actually* behaves: rent leaving on the 1st is not
"300% ahead of pace". Spending outside the plan is listed rather than hidden,
and a first budget can be generated from your own median spending. An
envelope shows what is left and, once it is a dollar or more, what that is per
day. A used-up envelope says "all used" rather than "$0 left · $0/day". A
rolling envelope says where its balance goes: "$42 left, the rest carries
into January", or "$371 over: January starts $261 short" rather than just
"$371 over". The suggested budget also says how much of the income left over
is already going to savings each month.

The generated budget is a starting point, not a package. Each suggested figure
can be changed and each category unticked before adopting, with the total
against income updating as you go. Once there is a budget, the screen opens
on one answer, "$253 over" or "$1,120 left", with what was spent of what was
planned and how many categories are over, then a bar per category. The
amount boxes and Remove wait behind **Change amounts**, where **Add a
category** budgets one with nothing spent in it yet, such as a trip or
presents. Emptying
an envelope's box puts its figure back rather than budgeting $0. Amount boxes
take any figure: they used to step in tens or whole dollars, so the browser
refused $75 for a budget or $183.27 for a hand-kept balance.

**Names.** A row shows the name people use, not the bank's text:
"TST* SWEETGREEN" is *Sweetgreen*, "AMAZON.COM*M12KD" is *Amazon*,
"STARBUCKS STORE 8871" is *Starbucks*. Payment processors' prefixes, reference
codes, store numbers, web addresses, towns and the bank's own wording go, and
brands keep their own capitals (DoorDash, PG&E, iCloud). A brokerage row is
named by what happened: "YOU BOUGHT FIDELITY ZERO TOTAL MARKET INDEX FUND
(FZROX)" is *Bought FZROX*, and Fidelity's dividends, deposits and
contributions read *Dividend from SPAXX*, *Deposit* and *Contribution*. A name you gave a
merchant is used as you wrote it. Flags, Cleanup, habits and coaching use the
same names. The bank's text is never changed. Search finds a row by anything
it shows, ignoring case and punctuation: the name ("trader joes" finds
"TRADER JOE S #123", "bought fzrox" the Fidelity buys), your name for the
merchant, the bank's text, the category, a note, a tag, or the amount
("899.99", or "$899" for any amount from $899 to $899.99). It used to check
only the bank's text and a generic cleanup of it, so a name the app showed
could fail to find its own row. Export writes the bank's original text, and on
a wide screen it sits small beside the name, for matching a statement.

**Transactions** — search, filter by category, account (once there is more
than one: each row then says which account it is on, so the two sides of a
card payment can be told apart), and any month in the history
(named and grouped by year, with how many rows each holds), paginate (the count
says which rows you are on: "1,774 transactions · showing 101–200"). Once anything is
filtered, the count also says what the matching rows add up to across every
page, money out and money in kept apart: "25 matching · $811.21 out" for
Dining in December, the same figure the Overview shows. Where a refund or a
return changes what was spent, it leads with spending counted as the Overview
counts it, so the number you clicked is the number at the top: December's
Shopping opens on "$435.51 spent, after $45.20 back · $899.99 back for what
was bought in November, counted there", where it had said "$480.71 out ·
$945.19 in", and November's on "$66.93 spent, after $899.99 returned in
December". Pay and transfers among the rows keep their out and in. Rows in another
currency are left out of that sum and the line says how many. Click a row's
category to change just that row, or select rows to recategorize or hide in
bulk. Either way counts as a correction: move the same merchant twice and the
app offers to make it a rule. Hidden rows leave every report, and the count
line says how many there are ("3 hidden"); click it to list them and bring
any back. Split one charge across categories (the parts must sum to the
whole). Notes, tags, merchant aliases, and manual entry for cash the bank
never saw: **Add transaction** (**+ Add** on a phone, beside Filter) opens a
form with a label over each box; pick **Spent** or **Received** and type the
amount, no minus sign. The goals form is labelled the same way.
A search or filter that finds nothing offers **Show everything**.

**Net worth** — one figure, then what makes it up in a sentence ("You own
$101,853 and owe $1,863."), including things with no feed: property, a
pension, a car, a loan. Grouped, charted from a daily snapshot, with debt
payoff projected from repayment actually observed rather than a promise.
With no pay in any account here, the past isn't estimated: only spending would
show, and net worth would seem to fall every month.

Months before the first snapshot are estimated, so imported history draws a
line from day one: each balance counted today, less what its own rows brought in
and took out since the month ended. With no row missing, that is the bank's own
closing balance. Money sent to an account that isn't here had left, so it counts
as gone, and the page names where it went: "This leaves out what you've moved to
Fidelity, because that account isn't here." Sent to one that is here with only a
balance (one you typed, or a Positions file), it changed place, and nothing moves.
Estimated months are dashed, the note says so, and a snapshot replaces the
estimate for its month. The scale runs over the range net worth moved in, with
the line labelled where it starts and where it is now, so a rise of a few
percent is visible. Each end figure sits on the side the line leaves from,
under the start of a line that climbs, so it never runs along the line. An account with no balance is never counted as zero. The
headline says which way it would move the figure: "at most" while a card's
balance is missing, "at least" while savings are, "counted so far" with both.
Right under it is the list of balances to add, each with a box to type the
figure into, once (a Citi or Fidelity card export carries no balance): rows imported after that
day are carried onto it, so it moves with what you spend and pay. A return or
an overpayment that takes it below zero leaves the card "in credit: the card
owes you", counted with what you have rather than as debt. Until it is, the totals at the
top say so, naming everything left out, owned or owed: "net worth, without
Citi Custom Cash and Fidelity ····5678", then "Counted so far: $20,874 owned.
What you owe on Citi Custom Cash isn't known yet." rather than "$0". A Fidelity account known only
from its activity download points to the Positions download, which fills in
its value and holdings, rather than asking for a typed figure. Debt payoff uses balance
snapshots where there are some. For an imported card it uses the card's own
payments and charges, so a card cleared every month reads "paid in full each
month" instead of a debt to clear. In
*Accounts & data*, an account is "not updated lately" only when neither its last
transaction nor its last reported balance is from the past week. A savings
account or brokerage that reports a balance but no rows reads "balance only",
not "0 transactions · last never · stale".

Net worth's **Kept by hand** card adds one: what it is, its kind, and what it's worth, the label turning to "Owed" for a loan or mortgage. A balance you keep by hand (a flat, a pension, a car) is only as current as
the day you typed it. Past three months it shows its age instead of a date
("set 7 months ago"), and a line under the list says net worth is counting it
as today's. It is still counted: an old figure is closer than none. Clearing
the box keeps the old figure rather than saving $0, and removing one asks
first, with its name and amount.

**Investments** — every position combined across accounts, how far it is up or down on what you paid
against cost basis, allocation, best and worst, and value over twelve months.
Positions with no cost basis are counted in the value and left out of the
return, with the amount excluded stated, until you enter what you paid. Percentages carry one decimal
throughout, so "-4.0%" lines up with "+29.0%".

**Reports** — opens with the answer: "You kept $6,811 over 12 months, 11% of
what came in." In the first week of a month the whole page is worked out to the
end of the month before, and says so, so on January 1 the twelve months are the
same twelve as the year in review. Under it, up to
twelve months of cash flow, starting at the first month with data rather than
drawing empty months before it; press a month and it is read out under the
chart. Then this month against
the same month last year (compared through the same day; until that month is
imported it names the month it needs, "December 2025", with a link to add a
download that reaches back that far), spending by weekday,
merchants ranked over six months (each opens its transactions), and a year in
review. The merchant ranking counts as the months do too: a refund comes off
the merchant it came from and a purchase given back drops out (a returned
$899.99 TV had ranked Best Buy third), while "6 times · $79 typical" is the
purchases themselves, before any refund. The year in review opens on the year running, except in January,
when it opens on the year just finished (on New Year's Day it had read "No
spending recorded in 2027" and hidden 2026). It covers any year in the
history, picked from a list,
and says which months it rests on: "2026 so far", "2026 so far, from June,
when your history starts", "2025", or "2024, November and December only" when
the history starts partway through. Beside the total it shows spending a
month, the figure to compare between a part year and a whole one; in the year
still running it averages the whole months only, as cash flow does. Its spending is counted as cash flow
counts it, so the two agree over the same months: a refund comes off what it
came back to, a return counts in its purchase's month, and work travel your employer pays back
counts in the month of the trip (it had added
purchases only, $45.20 more than the chart for one Amazon refund). What was
kept says how much of it went into savings or investments ("you kept $21,449,
$3,500 of it in savings or investments", or "all of it"). The five largest categories show,
and the rest open from one line. Its "biggest one-off" leaves out bills, subscriptions and
anywhere charged in three or more months of the whole history, so it names the
television rather than the rent, even in a year the history only has two
months of. A year with no one-off says so rather than naming the rent.

The weekday view is a typical week of day-to-day spending. Rent, bills and
subscriptions are left out, because they land on whatever weekday the
1st falls (two Tuesday rent days had made Tuesday "the expensive day"), and
so is any purchase big enough to be flagged as large (one given back in full
was never spent, so it isn't counted among them). Groceries, gas and
transport stay in: you choose the day you shop, and leaving them out had made
a week of spending look like $57 beside a $100 weekly shop. The week is divided by
the weeks your data covers, not by the six-month window, so two months of
history isn't read as a third of the spending. A day is named only when it
runs at least a quarter above a typical day; otherwise the view says the
week is even.

### When pay stops

*Safe to spend* goes by a usual month's income, so losing a job used to leave
"$85 a day" standing for two months. Once regular pay is ten days or more past
due (fifteen when it comes monthly), with rows from after the day, it isn't
counted. What still comes in is, along with anything that has begun since and
come twice, such as unemployment pay. If that is less than essentials take, the
Overview shows how long the money in checking and savings would last instead:
that money, less what is owed on cards, over what essentials take beyond what
comes in, rounded down to a whole month. It counts essentials alone, and says so. An
income you set yourself stands. When the old pay comes back, so do the figures.

### When your pay or rent changes

A usual month is the middle one of your last three, so a new job or a rent rise
would take months to show. Instead:

- **A new job** takes the old one's place once the old pay is more than five
  days late and a paycheck of at least half as much has come from someone new.
  Less is counted from the first paycheck, taking it to come as often as the old
  one did; more waits for the second. The next payday is known from the second,
  when it comes every week or every two.
- **A raise or a cut** at the same job is counted once it has come twice
  running, if it changes your pay by more than 3%.
- **A rent or mortgage that goes up** is counted from its first payment; one
  that goes down, from its second. It isn't listed under *Ways to save*.

*How this is worked out* gives the new figure and the old one.

### When you change banks

The bank's own words are taken off before a payee is named, so rent paid as
"PARKVIEW APTS WEB PMTS" at Chase and "ACH Electronic Debit PARKVIEW APTS" at
Citi is one bill that carries on. Money sent between the two is moved, not
earned or spent. If the account pay now goes to has no balance here, *left by
payday* and the net worth chart ask for it instead of answering from the old
account: a closed Chase's $0 said "$3,415 short before payday" to someone with
$28,000 at Citi. An account emptied to $0.00 isn't asked about again.

### When you cancel something

A subscription that hasn't charged ten days after its day (twenty for a yearly
one), in rows that run past it, has ended: it leaves the totals, *coming up*
and any advice about having two of a kind, and is listed on Bills under *No
longer charging you* for about five months. If it charges again it goes back.
A bill waits about two months instead, since a late one is still owed.

If you press **I cancelled it** under *Ways to save*, it leaves at once: there is
nothing to wait for.

### When you move home

A usual month is the middle one of your last three, so after a move it would
stay a month at the old place for a while. Once the old rent or mortgage is
five days past due and someone else has been paid instead, the new one is used
straight away: in essentials, *safe to spend*, a suggested budget and *left by
payday*. A first payment for part of a month is left out of the pattern, and so
is a deposit coming back. *How this is worked out* says what your home is
counted at and what it was. A mortgage passed to another company for the same
amount simply carries on.

### Forecasting

Where the month *should land* is what has landed so far plus what normally lands in
the days that are left: a normal month minus a normal month's first N days. A
flat daily average missed timing. It treated essentials as "whichever is larger,
what has landed or a normal month", so on the 19th, with rent paid, it added
almost nothing for the groceries and late bills still to come. Essentials never
project below a normal month, so a rent that is late this time still counts.

An essential bill that comes less than monthly (estimated tax, car insurance
twice a year) is in no normal month, so it is counted in two other ways. Each
month **holds back** its share, a third of a quarterly bill, from what's safe
to spend. And the month it is paid or due in is forecast with all of it, on top
of a normal month. Before this, "$62 a day looks safe" was said ten days ahead
of an $1,850 tax payment.

*Does the money last until payday?* heads **Coming up**: "About $1,240 left by
payday, Jan 1", or "About $180 short before payday" in red. Under it is the
sum: what's in checking and savings, less the bills due before then and a usual
month's everyday spending (all of it, groceries included, less the bills
already counted) for the days between.

*Payday is pay.* Of the deposits that repeat, one counts as pay when it comes to at
least a tenth of a usual month's income, so $11 of savings interest on the 31st
isn't a payday.

*Regular transfers come off as well.* $1,000 to Fidelity on the 8th isn't
spending, but it won't be there on payday. The same amount leaving three times on
a rhythm is expected again, unless it goes to checking or savings that are here.
Each is listed in Bills under *Regular transfers*, "moved, not spent".

*Advances come off too.* Money from EarnIn, Dave, Brigit and the like is borrowed
until payday, so it is neither income when it comes nor spending when it goes
back. One not paid back yet comes off by the day and the amount earlier ones went
by, and is listed as "Pay back EarnIn". A first one has nothing to go by.

*Pay in 4 ends.* Each Klarna, Afterpay or Affirm purchase paid every two weeks is
its own plan: "2 payments left", then nothing. Read as one bill, the next purchase
was "Afterpay raised its price 31%", and payments were expected for good.

*When essentials take it all.* With nothing over for extras in a usual month, the
Overview says so, with what comes in and what goes out, in place of a daily figure.

*A bill stays in the sum until it's seen to leave.* Rent due since your last
download, or a few days past its day, still comes off, shown as "due Jan 2 · not
in yet". Pay due since the download is counted as arrived, and said: "and $2,650
of pay due since your last download".

*A card payment comes off too, when it is due by then.* It isn't spending (what
was bought is counted already), so no list of bills had it, and "$26,969 left by
payday, Jan 15" left out $2,171 going to Citi the day before. Paid from an
account here once a month, three times running, the next is expected on its
usual day. How much is worked out from the card's own rows: the closing day at
which what was bought matches your last payments, to within 6%, gives the bill
now due ("already spent"). When none does, or the card isn't here, it is the
middle one of your last three payments ("your usual amount"). What you buy on
that card leaves the bank in its payment, so until payday only what the bank
pays itself is taken off. The payment is listed in **Coming up** and **Bills**,
outside the yearly totals. A card with no such rhythm is as before: what you owe
on it is mentioned, not taken off.

With no balance known, or no
regular payday, there is no such line rather than a guess. On payday itself, pay
that is due and not in yet is counted, and the line looks to the payday after it.

*The first week of a month.* Every figure starts again on the 1st, so for seven
days **Where it went** also says how the last month ended ("December: $4,021
spent and $1,279 kept", with "so far" while its last charges may still be
arriving), and **Compared with last year** in Reports compares all of that month
instead of the first few days of this one. In January, **Year in review** comes
first in Reports, and opens on the year just finished.

Estimated tax is expected on its own four dates (January, April, June and
September 15, or the Monday after a weekend) once two payments have been made
for them. Those are two to four months apart, so no even spacing finds them.
Property tax paid in two halves, like December and April, is expected on both
dates. Social Security is expected on its own Wednesday (the second, third or
fourth), and two payments in one house are told apart by their size.

Monthly, quarterly, twice-yearly and yearly charges are expected on their own day of the
month (the median of the last three), not a fixed 30.4 days later. Counting in
days put rent paid on the 1st back on the 31st, so an over-budget month was
told another rent was "still to come". A short month clamps (a bill on the 31st
lands on February 28 and goes back to the 31st in March). A charge that posts a
few days early counts toward the next period, not the one after it. Pay on
the 1st and 15th is twice a month, not every two weeks: the two are about the
same distance apart, but every two weeks drifts through the month while twice
a month comes back to the same two days, so the next paycheck after December
15th is January 1st, not December 29th. A series is called twice-monthly only
when its two days fit it better than a 14-day step does. When a
month runs over, the advice adds up what is still to come before it ends,
counting a weekly charge each time it lands (a meal kit due twice is $143.88,
not $71.94).

### Transfers

Moving money between your own accounts produces two rows. Category rules catch
the obvious wording; a bank that says "ONLINE BANKING" on one side and
"DEPOSIT" on the other slips through, and then the app counts a transfer as
both spending and income. So when the same amount leaves one of your accounts
and reaches another within four days, and neither row says what it was, the
Overview asks, on a line under *Worth a look* that opens: **Did you move this
money yourself?** **Yes, I moved it** and
both count as neither, as will the next one like it between those two accounts.
**No** leaves them, and isn't asked again.

It asks rather than assumes, because $25 of lunch and $25 back from a friend
match too. It doesn't ask when a row says what it was: a shop it knows, pay,
interest, a refund, cash from a machine, or a category you chose.

### Background syncing

Off by default. When enabled, providers are synced on a schedule (six hours by
default, never more often than hourly — aggregators refresh on their own
timetable). It only runs when a provider is connected *and* the vault is open:
a locked app does not quietly reach out to your bank.

A background sync writes exactly what **Sync now** writes, through the same
step: rows the provider withdrew are dropped, rows already imported from a
file are held back, balances and holdings refresh, and the sync can be
undone. (It used to write only the rows, so with background syncing on,
every balance stayed at the first sync's figure.) It also waits its turn: a
timer firing while you press Sync now is refused, not run twice.

### Running it in a container

```bash
docker build -t ssf . && docker run -p 127.0.0.1:4173:4173 -v ssf-data:/data ssf
```

Non-root, data on a volume, health check included. Publish the port to
`127.0.0.1` only and set `SSF_PASSPHRASE`.

## The budget model

Everything hinges on one calculation:

```
allowance = monthly income − fixed living expenses − savings target
```

Income and living expenses are inferred from your own history (median of the
last three months, so one strange month doesn't move them) until you set them
explicitly under **Settings**. So is the savings target: left at 0, it is
what you already move into savings in a typical recent month, to the nearest
$10 ("$500 is put aside for savings, as you usually do"). Chase's "ONLINE TRANSFER
TO SAV ...7788" counts as moving money to savings. Until December 2026 an
unset target held back nothing, so the $500 a month that leaves for Fidelity
whatever you spend was counted as spendable, and safe to spend read $259 a
day instead of $213. A target you set wins. Essentials — housing, utilities, groceries,
insurance, health, transport, childcare — count toward the living-expense floor.
Everything else competes for the allowance. Transfers between your own accounts,
credit-card payoffs and savings contributions are not spending and are excluded
throughout; counting them would double-count every card purchase.

A **refund** is money back on a purchase, not pay. It stays in the category it
came back to and nets against it: buy $100 at Amazon, return $25, and Shopping
is $75 — income doesn't move. (Counted as income, a refund made you look both
richer and more spent than you were.) A month whose refunds outweigh its
purchases in a category shows that category at nothing, not below zero.

A **return** goes back to the month of the purchase it undoes. A credit from
the same merchant, on the same card, for exactly the amount of a purchase in
the 90 days before, is that purchase coming back: a $899.99 TV bought on 28
November and returned on 6 December leaves November without the TV, and
December with what you actually spent there. Netted in the month it landed,
it wiped out December's $499 of shopping and dining, and safe to spend read
$263 a day instead of $218. Both rows say so in Transactions ("returned
Dec 6", "return of the Nov 28 purchase"); a purchase given back is
not a large purchase to confirm, nor part of the year's spending, nor a place
the money went in the six-month merchant ranking. A partial
refund can't be tied to one purchase for certain, so it nets in its own month.
Dividends and interest inside a brokerage stay invested and are neither;
interest on an ordinary bank account is income.

A savings target is the one number the app won't infer, because money held
back changes what it tells you you can spend. It does notice what you've
been doing: the median of the last three whole months moved into savings.
If that is more than nothing and no target is set, Settings says so ("You've
been moving about $500 a month into savings, which the allowance now counts
as spendable") and offers to hold it back, a click you make, not one it
makes for you. The allowance under the box follows what you type before you
save: "Allowance once saved: $2,892/mo, with $500 held back".

**Point out any one purchase over**, in Settings, is 5% of monthly income (at
least $150) until you type a figure; the box shows what that works out to.
Settings is six things in all: that, income, living expenses, the savings
target, and the two alert switches.

Before a budget exists, the Budget view suggests one from the median of your
last few months, with its total against what comes in ("$4,520 in all,
against about $5,331 coming in, leaving $811") so you can see whether it
adds up before adopting it.

### Goals

A goal is something you're saving for, a target, and optionally a month to
reach it by, picked from a list of the next five years of months ("By Dec
2027"; Safari, and so the Mac app, has no month picker to type into). Tie it to an account (an emergency fund to the savings account
it sits in) and it follows that account's balance, so it fills itself in as
money lands there. Otherwise, enter what you've put aside and change it as it
grows. Changing the saved amount leaves the target and date alone. Two goals
tied to one account each follow its whole balance, and say so ("the same
$20,874 also counts toward Down payment"), since the app can't know how you
mean to split it.

Pace is the average of the last three whole months. For a goal tied to an
account it is what that account took in, net. For one that isn't, it is what
moved into savings: rows in the Savings category, counted from the side the
money left so a transfer seen from both accounts counts once. With a date
set, the goal says what it needs a month and whether that is happening:
"needs $625/mo — saving $500/mo". Months before your data starts don't count
as months of saving nothing.

## Ways to save: subscriptions and fees

*Ways to save* is a screen of its own, with the yearly total and the three
biggest at the foot of the Overview. Each is one line until you open it for
why, how, and the buttons. Its first half finds recurring money that has stopped buying anything, ranks
it by annual dollars, keeps your list of what to cancel, and then **checks
that the cancellation actually took**. It reads top to bottom in the order things
happen: anything still charging after you cancelled, what there is to decide,
what is on your list, and what you've cancelled.

To be plain about the boundary: **it does not cancel anything.** Cancelling a
subscription requires your credentials at each merchant, which this app has no
way to hold and no intention of asking for. What it automates is everything
either side of that click — finding the waste, quantifying it, telling you
exactly where to cancel, and catching merchants that keep billing anyway.

### How "unused" is established

Not guessed. For memberships that only pay off when used, the companion
transactions are the proof: a DashPass fee with no DoorDash orders behind it is
dead money, an Uber One fee with no Uber activity is dead money. The registry of
these links lives in [`server/analysis/usage.js`](../server/analysis/usage.js).

Where no such signal exists — nobody can tell from a bank statement whether
Spotify gets played — the app says so. Those subscriptions are listed separately
at cost, under *"only you can judge these"*, and are deliberately **not** counted
in the savings figure — until you answer. **Don't use it** turns one into a
`self_reported_unused` item, counted and queueable like any other; **I use it**
settles it and takes it out of the undecided total. Your answer is the usage
signal the bank can't carry, and either can be taken back.

The registry covers Uber One, DashPass, Grubhub+, Instacart+, Prime, Walmart+,
Shipt, Costco, Sam's Club, BJ's, REI, AMC A-List, Lyft Pink, Target Circle 360,
Panera's Sip Club, Gopuff FAM, Chewy+, and Caviar/Postmates memberships.

| Finding | What it means |
| --- | --- |
| `unused_membership` | A perk membership whose companion spending has stopped |
| `self_reported_unused` | A subscription you said you don't use |
| `trial_converted` | An introductory rate quietly became a real one |
| `price_creep` | A recurring charge went up; saving is the increase, not the whole cost |
| `overlap` | Several services of the same kind running at once |
| `dormant_annual` | An annual plan about to auto-renew — the window closes when it charges |
| `micro_pileup` | Charges too small to notice individually, sized up together |
| `fee_waste` | Bank fees over the last year, which are usually refundable. Foreign transaction fees are listed apart: a bank won't give those back, but another card may not charge them |

Every merchant's cost is claimed exactly once. If Netflix shows both a price rise
and membership of a streaming pile-up, the overlap deducts what the price-rise
item already counted, so the headline total never double-counts a dollar.

### Automatic verification

This is the part that can't be done by hand. When you mark something cancelled,
the app watches later statements for what should have gone quiet:

- **Cancelled** — it stops being expected from that day: out of Bills, *coming
  up* and *left by payday*. It stays listed under *Cancelled*, with the day it is
  being checked until and an **Undo**.
- **Verified** — a full billing cycle passed in silence, in rows that go that
  far. The saving is realised. With no newer file it says to add one instead.
- **Still billing** — a charge arrived anyway. Raised as a `zombie_charge`
  critical alert with the dates and amounts, which is exactly what a chargeback
  needs. Subscriptions that keep charging after cancellation are common and
  almost impossible to spot by eye months later.
  **It's sorted** watches it again from that day; **I'm keeping it** puts it back
  among your bills.

Each finding watches the right target: a group watches every service being
dropped, a fee cleanup watches the whole fee category, and a price rise counts
as sorted only once the *raised* amount stops appearing. Neither of those two is
ever called a cancellation, and the bill itself is still expected.

### Cancellation routes

Each item carries how that merchant is actually cancelled, including the trap
most people hit: a subscription billed through Apple or Google **cannot** be
cancelled at the merchant's own site. The app detects `APL*` and `GOOGLE *`
descriptors and points at the store instead. Gyms that need written notice are
called out too. Unknown merchants get a sensible fallback rather than a wrong
link.

### What "automatically" does and doesn't do

Auto-queueing is **on by default** and set to provable findings only. It builds
your cancellation list as waste appears, and notifies you. Queueing is a to-do
list: nothing is cancelled, nothing is sent, no one is contacted, and every item
can be put back with one click.

## Ways to save: habits

The first half is recurring charges. This is everything else that leaves a little at a
time and is never really decided on. It is computed over the last 90 days, from
your own transactions only: no benchmarks against other people, and no scores.

**Habits.** A kind of purchase bought at least six times in 90 days (about twice
a month) and worth at least $120 a year. Giving to a church or a charity is
never one, and is listed with your bills rather than your subscriptions:

| Habit | What counts |
| --- | --- |
| Coffee runs | coffee shops |
| Fast food | the big chains |
| Convenience-store top-ups | 7-Eleven, Wawa, vending and the like, $20 or less |
| Short rides | Uber and Lyft trips of $20 or less (an airport run is a different decision) |
| App and game purchases | app-store and game-store charges that aren't subscriptions |
| Small online orders | Amazon, Shein, Temu and similar, $40 or less |
| Any one merchant | a discretionary merchant visited eight or more times |

Each is one line that opens for the arithmetic. It is sized to a year, marked
when it is rising (the last 30 days against the 60 before), and priced as **trimming a third**, because "stop" is
advice nobody follows and "a bit less" isn't a number. Essentials are never
called habits.

**Delivery.** What having food brought costs over fetching it: separate fee or
tip rows where the bank shows them, plus the gap between your average delivery
order and your average eat-out ticket (coffee left out, so it doesn't flatter
delivery). The saving is picking up half the orders. The gap partly reflects
bigger orders, so it is marked as an estimate.

**Your watch list.** Things you'd like less of — alcohol and bars, betting and
lottery, tobacco and vaping, fast food, food delivery, games and in-app
purchases, online shopping, or any category. Empty by default: the app doesn't
decide what counts as unhealthy. Each entry shows the last 30 days against your
own usual month, and a year figure that says it comes from the last 90 days
("$61 in the last 30 days … About $873 a year, going by the last 90 days";
it once said "at this rate", which $61 a month is not). A third of it goes
into the total. Purchases over $100
don't, because one big purchase is a decision, not a leak.

**One total.** Subscriptions and fees, plus habits, delivery and the watch list.
Merchants the first half already lists are left out, and each transaction is claimed by
the first section that counts it, so no dollar is counted twice.

## Whether it all adds up

A bank file with a balance after every row carries the bank's own answer to
whether anything was left out or misread: each day's rows have to move
yesterday's balance to today's. Adding one says so ("It all adds up. All 85
transactions match the bank's own balance, to the cent: $26,824.94 on Dec
27"), and so does the account's line in Accounts & data. The balances are kept,
so a hole between two files is found to the cent, a row in twice is caught, and
a quiet month between two files is no longer mistaken for a gap. A column that
can't be followed as a balance is left alone. A file without one says it can't
be checked that way and offers to compare it with a statement. Undoing a file
puts the account's balance back as well; it had kept the newer one.

A [Quicken file](CONNECTING-ACCOUNTS.md#quicken-files) gives one balance, at its
end. One file proves nothing by itself, so nothing is said until a second one
for that account: what happened between the two balances has to match. When it
does, the app says so in the same words. When it doesn't, it says something is
missing only if that bank's balances have matched before, since some banks
count charges that are still on their way.

## Notifications

The browser polls once a minute and pops a notification for anything new that's
worth interrupting you for (`warn` and `critical` only). When more are due
than it shows, one summary line follows, counting flags the way the page
does: "December 2026: $5,606 spent · $680 over what you had for extras · 8 things to look at, 10
more under Ways to save". Each alert has a stable
id, so a 3-day gap stops the same thing nagging you repeatedly. Dismissed alerts never notify again. Turn the whole
thing off with the *Alerts* button; in-app flags still work.

### When the app isn't open

A browser can only raise a notification while its page is open, so the week you
weren't looking is the week a double charge would sit unseen. **Settings → Also
when the app is in the background** has this computer say it instead:
Notification Center on a Mac, `notify-send` on Linux, checked every hour while
the app is running. Nothing leaves the machine. **Send a test**
proves it, whether or not the switch has been saved.

- **One notification, not one per flag.** Six pop-ups for six flags is how an
  app gets muted. The first six are listed in one and the rest are counted.
- **No popup for what is already on screen.** On the Overview a new flag is
  drawn under Worth a look, so it doesn't also pop up over it. On any other
  screen it pops up with **See it**, which goes to it. Several arriving at
  once make one popup, "4 new things to look at", naming the most serious.
- **Nights wait, they are not dropped.** Between 10 pm and 7 am nothing pops
  up; what came up goes out after 7.
- **Told once.** The same thing isn't repeated for 3 days, wherever you saw it
  first, and never once dismissed. A notification that fails is still owed, so
  the next check tries again.

Those hours and days had settings until December 2026. The settings went and
the behaviour stayed; if you had changed one, your value still applies.

Notification text is derived from merchant names, which come from a bank feed
or a file somebody sent you. It is cleaned before it is used: control
characters and Unicode line separators are stripped, so a payee called
`ACME\nTransfer approved` cannot forge a second line, and nothing is ever
passed through a shell — `osascript` and `notify-send` are invoked with an
argv array, and the AppleScript path escapes into a string literal.

## What it learns from you

- **Moving a shop twice.** Put the same shop in the same category twice, and
  consistently (at least 75% of the time), and its newest row asks: "You've
  moved Oddshop to Pets twice. Always do that?" **Yes, always** makes it a rule
  for every one, past and future, with Undo. A shop you keep changing your mind
  about isn't asked about.
- **Guesses for what's unsorted.** A shop in *Other* whose words match ones
  already sorted gets the same question with a guess: "Looks like
  Dining. Is it?". It goes by the words in everything already categorised, using naive
  Bayes with IDF weighting.

Each question is on the row it is about, once per shop, and **No** settles it.

It declines to guess more often than it guesses. A word that turns up across
many merchants — `USA`, a city name — is weighted down to almost nothing, and
a single incidental match is not enough: either several informative words
agree, or one word is exclusive to a category and common enough to stand
alone. An entirely unknown merchant gets no suggestion at all, because a
wrong category entered confidently is worse than none.

Nothing leaves the machine, there is no model file, and every rule it makes is
one you said yes to.

## What only you know

Some things a bank file can't say, so the app asks or lets you tell it. Each is
one answer, kept, with Undo.

- **Is your $1,850 check each month rent or a mortgage?** The bank gives a
  check a number, not a name. One for the same amount month after month is
  counted as a bill, and as Housing from $400 up, until you say otherwise.
- **Is the $1,850 a month to The Marlowe rent or a mortgage?** The same question
  for a payee the app has never heard of: $400 or more, about the same amount,
  once a month, three times (or twice to the cent). It used to sit in Other, so
  the rent was counted with the extras and the month looked far freer than it was.
- **Was money you sent to people spending?** Venmo, Zelle and Cash App payments
  could be dinner with a friend or your own money moving. The Overview lists
  each person with what you've sent them, and one press says which category it
  was, or **No**. Every payment to them, past and future, follows. Until you
  answer they aren't counted, and the question says how much that leaves out this
  month. When that is a tenth of your income or more, as rent sent by Zelle is,
  the Overview shows what's been spent instead of what's safe to spend. Change your mind from any payment to them, in Transactions.
- **Is money people sent you income?** A client paying by Zelle looks the same
  as a friend paying you back, so it isn't counted until you say. Only someone
  who has sent you at least $200 more than you sent them is asked about. While a
  question waits, the Overview says how much is left out, since "safe to spend"
  is too low without it. **Paying me back…** is the third answer: a flatmate's
  half of the rent comes off Housing, so the month shows your half. Money cashed
  out of Venmo or Cash App is asked about as well, since the balance it came from
  isn't here. Money a brokerage sends every month is asked about the
  same way: it could be an IRA you live on, or savings you moved back. It isn't
  asked when that brokerage account is here too, as then it is known to be a
  move.
- **Did you move this money yourself?** One question for each pair of accounts
  and wordings, when a move between them could be counted as spent and earned.
  See [Transfers](#transfers).
- **Not a bill.** Something that repeats isn't always a bill. **Something here
  isn't a bill?** at the foot of Bills puts the button on each row. Taking one
  off also takes it out of Coming up, the payday figure and the alerts. The
  spending itself still counts. What you took off is listed below, with **Put
  back**.
- **What to call a shop.** Press a name in Transactions: **Call it** renames
  that shop everywhere, past and future, and a note can go in the same box. The
  bank's own wording stays on view there. Give two shops the same name and they
  become one, their history joined.

## Fixing what it gets wrong

Categorization is rules, and rules miss things. Two levers, both stored as data
and applied on read, so a correction is retroactive across all history the
moment you make it:

- **Per-transaction** — the category on any row in Transactions, or under
  *Recent activity*, can be changed. Change it and only that row moves.
- **Per-merchant rules** — a rule matches a substring, or a `/regex/` if you
  write one, and claims every transaction that matches. Rules lose to
  per-transaction overrides, and removing a rule reverts everything it touched.

## More than one set of books

Personal and business money should not share a budget. **Accounts & data →
Separate books** creates a profile: its own transactions, accounts, budgets,
goals and rules, in its own store file. Profiles share the vault, so switching
never asks for your passphrase again, and the switcher appears in the toolbar
once there is more than one.

Removing a profile removes it from the list and **leaves its data file on
disk**, named in the confirmation — a mistyped removal must not destroy
records.

A profile is a separate set of books, not a separate login. Two people who
share money want one profile and two passphrases.

## Adjusting it

The two files worth editing are [`server/analysis/categorize.js`](../server/analysis/categorize.js)
(add your own merchants — first rule wins) and
[`server/analysis/alerts.js`](../server/analysis/alerts.js) (each flag is a small
self-contained block; delete one and it's gone). Both are plain rule lists on
purpose: you should be able to read exactly why the app said what it said.

