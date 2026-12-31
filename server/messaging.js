'use strict';
const { getSettings, setSetting } = require('./settings');
const { computeDues } = require('./dues');
const { periodOf, dateStr, round2 } = require('./util');

const MAX_MONTHS_LISTED = 12;

function normalizePhone(phone, countryCode) {
  let d = String(phone || '').replace(/\D/g, '');
  if (!d) return '';
  d = d.replace(/^0+/, '');
  if (d.length <= 10 && countryCode) d = countryCode + d;
  return d;
}

function money(settings, n) {
  return `${settings.currency}${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function renderTemplate(tpl, vars) {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : `{${k}}`)).replace(/\n{3,}/g, '\n\n').trim();
}

function reminderText(db, member, dues, settings = getSettings(db)) {
  const shown = dues.pending.slice(0, MAX_MONTHS_LISTED);
  const lines = shown.map((p) => {
    const part = p.paid > 0 ? ` (balance of ${money(settings, p.amount)})` : '';
    return `• ${p.label}: ${money(settings, p.due)}${part}`;
  });
  if (dues.pending.length > shown.length) lines.push(`• …and ${dues.pending.length - shown.length} more month(s)`);
  let text = renderTemplate(settings.reminder_template, {
    name: member.name,
    gym: settings.gym_name,
    months: lines.join('\n'),
    total: money(settings, dues.total_due),
    count: String(dues.pending.length),
    upi: settings.upi_id || '-',
  });
  if (!settings.upi_id) text = text.replace(/^.*Pay via UPI: -.*\n?/m, '');
  return text;
}

// Messages are stored as "queued": the owner sends each one with a one-tap wa.me / sms: link from the Message dialog.
// `dispatcher` is a seam for tests (and for plugging in an automatic sender later).
const queueOnly = async () => ({ status: 'queued' });

async function sendMessage(db, member, kind, body, { channel, dispatcher = queueOnly } = {}) {
  const settings = getSettings(db);
  const ch = channel || settings.channel;
  const phone = normalizePhone(member.phone, settings.country_code);
  const now = new Date().toISOString();
  const ins = db.prepare(
    'INSERT INTO messages(member_id, kind, channel, phone, body, status, created_at) VALUES (?,?,?,?,?,?,?)',
  ).run(member.id, kind, ch, phone, body, 'queued', now);
  const mid = Number(ins.lastInsertRowid);
  if (!phone) {
    db.prepare("UPDATE messages SET status='failed', error=? WHERE id=?").run('Member has no valid phone number', mid);
    return { id: mid, status: 'failed' };
  }
  try {
    const r = await dispatcher(ch, phone, body);
    db.prepare('UPDATE messages SET status=?, sent_at=? WHERE id=?')
      .run(r.status, r.status === 'sent' ? new Date().toISOString() : null, mid);
    return { id: mid, status: r.status };
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', msg: 'message dispatch failed', message_id: mid, error: e.message }));
    db.prepare("UPDATE messages SET status='failed', error=? WHERE id=?").run('Delivery failed', mid);
    return { id: mid, status: 'failed' };
  }
}

/** Send a payment reminder to every active member with pending dues (or the supplied subset). */
async function sendDueReminders(db, { memberIds = null, now = new Date(), dispatcher } = {}) {
  const settings = getSettings(db);
  const dues = computeDues(db, now);
  const members = db.prepare("SELECT * FROM members WHERE status = 'active'").all()
    .filter((m) => (memberIds ? memberIds.includes(m.id) : true));
  const result = { sent: 0, queued: 0, failed: 0, skipped: 0, total_members: 0 };
  for (const m of members) {
    const d = dues.get(m.id);
    if (!d || d.total_due <= 0) { result.skipped++; continue; }
    result.total_members++;
    const r = await sendMessage(db, m, 'reminder', reminderText(db, m, d, settings), { dispatcher });
    result[r.status]++;
  }
  return result;
}

/** Runs the monthly reminder if today is on/after the configured day and it has not run this month yet. */
async function runScheduledReminders(db, now = new Date(), dispatcher) {
  const s = getSettings(db);
  if (s.reminder_enabled !== '1') return null;
  const period = periodOf(now);
  const day = Math.min(28, Math.max(1, Number(s.reminder_day) || 10));
  const hour = Math.min(23, Math.max(0, Number(s.reminder_hour) || 9));
  if (s.reminder_last_run === period) return null;
  if (now.getDate() < day || (now.getDate() === day && now.getHours() < hour)) return null;
  setSetting(db, 'reminder_last_run', period); // claim first so a slow run can never double-send
  const result = await sendDueReminders(db, { now, dispatcher });
  console.log(JSON.stringify({ level: 'info', msg: 'monthly reminders processed', date: dateStr(now), ...result }));
  return result;
}

module.exports = {
  normalizePhone, renderTemplate, reminderText, sendMessage, money, sendDueReminders,
  runScheduledReminders, round2,
};
