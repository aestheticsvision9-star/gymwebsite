import {
  h, clear, get, post, put, del, qs, money, fmtDate, fmtDateTime, today, initials, cap, badge, field, input, select, formData,
  openModal, guard, toast, confirmBox, debounce, table, empty,
} from '../ui.js';
import { recordPayment, composeMessage } from '../actions.js';

const dueBadge = (m) => {
  if (m.status !== 'active') return badge(cap(m.status), 'neutral');
  if (m.total_due <= 0) return badge(m.advance > 0 ? `Advance ${money(m.advance)}` : 'Paid up', 'ok');
  return badge(`${m.months_pending} mo · ${money(m.total_due)}`, m.days_late > 0 ? 'bad' : 'warn');
};

export async function members(root, { refresh }) {
  const plans = await get('/api/plans');
  const f = { q: '', status: 'active', payment: '' };
  const holder = h('div', {});

  async function load() {
    const rows = await get(`/api/members${qs(f)}`);
    clear(holder);
    if (!rows.length) { holder.append(empty('No members match. Add your first member with the button above.')); return; }
    holder.append(table(['Member', 'Phone', 'Plan', 'Joined', 'Last visit', 'Payment', ''], rows.map((m) => h('tr', {},
      h('td', {}, h('div', { class: 'who' }, h('div', { class: 'avatar' }, initials(m.name)),
        h('div', {}, h('button', { class: 'link-btn', onclick: () => openMember(m.id) }, m.name), h('small', {}, m.code)))),
      h('td', {}, m.phone),
      h('td', {}, m.plan_name || '–', h('small', { class: 'muted' }, ` ${money(m.monthly_fee)}/mo`)),
      h('td', { class: 'nowrap' }, fmtDate(m.join_date)),
      h('td', { class: 'nowrap' }, m.last_visit ? fmtDate(m.last_visit) : h('span', { class: 'muted' }, 'never')),
      h('td', {}, dueBadge(m)),
      h('td', { class: 'right-actions' },
        m.status === 'active' && m.total_due > 0
          ? h('button', { class: 'btn sm primary', onclick: () => recordPayment(m, { suggested: m.total_due, onDone: () => { load(); refresh?.(); } }) }, 'Collect')
          : null,
        h('button', { class: 'btn sm', onclick: () => openMember(m.id) }, 'Open'))))));
  }

  const search = h('input', { type: 'search', placeholder: 'Search name, phone, ID…', 'aria-label': 'Search members', oninput: debounce((e) => { f.q = e.target.value; load(); }) });
  const status = h('select', { 'aria-label': 'Status', onchange: (e) => { f.status = e.target.value; load(); } },
    [['active', 'Active'], ['paused', 'Paused'], ['left', 'Left'], ['', 'All statuses']].map(([v, l]) => h('option', { value: v }, l)));
  const pay = h('select', { 'aria-label': 'Payment', onchange: (e) => { f.payment = e.target.value; load(); } },
    [['', 'All payments'], ['pending', 'Has pending dues'], ['overdue', 'Overdue'], ['clear', 'Paid up']].map(([v, l]) => h('option', { value: v }, l)));

  root.append(
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Members'), h('p', {}, 'Register members, track attendance and see who owes what.')),
      h('div', { class: 'toolbar' },
        h('a', { class: 'btn', href: '/api/export/members.csv', download: '' }, 'Export CSV'),
        h('button', { class: 'btn primary', onclick: () => memberForm(null, plans, () => { load(); refresh?.(); }) }, '+ Register member'))),
    h('div', { class: 'card' }, h('div', { class: 'filters' }, search, status, pay), holder));
  await load();

  function openMember(id) { return memberDetail(id, plans, () => { load(); }); }
}

export function memberForm(m, plans, onDone) {
  const isNew = !m;
  const v = m || { join_date: today(), status: 'active', gender: '', plan_id: '', monthly_fee: '' };
  const planSel = select('plan_id', [['', '— No plan —'], ...plans.filter((p) => p.active || p.id === v.plan_id).map((p) => [p.id, `${p.name} (${money(p.monthly_fee)})`])], v.plan_id);
  const fee = input('monthly_fee', { type: 'number', min: '0', step: '0.01', required: true, value: v.monthly_fee });
  const has = (k) => (v.addons || '').split(',').includes(k);
  const cardio = h('input', { type: 'checkbox', name: 'addon_cardio', checked: has('cardio') });
  const pt = h('input', { type: 'checkbox', name: 'addon_pt', checked: has('pt') });
  cardio.addEventListener('change', () => {
    fee.value = Math.max(0, (Number(fee.value) || 0) + (cardio.checked ? 200 : -200));
  });
  planSel.addEventListener('change', () => {
    const p = plans.find((x) => String(x.id) === planSel.value);
    if (p) fee.value = p.monthly_fee + (cardio.checked ? 200 : 0);
  });
  let close;
  const form = h('form', { class: 'form-grid', onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(form);
    const r = await guard(() => (isNew ? post('/api/members', d) : put(`/api/members/${m.id}`, d)));
    if (!r) return;
    close();
    toast(isNew ? 'Member registered' : 'Member updated');
    onDone?.(r);
  } },
  h('h3', { class: 'sub full' }, 'Member details'),
  field('Full name *', input('name', { required: true, maxlength: 100, value: v.name || '' })),
  field("Father's name", input('father_name', { maxlength: 100, value: v.father_name || '' })),
  field('Gender', select('gender', [['', '—'], ['male', 'Male'], ['female', 'Female'], ['other', 'Other']], v.gender)),
  field('Date of birth', input('dob', { type: 'date', value: v.dob || '' })),
  field('Blood group', select('blood_group', [['', '—'], ...['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Not sure'].map((b) => [b, b])], v.blood_group)),
  field('Phone *', input('phone', { type: 'tel', required: true, minlength: 7, maxlength: 20, value: v.phone || '' }), 'Used for payment reminders'),
  field('Height (cm)', input('height_cm', { type: 'number', min: '50', max: '260', step: 'any', inputmode: 'decimal', value: v.height_cm ?? '' })),
  field('Weight (kg)', input('weight_kg', { type: 'number', min: '20', max: '400', step: 'any', inputmode: 'decimal', value: v.weight_kg ?? '' })),
  field('Email', input('email', { type: 'email', maxlength: 120, value: v.email || '' })),
  h('div', { class: 'full' }, field('Address', input('address', { maxlength: 250, value: v.address || '' }))),
  field('Emergency contact name & relation', input('emergency_name', { maxlength: 100, value: v.emergency_name || '' })),
  field('Emergency contact no.', input('emergency_phone', { type: 'tel', maxlength: 20, value: v.emergency_phone || '' })),
  h('h3', { class: 'sub full' }, 'Health declaration'),
  field('Any health issues?', select('health_issues', [['', '—'], ['no', 'No'], ['yes', 'Yes']], v.health_issues)),
  field('Personal training required?', select('pt_required', [['', '—'], ['no', 'No'], ['yes', 'Yes']], v.pt_required)),
  h('div', { class: 'full' }, field('Health details', input('health_details', { maxlength: 300, value: v.health_details || '' }), 'Heart problem, high BP, diabetes, thyroid, back pain, injury…')),
  h('h3', { class: 'sub full' }, 'Membership & billing'),
  field('Join date *', input('join_date', { type: 'date', required: true, value: v.join_date })),
  field('Status', select('status', [['active', 'Active'], ['paused', 'Paused (billing stops)'], ['left', 'Left (billing stops)']], v.status)),
  field('Plan', planSel),
  field('Monthly fee *', fee, 'Applies to future months. Past months keep their billed amount.'),
  h('div', { class: 'full field' }, h('span', { class: 'lbl' }, 'Add-ons (optional)'),
    h('div', { class: 'checks' },
      h('label', { class: 'check' }, cardio, ' Cardio Session (Rs. 200/- per month, added to the monthly fee)'),
      h('label', { class: 'check' }, pt, ' Personal Training (Rs. 2000/- as per requirement)'))),
  field('Billing starts', input('billing_start', { type: 'date', value: v.billing_start ? `${v.billing_start}-01` : '' }), 'Leave empty to bill from the join month'),
  isNew ? field('Paid at registration', input('initial_payment', { type: 'number', min: '0', step: '0.01', placeholder: '0' }), 'Admission / first month collected today') : null,
  isNew ? field('Payment method', select('initial_method', [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['bank', 'Bank']], 'cash')) : null,
  h('div', { class: 'full' }, field('Notes', input('notes', { maxlength: 500, value: v.notes || '' }), 'Goals, trainer, locker number…')),
  h('div', { class: 'full actions' },
    h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'),
    h('button', { class: 'btn primary', type: 'submit' }, isNew ? 'Register' : 'Save changes')));
  close = openModal(isNew ? 'Register new member' : `Edit · ${m.name}`, form, { wide: true });
}

async function memberDetail(id, plans, onChange) {
  const data = await guard(() => get(`/api/members/${id}`));
  if (!data) return;
  const { member: m, dues, payments, messages: msgs, checkins, purchases, charges } = data;
  let close;
  const reload = async () => { close(); onChange(); await memberDetail(id, plans, onChange); };

  const pendingRows = dues.pending.map((p) => h('tr', {},
    h('td', {}, p.label), h('td', { class: 'num' }, money(p.amount)), h('td', { class: 'num' }, money(p.paid)),
    h('td', { class: 'num' }, h('b', {}, money(p.due))),
    h('td', {}, p.days_late > 0 ? badge(`${p.days_late} days late`, 'bad') : badge('Not yet due', 'warn'))));

  const chargeRows = charges.slice(0, 12).map((c) => h('tr', {},
    h('td', {}, c.period), h('td', { class: 'num' }, money(c.amount)), h('td', {}, c.waived ? badge(c.skipped_at ? 'Skipped' : 'Waived', 'neutral') : ''),
    h('td', { class: 'right-actions' }, h('button', { class: 'btn sm', onclick: () => adjustCharge(m, c, reload) }, 'Adjust'))));

  const body = h('div', {},
    h('div', { class: 'who who-lg' }, h('div', { class: 'avatar' }, initials(m.name)),
      h('div', {}, h('h2', {}, m.name), h('small', { class: 'muted' }, `${m.code} · ${m.phone}${m.email ? ` · ${m.email}` : ''}`)),
      h('div', { class: 'toolbar push' },
        h('button', { class: 'btn', onclick: () => composeMessage(m, { onDone: reload }) }, '💬 Message'),
        h('button', { class: 'btn primary', onclick: () => recordPayment(m, { suggested: dues.total_due, onDone: reload }) }, '+ Payment'),
        h('button', { class: 'btn', onclick: () => { close(); memberForm(m, plans, () => { onChange(); memberDetail(id, plans, onChange); }); } }, 'Edit'))),
    h('div', { class: 'grid cols-3 mt' },
      h('div', { class: `callout ${dues.total_due > 0 ? 'bad' : ''}` }, h('b', {}, dues.total_due > 0 ? `Owes ${money(dues.total_due)}` : 'No dues'), h('br'),
        dues.total_due > 0 ? `${dues.pending.length} month(s) pending` : (dues.advance > 0 ? `${money(dues.advance)} paid in advance` : 'Paid up')),
      h('div', { class: 'callout' }, h('b', {}, `${money(m.monthly_fee)} / month`), h('br'), `${m.plan_name || 'No plan'} · ${cap(m.status)}`),
      h('div', { class: 'callout' }, h('b', {}, `Joined ${fmtDate(m.join_date)}`), h('br'), `${checkins.length} recent visit(s)${checkins[0] ? ` · last ${fmtDate(checkins[0])}` : ''}`)),
    h('dl', { class: 'kv mt' }, [
      ["Father's name", m.father_name], ['Gender', m.gender && cap(m.gender)], ['Date of birth', m.dob && fmtDate(m.dob)], ['Blood group', m.blood_group],
      ['Height / weight', m.height_cm || m.weight_kg ? `${m.height_cm ?? '–'} cm / ${m.weight_kg ?? '–'} kg` : null], ['Address', m.address],
      ['Emergency contact', [m.emergency_name, m.emergency_phone].filter(Boolean).join(' · ')],
      ['Health issues', m.health_issues && (m.health_issues === 'yes' ? `Yes${m.health_details ? `: ${m.health_details}` : ''}` : 'No')],
      ['Personal training', m.pt_required && cap(m.pt_required)],
      ['Add-ons', (m.addons || '').split(',').map((k) => ({ cardio: 'Cardio Session', pt: 'Personal Training' })[k]).filter(Boolean).join(', ')],
      ['Notes', m.notes],
    ].filter(([, val]) => val).flatMap(([k, val]) => [h('dt', {}, k), h('dd', { class: 'wrap' }, val)])),
    dues.pending.length ? h('div', {}, h('h3', { class: 'tight' }, 'Pending months'), table(['Month', 'Fee', 'Paid', 'Due', 'Status'], pendingRows)) : null,
    h('h3', { class: 'tight gap-top' }, 'Payment history'),
    payments.length ? table(['Date', 'Amount', 'Method', 'Note', ''], payments.slice(0, 15).map((p) => h('tr', {},
      h('td', {}, fmtDate(p.paid_on)), h('td', { class: p.voided ? 'struck' : '' }, money(p.amount)), h('td', {}, cap(p.method)),
      h('td', {}, p.voided ? badge('Voided', 'neutral') : (p.note || '')),
      h('td', {}, p.voided ? '' : h('button', { class: 'btn sm', onclick: async () => {
        if (await confirmBox(`Void this ${money(p.amount)} payment? The dues will be recalculated.`, 'Void payment', true)) {
          if (await guard(() => post(`/api/payments/${p.id}/void`))) { toast('Payment voided'); reload(); }
        }
      } }, 'Void'))))) : empty('No payments yet'),
    h('h3', { class: 'tight gap-top' }, 'Monthly charges'), table(['Month', 'Amount', '', ''], chargeRows),
    purchases.length ? h('div', {}, h('h3', { class: 'tight gap-top' }, 'Store purchases'),
      table(['Date', 'Items', 'Total'], purchases.map((p) => h('tr', {}, h('td', {}, fmtDate(p.sold_on)), h('td', {}, p.items), h('td', { class: 'num' }, money(p.total)))))) : null,
    msgs.length ? h('div', {}, h('h3', { class: 'tight gap-top' }, 'Messages'),
      table(['When', 'Type', 'Status', 'Text'], msgs.slice(0, 6).map((x) => h('tr', {}, h('td', { class: 'nowrap' }, fmtDateTime(x.created_at)), h('td', {}, cap(x.kind)),
        h('td', {}, badge(cap(x.status), x.status === 'sent' ? 'ok' : x.status === 'failed' ? 'bad' : 'warn')), h('td', { class: 'wrap small' }, x.body))))) : null,
    h('div', { class: 'actions' },
      ...statusButtons(m, () => { close(); onChange(); }),
      h('button', { class: 'btn danger', onclick: () => deleteMember(m, () => { close(); onChange(); }) }, 'Delete member')));
  close = openModal(m.name, body, { wide: true });
}

function adjustCharge(m, c, onDone) {
  let close;
  const form = h('form', { class: 'form-grid', onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(form);
    const r = await guard(() => post(`/api/members/${m.id}/charges/${c.period}`, { amount: d.amount, waived: d.waived, note: d.note }));
    if (!r) return;
    close(); toast('Charge updated'); onDone();
  } },
  field('Amount for this month', input('amount', { type: 'number', min: '0', step: '0.01', value: c.amount, required: true }), 'Use this to give a discount for a single month'),
  h('label', { class: 'switch full' }, h('input', { type: 'checkbox', name: 'waived', checked: Boolean(c.waived) }), 'Waive this month completely (free)'),
  h('div', { class: 'full' }, field('Reason', input('note', { maxlength: 200, value: c.note || '' }))),
  h('div', { class: 'full actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save')));
  close = openModal(`Adjust ${c.period}`, form);
}

const STATUS_TEXT = {
  paused: (m) => `Pause ${m.name}? Billing and payment reminders stop. They cannot sign up again while paused; you resume them from here, and billing restarts from the month you resume.`,
  left: (m) => `Mark ${m.name} as left? Billing and payment reminders stop. Their history is kept, and the same number can sign up again with the join form.`,
  active: (m) => `Resume ${m.name}? Billing restarts from this month; the months in between are not charged.`,
};

function statusButtons(m, onDone) {
  const change = (status, label, danger) => h('button', { class: 'btn', onclick: async () => {
    if (!(await confirmBox(STATUS_TEXT[status](m), label, danger))) return;
    if (await guard(() => post(`/api/members/${m.id}/status`, { status }))) { toast(status === 'active' ? 'Member resumed' : `Marked as ${status}`); onDone(); }
  } }, label);
  if (m.status === 'active') return [change('paused', 'Pause'), change('left', 'Mark as left', true)];
  if (m.status === 'paused') return [change('active', 'Resume'), change('left', 'Mark as left', true)];
  return [change('active', 'Reactivate')];
}

function deleteMember(m, onDone) {
  let close;
  const ok = h('input', { type: 'checkbox', id: 'del-ok' });
  const go = h('button', { class: 'btn danger', disabled: true, onclick: async () => {
    if (await guard(() => del(`/api/members/${m.id}?confirm=delete`))) { close(); toast('Member deleted'); onDone(); }
  } }, 'Delete everything');
  ok.addEventListener('change', () => { go.disabled = !ok.checked; });
  close = openModal('⚠ Delete member', h('div', {},
    h('div', { class: 'callout bad' },
      h('b', {}, `⚠ This permanently deletes ${m.name} (${m.code}).`), h('br'),
      'Their payments, monthly charges, check-ins, messages and sign-up form are erased from the database and cannot be recovered. Income reports for those payments will change. Store sales stay in the store books but are no longer linked to this member.'),
    h('p', {}, 'If you only want to stop billing and keep the records, use Pause or Mark as left instead. After deleting, the same phone number can join again.'),
    h('label', { class: 'check', for: 'del-ok' }, ok, h('span', {}, 'I understand this cannot be undone')),
    h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), go)));
}
