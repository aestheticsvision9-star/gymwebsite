'use strict';
// Database <-> plain JSON, using only prepare()/exec() so it works with the sql.js adapter.

// never leave the server: password hashes, sessions, login throttling
const PRIVATE_TABLES = new Set(['users', 'sessions', 'login_attempts']);

const tableNames = (db) => db.prepare(
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
).all().map((r) => r.name);

/** { tableName: [row, ...] } for every table (or only the exportable ones). */
function dumpTables(db, { includePrivate = true } = {}) {
  const out = {};
  for (const t of tableNames(db)) {
    if (!includePrivate && PRIVATE_TABLES.has(t)) continue;
    out[t] = db.prepare(`SELECT * FROM "${t}"`).all().map((r) => ({ ...r }));
  }
  return out;
}

/** Inserts rows into already-created, empty tables. Unknown tables and columns are ignored. */
function loadTables(db, tables) {
  const known = new Set(tableNames(db));
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    for (const [t, rows] of Object.entries(tables || {})) {
      if (!known.has(t) || !Array.isArray(rows)) continue;
      const cols = new Set(db.prepare(`PRAGMA table_info("${t}")`).all().map((c) => c.name));
      for (const row of rows) {
        const keys = Object.keys(row).filter((k) => cols.has(k));
        if (!keys.length) continue;
        db.prepare(`INSERT INTO "${t}"(${keys.map((k) => `"${k}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
          .run(...keys.map((k) => row[k]));
      }
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

module.exports = { dumpTables, loadTables, tableNames, PRIVATE_TABLES };
