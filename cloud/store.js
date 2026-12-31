'use strict';
// Persistence for the hosted version. The whole database is one JSON snapshot document in MongoDB:
//   state   : { _id: 'main', rev, saved_at, data: { table: [rows] } }   (what the app loads on every request)
//   history : { _id: 'YYYY-MM-DD', saved_at, data }                      (latest snapshot of each day, kept ~35 days)
// Writes are optimistic: a save only succeeds if `rev` is still what the request loaded, otherwise the
// caller reloads and re-runs the request, so two simultaneous requests can never overwrite each other.

const deps = require('./deps');

const HISTORY_DAYS = 35;
const DUPLICATE_KEY = 11000;

const dayOf = (d) => d.toISOString().slice(0, 10);

class MongoStore {
  /** @param {{uri: string, dbName?: string, clientFactory?: Function}} opts */
  constructor({ uri, dbName = 'gym_manager', clientFactory } = {}) {
    if (!uri) throw new Error('MONGODB_URI is not configured');
    this.uri = uri;
    this.dbName = dbName;
    this.clientFactory = clientFactory;
    this.ready = null;
  }

  collections() {
    if (!this.ready) {
      this.ready = (async () => {
        let client;
        if (this.clientFactory) {
          client = await this.clientFactory(this.uri);
        } else {
          const MongoClient = deps.mongoClient(); // only needed when actually hosted
          client = new MongoClient(this.uri, { serverSelectionTimeoutMS: 8000, maxPoolSize: 3 });
          await client.connect();
        }
        const db = client.db(this.dbName);
        const state = db.collection('state');
        const history = db.collection('history');
        try {
          await history.createIndex({ saved_at: 1 }, { expireAfterSeconds: HISTORY_DAYS * 86400 });
        } catch (e) {
          console.error(JSON.stringify({ level: 'warn', msg: 'could not create history TTL index', error: e.message }));
        }
        return { state, history };
      })().catch((e) => { this.ready = null; throw e; });
    }
    return this.ready;
  }

  /** @returns {Promise<{rev: number, data: object|null}>} rev 0 means nothing has been saved yet */
  async load() {
    const { state } = await this.collections();
    const doc = await state.findOne({ _id: 'main' });
    return doc ? { rev: doc.rev, data: doc.data } : { rev: 0, data: null };
  }

  /** @returns {Promise<boolean>} false when someone else saved first (caller should reload and retry) */
  async save(expectedRev, data, now = new Date()) {
    const { state, history } = await this.collections();
    if (expectedRev === 0) {
      try {
        await state.insertOne({ _id: 'main', rev: 1, saved_at: now, data });
      } catch (e) {
        if (e && e.code === DUPLICATE_KEY) return false;
        throw e;
      }
    } else {
      const r = await state.updateOne(
        { _id: 'main', rev: expectedRev },
        { $set: { rev: expectedRev + 1, saved_at: now, data } },
      );
      if (!r.matchedCount) return false;
    }
    try {
      await history.updateOne({ _id: dayOf(now) }, { $set: { saved_at: now, data } }, { upsert: true });
    } catch (e) {
      // the main save already succeeded; a missing daily copy must not fail the request
      console.error(JSON.stringify({ level: 'warn', msg: 'could not write daily snapshot', error: e.message }));
    }
    return true;
  }
}

/** Same interface, kept in memory: used by tests and for trying the hosted pipeline locally. */
class MemoryStore {
  constructor() {
    this.doc = null;
    this.history = new Map();
  }

  async load() {
    return this.doc ? { rev: this.doc.rev, data: JSON.parse(JSON.stringify(this.doc.data)) } : { rev: 0, data: null };
  }

  async save(expectedRev, data, now = new Date()) {
    const current = this.doc ? this.doc.rev : 0;
    if (current !== expectedRev) return false;
    this.doc = { rev: current + 1, data: JSON.parse(JSON.stringify(data)) };
    this.history.set(dayOf(now), this.doc.data);
    return true;
  }
}

module.exports = { MongoStore, MemoryStore, HISTORY_DAYS };
