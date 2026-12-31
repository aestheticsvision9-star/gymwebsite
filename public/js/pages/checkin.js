import { h, clear, get, post, money, badge, guard, debounce, qs } from '../ui.js';

export async function checkin(root, { refresh }) {
  const results = h('div', { class: 'results' });
  const outcome = h('div', {});
  const todayList = h('div', {});

  async function loadToday() {
    const rows = await get('/api/checkins/today');
    clear(todayList);
    todayList.append(h('h2', {}, `Today (${rows.length})`),
      rows.length
        ? h('ul', { class: 'list' }, rows.map((r) => h('li', {},
          h('span', {}, r.name, h('small', { class: 'muted' }, ` ${r.code}`)),
          h('span', { class: 'muted' }, new Date(r.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })))))
        : h('p', { class: 'muted' }, 'No one has checked in yet.'));
  }

  const search = h('input', {
    type: 'search', class: 'big-search', placeholder: 'Type name, phone or member ID…', 'aria-label': 'Find member', autocomplete: 'off',
    oninput: debounce(async (e) => {
      const q = e.target.value.trim();
      clear(results);
      if (q.length < 2) return;
      const rows = await guard(() => get(`/api/members${qs({ q, status: 'active' })}`));
      (rows || []).slice(0, 8).forEach((m) => results.append(h('button', { onclick: () => go(m) },
        h('span', {}, h('b', {}, m.name), ` ${m.code}`), m.total_due > 0 ? badge(`Owes ${money(m.total_due)}`, 'bad') : badge('Paid up', 'ok'))));
      if (rows && !rows.length) results.append(h('p', { class: 'muted' }, 'No active member found.'));
    }, 200),
  });

  async function go(m) {
    const r = await guard(() => post('/api/checkins', { member_id: m.id }));
    if (!r) return;
    clear(results); clear(outcome); search.value = '';
    const owes = r.total_due > 0;
    outcome.append(h('div', { class: `checkin-result ${owes ? (r.days_late > 0 ? 'bad' : 'warn') : 'ok'}`, role: 'status' },
      h('h2', {}, `${r.already ? 'Already checked in today · ' : 'Welcome, '}${r.name}`),
      owes
        ? h('p', {}, `⚠️ Pending: ${money(r.total_due)} for ${r.months_pending} month(s)${r.days_late > 0 ? ` (${r.days_late} days late)` : ''}. Please collect at the desk.`)
        : h('p', {}, '✅ Membership is up to date.'),
      owes ? h('a', { class: 'btn sm primary', href: '#/dues' }, 'Go to payments') : null));
    loadToday();
    refresh?.();
    search.focus();
  }

  root.append(
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Check-in'), h('p', {}, 'Log attendance at the front desk. Overdue members are flagged instantly.'))),
    h('div', { class: 'split' }, h('div', { class: 'card' }, search, results, outcome), h('div', { class: 'card' }, todayList)));
  await loadToday();
  search.focus();
}
