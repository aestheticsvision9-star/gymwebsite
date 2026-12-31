import { h, get, money, fmtDate, stat, barChart, badge } from '../ui.js';

export async function dashboard(root) {
  const d = await get('/api/dashboard');
  const pct = d.month.expected > 0 ? Math.min(100, Math.round((d.month.collected / d.month.expected) * 100)) : 0;

  root.append(
    h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, d.gym_name), h('p', {}, `${fmtDate(d.today)} · ${d.members.active} active members`))),
    h('div', { class: 'grid cols-4' },
      stat('Pending dues', money(d.dues.total), `${d.dues.members} member(s) owe money`, d.dues.total > 0 ? 'bad' : 'ok'),
      stat('Overdue', money(d.dues.overdue), `${d.dues.overdue_members} past due date`, d.dues.overdue > 0 ? 'bad' : ''),
      stat('Collected this month', money(d.month.collected), `of ${money(d.month.expected)} billed`, 'ok'),
      stat('Store profit (month)', money(d.month.store_profit), `${money(d.month.store_sales)} in sales`, 'accent')),
    h('div', { class: 'grid cols-4 mt' },
      stat('Active members', d.members.active, `${d.members.new_this_month} joined this month`),
      stat('Today’s check-ins', d.today_stats.checkins, `${money(d.today_stats.collected)} collected today`),
      stat('At risk of leaving', d.members.at_risk, 'no recent visits'),
      stat('New sign-ups', d.signups_waiting, 'waiting for approval', d.signups_waiting > 0 ? 'accent' : '')),
    h('div', { class: 'split' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', {}, 'Income, last 6 months'),
          h('div', { class: 'legend' },
            h('span', {}, h('i', { class: 'dot-fees' }), 'Membership fees'),
            h('span', {}, h('i', { class: 'dot-store' }), 'Store sales'))),
        barChart(d.trend, { keys: ['fees', 'store'], colors: ['#ff5a1f', '#2563eb'] }),
        h('label', { class: 'collect' },
          h('span', { class: 'muted' }, `${pct}% of ${d.month.label} fees collected`),
          h('progress', { max: 100, value: pct }))),
      h('div', {},
        d.dues.members > 0
          ? h('div', { class: 'callout bad' },
            h('b', {}, `${d.dues.members} member(s) owe ${money(d.dues.total)}`), h('br'),
            h('a', { href: '#/dues' }, 'Review & send reminders →'))
          : h('div', { class: 'callout' }, 'Everyone is paid up 🎉'),
        h('div', { class: 'card' },
          h('h2', {}, 'Stock alerts'),
          list(d.low_stock.map((p) => [p.name, badge(`${p.stock} left`, p.stock === 0 ? 'bad' : 'warn')]), 'Stock levels are fine'),
          d.expiring.length ? h('h3', { class: 'sub' }, 'Expiring soon') : null,
          d.expiring.length ? list(d.expiring.map((p) => [p.name, badge(fmtDate(p.expiry_date), 'warn')])) : null),
        d.birthdays.length
          ? h('div', { class: 'card' }, h('h2', {}, '🎂 Birthdays today'), list(d.birthdays.map((b) => [b.name, ''])))
          : null)));
}

function list(rows, emptyText = '') {
  if (!rows.length) return h('p', { class: 'muted' }, emptyText);
  return h('ul', { class: 'list' }, rows.map(([a, b]) => h('li', {}, h('span', {}, a), b)));
}
