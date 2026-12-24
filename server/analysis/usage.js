// Two registries that make "unused subscription" a fact rather than a guess.
//
// 1. USAGE_LINKS — memberships that only pay off when you actually use them.
//    A DashPass fee with no DoorDash orders behind it is provably dead money;
//    that's an inference from transactions, not a hunch about your habits.
//
// 2. CANCEL_ROUTES — how each merchant is actually cancelled, including the
//    trap where a subscription is billed through Apple or Google and cannot be
//    cancelled at the merchant's own site at all.

import { say } from './categorize.js';
import { diffDays } from '../util.js';

/**
 * `fee` matches the membership charge; `usedBy` matches the transactions that
 * prove it's earning its keep. `window` is how long the absence of usage has to
 * run before it counts as unused.
 */
export const USAGE_LINKS = [
  { key: 'uber_one',    fee: /UBER ONE|UBER PASS/,                    usedBy: /UBER EATS|UBER TRIP|UBER \*/,      label: 'Uber trips or Eats orders', window: 60 },
  { key: 'dashpass',    fee: /DASHPASS|DOORDASH DASHPASS/,            usedBy: /DOORDASH/,                          label: 'DoorDash orders',           window: 60 },
  { key: 'grubhub',     fee: /GRUBHUB\+|SEAMLESS\+/,                  usedBy: /GRUBHUB|SEAMLESS/,                  label: 'Grubhub orders',            window: 60 },
  { key: 'instacart',   fee: /INSTACART\+|INSTACART EXPRESS/,         usedBy: /INSTACART/,                         label: 'Instacart orders',          window: 60 },
  { key: 'amazon',      fee: /AMAZON PRIME|PRIME MEMBERSHIP/,         usedBy: /AMAZON|WHOLE FOODS/,                label: 'Amazon or Whole Foods purchases', window: 90 },
  { key: 'walmart',     fee: /WALMART\+/,                             usedBy: /WALMART/,                           label: 'Walmart purchases',         window: 90 },
  { key: 'shipt',       fee: /SHIPT/,                                 usedBy: /SHIPT|TARGET/,                      label: 'Shipt or Target orders',    window: 60 },
  { key: 'costco',      fee: /COSTCO MEMBER|COSTCO ANNUAL/,           usedBy: /COSTCO/,                            label: 'Costco purchases',          window: 120 },
  { key: 'sams',        fee: /SAM'?S CLUB MEMBER/,                    usedBy: /SAM'?S CLUB/,                       label: "Sam's Club purchases",      window: 120 },
  { key: 'rei',         fee: /REI (CO-?OP )?MEMBER/,                  usedBy: /REI /,                              label: 'REI purchases',             window: 180 },
  { key: 'amc',         fee: /AMC A-?LIST|AMC STUBS/,                 usedBy: /AMC (THEATRES|CINEMA)/,             label: 'AMC visits',                window: 60 },
  { key: 'lyft',        fee: /LYFT PINK/,                             usedBy: /LYFT RIDE|LYFT \*/,                 label: 'Lyft rides',                window: 60 },
  { key: 'target',      fee: /TARGET CIRCLE 360|TARGET CIRCLE MEMB/,  usedBy: /TARGET/,                            label: 'Target orders',             window: 60 },
  { key: 'bjs',         fee: /BJ'?S MEMBER|BJ'?S CLUB MEMB/,          usedBy: /BJ'?S WHOLESALE|BJ'?S CLUB/,        label: "BJ's purchases",            window: 120 },
  { key: 'panera',      fee: /PANERA UNLIMITED|SIP CLUB/,             usedBy: /PANERA/,                            label: 'Panera visits',             window: 45 },
  { key: 'gopuff',      fee: /GOPUFF FAM/,                            usedBy: /GOPUFF/,                            label: 'Gopuff orders',             window: 60 },
  { key: 'chewy',       fee: /CHEWY\+|CHEWY PLUS/,                    usedBy: /CHEWY/,                             label: 'Chewy orders',              window: 90 },
  { key: 'caviar',      fee: /CAVIAR\+|POSTMATES UNLIMITED/,        usedBy: /CAVIAR|POSTMATES/,                  label: 'Caviar or Postmates orders', window: 60 },
];

/**
 * Is this recurring charge a membership whose usage we can actually observe?
 * @returns {null|{used: boolean, lastUsed: string|null, usageCount: number, ...}}
 */
export function assessUsage(recurringItem, txns, asOf) {
  const hay = `${recurringItem.displayName || ''} ${recurringItem.merchant || ''}`.toUpperCase();
  const link = USAGE_LINKS.find((l) => l.fee.test(hay));
  if (!link) return null;

  // The membership fee itself must not count as evidence of using it.
  const feeDates = new Set(recurringItem.history.map((h) => h.date));
  const feeAmounts = new Set(recurringItem.history.map((h) => h.amount.toFixed(2)));

  const uses = txns.filter((t) => {
    if (t.amount >= 0) return false;
    if (!link.usedBy.test(String(t.description).toUpperCase())) return false;
    if (feeDates.has(t.date) && feeAmounts.has(Math.abs(t.amount).toFixed(2))) return false;
    return true;
  });

  const lastUsed = uses.length ? uses.reduce((a, b) => (a.date > b.date ? a : b)).date : null;
  const daysSinceUse = lastUsed ? diffDays(asOf, lastUsed) : null;
  const sinceFirstCharge = diffDays(asOf, recurringItem.firstCharge);
  const windowDays = Math.min(link.window, Math.max(30, sinceFirstCharge));

  const recentUses = uses.filter((t) => diffDays(asOf, t.date) <= link.window).length;

  return {
    link: link.key,
    label: link.label,
    window: link.window,
    usageCount: uses.length,
    recentUses,
    lastUsed,
    daysSinceUse,
    // Unused = billed long enough to judge, and nothing to show for it.
    unused: sinceFirstCharge >= windowDays && recentUses === 0,
    everUsed: uses.length > 0,
  };
}

/**
 * How to actually cancel. `appStore` matters most: a subscription billed
 * through Apple or Google cannot be cancelled on the merchant's own site, which
 * is where most people give up.
 */
const CANCEL_ROUTES = [
  { match: /NETFLIX/,            url: 'https://www.netflix.com/cancelplan',                      note: 'Account → Membership → Cancel. Runs to the end of the paid period.' },
  { match: /SPOTIFY/,            url: 'https://www.spotify.com/account/subscription/',           note: 'Account → Manage plan → Cancel Premium.' },
  { match: /HULU/,               url: 'https://secure.hulu.com/account',                         note: 'Account → Cancel. Hulu offers a pause of up to 12 weeks instead.' },
  { match: /DISNEY/,             url: 'https://www.disneyplus.com/account/subscription',         note: 'Account → Subscription → Cancel.' },
  { match: /HBO|MAX SUB/,        url: 'https://auth.max.com/account',                            note: 'Account → Manage subscription. Check whether you are billed via Amazon or Apple.' },
  { match: /PARAMOUNT|PEACOCK/,  url: null,                                                      note: 'Account settings → Plan → Cancel.' },
  { match: /AUDIBLE/,            url: 'https://www.audible.com/account/membership',              note: 'Cancel membership — unused credits are forfeited, so spend them first.' },
  { match: /AMAZON PRIME/,       url: 'https://www.amazon.com/mc',                               note: 'Prime → End membership. A partial refund applies if you have barely used it.' },
  { match: /NYTIMES|NEW YORK/,   url: 'https://myaccount.nytimes.com/seg/subscription',          note: 'Cancellation needs chat or a phone call; the site will push a discount first.' },
  { match: /WSJ|WALL STREET/,    url: null,                                                      note: 'Phone or chat only — the site has no self-serve cancel.' },
  { match: /ADOBE/,              url: 'https://account.adobe.com/plans',                         note: 'Early cancellation of an annual plan carries a fee. Check the renewal date first.' },
  { match: /OPENAI|CHATGPT/,     url: 'https://chatgpt.com/#settings/Subscription',              note: 'Settings → Subscription → Cancel plan.' },
  { match: /ANTHROPIC|CLAUDE/,   url: 'https://claude.ai/settings/billing',                      note: 'Settings → Billing → Cancel plan.' },
  { match: /GITHUB/,             url: 'https://github.com/settings/billing',                     note: 'Billing → Downgrade to Free.' },
  { match: /ICLOUD|APPLE/,       url: 'https://support.apple.com/en-us/HT202039',                note: 'Settings → your name → Subscriptions on any Apple device.', appStore: 'apple' },
  { match: /GOOGLE ONE|GOOGLE STORAGE/, url: 'https://one.google.com/settings',                  note: 'Google One → Settings → Cancel membership.' },
  { match: /DROPBOX/,            url: 'https://www.dropbox.com/account/plan',                    note: 'Plan → Cancel. Files over the free limit become read-only.' },
  { match: /PLANET FIT/,         url: null,                                                      note: 'Most locations require cancelling in person or by certified mail — check your home club.', method: 'in_person' },
  { match: /EQUINOX/,            url: null,                                                      note: 'Written notice, usually 45 days ahead. Email member services and keep the reply.', method: 'written' },
  { match: /PELOTON/,            url: 'https://members.onepeloton.com/preferences/subscriptions', note: 'Subscriptions → Cancel. You can pause for up to 3 months instead.' },
  { match: /CLASSPASS/,          url: 'https://classpass.com/account',                           note: 'Account → Membership → Cancel.' },
  { match: /GYM|FITNESS|CROSSFIT/, url: null,                                                    note: 'Gym contracts often need written notice — check the term you signed.', method: 'in_person' },
  { match: /HELLOFRESH|BLUE APRON|MEAL KIT/, url: 'https://www.hellofresh.com/my-account/settings', note: 'Settings → Cancel plan. Skip weeks first if you only want a break.' },
  { match: /UBER ONE|UBER PASS/, url: 'https://www.uber.com/', note: 'Uber app → Account → Uber One → Manage membership → End membership.' },
  { match: /DASHPASS|DOORDASH/,  url: 'https://www.doordash.com/account/', note: 'DoorDash app → Account → DashPass → End subscription.' },
  { match: /NORDVPN|EXPRESSVPN|SURFSHARK/, url: null,                                            note: 'Turn off auto-renew in the account dashboard; support handles refunds.' },
  { match: /1PASSWORD/,          url: 'https://my.1password.com/subscription',                   note: 'Subscription → Cancel. Export your vault before the account locks.' },
  { match: /SIRIUS/,             url: null,                                                      note: 'Phone only. Ask for the retention offer — it is usually large.', method: 'phone' },
];

/** Detect app-store billing straight from the statement description. */
function billedThrough(description) {
  const d = String(description || '').toUpperCase();
  if (/APL\*|APPLE\.COM\/BILL|ITUNES/.test(d)) return 'apple';
  if (/GOOGLE \*|GOOGLE PLAY/.test(d)) return 'google';
  if (/AMZN DIGITAL|AMAZON DIGITAL|PRIME VIDEO CHANNEL/.test(d)) return 'amazon';
  if (/ROKU/.test(d)) return 'roku';
  return null;
}

const STORE_ROUTES = {
  apple: { url: 'https://apps.apple.com/account/subscriptions', note: 'Billed through Apple: cancel in Settings → your name → Subscriptions. Cancelling at the merchant\'s own site will not stop this charge.' },
  google: { url: 'https://play.google.com/store/account/subscriptions', note: 'Billed through Google Play: cancel in Play Store → Payments & subscriptions.' },
  amazon: { url: 'https://www.amazon.com/gp/video/settings', note: 'Billed as an Amazon Channel: cancel under Prime Video → Channels.' },
  roku: { url: 'https://my.roku.com/account/subscriptions', note: 'Billed through Roku: cancel under Manage subscriptions in your Roku account.' },
};

/**
 * @returns {{url: string|null, note: string, method: string, via: string|null}}
 */
export function cancelRoute(merchant, description = '') {
  const store = billedThrough(description);
  if (store && STORE_ROUTES[store]) {
    return { ...STORE_ROUTES[store], method: 'app_store', via: store };
  }
  const hay = `${description} ${merchant}`.toUpperCase();
  const hit = CANCEL_ROUTES.find((r) => r.match.test(hay));
  if (hit) return { url: hit.url, note: hit.note, method: hit.method || 'online', via: null };
  return {
    url: null,
    method: 'unknown',
    via: null,
    note: `Look for "cancel subscription" in your ${say(merchant)} account settings. If it was signed up for on a phone, check your Apple or Google subscriptions first.`,
  };
}
