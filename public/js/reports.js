// Reports, investments, sharing and separate books.
import { $, data, dt, esc, money, monthName, nameOf, rest } from './base.js';
import { catIcon } from './icons.js';
import { api, apply, load } from './load.js';
import { authStatus, gate, showRecoveryKey, showUnlock } from './gate.js';
import { ADD_FIRST } from './render.js';
import { cardGap, chartWidth, labelEvery, markAttrs, newMonth, notInYet, wireReadout } from './overview.js';
import { ask, toast, typedAmount } from './notifications.js';

// ---------------------------------------------------------------- reports
export async function renderReports() {
  // Three days into a month, "the first 3 days of each" compares two rents.
  // For its first week, the month just finished is compared instead.
  const fresh = newMonth();
  const cmpMonth = fresh ? data.report.lastMonth.key : data.report.currentMonth;
  const behind = data.mode !== 'demo' && data.dataBehind;
  const [cf, cmp, wd, merch, year] = await Promise.all([
    api('/api/reports/cashflow?months=12'),
    api(`/api/reports/comparison?month=${cmpMonth}`),
    api('/api/reports/weekday?months=6'),
    api('/api/reports/merchants?months=6&limit=12'),
    api(`/api/reports/year${reportYear ? `?year=${reportYear}` : ''}`),
  ]);

  const from = data.dateRange?.from;
  cf.series = cf.series.filter((m) => !notInYet(m.month, m.income || m.spend));
  cf.months = cf.series.length;
  const gap = cardGap();

  // --- cash flow
  if (!cf.series.length || !data.everyday) {
    $('#cf-note').textContent = '';
    $('#rep-note').textContent = 'Where the money came from, where it went, and what you kept.';
    $('#cf-body').innerHTML = `<div class="empty">Income and spending by month appear here once the card or bank you spend from is in. ${ADD_FIRST}</div>`;
  } else {
  // The answer, at the top of the page: over the months there are, and "kept",
  // which is what income less spending is.
  // "Over 2 months" was four days of November and most of December.
  const over = cf.months < 3 && from ? `since ${dt(from)}` : `over ${cf.months} months`;
  // A card on its own has no pay in it: "$1,363 more than came in" only says
  // the account your pay lands in isn't here.
  const anyIncome = cf.totals.income > 0;
  const ended = cf.through ? monthName(cf.through.slice(0, 7)).split(' ')[0] : '';
  $('#cf-note').textContent = ended ? `to the end of ${ended}` : '';
  const when = cf.totals.netFrom ? `since ${cf.totals.netFrom}${ended ? `, to the end of ${ended}` : ''}` : over;
  // From the figures as they are shown, like the year in review's: the same
  // twelve months said $31,680 here and $31,679 there.
  const net = cf.totals.netFrom ? cf.totals.net : rest(cf.totals.income, cf.totals.spend);
  $('#rep-note').textContent = !anyIncome ? `You've spent ${money(cf.totals.spend)} ${over}.`
    // Not "kept", with a card's spending missing.
    : gap ? `${money(cf.totals.income)} came in and ${money(cf.totals.spend)} went out ${over}, without what you bought on a card that isn't here.`
    : net >= 0
    ? `You kept ${money(net)} ${when}${cf.totals.netRate != null ? `, ${cf.totals.netRate}% of what came in` : ''}.`
    : `You spent ${money(-net)} more than came in ${when}.`;
  const peak = Math.max(...cf.series.flatMap((m) => [m.income, m.spend]), 1);
  const W = chartWidth($('#cf-body')), H = 180, pad = 26;
  const slot = (W - pad * 2) / cf.series.length;
  const every = labelEvery(cf.series.length, W - pad * 2);
  const last = cf.series.length - 1;
  // No figure over each month: twelve of them, in red and green, were most of
  // what the page said. The month under the pointer is read out below.
  $('#cf-body').innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" class="chart" style="height:180px" role="group" aria-label="Income and spending by month">
      ${cf.series.map((m, i) => {
        const cx = pad + slot * i + slot / 2;
        const bw = Math.min(18, slot * 0.34);
        const ih = (m.income / peak) * (H - pad * 2);
        const sh = (m.spend / peak) * (H - pad * 2);
        const net = rest(m.income, m.spend);
        const said = `${monthName(m.month)}${m.month === data.report.currentMonth ? ' so far' : ''}: ${!anyIncome ? `${money(m.spend)} spent` : `${money(m.income)} in, ${money(m.spend)} out${gap ? '' : `, ${net >= 0 ? `${money(net)} kept` : `${money(-net)} more out than in`}`}`}`;
        return `<g ${markAttrs(said)}>
          <rect class="band" x="${pad + slot * i + 1}" y="2" width="${slot - 2}" height="${H - 4}" rx="5"/>
          <rect x="${cx - bw - 1}" y="${H - pad - ih}" width="${bw}" height="${Math.max(0, ih)}" rx="2" fill="var(--ok)" opacity=".85"/>
          <rect x="${anyIncome ? cx + 1 : cx - bw / 2}" y="${H - pad - sh}" width="${bw}" height="${Math.max(0, sh)}" rx="2" fill="var(--discretionary)" opacity=".85"/>
          ${(last - i) % every === 0 ? `<text x="${cx}" y="${H - 8}" font-size="11" fill="var(--muted)" text-anchor="middle">${esc(m.label)}</text>` : ''}
        </g>`;
      }).join('')}
    </svg>
    <p class="chart-read" aria-live="polite"></p>
    <div class="legend">
      ${anyIncome ? '<span><i style="background:var(--ok)"></i>Income</span>' : ''}
      <span><i style="background:var(--discretionary)"></i>Spending</span>
    </div>`;
  wireReadout($('#cf-body'));
  }

  // --- same month last year
  $('#cmp-note').textContent = '';
  const cmpName = monthName(cmpMonth).split(' ')[0];
  if (behind && fresh) {
    $('#cmp-body').innerHTML = `<p class="quiet-line">Nothing is in after ${esc(dt(behind.through))}, so ${esc(cmpName)} can't be compared yet. <button class="linkish" data-open-accounts>Add what's new</button></p>`;
  } else if (!cmp.available && cmp.reached) {
    $('#cmp-body').innerHTML = `<p class="quiet-line">Nothing was spent in the first ${cmp.throughDay} days of ${esc(monthName(cmp.priorKey))}, so there's nothing to compare yet.</p>`;
  } else if (!cmp.available) {
    // It used to say to come back in a year, but waiting
    // never brings last December: only an older download does.
    const prior = cmp.priorKey ? monthName(cmp.priorKey) : 'the same month last year';
    $('#cmp-note').textContent = `needs ${prior}`;
    $('#cmp-body').innerHTML = `<p class="quiet-line">${esc(prior)} isn't all in your history yet; a download from your bank that reaches back that far fills this in. <button class="linkish" data-open-accounts>Add one</button></p>`;
  } else {
    $('#cmp-note').textContent = fresh ? `all of ${cmpName}` : `the first ${cmp.throughDay} days of each`;
    const apart = Math.abs(rest(cmp.now.spend, cmp.then.spend));
    // To the dollar, as it is shown: rent that didn't move read "$0 less".
    const moved = cmp.categories.filter((c) => Math.round(Math.abs(c.delta)) > 0).slice(0, 4);
    $('#cmp-body').innerHTML = `
      <div class="big-line">${apart ? `<span class="n">${money(apart)}</span> ${cmp.now.spend >= cmp.then.spend ? 'more' : 'less'} than ${esc(cmp.then.label)}` : `The same as ${esc(cmp.then.label)}`}</div>
      <p class="lead">${money(cmp.now.spend)} spent${fresh ? ` in ${esc(cmpName)}` : ''}, against ${money(cmp.then.spend)} then.${moved.length ? ' What changed most:' : ''}</p>
      <div class="rows">${moved.map((c) => `
        <div class="row with-ico">
          ${catIcon(c.category)}
          <div class="name">${esc(c.category)}</div>
          <div class="amt vs ${c.delta > 0 ? 'more' : 'less'}">${money(Math.abs(c.delta))} ${c.delta > 0 ? 'more' : 'less'}</div>
        </div>`).join('')}</div>`;
  }

  // --- weekday
  const maxDay = Math.max(...wd.days.map((d) => d.perWeek), 1);
  // A pattern needs a few of each day: two purchases said "Sundays cost the most".
  const anyDay = wd.weeks >= 3 && wd.days.reduce((n, d) => n + d.count, 0) >= 10;
  $('#wd-note').textContent = !anyDay ? ''
    : wd.peak ? `${wd.peak.name}s cost the most`
    : 'spread evenly across the week';
  const large = wd.leftOut?.largeCount
    ? ` The ${wd.leftOut.largeCount === 1 ? 'one purchase' : `${wd.leftOut.largeCount} purchases`} big enough to be flagged as large ${wd.leftOut.largeCount === 1 ? 'is' : 'are'} left out too.`
    : '';
  $('#wd-body').innerHTML = !anyDay ? '<p class="quiet-line">With a few more weeks of everyday spending, this shows which days cost the most.</p>' : `<div class="week" role="list">${wd.days.map((d) => `
      <div class="week-day${wd.peak?.name === d.name ? ' peak' : ''}" role="listitem" aria-label="${esc(d.name)}, ${money(d.perWeek)}">
        <span class="fig">${money(d.perWeek)}</span>
        <span class="bar" style="--share:${(d.perWeek / maxDay).toFixed(3)}"></span>
        <span class="day">${esc(d.name.slice(0, 3))}</span>
      </div>`).join('')}</div>
    <p class="chart-note">A usual week, ${money(wd.perWeek)} in all. Rent, bills and subscriptions are left out, since you don't pick the day they fall on.${large}</p>`;

  // --- merchants
  $('#merch-note').textContent = from && (new Date(data.asOf) - new Date(from)) / 864e5 < 180 ? `since ${dt(from)}` : 'last 6 months';
  // An empty card under a heading, with nothing said, read as broken.
  if (!merch.merchants.length) $('#merch-body').innerHTML = '<p class="quiet-line">The places your money goes most are listed here once there is spending in the last six months.</p>';
  else {
    const shop = (m) => `
    <a class="row with-ico drill" href="#transactions" data-drill-q="${esc(m.merchant)}" title="See every ${esc(nameOf(m.merchant))} transaction">
      ${catIcon(m.category)}
      <div style="min-width:0"><div class="name">${esc(nameOf(m.merchant))}</div><div class="meta">${m.count === 1 ? 'once' : `${m.count} times, about ${money(m.average)} each`}</div></div>
      <div class="amt">${money(m.total)}</div>
    </a>`;
    const SHOWN = 5;
    const later = merch.merchants.length > SHOWN + 1 ? merch.merchants.slice(SHOWN) : [];
    $('#merch-body').innerHTML = `<div class="rows">${merch.merchants.slice(0, merch.merchants.length - later.length).map(shop).join('')}</div>${later.length
      ? `<details class="flag-more quiet" data-key="more-places"><summary>${later.length} more places</summary><div class="rows">${later.map(shop).join('')}</div></details>` : ''}`;
  }

  // --- year: first on the page in January, when it is the one to look back on
  const card = $('#year-review');
  const home = card.parentElement;
  if (data.report.currentMonth.endsWith('-01')) home.insertBefore(card, $('#cash-flow'));
  else home.append(card);
  paintYear(year);
}

// Which year the review shows; null means the current one.
export let reportYear = null;

/** "2026 so far", "2026 so far, from June", "2025", or "2024, November and December only". */
export function yearCoverage(year) {
  const c = year.coverage;
  if (!c) return String(year.year);
  const name = (k) => monthName(k).replace(/ \d{4}$/, '');
  // "2026 so far" over figures that start in June read as the year's income.
  if (c.current) return c.from && !c.from.endsWith('-01') ? `${year.year} so far, from ${name(c.from)}, when your history starts` : `${year.year} so far`;
  if (c.whole) return String(year.year);
  return c.months === 1 ? `${year.year}, ${name(c.from)} only`
    : `${year.year}, ${name(c.from)} ${c.months === 2 ? 'and' : 'to'} ${name(c.to)} only`;
}

/** Where the year went: the five largest, and the rest behind a line. */
function yearCats(list) {
  const row = (c) => `
        <div class="row with-ico">
          ${catIcon(c.category)}
          <div style="min-width:0"><div class="name">${esc(c.category)} <span class="share">${c.share}%</span></div>
            <div class="bar-track"><div class="bar-fill" style="width:${c.share}%"></div></div></div>
          <div class="amt">${money(c.amount)}</div>
        </div>`;
  const later = list.length > 6 ? list.slice(5) : [];
  const rows = (some) => `<div class="rows bar-rows year-cats">${some.map(row).join('')}</div>`;
  return rows(list.slice(0, list.length - later.length)) + (later.length
    ? `<details class="flag-more quiet" data-key="year-more"><summary>${later.length} more</summary>${rows(later)}</details>` : '');
}

export function paintYear(year) {
  const years = year.years || [];
  // A picker once there is more than one year to look back on.
  const pick = years.length > 1
    ? `<select id="year-pick" class="btn" aria-label="Year to review">${years.map((y) => `<option value="${y}"${y === year.year ? ' selected' : ''}>${y}</option>`).join('')}</select>`
    : '';
  if (!year.available) {
    $('#year-note').innerHTML = pick;
    $('#year-body').innerHTML = `<p class="quiet-line">No spending recorded in ${esc(year.year)}.</p>`;
  } else {
    const c = year.coverage || {};
    const kept = year.savedFrom ? year.saved : rest(year.income, year.total);
    // The picker names the year; words are for a year that isn't all here.
    $('#year-note').innerHTML = pick && year.coverage?.whole ? pick : `${esc(yearCoverage(year))} ${pick}`;
    $('#year-body').innerHTML = `
      <div class="big-line"><span class="n">${money(year.total)}</span> spent${year.perMonthMonths > 1 ? `, about ${money(year.perMonth)} ${c.current ? 'in a whole month' : 'a month'}` : ''}</div>
      <p class="lead">
        ${year.income > 0 ? `${money(year.income)} came in${cardGap() ? '' : `${year.savedFrom ? `. Since ${esc(year.savedFrom.replace(` ${year.year}`, ''))}, when your pay is first here, ` : ', and '}${year.saved >= 0
          ? `you kept ${money(kept)}${year.intoSavings >= year.saved && kept > 0 ? ', all of it in savings or investments' : year.intoSavings > 0 ? `, ${money(year.intoSavings)} of it in savings or investments` : ''}`
          : `you spent ${money(-kept)} more than that`}`}. ` : ''}${c.whole || c.current ? '' : 'The history doesn\'t cover the whole year, so the monthly figure is the one to compare. '}${c.months > 1 && year.busiestMonth ? `The most in one month was ${money(year.busiestMonth.amount)}, in ${esc(year.busiestMonth.label.replace(` ${year.year}`, ''))}. ` : ''}${year.biggestPurchase.oneOff ? `The biggest one-off was ${esc(nameOf(year.biggestPurchase.description))}, ${money(year.biggestPurchase.amount)} on ${esc(dt(year.biggestPurchase.date))}.` : ''}
      </p>
      ${yearCats(year.topCategories)}`;
  }
  const yp = $('#year-pick');
  if (yp) yp.onchange = async () => {
    reportYear = Number(yp.value);
    paintYear(await api(`/api/reports/year?year=${reportYear}`));
  };
}



// ================================================== investments
// Holdings answered "what do I own?". This answers "am I up?" — against cost
// basis, which is what the number on a brokerage statement means.

export let portfolio = null;

export function updateInvestNav() {
  const has = (data?.accounts || []).some((a) => a.holdings?.length);
  const btn = $('#nav-investments');
  if (btn) btn.hidden = $('#menu-investments').hidden = !has;
  window.webkit?.messageHandlers?.ssf?.postMessage({ type: 'investments', has }); // the Mac app's View menu
  // Deliberately no redirect away from the view when `has` is false: a refresh
  // that lands before holdings are known would yank the page out from under
  // someone reading it. The view has an empty state for exactly this.
}

/**
 * One holding: its name, then how much of it there is and what was paid; its
 * worth and gain at the side. Seven columns of figures is a brokerage
 * statement, and two of them had to be hidden to fit it on a phone.
 */
function holdingRow(h) {
  const label = `${esc(h.name)}${h.symbol && h.name !== h.symbol ? ` <span class="share">${esc(h.symbol)}</span>` : ''}`;
  if (h.cash) return `
        <div class="row holding">
          <div style="min-width:0"><div class="name wrap">${label}</div><div class="meta">not invested</div></div>
          <div class="amt">${money(h.marketValue)}</div>
        </div>`;
  const paid = h.costEntered
    ? `paid <button class="linkish" data-basis="${esc(h.symbol)}" title="Entered by you. Click to change or clear">${money(h.costBasis)}</button>`
    : h.costKnown ? `paid ${money(h.costBasis)}`
    : h.symbol ? `<button class="linkish" data-basis="${esc(h.symbol)}" title="Enter what you paid, so its gain can be counted">add what you paid</button>`
    : 'what was paid is not known';
  return `
        <div class="row holding">
          <div style="min-width:0">
            <div class="name wrap">${label}</div>
            <div class="meta">${h.shares.toLocaleString(undefined, { maximumFractionDigits: 3 })} shares${h.pricePerShare != null ? ` at ${money(h.pricePerShare, { cents: true })}` : ''} · <span class="nowrap">${paid}</span>${h.accounts.length > 1 ? ` · in ${h.accounts.length} accounts` : ''}</div>
          </div>
          <div class="amt">${money(h.marketValue)}${h.gain == null ? '' : `<div class="vs ${h.gain >= 0 ? 'less' : 'more'}">${h.gain >= 0 ? 'up' : 'down'} ${money(Math.abs(h.gain))}, ${pct1(Math.abs(h.gainPct))}</div>`}</div>
        </div>`;
}

export async function renderPortfolio() {
  const body = $('#pf-body');
  try {
    portfolio = await api('/api/portfolio');
  } catch (err) {
    body.innerHTML = `<div class="empty">Couldn't load your holdings: ${esc(err.message)}</div>`;
    return;
  }
  if (!portfolio.available) {
    $('#pf-note').textContent = '';
    body.innerHTML = `<div class="empty"><strong>No holdings yet</strong>
      Add Fidelity's Positions download, or connect a brokerage or retirement
      account, and what you hold shows here. <button class="linkish" data-open-accounts>Add one</button></div>`;
    return;
  }

  const p = portfolio;
  const up = p.gain >= 0;
  $('#pf-note').textContent = `${p.holdings.length} holding${p.holdings.length === 1 ? '' : 's'} in ${p.accounts.length} account${p.accounts.length === 1 ? '' : 's'} · as of ${dt(p.asOf)}`;

  body.innerHTML = `
    <div class="nw-head">
      <div class="nw-stat"><div class="n">${money(p.total)}</div><div class="k">what it's worth</div></div>
      <div class="nw-stat ${up ? 'asset' : 'debt'}"><div class="n">${up ? '+' : ''}${money(p.gain)}</div><div class="k">${up ? 'up' : 'down'} on what you paid${p.gainPct != null ? `, ${pct1(Math.abs(p.gainPct))}` : ''}</div></div>
      ${p.largestCompany ? `<div class="nw-stat"><div class="n">${pct1(p.largestCompany.pct)}</div><div class="k">in one company, ${esc(p.largestCompany.symbol)}</div></div>` : ''}
    </div>

    ${portfolioChart(p.history, chartWidth(body))}

    ${assetMixBlock(p.mix)}

    <div class="nw-group">
      <div class="table-title">What you hold</div>
      <div class="rows">${p.holdings.map(holdingRow).join('')}</div>
    </div>
    <p class="chart-note">${p.valueWithoutCostBasis ? `${money(p.valueWithoutCostBasis)} came with no record of what was paid, so it counts in the worth and not in the gain. ` : ''}Gains are against what you paid, before tax.</p>`;

  for (const btn of body.querySelectorAll('[data-basis]')) {
    btn.onclick = async () => {
      const h = p.holdings.find((x) => x.symbol === btn.dataset.basis);
      const answer = await ask({
        title: `What did you pay for ${h.symbol}?`,
        text: `For all ${h.shares.toLocaleString()} shares, in all.${h.costEntered ? ' Empty the box to clear it.' : ''}`,
        field: { money: true, value: h.costEntered ? String(h.costBasis) : '', placeholder: 'what you paid', check: (v) => (v.trim() === '' || typedAmount(v) >= 0 ? '' : 'Type an amount, like 4,800.') },
        choices: [{ label: 'Save', primary: true }],
      });
      if (answer === null) return;
      const cleaned = answer.trim() === '' ? '' : String(typedAmount(answer));
      apply(await api('/api/portfolio/basis', { symbol: h.symbol, cost: cleaned === '' ? null : Number(cleaned) }));
      toast('info', cleaned === '' ? 'Cost cleared' : 'Cost entered',
        cleaned === '' ? `${h.symbol} is left out of the gain again.` : `${h.symbol} now counts in the gain, at ${money(Number(cleaned))} paid.`);
      renderPortfolio();
    };
  }
}

/**
 * Stocks, bonds and cash: the question "what is my mix?" asks, answered once
 * as a headline and then class by class with the positions in each.
 */
export function assetMixBlock(mix) {
  if (!mix?.classes?.length) return '';
  const head = mix.groups.map((g) => `${esc(g.group)} ${pct1(g.pct)}`).join(' · ');
  const unknown = mix.classes.find((c) => c.class === 'unknown');
  return `
    <div class="mix">
      <div class="mix-head"><h3>Mix</h3><span>${head}</span></div>
      <div class="mix-bar" role="img" aria-label="${esc(head)}">
        ${mix.classes.map((c) => `<span class="mix-${esc(c.class)}" style="width:${c.pct}%" title="${esc(c.label)} ${pct1(c.pct)}"></span>`).join('')}
      </div>
      <div class="rows">${mix.classes.map((c) => `
        <div class="row">
          <div class="name"><span class="mix-dot mix-${esc(c.class)}"></span>${esc(c.label)}<div class="meta">${esc(c.positions.join(', '))}</div></div>
          <div class="amt">${money(c.value)} <span class="mix-pct">${pct1(c.pct)}</span></div>
        </div>`).join('')}</div>
      <p class="chart-note">Worked out from each holding's name.${unknown ? ' One it can\'t place is shown as not known, not guessed.' : ''}</p>
    </div>`;
}

export function portfolioChart(history, W = 600) {
  if (!history || history.length < 2) {
    return '';
  }
  const H = 150, pad = 24;
  const every = labelEvery(history.length, W - pad * 2, 64);
  const values = history.map((h) => h.value);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const x = (i) => pad + (i / (history.length - 1)) * (W - pad * 2);
  const y = (v) => H - pad - ((v - lo) / span) * (H - pad * 2);
  const d = history.map((h, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(h.value).toFixed(1)}`).join(' ');
  return `
    <svg viewBox="0 0 ${W} ${H}" class="chart" style="height:150px" role="img" aria-label="Portfolio value over time">
      <path d="${d} L${x(history.length - 1).toFixed(1)} ${H - pad} L${pad} ${H - pad} Z" fill="var(--accent)" opacity=".12"/>
      <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>
      ${history.map((h, i) => (i % every === 0
        ? `<text x="${x(i).toFixed(1)}" y="${H - 6}" font-size="11" fill="var(--muted)" text-anchor="${i === 0 ? 'start' : 'middle'}">${esc(h.label)}</text>` : '')).join('')}
    </svg>`;
}

/** One decimal, always: "4.0%" sits in a column with "29.4%", not "4%". */
export function pct1(n) {
  return `${Number(n).toFixed(1)}%`;
}

// ================================================== learning
// Correcting the same merchant every month taught the app nothing. Now the
// corrections add up, and what it works out is shown as a rule you can see
// and delete — not a hidden model.

// ================================================== profiles and household
// Two different things that look similar. A profile is a separate set of
// books — personal and business money should not share a budget. A household
// member is another person opening the same books with their own passphrase.

export let profileList = [];

export async function renderProfiles() {
  const panel = $('#profiles-panel');
  const select = $('#profile-switch');
  let res;
  try {
    res = await api('/api/profiles');
  } catch {
    return;
  }
  profileList = res.profiles;

  // The switcher only earns its place in the toolbar once there is a choice.
  if (select) {
    select.hidden = profileList.length < 2;
    select.innerHTML = profileList
      .map((p) => `<option value="${esc(p.id)}"${p.active ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
    select.onchange = () => switchProfile(select.value);
  }

  panel.innerHTML = `
    <div class="rows">${profileList.map((p) => `
      <div class="row">
        <div>
          <div class="name">${esc(p.name)}${p.active ? ' <span class="tag new">current</span>' : ''}</div>
          <div class="meta">its own accounts, spending and budget</div>
        </div>
        <div style="display:flex;gap:8px">
          ${p.active ? '' : `<button class="btn tiny" data-profile-use="${esc(p.id)}">Switch</button>`}
          ${p.id === 'default' ? '' : `<button class="btn tiny" data-profile-rm="${esc(p.id)}">Remove</button>`}
        </div>
      </div>`).join('')}</div>
    <form id="profile-form" style="display:flex;gap:8px;margin-top:12px">
      <input type="text" id="profile-name" placeholder="A name, like Business" maxlength="40" required style="flex:1">
      <button class="btn" type="submit">Create</button>
    </form>
    <p style="font-size:12.5px;color:var(--muted);margin:10px 0 0">
      Keep something apart from your personal money, like a business. Switching
      doesn't ask for your passphrase again. Two people who share money should
      share one set of books, each with their own passphrase below.
    </p>`;

  for (const btn of panel.querySelectorAll('[data-profile-use]')) {
    btn.onclick = () => switchProfile(btn.dataset.profileUse);
  }
  for (const btn of panel.querySelectorAll('[data-profile-rm]')) {
    btn.onclick = async () => {
      const p = profileList.find((x) => x.id === btn.dataset.profileRm);
      if (!await ask({ title: `Take ${p.name} off the list?`, text: 'Its data file is left on this computer, not deleted.', choices: [{ label: 'Take it off the list', danger: true }] })) return;
      const res2 = await api('/api/profiles/remove', { id: p.id });
      toast('info', 'Profile removed', `Its data is still in ${res2.dataKeptAt} if you want it back.`);
      renderProfiles();
      load();
    };
  }
  $('#profile-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const created = await api('/api/profiles/create', { name: $('#profile-name').value });
      $('#profile-name').value = '';
      await renderProfiles();
      toast('info', 'Created', `"${created.profile.name}" starts empty. Switch to it to add anything.`);
    } catch (err) {
      toast('critical', "Couldn't create that", err.message);
    }
  };
}

export async function switchProfile(id) {
  try {
    const res = await api('/api/profiles/switch', { id });
    apply(res);
    await renderProfiles();
    toast('info', 'Switched', `Showing ${res.profile.name}.`);
  } catch (err) {
    toast('critical', "Couldn't switch", err.message);
  }
}

export async function renderHousehold() {
  const panel = $('#household-panel');
  let h;
  try {
    h = await api('/api/household');
  } catch {
    return;
  }

  // No passphrase yet. This used to be the end of the road — it explained
  // that sharing needs passphrase mode and offered no way to get there, so
  // the only route across was deleting the vault and everything in it.
  if (!h.shareable) {
    panel.innerHTML = `<div class="note">
      Right now the app opens without a passphrase, using a key saved on this
      computer. Add a passphrase and you can share these books with someone you
      live with, and copies of the files made from then on can't be opened
      without it. Nothing is lost.
    </div>
    <form id="setpass-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
      <input type="password" id="setpass" placeholder="Choose a passphrase" autocomplete="new-password" minlength="8" required style="flex:1;min-width:170px">
      <input type="password" id="setpass2" placeholder="Type it again" autocomplete="new-password" minlength="8" required style="flex:1;min-width:170px">
      <button class="btn" type="submit">Set a passphrase</button>
    </form>
    <p style="font-size:12.5px;color:var(--muted);margin:10px 0 0">
      You'll be shown a recovery key, once. Write it down: forget both and
      nobody can open your data again, not even you.
    </p>`;

    $('#setpass-form').onsubmit = async (e) => {
      e.preventDefault();
      const first = $('#setpass').value;
      if (first !== $('#setpass2').value) {
        toast('critical', "Those don't match", 'Type the same passphrase twice.');
        return;
      }
      try {
        const res = await api('/api/auth/passphrase', { next: first });
        $('#data-dialog').close();
        await authStatus();
        gate.show('Write this down', '');
        $('#gate-choices').hidden = true;
        showRecoveryKey(res.recoveryKey);
      } catch (err) {
        toast('critical', "Couldn't set a passphrase", err.message);
      }
    };
    return;
  }

  panel.innerHTML = `
    <div class="rows">${h.members.map((m) => `
      <div class="row">
        <div>
          <div class="name">${esc(m.name)}
            ${m.role === 'owner' ? '<span class="tag">owner</span>' : ''}
            ${h.you?.id === m.id ? '<span class="tag new">you</span>' : ''}</div>
          <div class="meta">own passphrase${m.addedAt ? ` · since ${esc(m.addedAt.slice(0, 10))}` : ''}</div>
        </div>
        <div>${m.role === 'owner' || h.you?.id === m.id ? ''
          : `<button class="btn tiny" data-member-rm="${esc(m.id)}">Revoke</button>`}</div>
      </div>`).join('')}</div>
    <form id="member-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
      <input type="text" id="member-name" placeholder="Their name" maxlength="60" required style="flex:1;min-width:120px">
      <input type="password" id="member-pass" placeholder="A passphrase they choose" autocomplete="new-password" required style="flex:1;min-width:160px">
      <button class="btn" type="submit">Give access</button>
    </form>
    <p style="font-size:12.5px;color:var(--muted);margin:10px 0 0">
      Each person gets their own passphrase to the same books. Nobody has to
      share a secret, changing yours doesn't lock anyone else out, and revoking
      someone takes effect immediately.
    </p>
    <details class="fold-line" data-key="change-pass"><summary>Change your passphrase</summary>
      <form id="changepass-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
        <input type="password" id="changepass-now" aria-label="Your passphrase now, or your recovery key" placeholder="Passphrase now, or recovery key" autocomplete="current-password" required style="flex:1 1 100%">
        <input type="password" id="changepass" aria-label="New passphrase" placeholder="New passphrase" autocomplete="new-password" minlength="8" required style="flex:1;min-width:150px">
        <input type="password" id="changepass2" aria-label="New passphrase again" placeholder="Type it again" autocomplete="new-password" minlength="8" required style="flex:1;min-width:150px">
        <button class="btn" type="submit">Change it</button>
      </form>
      <p style="font-size:12.5px;color:var(--muted);margin:10px 0 0">Forgot it? Your recovery key works in the first box, and keeps working afterwards.</p>
    </details>`;

  $('#changepass-form').onsubmit = async (e) => {
    e.preventDefault();
    const next = $('#changepass').value;
    if (next !== $('#changepass2').value) {
      toast('critical', "Those don't match", 'Type the new passphrase twice.');
      return;
    }
    try {
      await api('/api/auth/passphrase', { current: $('#changepass-now').value, next });
      $('#data-dialog').close();
      showUnlock('Your passphrase is changed. Enter the new one to continue.');
    } catch (err) {
      toast('critical', "Couldn't change it", err.message);
    }
  };

  for (const btn of panel.querySelectorAll('[data-member-rm]')) {
    btn.onclick = async () => {
      const m = h.members.find((x) => x.id === btn.dataset.memberRm);
      if (!await ask({ title: `Stop sharing with ${m.name}?`, text: `${m.name} will no longer be able to open these books.`, choices: [{ label: 'Stop sharing', danger: true }] })) return;
      try {
        await api('/api/household/remove', { id: m.id });
        toast('info', 'Access revoked', `${m.name}'s passphrase no longer works.`);
        renderHousehold();
      } catch (err) {
        toast('critical', "Couldn't revoke", err.message);
      }
    };
  }
  $('#member-form').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('#member-name').value;
    try {
      await api('/api/household/add', { name, passphrase: $('#member-pass').value });
      $('#member-form').reset();
      toast('info', 'Added', `${name} can now unlock with their own passphrase.`);
      renderHousehold();
    } catch (err) {
      toast('critical', "Couldn't add them", err.message);
    }
  };
}

// ================================================== currency
// A foreign charge was being added up as though it were dollars. Now each one
// converts at the rate that applied on its own date, and anything without a
// rate is listed rather than quietly mis-totalled.

export async function renderCurrency() {
  const panel = $('#currency-panel');
  let c;
  try {
    c = await api('/api/currency');
  } catch {
    return;
  }

  const missing = c.coverage.filter((x) => !x.haveRate);
  // All in one currency, there is nothing here to do: the section said so
  // at length to everyone. It shows once something needs converting.
  $('#currency-head').hidden = panel.hidden = !c.coverage.length;
  $('#currency-said').textContent = missing.length ? 'needs a rate' : '';
  if (missing.length) $('#currency-head').open = true;
  panel.innerHTML = `
    ${c.coverage.length ? `
      <div class="rows">${c.coverage.map((x) => `
        <div class="row">
          <div>
            <div class="name">${esc(x.currency)} → ${esc(c.display)}</div>
            <div class="meta">${x.count.toLocaleString()} transaction${x.count === 1 ? '' : 's'}${
              x.haveRate ? ` · latest rate ${x.rate}` : ' · no rate, so these are left out of totals'}</div>
          </div>
          <form data-rate-for="${esc(x.currency)}" style="display:flex;gap:6px;align-items:center">
            <input type="number" step="0.0001" min="0" placeholder="rate" value="${x.rate ?? ''}" style="width:100px" aria-label="Rate for ${esc(x.currency)}">
            <input type="date" value="${esc(data?.asOf || '')}" style="width:140px" aria-label="Date this rate applied">
            <button class="btn tiny" type="submit">Set</button>
          </form>
        </div>`).join('')}</div>`
      : `<div class="note">Everything is already in ${esc(c.display)}. Nothing to convert.</div>`}
    ${missing.length ? `
      <button class="btn" id="fetch-rates" style="margin-top:12px">Fetch today's rates</button>
      <p style="font-size:12.5px;color:var(--muted);margin:8px 0 0">
        This is the one thing in the app that reaches the internet on its own, and
        only when you press it: a public ECB feed at frankfurter.app, which is sent
        the currency codes and nothing else — no amounts, no accounts.
      </p>` : ''}
    <p style="font-size:12.5px;color:var(--faint);margin:10px 0 0">
      A rate is stored per day, and a transaction converts at the rate on or
      before its own date — so last year's holiday keeps last year's rate.
    </p>`;

  for (const form of panel.querySelectorAll('[data-rate-for]')) {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const [rateEl, dateEl] = form.querySelectorAll('input');
      try {
        apply(await api('/api/currency/rate', {
          from: form.dataset.rateFor, to: c.display,
          rate: Number(rateEl.value), date: dateEl.value,
        }));
        toast('info', 'Rate saved', `${form.dataset.rateFor} converts at ${rateEl.value} from ${dateEl.value}.`);
        renderCurrency();
      } catch (err) {
        toast('critical', "Couldn't save that rate", err.message);
      }
    };
  }
  const fetchBtn = $('#fetch-rates');
  if (fetchBtn) fetchBtn.onclick = async () => {
    fetchBtn.disabled = true;
    fetchBtn.textContent = 'Fetching…';
    try {
      const res = await api('/api/currency/fetch', {});
      apply(res);
      toast('info', 'Rates updated', res.fetched ? `Got ${res.currencies.join(', ')}.` : res.message);
      renderCurrency();
    } catch (err) {
      toast('critical', 'No rates', err.message);
      fetchBtn.disabled = false;
      fetchBtn.textContent = "Fetch today's rates";
    }
  };
}
