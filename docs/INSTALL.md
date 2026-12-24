# Install it on a Mac

For anyone. You don't need to know how to code, and there's nothing else to
install. It needs macOS 13.5 or newer, on an Apple silicon or Intel Mac.

## 1. Download it

Get the `.dmg` from the
[latest release](https://github.com/amalmehta/StupidSimpleFinancials/releases/latest),
open it, and drag **Stupid Simple Financials** onto **Applications**.

## 2. Open it the first time

Open it from Applications. If macOS says it **can't check the app** or that
the developer **can't be verified**, that's because this copy isn't registered
with Apple. If you're happy with where you got it:

1. Press **Done** (not Move to Trash).
2. Open **System Settings → Privacy & Security** and scroll to **Security**.
3. Next to the message about Stupid Simple Financials, press **Open Anyway**
   and confirm.

You do this once. On macOS 13 and 14 you can right-click the app and choose
**Open** instead.

To check that the download is exactly the one published, compare it with the
`.sha256` file beside it on the release page:

```bash
shasum -a 256 ~/Downloads/Stupid-Simple-Financials-*.dmg
```

## 3. Your first five minutes

1. **Choose how it's locked.** A passphrase you type each time, or a key kept
   on this Mac. With a passphrase you're shown a **recovery key** once. Write
   it down: forget both and nobody can open your data, and nobody can reset it
   for you.
2. **Look around with sample data**, if you like. It's kept apart from yours.
3. **Add your own.** Sign in to your bank's website, download your activity as
   CSV (or OFX, QFX), and drop the file on the window. Three months or more is
   best. [Where each bank keeps that button](CONNECTING-ACCOUNTS.md).

Then look at the Overview and check one month against a statement. If a number
looks wrong, [limits worth knowing](LIMITS.md) may say why.

## Keeping it up to date

The app never checks for updates by itself, because it never contacts anyone
unless you ask. **Help → Get the Latest Version…** opens the download page.
Quit the app, then drag the new one onto Applications and choose Replace. Your
data isn't inside the app, so it stays.

## Backing up, moving Macs, removing it

- **Back up**: Accounts & data → **Save a full backup** puts everything in one
  file. It is **not encrypted**, so keep it somewhere private. Drop it on the app on
  another Mac to load it there.
- **Remove it**: drag the app to the Trash. Your data stays in
  `~/Library/Application Support/Stupid Simple Financials` until you delete
  that folder too, and its log in `~/Library/Logs/Stupid Simple Financials`.

## Windows, Linux, or from the code

There's no download for these, but the same app runs in your browser with
[Node 20 or newer](https://nodejs.org): see [Instructions](INSTRUCTIONS.md).
