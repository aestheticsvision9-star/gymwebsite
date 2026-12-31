import { h, clear, get, post, del, fmtDate, fmtDateTime, badge, cap, guard, toast, confirmBox, table, empty, field, input, select, formData, openModal, today, money } from '../ui.js';
import { composeMessage } from '../actions.js';

const STATUS_KIND = { pending: 'warn', approved: 'ok', rejected: 'neutral' };

export async function signups(root, { refresh }) {
  let filter = 'pending';
  const holder = h('div', {});
  const chips = h('div', { class: 'chips' });

  async function load() {
    clear(chips);
    for (const [v, l] of [['pending', 'Waiting for approval'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['', 'All']]) {
      chips.append(h('button', { class: 'chip', 'aria-pressed': String(filter === v), onclick: () => { filter = v; load(); } }, l));
    }
    const rows = await get(`/api/signups${filter ? `?status=${filter}` : ''}`);
    clear(holder);
    if (!rows.length) { holder.append(empty(filter === 'pending' ? 'No new sign-ups waiting. Forms from the website “Join Now” page show up here.' : 'Nothing here yet.')); return; }
    holder.append(table(['Applied', 'Applicant', 'Package', 'Start date', 'Status', ''], rows.map((s) => h('tr', {},
      h('td', { class: 'nowrap' }, fmtDateTime(s.created_at)),
      h('td', {}, h('b', {}, s.name), h('br'), h('small', { class: 'muted' }, s.phone)),
      h('td', {}, s.package_label, s.addon_labels.length ? ` + ${s.addon_labels.join(' + ')}` : '', h('br'), h('small', { class: 'muted' }, money(s.package_amount))),
      h('td', { class: 'nowrap' }, fmtDate(s.admission_date)),
      h('td', {}, badge(cap(s.status), STATUS_KIND[s.status])),
      h('td', { class: 'right-actions' },
        h('button', { class: 'btn sm', onclick: () => view(s) }, 'View'),
        s.status !== 'approved' ? h('button', { class: 'btn sm primary', onclick: () => approve(s) }, 'Approve') : null,
        s.status === 'pending' ? h('button', { class: 'btn sm', onclick: () => reject(s) }, 'Reject') : null,
        s.status === 'rejected' ? h('button', { class: 'btn sm', onclick: () => remove(s) }, 'Delete') : null)))));
  }

  const done = () => { load(); refresh?.(); };

  async function reject(s) {
    if (!(await confirmBox(`Reject the form from ${s.name}? They will not become a member.`, 'Reject', true))) return;
    if (await guard(() => post(`/api/signups/${s.id}/reject`))) { toast('Form rejected'); done(); }
  }

  async function remove(s) {
    if (!(await confirmBox(`Delete the rejected form from ${s.name}?`, 'Delete', true))) return;
    if (await guard(() => del(`/api/signups/${s.id}`))) { toast('Form deleted'); done(); }
  }

  async function approve(s) {
    const plans = (await get('/api/plans')).filter((p) => p.active);
    let close;
    const fee = input('monthly_fee', { type: 'number', min: '0', step: '0.01', required: true, value: s.monthly_suggested ?? 500 });
    const plan = select('plan_id', [['', 'No plan'], ...plans.map((p) => [p.id, `${p.name} · ${money(p.monthly_fee)}`])], '', {
      onchange: (e) => { const p = plans.find((x) => String(x.id) === e.target.value); if (p) fee.value = p.monthly_fee; },
    });
    const form = h('form', { class: 'form-grid', onsubmit: async (e) => {
      e.preventDefault();
      const d = formData(form);
      const r = await guard(() => post(`/api/signups/${s.id}/approve`, d));
      if (!r) return;
      close();
      toast(`${s.name} is now a member`);
      done();
      composeMessage({ id: r.id, name: s.name }, { welcome: r.welcome, onDone: done });
    } },
    h('div', { class: 'full callout' }, `${s.name} chose “${s.package_label}”${s.addon_labels.length ? ` with ${s.addon_labels.join(' + ')}` : ''} (${money(s.package_amount)}).`),
    field('Plan', plan),
    field('Monthly fee', fee, 'What this member is billed every month'),
    field('Join date', input('join_date', { type: 'date', value: s.admission_date || today(), required: true })),
    field('Amount received now', input('initial_payment', { type: 'number', min: '0', step: '0.01', value: s.package_amount }), 'Set 0 if nothing has been paid yet'),
    field('Payment method', select('initial_method', [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['bank', 'Bank transfer']], s.payment_ref ? 'upi' : 'cash'), s.payment_ref ? `Reference given: ${s.payment_ref}` : null),
    h('div', { class: 'full actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Approve and add as member')));
    close = openModal(`Approve · ${s.name}`, form);
  }

  function view(s) {
    const rows = [
      ['Name', s.name], ["Father's name", s.father_name], ['Gender', cap(s.gender)], ['Date of birth', fmtDate(s.dob)],
      ['Blood group', s.blood_group || '–'], ['Height / weight', `${s.height_cm} cm / ${s.weight_kg} kg`], ['Address', s.address],
      ['Contact no.', s.phone], ['Emergency no.', s.emergency_phone], ['Emergency contact', s.emergency_contact],
      ['Health issues', s.health_issues === 'yes' ? `Yes${s.health_details ? `: ${s.health_details}` : ''}` : 'No'],
      ['Personal training', cap(s.pt_required)], ['Package', `${s.package_label} (${money(s.package_amount)})`],
      ['Add-ons', s.addon_labels.join(', ') || 'None'],
      ['Payment reference', s.payment_ref || '–'], ['Admission date', fmtDate(s.admission_date)],
      ['Agreed to rules', `Yes, signed “${s.signature}”`], ['Submitted', fmtDateTime(s.created_at)],
    ];
    openModal(`Membership form · ${s.name}`, h('dl', { class: 'kv' }, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', { class: 'wrap' }, v)])));
  }

  root.append(
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'New members'), h('p', {}, 'People who filled the Join Now form on the website. Approve them to add them as members.'))),
    h('div', { class: 'card' }, h('div', { class: 'filters' }, chips), holder));
  await load();
}
