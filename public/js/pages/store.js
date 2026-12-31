import {
  h, clear, get, post, put, qs, money, fmtDate, today, cap, badge, field, input, select, formData,
  openModal, guard, toast, confirmBox, debounce, table, empty, stat, barChart,
} from '../ui.js';

const METHODS = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['bank', 'Bank']];

export async function store(root, { refresh }) {
  let tab = 'pos';
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  const holder = h('div', {});
  const pages = { pos, inventory, purchases, sales, report };

  async function show(t) {
    tab = t;
    clear(tabs);
    for (const [id, label] of [['pos', 'Sell'], ['inventory', 'Inventory'], ['purchases', 'Buy stock'], ['sales', 'Sales history'], ['report', 'Profit & reports']]) {
      tabs.append(h('button', { role: 'tab', 'aria-selected': String(id === tab), onclick: () => show(id) }, label));
    }
    clear(holder);
    try { await pages[tab](holder, { reload: () => show(tab), refresh }); } catch (e) { holder.append(h('div', { class: 'callout bad' }, e.message)); }
  }

  root.append(
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Supplement store'),
      h('p', {}, 'Protein, whey, creatine and gym goodies: buy stock, sell to members, track profit.'))),
    tabs, holder);
  await show('pos');
}

// ---------------- POS ----------------
async function pos(root, { reload, refresh }) {
  const [products, members] = await Promise.all([get('/api/products'), get('/api/members?status=active')]);
  const cart = new Map(); // product_id -> { p, qty, price }
  const cats = ['all', ...new Set(products.filter((p) => p.active).map((p) => p.category))];
  let cat = 'all'; let q = '';
  const grid = h('div', { class: 'products' });
  const cartBox = h('div', {});
  const chips = h('div', { class: 'chips' });

  const memberSel = select('member_id', [['', 'Walk-in customer'], ...members.map((m) => [m.id, `${m.name} (${m.code})`])], '');
  const methodSel = select('method', METHODS, 'cash');
  const discount = input('discount', { type: 'number', min: '0', step: '0.01', value: '0' });
  const customer = input('customer_name', { placeholder: 'Optional', maxlength: 100 });
  discount.addEventListener('input', drawCart);

  function drawGrid() {
    clear(grid); clear(chips);
    cats.forEach((c) => chips.append(h('button', { class: 'chip', 'aria-pressed': String(c === cat), onclick: () => { cat = c; drawGrid(); } }, cap(c))));
    const list = products.filter((p) => p.active && (cat === 'all' || p.category === cat) && `${p.name} ${p.sku || ''}`.toLowerCase().includes(q));
    if (!list.length) grid.append(empty('No products. Add some in the Inventory tab.'));
    list.forEach((p) => grid.append(h('button', { class: 'prod', disabled: p.stock <= 0 || p.expired, onclick: () => add(p) },
      h('b', {}, p.name), h('span', { class: 'price' }, money(p.sell_price)),
      h('small', { class: 'muted' }, p.expired ? 'Expired' : p.stock <= 0 ? 'Out of stock' : `${p.stock} in stock`))));
  }

  function add(p) {
    const line = cart.get(p.id) || { p, qty: 0, price: p.sell_price };
    if (line.qty + 1 > p.stock) return toast(`Only ${p.stock} in stock`, 'err');
    line.qty++; cart.set(p.id, line); drawCart();
  }

  const subtotal = () => [...cart.values()].reduce((s, l) => s + l.qty * l.price, 0);

  function drawCart() {
    clear(cartBox);
    if (!cart.size) { cartBox.append(h('p', { class: 'muted' }, 'Tap a product to add it to the bill.')); return; }
    for (const l of cart.values()) {
      const qty = h('input', { type: 'number', min: '1', max: String(l.p.stock), value: l.qty, 'aria-label': `Quantity of ${l.p.name}`, onchange: (e) => {
        const n = Math.floor(Number(e.target.value));
        if (!(n >= 1)) cart.delete(l.p.id);
        else if (n > l.p.stock) { toast(`Only ${l.p.stock} in stock`, 'err'); l.qty = l.p.stock; } else l.qty = n;
        drawCart();
      } });
      cartBox.append(h('div', { class: 'cart-line' },
        h('div', {}, h('b', {}, l.p.name), h('br'), h('small', { class: 'muted' }, money(l.price))), qty,
        h('button', { class: 'icon-btn', 'aria-label': `Remove ${l.p.name}`, onclick: () => { cart.delete(l.p.id); drawCart(); } }, '✕')));
    }
    const st = subtotal();
    const disc = Math.min(Number(discount.value) || 0, st);
    cartBox.append(h('div', {},
      h('div', { class: 'cart-sum' }, h('span', {}, 'Subtotal'), h('b', {}, money(st))),
      disc > 0 ? h('div', { class: 'cart-sum' }, h('span', {}, 'Discount'), h('b', {}, `− ${money(disc)}`)) : null,
      h('div', { class: 'total-row' }, h('span', {}, 'Total'), h('span', {}, money(st - disc)))));
  }

  async function checkout() {
    if (!cart.size) return toast('Add at least one item', 'err');
    const r = await guard(() => post('/api/sales', {
      member_id: memberSel.value || null, customer_name: customer.value, method: methodSel.value, discount: discount.value || 0,
      items: [...cart.values()].map((l) => ({ product_id: l.p.id, qty: l.qty, unit_price: l.price })),
    }));
    if (!r) return;
    toast(`Sale complete · ${money(r.total)}`);
    refresh?.();
    reload();
  }

  root.append(h('div', { class: 'pos' },
    h('div', { class: 'card' },
      h('div', { class: 'filters' },
        h('input', { type: 'search', placeholder: 'Search products…', 'aria-label': 'Search products', oninput: debounce((e) => { q = e.target.value.toLowerCase(); drawGrid(); }, 150) }),
        chips),
      grid),
    h('div', { class: 'card' }, h('h2', {}, 'Current bill'), cartBox,
      h('div', { class: 'form-grid gap-top' },
        h('div', { class: 'full' }, field('Customer', memberSel)),
        field('Walk-in name', customer), field('Discount', discount),
        h('div', { class: 'full' }, field('Payment method', methodSel))),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: checkout }, 'Complete sale')))));
  drawGrid(); drawCart();
}

// ---------------- inventory ----------------
async function inventory(root, { refresh }) {
  const f = { q: '', category: '' };
  const holder = h('div', {});
  const rep = await get('/api/store/report');

  async function load() {
    const rows = await get(`/api/products${qs(f)}`);
    clear(holder);
    holder.append(rows.length
      ? table(['Product', 'Category', 'Stock', 'Cost', 'Price', 'Margin', 'Expiry', ''], rows.map((p) => h('tr', {},
        h('td', {}, h('b', {}, p.name), p.sku ? h('small', { class: 'muted' }, ` ${p.sku}`) : null, p.active ? null : badge('Hidden', 'neutral')),
        h('td', {}, cap(p.category)),
        h('td', {}, badge(String(p.stock), p.stock === 0 ? 'bad' : p.low ? 'warn' : 'ok'), p.unit ? h('small', { class: 'muted' }, ` ${p.unit}`) : null),
        h('td', { class: 'num' }, money(p.cost_price)), h('td', { class: 'num' }, money(p.sell_price)), h('td', { class: 'num' }, `${p.margin}%`),
        h('td', { class: 'nowrap' }, p.expiry_date ? badge(fmtDate(p.expiry_date), p.expired ? 'bad' : p.expiring ? 'warn' : 'neutral') : '–'),
        h('td', { class: 'right-actions' },
          h('button', { class: 'btn sm', onclick: () => adjust(p) }, 'Adjust stock'),
          h('button', { class: 'btn sm', onclick: () => productForm(p, rep.categories, () => { load(); refresh?.(); }) }, 'Edit')))))
      : empty('No products yet. Add whey, creatine, shakers, towels…'));
  }

  function adjust(p) {
    let close;
    const form = h('form', { class: 'form-grid', onsubmit: async (e) => {
      e.preventDefault();
      const d = formData(form);
      const sign = d.direction === 'remove' ? -1 : 1;
      const r = await guard(() => post(`/api/products/${p.id}/adjust`, { delta: sign * Number(d.qty), reason: d.reason, note: d.note }));
      if (r) { close(); toast('Stock updated'); load(); refresh?.(); }
    } },
    h('p', { class: 'full muted' }, `${p.name} · currently ${p.stock} in stock`),
    field('Action', select('direction', [['remove', 'Remove from stock'], ['add', 'Add to stock']], 'remove')),
    field('Quantity', input('qty', { type: 'number', min: '1', step: '1', required: true })),
    h('div', { class: 'full' }, field('Reason', select('reason', ['damaged', 'expired', 'lost', 'count correction', 'sample'].map((x) => [x, cap(x)]), 'damaged'))),
    h('div', { class: 'full' }, field('Note', input('note', { maxlength: 100 }))),
    h('div', { class: 'full actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Update stock')));
    close = openModal('Adjust stock', form);
  }

  const search = h('input', { type: 'search', placeholder: 'Search products…', 'aria-label': 'Search products', oninput: debounce((e) => { f.q = e.target.value; load(); }) });
  const catSel = h('select', { 'aria-label': 'Category', onchange: (e) => { f.category = e.target.value; load(); } },
    [['', 'All categories'], ...rep.categories.map((c) => [c, cap(c)])].map(([v, l]) => h('option', { value: v }, l)));

  root.append(
    h('div', { class: 'grid cols-3' },
      stat('Stock value (at cost)', money(rep.inventory_cost)),
      stat('Stock value (at selling price)', money(rep.inventory_retail)),
      stat('Potential profit on shelf', money(rep.inventory_retail - rep.inventory_cost), '', 'ok')),
    h('div', { class: 'card gap-top' },
      h('div', { class: 'card-head' }, h('div', { class: 'filters tight' }, search, catSel),
        h('button', { class: 'btn primary', onclick: () => productForm(null, rep.categories, () => { load(); refresh?.(); }) }, '+ Add product')),
      holder));
  await load();
}

function productForm(p, categories, onDone) {
  const isNew = !p;
  const v = p || { category: 'protein', reorder_level: 5, cost_price: '', sell_price: '', active: 1 };
  let close;
  const form = h('form', { class: 'form-grid', onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(form);
    const r = await guard(() => (isNew ? post('/api/products', d) : put(`/api/products/${p.id}`, d)));
    if (r) { close(); toast(isNew ? 'Product added' : 'Product saved'); onDone(); }
  } },
  h('div', { class: 'full' }, field('Product name *', input('name', { required: true, maxlength: 120, value: v.name || '', placeholder: 'e.g. Whey Protein 2 lb, Creatine 250 g, Shaker' }))),
  field('Category *', select('category', categories.map((c) => [c, cap(c)]), v.category)),
  field('SKU / barcode', input('sku', { maxlength: 40, value: v.sku || '' })),
  field('Unit / size', input('unit', { maxlength: 30, value: v.unit || '', placeholder: '1 kg, 60 caps…' })),
  field('Reorder when stock ≤', input('reorder_level', { type: 'number', min: '0', step: '1', value: v.reorder_level })),
  field('Cost price', input('cost_price', { type: 'number', min: '0', step: '0.01', value: v.cost_price })),
  field('Selling price *', input('sell_price', { type: 'number', min: '0', step: '0.01', required: true, value: v.sell_price })),
  field('Expiry date', input('expiry_date', { type: 'date', value: v.expiry_date || '' })),
  isNew ? field('Opening stock', input('stock', { type: 'number', min: '0', step: '1', value: '0' })) : null,
  isNew ? null : h('label', { class: 'switch full' }, h('input', { type: 'checkbox', name: 'active', checked: Boolean(v.active) }), 'Show in sales screen'),
  h('div', { class: 'full actions' },
    h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'),
    h('button', { class: 'btn primary', type: 'submit' }, isNew ? 'Add product' : 'Save')));
  close = openModal(isNew ? 'Add product' : `Edit · ${p.name}`, form, { wide: true });
}

// ---------------- purchases ----------------
async function purchases(root, { reload, refresh }) {
  const [products, rows] = await Promise.all([get('/api/products'), get('/api/purchases')]);
  const form = h('form', { class: 'form-grid', onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(form);
    const r = await guard(() => post('/api/purchases', d));
    if (r) { toast(`Stock added. New average cost ${money(r.new_cost_price)}`); refresh?.(); reload(); }
  } },
  field('Product *', select('product_id', products.map((p) => [p.id, `${p.name} (${p.stock} in stock)`]), '', { required: true })),
  field('Supplier', input('supplier', { maxlength: 100 })),
  field('Quantity *', input('qty', { type: 'number', min: '1', step: '1', required: true })),
  field('Cost per unit *', input('unit_cost', { type: 'number', min: '0', step: '0.01', required: true })),
  field('Expiry date', input('expiry_date', { type: 'date' }), 'Of this batch'),
  field('Purchase date', input('purchased_on', { type: 'date', value: today() })),
  h('div', { class: 'full' }, field('Note / invoice no.', input('note', { maxlength: 200 }))),
  h('div', { class: 'full actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Add stock')));

  root.append(
    h('div', { class: 'card' }, h('h2', { class: 'tight' }, 'Receive new stock'), products.length ? form : empty('Add a product in Inventory first.')),
    h('div', { class: 'card gap-top' }, h('h2', { class: 'tight' }, 'Purchase history'),
      rows.length
        ? table(['Date', 'Product', 'Supplier', 'Qty', 'Unit cost', 'Total'], rows.map((r) => h('tr', {},
          h('td', {}, fmtDate(r.purchased_on)), h('td', {}, r.product_name), h('td', {}, r.supplier || '–'), h('td', {}, r.qty),
          h('td', { class: 'num' }, money(r.unit_cost)), h('td', { class: 'num' }, money(r.qty * r.unit_cost)))))
        : empty('No purchases recorded')));
}

// ---------------- sales history ----------------
async function sales(root, { reload, refresh }) {
  const rows = await get('/api/sales');
  root.append(h('div', { class: 'card' }, rows.length
    ? table(['#', 'Date', 'Customer', 'Items', 'Method', 'Total', ''], rows.map((s) => h('tr', {},
      h('td', {}, s.id), h('td', { class: 'nowrap' }, fmtDate(s.sold_on)), h('td', {}, s.member_name || s.customer_name || 'Walk-in'),
      h('td', {}, s.items.map((i) => `${i.name} ×${i.qty}`).join(', ')), h('td', {}, cap(s.method)),
      h('td', { class: `num${s.voided ? ' struck' : ''}` }, money(s.total)),
      h('td', {}, s.voided ? badge('Voided', 'neutral') : h('button', { class: 'btn sm', onclick: async () => {
        if (await confirmBox(`Void sale #${s.id} (${money(s.total)})? Items go back into stock.`, 'Void sale', true)) {
          if (await guard(() => post(`/api/sales/${s.id}/void`))) { toast('Sale voided, stock restored'); refresh?.(); reload(); }
        }
      } }, 'Void')))))
    : empty('No sales yet')));
}

// ---------------- report ----------------
async function report(root) {
  const r = await get('/api/store/report');
  const total = r.monthly.reduce((a, m) => ({ revenue: a.revenue + m.revenue, profit: a.profit + m.profit }), { revenue: 0, profit: 0 });
  root.append(
    h('div', { class: 'grid cols-3' },
      stat('Sales (6 months)', money(total.revenue)), stat('Profit (6 months)', money(total.profit), '', 'ok'),
      stat('Margin', `${total.revenue ? Math.round((total.profit / total.revenue) * 100) : 0}%`)),
    h('div', { class: 'split' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', {}, 'Sales vs profit'),
          h('div', { class: 'legend' }, h('span', {}, h('i', { class: 'dot-store' }), 'Revenue'), h('span', {}, h('i', { class: 'dot-paid' }), 'Profit'))),
        barChart(r.monthly, { keys: ['revenue', 'profit'], colors: ['#2563eb', '#0f9d58'] })),
      h('div', { class: 'card' }, h('h2', {}, 'By category'),
        r.by_category.length
          ? h('ul', { class: 'list' }, r.by_category.map((c) => h('li', {}, h('span', {}, cap(c.category)), h('b', {}, money(c.revenue)))))
          : empty('No sales yet'))),
    h('div', { class: 'card gap-top' }, h('h2', { class: 'tight' }, 'Best sellers'),
      r.top.length
        ? table(['Product', 'Units', 'Revenue', 'Profit'], r.top.map((t) => h('tr', {},
          h('td', {}, t.name), h('td', {}, t.units), h('td', { class: 'num' }, money(t.revenue)), h('td', { class: 'num' }, money(t.profit)))))
        : empty('No sales yet')));
}
