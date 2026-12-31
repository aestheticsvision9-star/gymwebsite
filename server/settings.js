'use strict';

const DEFAULT_REMINDER_TEMPLATE = [
  'Hi {name}, this is a friendly reminder from {gym}.',
  'Your membership payment is pending for:',
  '{months}',
  'Total due: {total}',
  'Pay via UPI: {upi}',
  'Please clear it at the earliest. Thank you!',
].join('\n');

const DEFAULTS = {
  gym_name: 'My Gym',
  currency: '₹',
  country_code: '91',
  upi_id: '',
  due_day: '1',
  reminder_enabled: '1',
  reminder_day: '10',
  reminder_hour: '9',
  reminder_template: DEFAULT_REMINDER_TEMPLATE,
  reminder_last_run: '',
  channel: 'whatsapp',
  checkin_warn_months: '2',
  inactive_days: '14',
};

// keys the owner may change through the API (reminder_last_run is system managed)
const EDITABLE = Object.keys(DEFAULTS).filter((k) => k !== 'reminder_last_run');

function getSettings(db) {
  const out = { ...DEFAULTS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}

function setSetting(db, key, value) {
  db.prepare(
    'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, String(value));
}

module.exports = { DEFAULTS, EDITABLE, getSettings, setSetting };
