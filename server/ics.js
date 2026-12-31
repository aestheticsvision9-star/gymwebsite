'use strict';
// iCalendar file with a monthly repeating event + alarm. Times are "floating" (device local time).

const p2 = (n) => String(n).padStart(2, '0');
const local = (d) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}T${p2(d.getHours())}${p2(d.getMinutes())}00`;
const utc = (d) => `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}T${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}Z`;
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** RFC 5545 line folding at 75 octets (continuation lines start with a space). */
function fold(line) {
  const out = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

function reminderIcs(settings, now = new Date()) {
  const day = Math.min(28, Math.max(1, Number(settings.reminder_day) || 10));
  const hour = Math.min(23, Math.max(0, Number(settings.reminder_hour) || 9));
  let start = new Date(now.getFullYear(), now.getMonth(), day, hour, 0, 0);
  if (start <= now) start = new Date(now.getFullYear(), now.getMonth() + 1, day, hour, 0, 0);
  const end = new Date(start.getTime() + 15 * 60000);
  const title = `${settings.gym_name}: send payment reminders`;
  const note = 'Open the Gym Manager app from your home screen, go to Payments & dues and tap Message next to each member.';
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Gym Manager//Reminder//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    'UID:gym-manager-monthly-reminder@gym-manager',
    `DTSTAMP:${utc(now)}`,
    `DTSTART:${local(start)}`,
    `DTEND:${local(end)}`,
    `RRULE:FREQ=MONTHLY;BYMONTHDAY=${day}`,
    `SUMMARY:${esc(title)}`,
    `DESCRIPTION:${esc(note)}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:PT0S',
    `DESCRIPTION:${esc(title)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].map(fold).join('\r\n');
}

module.exports = { reminderIcs, fold };
