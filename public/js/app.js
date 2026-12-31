import { h, clear, get, post, state, toast, field, input, formData, guard } from './ui.js';
import { dashboard } from './pages/dashboard.js';
import { members } from './pages/members.js';
import { dues } from './pages/dues.js';
import { checkin } from './pages/checkin.js';
import { store } from './pages/store.js';
import { settings } from './pages/settings.js';
import { signups } from './pages/signups.js';

const ROUTES = [
  { id: 'dashboard', label: '📊 Dashboard', render: dashboard, group: 'Gym' },
  { id: 'signups', label: '🆕 New members', render: signups, group: 'Gym', badge: 'signups' },
  { id: 'members', label: '👥 Members', render: members, group: 'Gym' },
  { id: 'dues', label: '💰 Payments & dues', render: dues, group: 'Gym', badge: 'dues' },
  { id: 'checkin', label: '✅ Check-in', render: checkin, group: 'Gym' },
  { id: 'store', label: '🛒 Supplement store', render: store, group: 'Store' },
  { id: 'settings', label: '⚙️ Settings', render: settings, group: 'Admin' },
];

const root = document.getElementById('app');
let badges = { dues: 0, signups: 0 };

function currentRoute() {
  const id = location.hash.replace(/^#\/?/, '').split('?')[0] || 'dashboard';
  return ROUTES.find((r) => r.id === id) || ROUTES[0];
}

async function start() {
  let status;
  try { status = await get('/api/auth/status'); } catch { root.textContent = 'Cannot reach the server.'; return; }
  if (!status.user) return showAuth(status.setup_required, status.setup_key_required);
  const s = await get('/api/settings');
  state.currency = s.settings.currency || '₹';
  state.gym = s.settings.gym_name || 'Gym';
  document.title = `${state.gym} · Gym Manager`;
  showShell(status.user);
}

function showAuth(setup, needsKey = false) {
  clear(root);
  const err = h('p', { class: 'muted', role: 'alert' });
  const form = h('form', { class: 'form-grid', autocomplete: 'on', onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(form);
    try {
      await post(setup ? '/api/auth/setup' : '/api/auth/login', d);
      start();
    } catch (ex) { err.textContent = ex.message; }
  } },
  setup && needsKey ? field('Setup key', input('setup_key', { type: 'password', required: true, maxlength: 200, autocomplete: 'off' }), 'The SETUP_KEY you saved in your Netlify settings') : null,
  setup ? field('Gym name', input('gym_name', { required: true, maxlength: 80, placeholder: 'Iron Paradise Fitness' })) : null,
  field('Username', input('username', { required: true, autocomplete: 'username', minlength: 3 })),
  field('Password', input('password', { type: 'password', required: true, minlength: setup ? 10 : 1, autocomplete: setup ? 'new-password' : 'current-password' }), setup ? 'At least 10 characters' : null),
  err,
  h('button', { class: 'btn primary', type: 'submit' }, setup ? 'Create owner account' : 'Sign in'));
  root.append(h('div', { class: 'auth' }, h('div', { class: 'card' },
    h('h1', {}, '🏋️ Gym Manager'),
    h('p', { class: 'muted' }, setup ? 'Welcome! Create the owner account to get started.' : 'Sign in to manage your gym.'),
    form)));
}

function showShell(user) {
  clear(root);
  const nav = h('nav', { class: 'nav', 'aria-label': 'Main' });
  const side = h('aside', { class: 'side' },
    h('div', { class: 'brand' }, h('div', { class: 'logo' }, '🏋️'), h('span', { class: 'name' }, state.gym)),
    nav, h('div', { class: 'spacer' }),
    h('div', { class: 'muted signed-in' }, `Signed in as ${user.username}`),
    h('button', { class: 'link', onclick: async () => { await guard(() => post('/api/auth/logout')); start(); } }, 'Sign out'));
  const main = h('main', { class: 'main', id: 'main' });
  // tapping the dimmed page closes the phone menu
  main.addEventListener('click', (e) => { if (side.classList.contains('open') && !e.target.closest('.menu-btn')) { e.preventDefault(); e.stopPropagation(); side.classList.remove('open'); } }, true);
  root.append(h('div', { class: 'shell' }, side, main));

  function drawNav() {
    clear(nav);
    let last = '';
    const cur = currentRoute();
    for (const r of ROUTES) {
      if (r.group !== last) { nav.append(h('div', { class: 'nav-group' }, r.group)); last = r.group; }
      const n = r.badge ? badges[r.badge] : 0;
      nav.append(h('a', { href: `#/${r.id}`, 'aria-current': r.id === cur.id ? 'page' : null, onclick: () => side.classList.remove('open') },
        r.label, n > 0 ? h('span', { class: 'count' }, n) : null));
    }
  }

  async function refreshBadges() {
    const d = await get('/api/dashboard').catch(() => null);
    if (d) { badges = { dues: d.dues.members, signups: d.signups_waiting }; drawNav(); }
  }

  let token = 0;
  async function render() {
    const my = ++token;
    drawNav();
    clear(main);
    const r = currentRoute();
    const menu = h('button', { class: 'btn menu-btn', 'aria-label': 'Menu', onclick: () => side.classList.toggle('open') }, '☰ Menu');
    main.append(menu);
    const body = h('div', {});
    main.append(body);
    try {
      await r.render(body, { refresh: refreshBadges });
    } catch (e) {
      if (my === token) body.append(h('div', { class: 'callout bad' }, e.message || 'Failed to load'));
    }
    refreshBadges();
    main.focus?.();
  }

  window.onhashchange = render;
  render();
}

window.addEventListener('session-expired', () => { toast('Session expired. Please sign in again.', 'err'); start(); });
start();
