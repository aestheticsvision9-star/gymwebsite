'use strict';
const { HttpError, str, num, date, oneOf, id, dateStr, periodOf, addMonths, tx, daysBetween } = require('../util');
const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Not sure'];
const { computeDues, emptyDues } = require('../dues');
const { parseAddons } = require('../addons');
const { assertCanRegister, tail } = require('../phones');

module.exports = (router, { db, clock }) => {
  // ---------- plans ----------
  router.get('/api/plans', () => {
    // plans are only ever deactivated, never deleted, so an empty table means first use: start with the standard plans
    if (db.prepare('SELECT COUNT(*) AS c FROM plans').get().c === 0) {
      const add = db.prepare('INSERT INTO plans(name, monthly_fee, description) VALUES (?,?,?)');
      add.run('Monthly', 500, 'Gym access');
      add.run('Monthly + Cardio', 700, 'Gym access with the cardio session');
    }
    return db.prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM members m WHERE m.plan_id = p.id AND m.status = 'active') AS active_members
       FROM plans p ORDER BY p.active DESC, p.monthly_fee`).all();
  });

  router.post('/api/plans', ({ body }) => {
    const name = str(body, 'name', { required: true, max: 60 });
    const fee = num(body, 'monthly_fee', { required: true, label: 'Monthly fee' });
    const description = str(body, 'description', { max: 200 });
    const r = db.prepare('INSERT INTO plans(name, monthly_fee, description) VALUES (?,?,?)').run(name, fee, description);
    return { id: Number(r.lastInsertRowid) };
  });

  router.put('/api/plans/:id', ({ params, body }) => {
    const pid = id(params.id);
    const name = str(body, 'name', { required: true, max: 60 });
    const fee = num(body, 'monthly_fee', { required: true, label: 'Monthly fee' });
    const description = str(body, 'description', { max: 200 });
    const active = body.active === false || body.active === 0 ? 0 : 1;
    db.prepare('UPDATE plans SET name=?, monthly_fee=?, description=?, active=? WHERE id=?').run(name, fee, description, active, pid);
    return { ok: true };
  });

  // ---------- members ----------
  function memberFields(body) {
    const status = oneOf(body, 'status', ['active', 'paused', 'left'], { label: 'Status' }) || 'active';
    const plan_id = body.plan_id ? id(body.plan_id, 'Plan') : null;
    if (plan_id && !db.prepare('SELECT 1 FROM plans WHERE id = ?').get(plan_id)) throw new HttpError(400, 'Plan not found');
    const join_date = date(body, 'join_date', { required: true, label: 'Join date' });
    const billing_start = date(body, 'billing_start', { label: 'Billing start' }) || join_date;
    const billing_end = date(body, 'billing_end', { label: 'Billing end' });
    let fee = num(body, 'monthly_fee', { label: 'Monthly fee' });
    if (fee === null && plan_id) fee = db.prepare('SELECT monthly_fee FROM plans WHERE id = ?').get(plan_id).monthly_fee;
    if (fee === null) throw new HttpError(400, 'Monthly fee is required');
    // paused/left stop billing after the given month (default: current month); active members are always billed
    const endPeriod = status === 'active' ? null : (billing_end ? billing_end.slice(0, 7) : periodOf(clock()));
    return {
      name: str(body, 'name', { required: true, max: 100, label: 'Name' }),
      phone: str(body, 'phone', { required: true, min: 7, max: 20, label: 'Phone' }),
      email: str(body, 'email', { max: 120 }),
      gender: oneOf(body, 'gender', ['male', 'female', 'other']),
      dob: date(body, 'dob', { label: 'Date of birth' }),
      address: str(body, 'address', { max: 250 }),
      emergency_name: str(body, 'emergency_name', { max: 100 }),
      emergency_phone: str(body, 'emergency_phone', { max: 20 }),
      father_name: str(body, 'father_name', { max: 100, label: "Father's name" }),
      blood_group: oneOf(body, 'blood_group', BLOOD_GROUPS, { label: 'Blood group' }),
      height_cm: num(body, 'height_cm', { min: 50, max: 260, label: 'Height' }),
      weight_kg: num(body, 'weight_kg', { min: 20, max: 400, label: 'Weight' }),
      health_issues: oneOf(body, 'health_issues', ['yes', 'no'], { label: 'Health issues' }),
      health_details: str(body, 'health_details', { max: 300, label: 'Health details' }),
      pt_required: oneOf(body, 'pt_required', ['yes', 'no'], { label: 'Personal training' }),
      addons: parseAddons(body),
      join_date, plan_id, monthly_fee: fee, status,
      billing_start: billing_start.slice(0, 7),
      billing_end: endPeriod,
      notes: str(body, 'notes', { max: 500 }),
    };
  }

  function listMembers(query) {
    const now = clock();
    const dues = computeDues(db, now);
    const lastVisit = new Map(db.prepare('SELECT member_id, MAX(day) AS d FROM checkins GROUP BY member_id').all().map((r) => [r.member_id, r.d]));
    const today = dateStr(now);
    const q = (query.q || '').toLowerCase();
    let rows = db.prepare('SELECT m.*, p.name AS plan_name FROM members m LEFT JOIN plans p ON p.id = m.plan_id ORDER BY m.name COLLATE NOCASE').all()
      .map((m) => {
        const d = dues.get(m.id) || emptyDues(m.id);
        return {
          ...m,
          total_due: d.total_due, overdue_total: d.overdue_total, months_pending: d.pending.length,
          oldest_pending: d.oldest_period, days_late: d.days_late, advance: d.advance,
          last_visit: lastVisit.get(m.id) || null,
          days_since_visit: lastVisit.has(m.id) ? daysBetween(lastVisit.get(m.id), today) : null,
        };
      });
    if (query.status) rows = rows.filter((m) => m.status === query.status);
    if (query.payment === 'pending') rows = rows.filter((m) => m.total_due > 0);
    if (query.payment === 'overdue') rows = rows.filter((m) => m.days_late > 0);
    if (query.payment === 'clear') rows = rows.filter((m) => m.total_due <= 0);
    if (q) rows = rows.filter((m) => `${m.name} ${m.phone} ${m.code} ${m.email || ''}`.toLowerCase().includes(q));
    return rows;
  }

  router.get('/api/members', ({ query }) => listMembers(query));

  router.post('/api/members', ({ body }) => {
    const f = memberFields(body);
    if (f.status !== 'left') assertCanRegister(db, f.phone);
    const first = num(body, 'initial_payment', { label: 'Initial payment' });
    const method = oneOf(body, 'initial_method', ['cash', 'upi', 'card', 'bank']) || 'cash';
    const newId = tx(db, () => {
      const r = db.prepare(
        `INSERT INTO members(name, phone, email, gender, dob, address, emergency_name, emergency_phone, join_date,
          plan_id, monthly_fee, status, billing_start, billing_end, notes, created_at,
          father_name, blood_group, height_cm, weight_kg, health_issues, health_details, pt_required, addons)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(f.name, f.phone, f.email, f.gender, f.dob, f.address, f.emergency_name, f.emergency_phone, f.join_date,
        f.plan_id, f.monthly_fee, f.status, f.billing_start, f.billing_end, f.notes, new Date().toISOString(),
        f.father_name, f.blood_group, f.height_cm, f.weight_kg, f.health_issues, f.health_details, f.pt_required, f.addons);
      const mid = Number(r.lastInsertRowid);
      db.prepare('UPDATE members SET code = ? WHERE id = ?').run(`GM${String(mid).padStart(4, '0')}`, mid);
      // optional money collected at registration (admission / first month)
      if (first && first > 0) {
        db.prepare('INSERT INTO payments(member_id, amount, method, paid_on, note, created_at) VALUES (?,?,?,?,?,?)')
          .run(mid, first, method, f.join_date, 'Paid at registration', new Date().toISOString());
      }
      return mid;
    });
    return { id: newId };
  });

  router.get('/api/members/:id', ({ params }) => {
    const mid = id(params.id);
    const m = db.prepare('SELECT m.*, p.name AS plan_name FROM members m LEFT JOIN plans p ON p.id = m.plan_id WHERE m.id = ?').get(mid);
    if (!m) throw new HttpError(404, 'Member not found');
    const d = computeDues(db, clock()).get(mid) || emptyDues(mid);
    return {
      member: m,
      dues: d,
      charges: db.prepare('SELECT period, amount, waived, note, skipped_at FROM charges WHERE member_id = ? ORDER BY period DESC').all(mid),
      payments: db.prepare('SELECT * FROM payments WHERE member_id = ? ORDER BY paid_on DESC, id DESC').all(mid),
      messages: db.prepare('SELECT id, kind, channel, status, body, created_at FROM messages WHERE member_id = ? ORDER BY id DESC LIMIT 30').all(mid),
      checkins: db.prepare('SELECT day FROM checkins WHERE member_id = ? ORDER BY day DESC LIMIT 60').all(mid).map((r) => r.day),
      purchases: db.prepare(
        `SELECT s.id, s.sold_on, s.total, GROUP_CONCAT(p.name || ' x' || si.qty, ', ') AS items
         FROM sales s JOIN sale_items si ON si.sale_id = s.id JOIN products p ON p.id = si.product_id
         WHERE s.member_id = ? AND s.voided = 0 GROUP BY s.id ORDER BY s.id DESC LIMIT 20`).all(mid),
    };
  });

  // months that elapsed while billing was stopped are waived rather than back-billed; billing restarts from the current month
  function waiveStoppedMonths(mid, fee) {
    const last = db.prepare('SELECT MAX(period) AS p FROM charges WHERE member_id = ?').get(mid).p;
    const cur = periodOf(clock());
    if (!last) return;
    const ins = db.prepare('INSERT OR IGNORE INTO charges(member_id, period, amount, waived, note) VALUES (?,?,?,1,?)');
    for (let p = addMonths(last, 1); p < cur; p = addMonths(p, 1)) ins.run(mid, p, fee, 'Membership paused');
  }

  router.put('/api/members/:id', ({ params, body }) => {
    const mid = id(params.id);
    const old = db.prepare('SELECT id, status, billing_end FROM members WHERE id = ?').get(mid);
    if (!old) throw new HttpError(404, 'Member not found');
    const f = memberFields(body);
    computeDues(db, clock()); // materialise charges up to now before billing rules change
    // editing a member who is already paused/left must not push the stop date forward
    if (f.status !== 'active' && old.status !== 'active' && old.billing_end) f.billing_end = old.billing_end;
    if (f.status === 'active' && old.status !== 'active') waiveStoppedMonths(mid, f.monthly_fee);
    db.prepare(
      `UPDATE members SET name=?, phone=?, email=?, gender=?, dob=?, address=?, emergency_name=?, emergency_phone=?,
        join_date=?, plan_id=?, monthly_fee=?, status=?, billing_start=?, billing_end=?, notes=?,
        father_name=?, blood_group=?, height_cm=?, weight_kg=?, health_issues=?, health_details=?, pt_required=?, addons=? WHERE id=?`,
    ).run(f.name, f.phone, f.email, f.gender, f.dob, f.address, f.emergency_name, f.emergency_phone,
      f.join_date, f.plan_id, f.monthly_fee, f.status, f.billing_start, f.billing_end, f.notes,
      f.father_name, f.blood_group, f.height_cm, f.weight_kg, f.health_issues, f.health_details, f.pt_required, f.addons, mid);
    // a fee change applies to future months only; past months are changed via the "adjust charge" endpoint
    return { ok: true };
  });

  // Change one month's charge. Waiving a month is a "skip" and is tracked (when it was skipped / restored, and why).
  function updateCharge(mid, period, { amount = null, waived, note }) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new HttpError(400, 'Period is invalid');
    computeDues(db, clock());
    const c = db.prepare('SELECT * FROM charges WHERE member_id = ? AND period = ?').get(mid, period);
    if (!c) throw new HttpError(404, 'Charge not found');
    const nowIso = new Date().toISOString();
    let { skipped_at, restored_at } = c;
    if (waived && !c.waived) { skipped_at = nowIso; restored_at = null; }
    else if (!waived && c.waived && c.skipped_at) restored_at = nowIso;
    db.prepare('UPDATE charges SET amount = COALESCE(?, amount), waived = ?, note = ?, skipped_at = ?, restored_at = ? WHERE id = ?')
      .run(amount, waived ? 1 : 0, note, skipped_at, restored_at, c.id);
    return { ok: true };
  }

  // Discount / waive a specific month
  router.post('/api/members/:id/charges/:period', ({ params, body }) => updateCharge(id(params.id), params.period, {
    amount: num(body, 'amount', { label: 'Amount' }), waived: Boolean(body.waived), note: str(body, 'note', { max: 200 }),
  }));

  // Skip a month's due (nothing is owed for it) / put it back
  router.post('/api/members/:id/charges/:period/skip', ({ params, body }) =>
    updateCharge(id(params.id), params.period, { waived: true, note: str(body, 'note', { max: 200, label: 'Reason' }) }));

  router.post('/api/members/:id/charges/:period/restore', ({ params }) => {
    const mid = id(params.id);
    const c = db.prepare('SELECT note FROM charges WHERE member_id = ? AND period = ?').get(mid, params.period);
    return updateCharge(mid, params.period, { waived: false, note: c ? c.note : null });
  });

  // history of skipped months
  router.get('/api/skips', () => db.prepare(
    `SELECT c.member_id, m.name, m.code, c.period, c.amount, c.note, c.waived, c.skipped_at, c.restored_at
     FROM charges c JOIN members m ON m.id = c.member_id
     WHERE c.skipped_at IS NOT NULL ORDER BY c.skipped_at DESC, c.id DESC LIMIT 300`).all());

  // Quick status change: "left" and "paused" stop billing (and all due alerts); "active" resumes it from the current month.
  router.post('/api/members/:id/status', ({ params, body }) => {
    const mid = id(params.id);
    const status = oneOf(body, 'status', ['active', 'paused', 'left'], { required: true, label: 'Status' });
    const m = db.prepare('SELECT id, status, monthly_fee, billing_end, phone FROM members WHERE id = ?').get(mid);
    if (!m) throw new HttpError(404, 'Member not found');
    computeDues(db, clock()); // materialise charges up to now first
    if (status === 'active' && m.status !== 'active') {
      // the number may have been registered again after this member left
      const other = db.prepare("SELECT id, phone FROM members WHERE id <> ? AND status IN ('active','paused')").all(mid)
        .find((x) => tail(x.phone) === tail(m.phone));
      if (other) throw new HttpError(409, 'This number is already registered to another active member.');
      waiveStoppedMonths(mid, m.monthly_fee);
    }
    const billingEnd = status === 'active' ? null : (m.status !== 'active' && m.billing_end ? m.billing_end : periodOf(clock()));
    db.prepare('UPDATE members SET status = ?, billing_end = ? WHERE id = ?').run(status, billingEnd, mid);
    return { ok: true };
  });

  // Permanent delete: the member and everything that belongs to them (payments, charges, check-ins, messages, sign-up form).
  // Store sales are kept for the stock and profit books but are detached from the member.
  router.delete('/api/members/:id', ({ params, query }) => {
    const mid = id(params.id);
    if (!db.prepare('SELECT 1 FROM members WHERE id = ?').get(mid)) throw new HttpError(404, 'Member not found');
    if (query.confirm !== 'delete') throw new HttpError(400, 'Confirmation is required to delete a member');
    tx(db, () => {
      for (const t of ['charges', 'checkins', 'messages', 'payments', 'signups']) db.prepare(`DELETE FROM ${t} WHERE member_id = ?`).run(mid);
      db.prepare('UPDATE sales SET member_id = NULL WHERE member_id = ?').run(mid);
      db.prepare('DELETE FROM members WHERE id = ?').run(mid);
    });
    return { ok: true };
  });

  // ---------- check-ins ----------
  router.post('/api/checkins', ({ body }) => {
    const mid = id(body.member_id, 'Member');
    const m = db.prepare('SELECT id, name, status FROM members WHERE id = ?').get(mid);
    if (!m) throw new HttpError(404, 'Member not found');
    const now = clock();
    const r = db.prepare('INSERT OR IGNORE INTO checkins(member_id, day, at) VALUES (?,?,?)').run(mid, dateStr(now), now.toISOString());
    const d = computeDues(db, now).get(mid) || emptyDues(mid);
    return {
      already: r.changes === 0, name: m.name, status: m.status,
      total_due: d.total_due, months_pending: d.pending.length, days_late: d.days_late,
    };
  });

  router.get('/api/checkins/today', () => db.prepare(
    `SELECT c.at, m.id AS member_id, m.name, m.code FROM checkins c JOIN members m ON m.id = c.member_id
     WHERE c.day = ? ORDER BY c.at DESC`).all(dateStr(clock())));
};
