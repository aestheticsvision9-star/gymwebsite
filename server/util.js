'use strict';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');
const dateStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const periodOf = (d = new Date()) => dateStr(d).slice(0, 7);

function addMonths(period, n) {
  const [y, m] = period.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
}

function monthLabel(period) {
  const [y, m] = period.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'short', year: 'numeric' });
}

function daysBetween(fromDate, toDate) {
  const a = fromDate.split('-').map(Number);
  const b = toDate.split('-').map(Number);
  return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 864e5);
}

function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const isPeriod = (s) => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

// ---- input validation (allow-list style; throws 400) ----
function str(body, key, { required = false, max = 200, min = 0, label = key } = {}) {
  let v = body?.[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw new HttpError(400, `${label} is required`);
    return null;
  }
  if (typeof v !== 'string' && typeof v !== 'number') throw new HttpError(400, `${label} is invalid`);
  v = String(v).trim();
  if (!v && required) throw new HttpError(400, `${label} is required`);
  if (v.length < min || v.length > max) throw new HttpError(400, `${label} must be ${min}-${max} characters`);
  return v || null;
}

function num(body, key, { required = false, min = 0, max = 1e9, label = key } = {}) {
  const v = body?.[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw new HttpError(400, `${label} is required`);
    return null;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${label} must be between ${min} and ${max}`);
  return round2(n);
}

function int(body, key, opts = {}) {
  const n = num(body, key, opts);
  if (n !== null && !Number.isInteger(n)) throw new HttpError(400, `${opts.label || key} must be a whole number`);
  return n;
}

function date(body, key, { required = false, label = key } = {}) {
  const v = str(body, key, { required, label, max: 10 });
  if (v !== null && !isDate(v)) throw new HttpError(400, `${label} must be a valid date (YYYY-MM-DD)`);
  return v;
}

function oneOf(body, key, allowed, { required = false, label = key } = {}) {
  const v = str(body, key, { required, label, max: 40 });
  if (v !== null && !allowed.includes(v)) throw new HttpError(400, `${label} must be one of: ${allowed.join(', ')}`);
  return v;
}

function id(value, label = 'id') {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `${label} is invalid`);
  return n;
}

function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // neutralise spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const toCsv = (rows, columns) =>
  [columns.join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(','))].join('\n');

module.exports = {
  HttpError, round2, pad, dateStr, periodOf, addMonths, monthLabel, daysBetween, isDate, isPeriod,
  str, num, int, date, oneOf, id, tx, toCsv,
};
