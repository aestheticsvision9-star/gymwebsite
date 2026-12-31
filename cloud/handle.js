'use strict';
// The hosted request pipeline:  load snapshot -> in-memory SQLite -> existing app handler -> save if changed.
const { createApp } = require('../server/app');
const { dumpTables } = require('../server/snapshot');
const { runScheduledReminders } = require('../server/messaging');
const { hydrate: defaultHydrate } = require('./sqljs-db');
const { dbLimiter } = require('./limiter');
const { fakeReq, fakeRes } = require('./http');

const MAX_ATTEMPTS = 3;
const json = (status, error) => ({
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  body: Buffer.from(JSON.stringify({ error })),
});

/**
 * Repeats `work` against a freshly loaded database until its changes (if any) are saved without
 * conflicting with a concurrent request. `work(db)` may be re-run, so it must only touch `db`.
 */
async function withDatabase(store, work, { clock = () => new Date(), hydrate = defaultHydrate } = {}) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const { rev, data } = await store.load();
    const db = await hydrate(data);
    try {
      const result = await work(db);
      if (!db.dirty) return { result };
      if (await store.save(rev, dumpTables(db), clock())) return { result };
    } finally {
      db.close();
    }
  }
  return null; // still conflicting after several tries
}

/**
 * @param store      MongoStore / MemoryStore
 * @param request    { method, url, headers, body: Buffer|null, ip }
 * @param opts       { clock, setupKey, hydrate }   setupKey: string | null (see createApp)
 * @returns {Promise<{status: number, headers: object, body: Buffer}>}
 */
async function handleRequest(store, request, { clock = () => new Date(), setupKey, hydrate, secureCookies = true } = {}) {
  const out = await withDatabase(store, async (db) => {
    const app = createApp(db, {
      clock,
      secureCookies,
      setupKey,
      limiter: dbLimiter(db),
    });
    const res = fakeRes();
    await app.handler(fakeReq(request), res);
    return res.done;
  }, { clock, hydrate });
  return out ? out.result : json(503, 'The server is busy. Please try again.');
}

/** Monthly reminder job for the scheduled function. Returns the reminder result, or null when nothing ran. */
async function runReminderJob(store, { clock = () => new Date(), hydrate, dispatcher } = {}) {
  const out = await withDatabase(store, async (db) => {
    const hasOwner = db.prepare('SELECT COUNT(*) AS c FROM users').get().c > 0;
    if (!hasOwner) return null;
    return runScheduledReminders(db, clock(), dispatcher);
  }, { clock, hydrate });
  return out ? out.result : null;
}

module.exports = { handleRequest, runReminderJob, withDatabase };
