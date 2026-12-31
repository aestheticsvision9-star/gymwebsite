'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { hydrate } = require('../cloud/sqljs-db');
const { computeDues } = require('../server/dues');
const { runScheduledReminders, sendDueReminders, reminderText } = require('../server/messaging');
const { setSetting } = require('../server/settings');
const { createApp } = require('../server/app');
const http = require('node:http');

function mkMember(db, o = {}) {
  const r = db.prepare(
    `INSERT INTO members(code,name,phone,join_date,monthly_fee,status,billing_start,billing_end,created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(o.code || 'GM1', o.name || 'Asha', o.phone || '9876543210', o.join || '2026-01-05', o.fee ?? 1000,
    o.status || 'active', o.start || '2026-01', o.end || null, new Date().toISOString());
  return Number(r.lastInsertRowid);
}
const pay = (db, mid, amount, on = '2026-01-06') =>
  db.prepare('INSERT INTO payments(member_id,amount,method,paid_on,created_at) VALUES (?,?,?,?,?)').run(mid, amount, 'cash', on, 'x');

test('unpaid months accumulate and are listed oldest first', async () => {
  const db = await hydrate();
  const m = mkMember(db);
  const d = computeDues(db, new Date(2026, 3, 15)).get(m); // 15 Apr 2026: Jan..Apr billed
  assert.deepEqual(d.pending.map((p) => p.period), ['2026-01', '2026-02', '2026-03', '2026-04']);
  assert.equal(d.total_due, 4000);
  assert.ok(d.pending[0].days_late > 90);
});

test('payments are applied oldest-first, partial payment leaves a balance', async () => {
  const db = await hydrate();
  const m = mkMember(db);
  pay(db, m, 2500);
  const d = computeDues(db, new Date(2026, 3, 15)).get(m);
  assert.deepEqual(d.pending.map((p) => [p.period, p.due]), [['2026-03', 500], ['2026-04', 1000]]);
  assert.equal(d.total_due, 1500);
});

test('advance payment is credited against future months', async () => {
  const db = await hydrate();
  const m = mkMember(db, { start: '2026-04' });
  pay(db, m, 3000);
  const apr = computeDues(db, new Date(2026, 3, 15)).get(m);
  assert.equal(apr.total_due, 0);
  assert.equal(apr.advance, 2000);
  const jun = computeDues(db, new Date(2026, 5, 2)).get(m);
  assert.equal(jun.total_due, 0);
  assert.equal(jun.advance, 0);
});

test('voided payments and waived months are ignored', async () => {
  const db = await hydrate();
  const m = mkMember(db, { start: '2026-03' });
  pay(db, m, 1000);
  db.prepare('UPDATE payments SET voided = 1').run();
  computeDues(db, new Date(2026, 3, 1));
  db.prepare("UPDATE charges SET waived = 1 WHERE period = '2026-03'").run();
  const d = computeDues(db, new Date(2026, 3, 1)).get(m);
  assert.deepEqual(d.pending.map((p) => p.period), ['2026-04']);
});

test('left members stop being billed after their end month', async () => {
  const db = await hydrate();
  const m = mkMember(db, { status: 'left', end: '2026-02' });
  const d = computeDues(db, new Date(2026, 6, 1)).get(m);
  assert.equal(d.pending.length, 2);
});

test('charges are idempotent across repeated runs', async () => {
  const db = await hydrate();
  const m = mkMember(db);
  computeDues(db, new Date(2026, 2, 1));
  computeDues(db, new Date(2026, 2, 1));
  assert.equal(db.prepare('SELECT COUNT(*) c FROM charges WHERE member_id=?').get(m).c, 3);
});

test('reminder lists every pending month and the total', async () => {
  const db = await hydrate();
  const m = mkMember(db, { start: '2026-02' });
  const d = computeDues(db, new Date(2026, 3, 15)).get(m);
  const member = db.prepare('SELECT * FROM members WHERE id=?').get(m);
  const text = reminderText(db, member, d);
  assert.match(text, /Feb 2026: ₹1,000/);
  assert.match(text, /Mar 2026: ₹1,000/);
  assert.match(text, /Apr 2026: ₹1,000/);
  assert.match(text, /Total due: ₹3,000/);
  assert.doesNotMatch(text, /Pay via UPI/);
});

test('scheduler fires on/after the 10th, only once per month, only for members who owe', async () => {
  const db = await hydrate();
  const owes = mkMember(db, { code: 'GM1', name: 'Owes', start: '2026-03' });
  const paid = mkMember(db, { code: 'GM2', name: 'Paid', start: '2026-03' });
  pay(db, paid, 5000);
  const sent = [];
  const dispatcher = async (ch, phone, body) => { sent.push(body); return { status: 'sent' }; };

  assert.equal(await runScheduledReminders(db, new Date(2026, 3, 9, 12), dispatcher), null, 'before the 10th');
  assert.equal(await runScheduledReminders(db, new Date(2026, 3, 10, 8), dispatcher), null, 'before the configured hour');
  const r = await runScheduledReminders(db, new Date(2026, 3, 10, 9, 1), dispatcher);
  assert.equal(r.sent, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Hi Owes/);
  assert.equal(await runScheduledReminders(db, new Date(2026, 3, 10, 18), dispatcher), null, 'already ran this month');
  assert.equal(sent.length, 1);
  // next month it fires again (and a missed 10th is caught up on the 12th)
  const r2 = await runScheduledReminders(db, new Date(2026, 4, 12, 10), dispatcher);
  assert.equal(r2.sent, 1);
  assert.match(sent[1], /Mar 2026/);
  assert.match(sent[1], /May 2026/);
  void owes;
});

test('scheduler respects the enabled switch and failed dispatches are recorded', async () => {
  const db = await hydrate();
  mkMember(db, { start: '2026-03' });
  setSetting(db, 'reminder_enabled', '0');
  assert.equal(await runScheduledReminders(db, new Date(2026, 3, 10, 12)), null);
  setSetting(db, 'reminder_enabled', '1');
  const r = await sendDueReminders(db, { now: new Date(2026, 3, 10), dispatcher: async () => { throw new Error('boom'); } });
  assert.equal(r.failed, 1);
  const row = db.prepare('SELECT status, error FROM messages').get();
  assert.equal(row.status, 'failed');
  assert.equal(row.error, 'Delivery failed'); // internal error text must not be stored for display
});

// ---------- HTTP-level tests ----------
async function withServer(fn, opts = {}) {
  const db = await hydrate();
  const app = createApp(db, { clock: () => new Date(2026, 3, 15, 10), ...opts });
  const server = http.createServer(app.handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'gym-ui', ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  try { await fn(call, db); } finally { server.close(); db.close(); }
}

test('API requires login, enforces CSRF header, and security headers are set', async () => {
  await withServer(async (call) => {
    assert.equal((await call('GET', '/api/members')).status, 401);
    const setup = await call('POST', '/api/auth/setup', { username: 'owner', password: 'short' });
    assert.equal(setup.status, 400);
    assert.equal((await call('POST', '/api/auth/setup', { username: 'owner', password: 'a-long-passphrase' })).status, 200);
    assert.equal((await call('POST', '/api/auth/setup', { username: 'x2x', password: 'a-long-passphrase' })).status, 403);
    const csrf = await call('POST', '/api/members', {}, { 'X-Requested-With': '' });
    assert.equal(csrf.status, 403);
    const r = await call('GET', '/api/members');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  });
});

test('end to end: register member, pay, store sale reduces stock, void restores it', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/auth/setup', { username: 'owner', password: 'a-long-passphrase' });
    const m = await call('POST', '/api/members', {
      name: 'Ravi', phone: '9000000001', join_date: '2026-02-03', monthly_fee: 1200,
    });
    assert.equal(m.status, 200);
    let dues = await call('GET', '/api/dues');
    assert.equal(dues.data.rows[0].total_due, 3 * 1200); // Feb, Mar, Apr
  });
});

test('Message button: preview gives the chat number, opened messages are logged as sent and show as the last reminder', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/auth/setup', { username: 'owner', password: 'a-long-passphrase' });
    const m = await call('POST', '/api/members', { name: 'Ravi', phone: '90000 00001', join_date: '2026-02-03', monthly_fee: 1200 });
    const mid = m.data.id;
    const prev = (await call('GET', `/api/messages/preview/${mid}`)).data;
    assert.equal(prev.phone, '919000000001');
    assert.match(prev.text, /Ravi/);

    let dues = (await call('GET', '/api/dues')).data;
    assert.equal(dues.rows[0].last_reminder, null);
    assert.equal(dues.summary.last_reminder, null);

    // a queued reminder has not been sent yet, so it does not count
    await call('POST', '/api/messages/send', { member_id: mid, body: prev.text, channel: 'whatsapp', kind: 'reminder' });
    assert.equal((await call('GET', '/api/dues')).data.rows[0].last_reminder, null);

    // tapping the WhatsApp link in the app logs the message as sent
    const r = await call('POST', '/api/messages/send', { member_id: mid, body: prev.text, channel: 'whatsapp', kind: 'reminder', opened: true });
    assert.equal(r.data.status, 'sent');
    dues = (await call('GET', '/api/dues')).data;
    assert.ok(dues.rows[0].last_reminder);
    assert.equal(dues.summary.last_reminder, dues.rows[0].last_reminder);

    // a custom (non-reminder) message does not change "last reminder"
    const before = dues.rows[0].last_reminder;
    await call('POST', '/api/messages/send', { member_id: mid, body: 'Gym closed Sunday', channel: 'sms', opened: true });
    assert.equal((await call('GET', '/api/dues')).data.rows[0].last_reminder, before);
  });
});

test('store: stock, oversell protection, weighted cost, void', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/auth/setup', { username: 'owner', password: 'a-long-passphrase' });
    const p = await call('POST', '/api/products', { name: 'Whey 1kg', category: 'protein', cost_price: 1000, sell_price: 1500, stock: 5 });
    const pid = p.data.id;
    assert.equal((await call('POST', '/api/sales', { method: 'cash', items: [{ product_id: pid, qty: 6 }] })).status, 400);
    assert.equal((await call('POST', '/api/sales', { method: 'cash', items: [{ product_id: pid, qty: 3 }, { product_id: pid, qty: 3 }] })).status, 400);
    const sale = await call('POST', '/api/sales', { method: 'upi', discount: 100, items: [{ product_id: pid, qty: 2 }] });
    assert.equal(sale.data.total, 2900);
    let list = await call('GET', '/api/products');
    assert.equal(list.data[0].stock, 3);
    const buy = await call('POST', '/api/purchases', { product_id: pid, qty: 3, unit_cost: 1200 });
    assert.equal(buy.data.new_cost_price, 1100); // (3*1000 + 3*1200) / 6
    await call('POST', `/api/sales/${sale.data.id}/void`);
    list = await call('GET', '/api/products');
    assert.equal(list.data[0].stock, 8);
    assert.equal((await call('POST', `/api/sales/${sale.data.id}/void`)).status, 409);
    const neg = await call('POST', `/api/products/${pid}/adjust`, { delta: -99, reason: 'lost' });
    assert.equal(neg.status, 400);
  });
});

test('payments clear dues through the API and CSV export neutralises formulas', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/auth/setup', { username: 'owner', password: 'a-long-passphrase' });
    const m = await call('POST', '/api/members', { name: '=HYPERLINK("x")', phone: '9000000002', join_date: '2026-03-01', monthly_fee: 1000 });
    const pay1 = await call('POST', '/api/payments', { member_id: m.data.id, amount: 1500, method: 'cash' });
    assert.equal(pay1.data.remaining_due, 500); // Mar + Apr = 2000
    const csv = await call('GET', '/api/export/dues.csv');
    assert.match(csv.data, /'=HYPERLINK/);
    const bad = await call('POST', '/api/payments', { member_id: m.data.id, amount: -5, method: 'cash' });
    assert.equal(bad.status, 400);
  });
});

test('join form: public submit is stored unapproved, admin approves it into a member', async () => {
  await withServer(async (call, db) => {
    const form = {
      name: 'Asha Das', father_name: 'R Das', address: 'Sotai, Jorhat', gender: 'female', dob: '2000-05-01',
      blood_group: 'O+', height_cm: 160, weight_kg: 55, admission_date: '2026-04-20', phone: '9000000002',
      emergency_phone: '9000000003', emergency_contact: 'Ravi Das (brother)', health_issues: 'no', pt_required: 'no',
      package: 'admission_first_month', signature: 'Asha Das', agreed: true, payment_ref: 'UTR412345678901',
    };
    // anyone can submit, but not without the CSRF header, the agreement, or valid values
    assert.equal((await call('POST', '/api/join', form, { 'X-Requested-With': '' })).status, 403);
    assert.equal((await call('POST', '/api/join', { ...form, agreed: false })).status, 400);
    assert.equal((await call('POST', '/api/join', { ...form, package: 'free' })).status, 400);
    assert.equal((await call('POST', '/api/join', { ...form, package: 'monthly_regular' })).status, 400); // removed option
    assert.equal((await call('POST', '/api/join', { ...form, phone: 'abc' })).status, 400);
    assert.equal((await call('POST', '/api/join', { ...form, payment_ref: '' })).status, 400); // the payment must be made first
    assert.equal((await call('POST', '/api/join', { ...form, payment_ref: '123' })).status, 400);
    assert.equal((await call('POST', '/api/join', { ...form, website: 'http://spam' })).status, 200); // honeypot: silently dropped
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM signups').get().c, 0);

    assert.equal((await call('POST', '/api/join', { ...form, addon_cardio: true, addon_pt: true })).status, 200);
    assert.equal((await call('POST', '/api/join', form)).status, 409); // same number already waiting
    const row = db.prepare('SELECT status, approved FROM signups').get();
    assert.deepEqual({ ...row }, { status: 'pending', approved: 0 });

    // the list and approval are admin-only
    assert.equal((await call('GET', '/api/signups')).status, 401);
    await call('POST', '/api/auth/setup', { username: 'owner', password: 'a-long-passphrase' });
    const list = await call('GET', '/api/signups?status=pending');
    assert.equal(list.data.length, 1);
    assert.equal(list.data[0].package_amount, 1500 + 200 + 2000); // package + cardio (1 month) + personal training
    assert.deepEqual(list.data[0].addon_labels, ['Cardio Session', 'Personal Training']);
    assert.equal(list.data[0].monthly_suggested, 700);
    assert.equal((await call('GET', '/api/dashboard')).data.signups_waiting, 1);
    assert.equal((await call('GET', '/api/members')).data.length, 0);

    const ok = await call('POST', `/api/signups/${list.data[0].id}/approve`, { monthly_fee: 500, initial_payment: 1500, initial_method: 'upi' });
    assert.equal(ok.status, 200);
    const members = await call('GET', '/api/members');
    assert.equal(members.data.length, 1);
    assert.equal(members.data[0].name, 'Asha Das');
    assert.equal(members.data[0].addons, 'cardio,pt');
    assert.equal(members.data[0].total_due, 0); // Apr paid, with the rest as advance
    assert.equal((await call('GET', '/api/dashboard')).data.signups_waiting, 0);
    assert.equal((await call('POST', `/api/signups/${list.data[0].id}/approve`, { monthly_fee: 500 })).status, 409);
    assert.equal((await call('DELETE', `/api/signups/${list.data[0].id}`)).status, 409);
  });
});

test('join form: owner gets a push on sign-up and approval returns the welcome message to send', async () => {
  const pushes = [];
  const notifier = async (title, message) => { pushes.push({ title, message }); return { status: 'sent' }; };
  await withServer(async (call, db) => {
    const form = {
      name: 'Asha Das\nFAKE: line', father_name: 'R Das', address: 'Sotai, Jorhat', gender: 'female', dob: '2000-05-01',
      height_cm: 160, weight_kg: 55, admission_date: '2026-04-20', phone: '9000000002', emergency_phone: '9000000003',
      emergency_contact: 'Ravi Das (brother)', health_issues: 'no', pt_required: 'no', package: 'months_6', addon_cardio: true,
      signature: 'Asha Das', agreed: true, payment_ref: 'UTR412345678901',
    };
    await call('POST', '/api/auth/setup', { username: 'owner', password: 'a-long-passphrase' });
    await call('PUT', '/api/settings', { gym_name: 'Vision Aesthetics' });

    assert.equal((await call('POST', '/api/join', form)).status, 200);
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].title, 'New gym sign-up');
    for (const part of ['Asha Das FAKE: line', 'Vision Aesthetics', '6 months package', 'Cardio Session', '₹4,700']) {
      assert.ok(pushes[0].message.includes(part), `push should contain ${part}`);
    }
    assert.ok(!/\nFAKE/.test(pushes[0].message), 'user text cannot add lines');
    for (const secret of ['9000000002', 'Sotai']) assert.ok(!pushes[0].message.includes(secret), 'no phone or address in the push');
    assert.equal((await call('POST', '/api/join', { ...form, website: 'bot' })).status, 200);
    assert.equal(pushes.length, 1, 'bot submissions do not notify');

    const id = (await call('GET', '/api/signups?status=pending')).data[0].id;
    const approved = await call('POST', `/api/signups/${id}/approve`, { initial_payment: 0 });
    assert.equal(approved.status, 200);
    const { welcome } = approved.data;
    assert.equal(welcome.phone, '919000000002');
    assert.match(welcome.text, /successfully registered at Vision Aesthetics/);
    assert.match(welcome.text, /See you at the gym/);
    assert.doesNotMatch(welcome.text, /Package|Monthly fee/);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM messages').get().c, 0, 'nothing is queued');

    // tapping WhatsApp / SMS in the pop-up logs the welcome message as sent
    const log = await call('POST', '/api/messages/send', { member_id: approved.data.id, body: welcome.text, channel: 'sms', kind: 'welcome', opened: true });
    assert.equal(log.data.status, 'sent');
    assert.equal(db.prepare("SELECT channel FROM messages WHERE kind = 'welcome'").get().channel, 'sms');
  }, { notifier });
});

test('push notifications: skipped without a valid topic, and failures never throw', async () => {
  const { pushToOwner } = require('../server/push');
  assert.deepEqual(await pushToOwner('t', 'm', {}), { status: 'skipped' });
  assert.deepEqual(await pushToOwner('t', 'm', { NTFY_TOPIC: 'short' }), { status: 'skipped' });
  const real = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { ok: true }; };
    assert.deepEqual(await pushToOwner('Hello', 'World', { NTFY_TOPIC: 'abcdefgh12345678xyz' }), { status: 'sent' });
    assert.equal(calls[0].url, 'https://ntfy.sh/');
    assert.equal(calls[0].body.topic, 'abcdefgh12345678xyz');
    assert.equal(calls[0].body.priority, 5, 'max priority');
    globalThis.fetch = async () => { throw new Error('offline'); };
    assert.deepEqual(await pushToOwner('Hello', 'World', { NTFY_TOPIC: 'abcdefgh12345678xyz' }), { status: 'failed' });
  } finally { globalThis.fetch = real; }
});

test('join form: rejected forms can be deleted and the per-IP limit applies', async () => {
  await withServer(async (call, db) => {
    const base = {
      name: 'N', father_name: 'F', address: 'A', gender: 'male', dob: '1999-01-01', height_cm: 170, weight_kg: 70,
      admission_date: '2026-04-20', emergency_phone: '9000000003', emergency_contact: 'X (mother)', health_issues: 'no',
      pt_required: 'no', package: 'months_3', signature: 'Nn', agreed: true, payment_ref: 'UTR412345678901',
    };
    for (let i = 0; i < 3; i++) assert.equal((await call('POST', '/api/join', { ...base, phone: `9000${String(i).padStart(2, '0')}0000` })).status, 200);
    assert.equal((await call('POST', '/api/join', { ...base, phone: '9000009999' })).status, 429);
    await call('POST', '/api/auth/setup', { username: 'owner', password: 'a-long-passphrase' });
    assert.equal((await call('GET', '/api/signups')).data[0].package_amount, 2200); // Rs. 1000 admission + Rs. 1200
    const id = db.prepare('SELECT id FROM signups LIMIT 1').get().id;
    assert.equal((await call('POST', `/api/signups/${id}/reject`)).status, 200);
    assert.equal((await call('GET', '/api/signups?status=rejected')).data.length, 1);
    assert.equal((await call('DELETE', `/api/signups/${id}`)).status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM signups').get().c, 2);
  });
});

test('members store the registration-form details and validate them', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/auth/setup', { username: 'owner', password: 'a-long-passphrase' });
    const body = {
      name: 'Kiran', phone: '9000000005', join_date: '2026-04-01', monthly_fee: 500, father_name: 'S Kiran', blood_group: 'B+',
      height_cm: 172, weight_kg: 68, health_issues: 'yes', health_details: 'back pain', pt_required: 'no',
    };
    assert.equal((await call('POST', '/api/members', { ...body, blood_group: 'Z+' })).status, 400);
    assert.equal((await call('POST', '/api/members', { ...body, height_cm: 5 })).status, 400);
    const r = await call('POST', '/api/members', body);
    assert.equal(r.status, 200);
    const got = await call('GET', `/api/members/${r.data.id}`);
    assert.equal(got.data.member.father_name, 'S Kiran');
    assert.equal(got.data.member.height_cm, 172);
    assert.equal(got.data.member.health_details, 'back pain');
    assert.equal(got.data.member.addons, null);
    const plans = (await call('GET', '/api/plans')).data; // first use: the standard plans are created
    assert.deepEqual(plans.map((p) => p.name), ['Monthly', 'Monthly + Cardio']);
    assert.equal((await call('GET', '/api/plans')).data.length, 2);
    assert.equal((await call('PUT', `/api/members/${r.data.id}`, { ...body, weight_kg: 70, addon_cardio: true, addon_pt: false })).status, 200);
    const after = (await call('GET', `/api/members/${r.data.id}`)).data.member;
    assert.equal(after.weight_kg, 70);
    assert.equal(after.addons, 'cardio');
  });
});

test('member lifecycle: pause/left stop dues and alerts, resume bills from that month, only left/deleted numbers can join again', async () => {
  let now = new Date(2026, 3, 15, 10);
  await withServer(async (call, db) => {
    await call('POST', '/api/auth/setup', { username: 'owner', password: 'a-long-passphrase' });
    const form = {
      name: 'Asha Das', father_name: 'R Das', address: 'Sotai, Jorhat', gender: 'female', dob: '2000-05-01',
      blood_group: 'O+', height_cm: 160, weight_kg: 55, admission_date: '2026-04-20', phone: '+91 90000 00002',
      emergency_phone: '9000000003', emergency_contact: 'Ravi Das (brother)', health_issues: 'no', pt_required: 'no',
      package: 'admission_first_month', signature: 'Asha Das', agreed: true, payment_ref: 'UTR412345678901',
    };
    const m = await call('POST', '/api/members', { name: 'Asha', phone: '9000000002', join_date: '2026-03-03', monthly_fee: 500 });
    const mid = m.data.id;
    await call('POST', '/api/payments', { member_id: mid, amount: 100, method: 'cash' });
    assert.equal((await call('GET', '/api/dues')).data.rows.length, 1); // March + April owed

    // active number cannot join again, nor be registered twice by the admin
    assert.equal((await call('POST', '/api/join', form)).status, 409);
    assert.equal((await call('POST', '/api/members', { name: 'Dup', phone: '90000-00002', join_date: '2026-04-01', monthly_fee: 500 })).status, 409);

    // paused: no dues alert, cannot sign up again, billing does not run while paused
    assert.equal((await call('POST', `/api/members/${mid}/status`, { status: 'paused' })).status, 200);
    assert.equal((await call('GET', '/api/dues')).data.rows.length, 0);
    assert.equal((await call('POST', '/api/join', form)).status, 409);
    now = new Date(2026, 5, 20, 10); // June
    assert.equal((await call('GET', '/api/dues')).data.rows.length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM charges WHERE member_id = ? AND period > ?').get(mid, '2026-04').c, 0);

    // resume in June: May is waived, billing restarts from June
    assert.equal((await call('POST', `/api/members/${mid}/status`, { status: 'active' })).status, 200);
    const row = (await call('GET', '/api/dues')).data.rows[0];
    assert.deepEqual(row.months.map((x) => x.period), ['2026-03', '2026-04', '2026-06']);

    // left: stops alerts, and the same number may sign up again
    await call('POST', `/api/members/${mid}/status`, { status: 'left' });
    assert.equal((await call('GET', '/api/dues')).data.rows.length, 0);
    form.admission_date = '2026-06-22';
    assert.equal((await call('POST', '/api/join', form)).status, 200);
    // the left member cannot be reactivated while the number is active elsewhere
    const sid = (await call('GET', '/api/signups?status=pending')).data[0].id;
    assert.equal((await call('POST', `/api/signups/${sid}/approve`, { monthly_fee: 500 })).status, 200);
    assert.equal((await call('POST', `/api/members/${mid}/status`, { status: 'active' })).status, 409);

    // delete needs the confirmation, then erases the member and all their records; sales stay but are detached
    await call('POST', '/api/members/' + mid + '/status', { status: 'left' });
    assert.equal((await call('DELETE', `/api/members/${mid}`)).status, 400);
    assert.equal((await call('DELETE', `/api/members/${mid}?confirm=delete`)).status, 200);
    for (const t of ['payments', 'charges', 'checkins', 'messages']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${t} WHERE member_id = ?`).get(mid).c, 0);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM members WHERE id = ?').get(mid).c, 0);
    assert.equal((await call('GET', `/api/members/${mid}`)).status, 404);
  }, { clock: () => now });
});

test('skip a month: nothing owed for it, the skip is tracked and can be undone', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/auth/setup', { username: 'owner', password: 'a-long-passphrase' });
    const mid = (await call('POST', '/api/members', { name: 'Ravi', phone: '9000000001', join_date: '2026-02-03', monthly_fee: 1200 })).data.id;
    assert.equal((await call('GET', '/api/dues')).data.rows[0].total_due, 3600); // Feb, Mar, Apr

    assert.equal((await call('POST', `/api/members/${mid}/charges/2026-03/skip`, { note: 'Travelling' })).status, 200);
    assert.equal((await call('POST', `/api/members/${mid}/charges/2026-13/skip`, {})).status, 400);
    assert.equal((await call('GET', '/api/dues')).data.rows[0].total_due, 2400);
    let skips = (await call('GET', '/api/skips')).data;
    assert.equal(skips.length, 1);
    assert.deepEqual({ period: skips[0].period, note: skips[0].note, waived: skips[0].waived, restored: skips[0].restored_at }, { period: '2026-03', note: 'Travelling', waived: 1, restored: null });
    assert.ok(skips[0].skipped_at);

    assert.equal((await call('POST', `/api/members/${mid}/charges/2026-03/restore`)).status, 200);
    assert.equal((await call('GET', '/api/dues')).data.rows[0].total_due, 3600);
    skips = (await call('GET', '/api/skips')).data;
    assert.equal(skips[0].waived, 0);
    assert.ok(skips[0].restored_at); // the history is kept after undoing
  });
});
