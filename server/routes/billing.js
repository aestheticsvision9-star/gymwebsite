'use strict';
const { HttpError, str, num, date, oneOf, id, dateStr, periodOf, addMonths, monthLabel, round2, toCsv } = require('../util');
const { computeDues, agingBucket } = require('../dues');
const { getSettings } = require('../settings');
const msg = require('../messaging');

const METHODS = ['cash', 'upi', 'card', 'bank'];

module.exports = (router, { db, clock, Raw }) => {
  // ---------- payments ----------
  router.get('/api/payments', ({ query }) => {
    const where = ['1=1'];
    const args = [];
    if (query.member_id) { where.push('p.member_id = ?'); args.push(id(query.member_id)); }
    if (query.from) { where.push('p.paid_on >= ?'); args.push(query.from); }
    if (query.to) { where.push('p.paid_on <= ?'); args.push(query.to); }
    return db.prepare(
      `SELECT p.*, m.name AS member_name, m.code FROM payments p JOIN members m ON m.id = p.member_id
       WHERE ${where.join(' AND ')} ORDER BY p.paid_on DESC, p.id DESC LIMIT 500`).all(...args);
  });

  router.post('/api/payments', ({ body }) => {
    const mid = id(body.member_id, 'Member');
    const m = db.prepare('SELECT id FROM members WHERE id = ?').get(mid);
    if (!m) throw new HttpError(404, 'Member not found');
    const amount = num(body, 'amount', { required: true, min: 0.01, label: 'Amount' });
    const method = oneOf(body, 'method', METHODS, { required: true, label: 'Method' });
    const paid_on = date(body, 'paid_on', { label: 'Date' }) || dateStr(clock());
    const r = db.prepare('INSERT INTO payments(member_id, amount, method, paid_on, note, created_at) VALUES (?,?,?,?,?,?)')
      .run(mid, amount, method, paid_on, str(body, 'note', { max: 200 }), new Date().toISOString());
    const d = computeDues(db, clock()).get(mid);
    return { id: Number(r.lastInsertRowid), remaining_due: d ? d.total_due : 0, advance: d ? d.advance : 0 };
  });

  router.post('/api/payments/:id/void', ({ params }) => {
    const r = db.prepare('UPDATE payments SET voided = 1 WHERE id = ?').run(id(params.id));
    if (!r.changes) throw new HttpError(404, 'Payment not found');
    return { ok: true };
  });

  // ---------- dues overview ----------
  router.get('/api/dues', ({ query }) => {
    const now = clock();
    const dues = computeDues(db, now);
    const members = db.prepare('SELECT id, code, name, phone, status FROM members').all();
    // when each member was last sent a payment reminder (only messages that were really sent / opened count)
    const lastReminder = new Map(db.prepare(
      "SELECT member_id, MAX(COALESCE(sent_at, created_at)) AS t FROM messages WHERE kind = 'reminder' AND status = 'sent' GROUP BY member_id",
    ).all().map((r) => [r.member_id, r.t]));
    const rows = [];
    for (const m of members) {
      const d = dues.get(m.id);
      if (!d || d.total_due <= 0) continue;
      if (query.include_inactive !== '1' && m.status !== 'active') continue;
      rows.push({
        member_id: m.id, code: m.code, name: m.name, phone: m.phone, status: m.status,
        total_due: d.total_due, overdue_total: d.overdue_total, days_late: d.days_late,
        last_reminder: lastReminder.get(m.id) || null,
        bucket: agingBucket(d.days_late),
        months: d.pending.map((p) => ({ period: p.period, label: p.label, due: p.due, days_late: p.days_late })),
      });
    }
    rows.sort((a, b) => b.days_late - a.days_late || b.total_due - a.total_due);
    const summary = {
      total_due: 0, overdue_total: 0, members: rows.length, buckets: { current: 0, '1-30': 0, '31-60': 0, '60+': 0 },
      last_reminder: [...lastReminder.values()].sort().pop() || null,
    };
    for (const r of rows) {
      summary.total_due = round2(summary.total_due + r.total_due);
      summary.overdue_total = round2(summary.overdue_total + r.overdue_total);
      summary.buckets[r.bucket] = round2(summary.buckets[r.bucket] + r.total_due);
    }
    return { rows, summary };
  });

  // month-by-month grid: who paid for which month (last 6 months)
  router.get('/api/dues/matrix', () => {
    const now = clock();
    const dues = computeDues(db, now);
    const cur = periodOf(now);
    const periods = [];
    for (let i = 5; i >= 0; i--) periods.push(addMonths(cur, -i));
    const charges = db.prepare('SELECT member_id, period, waived FROM charges WHERE period >= ?').all(periods[0]);
    const byMember = new Map();
    for (const c of charges) {
      if (!byMember.has(c.member_id)) byMember.set(c.member_id, new Map());
      byMember.get(c.member_id).set(c.period, c.waived ? 'waived' : 'paid');
    }
    const members = db.prepare("SELECT id, code, name FROM members WHERE status = 'active' ORDER BY name COLLATE NOCASE").all();
    return {
      periods: periods.map((p) => ({ period: p, label: monthLabel(p) })),
      rows: members.map((m) => {
        const cells = byMember.get(m.id) || new Map();
        const pending = new Map((dues.get(m.id)?.pending || []).map((p) => [p.period, p]));
        return {
          member_id: m.id, code: m.code, name: m.name,
          cells: periods.map((p) => {
            const pd = pending.get(p);
            if (pd) return { state: pd.paid > 0 ? 'partial' : 'due', due: pd.due, late: pd.days_late > 0 };
            return { state: cells.get(p) || 'none' };
          }),
        };
      }),
    };
  });

  // ---------- messaging ----------
  function chatLink(x) {
    const text = encodeURIComponent(x.body);
    return x.channel === 'sms' ? `sms:+${x.phone}?body=${text}` : `https://wa.me/${x.phone}?text=${text}`;
  }

  router.get('/api/messages', ({ query }) => {
    const where = ['1=1'];
    const args = [];
    if (query.status) { where.push('g.status = ?'); args.push(query.status); }
    return db.prepare(
      `SELECT g.*, m.name AS member_name FROM messages g LEFT JOIN members m ON m.id = g.member_id
       WHERE ${where.join(' AND ')} ORDER BY g.id DESC LIMIT 300`).all(...args)
      .map((x) => ({ ...x, link: g_link(x) }));
  });
  const g_link = (x) => (x.phone && x.status !== 'sent' ? chatLink(x) : null);

  router.post('/api/messages/mark-sent', ({ body }) => {
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 500).map((v) => id(v)) : [id(body.id)];
    const st = db.prepare("UPDATE messages SET status='sent', sent_at=? WHERE id=? AND status IN ('queued','failed')");
    const ts = new Date().toISOString();
    for (const i of ids) st.run(ts, i);
    return { ok: true };
  });

  router.get('/api/messages/preview/:id', ({ params }) => {
    const mid = id(params.id);
    const m = db.prepare('SELECT * FROM members WHERE id = ?').get(mid);
    if (!m) throw new HttpError(404, 'Member not found');
    const phone = msg.normalizePhone(m.phone, getSettings(db).country_code); // digits with country code, for the wa.me / sms: link
    const d = computeDues(db, clock()).get(mid);
    if (!d || d.total_due <= 0) return { text: '', total_due: 0, phone };
    return { text: msg.reminderText(db, m, d), total_due: d.total_due, phone };
  });

  router.post('/api/messages/send', async ({ body }) => {
    const mid = id(body.member_id, 'Member');
    const m = db.prepare('SELECT * FROM members WHERE id = ?').get(mid);
    if (!m) throw new HttpError(404, 'Member not found');
    const text = str(body, 'body', { required: true, max: 1000, label: 'Message' });
    const channel = oneOf(body, 'channel', ['whatsapp', 'sms']);
    const kind = ['reminder', 'welcome'].includes(body.kind) ? body.kind : 'custom';
    // opened: the owner tapped the WhatsApp / SMS link in the app, so log it as sent instead of queueing it
    const dispatcher = body.opened === true ? async () => ({ status: 'sent' }) : undefined;
    return msg.sendMessage(db, m, kind, text, { channel: channel || undefined, dispatcher });
  });

  router.post('/api/messages/remind', async ({ body }) => {
    const ids = Array.isArray(body.member_ids) && body.member_ids.length
      ? body.member_ids.slice(0, 1000).map((v) => id(v, 'Member')) : null;
    return msg.sendDueReminders(db, { memberIds: ids, now: clock() });
  });

  router.post('/api/messages/broadcast', async ({ body }) => {
    const text = str(body, 'body', { required: true, max: 1000, label: 'Message' });
    const audience = oneOf(body, 'audience', ['active', 'pending', 'inactive'], { required: true, label: 'Audience' });
    const dues = computeDues(db, clock());
    const lastVisit = new Map(db.prepare('SELECT member_id, MAX(day) AS d FROM checkins GROUP BY member_id').all().map((r) => [r.member_id, r.d]));
    const s = getSettings(db);
    const cutoff = dateStr(new Date(clock().getTime() - Number(s.inactive_days) * 864e5));
    const targets = db.prepare("SELECT * FROM members WHERE status = 'active'").all().filter((m) => {
      if (audience === 'pending') return (dues.get(m.id)?.total_due || 0) > 0;
      if (audience === 'inactive') return !(lastVisit.get(m.id) >= cutoff);
      return true;
    });
    const out = { sent: 0, queued: 0, failed: 0, total_members: targets.length };
    for (const m of targets) {
      const personal = text.replace(/\{name\}/g, m.name).replace(/\{gym\}/g, s.gym_name);
      out[(await msg.sendMessage(db, m, 'broadcast', personal)).status]++;
    }
    return out;
  });

  // ---------- dashboard ----------
  router.get('/api/dashboard', () => {
    const now = clock();
    const today = dateStr(now);
    const cur = periodOf(now);
    const s = getSettings(db);
    const dues = computeDues(db, now);

    const active = db.prepare("SELECT COUNT(*) AS c FROM members WHERE status='active'").get().c;
    const total = db.prepare('SELECT COUNT(*) AS c FROM members').get().c;
    const newThisMonth = db.prepare('SELECT COUNT(*) AS c FROM members WHERE substr(join_date,1,7) = ?').get(cur).c;
    const activeIds = new Set(db.prepare("SELECT id FROM members WHERE status='active'").all().map((r) => r.id));

    let pendingTotal = 0; let overdueTotal = 0; let pendingMembers = 0; let overdueMembers = 0;
    for (const [mid, d] of dues) {
      if (!activeIds.has(mid) || d.total_due <= 0) continue;
      pendingTotal += d.total_due; overdueTotal += d.overdue_total; pendingMembers++;
      if (d.days_late > 0) overdueMembers++;
    }

    const feeIncome = (p) => db.prepare("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE voided=0 AND substr(paid_on,1,7)=?").get(p).s;
    const storeIncome = (p) => db.prepare("SELECT COALESCE(SUM(total),0) AS s FROM sales WHERE voided=0 AND substr(sold_on,1,7)=?").get(p).s;
    const storeProfit = (p) => db.prepare(
      `SELECT COALESCE(SUM(si.qty*si.unit_price - si.qty*si.unit_cost),0) AS s FROM sale_items si JOIN sales s ON s.id=si.sale_id
       WHERE s.voided=0 AND substr(s.sold_on,1,7)=?`).get(p).s;

    const trend = [];
    for (let i = 5; i >= 0; i--) {
      const p = addMonths(cur, -i);
      trend.push({ period: p, label: monthLabel(p), fees: round2(feeIncome(p)), store: round2(storeIncome(p)) });
    }
    const expectedThisMonth = db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM charges WHERE period=? AND waived=0').get(cur).s;

    const expiring = db.prepare(
      `SELECT name, expiry_date, stock FROM products WHERE active=1 AND stock>0 AND expiry_date IS NOT NULL AND expiry_date <= ?
       ORDER BY expiry_date LIMIT 8`).all(dateStr(new Date(now.getTime() + 45 * 864e5)));
    const lowStock = db.prepare('SELECT id, name, stock, reorder_level FROM products WHERE active=1 AND stock <= reorder_level ORDER BY stock LIMIT 8').all();

    const inactiveCut = dateStr(new Date(now.getTime() - Number(s.inactive_days) * 864e5));
    const lastVisit = new Map(db.prepare('SELECT member_id, MAX(day) AS d FROM checkins GROUP BY member_id').all().map((r) => [r.member_id, r.d]));
    const atRisk = db.prepare("SELECT id, join_date FROM members WHERE status='active'").all()
      .filter((m) => !(lastVisit.get(m.id) >= inactiveCut) && m.join_date < inactiveCut).length;

    const birthdays = db.prepare(
      "SELECT id, name FROM members WHERE status='active' AND dob IS NOT NULL AND substr(dob,6,5) = ?").all(today.slice(5));

    return {
      gym_name: s.gym_name, currency: s.currency, today,
      members: { active, total, new_this_month: newThisMonth, at_risk: atRisk },
      dues: { total: round2(pendingTotal), overdue: round2(overdueTotal), members: pendingMembers, overdue_members: overdueMembers },
      month: {
        label: monthLabel(cur), collected: round2(feeIncome(cur)), expected: round2(expectedThisMonth),
        store_sales: round2(storeIncome(cur)), store_profit: round2(storeProfit(cur)),
      },
      today_stats: {
        checkins: db.prepare('SELECT COUNT(*) AS c FROM checkins WHERE day=?').get(today).c,
        collected: round2(db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE voided=0 AND paid_on=?').get(today).s),
      },
      trend, expiring, low_stock: lowStock, birthdays,
      next_reminder: { enabled: s.reminder_enabled === '1', day: Number(s.reminder_day), last_run: s.reminder_last_run || null },
      messages_waiting: db.prepare("SELECT COUNT(*) AS c FROM messages WHERE status='queued'").get().c,
      signups_waiting: db.prepare("SELECT COUNT(*) AS c FROM signups WHERE status='pending'").get().c,
    };
  });

  // ---------- exports ----------
  const csv = (rows, cols, name) => new Raw(toCsv(rows, cols), 'text/csv; charset=utf-8',
    { 'Content-Disposition': `attachment; filename="${name}-${dateStr(clock())}.csv"` });

  router.get('/api/export/dues.csv', () => {
    const rows = [];
    for (const [mid, d] of computeDues(db, clock())) {
      if (d.total_due <= 0) continue;
      const m = db.prepare('SELECT code, name, phone, status FROM members WHERE id=?').get(mid);
      rows.push({ ...m, months_pending: d.pending.length, months: d.pending.map((p) => p.label).join(' | '), total_due: d.total_due, days_late: d.days_late });
    }
    return csv(rows, ['code', 'name', 'phone', 'status', 'months_pending', 'months', 'total_due', 'days_late'], 'dues');
  });

  router.get('/api/export/payments.csv', () => csv(db.prepare(
    'SELECT p.paid_on, m.code, m.name, p.amount, p.method, p.note, p.voided FROM payments p JOIN members m ON m.id=p.member_id ORDER BY p.paid_on DESC').all(),
  ['paid_on', 'code', 'name', 'amount', 'method', 'note', 'voided'], 'payments'));

  router.get('/api/export/members.csv', () => csv(
    db.prepare('SELECT code, name, phone, email, join_date, monthly_fee, status FROM members ORDER BY name').all(),
    ['code', 'name', 'phone', 'email', 'join_date', 'monthly_fee', 'status'], 'members'));
};
