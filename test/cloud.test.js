'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { hydrate } = require('../cloud/sqljs-db');
const { handleRequest, runReminderJob } = require('../cloud/handle');
const { MemoryStore, MongoStore } = require('../cloud/store');
const { reminderIcs, fold } = require('../server/ics');
const { getSettings } = require('../server/settings');

const NOW = new Date(2026, 3, 15, 10); // 15 Apr 2026
const PASS = 'a-long-passphrase';
const KEY = 'setup-key-123456';

/** A browser stand-in: cookie jar + JSON helpers on top of the hosted pipeline. */
function client(store, { clock = () => NOW, setupKey = KEY, ip = '203.0.113.7' } = {}) {
  let cookie = '';
  const call = async (method, url, body, headers = {}) => {
    const r = await handleRequest(store, {
      method,
      url,
      ip,
      headers: { 'x-requested-with': 'gym-ui', 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
      body: body ? Buffer.from(JSON.stringify(body)) : null,
    }, { clock, setupKey });
    if (r.headers['set-cookie']) cookie = String(r.headers['set-cookie']).split(';')[0];
    const text = r.body.toString('utf8');
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data, headers: r.headers };
  };
  return { call, forget: () => { cookie = ''; } };
}

const signedIn = async (store, opts) => {
  const c = client(store, opts);
  const r = await c.call('POST', '/api/auth/setup', { username: 'owner', password: PASS, setup_key: KEY });
  assert.equal(r.status, 200);
  return c;
};

test('sql.js adapter supports the calls the server relies on', async () => {
  const db = await hydrate(null);
  assert.equal(db.dirty, false);
  const ins = db.prepare('INSERT INTO plans(name, monthly_fee) VALUES (?, ?)').run('Basic', 900);
  assert.deepEqual(ins, { changes: 1, lastInsertRowid: 1 });
  assert.equal(db.dirty, true);
  assert.equal(db.prepare('SELECT * FROM plans WHERE id = ?').get(99), undefined);
  assert.equal(db.prepare('SELECT name FROM plans WHERE id = ?').get(1).name, 'Basic');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM plans WHERE id = @m OR id = @m').get({ m: 1 }).c, 1); // bare named keys
  assert.equal(db.prepare('INSERT INTO plans(name, monthly_fee, description) VALUES (?,?,?)').run('X', 1, undefined).changes, 1);
  assert.throws(() => db.prepare('INSERT INTO plans(name, monthly_fee) VALUES (?, ?)').run('Neg', -1), /CHECK constraint/);
  assert.throws(() => db.prepare('INSERT INTO payments(member_id,amount,method,paid_on,created_at) VALUES (?,?,?,?,?)').run(5, 1, 'cash', 'x', 'y'), /FOREIGN KEY/);
  db.close();
});

test('first-run setup needs the setup key; it can be disabled; data survives cold starts', async () => {
  const store = new MemoryStore();
  const c = client(store);
  assert.equal((await c.call('GET', '/api/auth/status')).data.setup_key_required, true);
  assert.equal((await c.call('POST', '/api/auth/setup', { username: 'owner', password: PASS })).status, 400);
  assert.equal((await c.call('POST', '/api/auth/setup', { username: 'owner', password: PASS, setup_key: 'wrong-key-wrong' })).status, 403);
  assert.equal(store.doc, null, 'a rejected setup must not create anything');

  const off = client(store, { setupKey: null });
  assert.equal((await off.call('POST', '/api/auth/setup', { username: 'owner', password: PASS, setup_key: KEY })).status, 503);

  assert.equal((await c.call('POST', '/api/auth/setup', { username: 'owner', password: PASS, setup_key: KEY })).status, 200);
  const rev = store.doc.rev;
  assert.equal((await c.call('GET', '/api/members')).status, 200);
  assert.equal(store.doc.rev, rev, 'a read-only request must not write');

  // every call above already ran on a brand new database
  const m = await c.call('POST', '/api/members', { name: 'Ravi', phone: '9000000001', join_date: '2026-02-03', monthly_fee: 1200 });
  assert.equal(m.status, 200);
  assert.equal(store.doc.rev, rev + 1);
  const dues = await c.call('GET', '/api/dues');
  assert.equal(dues.data.rows[0].total_due, 3 * 1200);
  const pay = await c.call('POST', '/api/payments', { member_id: m.data.id, amount: 1200, method: 'cash' });
  assert.equal(pay.data.remaining_due, 2400);
  assert.equal(store.history.size, 1, 'a daily snapshot is kept');
  assert.equal((await c.call('POST', '/api/auth/setup', { username: 'second', password: PASS, setup_key: KEY })).status, 403);
});

test('login lockout is stored with the data, so it works across requests', async () => {
  const store = new MemoryStore();
  await signedIn(store);
  const attacker = client(store, { ip: '198.51.100.9' });
  for (let i = 0; i < 8; i++) {
    assert.equal((await attacker.call('POST', '/api/auth/login', { username: 'owner', password: 'nope-nope-nope' })).status, 401);
  }
  assert.equal((await attacker.call('POST', '/api/auth/login', { username: 'owner', password: PASS })).status, 429);
  // another address is unaffected
  const owner = client(store, { ip: '192.0.2.50' });
  assert.equal((await owner.call('POST', '/api/auth/login', { username: 'owner', password: PASS })).status, 200);
});

test('a conflicting save is retried; simultaneous requests both persist', async () => {
  const store = new MemoryStore();
  const c = await signedIn(store);
  const realSave = store.save.bind(store);
  let attempts = 0;
  store.save = async (...a) => (attempts++ === 0 ? false : realSave(...a));
  const r = await c.call('POST', '/api/members', { name: 'Asha', phone: '9000000003', join_date: '2026-04-01', monthly_fee: 1000 });
  assert.equal(r.status, 200);
  assert.equal(attempts, 2, 'one rejected save, one successful');
  store.save = realSave;
  assert.equal((await c.call('GET', '/api/members')).data.length, 1, 'created exactly once');

  const results = await Promise.all(['A', 'B', 'C'].map((n, i) =>
    c.call('POST', '/api/members', { name: `M${n}`, phone: `90000001${i}0`, join_date: '2026-04-01', monthly_fee: 500 })));
  assert.deepEqual(results.map((x) => x.status), [200, 200, 200]);
  assert.equal(new Set(results.map((x) => x.data.id)).size, 3);
  assert.equal((await c.call('GET', '/api/members')).data.length, 4);
});

test('gives up with 503 when saves keep conflicting', async () => {
  const store = new MemoryStore();
  const c = await signedIn(store);
  store.save = async () => false;
  const r = await c.call('POST', '/api/members', { name: 'Z', phone: '9000000009', join_date: '2026-04-01', monthly_fee: 1 });
  assert.equal(r.status, 503);
  assert.equal(r.data.error, 'The server is busy. Please try again.');
});

test('monthly reminder job queues messages once per month and only after the owner exists', async () => {
  const store = new MemoryStore();
  assert.equal(await runReminderJob(store, { clock: () => new Date(2026, 3, 10, 9, 5) }), null, 'no owner yet');
  assert.equal(store.doc, null);

  const c = await signedIn(store);
  await c.call('POST', '/api/members', { name: 'Late Larry', phone: '9000000004', join_date: '2026-03-01', monthly_fee: 1000 });
  const run = (d) => runReminderJob(store, { clock: () => d });
  assert.equal(await run(new Date(2026, 3, 9, 12)), null, 'before the 10th');
  assert.equal(await run(new Date(2026, 3, 10, 8)), null, 'before the configured hour');
  const r = await run(new Date(2026, 3, 10, 9, 5));
  assert.equal(r.queued, 1);
  const rev = store.doc.rev;
  assert.equal(await run(new Date(2026, 3, 10, 10)), null, 'already ran this month');
  assert.equal(store.doc.rev, rev);

  const list = (await c.call('GET', '/api/messages?status=queued')).data;
  assert.equal(list.length, 1);
  assert.match(list[0].body, /Late Larry/);
  assert.match(list[0].link, /^https:\/\/wa\.me\/919000000004\?text=/);
  assert.equal((await run(new Date(2026, 4, 10, 9, 30))).queued, 1, 'next month it runs again');
});

test('calendar reminder (.ics) is a monthly recurring event with an alarm', async () => {
  const store = new MemoryStore();
  const c = await signedIn(store);
  const r = await c.call('GET', '/api/calendar/reminder.ics');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /text\/calendar/);
  const ics = r.data;
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /RRULE:FREQ=MONTHLY;BYMONTHDAY=10/);
  assert.match(ics, /BEGIN:VALARM/);
  assert.match(ics, /home.screen/i);
  assert.doesNotMatch(ics, /https?:\/\//, 'no link: it would open Safari, which has separate storage');
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, `line too long: ${line}`);
  assert.ok(Buffer.byteLength(fold('X'.repeat(300)).split('\r\n')[1]) <= 75);
  assert.match(reminderIcs({ ...getSettings(await hydrate(null)), reminder_day: '25', reminder_hour: '18' }, NOW), /BYMONTHDAY=25/);
});

test('backup export requires sign-in and leaves out password hashes and sessions', async () => {
  const store = new MemoryStore();
  const c = await signedIn(store);
  await c.call('POST', '/api/members', { name: 'Ravi', phone: '9000000001', join_date: '2026-02-03', monthly_fee: 1200 });
  const anon = client(store);
  assert.equal((await anon.call('GET', '/api/backup')).status, 401);
  const r = await c.call('GET', '/api/backup');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-disposition'], /gym-backup-2026-04-15\.json/);
  assert.equal(r.data.tables.members[0].name, 'Ravi');
  for (const t of ['users', 'sessions', 'login_attempts']) assert.equal(t in r.data.tables, false);
  assert.doesNotMatch(JSON.stringify(r.data), /scrypt\$/);
});

test('MongoStore: optimistic revisions, first-save race, daily history, TTL index', async () => {
  const docs = { state: new Map(), history: new Map() };
  const calls = { index: [], historyFail: false };
  const collection = (name) => ({
    createIndex: async (k, o) => { calls.index.push([name, k, o]); },
    findOne: async ({ _id }) => docs[name].get(_id) || null,
    insertOne: async (d) => {
      if (docs[name].has(d._id)) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      docs[name].set(d._id, structuredClone(d));
    },
    updateOne: async (f, u, o = {}) => {
      if (name === 'history' && calls.historyFail) throw new Error('history down');
      const cur = docs[name].get(f._id);
      if (cur && f.rev !== undefined && cur.rev !== f.rev) return { matchedCount: 0 };
      if (!cur && !o.upsert) return { matchedCount: 0 };
      docs[name].set(f._id, { ...(cur || { _id: f._id }), ...structuredClone(u.$set) });
      return { matchedCount: cur ? 1 : 0 };
    },
  });
  const store = new MongoStore({
    uri: 'mongodb://example.invalid/x',
    clientFactory: async () => ({ db: () => ({ collection }) }),
  });
  assert.deepEqual(await store.load(), { rev: 0, data: null });
  const day = new Date('2026-04-15T10:00:00Z');
  assert.equal(await store.save(0, { members: [] }, day), true);
  assert.equal(await store.save(0, { members: ['racer'] }, day), false, 'second first-save loses');
  assert.deepEqual(await store.load(), { rev: 1, data: { members: [] } });
  assert.equal(await store.save(1, { members: [1] }, day), true);
  assert.equal(await store.save(1, { members: [2] }, day), false, 'stale revision rejected');
  assert.equal((await store.load()).rev, 2);
  assert.deepEqual(docs.history.get('2026-04-15').data, { members: [1] });
  assert.equal(calls.index.length, 1);
  assert.equal(calls.index[0][2].expireAfterSeconds, 35 * 86400);
  calls.historyFail = true;
  assert.equal(await store.save(2, { members: [3] }, day), true, 'a failed daily copy does not fail the save');
  assert.throws(() => new MongoStore({}), /MONGODB_URI/);
});
