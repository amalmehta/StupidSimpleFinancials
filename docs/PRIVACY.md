# Privacy

The short version: your financial data stays on your computer. There is no
account to make, no server of ours, no analytics and no crash reporting.
Nobody who works on this app can see anything you put in it.

## What it keeps, and where

The transactions, balances, notes and settings you add, in a folder on your
computer (`~/Library/Application Support/Stupid Simple Financials` on a Mac),
encrypted. [Running it safely](SECURITY.md) says how, and what each way of
locking it does and doesn't protect against. A small log of errors is kept in
`~/Library/Logs/Stupid Simple Financials`.

Two things leave that protection, when you make them: a spreadsheet and a full
backup are ordinary files anyone can read.

## What it sends

Nothing, unless you turn on or press one of these:

| You | What is sent | To whom |
|---|---|---|
| Connect SimpleFIN (optional, paid) | A request for your accounts' activity, with the access key they gave you | SimpleFIN, under [their terms](https://beta-bridge.simplefin.org/). You sign in to your bank on their site, never in this app |
| Press **Fetch today's rates** | Currency codes, such as GBP and USD | [frankfurter.app](https://www.frankfurter.app) |
| Click a link, such as a cancellation page or Help | An ordinary visit from your browser | That website |

It doesn't check for new versions by itself.

## What it reads

The files you give it. If you turn on looking in Downloads, it also reads
files there that look like a bank's, and adds nothing until you say so.

## What it can't do

Move money, pay anyone, or sign in to your bank.

## Not financial advice

It adds up what your bank says and points things out. Its suggestions are
arithmetic, not advice from a professional, and it can be wrong:
[limits worth knowing](LIMITS.md). It is free and comes with no warranty
([license](../LICENSE)).

## Asking for help

Problems are reported on GitHub, where anyone can read them. Describe what
happened, and leave out real names, account numbers, amounts and bank files.
