'use strict';

const assert = require('node:assert/strict');
const { cutMinutes, cutCost, formatMinutes } = require('../shared/units');
const { normalizeSettings } = require('../shared/settings');

// 6 m at 3000 mm/min is 2 min, plus 60 pierces of 0.5 s is 0.5 min.
assert.equal(cutMinutes(6000, 60, { cutSpeed: 3000, pierceTime: 0.5 }), 2.5);
assert.equal(cutMinutes(6000, 60, { cutSpeed: 0, pierceTime: 0.5 }), null);
assert.equal(cutMinutes(null, 60, { cutSpeed: 3000 }), null);
assert.equal(cutCost(2.5, 48), 2);
assert.equal(cutCost(2.5, 0), null);
assert.equal(cutCost(null, 48), null);

assert.equal(formatMinutes(2.5), '3 min');
assert.equal(formatMinutes(0.1), '1 min');
assert.equal(formatMinutes(125), '2 h 05 min');
assert.equal(formatMinutes(null), '—');

const defaults = normalizeSettings({});
assert.equal(defaults.cutSpeed, 0);
assert.equal(defaults.pierceTime, 0.5);
assert.equal(defaults.machineRate, 0);
assert.equal(normalizeSettings({ cutSpeed: -5, machineRate: '30' }).cutSpeed, 0);
assert.equal(normalizeSettings({ machineRate: '30' }).machineRate, 30);
// The select stores strings; values off the preset list fall back to the default.
assert.equal(normalizeSettings({ pierceTime: '0.1' }).pierceTime, 0.1);
assert.equal(normalizeSettings({ pierceTime: '0' }).pierceTime, 0);
assert.equal(normalizeSettings({ pierceTime: 0.3 }).pierceTime, 0.5);

console.log('cut time and cost tests passed');
