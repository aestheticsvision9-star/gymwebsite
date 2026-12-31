// Tiny UI toolkit. Everything is built with DOM APIs / textContent, so user data can never become markup (no XSS).

export function h(tag, attrs, ...children) {
  const el = tag.startsWith('svg:')
    ? document.createElementNS('http://www.w3.org/2000/svg', tag.slice(4))
    : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const svg = (tag, attrs, ...c) => h(`svg:${tag}`, attrs, ...c);
export const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };

// ---------- API ----------
export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'gym-ui' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/')) window.dispatchEvent(new Event('session-expired'));
    throw new ApiError(res.status, (data && data.error) || 'Request failed');
  }
  return data;
}
export const get = (u) => api('GET', u);
export const post = (u, b = {}) => api('POST', u, b);
export const put = (u, b = {}) => api('PUT', u, b);
export const del = (u) => api('DELETE', u, {});

export const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== '' && v !== null && v !== undefined) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};

// ---------- formatting ----------
export const state = { currency: '₹', gym: 'Gym' };

export const money = (n) => `${state.currency}${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const fmtDate = (d) => {
  if (!d) return '–';
  const [y, m, day] = d.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, day).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};
export const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–');
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
export const initials = (name) => name.split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase();

// ---------- feedback ----------
export function toast(message, kind = 'ok') {
  const t = h('div', { class: `toast ${kind}`, role: kind === 'err' ? 'alert' : 'status' }, message);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3200);
}

export async function guard(fn) {
  try { return await fn(); } catch (e) { toast(e.message || 'Something went wrong', 'err'); return undefined; }
}

export function openModal(title, body, { wide = false } = {}) {
  const prevFocus = document.activeElement;
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const overlay = h('div', { class: 'overlay', onmousedown: (e) => { if (e.target === overlay) close(); } },
    h('div', { class: `modal${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'modal-head' }, h('h3', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, '✕')),
      h('div', { class: 'modal-body' }, body)));
  document.body.append(overlay);
  document.addEventListener('keydown', onKey);
  overlay.querySelector('input, select, textarea')?.focus();
  return close;
}

export function confirmBox(message, okLabel = 'Confirm', danger = false) {
  return new Promise((resolve) => {
    let close;
    const done = (v) => { close(); resolve(v); };
    close = openModal('Please confirm', h('div', {},
      h('p', {}, message),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: () => done(false) }, 'Cancel'),
        h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => done(true) }, okLabel))));
  });
}

// ---------- form helpers ----------
export function field(label, inputEl, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'lbl' }, label), inputEl, hint ? h('small', {}, hint) : null);
}
export const input = (name, o = {}) => h('input', { name, type: 'text', ...o });
export const select = (name, options, selected, o = {}) =>
  h('select', { name, ...o }, options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(selected ?? '') }, l)));

export function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    out[el.name] = el.type === 'checkbox' ? el.checked : el.value.trim();
  }
  return out;
}

export const badge = (text, kind = 'neutral') => h('span', { class: `badge ${kind}` }, text);

export function stat(label, value, sub, kind) {
  return h('div', { class: `stat ${kind || ''}` },
    h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value), sub ? h('div', { class: 'stat-sub' }, sub) : null);
}

export const empty = (text) => h('div', { class: 'empty' }, text);

// On phones each row becomes a small card (cell labels come from the headers). `scroll: true` keeps a wide grid scrolling sideways instead.
export function table(headers, rows, { scroll = false } = {}) {
  for (const tr of rows.flat(Infinity)) {
    if (!tr?.cells) continue;
    [...tr.cells].forEach((td, i) => {
      if (headers[i]) td.setAttribute('data-label', headers[i]);
      if (!scroll) td.replaceChildren(h('span', { class: 'cv' }, [...td.childNodes]));
    });
  }
  return h('div', { class: 'table-wrap' }, h('table', { class: scroll ? null : 'stack' },
    h('thead', {}, h('tr', {}, headers.map((x) => h('th', {}, x)))),
    h('tbody', {}, rows)));
}

export function debounce(fn, ms = 250) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// ---------- charts (inline SVG, no libraries) ----------
export function barChart(data, { keys, colors, height = 190 }) {
  const w = 560; const pad = { l: 8, r: 8, t: 12, b: 26 };
  const max = Math.max(1, ...data.flatMap((d) => keys.map((k) => d[k])));
  const bw = (w - pad.l - pad.r) / data.length;
  const g = svg('svg', { viewBox: `0 0 ${w} ${height}`, class: 'chart', role: 'img', 'aria-label': 'Monthly income chart' });
  data.forEach((d, i) => {
    const x0 = pad.l + i * bw;
    const sub = (bw - 16) / keys.length;
    keys.forEach((k, j) => {
      const hgt = ((height - pad.t - pad.b) * d[k]) / max;
      g.append(svg('rect', {
        x: x0 + 8 + j * sub, y: height - pad.b - hgt, width: Math.max(2, sub - 3), height: hgt, rx: 3, fill: colors[j],
      }, svg('title', {}, `${d.label} · ${k}: ${money(d[k])}`)));
    });
    g.append(svg('text', { x: x0 + bw / 2, y: height - 8, 'text-anchor': 'middle', class: 'axis' }, d.label.split(' ')[0]));
  });
  return g;
}
