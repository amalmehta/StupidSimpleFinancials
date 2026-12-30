// A small line drawing for each category, so a list can be scanned without reading it.
// One quiet tile for all of them: colour on this page means something, and "Groceries" isn't a warning.

const PATHS = {
  Income: '<path d="M10 3.5v8M6.8 8.4l3.2 3.2 3.2-3.2M4 13.5v2.7h12v-2.7"/>',
  Housing: '<path d="M3.5 9.2 10 3.8l6.5 5.4v6.3a1 1 0 0 1-1 1h-3.2v-4.3H7.7v4.3H4.5a1 1 0 0 1-1-1z"/>',
  Utilities: '<path d="M11.2 3 5.2 11.2h4.2L8.7 17l6.1-8.3h-4.3z"/>',
  Groceries: '<path d="M3.5 8.5h13l-1.4 7.6H4.9zM6.6 8.5 8.8 4M13.4 8.5 11.2 4"/>',
  Insurance: '<path d="M10 3.2 4.6 5.1v4.5c0 3.4 2.2 5.8 5.4 7.2 3.2-1.4 5.4-3.8 5.4-7.2V5.1z"/>',
  Health: '<path d="M10 16.3S3.6 12.5 3.6 8.1A3.3 3.3 0 0 1 10 6.7a3.3 3.3 0 0 1 6.4 1.4c0 4.4-6.4 8.2-6.4 8.2z"/>',
  Transport: '<path d="M4 14V7.6c0-2 2-3.1 6-3.1s6 1.1 6 3.1V14zM4 10.4h12M6.7 14v1.9M13.3 14v1.9"/>',
  Fuel: '<path d="M4.6 16.4V4.5h6.8v11.9M3.5 16.4h9M6.6 7.4h2.8M11.4 9.6h1.7a1 1 0 0 1 1 1v2.9a1.1 1.1 0 0 0 2.2 0V8.2l-2-2.2"/>',
  Debt: '<rect x="3" y="5" width="14" height="10" rx="2"/><path d="M3 8.6h14M6 12.2h2.6"/>',
  'Card bills': '<rect x="3" y="4" width="14" height="9" rx="2"/><path d="M3 7.2h14M6 16.4h8"/>',
  Childcare: '<circle cx="10" cy="10" r="6.5"/><path d="M7.4 11.6c.6 1.2 1.4 1.8 2.6 1.8s2-.6 2.6-1.8M8 8.2v.1M12 8.2v.1"/>',
  Taxes: '<path d="M3.4 8.2 10 4l6.6 4.2zM5.4 8.2v5.6M8.5 8.2v5.6M11.5 8.2v5.6M14.6 8.2v5.6M3.4 16h13.2"/>',
  Fees: '<path d="M5 3.7v12.8l1.7-1.2 1.6 1.2 1.7-1.2 1.7 1.2 1.6-1.2 1.7 1.2V3.7zM7.7 7.4h4.6M7.7 10.4h4.6"/>',
  Dining: '<path d="M5 3.6v3.8a2 2 0 0 0 4 0V3.6M7 3.6v12.8M14.4 16.4V3.6c-1.8.8-2.6 2.9-2.6 5.4v2h2.6"/>',
  // Not a category of its own: the habit most people have.
  Coffee: '<path d="M4.5 7.5h9v5a3.5 3.5 0 0 1-3.5 3.5H8a3.5 3.5 0 0 1-3.5-3.5zM13.5 8.6h1a1.9 1.9 0 0 1 0 3.8h-1M7.3 3.6v1.6M10.7 3.6v1.6"/>',
  Shopping: '<path d="M4.8 7.2h10.4l.8 9.2H4zM7.4 7.2V6.1a2.6 2.6 0 0 1 5.2 0v1.1"/>',
  Subscriptions: '<path d="M4.6 9.4a5.5 5.5 0 0 1 10-2.9L16 8M16 4.7V8h-3.3M15.4 10.6a5.5 5.5 0 0 1-10 2.9L4 12M4 15.3V12h3.3"/>',
  Entertainment: '<rect x="3" y="5" width="14" height="10" rx="2"/><path d="M8.7 7.9v4.2l3.4-2.1z"/>',
  Travel: '<rect x="3.6" y="7" width="12.8" height="9" rx="1.8"/><path d="M7.6 7V5.2a1 1 0 0 1 1-1h2.8a1 1 0 0 1 1 1V7M7 7v9M13 7v9"/>',
  Fitness: '<path d="M3.2 8.6v2.8M5.7 6.6v6.8M14.3 6.6v6.8M16.8 8.6v2.8M5.7 10h8.6"/>',
  Pets: '<path d="M10 10c-2.1 0-3.7 2-3.7 3.7 0 1.2.8 1.9 1.9 1.9.8 0 1.2-.3 1.8-.3s1 .3 1.8.3c1.1 0 1.9-.7 1.9-1.9C13.7 12 12.1 10 10 10zM5 8.6v.7M8 5v1M12 5v1M15 8.6v.7"/>',
  Gifts: '<rect x="4.2" y="8.6" width="11.6" height="7.8" rx="1"/><path d="M3.3 8.6h13.4M10 6v10.4M10 6C9 3.5 6 3.7 6.4 5.4 6.7 6.1 8 6 10 6zM10 6c1-2.5 4-2.3 3.6-.6-.3.7-1.6.6-3.6.6z"/>',
  Cash: '<rect x="3" y="6" width="14" height="8" rx="1.5"/><circle cx="10" cy="10" r="1.9"/>',
  Transfer: '<path d="M4 7.4h11.5M12.7 4.6l2.8 2.8-2.8 2.8M16 12.6H4.5M7.3 9.8l-2.8 2.8 2.8 2.8"/>',
  Savings: '<path d="M10 16.4v-6M10 10.6c0-3-2-4.5-5-4.5 0 3 2 4.5 5 4.5zM10 8.6c0-2.7 1.8-4.1 4.8-4.1 0 2.7-1.8 4.1-4.8 4.1z"/>',
  Other: '<path d="M6 10v.1M10 10v.1M14 10v.1" stroke-width="2.2"/>',
};

/** Decoration beside a name that already says it, so assistive tech skips it. */
export function catIcon(category) {
  return `<span class="cat-ico" aria-hidden="true"><svg viewBox="0 0 20 20">${PATHS[category] || PATHS.Other}</svg></span>`;
}

export const ICON_CATEGORIES = Object.keys(PATHS);
