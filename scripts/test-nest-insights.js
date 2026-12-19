'use strict';

const assert = require('assert');
require('../renderer/views/nest-insights.js');

const { rectCapacity, sheetLimit, offcutLength } = globalThis.NestInsights;
const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];

// 120 x 189 frames: 2 per 300 x 300 sheet, 3 once the sheet reaches 310.
assert.strictEqual(rectCapacity(300, 300, 120, 189, 1), 2);
assert.strictEqual(rectCapacity(310, 300, 120, 189, 1), 3);
assert.strictEqual(rectCapacity(100, 100, 120, 189, 1), 0);

const frames = { shape: { data: rect(120, 189) }, demand: 5 };
const limit = sheetLimit([frames], { width: 300, height: 300, spacing: 1 });
assert.strictEqual(limit.sheets, 3);
assert.strictEqual(limit.perSheet, 2);
assert.strictEqual(limit.count, 5);
assert.deepStrictEqual(limit.size, [120, 189]);
assert.strictEqual(limit.longer, 310);

// Irregular parts may interlock, so they never set a limit.
const ell = [[0, 0], [120, 0], [120, 10], [10, 10], [10, 189], [0, 189]];
assert.strictEqual(sheetLimit([{ shape: { data: ell }, demand: 5 }], { width: 300, height: 300, spacing: 1 }), null);
// Everything fits on one sheet: no limit to explain.
assert.strictEqual(sheetLimit([{ ...frames, demand: 2 }], { width: 300, height: 300, spacing: 1 }), null);

assert.strictEqual(offcutLength({ sheetWidth: 300, usedWidth: 122, margin: 0 }), 178);
assert.strictEqual(offcutLength({ sheetWidth: 300, usedWidth: 285, margin: 5 }), 10);
assert.strictEqual(offcutLength({ sheetWidth: 300, usedWidth: 295, margin: 0 }), 0);

console.log('nest insights tests passed');
