'use strict';

const assert = require('node:assert/strict');
const { createJobDocument, readJobDocument } = require('../shared/job-file');

const shapes = [{ id: 's1', qty: 2, polygonPoints: [[0, 0], [10, 0], [10, 10]] }];
const snapshot = {
  files: [{ id: 'f1', name: 'frame.dxf', size: 1200, path: 'C:/parts/frame.dxf', bookmark: 'mac-only', qty: 3, colorIndex: 2, shapes, layers: null }],
  sheets: [{ id: 'sh1', width: 300, height: 300, widthMode: 'fixed', material: 'MDF 3 mm' }],
  partsHistory: [{ id: 'h1' }],
};
const settings = { partSpacing: 1, rotationStep: '90', allowCutoutNesting: true, cutSpeed: 3000, theme: 'dark', language: 'es', email: 'a@b.c' };

const doc = JSON.parse(JSON.stringify(createJobDocument(snapshot, settings)));
assert.equal(doc.app, 'kenzap-nesting');
assert.equal(doc.version, 1);
// Machine-specific grants and app preferences stay out of the file.
assert.equal('bookmark' in doc.job.files[0], false);
assert.equal('partsHistory' in doc.job, false);
assert.deepEqual(doc.settings, { partSpacing: 1, rotationStep: '90', allowCutoutNesting: true, cutSpeed: 3000 });

const job = readJobDocument(doc);
assert.equal(job.files[0].name, 'frame.dxf');
assert.equal(job.files[0].qty, 3);
assert.equal(job.files[0].bookmark, null);
assert.deepEqual(job.files[0].shapes, shapes);
assert.deepEqual(job.sheets[0], { id: 'sh1', width: 300, height: 300, widthMode: 'fixed', material: 'MDF 3 mm' });
assert.equal(job.settings.partSpacing, 1);

// Untrusted input: unknown fields and settings are dropped, values bounded.
const hostile = readJobDocument({
  ...doc,
  job: {
    files: [{ name: 42, qty: 1e9, shapes: [null], bookmark: 'x', extra: 'y' }, 'junk'],
    sheets: [{ width: -5, height: 'a', widthMode: 'weird' }],
  },
  settings: { theme: 'light', onboardingCompleted: false, partSpacing: 2 },
});
assert.equal(hostile.files.length, 1);
assert.equal(hostile.files[0].name, 'part.dxf');
assert.equal(hostile.files[0].qty, 100000);
assert.equal(hostile.files[0].shapes, null);
assert.equal('extra' in hostile.files[0], false);
assert.deepEqual(hostile.sheets[0], { id: null, width: null, height: null, widthMode: 'fixed', material: '' });
assert.deepEqual(hostile.settings, { partSpacing: 2 });

// Prepared hole fills travel with the job; malformed entries are dropped,
// and every kept fill is re-checked geometrically before use.
const square = size => [[0, 0], [size, 0], [size, size], [0, size]];
const request = {
  hole: [[10, 10], [90, 10], [90, 90], [10, 90]], parent: square(100), other_holes: [], spacing: 1,
  items: [{ id: 7, demand: 2, allowed_orientations: [0, 90, 180, 270], shape: { type: 'simple_polygon', data: square(20) } }],
};
const fit = { placements: [{ item_id: 7, transformation: { rotation: 0, translation: [20, 20] } }] };
const overlap = { placements: [
  { item_id: 7, transformation: { rotation: 0, translation: [20, 20] } },
  { item_id: 7, transformation: { rotation: 0, translation: [25, 25] } },
] };
const withCutouts = JSON.parse(JSON.stringify(createJobDocument(snapshot, settings, [[JSON.stringify(request), fit]])));
assert.equal(readJobDocument(withCutouts).cutouts.length, 1);
assert.deepEqual(readJobDocument({ ...withCutouts, cutouts: [['k', {}], 'junk', [1, fit]] }).cutouts, []);
const { validate } = require('../main/utils/cutout-validate');
assert.doesNotThrow(() => validate(request, fit));
assert.throws(() => validate(request, overlap), /collide/);

// A part picture survives the round trip; a broken one is dropped.
const picture = { path: 'C:/img/logo.png', name: 'logo.png', width: 400, height: 200, preview: 'data:image/png;base64,iVBORw0KGgo=', placement: { dx: -3, dy: 4.5, w: 40, h: 12, rotation: 30, dims: [{ ring: 0, seg: 3 }, { ring: 1, seg: 0 }] } };
const pictured = readJobDocument(JSON.parse(JSON.stringify(createJobDocument({ files: [{ id: 'p', name: 'p.dxf', engraveImage: picture }], sheets: [] }, settings))));
assert.deepEqual(pictured.files[0].engraveImage, picture);
for (const broken of [{ ...picture, preview: 'javascript:alert(1)' }, { ...picture, width: 0 }, { ...picture, path: '' }, 'logo.png']) {
  const doc2 = JSON.parse(JSON.stringify(createJobDocument({ files: [{ id: 'p', name: 'p.dxf', engraveImage: broken }], sheets: [] }, settings)));
  assert.equal(readJobDocument(doc2).files[0].engraveImage, null);
}
// A bad placement is dropped (the picture fits the part again).
const unplaced = readJobDocument(JSON.parse(JSON.stringify(createJobDocument({ files: [{ id: 'p', name: 'p.dxf', engraveImage: { ...picture, placement: { dx: 'x', dy: 0, w: -1 } } }], sheets: [] }, settings))));
assert.equal(unplaced.files[0].engraveImage.placement, undefined);
assert.throws(() => readJobDocument({ app: 'other' }), /Not a nesting job/);
assert.throws(() => readJobDocument({ ...doc, version: 2 }), /Unsupported/);
assert.throws(() => readJobDocument(null), /Not a nesting job/);

console.log('job file tests passed');
