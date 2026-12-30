// Reports, worked out when the Reports screen is opened so the Overview
// stays quick.

import {
  buildCashFlow, buildComparison, buildMerchantTrends, buildWeekdayPattern, buildYearReview, defaultReviewYear, reportsThrough,
} from '../analysis/insights.js';
import { buildDashboard } from '../dashboard.js';
import { monthKey, today } from '../util.js';
import { store } from '../context.js';

export default {
  'GET /api/reports/cashflow': async (_req, url) => {
    const months = Math.min(60, Math.max(1, Number(url.searchParams.get('months') || 12)));
    const through = reportsThrough(store.transactions);
    // Said on the page when it isn't today: this month's first week is left for later.
    return { ...buildCashFlow(store.transactions, months, through), through: through === today() ? null : through };
  },

  'GET /api/reports/comparison': async (_req, url) =>
    buildComparison(store.transactions, url.searchParams.get('month') || monthKey(today())),

  'GET /api/reports/merchants': async (_req, url) => {
    const months = Math.min(60, Math.max(1, Number(url.searchParams.get('months') || 6)));
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 50)));
    return { months, merchants: buildMerchantTrends(store.transactions, months, reportsThrough(store.transactions)).slice(0, limit) };
  },

  'GET /api/reports/weekday': async (_req, url) =>
    buildWeekdayPattern(store.transactions, Math.min(24, Math.max(1, Number(url.searchParams.get('months') || 6))), reportsThrough(store.transactions), {
      largeAt: buildDashboard(store).report.largePurchaseThreshold,
    }),

  'GET /api/reports/year': async (_req, url) =>
    buildYearReview(store.transactions, Number(url.searchParams.get('year')) || defaultReviewYear(store.transactions, buildDashboard(store).asOf), buildDashboard(store).asOf),
};
