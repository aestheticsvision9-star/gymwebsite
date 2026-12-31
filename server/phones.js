'use strict';
const { HttpError } = require('./util');

// compare numbers by their last 10 digits, so "+91 96133 34906" and "9613334906" are the same person
const tail = (p) => String(p || '').replace(/\D/g, '').slice(-10);

/**
 * A number can only be registered again once its member has "left" or has been deleted.
 * Active and paused members block it (a paused member is resumed by the admin, not by a new form).
 */
function assertCanRegister(db, phone) {
  const t = tail(phone);
  if (t.length < 7) return;
  const hit = db.prepare("SELECT phone, status FROM members WHERE status IN ('active','paused')").all()
    .find((m) => tail(m.phone) === t);
  if (!hit) return;
  throw new HttpError(409, hit.status === 'paused'
    ? 'This number belongs to a paused membership. The gym will resume it for you; please contact the gym.'
    : 'This number is already registered as a member.');
}

module.exports = { assertCanRegister, tail };
