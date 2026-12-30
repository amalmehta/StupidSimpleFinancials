// Rule-based categorization. Deliberately boring and inspectable: a user can
// read this file and understand exactly why a charge landed where it did.

import { dropLocation, fmtMoney, normalizeMerchant, plainLine, round2 } from '../util.js';

/**
 * `essential` drives the affordability math: essentials come out of the
 * living-expense floor, everything else competes for discretionary money.
 */
export const CATEGORIES = {
  Income:        { essential: false, income: true },
  Housing:       { essential: true },
  Utilities:     { essential: true },
  Groceries:     { essential: true },
  Insurance:     { essential: true },
  Health:        { essential: true },
  Transport:     { essential: true },
  Fuel:          { essential: true },
  Debt:          { essential: true },
  // The bill of a card that isn't here, counted whole because you said so (see
  // applyCards). Never offered to choose: on a card that is here it would count
  // the same purchases twice.
  'Card bills':  { essential: true, auto: true },
  Childcare:     { essential: true },
  Taxes:         { essential: true },
  Fees:          { essential: true },
  Dining:        { essential: false },
  Shopping:      { essential: false },
  Subscriptions: { essential: false },
  Entertainment: { essential: false },
  Travel:        { essential: false },
  Fitness:       { essential: false },
  Pets:          { essential: false },
  Gifts:         { essential: false },
  Cash:          { essential: false },
  Transfer:      { essential: false, transfer: true },
  Savings:       { essential: false, transfer: true },
  Other:         { essential: false },
};

export const CATEGORY_NAMES = Object.keys(CATEGORIES);
/** The ones a person can file something under. */
export const PICKABLE = CATEGORY_NAMES.filter((c) => !CATEGORIES[c].auto);

export function isEssential(cat) {
  return !!CATEGORIES[cat]?.essential;
}
export function isTransfer(cat) {
  return !!CATEGORIES[cat]?.transfer;
}
export function isIncome(cat) {
  return !!CATEGORIES[cat]?.income;
}

// Capital One's own line is "CAPITAL ONE MOBILE PYMT", which read as $500 of pay.
const CARD_PAYMENT_RECEIVED =
  /PAYMENT,? (- )?THANK YOU|THANK YOU FOR YOUR PAYMENT|AUTO-?PMT|AUTOPAY|ONLINE PAYMENT|INTERNET PAYMENT|MOBILE PAYMENT|(MOBILE|ONLINE|ELECTRONIC) PYMT|PAYMENT RECEIVED/;

// The same payment seen from the bank account it left. Counted as spending,
// every card bill was spent twice once the card's own file was imported too:
// as the purchases, and again as "CHASE CREDIT CRD AUTOPAY" in Other.
// The Fidelity Visa is issued by Elan and paid as "FIDELITY VISA PAYMENT" or
// "ELAN FINANCIAL SVC"; a Target card as "TARGET CARD SRVC PAYMENT".
const CARD_ISSUER = '(AMEX|AMERICAN EXPRESS|DISCOVER|CITI|CITIBANK|CAPITAL ONE|CHASE|APPLE ?CARD|BARCLAYCARD|BARCLAYS|SYNCHRONY|BK OF AMER|BANK OF AMERICA|WELLS FARGO|WF|US BANK|CARDMEMBER|ELAN|FIDELITY (REWARDS )?VISA|TARGET (CARD|RED ?CARD))';
const CARD_PAYMENT_SENT = new RegExp(
  `CREDIT CRD|CRCARDPMT|CREDIT CARD (PAYMENT|PMT|AUTO ?PAY|BILL)|PAYMENT TO .*(CARD|VISA|MASTERCARD)|CARD ?PMT|ELAN FINANCIAL`
  + `|${CARD_ISSUER}\\b.*\\b(E-?PAYMENT|E-?PAY|PAYMENT|PMT|PYMT|AUTOPAY|AUTO PAY)`,
);
const NOT_A_CARD = /MORTGAGE|\bMTG\b|LOAN|LENDING|AUTO FIN|HOME EQUITY|STUDENT/;

/** Is this debit a card bill being paid from a bank account? */
export function isCardPaymentSent(description, amount) {
  const hay = plainLine(description).toUpperCase();
  return amount < 0 && CARD_PAYMENT_SENT.test(hay) && !NOT_A_CARD.test(hay);
}

/** Is this credit the card being paid off, rather than pay or a refund? */
export function isCardPaymentReceived(description, amount) {
  return amount > 0 && CARD_PAYMENT_RECEIVED.test(plainLine(description).toUpperCase());
}

// Pay that says it is pay, whoever sends it: a Walgreens paycheck was a negative
// trip to the pharmacy, and a school's was childcare.
const PAYCHECK = /PAYROLL|\bDIR(ECT)? ?DEP|SALARY|PAYCHECK/;
// What you sold or earned through someone, paid out to the bank. "STRIPE
// TRANSFER" was your own money moving, and Etsy's or Uber's payout a refund.
const PAYOUT = /^(STRIPE|SHOPIFY|SQUARE|ETSY|EBAY|AMAZON|AIRBNB|VRBO|TURO|UBER|LYFT|DOORDASH|GRUBHUB|INSTACART|SUBSTACK|PATREON|TWITCH|POSHMARK|MERCARI|UPWORK|FIVERR)\b.*(\bEDI P|\bPAYOUTS?\b|\bPAYMENTS?\b|\bTRANSFER\b|\bST-[A-Z0-9])|^AIRBNB \d{4}\b/;

/** Is this money in somebody paying you, in the bank's own words? */
export function isPay(description, amount) {
  const hay = plainLine(description).toUpperCase();
  return amount > 0 && !/REFUND|RETURN|REVERSAL/.test(hay) && !CARD_PAYMENT_RECEIVED.test(hay) && (PAYCHECK.test(hay) || PAYOUT.test(hay));
}

// Your employer paying back what a work trip cost you, in the bank's words. It
// was pay: $1,341 a month more income than there was, and the hotels as extras.
const PAID_BACK = /REIMB|\bEXPENSES?\b|(?<!AMERICAN )\bEXP (RPT|REPORT|PAY|PMT)|EXPENSIFY|\bCONCUR\b|TRIPACTIONS|\bNAVAN\b|EMBURSE/;
const PAID_BACK_HEALTH = /\bHSA\b|\bFSA\b|\bHRA\b|HEALTH|MEDICAL|DENTAL|\bWEX\b|OPTUM|INSPIRA/;
/** What money paid back comes off: Travel, or Health from a health account. Null when it isn't that. */
export function paidBackFor(description, amount) {
  const hay = plainLine(description).toUpperCase();
  return amount > 0 && PAID_BACK.test(hay) && !CARD_PAYMENT_RECEIVED.test(hay) && !/ZELLE|VENMO/.test(hay) ? (PAID_BACK_HEALTH.test(hay) ? 'Health' : 'Travel') : null;
}
/** A fee for paying in another currency. A bank won't give it back; another card may not charge it. */
export const isForeignFee = (t) => t.amount < 0 && t.category === 'Fees' && /FOREIGN|INTERNATIONAL TRANS|\bINTL TRANS/i.test(t.description || '');

// Borrowed until payday and paid straight back: not pay when it comes, nor
// spending when it goes. Dave, not Dave & Buster's; Empower also holds pensions.
const ADVANCE = /\bEARNIN\b|ACTIVEHOURS|\bDAVE(\.COM| INC|, INC)\b|EXTRACASH|^BRIGIT\b|BRIGIT\.COM|HELLO ?BRIGIT|\bKLOVER\b|INSTACASH|\bCLEO AI\b|FLOATME|EMPOWER.*ADVANCE/;
// What the app itself charges, a membership or a fee, is spending.
const ADVANCE_CHARGE = /SUBSCR|MEMBER|\bFEE\b|\bPLUS\b|ZELLE|VENMO/;
export const isAdvance = (description) => { const d = plainLine(description).toUpperCase(); return ADVANCE.test(d) && !ADVANCE_CHARGE.test(d); };
const LENDERS = [[/EARNIN|ACTIVEHOURS/, 'EarnIn'], [/\bDAVE\b|EXTRACASH/, 'Dave'], [/BRIGIT/, 'Brigit'], [/KLOVER/, 'Klover'], [/INSTACASH/, 'MoneyLion'], [/CLEO AI/, 'Cleo'], [/FLOATME/, 'FloatMe'], [/EMPOWER/, 'Empower']];
/** Who an advance is from, by the name people know: 'EarnIn', or null when it isn't one. */
export const lenderOf = (description) => (isAdvance(description) ? LENDERS.find(([re]) => re.test(plainLine(description).toUpperCase()))?.[1] || null : null);
/** Interest on a balance carried over. A fee is often given back if you ask; this isn't. */
export const isInterest = (t) => t.amount < 0 && t.category === 'Fees' && /INTEREST/i.test(t.description || '');
/** "Overdraft fee $170.00 (5 times), Late fee $41.00", most first. */
export function feeList(fees) {
  const by = new Map();
  for (const f of fees) { const name = say(f.merchant); const was = by.get(name) || { name, n: 0, sum: 0 }; by.set(name, { name, n: was.n + 1, sum: round2(was.sum - f.amount) }); }
  return [...by.values()].sort((a, b) => b.sum - a.sum).map((f) => `${f.name} ${fmtMoney(f.sum)}${f.n > 1 ? ` (${f.n === 2 ? 'twice' : `${f.n} times`})` : ''}`).join(', ');
}
/** Bought now and paid in four, two weeks apart. */
export const inParts = (merchant) => /\b(KLARNA|AFTERPAY|AFFIRM|SEZZLE|QUADPAY)\b|PAY IN 4/i.test(merchant || '');

// Order matters — first match wins.
const RULES = [
  [/PAYROLL|DIRECT DEP|SALARY|ACH CREDIT|EMPLOYER|PAYCHECK/, 'Income'],
  [/INTEREST PAID|DIVIDEND|CASHBACK|CASH BACK|DAILY CASH|TAX REF|\bTREAS 310\b/, 'Income'],
  // Paid to the government. In Other, a quarter's estimated tax was $1,850 of extras.
  [/USATAXPYMT|\bIRS\b|FRANCHISE TAX|\bTAX(ES)? (PYMT|PMT|PAYMENT|COLLECTOR|BOARD|COMM)|TAXPYMT|TAXPMT|PROP(ERTY)? ?TAX|(COUNTY|STATE|CITY) TAX\b|DEPT OF (REVENUE|TAX)|DEPT\.? REVENUE|\bDTF\b.*\bTAX\b/, 'Taxes'],

  // Perk memberships: classify by what they are, not by the merchant they ride on.
  [/UBER ONE|UBER PASS|DASHPASS|GRUBHUB\+|INSTACART\+|INSTACART EXPRESS|AMAZON PRIME|PRIME MEMBERSHIP|WALMART\+|LYFT PINK|AMC A-?LIST|SHIPT|COSTCO MEMBER|SAM'?S CLUB MEMBER|TARGET CIRCLE 360|BJ'?S MEMBER|PANERA UNLIMITED|SIP CLUB|GOPUFF FAM|CHEWY\+|CHEWY PLUS|CAVIAR\+|POSTMATES UNLIMITED/, 'Subscriptions'],

  // Whole words: "RENT" inside RENTAL CAR or PARENTAL is not housing, and
  // WASTE MGMT is the bin collection.
  [/\bRENT\b|LANDLORD|MORTGAGE|\bMTG\b|PROPERTY MGMT|(?<!WASTE )\bMGMT\b|LEASING|PROPERTIES|\bHOA\b|APARTMENT|\bAPTS\b/, 'Housing'],
  // Chase's "ONLINE TRANSFER TO SAV ...7788" is money put aside, so it is held
  // back from what's safe to spend like any other savings.
  [/\bTRANSFER TO SAV(INGS)?\b/, 'Savings'],
  // Moving money between accounts, said outright. Ahead of the merchant rules
  // because the wording carries their words: Apple's "ACH DEPOSIT INTERNET
  // TRANSFER" is not an internet bill. Rent sent by transfer is caught above.
  [/INTERNET TRANSFER|ONLINE TRANSFER|TRANSFER FROM|TRANSFER TO|ONLINE BANKING TRANSFER|INTERNAL TRANSFER|\bEXT(ERNAL)? (TRNSFR|TRANSFER|TRNSF|XFER)\b/, 'Transfer'],
  // Who a bill is paid to, as the bank writes it. These are what has to be paid,
  // so in Other they were counted as extras: $310 a week of daycare, a car lease.
  // Ahead of the shops, whose words they carry: Shellpoint is a mortgage, not gas.
  [/\bMR\.? COOPER\b|NSM DBAMR|PENNYMAC|SHELLPOIN|\bNEWREZ\b|LOANDEPOT|LAKEVIEW LN|APPFOLIO|AVALONBAY|EQUITY RESIDENTI|GREYSTAR|ZILLOW RENTAL|CLICKPAY|RENTCAFE|PUBLIC STORAGE|EXTRA SPACE STOR|CUBESMART/, 'Housing'],
  [/BRIGHT HORIZONS|KINDERCARE|\bCHILD ?CARE\b|LA PETITE ACAD|MONTESSORI|LEARNING CARE G|BRIGHTWHEEL|URBANSITTER|AFTER ?SCHOOL/, 'Childcare'],
  [/BLUE (CROSS|SHIELD)|^ANTHEM\b|\bAETNA\b|\bCIGNA\b|\bHUMANA\b|UNITED ?HEALTH|OSCAR HEALTH|MOLINA HEALTH|COVERED CA\b|HEALTHCARE\.GOV|\bLAB ?CORP\b/, 'Health'],
  [/LIBERTY MUTUAL|FARMERS INS|\bUSAA (P ?& ?C|INS)|\bINS\.? (PMT|PREM|PYMT|PAYMENT|GROUP|CO)\b|NORTHWESTERN MU|NEW YORK LIFE|\bMETLIFE\b|MERCURY (CASUALTY|INS)|\bAMICA\b|\bPROG (CASUALTY|DIRECT|PREFERRED)|GUARDIAN LIFE|MUTUAL OF OMAHA|\bAFLAC\b|\bCOBRA (PREM|PMT|PYMT|PAYMENT|INS|COVERAGE|CONTINUATION)/, 'Insurance'],
  [/\b(TOYOTA|LEXUS|HONDA|ACURA|NISSAN|INFINITI|HYUNDAI|KIA|BMW|MERCEDES|VOLKSWAGEN|VW|AUDI|SUBARU|MAZDA|VOLVO|FORD|GM|TESLA|CHRYSLER)\b.*\b(LEASE|FIN|FINANCIAL|PMT|PYMT|CREDIT|CAPITAL|MOTOR (CR|ACC|FI))\b|\bBMWFS\b|ALLY PAYMT|\bCARPAY\b|CARMAX AUTO|SANTANDER CONSUMER/, 'Debt'],
  [/NAVIENT|\bNAVI DEBIT|NELNET|MOHELA|AIDVANTAGE|EDFINANCIAL|DEPT EDUC|STUDNT ?LOAN|SALLIE MAE|UPSTART NETWORK|LENDING ?CLUB|ONEMAIN|\bAFFIRM\b|\bKLARNA\b|\bAFTERPAY\b|\bSEZZLE\b|\bQUADPAY\b/, 'Debt'],
  [/\bWATER (BILL|PAYMENT|PMT|UTIL|DISTRICT|DIST|SERVICE|AUTHORITY|CO)\b|EBMUD|SFPUC|LADWP|RECOLOGY|\bPWR\b|\bFPL\b|\bPSEG\b|\bPECO\b|\bCOMED\b|\bAMEREN\b|\bENERGY\b(?! DRINK)|\bSO ?CAL ?GAS\b|\b(NICOR|PEOPLES|NATURAL|SOUTHWEST|WASHINGTON) GAS\b(?! STATION)|SEATTLE UTIL/, 'Utilities'],
  [/\bCOX COMM|OPTIMUM (CABLE|ONLINE)|CENTURYLINK|FRONTIER COMM|GOOGLE ?\*? ?FI\b|MINT MOBILE|CRICKET WIRELESS|\bUS MOBILE\b|BOOST MOBILE|METRO BY T|CONSUMER CELLULAR|STARLINK/, 'Utilities'],
  // The big utilities as their bank lines actually read: PG&E pays as
  // "PGANDE WEB ONLINE", Southern California Edison as "SO CAL EDISON".
  [/WASTE MGMT|WASTE MANAGEMENT|REPUBLIC SERVICES|ELECTRIC|POWER|PG&E|PGANDE|SDG&E|SDGE\b|EDISON|DUKE ENERGY|DOMINION ENERGY|XCEL ENERGY|ENTERGY|NATIONAL GRID|EVERSOURCE|CON ED|CONED|UTILIT|WATER DEPT|GAS CO|SEWER|COMCAST|XFINITY|SPECTRUM|VERIZON|AT&T|\bATT\*|T-?MOBILE|FIBER|INTERNET/, 'Utilities'],

  [/WHOLE FOODS|WHOLEFDS|TRADER JOE|SAFEWAY(?! FUEL)|KROGER|ALDI|COSTCO(?! GAS)|SPROUTS|GROCER|SUPERMARKET|PUBLIX|WEGMANS|H-E-B|FOOD MART|INSTACART|FOOD LION|HARRIS TEETER|WINN-? ?DIXIE|PIGGLY WIGGLY|\bBI-?LO\b|\bINGLES\b|STOP (&|AND) SHOP|\bGIANT (FOOD|EAGLE|0)|\bMEIJER\b|\bHY-?VEE\b|\bLIDL\b|\bHEB\b|\bVONS\b|ALBERTSONS|\bRALPHS\b|FRED[- ]MEYER|SHOPRITE|WINCO|SMART (&|AND) FINAL|STATER BRO|GROCERY OUTLET|FOOD ?4 ?LESS|SAVE A LOT|JEWEL[- ]OSCO|MARKET BASKET|HANNAFORD|FRESH THYME|99 RANCH|\bH MART\b/, 'Groceries'],
  // Toast ("TST* BURMA SUPERSTAR") only sells for restaurants and cafés.
  [/^TST ?\*|STARBUCKS|BLUE BOTTLE|PEET|DUNKIN|COFFEE|CAFE|CHIPOTLE|SWEETGREEN|MCDONALD|PIZZA|SUSHI|RESTAURANT|GRILL|TAQUERIA|DOORDASH|UBER\s*\*?\s*EATS|GRUBHUB|SEAMLESS|BAR |BREWING|\bDELI\b|DELICATESSEN|BAKERY|\bTHAI\b|RAMEN|HELLOFRESH|BLUE APRON|MEAL KIT|BOJANGLES|COOK ?OUT|\bWENDY[' ]?S\b|TACO BELL|BURGER KING|CHICK-FIL-A|\bPOPEYES\b|\bKFC\b|WAFFLE HOUSE|\bIHOP\b|\bDENNY[' ]?S\b|PANERA|SONIC DRIVE|\bARBY[' ]?S\b|JACK IN THE BOX|IN-N-OUT|WHATABURGER|PANDA EXPRESS|FIVE GUYS|\bDOMINO[' ]?S\b|PAPA JOHN|LITTLE CAESARS|CRACKER BARREL|OLIVE GARDEN|APPLEBEE/, 'Dining'],

  [/UBER|LYFT|TRANSIT|METRO|SUBWAY MTA|\bMTA ?\*|\bOMNY\b|LIRR|\bPATH TAPP|\bNJT\b|SEPTA|WMATA|\bMBTA\b|\bVENTRA\b|\bMETRA\b|TRIMET|BART|CALTRAIN|PARKING|TOLL|BIKESHARE|AMTRAK|CLIPPER (SYSTEMS|CARD)|FASTRAK|E-?ZPASS|SUNPASS|PEACH ?PASS/, 'Transport'],
  // Whole words: "76 " matched the store number in "CVS/PHARMACY #09876".
  [/COSTCO GAS|SHELL|CHEVRON|EXXON|\bBP\b|\bARCO\b|(^|[\s*])76\b(?![\d.\/-])|GAS STATION|FUEL|CIRCLE K/, 'Fuel'],
  [/AIRLINE|UNITED AIR|\bUNITED \d{8,}|DELTA AIR|AMERICAN AIR|SOUTHWES|JETBLUE|ALASKA AIR|AIRBNB|HOTEL|MARRIOTT|HILTON|EXPEDIA|BOOKING COM|VRBO|TSA|RENTAL CAR|HERTZ/, 'Travel'],

  [/NETFLIX|SPOTIFY|HULU|DISNEY|\bMAX( |\.COM)|HBO|PARAMOUNT|PEACOCK|APPLE TV|YOUTUBE ?PREMIUM|YOUTUBE ?TV|APPLE\.COM\/BILL|ITUNES\.COM\/BILL|AUDIBLE|KINDLE UNLIM|PATREON|SUBSTACK|MEDIUM|DROPBOX|ICLOUD|GOOGLE STORAGE|GOOGLE ONE|MICROSOFT 365|ADOBE|NOTION|CHATGPT|OPENAI|ANTHROPIC|CLAUDE|GITHUB|LINKEDIN PREM|NYTIMES|WSJ|WASHINGTON POST|SIRIUS|MASTERCLASS|DUOLINGO|CANVA|FIGMA|1PASSWORD|NORDVPN|EXPRESSVPN/, 'Subscriptions'],
  [/CINEMA|AMC |REGAL|THEATER|TICKETMASTER|STUBHUB|EVENTBRITE|CONCERT|STEAM GAMES|PLAYSTATION|XBOX|NINTENDO|TWITCH|BOWLING|MUSEUM/, 'Entertainment'],

  [/EQUINOX|PLANET FIT|GYM|YOGA|PILATES|CLASSPASS|PELOTON|CROSSFIT|SOULCYCLE|\bFITNESS\b|\bYMCA\b|ORANGETHEORY/, 'Fitness'],
  [/PHARMACY|CVS|WALGREENS|RITE AID|KAISER|PERMANENTE|SUTTER HEALTH|URGENT CARE|DENTAL|DENTIST|MEDICAL|CLINIC|HOSPITAL|DOCTOR|OPTOMETR|THERAPY|LAB CORP|QUEST DIAG|COPAY/, 'Health'],
  [/INSURANCE|GEICO|STATE FARM|PROGRESSIVE|ALLSTATE|LEMONADE|POLICY PREM/, 'Insurance'],

  [/AMAZON|\bAMZN|OFFICE ?(MAX|DEPOT)|STAPLES\b|APPLE\.COM\/US|TARGET|WALMART|BEST BUY|IKEA|HOME DEPOT|LOWES|LOWE'S|LOWE S\b|KOHL S\b|KOHLS|ETSY|EBAY|WAYFAIR|NORDSTROM|MACY|UNIQLO|ZARA|H&M|NIKE|LULULEMON|DOLLAR (GENERAL|TREE)|FAMILY DOLLAR|FIVE BELOW|\bBIG LOTS\b|T\.? ?J\.? ?MAXX|MARSHALLS|\bROSS (STORE|DRESS)|BURLINGTON (STORE|COAT|#|\d)|OLD NAVY|SEPHORA|ULTA|REI |APPLE STORE|SHOPIFY/, 'Shopping'],
  [/PETCO|PETSMART|CHEWY|VET |VETERINAR|ROVER\.COM/, 'Pets'],
  [/DAYCARE|PRESCHOOL|CHILDCARE|TUITION|SCHOOL|BABYSIT/, 'Childcare'],
  [/CREDIT CARD PMT|CREDIT CARD PAYMENT|CARD PAYMENT|PAYMENT THANK YOU|AUTOPAY CARD/, 'Transfer'],
  // AUTO PAY is how a bill is paid, not what it is: "TMOBILE*AUTO PAY" was Debt.
  [/LOAN|STUDENT LN|FINANCE CHARGE|AUTO FIN|MOTOR CREDIT|CAR PAYMENT/, 'Debt'],
  [/FEE|OVERDRAFT|SERVICE CHARGE|ATM SURCH|LATE CHARGE|INTEREST CHARGE|FOREIGN TRANS/, 'Fees'],
  [/ATM WITHDRAW|CASH WITHDRAW|WITHDRAWAL/, 'Cash'],
  // Giving, and never something to do "a third less often". Not Church's Chicken, nor a shop on Church Street.
  [/TITHE\.?LY|PUSHPAY|GIVELIFY|\bCHURCH\b(?!'?S? CHICKEN| ST\b| STREET| AVE)|\bPARISH\b|SYNAGOGUE|\bMOSQUE\b|GOFUNDME|DONATION|CHARIT(Y|IES)\b|RED CROSS|SALVATION ARMY|UNICEF|ST\.? JUDE CH/, 'Gifts'],
  [/GIFT|FLORIST|1-800-FLOWERS/, 'Gifts'],
  [/SAVINGS|VANGUARD|FIDELITY|FID BKG|MONEYLINE|SCHWAB|BETTERMENT|WEALTHFRONT|ROBINHOOD|COINBASE|401K|IRA /, 'Savings'],
  [/TRANSFER|ZELLE|VENMO|CASH APP|WIRE |INTERNAL XFER/, 'Transfer'],
];

/**
 * What banks wrap around the merchant's own name. Display and grouping only:
 * ids come from normalizeMerchant on the raw description and never change.
 *   Bank of America: "NORTHWIND INC DES:PAYROLL ID:… INDN:… PPD"
 *   Wells Fargo:     "PURCHASE AUTHORIZED ON 12/17 STARBUCKS … S586351234 CARD 1234"
 *   Chase's long form: see plainLine
 *   US Bank:         "WEB AUTHORIZED PMT OAKWOOD MGMT", "ELECTRONIC DEPOSIT NORTHWIND"
 *   Citi checking:   "ACH Electronic Debit PGANDE WEB ONLINE", "Debit PIN Purchase SAFEWAY", "Mobile Purchase Sign Based 06/06 08:41p #0028 CHIPOTLE"
 */
export function dropBankWording(description) {
  return plainLine(description)
    .replace(/\s+(DES|ID|INDN|CO ID|CONF#|PPD ID|WEB ID):.*$/i, '')
    .replace(/^(RECURRING )?PURCHASE (AUTHORIZED|RETURN AUTHORIZED) ON \d{1,2}\/\d{1,2}\s+/i, '')
    .replace(/\s+S\d{6,}\s+CARD\s+\d{4}\s*$/i, '')
    .replace(/\s+CARD\s+\d{4}\s*$/i, '')
    .replace(/^(WEB AUTHORIZED PMT|ELECTRONIC DEPOSIT|ELECTRONIC WITHDRAWAL|CHECKCARD \d{4}|DEBIT CARD PURCHASE( -)?|POS PURCHASE|ONLINE TRANSFER REF #\S+ TO)\s+/i, '')
    .replace(/^(ACH ELECTRONIC (DEBIT|CREDIT)|DEBIT (PIN|CARD) PURCHASE|MOBILE PURCHASE( (SIGN|PIN) BASED)?)( \d{1,2}\/\d{1,2})?( \d{1,2}:\d{2} ?[AP]M?)?( #\d{4})?\s+(?=\S*[A-Z])/i, '')
    .replace(/\s+ON \d{1,2}\/\d{1,2}\/\d{2,4}\s*$/i, '')
    .trim() || String(description || '');
}

/** The merchant a description names, without the town it was bought in. */
export function merchantName(description) {
  return normalizeMerchant(dropLocation(dropBankWording(description)));
}

/**
 * A card's own word for what was bought, as one of ours. Chase says "Food &
 * Drink", Discover "Gasoline", Capital One "Phone/Cable", Amex "Merchandise &
 * Supplies-Groceries". What has no clear match here ("Services", "Personal",
 * "Education") stays in Other rather than being guessed at.
 */
const BANK_WORDS = [
  [/RESTAURANT|DINING|FOOD (&|AND) DRINK|FAST FOOD/, 'Dining'],
  [/GROCER|SUPERMARKET/, 'Groceries'],
  [/GASOLINE|^GAS\b|\bFUEL\b/, 'Fuel'],
  [/INSURANCE/, 'Insurance'],
  [/HEALTH|MEDICAL|PHARMAC/, 'Health'],
  [/AIRFARE|AIRLINE|LODGING|\bTRAVEL\b|(CAR|VEHICLE) RENTAL/, 'Travel'],
  [/TRANSPORTATION|PARKING|TRANSIT|AUTOMOTIVE/, 'Transport'],
  [/UTILITIES|PHONE|CABLE|INTERNET|COMMUNICATIONS/, 'Utilities'],
  [/ENTERTAINMENT/, 'Entertainment'],
  [/MERCHANDISE|SHOPPING|DEPARTMENT STORE|HOME IMPROVEMENT|^HOME$/, 'Shopping'],
];
const BANK_WORDS_OUT = [[/^FEES?\b|FEE\/INTEREST|INTEREST CHARGE/, 'Fees'], [/GIFT|DONATION|CHARIT/, 'Gifts']];

function bankCategory(label, amount) {
  const said = String(label || '').toUpperCase().trim();
  if (!said) return null;
  return (amount < 0 ? [...BANK_WORDS, ...BANK_WORDS_OUT] : BANK_WORDS).find(([re]) => re.test(said))?.[1] || null;
}

// Chase calls an Uber ride and the parking meter "Travel", and Prime "Shopping".
// Where the rules know better what it is, they say; a shop stays as the bank has it.
const BROAD = new Set(['Travel', 'Shopping', 'Entertainment']);
const CLEARER = new Set(['Transport', 'Subscriptions', 'Utilities', 'Insurance', 'Housing', 'Childcare']);
const ruled = (description) => { const hay = plainLine(description).toUpperCase().replace(/\s+/g, ' '); return RULES.find(([re]) => re.test(hay))?.[1]; };

/**
 * @param {string} [hint]  a category that came with the row, from another app or the bank
 * @param {boolean} [opts.bank]  it is the bank's own word, not one somebody chose
 * @returns {{category: string, merchant: string}}
 */
export function categorize(description, amount, hint, { bank = false } = {}) {
  const merchant = merchantName(description);
  // "Other" from another app or a bank's own column is the absence of an
  // answer; taken as one, Apple Card's "Other" kept Amazon out of Shopping.
  if (hint && hint !== 'Other' && CATEGORIES[hint] && !(bank && BROAD.has(hint) && CLEARER.has(ruled(description)))) return { category: hint, merchant };
  const hay = plainLine(description).toUpperCase().replace(/\s+/g, ' '); // banks pad the name out to a column
  // A payment arriving on a card is the other half of a transfer from your
  // bank. Citi writes "ONLINE PAYMENT, THANK YOU" or "AUTOPAY … AUTO-PMT";
  // read as income, every card payoff would count twice — once as spending
  // when the charges landed, again as money you earned.
  if (amount > 0 && CARD_PAYMENT_RECEIVED.test(hay)) return { category: 'Transfer', merchant };
  if (isCardPaymentSent(hay, amount)) return { category: 'Transfer', merchant };
  if (isAdvance(description)) return { category: 'Transfer', merchant };
  const back = paidBackFor(description, amount);
  if (back) return { category: back, merchant };
  if (isPay(description, amount)) return { category: 'Income', merchant };
  // A credit that matches a spending rule is money back on a purchase: it
  // stays in that category and nets against it, so a $25 Amazon return makes
  // Shopping $25 smaller rather than making you $25 richer. Counted as income,
  // a refund raised both the spending and the income it came from.
  for (const [re, cat] of RULES) {
    // Tax coming back is money in, not a purchase undone.
    if (re.test(hay)) return { category: cat === 'Taxes' && amount > 0 ? 'Income' : cat, merchant };
  }
  // A shop nothing here knows, but the card's own file says what it sells.
  const said = bankCategory(hint, amount);
  if (said) return { category: said, merchant };
  // A refund nothing recognises is still a refund, not pay.
  if (amount > 0 && /\bREFUND|RETURN CREDIT|MERCHANDISE RETURN/.test(hay)) return { category: 'Other', merchant };
  return { category: amount > 0 ? 'Income' : 'Other', merchant };
}

/**
 * What *kind* of service is this? Used to spot genuinely redundant
 * subscriptions — four video streamers is a finding, four unrelated charges
 * that happen to be tagged "Subscriptions" is not.
 */
const SERVICE_GROUPS = [
  ['streaming_video', /NETFLIX|HULU|DISNEY|HBO|MAX SUB|PARAMOUNT|PEACOCK|APPLE TV|YOUTUBE PREMIUM|STARZ|SHOWTIME|CRUNCHYROLL|MUBI/],
  ['music',           /SPOTIFY|APPLE MUSIC|TIDAL|PANDORA|DEEZER|SIRIUS|AMAZON MUSIC/],
  ['audiobooks',      /AUDIBLE|KINDLE UNLIM|SCRIBD|LIBRO FM/],
  ['cloud_storage',   /ICLOUD|DROPBOX|GOOGLE ONE|GOOGLE STORAGE|ONEDRIVE|BOX COM|BACKBLAZE/],
  ['ai_assistant',    /CHATGPT|OPENAI|ANTHROPIC|CLAUDE|GEMINI ADVANCED|COPILOT|PERPLEXITY|MIDJOURNEY/],
  ['news',            /NYTIMES|NEW YORK TIMES|WSJ|WALL STREET|WASHINGTON POST|THE ATLANTIC|ECONOMIST|SUBSTACK|MEDIUM COM|BLOOMBERG/],
  ['fitness',         /EQUINOX|PLANET FIT|GYM|CLASSPASS|PELOTON|CROSSFIT|SOULCYCLE|YOGA|PILATES|STRAVA|WHOOP/],
  ['security',        /NORDVPN|EXPRESSVPN|SURFSHARK|1PASSWORD|LASTPASS|DASHLANE|BITWARDEN|PROTON/],
  ['food_delivery',   /DOORDASH|UBER ONE|GRUBHUB|INSTACART|SEAMLESS|POSTMATES/],
  ['creative_tools',  /ADOBE|CANVA|FIGMA|SKETCH|AFFINITY/],
  ['productivity',    /NOTION|EVERNOTE|TODOIST|SLACK|ASANA|MONDAY COM|MICROSOFT 365|GOOGLE WORKSPACE/],
  ['gaming',          /PLAYSTATION|XBOX GAME|NINTENDO|STEAM|EA PLAY|TWITCH/],
  ['telecom',         /T-MOBILE|VERIZON|AT&T|COMCAST|XFINITY|SPECTRUM|MINT MOBILE|GOOGLE FI/],
];

export function serviceGroup(description, merchant = '') {
  const hay = `${plainLine(description)} ${merchant || ''}`.toUpperCase();
  for (const [group, re] of SERVICE_GROUPS) {
    if (re.test(hay)) return group;
  }
  return null;
}

// ---------------------------------------------------------------------------
// User corrections.
//
// The built-in rules will always get some merchant wrong, and editing a source
// file to fix it is not a reasonable thing to ask. Two levers sit on top:
// a rule ("anything matching ACME is Childcare") and a single-row override.
// Both are stored as data and applied on read, so a correction is retroactive
// across all history the moment it is made.

/** Turn stored rules into matchers once, instead of per transaction. */
export function compileRules(rules = []) {
  const compiled = [];
  for (const rule of rules) {
    if (!rule?.match || !CATEGORIES[rule.category]) continue;
    let test;
    const raw = String(rule.match);
    if (raw.startsWith('/') && raw.lastIndexOf('/') > 0) {
      // Explicit regex form: /pattern/flags
      const end = raw.lastIndexOf('/');
      try {
        const re = new RegExp(raw.slice(1, end), raw.slice(end + 1).replace(/[^gimsuy]/g, '') || 'i');
        test = (hay) => re.test(hay);
      } catch {
        continue; // a malformed pattern is ignored, never fatal
      }
    } else {
      const needle = raw.toUpperCase();
      test = (hay) => hay.includes(needle);
    }
    compiled.push({ ...rule, test });
  }
  return compiled;
}

/**
 * Apply rules and overrides over already-categorized rows. Returns a new array
 * only when something actually changes, so the common case stays allocation-free.
 */
export function applyUserCategories(transactions, compiledRules = [], overrides = {}) {
  const hasRules = compiledRules.length > 0;
  const hasOverrides = Object.keys(overrides).length > 0;
  if (!hasRules && !hasOverrides) return transactions;

  let changed = false;
  const out = transactions.map((t) => {
    const override = overrides[t.id];
    if (override && CATEGORIES[override] && override !== t.category) {
      changed = true;
      return { ...t, category: override, categorySource: 'override' };
    }
    if (override) return t;
    if (!hasRules) return t;
    const hay = (t.description || '').toUpperCase();
    const merchant = (t.merchant || '').toUpperCase();
    for (const rule of compiledRules) {
      if (!rule.test(rule.field === 'merchant' ? merchant : hay)) continue;
      if (rule.category === t.category) return t;
      changed = true;
      return { ...t, category: rule.category, categorySource: `rule:${rule.id}` };
    }
    return t;
  });
  return changed ? out : transactions;
}

/**
 * Apply the per-transaction extras: hiding, splitting and merchant aliases.
 *
 * Hidden rows disappear from every total — the refund you already accounted
 * for, the transfer the app could not pair. A split replaces one row with its
 * parts, so a supermarket run that was half a birthday present lands in two
 * categories and still sums to the same money. Aliases just rename a merchant
 * to whatever you actually call it.
 */
export function applyTransactionMeta(transactions, meta = {}, aliases = {}) {
  const hasMeta = Object.keys(meta).length > 0;
  const hasAliases = Object.keys(aliases).length > 0;
  if (!hasMeta && !hasAliases) return transactions;

  const out = [];
  for (const t of transactions) {
    const extra = meta[t.id];
    const alias = aliases[t.merchant];
    const named = alias ? { ...t, merchant: alias, aliasOf: t.merchant } : t;

    if (!extra) { out.push(named); continue; }
    if (extra.hidden) continue; // excluded from every report, by request

    if (extra.splits?.length) {
      // The sign of the original is kept on every part.
      const sign = Math.sign(t.amount) || -1;
      extra.splits.forEach((part, i) => {
        out.push({
          ...named,
          id: `${t.id}:${i}`,
          splitOf: t.id,
          amount: round2(sign * Math.abs(part.amount)),
          category: part.category,
          description: part.note ? `${t.description} — ${part.note}` : t.description,
          note: extra.note,
          tags: extra.tags,
        });
      });
      continue;
    }

    out.push({ ...named, note: extra.note, tags: extra.tags });
  }
  return out;
}

// ------------------------------------------------------------ readable names
// "TST* SWEETGREEN", "AMAZON.COM*M12KD" and "STARBUCKS STORE 8871" are how a
// bank writes a purchase, not how anyone says it. The bank's text stays on
// every row (search, export and the tooltip use it); this is what a row shows.

// Card processors write their own name first: "SQ *BLUE BOTTLE" is Blue Bottle.
const PROCESSOR = /^(SQ|TST|PP|PAYPAL|SP|PY|IC|DD|GOOGLE|APL|APPLE PAY|CKO|BT|FS|WPY|ZTL|EB|SMK|IN|LS|PAR|CLR|GRUBHUB|POS)$/;
// Brands whose own capitalisation title case would get wrong.
const BRAND_CASE = new Map(Object.entries({
  AMZN: 'Amazon', AMC: 'AMC', ATM: 'ATM', BART: 'BART', CVS: 'CVS', DOORDASH: 'DoorDash', DASHPASS: 'DashPass',
  GEICO: 'GEICO', GITHUB: 'GitHub', HBO: 'HBO', HELLOFRESH: 'HelloFresh', ICLOUD: 'iCloud', IKEA: 'IKEA',
  LLC: 'LLC', WHOLEFDS: 'Whole Foods', MKT: 'Market', MKTPL: 'Marketplace', MKTP: 'Marketplace', NYTIMES: 'NYTimes', OPENAI: 'OpenAI', CHATGPT: 'ChatGPT', 'PG&E': 'PG&E', PGANDE: 'PG&E', SDGE: 'SDG&E', US: 'US', ETF: 'ETF', IRA: 'IRA',
  'T-MOBILE': 'T-Mobile', TJMAXX: 'TJ Maxx', UPS: 'UPS', USPS: 'USPS', YOUTUBE: 'YouTube', '1PASSWORD': '1Password',
  ITUNES: 'iTunes', MCDONALD: "McDonald", "MCDONALD'S": "McDonald's", PAYPAL: 'PayPal', LINKEDIN: 'LinkedIn',
  UHC: 'UHC', CALPERS: 'CalPERS', AARP: 'AARP', WSJ: 'WSJ', HSA: 'HSA', IRS: 'IRS', DMV: 'DMV', HOA: 'HOA', ESPN: 'ESPN', XFINITY: 'Xfinity',
}));
const SMALL_WORDS = new Set(['OF', 'AND', 'THE', 'AT', 'FOR', 'IN', 'ON', 'TO', 'BY']);

function titleWord(w, i) {
  if (BRAND_CASE.has(w)) return BRAND_CASE.get(w);
  // A ticker in brackets stays a ticker: "(FXAIX)", not "(fxaix)".
  if (/^\([A-Z]{1,5}\)$/.test(w)) return w;
  if (i > 0 && SMALL_WORDS.has(w)) return w.toLowerCase();
  if (!/[A-Z]/.test(w)) return w;
  // Joined words keep a capital after each joint: "Trader Joe's", "Coca-Cola".
  return w.toLowerCase().replace(/(^|[-/&])([a-z])/g, (_, j, c) => j + c.toUpperCase());
}

// Companies that bill by name, department and town all at once: "COMCAST
// CALIFORNIA CS 1X", "VERIZON WRLS MYACCT VP".
const BILLERS = [
  [/^COMCAST\b/, 'Comcast'], [/^(VERIZON|VZWRLSS|VZW)\b/, 'Verizon'], [/^GEICO\b/, 'GEICO'],
  [/^STATE FARM\b/, 'State Farm'], [/^CON ED(ISON)?\b/, 'Con Edison'], [/^DEPT EDUCATION\b/, 'Dept. of Education'], [/^MTA ?\*? ?NYCT\b/, 'MTA'], [/^OVERDRAFT\b/, 'Overdraft fee'], [/^LATE (FEE|CHARGE)\b/, 'Late fee'], [/^(PURCHASE )?INTEREST CHARGE/, 'Card interest'],
  [/USATAXPYMT/, 'IRS taxes'], [/^FRANCHISE TAX B/, 'Franchise Tax Board'], [/^FID BKG SVC\b/, 'Fidelity'], [/^(PGANDE|PG&E)\b/, 'PG&E'], [/^(AT&T|ATT\b)/, 'AT&T'], [/^PLANET FIT/, 'Planet Fitness'], [/^CVS\b/, 'CVS'],
];

// Chase's own words for a move between accounts: "Online Transfer to SAV
// ...9876 transaction#: 1234567890 12/08".
const CHASE_MOVE = /^ONLINE TRANSFER (TO|FROM) (SAV|CHK)\b\D*(\d{4})\b/;

const NAME_CACHE = new Map();

/** What a row is called on screen: "TST* SWEETGREEN" → "Sweetgreen". */
export function readableName(description) {
  const raw = String(description || '').trim();
  if (!raw) return raw;
  const hit = NAME_CACHE.get(raw);
  if (hit !== undefined) return hit;
  let s = dropBankWording(raw).toUpperCase();
  // The processor's name before a star goes; a reference after one goes too.
  const star = s.match(/^([^*]{1,14}?)\s?\*\s?(.*)$/);
  if (star) s = PROCESSOR.test(star[1].trim()) ? star[2] : `${star[1]} ${star[2].replace(/^\S*\d\S*/, '')}`;
  s = s.replace(/^(ACH (CREDIT|DEBIT)|POS (PURCHASE|DEBIT)|DEBIT CARD PURCHASE|CHECKCARD|RECURRING PAYMENT|PREAUTHORIZED DEBIT)\s+/, '');
  s = s.replace(/^ZELLE (PAYMENT|TRANSFER) (TO|FROM)\b/, 'ZELLE $2');
  s = dropLocation(s);
  // Banks drop the apostrophe and keep the space: "TRADER JOE S", "MACY S".
  // Only at the end of the name or before a store number, so "US BANK S CORP"
  // is left alone.
  s = s.replace(/\b([A-Z]{2,}) S(?=\s*(#|[A-Z]?\d|$))/g, "$1'S");
  // What the payment is, in the bank's shorthand, after who it is to.
  s = s.replace(/(\S)\s+(INS (PREM|PYMT|PMT)|PREM COLL|EZ-?PAY|WEB (ONLINE|PMTS?)|PYMT|CARPAY|BILL PAY)(\s+\d{4,})?$/, '$1').replace(/\bPROP(ERTY)? ?TAX$/, 'PROPERTY TAX');
  const words = s.split(/\s+/).filter(Boolean)
    // A web address: the first word's is the brand ("APPLE.COM/BILL" is
    // Apple); a later one is the support site ("UBER *TRIP HELP.UBER.COM").
    .map((w, i) => (/\.(COM|NET|ORG|IO|CO)\b/.test(w) ? (i === 0 ? w.split('.')[0] : '') : w))
    .filter(Boolean)
    // Store and reference numbers, but not the number a fund is named for
    // ("FIDELITY 500 INDEX FUND").
    .filter((w, i, all) => !/^#?\d{2,}$/.test(w) || /^INDEX$/.test(all[i + 1] || ''))
    .filter((w) => !(/[A-Z]/.test(w) && (w.match(/\d/g) || []).length >= 3 && !BRAND_CASE.has(w))) // codes like S586351234
    .filter((w, i, all) => !(w === 'STORE' && i > 0 && i === all.length - 1)) // "STARBUCKS STORE 8871"
    .filter((w, i, all) => !(w === 'USA' && i > 0 && i === all.length - 1))  // "SPOTIFY USA"
    // A support line and Chase's transfer reference: "TMOBILE*AUTO PAY
    // 800-937-8997", "ONLINE TRANSFER TO SAV ...5678 TRANSACTION#: 1234…".
    .filter((w) => !/^1?-?\d{3}-\d{3}-?\d{4}$/.test(w) && !/^TRANSACTION#:?$/.test(w))
    .filter((w, i, all) => w !== all[i - 1]); // "NYTIMES*NYTIMES"
  const biller = lenderOf(raw) || BILLERS.find(([re]) => re.test(s))?.[1];
  const move = s.match(CHASE_MOVE);
  const name = move ? `Transfer ${move[1].toLowerCase()} ${move[2] === 'SAV' ? 'savings' : 'checking'} ··${move[3]}` : biller || words.map(titleWord).join(' ').replace(/\s+/g, ' ').trim();
  const out = name || raw;
  if (NAME_CACHE.size > 20000) NAME_CACHE.clear();
  NAME_CACHE.set(raw, out);
  return out;
}

// A brokerage writes what happened, not who to: "YOU BOUGHT FIDELITY ZERO
// TOTAL MARKET INDEX FUND (FZROX)" was shown whole, and on a phone cut to
// "You Bought Fidelity Zer…". The action and the ticker are what matter.
const BROKERAGE_ACTIONS = [
  [/^YOU BOUGHT\b/, 'Bought'],
  [/^YOU SOLD\b/, 'Sold'],
  [/^REINVEST(MENT)?\b/, 'Reinvested in'],
  [/^DIVIDEND( RECEIVED)?\b/, 'Dividend from'],
  [/^INTEREST( EARNED)?\b/, 'Interest from'],
  [/^(LONG|SHORT)-TERM CAP(ITAL)? GAIN\b/, 'Capital gain from'],
  [/^RETURN OF CAPITAL\b/, 'Return of capital from'],
  [/^FOREIGN TAX( PAID)?\b/, 'Foreign tax on'],
];
const BROKERAGE_PLAIN = [
  [/^ELECTRONIC FUNDS TRANSFER RECEIVED\b/, 'Deposit'],
  [/^ELECTRONIC FUNDS TRANSFER PAID\b/, 'Withdrawal'],
  [/^TRANSFERRED FROM\b/, 'Transfer in'],
  [/^TRANSFERRED TO\b/, 'Transfer out'],
  [/^(EMPLOYER|CO) CONTR/, 'Employer contribution'],
  [/^(CONTRIBUTIONS?|(PARTIC(IPANT)?|ROTH|PRE-?TAX|AFTER-?TAX) CONTR|CONTR (CURRENT|PRIOR))\b/, 'Contribution'],
  [/^FEE CHARGED\b/, 'Fee'],
];

/**
 * A brokerage row's short name, "Bought FZROX" or "Deposit", or null when
 * the wording isn't one of its actions (a debit-card purchase from a cash
 * account reads like any other shop).
 */
export function brokerageName(description) {
  const s = String(description || '').toUpperCase().replace(/\s+/g, ' ').trim();
  for (const [re, name] of BROKERAGE_PLAIN) if (re.test(s)) return name;
  for (const [re, verb] of BROKERAGE_ACTIONS) {
    const m = s.match(re);
    if (!m) continue;
    const rest = s.slice(m[0].length).trim();
    const ticker = rest.match(/\(([A-Z0-9.]{1,6})\)\s*$/);
    if (ticker) return `${verb} ${ticker[1]}`;
    const fund = rest ? readableName(rest) : '';
    return fund ? `${verb} ${fund}` : verb.replace(/ (from|in|on)$/, '');
  }
  return null;
}

const isBrokerageRow = (t) => t.source === 'fidelity' || t.trade || t.investment;

/** What a row is called on screen, before any name you gave its merchant. */
function displayName(t) {
  if (t.check) return `Check for ${fmtMoney(t.amount, t.amount % 1 !== 0)}`;
  return (isBrokerageRow(t) && brokerageName(t.description)) || readableName(t.description);
}

/** A row with the name it is shown under: your name for the merchant if you gave one. */
export function withName(t) {
  return { ...t, name: t.aliasOf ? t.merchant : displayName(t) };
}

const squeeze = (s) => s.replace(/[^A-Z0-9]/g, '');

/**
 * Does a row match what was typed into search? It looks at everything the row
 * shows: the name it is listed under ("Bought FZROX", your name for the
 * merchant), the bank's text, the merchant, its category, note and tags,
 * ignoring case and punctuation, so "trader joes" finds "TRADER JOE S #123".
 * A figure ("899.99", "$899") also finds rows of that amount.
 */
export function matchesSearch(t, query) {
  const raw = String(query || '').trim();
  if (!raw) return true;
  const figure = raw.replace(/[$,\s]/g, '');
  if (/^-?\d+(\.\d{1,2})?$/.test(figure)) {
    const want = Math.abs(Number(figure));
    const have = Math.abs(Number(t.amount));
    if (figure.includes('.') ? Math.round(have * 100) === Math.round(want * 100) : Math.floor(have) === want) return true;
  }
  const q = raw.toUpperCase();
  const fields = [t.description, t.merchant, t.aliasOf ? t.merchant : displayName(t), t.aliasOf, t.category, t.note, ...(t.tags || [])]
    .filter(Boolean).map((f) => String(f).toUpperCase());
  if (fields.some((f) => f.includes(q))) return true;
  const sq = squeeze(q);
  return sq.length >= 2 && fields.some((f) => squeeze(f).includes(sq));
}

// The name each merchant is spoken of by, in flags, cleanup and coaching:
// your alias if you gave one, else the readable form of its latest row.
// Set once per dashboard pass, like the display currency; keys, ids and
// evidence keep the merchant itself, so nothing stored depends on it.
let SPOKEN = new Map();

export function merchantNames(transactions) {
  const map = new Map();
  for (const t of transactions) {
    if (!t.merchant || (t.splitOf && map.has(t.merchant))) continue;
    map.set(t.merchant, t.aliasOf ? t.merchant : displayName(t));
  }
  return map;
}

export function setMerchantNames(map) { SPOKEN = map instanceof Map ? map : new Map(Object.entries(map || {})); }

/** How text refers to a merchant: "Starbucks", not "STARBUCKS STORE". */
export function say(merchant) { return SPOKEN.get(merchant) || merchant; }
