'use strict';
// Optional extras a member can take on top of the regular monthly membership.
// Stored as a comma-separated list of keys (e.g. "cardio,pt") in members.addons / signups.addons.
// Forms send one boolean checkbox per add-on: addon_cardio, addon_pt.
const ADDONS = {
  cardio: { label: 'Cardio Session', amount: 200, perMonth: true },
  pt: { label: 'Personal Training', amount: 2000, perMonth: false },
};

function parseAddons(body) {
  const keys = Object.keys(ADDONS).filter((k) => body[`addon_${k}`] === true);
  return keys.length ? keys.join(',') : null;
}

const addonKeys = (stored) => (stored ? stored.split(',').filter((k) => ADDONS[k]) : []);
const addonLabels = (stored) => addonKeys(stored).map((k) => ADDONS[k].label);
// extra monthly fee that comes with the add-ons (cardio only)
const addonMonthly = (stored) => addonKeys(stored).reduce((sum, k) => sum + (ADDONS[k].perMonth ? ADDONS[k].amount : 0), 0);
// one-off total for a package covering `months` months
const addonTotal = (stored, months) => addonKeys(stored).reduce((sum, k) => sum + ADDONS[k].amount * (ADDONS[k].perMonth ? months : 1), 0);

module.exports = { ADDONS, parseAddons, addonKeys, addonLabels, addonMonthly, addonTotal };
