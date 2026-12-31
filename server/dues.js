'use strict';
const { periodOf, addMonths, dateStr, daysBetween, pad, round2, monthLabel, tx } = require('./util');
const { getSettings } = require('./settings');

/**
 * Billing model
 *  - One charge row per member per month (period 'YYYY-MM'), created lazily and idempotently.
 *  - Payments are NOT tied to a month; they are applied oldest-charge-first (FIFO) when dues are computed.
 *    That makes partial payments, advance payments and late catch-up payments all work naturally.
 */

function ensureCharges(db, now = new Date()) {
  const current = periodOf(now);
  const members = db.prepare('SELECT id, status, billing_start, billing_end, monthly_fee FROM members').all();
  const maxRows = db.prepare('SELECT member_id, MAX(period) AS p FROM charges GROUP BY member_id').all();
  const maxBy = new Map(maxRows.map((r) => [r.member_id, r.p]));
  const ins = db.prepare('INSERT OR IGNORE INTO charges(member_id, period, amount) VALUES (?,?,?)');
  tx(db, () => {
    for (const m of members) {
      const last = m.billing_end && m.billing_end < current ? m.billing_end : current;
      let p = maxBy.has(m.id) ? addMonths(maxBy.get(m.id), 1) : m.billing_start;
      if (p < m.billing_start) p = m.billing_start;
      for (; p <= last; p = addMonths(p, 1)) ins.run(m.id, p, m.monthly_fee);
    }
  });
}

function dueDateOf(period, dueDay) {
  return `${period}-${pad(dueDay)}`;
}

/** Returns a Map(member_id -> dues summary) for every member that has any charges. */
function computeDues(db, now = new Date()) {
  ensureCharges(db, now);
  const today = dateStr(now);
  const dueDay = Math.min(28, Math.max(1, Number(getSettings(db).due_day) || 1));
  const paid = new Map(
    db.prepare('SELECT member_id, SUM(amount) AS s FROM payments WHERE voided = 0 GROUP BY member_id')
      .all().map((r) => [r.member_id, r.s]),
  );
  const charges = db.prepare(
    'SELECT member_id, period, amount, waived FROM charges ORDER BY member_id, period',
  ).all();

  const out = new Map();
  for (const c of charges) {
    let d = out.get(c.member_id);
    if (!d) {
      d = { member_id: c.member_id, credit: paid.get(c.member_id) || 0, pending: [], total_due: 0, billed: 0 };
      out.set(c.member_id, d);
    }
    if (c.waived) continue;
    d.billed += c.amount;
    const applied = Math.min(d.credit, c.amount);
    d.credit = round2(d.credit - applied);
    const due = round2(c.amount - applied);
    if (due > 0) {
      const due_date = dueDateOf(c.period, dueDay);
      d.pending.push({
        period: c.period,
        label: monthLabel(c.period),
        amount: c.amount,
        paid: round2(applied),
        due,
        due_date,
        days_late: Math.max(0, daysBetween(due_date, today)),
      });
      d.total_due = round2(d.total_due + due);
    }
  }
  for (const d of out.values()) {
    d.advance = d.credit; // money paid beyond everything billed so far
    d.days_late = d.pending.length ? Math.max(...d.pending.map((x) => x.days_late)) : 0;
    d.overdue_total = round2(d.pending.filter((x) => x.days_late > 0).reduce((s, x) => s + x.due, 0));
    d.oldest_period = d.pending[0]?.period || null;
    d.billed = round2(d.billed);
  }
  return out;
}

function emptyDues(memberId) {
  return { member_id: memberId, credit: 0, advance: 0, pending: [], total_due: 0, overdue_total: 0, days_late: 0, oldest_period: null, billed: 0 };
}

function agingBucket(days) {
  if (days <= 0) return 'current';
  if (days <= 30) return '1-30';
  if (days <= 60) return '31-60';
  return '60+';
}

module.exports = { ensureCharges, computeDues, emptyDues, agingBucket, dueDateOf };
