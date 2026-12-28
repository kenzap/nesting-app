const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const window = { NestDxfGeometry: require('../renderer/utils/dxf-geometry'), addEventListener() {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/services/dxf-export-metadata-service.js'), 'utf8'), { window });
const { recoverStraightContour, sharedStraightSegments, previewBoundaryLayer } = window.NestDxfExportMetadataService;
const exact = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 0, y: 40 }];
const entities = exact.map((start, i) => ({ type: 'LINE', layer: 'CUT', start, end: exact[(i + 1) % 4] }));
const approximate = exact.map((p, i) => ({ x: p.x + (i % 2 ? .009 : -.007), y: p.y + .012 }));
const clean = p => JSON.parse(JSON.stringify(p));
assert.deepEqual(clean(recoverStraightContour(approximate, entities)), exact);
assert.deepEqual(clean(recoverStraightContour([...approximate, approximate[0]], entities)), [...exact, exact[0]]);
assert.deepEqual(clean(recoverStraightContour([...approximate].reverse(), entities)), [...exact].reverse());
assert.deepEqual(clean(recoverStraightContour(approximate, [...entities, ...entities])), exact);
const withMidpoint = [approximate[0], { x: 50, y: .013 }, ...approximate.slice(1)];
const recovered = recoverStraightContour(withMidpoint, entities);
assert.equal(recovered.length, 5);
assert.equal(recovered[1].y, 0);
assert.equal(recovered[1].x, 50);
assert.equal(recoverStraightContour(approximate, entities.slice(1)), approximate, 'partial matching cannot alter a part');
const far = approximate.map(p => ({ ...p, y: p.y + .2 }));
assert.equal(recoverStraightContour(far, entities), far, 'do not reshape significant differences');
const arc = { type: 'ARC', center: { x: 0, y: 0 }, radius: 1 };
assert.equal(recoverStraightContour(approximate, [...entities, arc]), approximate);
const engraving = { ...arc, layer: 'ENGRAVE' };
assert.deepEqual(clean(recoverStraightContour(approximate, [...entities, engraving], 'ENGRAVE')), exact);
assert.equal(recoverStraightContour(approximate, entities.map(e => ({ ...e, layer: 'ENGRAVE' })), 'ENGRAVE'), approximate);
const ambiguous = entities.map(e => ({ ...e, start: { x: e.start.x, y: e.start.y + .024 }, end: { x: e.end.x, y: e.end.y + .024 } }));
assert.equal(recoverStraightContour(approximate, [...entities, ...ambiguous]), approximate, 'ambiguous source lines must not be guessed');
assert.equal(recoverStraightContour(approximate, [{ type: 'LWPOLYLINE', closed: true, vertices: exact.map((p, i) => ({ ...p, bulge: i === 0 ? .01 : 0 })) }]), approximate);
assert.deepEqual(clean(recoverStraightContour(approximate, [{ type: 'LWPOLYLINE', closed: true, vertices: exact }])), exact);
for (const extra of [{ extrusionDirectionZ: -1 }, { extrusionDirection: { x: 0, y: 0, z: -1 } }, { thickness: 1 }, { elevation: 2 }, { width: 1 }]) {
  assert.equal(recoverStraightContour(approximate, entities.map(e => ({ ...e, ...extra }))), approximate);
}

// Close an actual gap by placing source-faithful contours, not by changing the
// 0.001 mm contact threshold or changing the original exported line entities.
const sourceBefore = JSON.stringify(entities);
const segments = sharedStraightSegments(entities);
assert.ok(segments.length === 4);
assert.equal(JSON.stringify(entities), sourceBefore);
assert.equal(recovered[0].y, exact[0].y);
assert.equal(previewBoundaryLayer(approximate, entities), 'CUT');
assert.equal(previewBoundaryLayer([...exact].reverse(), entities), 'CUT');
assert.equal(previewBoundaryLayer(exact, entities.map(e => ({ ...e, layer: 'arbitrary-layer' }))), 'arbitrary-layer',
  'preview classification uses source geometry, not layer names or order');
assert.equal(previewBoundaryLayer(exact, entities.slice(1)), undefined, 'incomplete outlines are not inferred');
assert.equal(previewBoundaryLayer(exact, [...entities, { ...entities[0], layer: 'OTHER' }]), undefined,
  'ambiguous overlapping layers are not inferred');
assert.equal(previewBoundaryLayer(exact, entities.map((e, i) => ({ ...e, layer: i ? 'CUT' : 'OTHER' }))), undefined,
  'mixed-layer outlines retain their existing interpretation');
assert.equal(previewBoundaryLayer(far, entities), undefined);
const splitSource = [{ ...entities[0], end: { x: 50, y: 0 } },
  { ...entities[0], start: { x: 50, y: 0 } }, ...entities.slice(1)];
assert.equal(previewBoundaryLayer(exact, splitSource), 'CUT', 'split source edges cover one preview edge');
assert.equal(previewBoundaryLayer(exact, Array(4097).fill(entities[0])), undefined, 'optional matching work is bounded');
console.log('Source contours: exact lines recovered; closure, winding and split edges preserved; curves, ambiguity, engraving-only and unmatched geometry rejected.');

// Cached previews are also corrected when the job is built. Both the engine
// polygon and DXF export metadata must use the recovered coordinates.
const state = { files: [{ id: 'file', name: 'part.dxf', path: '/part.dxf',
  layers: [{ name: 'CUT' }, { name: 'ENGRAVE' }],
  _shapeCacheVersion: 1, _multiSketchDetection: true, _sketchContourMethod: 'auto',
  shapes: [{ id: 'part', qty: 2, polygonPoints: approximate, exportEntities: entities, holes: [] }],
}], sheets: [{ width: 3000, height: 1250 }] };
window.NestEngravingLayout = require('../shared/engraving-layout');
window.NestHelpers = {
  buildAllowedOrientations: () => [0, 90], sanitizePolygonPoints: p => p,
  clonePlain: clean, effectiveFileQty: () => 2,
  partLabelFromName: () => 'part', buildJobName: () => 'source-contour',
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/services/dxf-service.js'), 'utf8'), { window, clearTimeout, setTimeout });
const settings = { multiSketchDetection: true, sketchContourMethod: 'auto', engravingLayer: '2' };
const service = window.NestDxfService.createDxfService({ state, getCurrentNestingSettings: () => settings });
(async () => {
  const payload = await service.buildPlacementPayload();
  const expected = exact.map(p => [p.x, p.y]);
  assert.deepEqual(clean(payload.items[0].shape.data), expected);
  assert.deepEqual(clean(state.lastPlacementExportItems[0].polygon), expected);
  assert.deepEqual(clean(state.lastPlacementExportItems[0].entities), entities);
  assert.equal(payload.items[0].demand, 2);
  const shape = state.files[0].shapes[0];
  const inner = [{x:30,y:10},{x:70,y:10},{x:70,y:30},{x:30,y:30}];
  const mark = [{x:25,y:5},{x:75,y:5},{x:75,y:35},{x:25,y:35}];
  shape.holes = [inner, mark].map((points, i) => ({ points,
    nestingEligible: false, sourceLayers: [i ? 'ENGRAVE' : 'CUT'] }));
  shape.exportEntities = [...entities, ...[inner, mark].map((vertices, i) => ({
    type: 'LWPOLYLINE', closed: true, vertices, layer: i ? 'ENGRAVE' : 'CUT',
  }))];
  const sourceEntities = clean(shape.exportEntities);
  for (const engravingLayer of ['off', '2']) {
    settings.engravingLayer = engravingLayer;
    for (const allowCutoutNesting of [false, true]) {
      settings.allowCutoutNesting = allowCutoutNesting;
      const { exportItems } = await service.buildPlacementPayload({ prepareOnly: true });
      assert.equal(exportItems[0].holes.length, 2);
      assert.deepEqual(clean(exportItems[0].material_holes), [inner.map(p => [p.x, p.y])],
        'the marking ring does not invert the opening when engraving output is off');
      assert.equal(exportItems[0].cutout_holes.length, 0, 'visual matching must not authorize nesting');
      assert.deepEqual(clean(shape.exportEntities), sourceEntities);
    }
  }
  console.log('Placement payload and DXF metadata share exact source contours; original entities and quantities remain unchanged.');
})().catch(error => { console.error(error); process.exitCode = 1; });
