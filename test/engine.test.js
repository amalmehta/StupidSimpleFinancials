import { addsUp, joinBalances, readBalances } from '../server/analysis/adds-up.js';
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCSV, parseAmount, parseDate } from '../server/ingest/csv.js';
import { apartFrom, ofxAccounts, ofxLabel, parseOFX } from '../server/ingest/ofx.js';
import { categorize, serviceGroup, isEssential, readableName, withName, merchantNames, setMerchantNames, say } from '../server/analysis/categorize.js';
import { activeRecurring, detectRecurring, findOverlaps, subscriptionsOnly, committedBills, regularSpending } from '../server/analysis/recurring.js';
import { buildReport, buildMonthly, accountSummary } from '../server/analysis/report.js';
import { guessBills } from '../server/analysis/checks.js';
import { homeNow } from '../server/analysis/home.js';
import { buildUpcoming, withNewJob } from '../server/analysis/insights.js';
import { buildBudget } from '../server/analysis/budget.js';
import { buildAlerts, detectIncomeRecurring } from '../server/analysis/alerts.js';
import { dueNotifications, digest } from '../server/dashboard.js';
import { addDays, normalizeMerchant } from '../server/util.js';
import { merchantsMatch } from '../server/ingest/dedupe.js';

const ASOF = '2026-08-22';
const back = (n) => addDays(ASOF, -n);

function txn(date, description, amount, id = `${date}-${description}-${amount}`) {
  const { category, merchant } = categorize(description, amount);
  return { id, accountId: 'test', date, description, amount, category, merchant };
}

// ---------------------------------------------------------------- parsing
test('parseAmount handles the formats banks emit', () => {
  assert.equal(parseAmount('$1,234.56'), 1234.56);
  assert.equal(parseAmount('(45.00)'), -45);
  assert.equal(parseAmount('-12.30'), -12.3);
  assert.equal(parseAmount('1.234,56'), 1234.56); // European
  assert.equal(parseAmount('89.10-'), -89.1);     // trailing-minus exports
  assert.equal(parseAmount(''), null);
});

test('parseDate handles common orderings', () => {
  assert.equal(parseDate('2026-03-04'), '2026-03-04');
  assert.equal(parseDate('03/04/2026'), '2026-03-04');          // US default
  assert.equal(parseDate('04/03/2026', true), '2026-03-04');    // day-first
  assert.equal(parseDate('13/03/2026'), '2026-03-13');          // >12 implies day-first
  assert.equal(parseDate('5 Jan 2026'), '2026-01-05');
  assert.equal(parseDate('Jan 5, 2026'), '2026-01-05');
  assert.equal(parseDate('not a date'), null);
});

test('parseCSV maps headers, quoted fields and negative-spend convention', () => {
  const csv = [
    'Date,Description,Amount',
    '2026-08-01,"WHOLE FOODS MKT, SF",-84.20',
    '2026-08-02,ACH CREDIT NORTHWIND PAYROLL,2665.40',
    '2026-08-03,NETFLIX.COM,-17.99',
  ].join('\n');
  const { transactions, errors, meta } = parseCSV(csv, { accountId: 'chk' });
  assert.deepEqual(errors, []);
  assert.equal(transactions.length, 3);
  assert.equal(meta.signMode, 'spend_negative');
  assert.equal(transactions[0].description, 'WHOLE FOODS MKT, SF');
  assert.equal(transactions[0].amount, -84.2);
  assert.equal(transactions[0].category, 'Groceries');
  assert.equal(transactions[1].category, 'Income');
});

test('parseCSV reads separate debit/credit columns', () => {
  const csv = [
    'Posted Date,Payee,Debit,Credit',
    '08/01/2026,TRADER JOES,64.11,',
    '08/02/2026,PAYROLL DEPOSIT,,2000.00',
  ].join('\n');
  const { transactions, meta } = parseCSV(csv, { accountId: 'chk' });
  assert.equal(meta.signMode, 'spend_negative');
  assert.equal(transactions[0].amount, -64.11);
  assert.equal(transactions[1].amount, 2000);
});

test('parseCSV infers the credit-card convention where charges are positive', () => {
  const rows = ['Transaction Date,Description,Amount'];
  for (let i = 1; i <= 10; i++) rows.push(`2026-08-${String(i).padStart(2, '0')},COFFEE SHOP ${i},${(i + 3).toFixed(2)}`);
  rows.push('2026-08-11,PAYMENT THANK YOU,-250.00');
  const { transactions, meta } = parseCSV(rows.join('\n'), { accountId: 'cc' });
  assert.equal(meta.signMode, 'spend_positive');
  assert.ok(transactions[0].amount < 0, 'charges become negative');
  assert.ok(transactions.at(-1).amount > 0, 'the payment becomes positive');
});

test('parseCSV skips preamble rows above the real header', () => {
  const csv = [
    'Account: Everyday Checking',
    'Exported 2026-08-22',
    '',
    'Date,Description,Amount',
    '2026-08-01,RENT OAKWOOD,-2150.00',
  ].join('\n');
  const { transactions, errors } = parseCSV(csv, { accountId: 'chk' });
  assert.deepEqual(errors, []);
  assert.equal(transactions.length, 1);
  assert.equal(transactions[0].category, 'Housing');
});

test('parseCSV reports a useful error when columns are missing', () => {
  const { errors } = parseCSV('Foo,Bar\n1,2', {});
  assert.ok(errors.length);
  assert.match(errors.join(' '), /date column/i);
});

test('a dash where a balance should be is no balance, not $0', () => {
  for (const none of ['--', '-', 'n/a', '$', '']) assert.equal(parseAmount(none), null, none);
  assert.equal(parseAmount('$0.00'), 0);
  const { meta } = parseCSV('Date,Description,Amount,Balance\n12/04/2026,CAFE LUNA,-5.00,--\n12/03/2026,SHOE SHOP,-20.00,480.00\n', { accountId: 'a' });
  assert.deepEqual(meta.balance, { amount: 480, asOf: '2026-12-03' }, 'the charge still on its way made it $0');
});

test('parseOFX reads STMTTRN blocks', () => {
  const ofx = `OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><ACCTID>000123456789
</BANKACCTFROM><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260801120000<TRNAMT>-42.10<FITID>A1<NAME>SQ *BLUE BOTTLE</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260802<TRNAMT>2665.40<FITID>A2<NAME>NORTHWIND PAYROLL</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  const { transactions, errors } = parseOFX(ofx);
  assert.deepEqual(errors, []);
  assert.equal(transactions.length, 2);
  assert.equal(transactions[0].date, '2026-08-01');
  assert.equal(transactions[0].amount, -42.1);
  assert.equal(transactions[0].category, 'Dining');
  assert.equal(transactions[1].category, 'Income');
});

const row = (date, amount, fitid, name, memo) => `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${date}120000[0:GMT]<TRNAMT>${amount}<FITID>${fitid}<NAME>${name}${memo ? `<MEMO>${memo}` : ''}</STMTTRN>`;

test('every row of a Quicken file is read, or counted as left out', () => {
  const { transactions: t, meta } = parseOFX(`<OFX><STMTRS><BANKACCTFROM><BANKID>1<ACCTID>55501<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST>
    ${row('20261201', '-1,234.56', '0', 'ROOFER')}${row('20261202', '-20.00', '0', 'SHOE SHOP')}${row('20261203', '-45,20', '0', 'BOOK SHOP')}
    ${row('20261204', '-9.00', 'A1', 'AT&amp;T *PAYMENT')}${row('20261205', '-7.00', 'A2', 'WHOLEFDS MKT 10382 SAN JOSE', 'WHOLEFDS MKT 10382 SAN JOSE CA 95112')}
    ${row('20261306', '-5.00', 'A3', 'NO SUCH MONTH')}${row('20261207', '', 'A4', 'NO AMOUNT')}${row('20261208', '0.00', 'A5', 'CARD CHECK')}
  </BANKTRANLIST></STMTRS></OFX>`);
  assert.deepEqual(t.map((x) => x.amount), [-1234.56, -20, -45.2, -9, -7], 'a comma lost the roofer, and one id for all left only the last');
  assert.equal(new Set(t.map((x) => x.id)).size, 5);
  assert.equal(meta.skipped, 2, 'said, not dropped');
  assert.equal(t[3].description, 'AT&T *PAYMENT');
  assert.equal(t[4].description, 'WHOLEFDS MKT 10382 SAN JOSE CA 95112', 'the longer wording once, not both');
});

test('rows a bank numbers afresh in every file do not take the place of earlier ones', () => {
  const file = (...rows) => parseOFX(`<OFX><STMTRS><ACCTID>777<BANKTRANLIST>${rows.join('')}</BANKTRANLIST></STMTRS></OFX>`, { accountId: 'a' }).transactions;
  const jan = file(row('20260105', '-10.00', '1', 'SHOE SHOP'), row('20260109', '-40.00', '2', 'CAFE LUNA'));
  const feb = apartFrom(jan, file(row('20260205', '-99.00', '1', 'ROOFER'), row('20260110', '-46.00', '2', 'CAFE LUNA')));
  assert.notEqual(feb.find((t) => t.amount === -99).id, jan[0].id);
  assert.equal(feb.find((t) => t.amount === -46).id, jan[1].id, 'a tip added a day later is still the same charge');
});

test('a Quicken file says whose it is, what kind of account, and the balance', () => {
  const card = `<OFX><FI><ORG>B1<FID>10898</FI><CCSTMTRS><CURDEF>USD<CCACCTFROM><ACCTID>XXXXXXXXXXXX4821</CCACCTFROM><BANKTRANLIST>${row('20261203', '-12.00', 'C1', 'CAFE')}</BANKTRANLIST><LEDGERBAL><BALAMT>640.10<DTASOF>20261215</LEDGERBAL><AVAILBAL><BALAMT>9000<DTASOF>20261215</AVAILBAL></CCSTMTRS></OFX>`;
  const [a] = ofxAccounts(card);
  assert.deepEqual([a.institution, a.accountType, a.last4, ofxLabel(a)], ['Chase', 'credit', '4821', 'Chase card ··4821']);
  const [whole] = ofxAccounts(card.replace('XXXXXXXXXXXX4821', '5555444433334821'));
  assert.match(whole.key, /^credit-4821-.{2}$/, 'the last four and a short check, never the number');
  assert.deepEqual(parseOFX(card).meta.balance, { amount: -640.1, asOf: '2026-12-15' }, 'owed, whichever sign the bank used, and not the credit left');
  assert.equal(ofxAccounts('Date,Description,Amount'), null);
  for (const [text, says] of [['<OFX><STMTRS><ACCTID>1</STMTRS></OFX>', /no transactions in this file/], ['<OFX><INVSTMTRS><ACCTID>1</INVSTMTRS></OFX>', /Download the CSV/]]) {
    assert.match(parseOFX(text).errors[0], says);
    assert.doesNotMatch(parseOFX(text).errors[0], /STMTTRN|OFX|QFX/);
  }
});

// ------------------------------------------------------------ categorizing
test('merchant normalization strips processor noise and auth codes', () => {
  assert.equal(normalizeMerchant('SQ *BLUE BOTTLE COFFEE 8837261 CA'), 'BLUE BOTTLE COFFEE');
  assert.equal(normalizeMerchant('AMAZON.COM*2X4B9'), 'AMAZON COM');
});

test('the town a card was used in is not part of the merchant', () => {
  const cases = {
    "TRADER JOE'S #221 SAN FRANCISCO CA": "TRADER JOE'S",
    'NETFLIX.COM LOS GATOS CA': 'NETFLIX COM',
    'STARBUCKS STORE 8871 SAN FRANCISCO CA': 'STARBUCKS STORE',
    'COSTCO WHSE #0423 REDWOOD CITY CA': 'COSTCO WHSE',
    'WHOLE FOODS MKT SEATTLE WA': 'WHOLE FOODS MKT',
    'SHELL OIL 57444 PALO ALTO CA': 'SHELL OIL',
    'SANTA FE COFFEE CO NM': 'SANTA FE COFFEE', // a name that opens like a city keeps it
    'NEW BALANCE STORE BOSTON MA': 'NEW BALANCE STORE',
    'UBER *TRIP HELP.UBER.COM CA': 'UBER TRIP HELP',
    'SPOTIFY USA': 'SPOTIFY USA',
  };
  for (const [description, merchant] of Object.entries(cases)) {
    assert.equal(categorize(description, -10).merchant, merchant, description);
  }
  // The same shop in two towns is one merchant.
  assert.equal(categorize('TRADER JOE\'S #221 SAN FRANCISCO CA', -5).merchant,
    categorize('TRADER JOE\'S #118 OAKLAND CA', -5).merchant);
});

test('pay is pay whoever sends it, and a refund or a card payment is not', () => {
  const pay = ['WALGREENS CO     DIR DEP', 'OAKLAND UNIFIED SCHOOL DIST DIR DEP', 'NETFLIX INC      DIR DEP', 'TARGET CORP      PAYROLL',
    'STRIPE           TRANSFER   ST-A1B2C3', 'SHOPIFY          TRANSFER', 'ETSY, INC.       ETSY PAYOUT', 'UBER USA 6787    EDI PAYMNT', 'AIRBNB 4977      AIRBNB', 'DOORDASH, INC.   PAYMENT'];
  for (const d of pay) assert.equal(categorize(d, 1200).category, 'Income', d);
  const not = { 'AMAZON.COM PAYMENT - THANK YOU': 'Transfer', 'UBER *TRIP REFUND PAYMENT': 'Transport', 'AIRBNB * HMX4K2': 'Travel', 'WALGREENS #4421': 'Health', 'AMAZON MKTPL*2K4F': 'Shopping' };
  for (const [d, category] of Object.entries(not)) assert.equal(categorize(d, 40).category, category, d);
  assert.equal(categorize('ETSY.COM PAYMENTS', -40).category, 'Shopping', 'money out is a purchase');
});

const IRS = 'IRS              USATAXPYMT 270 WEB ID: 3387702000';
const quarterlyTax = (...paid) => paid.map(([date, amount]) => txn(date, IRS, -amount));

test('estimated tax is expected on its own four dates', () => {
  const next = (asOf, ...paid) => detectRecurring(quarterlyTax(...paid), asOf)[0];
  const four = next('2026-12-16', ['2026-01-15', 1850], ['2026-04-15', 1850], ['2026-06-15', 1850], ['2026-09-15', 1850]);
  assert.deepEqual([four.kind, four.cadence, four.nextExpected, four.monthlyCost], ['bill', 'tax-quarters', '2027-01-15', 616.67]);
  assert.equal(next('2026-10-01', ['2026-06-12', 900], ['2026-09-10', 1400]).nextExpected, '2027-01-15', 'two of different sizes are enough');
  assert.equal(next('2027-01-05', ['2026-06-15', 900], ['2026-09-15', 900], ['2026-12-28', 900]).nextExpected, '2027-04-15', 'paid early, it still counts for January');
  assert.equal(next('2025-05-01', ['2025-01-15', 900], ['2025-04-15', 900]).nextExpected, '2025-06-16', 'June 15 is a Sunday');
  assert.equal(next('2026-05-01', ['2025-04-15', 700], ['2026-04-14', 720]).cadence, 'annual', 'once a year is not four times');
});

test("Chase's long wording reads the same as its short one", () => {
  const long = (name, what, who = 'JANE DOE') => `ORIG CO NAME:${name.padEnd(23)}ORIG ID:1234567890 DESC DATE:261215 CO ENTRY DESCR:${what.padEnd(10)}SEC:PPD    TRACE#:021000021234567 EED:261215   IND ID:123456789              IND NAME:${who} TRN: 3501234567TC`;
  for (const [name, what, amount] of [['HARBOR MEDIA GRP', 'PAYROLL', 2600], ['GEICO', 'PREM COLL', -612], ['IRS', 'USATAXPYMT', -1850], ['CITI AUTOPAY', 'PAYMENT', -800], ['VENMO', 'CASHOUT', 90], ['ACME WIDGETS', 'SALE', -30]]) {
    assert.deepEqual(categorize(long(name, what, 'RENT SHELL'), amount), categorize(`${name} ${what}`, amount), name);
    assert.equal(readableName(long(name, what)), readableName(`${name} ${what}`), name);
  }
  assert.equal(readableName('ORIG CO NAME:HARBOR MEDIA GRP'), 'Harbor Media Grp', 'cut short by the bank');
  assert.equal(merchantsMatch(long('GEICO', 'PREM COLL'), long('COMCAST', 'CABLE')), false);
  assert.equal(merchantsMatch(long('GEICO', 'PREM COLL'), 'GEICO PREM COLL'), true);
});

test('tax is an essential bill, and tax coming back is income', () => {
  for (const d of [IRS, 'FRANCHISE TAX BO PAYMENTS PPD ID: 1282532045', 'ALAMEDA COUNTY TAX COLLECTOR']) assert.equal(categorize(d, -500).category, 'Taxes', d);
  for (const d of ['IRS TREAS 310 TAX REF', 'FRANCHISE TAX BO CASTTAXRFD', 'IRS TREAS 310 CHILDCTC']) assert.equal(categorize(d, 500).category, 'Income', d);
  for (const d of ['CITY TAXI', 'TURBOTAX']) assert.notEqual(categorize(d, -40).category, 'Taxes', d);
});

test("a bill that isn't monthly is held back for a little each month, and forecast in the month it lands", () => {
  const rows = ['07', '08', '09', '10', '11', '12'].flatMap((m) => [txn(`2026-${m}-02`, 'EMPLOYER PAYROLL', 5000), txn(`2026-${m}-03`, 'RENT PAYMENT', -2000)]);
  const tax = quarterlyTax(['2026-06-15', 1800], ['2026-09-15', 1800]);
  const at = (asOf, all) => { const seen = all.filter((t) => t.date <= asOf); return buildReport(seen, {}, asOf, detectRecurring(seen, asOf)).affordability; };
  const without = at('2026-12-10', rows);
  const held = at('2026-12-10', [...rows, ...tax]);
  assert.equal(held.setAside, 600);
  assert.equal(held.fixedExpenses, without.fixedExpenses + 600, 'once: the months it was paid in are counted without it');
  assert.equal(held.allowance, without.allowance - 600);
  assert.equal(held.projectedEssential, 2000, 'none is due in December');
  const january = at('2027-01-05', [...rows, ...tax, txn('2027-01-03', 'RENT PAYMENT', -2000)]);
  assert.equal(january.projectedEssential, 3800, 'rent, and the tax due on the 15th');
  assert.equal(buildReport([...rows, ...tax], { fixedExpensesOverride: 2500 }, '2026-12-10', detectRecurring([...rows, ...tax], '2026-12-10')).affordability.fixedExpenses, 2500, 'your own figure is used as it is');
});

test('property tax in two uneven halves is expected on both its dates', () => {
  const paid = [txn('2025-12-08', 'COUNTY OF ALAMEDA PROP TAX', -3412.1), txn('2026-04-08', 'COUNTY OF ALAMEDA PROP TAX', -3412.1)];
  const at = (asOf, rows) => detectRecurring(rows, asOf)[0];
  const december = at('2026-12-03', paid);
  assert.deepEqual([december.kind, december.cadence, december.nextExpected, december.monthlyCost], ['bill', 'two-halves', '2026-12-08', 568.68]);
  assert.equal(at('2026-12-20', [...paid, txn('2026-12-01', 'COUNTY OF ALAMEDA PROP TAX', -3498.6)]).nextExpected, '2027-04-08', 'paid a week early, it still counts for December');
  assert.equal(at('2026-05-01', [txn('2025-12-08', 'IRS USATAXPYMT', -900), txn('2026-03-02', 'IRS USATAXPYMT', -900)]), undefined, 'two other tax payments are not a pattern');
});

test('Social Security is expected on its own Wednesday, and two in one house are told apart', () => {
  const SSA = 'SSA  TREAS 310   XXSOC SEC   PPD ID: 9031736042';
  const second = ['2026-07-08', '2026-08-12', '2026-09-09', '2026-10-14', '2026-11-10', '2026-12-09'].map((d) => txn(d, SSA, 1312)); // November's, early for the holiday
  const fourth = ['2026-07-22', '2026-08-26', '2026-09-23', '2026-10-28', '2026-11-25', '2026-12-23'].map((d) => txn(d, SSA, 2487));
  const next = (rows) => detectIncomeRecurring(rows, '2026-12-29').map((r) => [r.typicalAmount, r.cadence, r.nextExpected]);
  assert.deepEqual(next(second), [[1312, 'monthly', '2027-01-13']]);
  assert.deepEqual(next([...second, ...fourth]), [[2487, 'monthly', '2027-01-27'], [1312, 'monthly', '2027-01-13']]);
  const salary = ['10-15', '10-30', '11-13', '11-30', '12-15', '12-29'].flatMap((d) => [txn(`2026-${d}`, 'EMPLOYER PAYROLL', 2600)]);
  assert.equal(detectIncomeRecurring(salary, '2026-12-29').length, 1, 'ordinary pay stays one');
});

test('a bill that comes twice a year is expected on its day', () => {
  const twice = (description, amount) => detectRecurring([txn('2026-02-18', description, -amount), txn('2025-08-18', description, -amount)], '2026-08-10');
  const [geico] = twice('GEICO *AUTO', 612.4);
  assert.deepEqual([geico.kind, geico.cadence, geico.nextExpected, geico.monthlyCost], ['bill', 'twice-yearly', '2026-08-18', 102.07]);
  assert.deepEqual(twice('TARGET 00027', 60), [], 'two visits to a shop are two visits');
});

test('who a bill is paid to is known by the way the bank writes it', () => {
  const paid = {
    Housing: ['MR COOPER        NSM DBAMR.', 'NEWREZ-SHELLPOIN ACH PMT', 'RENTCAFE PAYMENTS'],
    Utilities: ['EBMUD            WATER BILL WEB ID: 2946000590', 'FPL DIRECT DEBIT ELEC PYMT', 'SOCALGAS PAID SCGC', 'MINT MOBILE', 'PUGET SOUND ENERGY'],
    Debt: ['TOYOTA ACH LEASE PPD ID: 1953666000', 'HONDA PMT        8004489307', 'CARMAX AUTO FINANCE', 'AFFIRM INC       AFFIRM PAY'],
    Insurance: ['LIBERTY MUTUAL   PAYMENT', 'FARMERS INS      EFT PYMT', 'METLIFE          INS PYMT'],
    Health: ['BLUE SHIELD OF C PREMIUM', 'COVERED CA'],
    Childcare: ['BRIGHT HORIZONS CHILD CARE 617-673-8000 MA', 'LITTLE SPROUTS CHILD CARE'],
  };
  for (const [category, list] of Object.entries(paid)) for (const d of list) assert.equal(categorize(d, -120).category, category, d);
  // And not the shops that share a word with them.
  const shops = { 'SHELL OIL 574': 'Fuel', 'SPROUTS FARMERS MARKET': 'Groceries', 'WASHINGTON GAS STATION': 'Fuel', 'OFFICEMAX 1234': 'Shopping', 'CELSIUS ENERGY DRINK': 'Other', 'HONDA OF OAKLAND SERVICE': 'Other' };
  for (const [d, category] of Object.entries(shops)) assert.equal(categorize(d, -20).category, category, d);
});

test("a shop nobody knows takes the card's own word for what it sells", () => {
  const said = [
    ['Food & Drink', 'Dining'], ['Gas', 'Fuel'], ['Health & Wellness', 'Health'], ['Bills & Utilities', 'Utilities'], // Chase
    ['Supermarkets', 'Groceries'], ['Gasoline', 'Fuel'], ['Merchandise', 'Shopping'],                              // Discover
    ['Phone/Cable', 'Utilities'], ['Airfare', 'Travel'], ['Gas/Automotive', 'Fuel'],                               // Capital One
    ['Merchandise & Supplies-Groceries', 'Groceries'], ['Restaurant-Restaurant', 'Dining'],                        // Amex
    ['Services', 'Other'], ['Personal', 'Other'],                                                                  // too vague to use
  ];
  for (const [theirs, ours] of said) assert.equal(categorize('NOPALITO', -20, theirs).category, ours, theirs);
  assert.equal(categorize('NETFLIX.COM', -20, 'Bills & Utilities').category, 'Subscriptions', 'a shop it knows keeps its own');
  assert.equal(categorize('NOPALITO', 30, 'Food & Drink').category, 'Dining', 'money back from it is not pay');
  assert.equal(categorize('DEPOSIT', 30, 'Gifts & Donations').category, 'Income');
});

test('a large steady charge nobody recognises is a bill, a small one a subscription', () => {
  const every = (description, amount) => [150, 120, 90, 60, 30, 0].map((n) => txn(back(n), description, -amount));
  const kindOf = (description, amount) => detectRecurring(every(description, amount), ASOF)[0].kind;
  assert.equal(kindOf('OAK LANE ASSOC', 340), 'bill');
  assert.equal(kindOf('OAK LANE ASSOC', 12), 'subscription');
  assert.equal(kindOf('NETFLIX.COM', 140), 'subscription', 'one it knows is what it is');
});

test('a refund stays in the category it came back to, not income', () => {
  assert.equal(categorize('AMAZON.COM REFUND', 42).category, 'Shopping');
  assert.equal(categorize('AMAZON.COM', -42).category, 'Shopping');
  assert.equal(categorize('MERCHANDISE RETURN 4471', 18).category, 'Other', 'an unknown refund is still not pay');
  assert.equal(categorize('IRS TREAS 310 TAX REF', 900).category, 'Income', 'a tax refund is income');
  assert.equal(categorize('ACH CREDIT NORTHWIND PAYROLL', 2665.4).category, 'Income');
});

test('a refund nets against its category, and never against income', () => {
  const rows = [
    txn('2026-08-03', 'ACH CREDIT NORTHWIND PAYROLL', 3000, 'pay'),
    txn('2026-08-05', 'AMAZON.COM*2X4B9', -100, 'buy'),
    txn('2026-08-09', 'AMAZON.COM REFUND', 25, 'back'),
    txn('2026-08-10', 'TARGET 00021384', 40, 'target-return'), // more back than spent there
  ];
  const [aug] = buildMonthly(rows, ['2026-08']);
  assert.equal(aug.income, 3000, 'the refunds are not pay');
  assert.equal(aug.byCategory.Shopping, 35, '100 spent, 25 and 40 back');
  assert.equal(aug.spend, 35);
  assert.equal(aug.discretionary, 35);
  assert.equal(aug.count, 1, 'a refund is not a purchase');

  const [onlyBack] = buildMonthly([txn('2026-08-09', 'AMAZON.COM REFUND', 25, 'x')], ['2026-08']);
  assert.equal(onlyBack.spend, 0, 'a month of only refunds spent nothing, not minus something');
  assert.equal(onlyBack.byCategory.Shopping, undefined);
});

test('paying off a credit card is a transfer, not a purchase', () => {
  assert.equal(categorize('CREDIT CARD PMT AUTOPAY', -1200).category, 'Transfer');
});

test('service groups identify genuinely redundant services', () => {
  assert.equal(serviceGroup('NETFLIX.COM'), 'streaming_video');
  assert.equal(serviceGroup('HBO MAX SUBSCRIPTION'), 'streaming_video');
  assert.equal(serviceGroup('SPOTIFY USA'), 'music');
  assert.equal(serviceGroup('GITHUB.COM'), null);
});

test('essentials and discretionary are separated', () => {
  assert.equal(isEssential('Housing'), true);
  assert.equal(isEssential('Dining'), false);
});

// -------------------------------------------------------------- recurring
function monthlySeries(desc, amounts, startBackDays = 0) {
  return amounts.map((amt, i) =>
    txn(back(startBackDays + (amounts.length - 1 - i) * 30), desc, -amt, `${desc}-${i}`));
}

test('detects a steady monthly subscription', () => {
  const rows = monthlySeries('SPOTIFY USA', [11.99, 11.99, 11.99, 11.99, 11.99, 11.99], 4);
  const [rec] = detectRecurring(rows, ASOF);
  assert.equal(rec.cadence, 'monthly');
  assert.equal(rec.typicalAmount, 11.99);
  assert.equal(rec.monthlyCost, 11.99);
  assert.equal(rec.flags.filter((f) => f.type === 'price_increase').length, 0);
});

test('detects a price increase that hides inside normal tolerance', () => {
  const rows = monthlySeries('NETFLIX.COM', [15.49, 15.49, 15.49, 17.99, 17.99, 17.99], 4);
  const [rec] = detectRecurring(rows, ASOF);
  const flag = rec.flags.find((f) => f.type === 'price_increase');
  assert.ok(flag, 'price increase flagged');
  assert.equal(flag.from, 15.49);
  assert.equal(flag.to, 17.99);
  assert.equal(flag.pct, 16);
  assert.equal(rec.typicalAmount, 17.99, 'current price, not the average');
});

test('detects a free trial converting to full price', () => {
  const rows = monthlySeries('NYTIMES DIGITAL', [4, 4, 4, 17, 17, 17], 4);
  const [rec] = detectRecurring(rows, ASOF);
  const flag = rec.flags.find((f) => f.type === 'trial_converted');
  assert.ok(flag, 'trial conversion flagged');
  assert.equal(flag.from, 4);
  assert.equal(flag.to, 17);
  assert.equal(rec.flags.some((f) => f.type === 'price_increase'), false, 'not double-reported as a price rise');
});

test('a bill that recurs reliably but varies in amount is kept as variable', () => {
  const rows = monthlySeries('PG&E ELECTRIC UTILITY', [88, 142, 96, 71, 133, 104], 4);
  const [rec] = detectRecurring(rows, ASOF);
  assert.equal(rec.variable, true);
  assert.equal(rec.cadence, 'monthly');
  assert.equal(rec.flags.some((f) => f.type === 'price_increase'), false);
});

test('irregular everyday spending is not mistaken for a subscription', () => {
  const rows = [3, 9, 11, 26, 27, 41, 44, 58].map((d, i) =>
    txn(back(d), 'WHOLE FOODS MKT', -(40 + i * 17), `wf-${i}`));
  assert.equal(detectRecurring(rows, ASOF).length, 0);
});

test('two matching charges a year apart count as an annual plan, flagged low confidence', () => {
  const rows = [txn(back(365 + 353), '1PASSWORD ANNUAL PLAN', -59.88, 'p1'), txn(back(353), '1PASSWORD ANNUAL PLAN', -59.88, 'p2')];
  const [rec] = detectRecurring(rows, ASOF);
  assert.equal(rec.cadence, 'annual');
  assert.equal(rec.confidence, 'low');
  assert.ok(rec.flags.some((f) => f.type === 'annual_renewal_soon'));
  assert.equal(rec.monthlyCost, 4.99);
});

test('overlaps group by kind of service, not by category label', () => {
  const rows = [
    ...monthlySeries('NETFLIX.COM', [17.99, 17.99, 17.99, 17.99], 4),
    ...monthlySeries('HULU', [18.99, 18.99, 18.99, 18.99], 6),
    ...monthlySeries('GITHUB.COM', [4, 4, 4, 4], 8),
    ...monthlySeries('APPLE ICLOUD STORAGE', [2.99, 2.99, 2.99, 2.99], 10),
  ];
  const overlaps = findOverlaps(detectRecurring(rows, ASOF));
  assert.equal(overlaps.length, 1);
  assert.equal(overlaps[0].group, 'streaming_video');
  assert.equal(overlaps[0].members.length, 2);
});

test('subscriptions exclude rent and variable utilities', () => {
  const rows = [
    ...monthlySeries('RENT OAKWOOD PROPERTY MGMT', [2150, 2150, 2150, 2150], 4),
    ...monthlySeries('PG&E ELECTRIC UTILITY', [88, 142, 96, 71, 133, 104], 5),
    ...monthlySeries('SPOTIFY USA', [11.99, 11.99, 11.99, 11.99], 6),
  ];
  const subs = subscriptionsOnly(detectRecurring(rows, ASOF));
  assert.deepEqual(subs.map((s) => s.merchant), ['SPOTIFY USA']);
});

test('the weekly shop and a lunch spot recur, but they are regular spending, not bills', () => {
  const rows = [
    ...monthlySeries('RENT OAKWOOD PROPERTY MGMT', [2150, 2150, 2150, 2150], 4),
    ...monthlySeries('PG&E ELECTRIC UTILITY', [88, 142, 96, 71, 133, 104], 5),
    ...monthlySeries('SPOTIFY USA', [11.99, 11.99, 11.99, 11.99], 6),
    ...monthlySeries('SAFEWAY #1711', [96, 131, 84, 118, 102], 7),
    ...monthlySeries('SWEETGREEN', [14.5, 19.25, 16, 21.4, 15.75], 8),
    ...monthlySeries('SHELL OIL 57444', [60, 60, 60, 60], 9),
  ];
  const found = detectRecurring(rows, ASOF);
  const names = (list) => list.map((s) => s.merchant).sort();
  assert.deepEqual(names(committedBills(found)), ['PG&E ELECTRIC UTILITY', 'RENT OAKWOOD PROPERTY'], 'a power bill that varies is still a bill');
  assert.deepEqual(names(subscriptionsOnly(found)), ['SPOTIFY USA']);
  assert.deepEqual(names(regularSpending(found)), ['SAFEWAY', 'SHELL OIL', 'SWEETGREEN'], 'gas at a steady price is still a fill-up');
  assert.ok(found.every((s) => s.kind), 'each carries its kind for the page');
});

test('a weekly shop that runs bigger lately is not a price rise to cancel', () => {
  // Eight weeks of groceries, the last four bigger: what a holiday month does.
  const rows = [82, 79, 85, 81, 104, 108, 101, 106].map((amt, i) =>
    txn(back((7 - i) * 7), 'TRADER JOE S #123 SAN MATEO CA', -amt, `tj-${i}`));
  const [shop] = detectRecurring(rows, ASOF);
  assert.equal(shop.kind, 'regular');
  assert.ok(!shop.flags.some((f) => /price|trial/.test(f.type)), 'no price to rise');
});

test('a lunch spot that never charges the same twice has no price to raise', () => {
  // Ten weeks of Sweetgreen, a bit more lately: what read as "raised its price 8%".
  const amounts = [15.38, 14.83, 15.62, 15.08, 14.56, 16.63, 16.56, 17.33, 16.95, 18.23];
  const rows = amounts.map((amt, i) => txn(back((amounts.length - 1 - i) * 7), 'SWEETGREEN SAN MATEO CA', -amt, `sg-${i}`));
  const [lunch] = detectRecurring(rows, ASOF);
  assert.equal(lunch.category, 'Dining', 'not a category the app already treats as everyday spending');
  assert.equal(lunch.kind, 'regular');
  assert.ok(!lunch.flags.some((f) => /price|trial/.test(f.type)));
  assert.deepEqual(subscriptionsOnly([lunch]), []);
  // A streamer at the same price to the cent is still a subscription, and still watched.
  const netflix = [15.49, 15.49, 15.49, 17.99, 17.99, 17.99].map((amt, i) => txn(back((5 - i) * 30), 'NETFLIX.COM', -amt, `nf-${i}`));
  const [nf] = detectRecurring(netflix, ASOF);
  assert.equal(nf.kind, 'subscription');
  assert.ok(nf.flags.some((f) => f.type === 'price_increase'));
});

test('a new weekly shop is not a new commitment to decide on', () => {
  const rows = [96.2, 104.5, 88.1, 110.3, 99.75, 101.4].map((amt, i) => txn(back((5 - i) * 7), 'TRADER JOE S #123 SAN MATEO CA', -amt, `tj-${i}`));
  const { alerts } = alertsFor(rows);
  assert.ok(!alerts.some((a) => a.type === 'new_recurring'), alerts.map((a) => a.title).join('; '));
});

test('a habit says how long since you last went, rather than when it is due', () => {
  const rows = [16, 18, 15, 17, 16, 19].map((amt, i) =>
    txn(back((5 - i) * 7 + 3), 'SWEETGREEN SAN MATEO CA', -amt, `sg-${i}`));
  const [lunch] = detectRecurring(rows, ASOF);
  assert.equal(lunch.kind, 'regular');
  assert.equal(lunch.daysSinceLast, 3);
  assert.equal(lunch.lastCharge, back(3));
});

test('a store number after # is not part of the merchant; a name like 7 ELEVEN keeps its number', async () => {
  const { merchantName } = await import('../server/analysis/categorize.js');
  assert.equal(merchantName('MACY S #12 SAN FRANCISCO CA'), merchantName('MACY S #0412 SAN JOSE CA'));
  assert.equal(merchantName('7-ELEVEN 32145'), '7 ELEVEN');
});

// ----------------------------------------------------------------- report
function budgetFixture() {
  // Six months ending in the current one: $6,000 in, $3,000 of essentials,
  // $600 discretionary. Steady enough that any alert is clearly the fixture's.
  const months = ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08'];
  const rows = [];
  for (const m of months) {
    rows.push(txn(`${m}-02`, 'ACH CREDIT NORTHWIND PAYROLL', 6000, `inc-${m}`));
    rows.push(txn(`${m}-03`, 'RENT OAKWOOD PROPERTY MGMT', -2500, `rent-${m}`));
    rows.push(txn(`${m}-04`, 'WHOLE FOODS MKT', -500, `groc-${m}`));
    rows.push(txn(`${m}-05`, 'CHIPOTLE 2281', -600, `dine-${m}`));
  }
  return rows;
}

test('report separates essential from discretionary and derives an allowance', () => {
  const rows = budgetFixture();
  const report = buildReport(rows, { savingsTarget: 500 }, ASOF);
  const aff = report.affordability;
  assert.equal(aff.income, 6000);
  assert.equal(aff.fixedExpenses, 3000);
  assert.equal(aff.savingsTarget, 500);
  assert.equal(aff.allowance, 2500); // 6000 - 3000 - 500
  assert.equal(report.thisMonth.essential, 3000);
  assert.equal(report.thisMonth.discretionary, 600);
});

test('projection adds what normally lands in the rest of the month, not a flat average', () => {
  // Rent on the 3rd; groceries split across the month, half before the 22nd
  // and half after. On the 22nd this month's groceries are on their usual pace.
  const months = ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08'];
  const rows = [];
  for (const m of months) {
    rows.push(txn(`${m}-02`, 'ACH CREDIT NORTHWIND PAYROLL', 6000, `inc-${m}`));
    rows.push(txn(`${m}-03`, 'RENT OAKWOOD PROPERTY MGMT', -2500, `rent-${m}`));
    rows.push(txn(`${m}-10`, 'WHOLE FOODS MKT', -300, `groc1-${m}`));
    if (m !== '2026-08') rows.push(txn(`${m}-26`, 'WHOLE FOODS MKT', -300, `groc2-${m}`));
  }
  const aff = buildReport(rows, {}, ASOF).affordability;
  // 2,800 has landed; a normal month is 3,100, and 300 of it comes after the 22nd.
  assert.equal(aff.projectedEssential, 3100);

  // Groceries running hot: the late-month shop still comes on top.
  rows.push(txn('2026-08-15', 'WHOLE FOODS MKT', -400, 'groc-extra'));
  assert.equal(buildReport(rows, {}, ASOF).affordability.projectedEssential, 3500,
    'the old "larger of landed or normal" said 3,200, as if no more groceries were coming');
});

test('a rent that is late this month is still in the projection', () => {
  const rows = budgetFixture().filter((t) => t.id !== 'rent-2026-08');
  const aff = buildReport(rows, {}, ASOF).affordability;
  assert.ok(aff.projectedEssential >= 3000, `projected ${aff.projectedEssential}`);
});

test('an account is current if its balance is, whatever its transactions say', () => {
  const accounts = [
    { id: 'sav', name: 'Savings', type: 'savings', balance: 11250, balanceDate: '2026-08-21' },
    { id: 'old', name: 'Old card', type: 'credit', balance: -10, balanceDate: '2026-06-01' },
    { id: 'csv', name: 'Imported', type: 'checking' },
  ];
  const rows = [txn('2026-05-01', 'CHIPOTLE 2281', -20), { ...txn('2026-08-20', 'CHIPOTLE 2281', -20), accountId: 'csv' }];
  rows[0].accountId = 'sav';
  const [sav, old, csv] = accountSummary(accounts, rows, ASOF);
  assert.equal(sav.stale, false, 'a transaction in May, but a balance reported yesterday');
  assert.equal(sav.lastSeen, '2026-08-21');
  assert.equal(old.stale, true, 'nothing at all since June');
  assert.equal(csv.stale, false, 'imported two days ago');
});

test('projection adds a normal remainder instead of multiplying a one-off', () => {
  const rows = [...budgetFixture(), txn(back(2), 'BEST BUY 1129', -1200, 'bigbuy')];
  const report = buildReport(rows, {}, ASOF);
  // Discretionary so far is 600 + 1200; the projection must not scale that up.
  assert.ok(report.affordability.projectedDiscretionary < 2100,
    `projection ${report.affordability.projectedDiscretionary} should stay near actual + a normal remainder`);
  assert.ok(report.affordability.projectedDiscretionary >= 1800);
});

test('transfers and savings moves are excluded from spend', () => {
  const rows = [
    txn(back(3), 'CHIPOTLE 2281', -50, 'a'),
    txn(back(3), 'CREDIT CARD PMT AUTOPAY', -1200, 'b'),
    txn(back(3), 'WEALTHFRONT SAVINGS TRANSFER', -500, 'c'),
  ];
  const report = buildReport(rows, {}, ASOF);
  assert.equal(report.thisMonth.spend, 50);
});

// ----------------------------------------------------------------- alerts
function alertsFor(rows, settings = {}) {
  const s = { ...{ categorySpikePct: 60, lowBufferDays: 10, notifyCooldownDays: 3, alertsEnabled: true }, ...settings };
  const report = buildReport(rows, s, ASOF);
  return { ...buildAlerts(rows, report, s, ASOF), report, settings: s };
}

test('going past the discretionary allowance is critical', () => {
  const rows = [...budgetFixture(), txn(back(1), 'BEST BUY 1129', -2800, 'big')];
  const { alerts } = alertsFor(rows);
  const a = alerts.find((x) => x.type === 'over_budget');
  assert.ok(a, 'over_budget raised');
  assert.equal(a.severity, 'critical');
  assert.equal(a.notify, true);
});

test('identical same-day charges are flagged as a possible double-bill', () => {
  const rows = [
    ...budgetFixture(),
    txn(back(3), 'DOORDASH*ORDER 4471', -48.72, 'd1'),
    txn(back(3), 'DOORDASH*ORDER 4471', -48.72, 'd2'),
  ];
  const { alerts } = alertsFor(rows);
  const a = alerts.find((x) => x.type === 'duplicate_charge');
  assert.ok(a);
  assert.match(a.title, /2 identical charges/);
  assert.match(a.body, /^Both on /, 'two charges are "both", not "all"');
});

test('bank fees are surfaced with the amount', () => {
  const rows = [...budgetFixture(), txn(back(4), 'OVERDRAFT FEE', -35, 'f1')];
  const { alerts } = alertsFor(rows);
  const a = alerts.find((x) => x.type === 'fees_charged');
  assert.ok(a);
  assert.match(a.title, /\$35\.00/);
});

test('a missing paycheck is noticed', () => {
  const rows = [];
  for (let i = 8; i >= 1; i--) rows.push(txn(back(20 + i * 14), 'ACH CREDIT NORTHWIND PAYROLL', 2665.4, `p-${i}`));
  // The account has rows from after the deposit was due, so it really is missing.
  rows.push(txn(back(2), 'BLUE BOTTLE COFFEE', -6.5));
  const { alerts } = alertsFor(rows);
  const a = alerts.find((x) => x.type === 'income_missing');
  assert.ok(a, 'late deposit flagged');
  assert.match(a.title, /days late/);
});

test('a paycheck is not late when the import stops before it was due', () => {
  // Paid on the 1st and 15th; the last download ran to December 19th and
  // the app is opened on January 7th. Nothing says the January 1st deposit
  // is missing: it has not been downloaded yet.
  const rows = [];
  for (const m of ['06', '07', '08', '09', '10', '11', '12']) {
    rows.push(txn(`2026-${m}-01`, 'NORTHWIND INC PAYROLL PPD ID: 9111', 3200), txn(`2026-${m}-15`, 'NORTHWIND INC PAYROLL PPD ID: 9111', 3200));
  }
  rows.push(txn('2026-12-19', 'BLUE BOTTLE COFFEE', -6.5));
  const late = (r, asOf) => buildAlerts(r, buildReport(r, {}, asOf), {}, asOf).alerts.find((x) => x.type === 'income_missing');
  assert.equal(late(rows, '2027-01-07'), undefined);
  // Once rows from after January 1st arrive without it, it is late, counted
  // to the last row: 9 days on the 10th.
  const later = [...rows, txn('2027-01-10', 'BLUE BOTTLE COFFEE', -6.5)];
  const a = late(later, '2027-01-12');
  assert.ok(a, 'missing once the rows run past it');
  assert.match(a.title, /9 days late/);
  assert.equal(a.body, "About $3,200 was due around Jan 1 (it comes twice a month), and nothing has arrived in what you've imported, up to Jan 10. This month's figures may be off until it does.");
});

test('a quiet month raises nothing critical', () => {
  const { alerts } = alertsFor(budgetFixture());
  assert.equal(alerts.filter((a) => a.severity === 'critical').length, 0);
});

test('alert ids are stable across runs so cooldowns survive restarts', () => {
  const rows = [...budgetFixture(), txn(back(1), 'BEST BUY 1129', -2800, 'big')];
  const a = alertsFor(rows).alerts.map((x) => x.id);
  const b = alertsFor(rows).alerts.map((x) => x.id);
  assert.deepEqual(a, b);
});

// ---------------------------------------------------------- notifications
test('notifications respect dismissal and the cooldown window', () => {
  const base = { severity: 'warn', notify: true, dismissed: false, lastNotified: null };
  const dashboard = {
    settings: { alertsEnabled: true, notifyCooldownDays: 3 },
    alerts: [
      { ...base, id: 'fresh' },
      { ...base, id: 'dismissed', dismissed: true },
      { ...base, id: 'recent', lastNotified: new Date(Date.now() - 3600e3).toISOString() },
      { ...base, id: 'stale', lastNotified: new Date(Date.now() - 5 * 86400e3).toISOString() },
      { ...base, id: 'quiet', notify: false },
    ],
  };
  assert.deepEqual(dueNotifications(dashboard).map((a) => a.id), ['fresh', 'stale']);
});

test('notifications can be switched off entirely', () => {
  const dashboard = {
    settings: { alertsEnabled: false, notifyCooldownDays: 3 },
    alerts: [{ id: 'x', notify: true, dismissed: false, lastNotified: null }],
  };
  assert.deepEqual(dueNotifications(dashboard), []);
});

test('a lumpy bill paid on the 1st is not mistaken for overspending', () => {
  // Rent lands on the 3rd of every month, identical every time. Comparing the
  // month-to-date against a prorated monthly average would show it ~40% "up".
  const report = buildReport(budgetFixture(), {}, ASOF);
  const housing = report.movers.find((m) => m.category === 'Housing');
  assert.equal(housing.now, 2500);
  assert.equal(housing.expectedByNow, 2500);
  assert.equal(housing.pct, 0, 'identical rent shows no movement');
});

test('a genuine mid-month category spike is still caught', () => {
  const rows = [...budgetFixture(), txn('2026-08-14', 'CHIPOTLE 2281', -900, 'spike')];
  const report = buildReport(rows, {}, ASOF);
  const dining = report.movers.find((m) => m.category === 'Dining');
  assert.equal(dining.now, 1500);
  assert.equal(dining.expectedByNow, 600);
  assert.equal(dining.pct, 150);
});

// ------------------------------------------------------------------ bloat
import { findBloat, checkCancellation, buildBloatAlerts } from '../server/analysis/bloat.js';
import { assessUsage, cancelRoute } from '../server/analysis/usage.js';

function bloatFor(rows, cleanup = {}, settings = {}) {
  const s = { ...{ categorySpikePct: 60, lowBufferDays: 10 }, ...settings };
  const recurring = detectRecurring(rows, ASOF);
  const report = buildReport(rows, s, ASOF);
  return findBloat(rows, recurring, report, s, cleanup, ASOF);
}

test('a membership whose companion spending stopped is flagged as unused', () => {
  const rows = [
    ...monthlySeries('UBER ONE MEMBERSHIP', Array(8).fill(9.99), 2),
    // Eats orders dried up five months ago; the fee did not.
    ...[150, 165, 180, 195].map((d, i) => txn(back(d), 'UBER EATS', -34.5, `eats-${i}`)),
  ];
  const item = bloatFor(rows).items.find((i) => i.kind === 'unused_membership');
  assert.ok(item, 'unused membership detected');
  assert.equal(item.confidence, 'high');
  assert.equal(item.annualSaving, 119.88);
  assert.match(item.reason, /No Uber trips or Eats orders since/);
});

test('a membership that is still being used is left alone', () => {
  const rows = [
    ...monthlySeries('DOORDASH DASHPASS', Array(8).fill(9.99), 2),
    ...[4, 11, 19, 27, 40].map((d, i) => txn(back(d), 'DOORDASH*ORDER 4471', -42.1, `dd-${i}`)),
  ];
  const items = bloatFor(rows).items.filter((i) => i.kind === 'unused_membership');
  assert.equal(items.length, 0, 'recent orders prove the membership earns its keep');
});

test('a membership with no companion spending at all is flagged', () => {
  const rows = monthlySeries('INSTACART+ MEMBERSHIP', Array(6).fill(9.99), 3);
  const item = bloatFor(rows).items.find((i) => i.kind === 'unused_membership');
  assert.ok(item);
  assert.match(item.reason, /have never appeared in your data/);
});

test('usage assessment ignores the membership fee itself as evidence of use', () => {
  const rows = monthlySeries('DOORDASH DASHPASS', Array(6).fill(9.99), 2);
  const [rec] = detectRecurring(rows, ASOF);
  const usage = assessUsage(rec, rows, ASOF);
  assert.equal(usage.recentUses, 0, 'the DashPass charge is not a DoorDash order');
  assert.equal(usage.unused, true);
});

test('a utility that costs more is told to check the plan, not to cancel a subscription', () => {
  const rows = [
    ...monthlySeries('PG&E ELECTRIC UTILITY', [104.54, 104.54, 104.54, 120.5, 120.5, 120.5], 4),
    ...monthlySeries('NETFLIX.COM', [15.49, 15.49, 15.49, 17.99, 17.99, 17.99], 6),
  ];
  const bloat = bloatFor(rows);
  const power = bloat.items.find((i) => i.kind === 'price_creep' && /PG&E/.test(i.merchant));
  assert.ok(power, 'still raised: the rate may really have gone up');
  assert.equal(power.category, 'Utilities');
  assert.equal(power.action.intent, 'plan');
  assert.doesNotMatch(power.action.note, /cancel subscription|Apple|Google/);
  assert.match(power.reason, /use and season/);
  assert.equal(power.confidence, 'medium', 'a bill that moves with use is a maybe');

  const netflix = bloat.items.find((i) => i.kind === 'price_creep' && /NETFLIX/.test(i.merchant));
  assert.equal(netflix.action.intent, 'downgrade', 'a subscription still gets the subscription advice');
  assert.match(netflix.action.note, /cheaper plan.*To cancel: /, 'how to pay less comes before how to leave');
  assert.equal(netflix.confidence, 'high');
});

test('savings are never counted twice for the same merchant', () => {
  const rows = [
    ...monthlySeries('NETFLIX.COM', [15.49, 15.49, 15.49, 17.99, 17.99, 17.99], 4),
    ...monthlySeries('HULU', Array(6).fill(18.99), 6),
    ...monthlySeries('DISNEY PLUS', Array(6).fill(13.99), 8),
  ];
  const bloat = bloatFor(rows);
  const creep = bloat.items.find((i) => i.kind === 'price_creep');
  const overlap = bloat.items.find((i) => i.kind === 'overlap');
  assert.ok(creep && overlap, 'both findings surface');
  // Netflix appears in both, so the overlap deducts what the price item counted.
  const netflixAnnual = 17.99 * 12;
  const disneyAnnual = 13.99 * 12;
  assert.ok(Math.abs(overlap.annualSaving - (netflixAnnual + disneyAnnual - creep.annualSaving)) < 0.5,
    `overlap ${overlap.annualSaving} should deduct the ${creep.annualSaving} already counted`);
});

test('silence for a full billing cycle confirms a cancellation', () => {
  const entry = { status: 'cancelled', merchant: 'ZENFLOW YOGA', cancelledOn: back(45), cadenceDays: 30, annualCost: 348 };
  const rows = [txn(back(60), 'ZENFLOW YOGA', -29, 'z1')];
  const out = checkCancellation(entry, rows, ASOF);
  assert.equal(out.status, 'verified');
});

test('a charge after cancellation is caught as a zombie, not silently accepted', () => {
  const entry = { status: 'cancelled', merchant: 'ZENFLOW YOGA', cancelledOn: back(45), cadenceDays: 30, annualCost: 348 };
  const rows = [txn(back(60), 'ZENFLOW YOGA', -29, 'z1'), txn(back(15), 'ZENFLOW YOGA', -29, 'z2')];
  const out = checkCancellation(entry, rows, ASOF);
  assert.equal(out.status, 'still_billing');
  assert.equal(out.chargeCount, 1);
  assert.equal(out.chargedSince, 29);

  const alerts = buildBloatAlerts({ zombies: [{ ...entry, ...out }], open: [], queued: [], totals: { availableAnnual: 0 } }, ASOF);
  assert.equal(alerts[0].type, 'zombie_charge');
  assert.equal(alerts[0].severity, 'critical');
});

test('a cancellation inside its first billing cycle stays pending, not verified', () => {
  const entry = { status: 'cancelled', merchant: 'ZENFLOW YOGA', cancelledOn: back(5), cadenceDays: 30, annualCost: 348 };
  const out = checkCancellation(entry, [txn(back(20), 'ZENFLOW YOGA', -29, 'z1')], ASOF);
  assert.equal(out.status, 'cancelled');
  assert.ok(out.daysToConfirm > 0);
});

test('a descriptor that shifts slightly still counts as the same charge', () => {
  const entry = { status: 'cancelled', merchant: 'ZENFLOW YOGA', cancelledOn: back(45), cadenceDays: 30 };
  const rows = [txn(back(10), 'ZENFLOW YOGA ONLINE', -29, 'z2')];
  assert.equal(checkCancellation(entry, rows, ASOF).status, 'still_billing');
});

test('items marked "keep" drop out of the available savings', () => {
  const rows = monthlySeries('INSTACART+ MEMBERSHIP', Array(6).fill(9.99), 3);
  const first = bloatFor(rows);
  const id = first.items.find((i) => i.kind === 'unused_membership').id;
  const after = bloatFor(rows, { [id]: { status: 'kept' } });
  assert.equal(after.open.length, 0);
  assert.equal(after.totals.availableAnnual, 0);
  assert.equal(after.kept.length, 1);
});

test('app-store billing overrides the merchant cancellation route', () => {
  const direct = cancelRoute('HBO MAX', 'HBO MAX SUBSCRIPTION');
  const viaApple = cancelRoute('HBO MAX', 'APL* HBO MAX SUBSCRIPTION');
  assert.equal(direct.method, 'online');
  assert.equal(viaApple.method, 'app_store');
  assert.equal(viaApple.via, 'apple');
  assert.match(viaApple.note, /will not stop this charge/);
});

test('subscriptions with no observable usage go to review, not to the savings total', () => {
  const rows = monthlySeries('SPOTIFY USA', Array(6).fill(11.99), 4);
  const bloat = bloatFor(rows);
  assert.equal(bloat.totals.availableAnnual, 0, 'nothing claimed as certain waste');
  assert.equal(bloat.review.length, 1);
  assert.equal(bloat.review[0].merchant, 'SPOTIFY USA');
  assert.match(bloat.review[0].reason, /only you know/);
});

test('fee cleanup watches the fee category, not a fictional merchant', () => {
  const entry = { status: 'cancelled', kind: 'fee_waste', merchant: 'Bank fees', cancelledOn: back(40), cadenceDays: 30, watch: { category: 'Fees' } };
  const quiet = [txn(back(60), 'OVERDRAFT FEE', -35, 'f1')];
  assert.equal(checkCancellation(entry, quiet, ASOF).status, 'verified');

  const stillCharging = [...quiet, txn(back(10), 'ATM SURCHARGE FEE', -3.5, 'f2')];
  const out = checkCancellation(entry, stillCharging, ASOF);
  assert.equal(out.status, 'still_billing');
  assert.equal(out.chargedSince, 3.5);
});

test('a group cleanup watches every service being dropped', () => {
  const entry = { status: 'cancelled', kind: 'overlap', merchant: 'HULU + DISNEY PLUS', cancelledOn: back(40), cadenceDays: 30, watch: { merchants: ['HULU', 'DISNEY PLUS'] } };
  const one = [txn(back(5), 'DISNEY PLUS', -13.99, 'd1')];
  const out = checkCancellation(entry, one, ASOF);
  assert.equal(out.status, 'still_billing', 'one survivor is enough to fail the check');
  assert.equal(out.lastChargeMerchant, 'DISNEY PLUS');
});

test('a price rise counts as sorted only once the raised amount stops', () => {
  const entry = { status: 'cancelled', kind: 'price_creep', merchant: 'NETFLIX COM', cancelledOn: back(40), cadenceDays: 30, watch: { merchants: ['NETFLIX COM'], minAmount: 17.98 } };
  const downgraded = [txn(back(5), 'NETFLIX.COM', -9.99, 'n1')];
  assert.equal(checkCancellation(entry, downgraded, ASOF).status, 'verified', 'a cheaper tier means it worked');
  const unchanged = [txn(back(5), 'NETFLIX.COM', -17.99, 'n2')];
  assert.equal(checkCancellation(entry, unchanged, ASOF).status, 'still_billing');
});

test('what you cancelled is listed as done, and not expected, from that day', async () => {
  const { judgementId, withoutCancelled } = await import('../server/analysis/bloat.js');
  const { activeRecurring: active } = await import('../server/analysis/recurring.js');
  const rows = monthlySeries('SPOTIFY USA', Array(6).fill(11.99), 4).map((t) => ({ ...t, accountId: 'card' }));
  const entry = (more = {}) => ({ x: { status: 'cancelled', kind: 'self_reported_unused', merchant: 'SPOTIFY USA', cancelledOn: ASOF, cadenceDays: 30, annualCost: 143.88, watch: { merchants: ['SPOTIFY USA'] }, ...more } });
  const coming = (cleanup) => active(withoutCancelled(detectRecurring(rows, ASOF), cleanup)).length;
  assert.equal(coming({}), 1);
  assert.equal(coming(entry()), 0, 'cancelled today, so not coming next month');
  assert.equal(coming(entry({ cancelledOn: back(20) })), 1, 'it charged again, so it is');
  assert.equal(coming(entry({ watch: { merchants: ['SPOTIFY USA'], minAmount: 11.98 } })), 1, 'a price talked down is still a bill');
  const bloat = bloatFor(rows, entry());
  assert.deepEqual(bloat.done.map((d) => [d.merchant, d.status, d.annualCost, d.cancelled]), [['SPOTIFY USA', 'cancelled', 143.88, true]]);
  assert.equal(bloat.review.length, 0, 'and not asked about again');
  // Said unused, then kept after all: it no longer says you don't use it.
  const judged = { [judgementId('SPOTIFY USA')]: { status: 'judged', verdict: 'unused' } };
  const { id, title } = bloatFor(rows, judged).items[0];
  assert.match(title, /^You don't use /);
  assert.doesNotMatch(bloatFor(rows, { ...judged, [id]: { status: 'kept' } }).kept[0].title, /don't use/);
});

test('a cancellation is not called a saving until the rows go far enough to show it', () => {
  const entry = { status: 'cancelled', merchant: 'ZENFLOW YOGA', cancelledOn: back(45), cadenceDays: 30, annualCost: 348 };
  const rows = [{ ...txn(back(60), 'ZENFLOW YOGA', -29, 'z1'), accountId: 'card' }];
  const out = checkCancellation(entry, rows, ASOF, new Map([['card', back(44)]]));
  assert.deepEqual([out.status, out.behind], ['cancelled', true]);
  assert.equal(checkCancellation(entry, rows, ASOF, new Map([['card', back(1)]])).status, 'verified');
});

test('a price rise or a fee that comes back is never called a cancellation', () => {
  const z = { status: 'cancelled', merchant: 'NETFLIX COM', cancelledOn: back(40), chargeCount: 1, chargedSince: 17.99, lastChargeDate: back(5), lastChargeMerchant: 'NETFLIX COM' };
  const said = (more) => buildBloatAlerts({ zombies: [{ ...z, ...more }], open: [], queued: [], totals: { availableAnnual: 0 } }, ASOF)[0];
  const price = said({ watch: { merchants: ['NETFLIX COM'], minAmount: 17.98 } }), fee = said({ merchant: 'Bank fees', watch: { category: 'Fees', foreign: false } });
  assert.match(price.title, /is still charging the higher price$/);
  assert.equal(fee.title, 'Your bank charged a fee again');
  for (const a of [price, fee]) { assert.doesNotMatch(a.title + a.body, /cancel/i); assert.equal(a.severity, 'warn'); }
  assert.match(said({ watch: { merchants: ['NETFLIX COM'] } }).title, /billed you again after you cancelled$/);
});

test('a service already cancelled is not recommended for cancellation again', () => {
  const rows = [
    ...monthlySeries('PELOTON MEMBERSHIP', Array(6).fill(44), 4),
    ...monthlySeries('PLANET FITNESS MEMBERSHIP', Array(6).fill(24.99), 6),
    ...monthlySeries('ZENFLOW YOGA ONLINE', Array(6).fill(29), 8),
  ];
  const before = bloatFor(rows).items.find((i) => i.kind === 'overlap');
  assert.equal(before.members.length, 3);

  const cleanup = {
    zen: { status: 'cancelled', merchant: 'ZENFLOW YOGA ONLINE', cancelledOn: back(40), cadenceDays: 30, watch: { merchants: ['ZENFLOW YOGA ONLINE'] } },
  };
  const after = bloatFor(rows, cleanup).items.find((i) => i.kind === 'overlap');
  assert.equal(after.members.length, 2, 'the cancelled service drops out of the comparison');
  assert.ok(!after.evidence.drop.includes('ZENFLOW YOGA ONLINE'));
  assert.ok(after.annualSaving < before.annualSaving, 'and out of the savings total');
});

// ------------------------------------------------------------ readable names
test('a row is shown by the name people use, not the bank\'s text', () => {
  const cases = {
    'TST* SWEETGREEN': 'Sweetgreen',
    'SQ *BLUE BOTTLE COFFEE': 'Blue Bottle Coffee',
    'PAYPAL *NETFLIX': 'Netflix',
    'AMAZON.COM*M12KD': 'Amazon',
    'AMAZON MKTPL AMZN.COM/BILL WA': 'Amazon Marketplace',
    'DOORDASH*ORDER 4471': 'DoorDash Order',
    'STARBUCKS STORE 8871': 'Starbucks',
    "TRADER JOE'S #221": "Trader Joe's",
    'TRADER JOE S #123': "Trader Joe's",
    'LOWE S #1102': "Lowe's",
    'US BANK S CORP': 'US Bank S Corp',
    'PGANDE WEB ONLINE': 'PG&E',
    'YOU BOUGHT FIDELITY 500 INDEX FUND (FXAIX)': 'You Bought Fidelity 500 Index Fund (FXAIX)',
    'DIVIDEND RECEIVED VANGUARD TOTAL STOCK MARKET ETF (VTI)': 'Dividend Received Vanguard Total Stock Market ETF (VTI)',
    'WHOLE FOODS MKT 10382': 'Whole Foods Market',
    'ACH CREDIT NORTHWIND PAYROLL': 'Northwind Payroll',
    'NETFLIX.COM': 'Netflix',
    'UBER   *TRIP HELP.UBER.COM': 'Uber Trip',
    'SPOTIFY USA': 'Spotify',
    'PG&E ELECTRIC UTILITY': 'PG&E',
    '7-ELEVEN 32145': '7-Eleven',
    'SQ *JOE & THE JUICE': 'Joe & the Juice',
    'PURCHASE AUTHORIZED ON 12/17 STARBUCKS STORE 05544 SAN MATEO CA S586351234 CARD 1234': 'Starbucks',
    'NORTHWIND INC DES:PAYROLL ID:XXXXX12 INDN:DOE,JANE CO ID:XXXXX PPD': 'Northwind Inc',
  };
  for (const [raw, want] of Object.entries(cases)) assert.equal(readableName(raw), want, raw);
  assert.equal(readableName('#12345'), '#12345', 'a description that is all code is shown as it is');
});

test('your name for a merchant wins, and the bank text stays on the row', () => {
  const plain = withName({ description: 'TST* SWEETGREEN', merchant: 'SWEETGREEN' });
  assert.equal(plain.name, 'Sweetgreen');
  assert.equal(plain.description, 'TST* SWEETGREEN', 'search, export and the tooltip still have it');
  const aliased = withName({ description: 'TST* SWEETGREEN', merchant: 'salad place', aliasOf: 'SWEETGREEN' });
  assert.equal(aliased.name, 'salad place', 'not title-cased or tidied');
});

test('flags speak of a merchant by its readable name, and keep the merchant in their keys', () => {
  const asOf = '2026-12-19';
  const txns = [
    { id: 'a', date: '2026-12-16', description: 'DOORDASH*ORDER 4471', merchant: 'DOORDASH ORDER', amount: -48.72, category: 'Dining' },
    { id: 'b', date: '2026-12-16', description: 'DOORDASH*ORDER 4471', merchant: 'DOORDASH ORDER', amount: -48.72, category: 'Dining' },
  ];
  const names = merchantNames(txns);
  assert.equal(names.get('DOORDASH ORDER'), 'DoorDash Order');
  setMerchantNames(names);
  try {
    assert.equal(say('DOORDASH ORDER'), 'DoorDash Order');
    assert.equal(say('NEVER SEEN'), 'NEVER SEEN', 'an unknown merchant is said as it is');
    const report = buildReport(txns, {}, asOf);
    const dup = buildAlerts(txns, report, {}, asOf).alerts.find((a) => a.type === 'duplicate_charge');
    assert.match(dup.title, /at DoorDash Order$/);
  } finally {
    setMerchantNames(new Map());
  }
});

test('spending what is safe a day, today and every day after, never passes what is left', () => {
  const rows = [];
  for (const m of ['09', '10', '11', '12']) {
    rows.push(txn(`2026-${m}-01`, 'ACME CORP PAYROLL', 4000), txn(`2026-${m}-02`, 'RENT PAYMENT', -1500));
    if (m !== '12') rows.push(txn(`2026-${m}-10`, 'NORDSTROM #0412', -700));
  }
  rows.push(txn('2026-12-05', 'NORDSTROM #0412', -1661.55));
  const on = (day) => buildReport(rows, {}, `2026-12-${day}`);
  assert.equal(on('01').daysLeft, 31, 'the first of the month has the whole month');
  for (const day of ['06', '20', '28', '30', '31']) {
    const r = on(day);
    const { safeToSpendPerDay: each, remaining } = r.affordability;
    assert.equal(r.daysLeft, 32 - Number(day), 'today is one of the days left');
    assert.ok(each > 0 && each * r.daysLeft <= remaining, `Dec ${day}: $${each} for ${r.daysLeft} days is within $${remaining}`);
    assert.ok(remaining - each * r.daysLeft < r.daysLeft, 'and leaves only the odd dollars');
  }
  // The same in a budget, which said nothing at all on the last day.
  const e = (day) => buildBudget(on(day), [{ category: 'Shopping', amount: 2000, rollover: false, from: '2026-10' }], `2026-12-${day}`);
  assert.equal(e('28').envelopes[0].safePerDay, 84, '$338.45 over four days');
  assert.equal(e('28').totals.daysLeft, 4);
  assert.equal(e('31').envelopes[0].safePerDay, 338);
});

test('the notification digest counts flags the way the page does and says how far over the month is', () => {
  const dashboard = {
    report: { monthLabel: 'December 2026', totals: { spendMTD: 5606 }, affordability: { remaining: -680.13, safeToSpendPerDay: 0 } },
    openAlerts: [{ id: 'a' }, { id: 'b' }, { id: 'c', inCleanup: true }],
  };
  assert.equal(digest(dashboard), 'December 2026: $5,606 spent · $680 over what you had for extras · 2 things to look at, 1 more under Ways to save');

  dashboard.report.affordability = { remaining: 400, safeToSpendPerDay: 36.4 };
  dashboard.openAlerts = [];
  assert.equal(digest(dashboard), 'December 2026: $5,606 spent · $400 left ($36/day) · nothing to look at');

  dashboard.report.daysLeft = 1;
  assert.equal(digest(dashboard), 'December 2026: $5,606 spent · $400 left · nothing to look at');
});

test('pay on the 1st and 15th is twice a month, not every two weeks', () => {
  const rows = [];
  for (const m of ['06', '07', '08', '09', '10', '11', '12']) {
    // August 15th 2026 is a Saturday: paid on Friday the 14th.
    rows.push(txn(`2026-${m}-01`, 'NORTHWIND INC PAYROLL PPD ID: 9111', 3200), txn(`2026-${m}-${m === '08' ? '14' : '15'}`, 'NORTHWIND INC PAYROLL PPD ID: 9111', 3200));
  }
  const [pay] = detectIncomeRecurring(rows, '2026-12-20');
  assert.equal(pay.cadence, 'twice-monthly');
  assert.deepEqual(pay.daysOfMonth, [1, 15]);
  assert.equal(pay.nextExpected, '2027-01-01', 'not December 29th, two weeks after the 15th');
  assert.equal(pay.monthlyCost, 6400);

  // Every other Friday drifts through the month and stays every two weeks.
  const fortnightly = [];
  for (let d = new Date(Date.UTC(2026, 5, 5)); d <= new Date(Date.UTC(2026, 11, 18)); d = new Date(d.getTime() + 14 * 86400000)) {
    fortnightly.push(txn(d.toISOString().slice(0, 10), 'NORTHWIND INC PAYROLL PPD ID: 9111', 3200));
  }
  const [bi] = detectIncomeRecurring(fortnightly, '2026-12-20');
  assert.equal(bi.cadence, 'biweekly');
  assert.equal(bi.daysOfMonth, null);
  assert.equal(bi.nextExpected, '2027-01-01', 'December 18th plus 14 days');
});

test('biweekly pay: a month with a third paycheck does not set income', () => {
  // Fridays every two weeks from 2026-06-05: July has three (3, 17, 31).
  const rows = [];
  for (let d = new Date(Date.UTC(2026, 5, 5)); d <= new Date(Date.UTC(2026, 11, 18)); d = new Date(d.getTime() + 14 * 86400000)) {
    rows.push(txn(d.toISOString().slice(0, 10), 'NORTHWIND INC PAYROLL PPD ID: 9111', 3200));
  }
  for (const m of ['06', '07', '08', '09']) rows.push(txn(`2026-${m}-01`, 'OAKWOOD PROPERTY MGMT RENT', -2400));
  const r = buildReport(rows, {}, '2026-09-20');
  assert.equal(r.monthly.find((m) => m.key === '2026-07').income, 9600, 'July brought three paychecks');
  assert.equal(r.affordability.income, 6400, 'the typical month has two, with July in the window');
});

// ------------------------------------------------- which sign means money out
const signs = (rows) => parseCSV(['Date,Description,Amount', ...rows.map(([d, a], i) => `2026-11-${String(i + 1).padStart(2, '0')},${d},${a}`)].join('\n'), { accountId: 'a' });
const amountOf = (r, d) => r.transactions.find((t) => t.description === d).amount;

test('a savings file is mostly deposits, and they are money in', () => {
  const r = signs([['DEPOSIT', 450], ['INTEREST PAID', 3.1], ['Requested transfer from CHASE', 200], ['WITHDRAWAL', -100]]);
  assert.equal(amountOf(r, 'DEPOSIT'), 450);
  assert.equal(amountOf(r, 'INTEREST PAID'), 3.1);
  assert.equal(amountOf(r, 'WITHDRAWAL'), -100);
  assert.equal(amountOf(signs([['MOBILE DEPOSIT', 50], ['DEPOSIT 00231', 20]]), 'MOBILE DEPOSIT'), 50, 'nothing but deposits');
});

test('a card file that lists charges as positive is still read as spending', () => {
  const shops = [['TRADER JOE S #123', 80], ['NETFLIX.COM', 17.99], ['SHELL OIL 5744', 41]];
  assert.equal(amountOf(signs(shops), 'NETFLIX.COM'), -17.99);
  assert.equal(amountOf(signs([...shops, ['DEPOSIT LAKE HOUSE RENTAL', 300]]), 'NETFLIX.COM'), -17.99, 'one row that says deposit does not outvote the shops');
  assert.equal(amountOf(signs([...shops, ['INTEREST CHARGE ON PURCHASES', 12], ['ONLINE TRANSFER FROM CHECKING', -150]]), 'ONLINE TRANSFER FROM CHECKING'), 150, 'paying it off is money in');
  assert.equal(amountOf(signs([['ZZYZX LLC', 80], ['QWERTY CO', 12], ['PLUGH INC', 9]]), 'QWERTY CO'), -12, 'and with nothing recognised, by the count, as before');
});

test('a checking file with more money in than out by count is not turned round', () => {
  const r = signs([['ACME PAYROLL', 1500], ['ACME PAYROLL', 1500], ['MOBILE DEPOSIT', 60], ['VENMO CASHOUT', 40], ['TRADER JOE S #9', -88]]);
  assert.equal(amountOf(r, 'TRADER JOE S #9'), -88);
});

// --------------------------------------------------------- transaction ids
test('two different charges never share an id, however long the history', async () => {
  const { hashId, setRowId } = await import('../server/util.js');
  const seen = new Map();
  let pair = null;
  for (let i = 0; !pair && i < 2_000_000; i++) {
    const id = hashId('chk', `charge ${i}`, '0');
    if (seen.has(id)) pair = [seen.get(id), i]; else seen.set(id, i);
  }
  const [a, b] = pair.map((i) => setRowId({}, 'chk', `charge ${i}`, '0'));
  assert.equal(a.shortId, b.shortId, 'the old ids clashed');
  assert.notEqual(a.id, b.id);
});

test('a row saved under its old short id is recognised when it is imported again', async () => {
  const { Store } = await import('../server/store.js');
  const rows = () => signs([['DEPOSIT', 450], ['WITHDRAWAL', -100]]).transactions;
  const books = Object.assign(Object.create(Store.prototype), {
    state: { transactions: rows().map((t) => ({ ...t, id: t.shortId })), accounts: [], revision: 1 },
  });
  const r = books.addTransactions(rows(), null);
  assert.deepEqual([r.added, r.duplicates], [0, 2]);
  assert.equal(JSON.stringify(rows()).includes('shortId'), false, 'the short id is never saved');
});

// ------------------------------------------------------- the first download

test('a first month that starts late is not taken for a usual month', () => {
  // A card's last 30 days: July 27th on, seen on August 22nd.
  const rows = [
    txn('2026-07-27', 'TRADER JOE S #12', -41), txn('2026-07-29', 'SHELL OIL 57444', -47),
    txn('2026-08-03', 'TRADER JOE S #12', -88), txn('2026-08-09', 'CHIPOTLE 1234', -16),
    txn('2026-08-17', 'TRADER JOE S #12', -71),
  ];
  const r = buildReport(rows, {}, ASOF);
  assert.equal(r.baseline.monthsUsed, 0, 'five days of July say nothing about a usual month');
  assert.ok(r.movers.every((m) => !m.isNew), 'nothing is "new this month" with nothing before it');
  assert.equal(r.totals.spendLastMonth, 0, 'and there is no last month to be more than');
  assert.equal(r.since, '2026-07-27');

  // From the first week it is close enough to the whole month.
  const whole = buildReport([txn('2026-07-02', 'TRADER JOE S #12', -60), ...rows], {}, ASOF);
  assert.equal(whole.baseline.monthsUsed, 1);
  assert.ok(whole.totals.spendLastMonth > 0);
});

test('a card paid from checking that is not here is pointed out, and one that is here is not', async () => {
  const { cardsNotHere } = await import('../server/analysis/transfers.js');
  const { buildCardAlerts } = await import('../server/analysis/alerts.js');
  const on = (accountId, t) => ({ ...t, id: `${accountId}-${t.id}`, accountId });
  const bank = { id: 'chk', name: 'Checking', type: 'checking' };
  const card = { id: 'citi', name: 'Citi card', type: 'credit' };
  const paid = on('chk', txn('2026-08-10', 'CITI CARD ONLINE PAYMENT', -842.1));
  const amex = on('chk', txn('2026-08-12', 'AMERICAN EXPRESS ACH PMT', -300));
  const citiRows = [on('citi', txn('2026-07-20', 'TARGET 0123', -50)), on('citi', txn('2026-08-10', 'ONLINE PAYMENT, THANK YOU', 842.1)), on('citi', txn('2026-08-20', 'TARGET 0123', -20))];

  assert.deepEqual(cardsNotHere([paid], [bank], ASOF).map((c) => c.amount), [842.1]);
  assert.deepEqual(cardsNotHere([paid, ...citiRows], [bank, card], ASOF), [], 'its other half is on the card');
  assert.deepEqual(cardsNotHere([paid, amex, ...citiRows], [bank, card], ASOF).map((c) => c.amount), [300], 'a second card still counts');
  assert.deepEqual(cardsNotHere([paid, citiRows[2]], [bank, card], ASOF), [], "the card's file starts after the payment, so it can't be told");
  assert.deepEqual(cardsNotHere([paid, citiRows[0], citiRows[2]], [bank, card], ASOF), [], 'a card whose file leaves its payments out');
  assert.deepEqual(cardsNotHere([{ ...paid, date: '2026-05-10' }], [bank], ASOF), [], 'not one paid months ago');

  const [a] = buildCardAlerts(cardsNotHere([paid], [bank], ASOF), ASOF);
  assert.match(a.body, /\$842\.10 went to Citi Card on Aug 10\. What you bought with that card isn't counted/i);
  const [later] = buildCardAlerts([{ merchant: a.evidence.merchant, amount: 10, date: '2026-08-20' }], ASOF);
  assert.equal(later.id, a.id, 'dismissed once, next month does not bring it back');
});

test('the bill of a card that is not here can count as spending, and never beside its own purchases', async () => {
  const { applyCards, cardsNotHere } = await import('../server/analysis/transfers.js');
  const { PICKABLE } = await import('../server/analysis/categorize.js');
  const on = (accountId, t) => ({ ...t, id: `${accountId}-${t.id}`, accountId });
  const bank = { id: 'chk', name: 'Checking', type: 'checking' };
  const card = { id: 'citi', name: 'Citi card', type: 'credit' };
  const bills = ['2026-06-10', '2026-07-10', '2026-08-10'].map((d, i) => on('chk', txn(d, 'CITI CARD ONLINE PAYMENT', -(800 + i))));
  const key = cardsNotHere(bills, [bank], ASOF)[0].key;
  const spent = (rows) => rows.filter((t) => t.category === 'Card bills').map((t) => t.amount);

  assert.deepEqual(spent(applyCards(bills, {}, [bank])), [], 'not until you say');
  const counted = applyCards(bills, { [key]: { with: [] } }, [bank]);
  assert.deepEqual(spent(counted), [-800, -801, -802]);
  assert.deepEqual(cardsNotHere(counted, [bank], ASOF), [], 'and it stops being missing');
  assert.equal(buildReport(counted, {}, ASOF).thisMonth.spend, 802);
  assert.deepEqual(spent(applyCards(bills, { [key]: { with: [] } }, [bank, card])), [], 'a card added since may be the one, so it is asked again');
  assert.deepEqual(spent(applyCards(bills, { [key]: { with: [] } }, [bank], { [bills[0].id]: 'Transfer' })), [-801, -802], 'a row you filed yourself stays');
  assert.ok(!PICKABLE.includes('Card bills'), 'never offered to choose');

  // Two Citi cards, paid in the same words, and only one of them here.
  const mine = [on('citi', txn('2026-05-20', 'TARGET 0123', -50)), ...bills.map((b, i) => on('citi', txn(b.date, 'ONLINE PAYMENT, THANK YOU', 800 + i))), on('citi', txn('2026-08-20', 'TARGET 0123', -20))];
  const other = ['2026-07-15', '2026-08-12'].map((d, i) => on('chk', txn(d, 'CITI CARD ONLINE PAYMENT', -(300 + i))));
  const both = [...bills, ...other, ...mine];
  assert.deepEqual(cardsNotHere([...bills, other[1], ...mine], [bank, card], ASOF), [], 'one that finds no match may only be late');
  assert.deepEqual(cardsNotHere(both, [bank, card], ASOF).map((c) => c.amount), [301]);
  assert.deepEqual(spent(applyCards(both, { [key]: { with: ['citi'] } }, [bank, card])), [-300, -301], 'the bills of the one here are not spending');
});

test("Chase's transfer to savings is money put aside, not left to spend", () => {
  assert.equal(categorize('ONLINE TRANSFER TO SAV ...7788 TRANSACTION#: 123', -300).category, 'Savings');
  assert.equal(categorize('ONLINE TRANSFER FROM SAV ...7788', 300).category, 'Transfer');
  assert.equal(categorize('ONLINE TRANSFER TO CHK ...1234', -300).category, 'Transfer');
});

test('the same check each month is a bill, counted as housing until you say, and asked about once', async () => {
  const { nameChecks, applyChecks, checksToAsk } = await import('../server/analysis/checks.js');
  const { withName } = await import('../server/analysis/categorize.js');
  const rows = nameChecks([
    txn('2026-05-01', 'Check Paid #1040', -1850), txn('2026-06-01', 'CHECK 1041', -1850), txn('2026-07-01', 'CHECK # 1042', -1850),
    txn('2026-07-09', 'CHECK 1043', -220), txn('2026-06-12', 'CHECK 1044', -75), txn('2026-07-12', 'CHECK 1045', -75), txn('2026-07-15', 'CHECKERS DRIVE IN', -12),
  ]);
  const of = (d) => rows.find((t) => t.description.includes(d));
  assert.equal(new Set(['1040', '1041', '1042'].map((n) => of(n).merchant)).size, 1);
  assert.equal(of('1040').category, 'Housing');
  assert.equal(withName(of('1040')).name, 'Check for $1,850');
  assert.equal(of('1043').category, 'Other', 'one on its own is left alone');
  assert.equal(of('1044').category, 'Other', 'too small to guess at');
  assert.ok(!of('CHECKERS').check);
  assert.deepEqual(checksToAsk(rows).map((c) => [c.amount, c.count, c.last]), [[1850, 3, '2026-07-01']]);

  const rec = detectRecurring(rows, '2026-07-20');
  assert.ok(committedBills(rec).some((r) => r.typicalAmount === 1850));
  assert.ok(!subscriptionsOnly(rec).some((r) => /^Check/.test(r.merchant)), 'not something to cancel');

  const said = { [of('1040').merchant]: 'Childcare' };
  assert.equal(applyChecks(rows, said).find((t) => t.description.includes('1040')).category, 'Childcare');
  assert.deepEqual(checksToAsk(applyChecks(rows, said), said), [], 'asked once');
});

test('a big monthly payment to a name nobody knows is a bill, and asked about once', async () => {
  const { guessBills, applyChecks, checksToAsk } = await import('../server/analysis/checks.js');
  const line = (n) => `THE MARLOWE      WEB PMTS   ${100200 + n}     WEB ID: 1203989213`;
  const rows = guessBills([
    ...['2026-05-01', '2026-06-01', '2026-07-01'].map((d, i) => txn(d, line(i), i === 2 ? -1910 : -1850)),
    ...['2026-05-03', '2026-05-20', '2026-06-11'].map((d) => txn(d, 'HARLOW INTERIORS', -640)),
    ...['2026-05-09', '2026-06-09', '2026-07-09'].map((d) => txn(d, 'ORCHID STUDIO', -120)),
    txn('2026-06-15', 'BLUEFIN MARINE', -2400), txn('2026-07-15', 'BLUEFIN MARINE', -900),
  ]);
  const of = (d) => rows.filter((t) => t.description.includes(d)).map((t) => t.category);
  assert.deepEqual(of('MARLOWE'), ['Housing', 'Housing', 'Housing'], 'the rent went up, and is still the rent');
  for (const d of ['HARLOW', 'ORCHID', 'BLUEFIN']) assert.ok(of(d).every((c) => c === 'Other'), `${d} is no monthly bill`);
  const [ask, ...more] = checksToAsk(rows);
  assert.deepEqual([ask.to, ask.amount, ask.count, more.length], ['The Marlowe', 1910, 3, 0]);
  const said = { [ask.key]: 'Savings' };
  assert.ok(applyChecks(rows, said).filter((t) => t.description.includes('MARLOWE')).every((t) => t.category === 'Savings'));
  assert.deepEqual(checksToAsk(applyChecks(rows, said), said), []);
  const saved = [1, 2, 3].flatMap((m) => [txn(`2026-0${m}-01`, 'ONLINE BANKING', -500), { ...txn(`2026-0${m}-02`, 'DEPOSIT', 500), accountId: 'savings' }]);
  assert.ok(guessBills(saved).every((t) => t.category !== 'Housing'), 'money that reaches your own savings is no rent');
  const mine = guessBills([1, 2, 3].map((m) => ({ ...txn(`2026-0${m}-01`, line(m), -1850), category: 'Other', categorySource: 'override' })));
  assert.ok(mine.every((t) => t.category === 'Other'), 'what you filed yourself stays');
});

test('what an employer pays back is not pay, and comes off the month of the trip', async () => {
  const { matchTrips, buildMonthly } = await import('../server/analysis/report.js');
  const { categorize } = await import('../server/analysis/categorize.js');
  for (const d of ['HALVORSEN GROUP  EXP REIMB  PPD ID: 9222222204', 'CONCUR TECHNOLOG HALVORSEN PPD ID: 1911608052', 'EXPENSIFY INC.   REIMBURSE', 'NORTHWIND EXPENSES', 'ACME EXP PMT']) assert.equal(categorize(d, 900).category, 'Travel', d);
  assert.equal(categorize('HEALTHEQUITY HSA REIMB', 80).category, 'Health');
  for (const d of ['HALVORSEN GROUP  PAYROLL    PPD ID: 9222222201', 'EXPRESS SCRIPTS PAYROLL']) assert.equal(categorize(d, 900).category, 'Income', d);
  assert.notEqual(categorize('AMERICAN EXP PMT', 900).category, 'Travel');
  const rows = matchTrips([
    txn('2026-05-01', 'PARKVIEW APTS WEB PMTS', -1850), txn('2026-05-12', 'MARRIOTT CHICAGO', -700), txn('2026-05-13', 'TST* THE GAGE', -100),
    txn('2026-06-01', 'PARKVIEW APTS WEB PMTS', -1850), txn('2026-06-01', 'HALVORSEN GROUP EXP REIMB', 800),
  ]);
  assert.deepEqual(buildMonthly(rows, ['2026-05', '2026-06']).map((m) => [m.income, m.spend]), [[0, 1850], [0, 1850]]);
  const late = matchTrips([txn('2026-01-10', 'MARRIOTT CHICAGO', -700), txn('2026-06-01', 'HALVORSEN GROUP EXP REIMB', 800)]);
  assert.equal(late[1].paidFor, undefined, 'five months later could be for anything');
  const airline = matchTrips([txn('2026-05-10', 'VUELING AIRLINES', -212), txn('2026-05-20', 'MARRIOTT CHICAGO', -700), txn('2026-06-01', 'VUELING AIRLINES', 100)]);
  assert.equal(airline[2].paidFor, undefined, "a seller's own refund is not a repaid trip");
});

test("a card's word for a ride is not taken over the ride, and a foreign fee isn't one to ask back", async () => {
  const { parseCSV } = await import('../server/ingest/csv.js');
  const read = (head, rows) => parseCSV([head, ...rows].join('\n'), { accountId: 'c' }).transactions.map((t) => t.category);
  assert.deepEqual(read('Transaction Date,Post Date,Description,Category,Type,Amount,Memo', [
    '06/01/2026,06/02/2026,UBER   *TRIP,Travel,Sale,-24.10,', '06/02/2026,06/03/2026,HYATT PLACE AUSTIN,Travel,Sale,-480.00,', '06/03/2026,06/04/2026,AMAZON PRIME*2K4,Shopping,Sale,-14.99,', '06/04/2026,06/05/2026,WHOLEFDS MKT,Shopping,Sale,-31.00,']),
  ['Transport', 'Travel', 'Subscriptions', 'Shopping']);
  assert.deepEqual(read('Date,Description,Category,Amount', ['2026-06-01,UBER TRIP,Travel,-24.10', '2026-06-02,CAFE,Dining,-4.10']), ['Travel', 'Dining'], 'your own list keeps your word');
  const abroad = ['2026-06-10', '2026-06-11'].map((d) => ({ ...txn(d, 'FOREIGN TRANSACTION FEE', -3.2), category: 'Fees' }));
  const { items } = bloatFor(abroad);
  assert.match(items.find((i) => i.merchant === 'Foreign fees').reason, /Banks don't give these back/);
  assert.ok(!items.some((i) => i.merchant === 'Bank fees'));
});

test('pay twice a month is counted twice, even in a month where one slipped into the next', async () => {
  const { buildReport, steadyPay } = await import('../server/analysis/report.js');
  const days = ['2026-05-15', '2026-05-29', '2026-06-15', '2026-07-01', '2026-07-15', '2026-07-31'];
  const pay = days.map((d) => txn(d, 'ACME PAYROLL', 2650));
  assert.equal(steadyPay(pay, '2026-08-05'), 5300);
  const spend = ['2026-05-02', '2026-06-10', '2026-07-10'].map((d) => txn(d, 'TRADER JOE S #12', -60));
  const card = ['2026-06-03', '2026-06-20'].map((d) => txn(d, 'TARGET', -40));
  assert.equal(buildReport([...pay.filter((t) => t.date > '2026-06-01'), ...spend, ...card], undefined, '2026-08-05').affordability.income, 5300);
  assert.equal(steadyPay(['2026-05-01', '2026-06-01', '2026-07-01'].map((d) => txn(d, 'ACME PAYROLL', 4000)), '2026-07-20'), 4000);
});

test('kept is counted from when pay can be seen, not from a card that starts earlier', async () => {
  const { buildCashFlow, buildYearReview } = await import('../server/analysis/insights.js');
  const on = (accountId, t) => ({ ...t, accountId });
  const rows = [on('card', txn('2026-05-03', 'TARGET', -900)), on('card', txn('2026-06-03', 'TARGET', -400)), on('card', txn('2026-07-03', 'TARGET', -400)),
    on('bank', txn('2026-06-01', 'ACME PAYROLL', 1000)), on('bank', txn('2026-07-01', 'ACME PAYROLL', 1000))];
  const cf = buildCashFlow(rows, 12, '2026-07-20');
  assert.equal(cf.series.length, 3, 'May is still drawn');
  assert.equal(cf.totals.net, 1200);
  assert.equal(cf.totals.netFrom, 'June 2026');
  assert.equal(cf.totals.netRate, 60, 'of the $2,000 that came in since');
  const year = buildYearReview(rows, 2026, '2026-07-20');
  assert.equal(year.saved, 1200);
  assert.equal(year.total, 1700, 'what was spent is all of it');
  assert.equal(buildCashFlow(rows.filter((t) => t.date > '2026-05-31'), 12, '2026-07-20').totals.netFrom, null);
});

test('no past is worked back for net worth from a card alone, with no pay in sight', async () => {
  const { buildNetWorth } = await import('../server/analysis/networth.js');
  const accounts = [{ id: 'fid', name: 'Fidelity', type: 'investment', balance: 5000 }, { id: 'card', name: 'Citi', type: 'credit', balance: null }];
  const rows = ['2026-05-03', '2026-06-03', '2026-07-03'].map((d) => ({ ...txn(d, 'TARGET', -400), accountId: 'card' }));
  const card = buildNetWorth(accounts, [], '2026-07-20', 12, {}, rows);
  assert.equal(card.change, null, 'it fell by whatever the card bought, every month');
  assert.equal(card.noPay, true);
  const paid = ['2026-05-01', '2026-06-01', '2026-07-01'].map((d) => ({ ...txn(d, 'ACME PAYROLL', 1000), accountId: 'bank' }));
  const both = buildNetWorth([...accounts, { id: 'bank', name: 'Chase', type: 'checking', balance: 900 }], [], '2026-07-20', 12, {}, [...rows, ...paid]);
  assert.equal(both.noPay, false);
  assert.equal(both.change.amount, 1000, 'the bank went up by $1,000; what the card owes is in neither figure');
});

test('one charge at a new price is a price rise, not an amount that varies', () => {
  const at = (amounts) => detectRecurring(amounts.map((a, i) => txn(`2026-0${i + 2}-03`, 'NETFLIX.COM', -a)), '2026-07-10')[0];
  const up = at([17.99, 17.99, 17.99, 17.99, 17.99, 22.99]);
  assert.equal(subscriptionsOnly([up]).length, 1, 'still a subscription');
  assert.equal(up.typicalAmount, 22.99);
  assert.deepEqual(up.flags.filter((f) => f.type === 'price_increase').map((f) => [f.from, f.to]), [[17.99, 22.99]]);
  assert.ok(!at([15.38, 16.63, 17.33, 15.9, 16.2, 22.99])?.flags.some((f) => f.type === 'price_increase'), 'lunch has no price to rise');
  assert.ok(!at([17.99, 17.99, 17.99, 17.99, 17.99, 90])?.flags.some((f) => f.type === 'price_increase'), 'five times as much is something else');
});

test('a subscription that misses its day has ended; a bill gets longer', () => {
  const at = (merchant, category, days, amount, asOf, through = asOf) => detectRecurring(days.map((date) => ({ id: merchant + date, accountId: 'card', date, description: merchant, merchant, amount: -amount, category })), asOf, new Map([['card', through]]))[0];
  const ended = (r) => r.flags.some((f) => f.type === 'lapsed');
  const monthly = ['2026-07-08', '2026-08-08', '2026-09-08', '2026-10-08'];
  assert.equal(ended(at('HULU', 'Subscriptions', monthly, 18.99, '2026-11-18')), false, 'ten days late');
  assert.equal(ended(at('HULU', 'Subscriptions', monthly, 18.99, '2026-11-19')), true, 'eleven');
  assert.equal(ended(at('HULU', 'Subscriptions', monthly, 18.99, '2026-12-01', '2026-11-10')), false, 'the download it would be in is not here');
  assert.equal(ended(at('COMCAST', 'Utilities', monthly, 79.99, '2026-12-01')), false, 'a late bill is still owed');
  assert.equal(ended(at('COMCAST', 'Utilities', monthly, 79.99, '2026-12-20')), true);
  const yearly = ['2024-03-02', '2025-03-02'];
  assert.deepEqual(['2026-03-20', '2026-03-25'].map((d) => ended(at('NYTIMES', 'Subscriptions', yearly, 120, d))), [false, true], 'a year is not waited for twice');
  // So nothing is said to be paid for twice when one of the two has gone.
  const rows = [['HULU', monthly], ['NETFLIX.COM', [...monthly, '2026-11-08', '2026-12-08']]].flatMap(([m, days]) => days.map((date) => ({ ...txn(date, m, -17.99), accountId: 'card' })));
  assert.equal(findOverlaps(detectRecurring(rows, '2026-12-12', new Map([['card', '2026-12-11']]))).length, 0);
  assert.equal(findOverlaps(detectRecurring(rows.filter((t) => t.date < '2026-11'), '2026-10-20', new Map([['card', '2026-10-19']]))).length, 1);
});

test('a charge due after the download ends is not late, and nothing has lapsed', () => {
  const rows = ['2026-03-03', '2026-04-03', '2026-05-03'].map((d) => ({ ...txn(d, 'NETFLIX.COM', -17.99), accountId: 'card' }));
  const [away] = detectRecurring(rows, '2026-07-20', new Map([['card', '2026-05-20']]));
  assert.equal(away.notIn, true);
  assert.ok(!away.flags.some((f) => f.type === 'lapsed'), 'away for two months, not cancelled');
  const [here] = detectRecurring(rows, '2026-07-20', new Map([['card', '2026-07-19']]));
  assert.ok(!here.notIn);
  assert.ok(here.flags.some((f) => f.type === 'lapsed'), 'the rows go past it and it never came');
});

test('an account is behind by its own habits, whatever the others are', async () => {
  const { accountsBehind } = await import('../server/analysis/report.js');
  const on = (id, days) => days.map((d) => ({ accountId: id, date: d, amount: -5 }));
  const rows = [...on('card', ['2026-06-28', '2026-07-02', '2026-07-09', '2026-07-18']), ...on('bank', ['2026-05-01', '2026-05-15', '2026-06-01', '2026-06-15']),
    ...on('savings', ['2026-04-01', '2026-05-01', '2026-06-01', '2026-07-01']), ...on('closed', ['2026-01-02', '2026-01-09', '2026-01-12', '2026-01-20'])];
  const summary = ['card', 'bank', 'savings', 'closed'].map((id) => ({ id, name: id, lastSeen: rows.filter((t) => t.accountId === id).at(-1).date }));
  assert.deepEqual(accountsBehind(summary, rows, '2026-07-20').map((a) => [a.id, a.through]), [['bank', '2026-06-15']]);
});

test('net worth counts paying a card that is not here as money gone', async () => {
  const { estimatePast } = await import('../server/analysis/networth.js');
  const rows = [txn('2026-07-02', 'ACME PAYROLL', 1000), txn('2026-08-10', 'CITI CARD ONLINE PAYMENT', -842.1), txn('2026-08-12', 'TRADER JOE S #12', -57.9)];
  const bank = { id: 'test', group: 'Cash', kind: 'checking' }, card = { id: 'citi', group: 'Debt', kind: 'credit' };
  const was = (accounts, more = []) => estimatePast([...rows, ...more], 1000, ASOF, 2, accounts).get('2026-07').net;
  assert.equal(was([bank]), 1900);
  assert.equal(was([bank, card]), 1057.9, 'the card is here with no rows: paying it only moved the money');
  const onCard = [{ ...txn('2026-07-05', 'TARGET', -842.1), accountId: 'citi' }, { ...txn('2026-08-11', 'PAYMENT THANK YOU', 842.1), accountId: 'citi' }];
  assert.equal(was([bank, card], onCard), 1057.9, 'and with rows, they show it arrive');
});

test('the notification says what is left only when the page would', () => {
  const d = (over) => ({ report: { monthLabel: 'December 2026', affordability: { allowance: 3000, remaining: 2900, safeToSpendPerDay: 580, ...over }, totals: { spendMTD: 80 } }, openAlerts: [] });
  assert.match(digest(d()), /\$2,900 left/);
  assert.doesNotMatch(digest(d({ provisional: true })), /left/);
  assert.doesNotMatch(digest({ ...d(), people: { unsaid: { sum: 2700 } } }), /left/, 'rent sent by Zelle and not explained');
  assert.doesNotMatch(digest({ ...d(), openAlerts: [{ type: 'card_missing' }] }), /left/);
  assert.doesNotMatch(digest({ ...d(), dataBehind: { days: 9 } }), /left/);
});

// ---- the bank's own balance, given after every row
const CHASE = 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #';
const chaseRows = [
  'DEBIT,12/20/2026,SHELL OIL,-40.00,ACH,2360.00,,', 'DEBIT,12/18/2026,TRADER JOE S,-60.00,ACH,2400.00,,',
  'DEBIT,12/15/2026,CORNER CAFE,-5.00,ACH,2460.00,,', 'CREDIT,12/15/2026,ACME PAYROLL,1500.00,ACH,2465.00,,',
  'DEBIT,12/10/2026,COMCAST,-35.00,ACH,965.00,,', 'DEBIT,12/05/2026,SAFEWAY,-100.00,ACH,1000.00,,',
];
const readChase = (rows) => parseCSV([CHASE, ...rows].join('\n'), { accountId: 'c' });

test('a file whose rows move its balance as it says adds up, in either order and any order within a day', () => {
  const swapped = [chaseRows[0], chaseRows[1], chaseRows[3], chaseRows[2], chaseRows[4], chaseRows[5]];
  for (const rows of [chaseRows, [...chaseRows].reverse(), swapped]) {
    const { transactions, meta } = readChase(rows);
    const r = addsUp(transactions, meta.balances.list);
    assert.deepEqual([r.ok, r.count, r.balance, r.from, r.to], [true, 6, 2360, '2026-12-05', '2026-12-20']);
    assert.equal(meta.balance.amount, 2360);
  }
});

test('a row left out of a file, or between two files, is found to the cent, and filling it clears it', () => {
  const cut = readChase(chaseRows.filter((r) => !r.includes('TRADER')));
  assert.deepEqual(addsUp(cut.transactions, cut.meta.balances.list).problems, [{ from: '2026-12-15', to: '2026-12-20', off: -60 }]);

  const older = readChase(chaseRows.slice(4));
  const newer = readChase(chaseRows.slice(0, 2));
  const both = [...older.transactions, ...newer.transactions];
  const held = joinBalances(older.meta.balances.list, newer.meta.balances.list);
  assert.deepEqual(addsUp(both, held).problems, [{ from: '2026-12-10', to: '2026-12-18', off: 1495 }], 'pay less the coffee');
  const all = readChase(chaseRows);
  assert.equal(addsUp(all.transactions, joinBalances(held, all.meta.balances.list)).ok, true);

  const twice = [...all.transactions, { ...all.transactions[0], id: 'again' }];
  assert.equal(addsUp(twice, all.meta.balances.list).ok, false, 'a row in twice is caught as well');
});

test('charges with no balance yet are left out of the check, not called missing', () => {
  const waiting = 'DEBIT,12/21/2026,SHELL OIL,-12.00,ACH,,,';
  const settled = 'DEBIT,12/21/2026,WALGREENS,-8.00,ACH,2352.00,,';
  const { transactions, meta } = readChase([waiting, settled, ...chaseRows]);
  const r = addsUp(transactions, meta.balances.list);
  assert.deepEqual([r.ok, r.to, r.balance], [true, '2026-12-20', 2360]);
  assert.equal(meta.balance.asOf, '2026-12-21');
  // On a day of their own as well, at the end or just before a settled one.
  for (const rows of [[waiting, ...chaseRows], ['DEBIT,12/22/2026,WALGREENS,-8.00,ACH,2352.00,,', waiting, ...chaseRows]]) {
    const t = readChase(rows);
    assert.deepEqual([addsUp(t.transactions, t.meta.balances.list).ok, t.meta.balances.list.at(-1).to], [true, '2026-12-20']);
  }
  // Scattered through the file, they mean the column can't be relied on.
  assert.equal(readChase([...chaseRows, 'DEBIT,12/10/2026,ODDSHOP,-9.00,ACH,,,']).meta.balances, null);
});

// Oct 1 opens at $1,000. Each file gives only the balance at its end.
const qfxRows = [['20261005', '-100.00', 'SAFEWAY'], ['20261020', '1500.00', 'ACME PAYROLL'], ['20261103', '-60.00', 'TRADER JOE S'], ['20261110', '-900.00', 'CHECK 104'], ['20261203', '-40.00', 'SHELL OIL'], ['20261212', '-35.00', 'COMCAST']];
const readQfx = (from, to, bal, { rows = qfxRows, asOf = to, kind = 'STMTRS' } = {}) => {
  const mine = rows.filter(([d]) => d >= from && d <= to);
  return parseOFX(`<OFX><${kind}><ACCTID>5551234<ACCTTYPE>CHECKING<BANKTRANLIST><DTSTART>${from}<DTEND>${to}${mine.map(([d, a, n]) => row(d, a, d + a, n)).join('')}</BANKTRANLIST><LEDGERBAL><BALAMT>${bal}<DTASOF>${asOf}</LEDGERBAL></${kind}></OFX>`, { accountId: 'q' });
};
const together = (...files) => addsUp([...new Map(files.flatMap((f) => f.transactions).map((t) => [t.id, t])).values()], files.reduce((had, f) => joinBalances(had, f.meta.balances?.list || []), []));

test("Quicken files are checked against each other's balances, and one alone claims nothing", () => {
  const oct = readQfx('20261001', '20261031', '2400.00');
  const nov = readQfx('20261101', '20261130', '1440.00');
  const dec = readQfx('20261201', '20261215', '1365.00');
  assert.equal(together(oct), null, 'its opening balance is only what its own rows say');
  assert.equal(together(oct, oct), null, 'nor does the same file twice');
  for (const files of [[oct, nov, dec], [dec, oct, nov], [oct, readQfx('20261015', '20261215', '1365.00')]]) {
    const r = together(...files);
    assert.deepEqual([r.ok, r.from, r.to, r.balance, r.count], [true, '2026-10-05', '2026-12-15', 1365, 6]);
  }
  // November never downloaded, but a later pair that meets shows the balances can be trusted.
  assert.equal(together(oct, dec), null, 'some banks count what is still on its way, so not on the first try');
  const late = readQfx('20261213', '20261228', '1365.00');
  assert.deepEqual(together(oct, dec, late).problems, [{ from: '2026-10-31', to: '2026-12-03', off: -960 }]);
  assert.equal(together(oct, dec, late, nov).ok, true, 'and adding November clears it');
});

test('a Quicken balance that cannot be tied to its rows is not used', () => {
  assert.equal(readQfx('20261001', '20261031', '1365.00', { asOf: '20261215' }).meta.balances, undefined, "today's balance on an old month");
  assert.equal(readQfx('20261001', '20261105', '2400.00', { asOf: '20261031' }).meta.balances, undefined, 'rows from after it');
  assert.equal(readQfx('20261001', '20261031', '2400.00', { rows: [...qfxRows, ['20261021', 'x', 'SMUDGE']] }).meta.balances, undefined, 'a row that could not be read');
  // The last day's rows may or may not be in the balance: either is fine.
  const next = readQfx('20261104', '20261130', '1440.00');
  for (const bal of ['2340.00', '2400.00']) assert.equal(together(readQfx('20261001', '20261103', bal), next).ok, true, bal);
  // A CSV dates the same rows its own way, so between the two nothing is called missing.
  const mixed = [readQfx('20261001', '20261031', '2400.00'), readQfx('20261201', '20261212', '1365.00'), readQfx('20261213', '20261228', '1365.00')];
  const rows = mixed.flatMap((f) => f.transactions);
  const list = mixed.reduce((had, f) => joinBalances(had, f.meta.balances.list), []);
  assert.equal(addsUp(rows, list).ok, false);
  assert.equal(addsUp([...rows, { date: '2026-11-03', amount: -60, source: 'csv' }], list), null);
});

test('a balance column that cannot be followed says nothing, and one that goes up with spending is what is owed', () => {
  const junk = chaseRows.map((r, i) => { const f = r.split(','); f[5] = String(100 + i * i * 37); return f.join(','); });
  assert.equal(readChase(junk).meta.balances, null);
  const card = readBalances([{ date: '2026-12-03', amount: -20, balance: 70 }, { date: '2026-12-02', amount: -50, balance: 50 }]);
  assert.equal(card.owed, true);
  // A bank connection words and dates its rows its own way: no alarm from that.
  const { transactions, meta } = readChase(chaseRows);
  assert.equal(addsUp(transactions.slice(1).map((t) => ({ ...t, source: 'simplefin' })), meta.balances.list), null);
});

test('four payments two weeks apart are one plan with an end, and the next purchase is another', () => {
  const pay = (days, amount, who = 'AFTERPAY 855-2896014 CA') => days.map((n) => txn(back(n), who, -amount));
  const plans = (rows) => detectRecurring(rows, ASOF);
  // Two of four paid: two to go, then nothing.
  const [open] = plans(pay([18, 4], 30));
  assert.equal(open.paymentsLeft, 2);
  assert.equal(open.annualCost, 60);
  assert.deepEqual(buildUpcoming([open], ASOF, 90).items.map((i) => i.date), [back(-10), back(-24)]);
  // Paid off: nothing more is expected.
  assert.deepEqual(plans(pay([46, 32, 18, 4], 30)), []);
  // A bigger purchase after it isn't a price rise.
  const both = plans([...pay([88, 74, 60, 46], 30), ...pay([18, 4], 52)]);
  assert.equal(both.length, 1);
  assert.deepEqual(both[0].flags, []);
  assert.equal(both[0].typicalAmount, 52);
  // Two at once are kept apart.
  assert.deepEqual(plans([...pay([18, 4], 30), ...pay([20, 6], 52)]).map((r) => r.typicalAmount).sort(), [30, 52]);
});

test('interest is said for what it costs, never as a fee to ask back', () => {
  const rows = [...budgetFixture(), ...[63, 33, 3].map((n) => txn(back(n), 'INTEREST CHARGED TO STANDARD PURCH', -80 - n / 10)), txn(back(4), 'OVERDRAFT FEE FOR A $62.11 CARD PURCHASE', -34, 'f1'), txn(back(3), 'OVERDRAFT FEE FOR A $9.00 CARD PURCHASE', -34, 'f2')];
  const { alerts } = alertsFor(rows);
  const interest = alerts.filter((a) => a.type === 'interest_charged');
  assert.equal(interest.length, 1);
  assert.match(interest[0].title, /^Interest has cost you \$250 in the last year$/);
  const waste = bloatFor(rows).items.find((i) => i.kind === 'fee_waste');
  assert.equal(waste.annualSaving, 68);
  assert.equal(readableName('INTEREST CHARGED TO STANDARD PURCH'), 'Card interest');
  assert.equal(readableName('OVERDRAFT FEE FOR A $62.11 CARD PURCHASE'), 'Overdraft fee');
  assert.equal(readableName('CAPITAL ONE AUTO CARPAY'), 'Capital One Auto');
});

// Paid every other Friday for months, then not. Rent and coffee go on, so the rows run past each day it was due.
const laidOff = (last, asOf, more = []) => {
  const rows = [];
  for (let d = last; d >= '2026-05-01'; d = addDays(d, -14)) rows.push(txn(d, 'HALVORSEN GROUP PAYROLL PPD ID: 9222', 2486));
  for (let m = 5; m <= 12; m++) rows.push(txn(`2026-${String(m).padStart(2, '0')}-01`, 'PARKVIEW APTS WEB PMTS', -1850));
  for (let d = '2026-05-04'; d <= asOf; d = addDays(d, 7)) rows.push(txn(d, 'SAFEWAY #1540', -90));
  rows.push(...more.map(([d, who, amount]) => txn(d, who, amount)));
  return rows.filter((t) => t.date <= asOf);
};
const payOf = (rows, asOf, settings = {}) => {
  const report = buildReport(rows, settings, asOf);
  return { a: report.affordability, alerts: buildAlerts(rows, report, settings, asOf).alerts.filter((x) => /^income_/.test(x.type)) };
};

test('pay that has stopped is not counted on any more', () => {
  const rows = laidOff('2026-10-09', '2026-12-10');
  const { a, alerts } = payOf(rows, '2026-12-10');
  assert.equal(a.income, 0);
  assert.equal(a.safeToSpendPerDay, 0);
  assert.deepEqual(a.payStopped.map((s) => [s.merchant, s.last]), [['HALVORSEN GROUP PAYROLL', '2026-10-09']]);
  assert.deepEqual(alerts.map((x) => [x.type, x.title]), [['income_stopped', 'Pay from HALVORSEN GROUP seems to have stopped']]);
  assert.match(alerts[0].body, /^The last came on Oct 9, and it used to come every 2 weeks\. What's safe to spend now goes by what still comes in: nothing regular\.$/);
  // An income you set is yours: it stands, and the note doesn't claim otherwise.
  const set = payOf(rows, '2026-12-10', { monthlyIncome: 3000 });
  assert.equal(set.a.income, 3000);
  assert.doesNotMatch(set.alerts[0].body, /safe to spend/);
});

test('unemployment pay counts once it has come twice, in place of the pay that stopped', () => {
  const benefit = ['2026-10-27', '2026-11-10', '2026-11-24', '2026-12-08'].map((d) => [d, 'EMPLOYMENT DEVEL EDD DIR DEP', 900]);
  const from = (n, asOf) => payOf(laidOff('2026-10-09', asOf, benefit.slice(0, n)), asOf).a;
  assert.equal(from(4, '2026-12-10').income, 1800);
  assert.deepEqual([from(1, '2026-11-09').income, from(2, '2026-11-12').income], [0, 1800]);
  assert.equal(categorize('WEX HEALTH INC COBRA PREM PPD ID: 145', -612).category, 'Insurance', 'and COBRA is health cover, not rent');
});

test('a new job takes the place of the old one, and nothing is late', () => {
  const next = ['2026-10-23', '2026-11-06', '2026-11-20', '2026-12-04'].map((d) => [d, 'NORTHWIND LABS PAYROLL PPD ID: 9333', 3310]);
  const { a, alerts } = payOf(laidOff('2026-10-09', '2026-12-10', next), '2026-12-10');
  assert.equal(a.income, 6620);
  assert.deepEqual([a.payStopped, a.payReplaced], [[], ['HALVORSEN GROUP PAYROLL']]);
  assert.deepEqual(alerts, []);
});

test('a new job for less counts from its first paycheck, one for more from its second', () => {
  const job = (n, amount, asOf, settings) => payOf(laidOff('2026-11-13', asOf, ['2026-12-04', '2026-12-18', '2027-01-01'].slice(0, n).map((d) => [d, 'BLUEPEAK SOFTWARE DIRECT DEP PPD ID: 94', amount])), asOf, settings);
  const less = job(1, 1985, '2026-12-08');
  assert.equal(less.a.income, 3970, 'was 4,972');
  assert.deepEqual(less.alerts.map((x) => [x.type, x.severity, x.title]), [['income_changed', 'warn', 'Your pay is now about $3,970 a month']], 'and the old pay is not called late');
  assert.match(less.alerts[0].body, /^Bluepeak Software pays \$1,985 each time, \$1,002 a month less than HALVORSEN GROUP did\. .*from one paycheck/i);
  assert.equal(job(1, 3300, '2026-12-08').a.income, 4972, 'more waits for the second');
  const more = job(2, 3300, '2026-12-20');
  assert.deepEqual([more.a.income, more.alerts[0].severity], [6600, 'info']);
  // Your own figure stands, and nothing says otherwise.
  const set = job(2, 1985, '2026-12-20', { monthlyIncome: 5000 });
  assert.deepEqual([set.a.income, set.alerts], [5000, []]);
  // Someone else's pay in the same home goes on as it was.
  const pair = Array.from({ length: 8 }, (_, i) => [`2026-${String(i + 5).padStart(2, '0')}-05`, 'CITY SCHOOLS PAYROLL', 2000]);
  const rows = laidOff('2026-11-13', '2026-12-20', [...pair, ['2026-12-04', 'BLUEPEAK SOFTWARE DIRECT DEP', 1985], ['2026-12-18', 'BLUEPEAK SOFTWARE DIRECT DEP', 1985]]);
  assert.equal(payOf(rows, '2026-12-20').a.income, 5970);
  // The next payday is known from two.
  const report = buildReport(rows, {}, '2026-12-20');
  assert.deepEqual(withNewJob([], report, '2026-12-20').map((r) => [r.nextExpected, r.typicalAmount]), [['2027-01-01', 1985]]);
});

test('a raise or a cut from the same employer counts once it has come twice', () => {
  const at = (n, amount, asOf) => {
    const rows = laidOff('2026-12-18', asOf).map((t) => (t.amount > 0 && t.date > addDays('2026-12-18', -14 * n) ? { ...t, amount } : t));
    return payOf(rows, asOf);
  };
  assert.equal(at(1, 2100, '2026-12-20').a.income, 4972, 'one short paycheck may be a day off unpaid');
  assert.equal(at(2, 2100, '2026-12-20').a.income, 4200);
  const raise = at(2, 2700, '2026-12-20');
  assert.equal(raise.a.income, 5400);
  assert.match(raise.alerts[0].body, /\$428 a month more than before\. What's safe to spend goes by the new pay\.$/);
  assert.deepEqual(at(2, 2520, '2026-12-20').alerts, [], 'a few dollars of tax is not news');
});

test('late pay is only late, and old rows never say it stopped', () => {
  // Due October 23rd; ten days on it is late, and still counted on.
  const late = payOf(laidOff('2026-10-09', '2026-11-02'), '2026-11-02');
  assert.deepEqual([late.a.income, late.a.payStopped, late.alerts[0]?.type], [4972, [], 'income_missing']);
  // Nothing imported since October 12th: the pay may well have come.
  const old = payOf(laidOff('2026-10-09', '2026-10-12'), '2026-12-10');
  assert.deepEqual([old.a.payStopped, old.alerts], [[], []]);
});

// ------------------------------------------------------------- moving home
/** Pay, groceries and a rent of $1,650 until November, then `next` from there. */
function movedHome(next, { until = '2027-01-14', old = '2026-11' } = {}) {
  const rows = [], add = (date, description, amount, category) => { if (date <= until) rows.push({ id: `${date}${description}`, accountId: 'a', date, description, merchant: description, amount, category }); };
  for (let i = 0; i < 10; i++) {
    const k = new Date(Date.UTC(2026, 3 + i, 1)).toISOString().slice(0, 7);
    add(`${k}-15`, 'NORTHWIND PAYROLL', 5200, 'Income');
    for (const d of ['04', '11', '18', '25']) add(`${k}-${d}`, 'SAFEWAY', -150, 'Groceries');
    if (k <= old) add(`${k}-01`, 'PARKVIEW', -1650, 'Housing');
  }
  for (const [date, description, amount, category = 'Housing'] of next) add(date, description, amount, category);
  return rows;
}
const NEW_RENT = [['2026-11-13', 'HARBORVIEW', -1218.33], ['2026-12-01', 'HARBORVIEW', -2150], ['2027-01-01', 'HARBORVIEW', -2150]];

test('after a move, a usual month has the new rent in it, and the new rent is a bill', () => {
  const at = (asOf, next = NEW_RENT, how = {}) => {
    const rows = movedHome(next, { until: asOf, ...how }), recurring = detectRecurring(rows, asOf);
    return { a: buildReport(rows, {}, asOf, recurring).affordability, report: buildReport(rows, {}, asOf, recurring), bills: activeRecurring(recurring).filter((r) => r.category === 'Housing').map((r) => [r.merchant, r.typicalAmount, r.nextExpected]) };
  };
  // Not known to have moved while the old rent isn't due yet.
  assert.deepEqual([at('2026-11-24').a.fixedExpenses, at('2026-11-24').a.homeChange], [2250, null]);
  assert.deepEqual(at('2026-12-12').bills, [['HARBORVIEW', 2150, '2027-01-01']], 'from its first whole month, and the old one is gone');
  for (const d of ['2026-12-12', '2027-01-14']) {
    const { a, report } = at(d);
    assert.equal(a.fixedExpenses, 2750, d);
    assert.equal(report.baseline.byCategory.Housing, 2150, d);
    assert.deepEqual([a.homeChange.amount, a.homeChange.was], [2150, 1650]);
  }
  // Told once, as news: nobody decides whether they want their own rent.
  const rows = movedHome(NEW_RENT, { until: '2026-12-12' }), recurring = detectRecurring(rows, '2026-12-12');
  const told = buildAlerts(rows, buildReport(rows, {}, '2026-12-12', recurring), {}, '2026-12-12', { recurring }).alerts.filter((a) => a.type === 'new_recurring');
  assert.deepEqual(told.map((a) => [a.title, a.severity]), [['Your home now costs $2,150 a month', 'info']]);
  assert.match(told[0].body, /^You pay Harborview now, \$500 a month more than before, or \$6,000 a year\./i);
  // What was spent each month stays as it was.
  assert.equal(at('2026-12-12').report.monthly.find((m) => m.key === '2026-11').byCategory.Housing, 2868.33);
  const back = at('2026-12-12', [...NEW_RENT, ['2026-12-08', 'PARKVIEW DEPOSIT REFUND', 1475]]).report.categories.find((c) => c.category === 'Housing');
  assert.deepEqual([back.amount, back.back], [675, 1475], 'and the row can say why it is low');
  // A deposit handed back isn't a cheaper month.
  assert.equal(at('2027-01-14', [...NEW_RENT, ['2026-12-08', 'PARKVIEW DEPOSIT REFUND', 1475]]).a.fixedExpenses, 2750);
  // A mortgage passed to another company, the same amount: nothing to say, and one bill.
  const loan = at('2026-12-20', [['2026-12-02', 'MR COOPER', -1650]]);
  assert.deepEqual([loan.a.fixedExpenses, loan.a.homeChange, loan.bills], [2250, null, [['MR COOPER', 1650, '2027-01-02']]]);
});

test('a rent rise is counted from its first payment, and is not something to cancel', () => {
  const at = (amounts, asOf) => {
    const rows = movedHome(amounts.map((n, i) => [['2026-12-01', '2027-01-01'][i], 'PARKVIEW', -n]), { until: asOf }), recurring = detectRecurring(rows, asOf), report = buildReport(rows, {}, asOf, recurring);
    return { a: report.affordability, housing: report.baseline.byCategory.Housing, waste: findBloat(rows, recurring, report, {}, {}, asOf).items, flags: buildAlerts(rows, report, {}, asOf, { recurring }).alerts.filter((x) => x.category === 'Housing') };
  };
  const up = at([1890], '2026-12-10');
  assert.deepEqual([up.a.fixedExpenses, up.housing, at([1650], '2026-12-10').a.fixedExpenses], [2490, 1890, 2250]);
  assert.deepEqual(up.flags.map((f) => f.title), ['Your home costs 15% more now'], 'said once');
  assert.match(up.flags[0].body, /^Parkview went from \$1,650\.00 to \$1,890\.00 on Dec 1, \$2,880 more a year\. What's safe to spend counts the new amount\.$/i);
  assert.deepEqual(up.waste, []);
  assert.deepEqual([at([1500], '2026-12-10').a.fixedExpenses, at([1500, 1500], '2027-01-10').a.fixedExpenses], [2250, 2100], 'less has to come twice');
  assert.equal(at([4000], '2026-12-10').a.fixedExpenses, 2250, 'months paid ahead are not a rise');
});

test('a second housing payment is not a move while the first goes on, or when it is late', () => {
  const both = movedHome(NEW_RENT, { old: '2027-01' });
  assert.equal(homeNow(both, '2027-01-14'), null, 'two homes');
  assert.equal(homeNow(movedHome(NEW_RENT, { until: '2026-12-04' }), '2026-12-04'), null, 'three days late');
  assert.equal(homeNow(movedHome([]), '2027-01-14'), null, 'nowhere new');
  assert.equal(homeNow(movedHome([['2026-12-02', 'EXTRA SPACE STORAGE', -140], ['2027-01-02', 'EXTRA SPACE STORAGE', -140]]), '2027-01-14'), null, 'a storage unit');
  assert.equal(homeNow(movedHome([['2026-05-02', 'OAK HOA', -700], ['2026-12-02', 'OAK HOA', -700]]), '2027-01-14'), null, 'paid all along');
});

test('a landlord the app has no name for is still rent when the first payment was for part of a month', () => {
  const rows = movedHome(NEW_RENT.map((r) => [...r, 'Other']));
  assert.deepEqual(guessBills(rows).filter((t) => t.merchant === 'HARBORVIEW').map((t) => t.category), ['Housing', 'Housing', 'Housing']);
  assert.equal(homeNow(guessBills(rows), '2027-01-14').to, 'HARBORVIEW');
});
