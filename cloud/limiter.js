'use strict';
// Login throttle that lives in the database (serverless functions have no shared memory).
// Per client IP: 8 failures / 15 min. Across all IPs ('*'): 40 failures / 15 min, so rotating IPs cannot
// brute-force the owner password either (the cost is that an attacker can briefly lock the owner out).

const ALL = '*';

function dbLimiter(db, { max = 8, globalMax = 40, windowMs = 15 * 60 * 1000, now = () => Date.now() } = {}) {
  const count = (key, since) => db.prepare('SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ? AND at > ?').get(key, since).c;
  return {
    check(ip) {
      const since = now() - windowMs;
      db.prepare('DELETE FROM login_attempts WHERE at <= ?').run(since);
      return count(String(ip), since) < max && count(ALL, since) < globalMax;
    },
    fail(ip) {
      const t = now();
      const ins = db.prepare('INSERT INTO login_attempts(ip, at) VALUES (?, ?)');
      ins.run(String(ip), t);
      ins.run(ALL, t);
    },
    reset(ip) {
      db.prepare('DELETE FROM login_attempts WHERE ip = ?').run(String(ip));
    },
  };
}

module.exports = { dbLimiter };
