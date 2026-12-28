'use strict';

// Numbers on screen and in reports follow the computer's region; what is
// saved, exported or put in a number input keeps the dot.
const assert = require('node:assert/strict');
const units = require('../shared/units');

const seen = () => [units.formatLength(1234.5), units.formatDimensions(1.5, 2, { system: 'metric' }), units.formatLongLength(12340), units.localNumber(0.25)];
const dot = ['1234.5 mm', '1.5 × 2 mm', '12.34 m', '0.25'], comma = ['1234,5 mm', '1,5 × 2 mm', '12,34 m', '0,25'];
assert.deepEqual(seen(), dot, 'before the region is known');

for (const [locale, country, expected] of [
  ['en-US@rg=lvzzzz', 'LV', comma], ['en-US', 'US', dot], ['en-GB', 'GB', dot], ['de-DE', 'DE', comma], ['en-US', 'BR', comma],
  ['de-DE', 'US', dot], ['de-CH', 'CH', dot], ['fr-CH', 'CH', comma], ['es-MX', 'MX', dot], ['es-ES', 'ES', comma], ['ar-EG', 'EG', dot],
  ['ja-JP', 'JP', dot], ['zh-Hans-CN', 'CN', dot], ['hi-IN', 'IN', dot], ['pl_PL', '', comma], ['en', '', dot], ['nonsense!', '??', dot], [undefined, undefined, dot],
]) {
  units.setRegion(locale, country);
  assert.deepEqual(seen(), expected, `${locale} in ${country}`);
}

units.setRegion('en-US', 'LV');
assert.equal(units.formatInputLength(1.5), '1.5', 'for an input');
assert.equal(units.formatLength(25.4 * 3.125, { system: 'imperial' }), '3,125 in');
assert.equal(units.formatCutLength(0, 'metric'), '0,00 m');
assert.equal(units.formatLength(NaN), '—');
assert.equal(units.formatCutCost(1234.5, 'EUR', 'en').replaceAll('\u00a0', ' '), '€1 234,50');
assert.equal(units.formatCutCost(2.5, ''), '2,50');
// 1.4301 is the name of a steel.
assert.equal(units.localMaterial('Stainless 1.4301, 1.5 mm'), 'Stainless 1.4301, 1,5 mm');
assert.equal(units.localMaterial('Stainless 1.4301'), 'Stainless 1.4301');
assert.equal(units.localMaterial('Steel, 0.0625 in'), 'Steel, 0,0625 in');
assert.equal(units.localMaterial(undefined), '');
units.setRegion('en-US', 'US');
assert.equal(units.formatCutCost(1234.5, 'EUR', 'en'), '€1,234.50');
assert.equal(units.localMaterial('Stainless 1.4301, 1.5 mm'), 'Stainless 1.4301, 1.5 mm');

console.log('Region numbers: 18 regions, inputs, costs and materials passed.');
