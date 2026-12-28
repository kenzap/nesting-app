'use strict';

const assert = require('node:assert/strict');
const { cutMinutes, cutCost, formatMinutes, formatCutCost } = require('../shared/units');
const { normalizeSettings, COST_CURRENCIES } = require('../shared/settings');

// 6 m at 3000 mm/min is 2 min, plus 60 pierces of 0.5 s is 0.5 min.
assert.equal(cutMinutes(6000, 60, { cutSpeed: 3000, pierceTime: 0.5 }), 2.5);
assert.equal(cutMinutes(6000, 60, { cutSpeed: 3000, pierceTime: 0.5, passes: 2 }), 4.5, 'each pass cuts the length again');
assert.equal(cutMinutes(6000, 60, { cutSpeed: 0, pierceTime: 0.5 }), null);
assert.equal(cutMinutes(null, 60, { cutSpeed: 3000 }), null);
assert.equal(cutCost(2.5, 48), 2);
assert.equal(cutCost(2.5, 0), null);
assert.equal(cutCost(null, 48), null);

assert.equal(formatMinutes(0), '0 s');
assert.equal(formatMinutes(0.001), '<1 s');
assert.equal(formatMinutes(2.5), '2 min 30 s');
assert.equal(formatMinutes(0.1), '6 s');
assert.equal(formatMinutes(59.6 / 60), '1 min');
assert.equal(formatMinutes(61 / 60), '1 min 1 s');
assert.equal(formatMinutes(3599.8 / 60), '1 h 00 min');
assert.equal(formatMinutes(60.01), '1 h 00 min');
assert.equal(formatMinutes(60.9), '1 h 01 min');
assert.equal(formatMinutes(125), '2 h 05 min');
assert.equal(formatMinutes(null), '—');
assert.equal(formatCutCost(null, 'USD'), '—');
assert.equal(formatCutCost(10, ''), '10.00');
assert.equal(formatCutCost(10, 'EUR', 'en'), '€10.00');
assert.equal(formatCutCost(10, 'USD', 'en'), '$10.00');
assert.equal(formatCutCost(10, 'SGD', 'en'), 'S$10.00');
assert.equal(formatCutCost(10, 'SGD', 'en-SG'), 'S$10.00');
assert.match(formatCutCost(10.5, 'SGD', 'de'), /10,50\s*S\$/);
assert.equal(formatCutCost(10, 'JPY', 'en'), '¥10');
assert.match(formatCutCost(10.5, 'EUR', 'de'), /10,50\s*€/);
for (const costCurrency of COST_CURRENCIES) {
  assert.equal(normalizeSettings({ costCurrency }).costCurrency, costCurrency);
  assert.ok(formatCutCost(10, costCurrency));
}
assert.equal(normalizeSettings({ costCurrency: 'bogus' }).costCurrency, '');

const defaults = normalizeSettings({});
assert.equal(defaults.costCurrency, '');
// Machines take these over from older versions, so saving keeps them.
assert.equal(normalizeSettings({ cutSpeed: 7000 }).cutSpeed, 7000);

console.log('cut time and cost tests passed');
