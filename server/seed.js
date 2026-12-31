'use strict';
// Demo data in MongoDB so you can explore the app straight away:  npm run seed
// Creates owner "owner" with a random password printed once (never a fixed default).
const crypto = require('node:crypto');
const runtime = require('../cloud/runtime');
const { hydrate } = require('../cloud/sqljs-db');
const { dumpTables } = require('./snapshot');
const auth = require('./auth');
const { setSetting } = require('./settings');
const { dateStr, addMonths, periodOf } = require('./util');

async function main() {
  const { store } = runtime.get();
  const { rev, data } = await store.load();
  const db = await hydrate(data);
  if (db.prepare('SELECT COUNT(*) AS c FROM users').get().c > 0) {
    console.log('The database already has data, so nothing was added. Use a different MONGODB_DB to seed a fresh one.');
    return;
  }
  const password = seed(db);
  if (!(await store.save(rev, dumpTables(db), new Date()))) throw new Error('The data changed while seeding. Run it again.');
  console.log('Demo data created.');
  console.log('  username: owner');
  console.log(`  password: ${password}`);
  console.log('Start the app with: npm start   (then open http://127.0.0.1:3000)');
}

/** Fills `db` with demo data and returns the owner password. */
function seed(db) {
  const now = new Date();
  const cur = periodOf(now);
  const password = crypto.randomBytes(9).toString('base64url');
  db.prepare('INSERT INTO users(username, pass_hash, created_at) VALUES (?,?,?)')
    .run('owner', auth.hashPassword(password), now.toISOString());
  setSetting(db, 'gym_name', 'Iron Paradise Fitness');
  setSetting(db, 'upi_id', 'ironparadise@upi');

  const plan = db.prepare('INSERT INTO plans(name, monthly_fee, description) VALUES (?,?,?)');
  const planIds = [
    Number(plan.run('Monthly', 1000, 'Gym floor access').lastInsertRowid),
    Number(plan.run('Monthly + Cardio', 1500, 'Gym + cardio zone').lastInsertRowid),
    Number(plan.run('Student', 800, 'With valid ID').lastInsertRowid),
  ];
  const fees = [1000, 1500, 800];

  // [name, phone, monthsAgoJoined, planIdx, monthsPaid ('all' | n), visitedRecently]
  const people = [
    ['Rahul Sharma', '9876500001', 8, 0, 'all', true],
    ['Priya Nair', '9876500002', 6, 1, 'all', true],
    ['Amit Verma', '9876500003', 5, 0, 2, true],
    ['Sneha Kapoor', '9876500004', 4, 2, 1, false],
    ['Vikram Singh', '9876500005', 3, 1, 'all', true],
    ['Neha Gupta', '9876500006', 3, 0, 0, false],
    ['Arjun Reddy', '9876500007', 2, 0, 'all', true],
    ['Kavya Iyer', '9876500008', 1, 2, 'all', true],
    ['Rohan Mehta', '9876500009', 7, 1, 4, true],
    ['Divya Joshi', '9876500010', 0, 0, 0, true],
  ];

  const insM = db.prepare(`INSERT INTO members(name, phone, join_date, plan_id, monthly_fee, status, billing_start, created_at)
    VALUES (?,?,?,?,?,'active',?,?)`);
  const insP = db.prepare('INSERT INTO payments(member_id, amount, method, paid_on, note, created_at) VALUES (?,?,?,?,?,?)');
  const insC = db.prepare('INSERT OR IGNORE INTO checkins(member_id, day, at) VALUES (?,?,?)');
  const methods = ['cash', 'upi', 'upi', 'card'];

  people.forEach(([name, phone, ago, pi, paid, active], i) => {
    const startP = addMonths(cur, -ago);
    const r = insM.run(name, phone, `${startP}-05`, planIds[pi], fees[pi], startP, now.toISOString());
    const id = Number(r.lastInsertRowid);
    db.prepare('UPDATE members SET code = ? WHERE id = ?').run(`GM${String(id).padStart(4, '0')}`, id);
    const months = ago + 1;
    const n = paid === 'all' ? months : Math.min(paid, months);
    for (let k = 0; k < n; k++) {
      insP.run(id, fees[pi], methods[(i + k) % 4], `${addMonths(startP, k)}-${String(6 + ((i + k) % 8)).padStart(2, '0')}`, null, now.toISOString());
    }
    for (let d = 0; d < 30; d++) {
      if (active ? (d + i) % 2 === 0 : d === 25) {
        const day = new Date(now.getTime() - d * 864e5);
        insC.run(id, dateStr(day), day.toISOString());
      }
    }
  });

  const prod = db.prepare(`INSERT INTO products(name, category, sku, unit, cost_price, sell_price, stock, reorder_level, expiry_date)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  const mv = db.prepare('INSERT INTO stock_movements(product_id, delta, reason, ref, created_at) VALUES (?,?,?,?,?)');
  const in8m = dateStr(new Date(now.getFullYear(), now.getMonth() + 8, 1));
  const in1m = dateStr(new Date(now.getTime() + 25 * 864e5));
  const products = [
    ['Whey Protein 2 lb – Chocolate', 'protein', 'WP-2C', '2 lb', 2800, 3600, 12, 4, in8m],
    ['Whey Protein 1 kg – Vanilla', 'protein', 'WP-1V', '1 kg', 1900, 2500, 3, 4, in1m],
    ['Creatine Monohydrate 250 g', 'creatine', 'CR-250', '250 g', 700, 1100, 15, 5, in8m],
    ['Pre-workout 30 servings', 'pre-workout', 'PW-30', '30 srv', 1200, 1800, 6, 3, in8m],
    ['BCAA 300 g', 'bcaa', 'BC-300', '300 g', 800, 1300, 2, 3, in8m],
    ['Mass Gainer 3 kg', 'gainer', 'MG-3', '3 kg', 2200, 3000, 5, 2, in8m],
    ['Shaker Bottle 700 ml', 'accessories', 'SH-700', '', 120, 250, 30, 10, null],
    ['Gym Towel', 'accessories', 'TW-1', '', 90, 200, 18, 6, null],
    ['Lifting Gloves', 'accessories', 'GL-1', '', 250, 500, 8, 4, null],
    ['Gym T-shirt (Dry-fit)', 'apparel', 'TS-1', '', 220, 450, 20, 6, null],
    ['Protein Bar (box of 12)', 'drinks', 'PB-12', '12 pcs', 600, 900, 7, 3, in8m],
  ];
  const pids = products.map((p) => {
    const id = Number(prod.run(...p).lastInsertRowid);
    mv.run(id, p[6], 'opening', null, now.toISOString());
    return id;
  });

  // a few past sales spread over recent months so reports have data
  const insS = db.prepare('INSERT INTO sales(member_id, customer_name, subtotal, discount, total, method, sold_on, created_at) VALUES (?,?,?,0,?,?,?,?)');
  const insI = db.prepare('INSERT INTO sale_items(sale_id, product_id, qty, unit_price, unit_cost) VALUES (?,?,?,?,?)');
  for (let m = 4; m >= 0; m--) {
    for (let k = 0; k < 4; k++) {
      const pi = (m * 3 + k * 2) % products.length;
      const p = products[pi];
      const qty = 1 + (k % 2);
      const day = `${addMonths(cur, -m)}-${String(3 + k * 6).padStart(2, '0')}`;
      if (day > dateStr(now)) continue;
      const total = p[5] * qty;
      const sid = Number(insS.run(null, 'Walk-in', total, total, methods[k % 4], day, now.toISOString()).lastInsertRowid);
      insI.run(sid, pids[pi], qty, p[5], p[4]);
    }
  }
  return password;
}

main().then(() => process.exit(0), (e) => {
  console.error(`Seeding failed: ${e.message}`);
  process.exit(1);
});
