'use strict';
const { HttpError, str, num, int, date, oneOf, id, dateStr, round2, tx, periodOf, addMonths, monthLabel } = require('../util');

const CATEGORIES = ['protein', 'creatine', 'pre-workout', 'bcaa', 'vitamins', 'gainer', 'accessories', 'apparel', 'drinks', 'other'];
const METHODS = ['cash', 'upi', 'card', 'bank'];

module.exports = (router, { db, clock }) => {
  const nowIso = () => new Date().toISOString();

  function move(productId, delta, reason, ref) {
    db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').run(delta, productId);
    db.prepare('INSERT INTO stock_movements(product_id, delta, reason, ref, created_at) VALUES (?,?,?,?,?)')
      .run(productId, delta, reason, ref || null, nowIso());
  }

  // ---------- products ----------
  router.get('/api/products', ({ query }) => {
    const q = (query.q || '').toLowerCase();
    let rows = db.prepare('SELECT * FROM products ORDER BY active DESC, name COLLATE NOCASE').all();
    if (query.category) rows = rows.filter((p) => p.category === query.category);
    if (q) rows = rows.filter((p) => `${p.name} ${p.sku || ''}`.toLowerCase().includes(q));
    const soon = dateStr(new Date(clock().getTime() + 45 * 864e5));
    const today = dateStr(clock());
    return rows.map((p) => ({
      ...p,
      margin: p.sell_price > 0 ? round2(((p.sell_price - p.cost_price) / p.sell_price) * 100) : 0,
      low: p.stock <= p.reorder_level,
      expiring: Boolean(p.expiry_date && p.stock > 0 && p.expiry_date <= soon),
      expired: Boolean(p.expiry_date && p.stock > 0 && p.expiry_date < today),
    }));
  });

  function productFields(body) {
    return {
      name: str(body, 'name', { required: true, max: 120, label: 'Name' }),
      category: oneOf(body, 'category', CATEGORIES, { required: true, label: 'Category' }),
      sku: str(body, 'sku', { max: 40 }),
      unit: str(body, 'unit', { max: 30 }),
      cost_price: num(body, 'cost_price', { label: 'Cost price' }) ?? 0,
      sell_price: num(body, 'sell_price', { required: true, label: 'Selling price' }),
      reorder_level: int(body, 'reorder_level', { max: 100000, label: 'Reorder level' }) ?? 5,
      expiry_date: date(body, 'expiry_date', { label: 'Expiry date' }),
    };
  }

  router.post('/api/products', ({ body }) => {
    const f = productFields(body);
    const opening = int(body, 'stock', { max: 1e6, label: 'Opening stock' }) ?? 0;
    return tx(db, () => {
      const r = db.prepare(
        'INSERT INTO products(name, category, sku, unit, cost_price, sell_price, stock, reorder_level, expiry_date) VALUES (?,?,?,?,?,?,0,?,?)',
      ).run(f.name, f.category, f.sku, f.unit, f.cost_price, f.sell_price, f.reorder_level, f.expiry_date);
      const pid = Number(r.lastInsertRowid);
      if (opening > 0) move(pid, opening, 'opening', null);
      return { id: pid };
    });
  });

  router.put('/api/products/:id', ({ params, body }) => {
    const pid = id(params.id);
    const f = productFields(body);
    const r = db.prepare(
      'UPDATE products SET name=?, category=?, sku=?, unit=?, cost_price=?, sell_price=?, reorder_level=?, expiry_date=?, active=? WHERE id=?',
    ).run(f.name, f.category, f.sku, f.unit, f.cost_price, f.sell_price, f.reorder_level, f.expiry_date, body.active === false ? 0 : 1, pid);
    if (!r.changes) throw new HttpError(404, 'Product not found');
    return { ok: true };
  });

  // manual correction (damage, theft, count mismatch)
  router.post('/api/products/:id/adjust', ({ params, body }) => {
    const pid = id(params.id);
    const delta = int(body, 'delta', { required: true, min: -1e6, max: 1e6, label: 'Quantity change' });
    const reason = oneOf(body, 'reason', ['damaged', 'expired', 'lost', 'count correction', 'sample'], { required: true, label: 'Reason' });
    return tx(db, () => {
      const p = db.prepare('SELECT stock FROM products WHERE id = ?').get(pid);
      if (!p) throw new HttpError(404, 'Product not found');
      if (p.stock + delta < 0) throw new HttpError(400, 'Stock cannot go below zero');
      move(pid, delta, reason, str(body, 'note', { max: 100 }));
      return { ok: true };
    });
  });

  router.get('/api/products/:id/movements', ({ params }) =>
    db.prepare('SELECT * FROM stock_movements WHERE product_id = ? ORDER BY id DESC LIMIT 100').all(id(params.id)));

  // ---------- purchases (buying stock from suppliers) ----------
  router.get('/api/purchases', () => db.prepare(
    `SELECT pu.*, p.name AS product_name FROM purchases pu JOIN products p ON p.id = pu.product_id
     ORDER BY pu.purchased_on DESC, pu.id DESC LIMIT 300`).all());

  router.post('/api/purchases', ({ body }) => {
    const pid = id(body.product_id, 'Product');
    const qty = int(body, 'qty', { required: true, min: 1, max: 1e6, label: 'Quantity' });
    const unit_cost = num(body, 'unit_cost', { required: true, label: 'Unit cost' });
    const expiry = date(body, 'expiry_date', { label: 'Expiry date' });
    const on = date(body, 'purchased_on', { label: 'Date' }) || dateStr(clock());
    return tx(db, () => {
      const p = db.prepare('SELECT stock, cost_price, expiry_date FROM products WHERE id = ?').get(pid);
      if (!p) throw new HttpError(404, 'Product not found');
      const r = db.prepare('INSERT INTO purchases(product_id, supplier, qty, unit_cost, expiry_date, purchased_on, note) VALUES (?,?,?,?,?,?,?)')
        .run(pid, str(body, 'supplier', { max: 100 }), qty, unit_cost, expiry, on, str(body, 'note', { max: 200 }));
      // weighted-average cost keeps profit figures honest when buy prices change
      const avg = round2(((p.stock * p.cost_price) + (qty * unit_cost)) / (p.stock + qty));
      // keep the earliest expiry among stock on hand so the warning is conservative
      const nextExpiry = expiry && p.stock > 0 && p.expiry_date ? (expiry < p.expiry_date ? expiry : p.expiry_date) : (expiry || p.expiry_date);
      db.prepare('UPDATE products SET cost_price = ?, expiry_date = ? WHERE id = ?').run(avg, nextExpiry, pid);
      move(pid, qty, 'purchase', `purchase #${r.lastInsertRowid}`);
      return { id: Number(r.lastInsertRowid), new_cost_price: avg };
    });
  });

  // ---------- sales ----------
  router.get('/api/sales', ({ query }) => {
    const where = ['1=1'];
    const args = [];
    if (query.from) { where.push('s.sold_on >= ?'); args.push(query.from); }
    if (query.to) { where.push('s.sold_on <= ?'); args.push(query.to); }
    const sales = db.prepare(
      `SELECT s.*, m.name AS member_name FROM sales s LEFT JOIN members m ON m.id = s.member_id
       WHERE ${where.join(' AND ')} ORDER BY s.id DESC LIMIT 300`).all(...args);
    const items = db.prepare(
      'SELECT si.sale_id, si.qty, si.unit_price, p.name FROM sale_items si JOIN products p ON p.id = si.product_id WHERE si.sale_id = ?');
    return sales.map((s) => ({ ...s, items: items.all(s.id) }));
  });

  router.post('/api/sales', ({ body }) => {
    const lines = Array.isArray(body.items) ? body.items : [];
    if (!lines.length) throw new HttpError(400, 'Add at least one item');
    if (lines.length > 100) throw new HttpError(400, 'Too many items');
    const method = oneOf(body, 'method', METHODS, { required: true, label: 'Payment method' });
    const memberId = body.member_id ? id(body.member_id, 'Member') : null;
    if (memberId && !db.prepare('SELECT 1 FROM members WHERE id = ?').get(memberId)) throw new HttpError(400, 'Member not found');
    const sold_on = date(body, 'sold_on', { label: 'Date' }) || dateStr(clock());

    return tx(db, () => {
      let subtotal = 0;
      const wanted = new Map(); // same product on two lines must still fit in stock
      const prepared = lines.map((l) => {
        const pid = id(l?.product_id, 'Product');
        const qty = int(l, 'qty', { required: true, min: 1, max: 100000, label: 'Quantity' });
        const p = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(pid);
        if (!p) throw new HttpError(400, 'Product not available');
        const total = (wanted.get(pid) || 0) + qty;
        wanted.set(pid, total);
        if (p.stock < total) throw new HttpError(400, `Only ${p.stock} in stock for ${p.name}`);
        if (p.expiry_date && p.expiry_date < sold_on) throw new HttpError(400, `${p.name} is past its expiry date. Adjust stock as "expired" first.`);
        const price = num(l, 'unit_price', { label: 'Price' }) ?? p.sell_price; // allow a per-line price override
        subtotal = round2(subtotal + price * qty);
        return { p, qty, price };
      });
      const discount = num(body, 'discount', { label: 'Discount' }) ?? 0;
      if (discount > subtotal) throw new HttpError(400, 'Discount is more than the bill total');
      const total = round2(subtotal - discount);
      const r = db.prepare(
        'INSERT INTO sales(member_id, customer_name, subtotal, discount, total, method, sold_on, created_at) VALUES (?,?,?,?,?,?,?,?)',
      ).run(memberId, str(body, 'customer_name', { max: 100 }), subtotal, discount, total, method, sold_on, nowIso());
      const sid = Number(r.lastInsertRowid);
      for (const { p, qty, price } of prepared) {
        db.prepare('INSERT INTO sale_items(sale_id, product_id, qty, unit_price, unit_cost) VALUES (?,?,?,?,?)').run(sid, p.id, qty, price, p.cost_price);
        move(p.id, -qty, 'sale', `sale #${sid}`);
      }
      return { id: sid, total };
    });
  });

  // void / refund a sale: stock goes back on the shelf
  router.post('/api/sales/:id/void', ({ params }) => {
    const sid = id(params.id);
    return tx(db, () => {
      const s = db.prepare('SELECT voided FROM sales WHERE id = ?').get(sid);
      if (!s) throw new HttpError(404, 'Sale not found');
      if (s.voided) throw new HttpError(409, 'Sale is already voided');
      db.prepare('UPDATE sales SET voided = 1 WHERE id = ?').run(sid);
      for (const i of db.prepare('SELECT product_id, qty FROM sale_items WHERE sale_id = ?').all(sid)) {
        move(i.product_id, i.qty, 'sale voided', `sale #${sid}`);
      }
      return { ok: true };
    });
  });

  // ---------- store report ----------
  router.get('/api/store/report', () => {
    const cur = periodOf(clock());
    const from = addMonths(cur, -5);
    const monthly = [];
    for (let i = 5; i >= 0; i--) {
      const p = addMonths(cur, -i);
      const row = db.prepare(
        `SELECT COALESCE(SUM(si.qty*si.unit_price),0) AS revenue, COALESCE(SUM(si.qty*si.unit_cost),0) AS cost
         FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.voided = 0 AND substr(s.sold_on,1,7) = ?`).get(p);
      const disc = db.prepare('SELECT COALESCE(SUM(discount),0) AS d FROM sales WHERE voided=0 AND substr(sold_on,1,7)=?').get(p).d;
      monthly.push({ period: p, label: monthLabel(p), revenue: round2(row.revenue - disc), profit: round2(row.revenue - disc - row.cost) });
    }
    const top = db.prepare(
      `SELECT p.name, p.category, SUM(si.qty) AS units, SUM(si.qty*si.unit_price) AS revenue, SUM(si.qty*(si.unit_price-si.unit_cost)) AS profit
       FROM sale_items si JOIN sales s ON s.id=si.sale_id JOIN products p ON p.id=si.product_id
       WHERE s.voided=0 AND substr(s.sold_on,1,7) >= ? GROUP BY p.id ORDER BY revenue DESC LIMIT 10`).all(from)
      .map((r) => ({ ...r, revenue: round2(r.revenue), profit: round2(r.profit) }));
    const byCategory = db.prepare(
      `SELECT p.category, SUM(si.qty*si.unit_price) AS revenue FROM sale_items si JOIN sales s ON s.id=si.sale_id JOIN products p ON p.id=si.product_id
       WHERE s.voided=0 AND substr(s.sold_on,1,7) >= ? GROUP BY p.category ORDER BY revenue DESC`).all(from)
      .map((r) => ({ ...r, revenue: round2(r.revenue) }));
    const inv = db.prepare('SELECT COALESCE(SUM(stock*cost_price),0) AS cost, COALESCE(SUM(stock*sell_price),0) AS retail FROM products WHERE active=1').get();
    return { monthly, top, by_category: byCategory, inventory_cost: round2(inv.cost), inventory_retail: round2(inv.retail), categories: CATEGORIES };
  });
};
