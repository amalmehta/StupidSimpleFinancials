// OFX / QFX import. The format is SGML-ish with frequently-unclosed tags, so
// this reads it with tolerant regexes rather than pretending it's XML.

import { assignStableIds, round2, setRowId } from '../util.js';
import { categorize } from '../analysis/categorize.js';

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'));
  return m ? m[1].trim() : '';
}

function ofxDate(raw) {
  const m = String(raw).match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

export function parseOFX(text, opts = {}) {
  const blocks = text.match(/<STMTTRN>[\s\S]*?<\/STMTTRN>/gi) || [];
  if (!blocks.length) return { transactions: [], errors: ['No <STMTTRN> transaction blocks found — is this an OFX/QFX file?'], meta: {} };

  const acctId = (text.match(/<ACCTID>([^<\r\n]*)/i) || [])[1]?.trim();
  const accountId = opts.accountId || (acctId ? `ofx-${acctId.slice(-4)}` : 'imported');

  const transactions = [];
  for (const b of blocks) {
    const date = ofxDate(tag(b, 'DTPOSTED'));
    const amount = round2(Number(tag(b, 'TRNAMT')));
    if (!date || !Number.isFinite(amount) || amount === 0) continue;
    const name = tag(b, 'NAME');
    const memo = tag(b, 'MEMO');
    const description = [name, memo && memo !== name ? memo : ''].filter(Boolean).join(' ').trim() || 'UNKNOWN';
    const fitid = tag(b, 'FITID');
    const { category, merchant } = categorize(description, amount);
    const row = {
      id: null,
      accountId,
      date,
      description,
      amount,
      category,
      merchant,
      source: 'ofx',
    };
    // FITID is the bank's own stable identifier — always prefer it.
    if (fitid) setRowId(row, accountId, 'fitid', fitid);
    transactions.push(row);
  }
  transactions.sort((a, b) => (a.date < b.date ? -1 : 1));
  // Rows the bank gave no FITID for fall back to content addressing.
  const withoutFitid = transactions.filter((t) => !t.id);
  assignStableIds(withoutFitid, accountId);
  return {
    transactions,
    errors: [],
    meta: { accountId, parsed: transactions.length, signMode: 'spend_negative', signNote: 'OFX signs spending negative by specification.' },
  };
}

export function detectAndParse(text, opts = {}) {
  if (/<OFX>|<STMTTRN>|OFXHEADER/i.test(text)) return parseOFX(text, opts);
  return null;
}
