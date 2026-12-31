'use strict';
// Online "Join now" membership forms. The public form POSTs to /api/join and is stored with approved = 0.
// The owner reviews it in the admin "New members" tab; approving it creates the real member.
const { HttpError, str, num, date, oneOf, id, dateStr, tx, isDate } = require('../util');
const { sha256 } = require('../auth');
const { parseAddons, addonLabels, addonMonthly, addonTotal } = require('../addons');
const msg = require('../messaging');
const { assertCanRegister } = require('../phones');
const { pushToOwner } = require('../push');
const { getSettings } = require('../settings');

// keep in sync with the package list in public/join/index.html; cardio / personal training are add-ons (../addons.js)
const PACKAGES = {
  admission_first_month: { label: 'Admission + 1st Month', amount: 1500, monthly: 500, months: 1 },
  // multi-month packages: Rs. 1000 admission + the months price
  months_3: { label: '3 months package + admission', amount: 1000 + 1200, monthly: 500, months: 3 },
  months_6: { label: '6 months package (1 month free) + admission', amount: 1000 + 2500, monthly: 500, months: 6 },
  months_12: { label: '12 months package (2 months free) + admission', amount: 1000 + 5000, monthly: 500, months: 12 },
};
// packages that older forms may still carry
const OLD_LABELS = { monthly_regular: 'Monthly — Regular', monthly_cardio: 'Monthly — Cardio Session', personal_training: 'Personal Training add-on' };
const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Not sure'];
const PHONE_RX = /^\+?[0-9][0-9\s-]{6,17}$/;
const MAX_PENDING = 300;
const MAX_PER_IP_PER_HOUR = 3; // generous because everyone on the gym's Wi-Fi shares one address

function phone(body, key, label) {
  const v = str(body, key, { required: true, max: 20, label });
  if (!PHONE_RX.test(v)) throw new HttpError(400, `${label} is invalid`);
  return v;
}

const withPackage = (r) => {
  const p = PACKAGES[r.package];
  return {
    ...r,
    package_label: p?.label || OLD_LABELS[r.package] || r.package,
    addon_labels: addonLabels(r.addons),
    // package price plus the add-ons for the months it covers
    package_amount: p ? p.amount + addonTotal(r.addons, p.months) : 0,
    monthly_suggested: p ? p.monthly + addonMonthly(r.addons) : null,
  };
};

// one line of text: user-typed values must not be able to add their own lines or fake fields
const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

// The push goes through the public ntfy.sh relay, so it carries no phone number, address or health details; the full form is in the admin app.
function ownerAlertText(db, s) {
  const gym = getSettings(db);
  const w = withPackage(s);
  return [
    `${oneLine(s.name)} has requested to join ${gym.gym_name}.`,
    `Package: ${w.package_label}${w.addon_labels.length ? ` + ${w.addon_labels.join(' + ')}` : ''}`,
    `Total: ${msg.money(gym, w.package_amount)} · Start: ${s.admission_date}`,
    'Open the admin app → New members to review.',
  ].join('\n');
}

function welcomeText(db, s, code) {
  const gym = getSettings(db);
  return [
    `Hi ${oneLine(s.name)}, you have successfully registered at ${gym.gym_name}! 🎉`,
    '',
    `Member ID: ${code}`,
    '',
    'See you at the gym! 💪',
  ].join('\n');
}

module.exports = (router, { db, clock, notifier = pushToOwner }) => {
  // ---------- public: submit the form ----------
  router.post('/api/join', async ({ body, ip }) => {
    if (body.website) return { ok: true }; // hidden field that only bots fill in; pretend it worked
    const now = clock();
    const dob = date(body, 'dob', { required: true, label: 'Date of birth' });
    const year = Number(dob.slice(0, 4));
    if (year < 1920 || year > now.getFullYear() - 8) throw new HttpError(400, 'Date of birth is invalid');
    const admission = date(body, 'admission_date', { required: true, label: 'Admission date' });
    if (admission < dateStr(new Date(now.getTime() - 30 * 864e5)) || admission > dateStr(new Date(now.getTime() + 365 * 864e5))) {
      throw new HttpError(400, 'Admission date is out of range');
    }
    const f = {
      name: str(body, 'name', { required: true, max: 100, label: 'Name' }),
      father_name: str(body, 'father_name', { required: true, max: 100, label: "Father's name" }),
      address: str(body, 'address', { required: true, max: 250, label: 'Address' }),
      gender: oneOf(body, 'gender', ['male', 'female'], { required: true, label: 'Gender' }),
      dob,
      blood_group: oneOf(body, 'blood_group', BLOOD_GROUPS, { label: 'Blood group' }),
      height_cm: num(body, 'height_cm', { required: true, min: 50, max: 260, label: 'Height' }),
      weight_kg: num(body, 'weight_kg', { required: true, min: 20, max: 400, label: 'Weight' }),
      admission_date: admission,
      phone: phone(body, 'phone', 'Contact number'),
      emergency_phone: phone(body, 'emergency_phone', 'Emergency contact number'),
      emergency_contact: str(body, 'emergency_contact', { required: true, max: 120, label: 'Emergency contact name & relation' }),
      health_issues: oneOf(body, 'health_issues', ['yes', 'no'], { required: true, label: 'Health issues' }),
      health_details: str(body, 'health_details', { max: 300, label: 'Health details' }),
      pt_required: oneOf(body, 'pt_required', ['yes', 'no'], { required: true, label: 'Personal training' }),
      package: oneOf(body, 'package', Object.keys(PACKAGES), { required: true, label: 'Package' }),
      addons: parseAddons(body),
      payment_ref: str(body, 'payment_ref', { required: true, min: 6, max: 80, label: 'Transaction ID' }),
      signature: str(body, 'signature', { required: true, min: 2, max: 100, label: 'Signature' }),
    };
    if (body.agreed !== true) throw new HttpError(400, 'Please accept the rules and regulations');

    const ipHash = sha256(String(ip || 'unknown'));
    const since = new Date(now.getTime() - 3600e3).toISOString();
    if (db.prepare('SELECT COUNT(*) AS c FROM signups WHERE ip_hash = ? AND created_at > ?').get(ipHash, since).c >= MAX_PER_IP_PER_HOUR) {
      throw new HttpError(429, 'Too many submissions. Please try again later.');
    }
    if (db.prepare("SELECT COUNT(*) AS c FROM signups WHERE status = 'pending'").get().c >= MAX_PENDING) {
      throw new HttpError(503, 'We cannot take more forms right now. Please call the gym.');
    }
    assertCanRegister(db, f.phone);
    if (db.prepare("SELECT 1 FROM signups WHERE status = 'pending' AND phone = ?").get(f.phone)) {
      throw new HttpError(409, 'A form with this contact number is already waiting for approval.');
    }

    db.prepare(
      `INSERT INTO signups(status, approved, name, father_name, address, gender, dob, blood_group, height_cm, weight_kg,
         admission_date, phone, emergency_phone, emergency_contact, health_issues, health_details, pt_required,
         package, addons, payment_ref, agreed, signature, ip_hash, created_at)
       VALUES ('pending',0,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)`,
    ).run(f.name, f.father_name, f.address, f.gender, f.dob, f.blood_group, f.height_cm, f.weight_kg, f.admission_date,
      f.phone, f.emergency_phone, f.emergency_contact, f.health_issues, f.health_details, f.pt_required,
      f.package, f.addons, f.payment_ref, f.signature, ipHash, now.toISOString());
    await notifier('New gym sign-up', ownerAlertText(db, f));
    return { ok: true };
  }, { public: true });

  // ---------- admin ----------
  router.get('/api/signups', ({ query }) => {
    const status = query.status && ['pending', 'approved', 'rejected'].includes(query.status) ? query.status : null;
    const rows = db.prepare(
      `SELECT id, status, approved, name, father_name, address, gender, dob, blood_group, height_cm, weight_kg, admission_date,
         phone, emergency_phone, emergency_contact, health_issues, health_details, pt_required, package, addons, payment_ref,
         signature, member_id, created_at, decided_at
       FROM signups ${status ? 'WHERE status = ?' : ''} ORDER BY id DESC LIMIT 500`,
    ).all(...(status ? [status] : []));
    return rows.map(withPackage);
  });

  router.post('/api/signups/:id/approve', ({ params, body }) => {
    const sid = id(params.id);
    const s = db.prepare('SELECT * FROM signups WHERE id = ?').get(sid);
    if (!s) throw new HttpError(404, 'Form not found');
    if (s.status === 'approved') throw new HttpError(409, 'Already approved');
    assertCanRegister(db, s.phone);
    const plan_id = body.plan_id ? id(body.plan_id, 'Plan') : null;
    const plan = plan_id ? db.prepare('SELECT monthly_fee FROM plans WHERE id = ?').get(plan_id) : null;
    if (plan_id && !plan) throw new HttpError(400, 'Plan not found');
    let fee = num(body, 'monthly_fee', { label: 'Monthly fee' });
    if (fee === null) fee = plan ? plan.monthly_fee : withPackage(s).monthly_suggested;
    if (fee === null || fee === undefined) throw new HttpError(400, 'Monthly fee is required');
    const joinDate = date(body, 'join_date', { label: 'Join date' }) || s.admission_date;
    if (!isDate(joinDate)) throw new HttpError(400, 'Join date is invalid');
    const first = num(body, 'initial_payment', { label: 'Amount received' });
    const method = oneOf(body, 'initial_method', ['cash', 'upi', 'card', 'bank']) || 'cash';
    const notes = [
      `Package: ${PACKAGES[s.package]?.label || OLD_LABELS[s.package] || s.package}`,
      s.payment_ref ? `Payment ref: ${s.payment_ref}` : null,
    ].filter(Boolean).join('. ');

    const memberId = tx(db, () => {
      const nowIso = new Date().toISOString();
      const r = db.prepare(
        `INSERT INTO members(name, phone, gender, dob, address, emergency_name, emergency_phone, join_date,
           plan_id, monthly_fee, status, billing_start, notes, created_at,
           father_name, blood_group, height_cm, weight_kg, health_issues, health_details, pt_required, addons)
         VALUES (?,?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(s.name, s.phone, s.gender, s.dob, s.address, s.emergency_contact, s.emergency_phone, joinDate,
        plan_id, fee, joinDate.slice(0, 7), notes, nowIso,
        s.father_name, s.blood_group, s.height_cm, s.weight_kg, s.health_issues, s.health_details, s.pt_required, s.addons);
      const mid = Number(r.lastInsertRowid);
      db.prepare('UPDATE members SET code = ? WHERE id = ?').run(`GM${String(mid).padStart(4, '0')}`, mid);
      if (first && first > 0) {
        db.prepare('INSERT INTO payments(member_id, amount, method, paid_on, note, created_at) VALUES (?,?,?,?,?,?)')
          .run(mid, first, method, joinDate, 'Paid at registration', nowIso);
      }
      db.prepare("UPDATE signups SET status = 'approved', approved = 1, member_id = ?, decided_at = ? WHERE id = ?").run(mid, nowIso, sid);
      return mid;
    });
    // the admin app shows this text right away with WhatsApp / SMS buttons
    const code = `GM${String(memberId).padStart(4, '0')}`;
    return {
      id: memberId,
      welcome: { text: welcomeText(db, s, code), phone: msg.normalizePhone(s.phone, getSettings(db).country_code) },
    };
  });

  router.post('/api/signups/:id/reject', ({ params }) => {
    const sid = id(params.id);
    const s = db.prepare('SELECT status FROM signups WHERE id = ?').get(sid);
    if (!s) throw new HttpError(404, 'Form not found');
    if (s.status === 'approved') throw new HttpError(409, 'Already approved');
    db.prepare("UPDATE signups SET status = 'rejected', approved = 0, decided_at = ? WHERE id = ?").run(new Date().toISOString(), sid);
    return { ok: true };
  });

  router.delete('/api/signups/:id', ({ params }) => {
    const sid = id(params.id);
    const s = db.prepare('SELECT status FROM signups WHERE id = ?').get(sid);
    if (!s) throw new HttpError(404, 'Form not found');
    if (s.status === 'approved') throw new HttpError(409, 'Approved forms are kept as a record');
    db.prepare('DELETE FROM signups WHERE id = ?').run(sid);
    return { ok: true };
  });
};

module.exports.PACKAGES = PACKAGES;
