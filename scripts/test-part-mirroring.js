'use strict';

const assert = require('node:assert/strict');
const { mirrorItem, mirrorExport, exportsForLayout } = require('../shared/part-mirroring');
const { createMirrorSearch } = require('../main/utils/mirror-search');
const { normalizeSettings } = require('../shared/settings');

assert.equal(normalizeSettings({}).mirrorMode, 'original');
assert.equal(normalizeSettings({ mirrorMode: 'unknown' }).mirrorMode, 'original');
for (const mirrorMode of ['original', 'mirrored', 'both']) {
  assert.equal(normalizeSettings({ mirrorMode }).mirrorMode, mirrorMode);
}

const polygon = [[1, 0], [101, 0], [1, 100]];
const hole = [[2, 1], [4, 1], [3, 5]];
const original = {
  polygon, holes: [hole], cutout_holes: [hole], material_holes: [hole],
  entities: [
    { type: 'ARC', center: { x: 10, y: 10 }, startAngle: 0, endAngle: Math.PI / 2 },
    { type: 'ELLIPSE', majorAxisEndPoint: { x: 6, y: 3 }, startParameter: 0, endParameter: Math.PI },
    { type: 'LWPOLYLINE', vertices: [{ x: 6, y: 2, bulge: -0.5 }] },
    { type: 'SPLINE', controlPoints: [{ x: 6, y: 2 }], startTangent: { x: 2, y: 1 } },
    { type: 'CIRCLE', center: { x: 30, y: 30 }, radius: 5, layer: 'holes' },
  ],
};
const item = { id: 0, demand: 10, shape: { type: 'simple_polygon', data: polygon },
  shared_edge_segments: [[1, 0, 101, 0]], allow_mirror: true, allowed_orientations: [0] };
const mirrored = mirrorExport(original);
assert.deepEqual(mirrorItem(item).shape.data, mirrored.polygon);
assert.deepEqual(mirrorItem(item).shared_edge_segments, [[-1, 0, -101, 0]]);
assert.deepEqual(mirrored.holes, [[[-3, 5], [-4, 1], [-2, 1]]]);
assert.deepEqual(mirrored.material_holes, mirrored.holes);
assert.deepEqual(mirrored.cutout_holes, mirrored.holes);
const [arc, ellipse, polyline, spline, circle] = mirrored.entities;
assert.equal(arc.startAngle, Math.PI / 2);
assert.equal(arc.endAngle, Math.PI);
assert.equal(ellipse.majorAxisEndPoint.x, -6);
assert.equal(ellipse.startParameter, Math.PI);
assert.equal(ellipse.endParameter, 0);
assert.equal(polyline.vertices[0].bulge, 0.5);
assert.equal(spline.controlPoints[0].x, -6);
assert.equal(spline.startTangent.x, -2);
assert.deepEqual(circle, { type: 'CIRCLE', center: { x: -30, y: 30 }, radius: 5, layer: 'holes' });
assert.deepEqual(mirrorExport(mirrored).entities, original.entities);

const fixed = { ...item, id: 1, allow_mirror: false, demand: 1 };
const search = createMirrorSearch({ items: [item, fixed] }, { globalTime: 60 });
let seconds = 0;
const counts = [];
for (let trial; (trial = search.next());) {
  const { input, mirrorSources, time } = trial;
  seconds += time;
  const flipped = input.items.filter(i => i.id in mirrorSources).reduce((n, i) => n + i.demand, 0);
  counts.push(flipped);
  assert.equal(input.items.reduce((n, i) => n + i.demand, 0), 11);
  assert.ok(input.items.every((i, index) => i.id === index && i.demand > 0));
  assert.equal(input.items[1].shape, fixed.shape);
  const metadata = exportsForLayout({ 0: original, 1: original }, mirrorSources);
  for (const i of input.items) assert.deepEqual(metadata[i.id].polygon, i.shape.data);
  search.consider({ strips: [{ item_count: 11, strip_width: 100 + Math.abs(flipped - 3) }] },
    { inputPath: String(flipped), mirrorSources });
}
search.consider({ strips: [{ item_count: 10, strip_width: 10 }] }, { inputPath: 'incomplete' });
assert.equal(search.winner().inputPath, '3');
assert.deepEqual(counts, [0, 5, 10, 3, 7, 3], 'the best trial is refined with the remaining time');
assert.equal(seconds, 60);
assert.equal(item.demand, 10);
assert.equal(original.entities[2].vertices[0].bulge, -0.5);

function trialTimes(globalTime) {
  const items = [8, 7, 6].map((demand, id) => ({ ...item, id, demand }));
  const search = createMirrorSearch({ items }, { globalTime });
  const times = [];
  for (let trial; (trial = search.next());) times.push(trial.time);
  return times;
}

assert.deepEqual(trialTimes(10), [3, 3, 4]);
assert.deepEqual(trialTimes(29), [4, 4, 4, 4, 4, 4, 5], 'short runs divide all time among trials');
assert.deepEqual(trialTimes(30), [2, 2, 2, 2, 2, 2, 3, 15], 'refinement starts at 30 seconds');
assert.deepEqual(trialTimes(31), [2, 2, 2, 2, 2, 2, 3, 16], 'refinement gets the odd second');

const singles = createMirrorSearch({
  items: [0, 1, 2].map(id => ({ ...item, id, demand: 1 })),
}, { globalTime: 60 });
const sides = [];
for (let trial; (trial = singles.next());) sides.push(Object.keys(trial.mirrorSources).join(','));
assert.ok(sides.includes('2') && sides.includes('0,1'));
console.log('Mirroring preserves DXF geometry, fixed sides, quantities, and the solver time budget.');
