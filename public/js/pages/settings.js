import { h, clear, get, post, put, state, money, field, input, select, formData, guard, toast, table, badge, openModal, empty } from '../ui.js';

export async function settings(root) {
  const [{ settings: s }, plans] = await Promise.all([get('/api/settings'), get('/api/plans')]);

  const tpl = h('textarea', { name: 'reminder_template', required: true, maxlength: '1500', rows: '9' }, s.reminder_template);
  const preview = h('div', { class: 'bubble' });
  const refreshPreview = async () => {
    const r = await guard(() => post('/api/settings/preview-template', { template: tpl.value }));
    if (r) preview.textContent = r.text;
  };
  tpl.addEventListener('input', () => { clearTimeout(tpl._t); tpl._t = setTimeout(refreshPreview, 300); });

  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(form);
    d.reminder_enabled = d.reminder_enabled ? '1' : '0';
    const r = await guard(() => put('/api/settings', d));
    if (r) { state.currency = r.settings.currency; state.gym = r.settings.gym_name; toast('Settings saved'); }
  } },
  h('div', { class: 'card' }, h('h2', { class: 'tight' }, 'Gym'),
    h('div', { class: 'form-grid' },
      field('Gym name', input('gym_name', { value: s.gym_name, maxlength: 80 })),
      field('Currency symbol', input('currency', { value: s.currency, maxlength: 4 })),
      field('Country code for phone numbers', input('country_code', { value: s.country_code, maxlength: 4, inputmode: 'numeric' }), '91 for India. Added to 10-digit numbers.'),
      field('UPI ID for payments', input('upi_id', { value: s.upi_id, maxlength: 80, placeholder: 'gym@upi' }), 'Shown in reminders'),
      field('Fee due on day of month', input('due_day', { type: 'number', min: '1', max: '28', value: s.due_day }), 'After this day, an unpaid month counts as late'),
      field('“Inactive” after (days without a visit)', input('inactive_days', { type: 'number', min: '1', max: '365', value: s.inactive_days })))),
  h('div', { class: 'card' }, h('h2', { class: 'tight' }, 'Automatic payment reminders'),
    h('div', { class: 'callout' }, 'The message template below is what the Message button on Payments & dues pre-fills. The monthly auto-queue only prepares messages in the background and has no screen, so leave it off.'),
    h('div', { class: 'form-grid' },
      h('label', { class: 'switch full' }, h('input', { type: 'checkbox', name: 'reminder_enabled', checked: s.reminder_enabled === '1' }), 'Send reminders every month to members with pending dues'),
      field('Day of month', input('reminder_day', { type: 'number', min: '1', max: '28', value: s.reminder_day }), 'Default: the 10th'),
      field('Hour (0–23)', input('reminder_hour', { type: 'number', min: '0', max: '23', value: s.reminder_hour })),
      field('Channel', select('channel', [['whatsapp', 'WhatsApp'], ['sms', 'SMS']], s.channel)),
      h('div', { class: 'full' }, field('Message template', tpl, 'Placeholders: {name} {gym} {months} {total} {count} {upi}')),
      h('div', { class: 'full' }, h('b', {}, 'Preview'), preview))),
  h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save settings')));

  const planBox = h('div', { class: 'card gap-top' });
  function drawPlans(list) {
    clear(planBox);
    planBox.append(h('div', { class: 'card-head' }, h('h2', {}, 'Membership plans'), h('button', { class: 'btn', onclick: () => planForm(null) }, '+ Add plan')),
      list.length ? table(['Plan', 'Monthly fee', 'Active members', ''], list.map((p) => h('tr', {},
        h('td', {}, h('b', {}, p.name), p.active ? null : badge('Archived', 'neutral'), p.description ? h('small', { class: 'muted' }, ` ${p.description}`) : null),
        h('td', { class: 'num' }, money(p.monthly_fee)), h('td', {}, p.active_members),
        h('td', { class: 'right-actions' }, h('button', { class: 'btn sm', onclick: () => planForm(p) }, 'Edit'))))) : empty('Add plans like Monthly, Quarterly, Student…'));
  }

  function planForm(p) {
    let close;
    const f = h('form', { class: 'form-grid', onsubmit: async (e) => {
      e.preventDefault();
      const d = formData(f);
      const r = await guard(() => (p ? put(`/api/plans/${p.id}`, d) : post('/api/plans', d)));
      if (!r) return;
      close(); toast('Plan saved');
      drawPlans(await get('/api/plans'));
    } },
    h('div', { class: 'full' }, field('Plan name', input('name', { required: true, maxlength: 60, value: p?.name || '' }))),
    field('Monthly fee', input('monthly_fee', { type: 'number', min: '0', step: '0.01', required: true, value: p?.monthly_fee ?? '' }), 'Changing it only affects members you assign afterwards'),
    field('Description', input('description', { maxlength: 200, value: p?.description || '' })),
    p ? h('label', { class: 'switch full' }, h('input', { type: 'checkbox', name: 'active', checked: Boolean(p.active) }), 'Available for new members') : null,
    h('div', { class: 'full actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save plan')));
    close = openModal(p ? `Edit ${p.name}` : 'New plan', f);
  }
  drawPlans(plans);

  const pw = h('form', { class: 'form-grid', onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(pw);
    if (await guard(() => post('/api/auth/password', d))) { toast('Password changed. Other sessions were signed out.'); pw.reset(); }
  } },
  field('Current password', input('current_password', { type: 'password', required: true, autocomplete: 'current-password' })),
  field('New password', input('new_password', { type: 'password', required: true, minlength: 10, autocomplete: 'new-password' }), 'At least 10 characters'),
  h('div', { class: 'full actions' }, h('button', { class: 'btn', type: 'submit' }, 'Change password')));

  const tools = h('div', { class: 'card gap-top' }, h('h2', { class: 'tight' }, 'Phone reminder and backup'),
    h('p', { class: 'muted' }, 'iPhones cannot receive scheduled notifications from a web app. Add the monthly event to your Calendar: it alerts you on the reminder day, then open Payments & dues and tap Message next to each member who owes.'),
    h('div', { class: 'actions' },
      h('a', { class: 'btn', href: '/api/calendar/reminder.ics' }, 'Add monthly reminder to Calendar'),
      h('a', { class: 'btn', href: '/api/backup', download: '' }, 'Download backup (JSON)')));

  root.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Settings'), h('p', {}, 'Gym details, reminder schedule, plans and account.'))),
    form, tools, planBox, h('div', { class: 'card gap-top' }, h('h2', { class: 'tight' }, 'Owner account'), pw));
  refreshPreview();
}
