'use strict';
const { HttpError, str, oneOf } = require('../util');
const { EDITABLE, getSettings, setSetting } = require('../settings');
const msg = require('../messaging');
const { dumpTables } = require('../snapshot');
const { reminderIcs } = require('../ics');
const { dateStr } = require('../util');

module.exports = (router, { db, clock, Raw }) => {
  // one-tap "add monthly reminder to my calendar" (iPhone/Android/desktop calendars all open .ics files)
  router.get('/api/calendar/reminder.ics', () => new Raw(
    reminderIcs(getSettings(db), clock()), 'text/calendar; charset=utf-8',
    { 'Content-Disposition': 'attachment; filename="gym-reminder.ics"' },
  ));

  // full data export for your own backups (no password hashes or sessions)
  router.get('/api/backup', () => new Raw(
    JSON.stringify({ app: 'gym-manager', version: 1, exported_at: new Date().toISOString(), tables: dumpTables(db, { includePrivate: false }) }),
    'application/json; charset=utf-8',
    { 'Content-Disposition': `attachment; filename="gym-backup-${dateStr(clock())}.json"` },
  ));

  router.get('/api/settings', () => ({
    settings: getSettings(db),
    server_date: clock().toISOString(),
  }));

  router.put('/api/settings', ({ body }) => {
    const next = {};
    for (const k of EDITABLE) {
      if (body[k] === undefined) continue;
      next[k] = k === 'reminder_template'
        ? str(body, k, { required: true, max: 1500, label: 'Template' })
        : (str(body, k, { max: 200 }) ?? '');
    }
    const intIn = (k, lo, hi) => {
      if (next[k] === undefined) return;
      const n = Number(next[k]);
      if (!Number.isInteger(n) || n < lo || n > hi) throw new HttpError(400, `${k} must be between ${lo} and ${hi}`);
    };
    intIn('due_day', 1, 28); intIn('reminder_day', 1, 28); intIn('reminder_hour', 0, 23);
    intIn('inactive_days', 1, 365); intIn('checkin_warn_months', 0, 24);
    if (next.channel !== undefined) oneOf(next, 'channel', ['whatsapp', 'sms'], { required: true });
    if (next.reminder_enabled !== undefined) next.reminder_enabled = next.reminder_enabled === '1' ? '1' : '0';
    for (const [k, v] of Object.entries(next)) setSetting(db, k, v);
    return { settings: getSettings(db) };
  });

  // render the reminder with sample values so the owner can see what members will receive
  router.post('/api/settings/preview-template', ({ body }) => {
    const tpl = str(body, 'template', { required: true, max: 1500 });
    const s = getSettings(db);
    return {
      text: msg.renderTemplate(tpl, {
        name: 'Rahul Sharma', gym: s.gym_name,
        months: `• Oct 2026: ${s.currency}1,000\n• Nov 2026: ${s.currency}1,000`,
        total: `${s.currency}2,000`, count: '2', upi: s.upi_id || '-',
      }),
    };
  });
};
