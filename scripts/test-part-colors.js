const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const colors = require('../renderer/utils/part-colors');
const { assignFileColors, colorForFile, fileForItem, PALETTE_SIZE, PALETTE_LIGHT, PALETTE_DARK } = colors;

const files = names => names.map(name => ({ id: name, name: `${name}.dxf` }));
const indexes = list => list.map(file => file.colorIndex);

// Older saved jobs have no colors yet: they get palette slots in list order.
const job = files(['a', 'b', 'c']);
assert.equal(assignFileColors(job), true);
assert.deepEqual(indexes(job), [0, 1, 2]);
assert.equal(assignFileColors(job), false, 'assigning again changes nothing');

// Removing a file never recolors the others; the next file takes the freed slot.
job.splice(1, 1);
assignFileColors(job);
assert.deepEqual(indexes(job), [0, 2]);
job.push(...files(['d']));
assignFileColors(job);
assert.deepEqual(indexes(job), [0, 2, 1]);

// Past the palette size, colors wrap to the least-used slot, lowest first.
const big = files(Array.from({ length: PALETTE_SIZE + 2 }, (_, i) => `f${i}`));
assignFileColors(big);
assert.deepEqual(indexes(big), [...Array.from({ length: PALETTE_SIZE }, (_, i) => i), 0, 1]);

// Bad saved values are replaced; good ones are kept even if out of list order.
const restored = [{ id: 'x', colorIndex: 5 }, { id: 'y', colorIndex: 99 }, { id: 'z', colorIndex: null }];
assignFileColors(restored);
assert.deepEqual(indexes(restored), [5, 0, 1]);

// A file is the same color in either theme's palette slot.
assert.equal(colorForFile({ colorIndex: 3 }, 'light'), PALETTE_LIGHT[3]);
assert.equal(colorForFile({ colorIndex: 3 }, 'dark'), PALETTE_DARK[3]);
assert.equal(colorForFile({}, 'dark'), null);
assert.equal(colorForFile(null, 'dark'), null);

// Placed items find their file by id first, then by path or name.
const pool = [{ id: '1', name: 'roof.dxf', path: '/jobs/roof.dxf' }, { id: '2', name: 'end.dxf', path: null }];
assert.equal(fileForItem(pool, { source_file_id: '2', source_name: 'roof.dxf' }), pool[1]);
assert.equal(fileForItem(pool, { source_file_id: 'gone', source_file: '/jobs/roof.dxf' }), pool[0]);
assert.equal(fileForItem(pool, { source_name: 'end.dxf' }), pool[1]);
assert.equal(fileForItem(pool, { source_name: 'other.dxf' }), null);
assert.equal(fileForItem(pool, null), null);

// The color index is saved with the job, so colors survive a restart.
const window = {};
const context = vm.createContext({ window, globalThis: window });
for (const filename of ['renderer/helpers.js', 'renderer/state/store.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, filename), 'utf8'), context);
}
const store = window.NestStore.createAppStore();
store.state.files = [{ id: 'a', name: 'a.dxf', colorIndex: 4 }, { id: 'b', name: 'b.dxf' }];
assert.deepEqual(store.snapshotJobState().files.map(file => file.colorIndex), [4, null]);

console.log('Part colors: list-order defaults, stable after removal, freed-slot reuse, wrap-around, theme pairs, item lookup and saving passed.');
