'use strict';
// Wraps sql.js (SQLite compiled to WebAssembly, in memory only) in the small API the server code uses:
//   db.prepare(sql).get/all/run(...args | {named}), db.exec(sql)
// The whole database lives in memory for one request; cloud/handle.js persists it to MongoDB afterwards.
const { SCHEMA } = require('../server/schema');
const { loadTables } = require('../server/snapshot');
const deps = require('./deps');

let sqlPromise;
// sql.js finds sql-wasm.wasm next to its own script (netlify.toml ships it with the function)
const loadSqlJs = () => (sqlPromise ||= deps.initSqlJs()());

const norm = (v) => (v === undefined ? null : typeof v === 'bigint' ? Number(v) : v);

function bindings(args) {
  if (args.length === 1 && args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])) {
    // the server passes bare keys for @name parameters; sql.js wants the prefix
    const out = {};
    for (const [k, v] of Object.entries(args[0])) out[/^[@:$]/.test(k) ? k : `@${k}`] = norm(v);
    return out;
  }
  return args.map(norm);
}

class SqlJsDatabase {
  constructor(raw) {
    this.raw = raw;
    this.dirty = false; // set when any statement changed a row
  }

  prepare(sql) {
    const self = this;
    const withStmt = (args, fn) => {
      const st = self.raw.prepare(sql);
      try {
        const b = bindings(args);
        if (!Array.isArray(b) || b.length) st.bind(b);
        return fn(st);
      } finally {
        st.free();
      }
    };
    return {
      get: (...args) => withStmt(args, (st) => (st.step() ? st.getAsObject() : undefined)),
      all: (...args) => withStmt(args, (st) => {
        const rows = [];
        while (st.step()) rows.push(st.getAsObject());
        return rows;
      }),
      run: (...args) => withStmt(args, (st) => {
        st.step();
        const changes = self.raw.getRowsModified();
        if (changes > 0) self.dirty = true;
        const lastInsertRowid = changes > 0 ? self.raw.exec('SELECT last_insert_rowid()')[0].values[0][0] : 0;
        return { changes, lastInsertRowid };
      }),
    };
  }

  exec(sql) { this.raw.exec(sql); }

  close() { this.raw.close(); }
}

/** A fresh in-memory database with the schema created and `tables` (a snapshot) loaded. */
async function hydrate(tables) {
  const SQL = await loadSqlJs();
  const db = new SqlJsDatabase(new SQL.Database());
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  if (tables) loadTables(db, tables);
  db.dirty = false;
  return db;
}

module.exports = { hydrate, SqlJsDatabase };
