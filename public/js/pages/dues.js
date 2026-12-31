import { h, clear, get, post, money, fmtDate, fmtDateTime, badge, cap, guard, toast, confirmBox, table, empty, stat, openModal, field, input, select, formData } from '../ui.js';
import { recordPayment, composeMessage } from '../actions.js';

export async function dues(root, { refresh }) {
  let tab = 'dues';
  const holder = h('div', {});
  const tabs = h('div', { class: 'tabs', role: 'tablist' });

  const show = async (t) => {
    tab = t;
    clear(tabs);
    for (const [id, label] of [['dues', 'Pending dues'], ['matrix', 'Month-by-month'], ['skips', 'Skipped months'], ['payments', 'Payment history']]) {
      tabs.append(h('button', { role: 'tab', 'aria-selected': String(id === tab), onclick: () => show(id) }, label));
    }
    clear(holder);
    await ({ dues: duesTab, matrix: matrixTab, skips: skipsTab, payments: paymentsTab })[tab](holder, async () => { await show(tab); refresh?.(); });
  };

  root.append(
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Payments & dues'), h('p', {}, 'Who has not paid, for which months, and how much.')),
      h('div', { class: 'toolbar' },
        h('a', { class: 'btn', href: '/api/export/dues.csv', download: '' }, 'Export dues CSV'),
        h('a', { class: 'btn', href: '/api/export/payments.csv', download: '' }, 'Export payments CSV'))),
    tabs, holder);
  await show('dues');
}

async function duesTab(root, reload) {
  const { rows, summary } = await get('/api/dues');

  root.append(
    h('div', { class: 'grid cols-4' },
      stat('Total pending', money(summary.total_due), `${summary.members} member(s)`, summary.total_due > 0 ? 'bad' : 'ok'),
      stat('Past due date', money(summary.overdue_total)),
      stat('1–30 days late', money(summary.buckets['1-30'])),
      stat('Over 30 days late', money(summary.buckets['31-60'] + summary.buckets['60+']), '', summary.buckets['31-60'] + summary.buckets['60+'] > 0 ? 'bad' : '')),
    h('div', { class: 'card gap-top' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Members with pending payments')),
      h('p', { class: 'muted' }, `Last reminder sent to anyone: ${summary.last_reminder ? fmtDateTime(summary.last_reminder) : 'never'}. Tap a month to skip it.`),
      rows.length ? table(['Member', 'Pending months', 'Total due', 'Lateness', 'Last reminder', ''], rows.map((r) => {
        return h('tr', {},
          h('td', {}, h('b', {}, r.name), h('br'), h('small', { class: 'muted' }, `${r.code} · ${r.phone}`)),
          h('td', {}, h('div', { class: 'month-pills' }, r.months.map((m) => h('button', { class: 'pill-btn', title: `Skip ${m.label} for ${r.name}`, 'aria-label': `Skip ${m.label} for ${r.name}`, onclick: () => skipMonth(r, reload, m.period) }, badge(`${m.label.split(' ')[0]} ${money(m.due)}`, m.days_late > 0 ? 'bad' : 'warn'))))),
          h('td', { class: 'num' }, h('b', {}, money(r.total_due))),
          h('td', {}, r.days_late > 0 ? badge(`${r.days_late} days`, r.days_late > 30 ? 'bad' : 'warn') : badge('Current', 'info')),
          h('td', { class: 'nowrap' }, r.last_reminder ? fmtDateTime(r.last_reminder) : h('span', { class: 'muted' }, 'Never')),
          h('td', { class: 'right-actions' },
            h('button', { class: 'btn sm primary', onclick: () => recordPayment({ id: r.member_id, name: r.name }, { suggested: r.total_due, onDone: reload }) }, 'Collect'),
            h('button', { class: 'btn sm', onclick: () => composeMessage({ id: r.member_id, name: r.name }, { onDone: reload }) }, 'Message'),
            h('button', { class: 'btn sm', onclick: () => skipMonth(r, reload) }, 'Skip month')));
      })) : empty('🎉 Nobody has pending dues.')));
}

async function matrixTab(root) {
  const m = await get('/api/dues/matrix');
  const label = { paid: 'Paid', due: 'Due', partial: 'Part', waived: 'Free', none: '–' };
  root.append(h('div', { class: 'card' },
    h('div', { class: 'legend card-head' }, h('span', {}, h('i', { class: 'dot-paid' }), 'Paid'), h('span', {}, h('i', { class: 'dot-partial' }), 'Partly paid'), h('span', {}, h('i', { class: 'dot-due' }), 'Not paid')),
    m.rows.length ? table(['Member', ...m.periods.map((p) => p.label)], m.rows.map((r) => h('tr', {},
      h('td', {}, h('b', {}, r.name), h('br'), h('small', { class: 'muted' }, r.code)),
      r.cells.map((c) => h('td', {}, h('span', { class: `cell ${c.state}`, title: c.due ? `${money(c.due)} due` : '' }, label[c.state]))))), { scroll: true }) : empty('No active members yet')));
}

async function paymentsTab(root, reload) {
  const rows = await get('/api/payments');
  root.append(h('div', { class: 'card' },
    rows.length ? table(['Date', 'Member', 'Amount', 'Method', 'Note', ''], rows.map((p) => h('tr', {},
      h('td', { class: 'nowrap' }, fmtDate(p.paid_on)), h('td', {}, p.member_name, h('small', { class: 'muted' }, ` ${p.code}`)),
      h('td', { class: `num${p.voided ? ' struck' : ''}` }, money(p.amount)), h('td', {}, cap(p.method)),
      h('td', {}, p.voided ? badge('Voided', 'neutral') : (p.note || '')),
      h('td', {}, p.voided ? '' : h('button', { class: 'btn sm', onclick: async () => {
        if (await confirmBox(`Void this ${money(p.amount)} payment from ${p.member_name}?`, 'Void payment', true)) {
          if (await guard(() => post(`/api/payments/${p.id}/void`))) { toast('Payment voided'); reload(); }
        }
      } }, 'Void'))))) : empty('No payments recorded yet')));
}

// Nothing is owed for a skipped month; the skip is recorded (who, which month, why, when) in the "Skipped months" tab.
function skipMonth(r, onDone, period = r.months[0].period) {
  let close;
  const month = select('period', r.months.map((m) => [m.period, `${m.label} · ${money(m.due)}`]), period);
  const form = h('form', { class: 'form-grid', onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(form);
    if (await guard(() => post(`/api/members/${r.member_id}/charges/${d.period}/skip`, { note: d.note }))) {
      close(); toast('Month skipped'); onDone();
    }
  } },
  h('div', { class: 'full' }, field('Month to skip', month, `${r.name} will not owe anything for this month. You can undo it from the Skipped months tab.`)),
  h('div', { class: 'full' }, field('Reason', input('note', { maxlength: 200, placeholder: 'e.g. travelling, injury' }))),
  h('div', { class: 'full actions' }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Skip month')));
  close = openModal(`Skip a month for ${r.name}`, form);
}

async function skipsTab(root, reload) {
  const rows = await get('/api/skips');
  root.append(h('div', { class: 'card' },
    h('p', { class: 'muted' }, 'Every month you skipped, with the reason and the date. Undo puts the month back as owed.'),
    rows.length ? table(['Member', 'Month', 'Amount', 'Reason', 'Skipped on', 'Status', ''], rows.map((x) => h('tr', {},
      h('td', {}, h('b', {}, x.name), h('br'), h('small', { class: 'muted' }, x.code)),
      h('td', { class: 'nowrap' }, x.period), h('td', { class: 'num' }, money(x.amount)), h('td', { class: 'wrap' }, x.note || '–'),
      h('td', { class: 'nowrap' }, fmtDateTime(x.skipped_at)),
      h('td', {}, x.waived ? badge('Skipped', 'warn') : badge(`Restored ${fmtDateTime(x.restored_at)}`, 'neutral')),
      h('td', {}, x.waived ? h('button', { class: 'btn sm', onclick: async () => {
        if (!(await confirmBox(`Undo the skip for ${x.name}, ${x.period}? The ${money(x.amount)} will be owed again.`, 'Undo skip'))) return;
        if (await guard(() => post(`/api/members/${x.member_id}/charges/${x.period}/restore`))) { toast('Skip undone'); reload(); }
      } }, 'Undo') : '')))) : empty('No months skipped yet')));
}
