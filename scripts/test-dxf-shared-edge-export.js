'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const DxfParser = require('dxf-parser');
const { removeSharedEdges } = require('../main/utils/dxf-shared-edges');
const { normalizeSettings } = require('../shared/settings');
const { sheetCutLength } = require('../main/utils/cut-length');

const transformPoint = (p, rotation = 0, tx = 0, ty = 0) => {
  const a = rotation * Math.PI / 180;
  return { x: +(p.x * Math.cos(a) - p.y * Math.sin(a) + tx).toFixed(4),
    y: +(p.x * Math.sin(a) + p.y * Math.cos(a) + ty).toFixed(4), z: p.z || 0 };
};
const signature = e => JSON.stringify([e.layer || '0', e.colorNumber || 0]);
const options = { transformPoint, signature };
const line = (a, b, extra = {}) => ({ type: 'LINE', layer: '0', start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, ...extra });
const record = (entity, owner, contour = null, extra = {}) => {
  const points = entity.vertices || [entity.start, entity.end];
  return { entity, owner, rotation: 0, tx: 0, ty: 0, engravingLayer: 'engrave',
    outerContour: contour || [...points.map(p => [p.x, p.y]), [999, 999]], ...extra };
};
const cleanup = records => removeSharedEdges(records, options);
const rounded = record({ type: 'LWPOLYLINE', closed: true, vertices: [
  { x: 0, y: 0 }, { x: 0, y: 10, bulge: -0.4142 }, { x: 2, y: 12 }, { x: 10, y: 0 },
] }, 1, [[0.003, 0.002], [-0.002, 9.998], [2, 12], [10, 0]]);
const partial = [record(line([0, 3], [0, 8]), 0), rounded];
const measured = removeSharedEdges(partial, { ...options, measureOnly: true });
assert.equal(measured.removedLengthMm, 5);
const trimmed = cleanup(partial);
assert.equal(trimmed.removedLengthMm, 5);
assert.ok(trimmed.records.some(r => r.entity.vertices?.some(v => v.bulge === -0.4142)));
assert.ok(Math.abs(sheetCutLength(partial) - sheetCutLength(trimmed.records) - 5) < 1e-8);
assert.equal(cleanup([rounded, rounded]).removedLengthMm, 0);
const separated = removeSharedEdges([record(line([0.03, 3], [0.03, 8]), 0), rounded], { ...options, measureOnly: true });
assert.deepEqual(separated.near.map(n => n.gap), [0.03]);
assert.deepEqual(separated.segments, []);
assert.equal(separated.removedLengthMm, 0, 'a visible gap diagnostic must never expand the cut tolerance');
// A circular hole, a wrapped quarter arc and a closed two-bulge perimeter.
const origin = { x: 0, y: 0 };
const records = [
  { type: 'CIRCLE', center: origin, radius: 2 },
  { type: 'ARC', center: origin, radius: 4, startAngle: 1.5 * Math.PI, endAngle: 0 },
  { type: 'LWPOLYLINE', closed: true, vertices: [{ x: 0, y: 0, bulge: 1 }, { x: 6, y: 0, bulge: 1 }] },
  { type: 'ELLIPSE', center: origin, majorAxisEndPoint: { x: 1, y: 0 }, axisRatio: 1 },
  { type: 'SPLINE', degreeOfSplineCurve: 1, knotValues: [0, 0, 1, 1], controlPoints: [origin, { x: 3, y: 4 }] },
  line([0, 0], [100, 0], { layer: 'engrave' }),
].map(entity => ({ entity, engravingLayer: 'engrave' }));
assert.ok(Math.abs(sheetCutLength(records) - (14 * Math.PI + 5)) < 1e-8);
const quarter = { type: 'ELLIPSE', layer: 'SHEET_BOUNDARY', center: origin,
  majorAxisEndPoint: { x: 4, y: 0 }, axisRatio: 1, startAngle: 0, endAngle: Math.PI / 2 };
assert.ok(Math.abs(sheetCutLength([{ entity: quarter }]) - 2 * Math.PI) < 1e-8,
  'an imported layer named SHEET_BOUNDARY still contributes the partial arc length');
const length = records => records.reduce((sum, r) => {
  const e = r.entity;
  const points = e.vertices || [e.start, e.end];
  return sum + points.slice(0, e.closed || e.shape ? points.length : -1).reduce((s, p, i) => {
    const q = points[(i + 1) % points.length];
    return s + Math.hypot(p.x - q.x, p.y - q.y);
  }, 0);
}, 0);

assert.equal(normalizeSettings({}).removeSharedEdges, false);
assert.equal(normalizeSettings({ removeSharedEdges: true }).removeSharedEdges, true);
for (const reverse of [false, true]) {
  const short = reverse ? [[300, 0], [100, 0]] : [[100, 0], [300, 0]];
  const out = cleanup([record(line([0, 0], [500, 0]), 0), record(line(...short), 1)]);
  assert.equal(out.removedLengthMm, 200);
  assert.equal(length(out.records), 500);
}
// A vertical long edge, processed second, must keep both non-overlapping tails.
const split = cleanup([record(line([0, 100], [0, 300]), 0), record(line([0, 0], [0, 500]), 1)]);
assert.equal(split.removedLengthMm, 200);
assert.equal(split.records.filter(r => r.owner === 1).length, 2);
assert.equal(length(split.records), 500);
const triple = cleanup([record(line([0, 0], [500, 0]), 0), record(line([100, 0], [300, 0]), 1), record(line([200, 0], [400, 0]), 2)]);
assert.equal(length(triple.records), 500);
assert.equal(triple.removedLengthMm, 400);

for (const [a, b] of [
  [line([0, 0], [10, 0]), line([0, 0.002], [10, 0.002])],
  [line([0, 0], [10, 0]), line([10, 0], [20, 0])],
  [line([0, 0], [10, 0]), line([5, -5], [5, 5])],
  [line([0, 0], [10, 0]), line([0, 0], [10, 0], { layer: 'other' })],
  [line([0, 0], [10, 0]), line([0, 0], [10, 0], { colorNumber: 1 })],
  [line([0, 0], [10, 0], { layer: 'engrave' }), line([0, 0], [10, 0], { layer: 'engrave' })],
]) {
  const input = [record(a, 0), record(b, 1)];
  assert.deepEqual(cleanup(input).records, input);
}
const near = cleanup([record(line([0, 0], [100, 0]), 0), record(line([0, 0.0002], [100, 0.0002]), 1)]);
assert.equal(near.removedLengthMm, 100);
const chain = cleanup([0, 0.0009, 0.0018].map((y, i) => record(line([0, y], [100, y]), i)));
assert.equal(chain.records.length, 2, 'removed edges cannot propagate tolerance to distant edges');
const internal = [0, 1].map(i => record(line([2, 5], [8, 5]), i, [[0, 0], [10, 0], [10, 10], [0, 10]]));
assert.deepEqual(cleanup(internal).records, internal, 'internal lines are not outer cutting boundaries');
for (const entity of [
  { type: 'ARC', layer: '0', center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI },
  { type: 'LWPOLYLINE', layer: '0', closed: true, vertices: [{ x: 0, y: 0, bulge: 1 }, { x: 10, y: 0 }] },
  { type: 'SPLINE', layer: '0', controlPoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }] },
  line([0, 0], [10, 0], { thickness: 1 }),
  line([0, 0], [10, 0], { extrusionDirection: { x: 0, y: 0, z: -1 } }),
]) {
  const input = [0, 1].map(owner => ({ entity, owner, rotation: 0, tx: 0, ty: 0, outerContour: [[0, 0], [10, 0], [10, 10]] }));
  assert.deepEqual(cleanup(input).records, input, 'unsupported entities pass through unchanged');
}
const rotated = cleanup([
  record(line([0, 0], [0, 10]), 0),
  record(line([0, 0], [10, 0]), 1, [[0, 0], [0, 10], [10, 10]], { rotation: 90 }),
]);
assert.equal(rotated.removedLengthMm, 10);

const exportPath = path.resolve(__dirname, '../main/ipc/export-dxf.js');
const source = fs.readFileSync(exportPath, 'utf8');
const joins = {};
vm.runInNewContext(source.slice(source.indexOf('      function approxAciFromHex'), source.indexOf('      function writeColor'))
  + '\nthis.join = joinConnectedLineworkEntities;', joins);
assert.equal(joins.join([line([0, 0], [10, 0]), line([10, 0], [0, 0])]).length, 1);
assert.equal(joins.join([line([0, 0], [10, 0]), line([0, 0], [10, 0])])[0].type, 'LINE');
const joinedGap = joins.join([line([0, 0], [10.0004, 0]), line([10.0006, 0], [20, 0])]);
assert.equal(joinedGap.length, 1);
assert.equal(joinedGap[0].type, 'LWPOLYLINE');
assert.equal(joinedGap[0].closed, false);

let exportDxf;
let estimate;
const mod = { exports: {} };
vm.runInNewContext(source, { module: mod, process, console, __dirname: path.dirname(exportPath), require(name) {
  if (name === 'electron') return { ipcMain: { handle(key, fn) {
    if (key === 'estimate-cut-length') estimate = fn;
    if (key === 'export-sheets-dxf') exportDxf = fn;
  } } };
  if (name === '../utils/security-scoped-bookmarks') return { withSecurityScopedAccess: (_, fn) => fn() };
  return createRequire(exportPath)(name);
} });
mod.exports.registerExportDxfIpc();

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dxf-shared-export-'));
  try {
    const points = [[0, 0], [10, 0], [10, 10], [0, 10]];
    const inputPath = path.join(dir, 'input.json');
    const jsonPath = path.join(dir, 'sheet.json');
    fs.writeFileSync(inputPath, JSON.stringify({ items: [{ id: 0, shape: { data: points } }],
      settings: { engravingLayer: 'off', sheetMargin: 0, removeSharedEdges: true } }));
    fs.writeFileSync(jsonPath, JSON.stringify({ solution: { layout: { placed_items: [0, 10].map(tx => ({
      item_id: 0, transformation: { rotation: 0, translation: [tx, 0] },
    })) } } }));
    for (const joinConnectedLinework of [false, true]) for (const removeSharedEdges of [false, true]) {
      const strip = { index: 1, json_path: jsonPath, sheet_width: 20, strip_width: 20, strip_height: 10 };
      const measured = await estimate(null, { inputPath, strips: [strip, strip, {}],
        includeSheetOutline: true, removeSharedEdges, joinConnectedLinework });
      assert.deepEqual(measured.lengths, [removeSharedEdges ? 70 : 80, removeSharedEdges ? 70 : 80, null]);
      // Two touching squares: two closed cuts, or one connected cut once the
      // shared edge is merged.
      assert.deepEqual(measured.pierces, [removeSharedEdges ? 1 : 2, removeSharedEdges ? 1 : 2, null]);
      const result = await exportDxf(null, { outputDir: dir, inputPath, strips: [{ index: 1,
        json_path: jsonPath, sheet_width: 20, strip_width: 20, strip_height: 10 }],
        includeSheetOutline: true, removeSharedEdges, joinConnectedLinework });
      assert.equal(result.success, true, result.error);
      const parsed = new DxfParser().parseSync(fs.readFileSync(path.join(dir, '01_sheet_10x20.dxf'), 'utf8'));
      const entities = parsed.entities.filter(e => e.layer !== 'SHEET_BOUNDARY');
      assert.equal(length(entities.map(entity => ({ entity }))), removeSharedEdges ? 70 : 80);
      assert.equal(parsed.entities.filter(e => e.layer === 'SHEET_BOUNDARY').length, 1);
      if (!removeSharedEdges) assert.ok(entities.every(e => e.shape), 'disabled leaves closed part contours intact');
    }
    const changed = manual_edits => ({ json_path: jsonPath, sheet_width: 30, strip_height: 20,
      manual_edits, manual_edits_version: 2, item_count: manual_edits.length });
    const first = { sourceIndex: 0, translation: [0, 0], rotation: 0 };
    const contacts = await estimate(null, { inputPath, sharedEdgesOnly: true, removeSharedEdges: false, strips: [
      changed([first, { sourceIndex: 1, translation: [10, 3], rotation: 0 }]),
      changed([first, { sourceIndex: 1, translation: [20, 0], rotation: 90 }]),
      changed([first, { sourceIndex: 1, translation: [10.01, 0], rotation: 0 }]),
      changed([first]), changed([]), {},
    ] });
    assert.ok(contacts.success, contacts.error);
    assert.deepEqual(contacts.sharedLengths, [7, 10, 0, 0, 0, null], 'partial, rotated, separated, deleted and missing layouts');
    assert.deepEqual(contacts.sharedNear.map(list => list && list.map(({ segment, gap }) => [segment[0], Math.round(gap * 1e4) / 1e4].map(n => Math.round(n * 100) / 100))),
      [[], [], [[10.01, 0.01]], [], [], null], 'edges that almost touch are located too');
    // The canvas draws these: sheet millimetres, y up, whichever way they run.
    const drawn = contacts.sharedSegments.map(list => list && list.map(([x1, y1, x2, y2]) =>
      (y1 < y2 || (y1 === y2 && x1 < x2) ? [x1, y1, x2, y2] : [x2, y2, x1, y1]).map(n => Math.round(n * 1e4) / 1e4)));
    assert.deepEqual(drawn, [[[10, 3, 10, 10]], [[10, 0, 10, 10]], [], [], [], null], 'shared edges are located on the sheet');
    const window = {
      NestI18n: { t: key => key }, NestUnits: require('../shared/units'),
      electronAPI: { estimateCutLength: payload => estimate(null, payload) },
    };
    vm.runInNewContext(fs.readFileSync(require.resolve('../renderer/services/export-service'), 'utf8'), { window });
    const service = window.NestExportService.createExportService({
      state: { nestInputPath: inputPath, sheets: [], nestResult: { strips: [
        changed([first]), changed([first, { sourceIndex: 1, translation: [10, 4], rotation: 0 }]),
      ] } },
    });
    assert.deepEqual(await service.measureSharedEdges([1]), [6], 'renderer sends just the requested edited sheet to the worker');
    // Exporting a subset keeps each sheet's number in its file name.
    const subset = await exportDxf(null, { outputDir: dir, inputPath, strips: [{ sheet_number: 3, index: 3,
      json_path: jsonPath, sheet_width: 20, strip_width: 20, strip_height: 10 }] });
    assert.equal(subset.success, true, subset.error);
    assert.ok(fs.existsSync(path.join(dir, '03_sheet_10x20.dxf')), 'sheet 3 exported alone is still sheet 03');
    for (const unlimited of [false, true]) {
      const placements = [0, 10].map(tx => ({ item_id: 0, transformation: { rotation: 0, translation: [tx, 0] } }));
      fs.writeFileSync(jsonPath, JSON.stringify({ solution: unlimited ? { placed_items: placements } : { layout: { placed_items: placements } } }));
      const strip = { index: 1, json_path: jsonPath, sheet_width: 20, strip_width: 20, strip_height: 10,
        manual_edits: [{ sourceIndex: 1, translation: [5, 0] }] };
      const edited = await exportDxf(null, { outputDir: dir, inputPath, strips: [strip], removeSharedEdges: false });
      assert.equal(edited.success, true, edited.error);
      const parsed = new DxfParser().parseSync(fs.readFileSync(path.join(dir, '01_sheet_10x20.dxf'), 'utf8'));
      assert.equal(parsed.entities.length, 1, 'deleted copy is absent from DXF');
      assert.equal(Math.min(...parsed.entities[0].vertices.map(p => p.x)), 5, 'DXF uses edited X');
      assert.equal(Math.max(...parsed.entities[0].vertices.map(p => p.x)), 15);
      const rotated = await exportDxf(null, { outputDir: dir, inputPath, strips: [{ ...strip,
        manual_edits: [{ sourceIndex: 1, translation: [15, 0], rotation: 90 }] }], removeSharedEdges: false });
      assert.equal(rotated.success, true, rotated.error);
      const turned = new DxfParser().parseSync(fs.readFileSync(path.join(dir, '01_sheet_10x20.dxf'), 'utf8'));
      assert.equal(turned.entities[0].vertices[0].x, 15, 'DXF uses the edited rotation, not the solver angle');
      assert.equal(turned.entities[0].vertices[0].y, 0);
      assert.ok(Math.abs(turned.entities[0].vertices[1].x - 15) < 1e-9);
      assert.ok(Math.abs(turned.entities[0].vertices[1].y - 10) < 1e-9);
      const arbitrary = await exportDxf(null, { outputDir: dir, inputPath, strips: [{ ...strip,
        strip_height: 30, manual_edits: [{ sourceIndex: 1, translation: [8, 5], rotation: 32.5 }] }], removeSharedEdges: false });
      assert.equal(arbitrary.success, true, arbitrary.error);
      const angled = new DxfParser().parseSync(fs.readFileSync(path.join(dir, '01_sheet_30x20.dxf'), 'utf8'));
      const vertex = angled.entities[0].vertices[1];
      assert.ok(Math.abs(vertex.x - (8 + 10 * Math.cos(32.5 * Math.PI / 180))) < 1e-4);
      assert.ok(Math.abs(vertex.y - (5 + 10 * Math.sin(32.5 * Math.PI / 180))) < 1e-4, 'fractional rotation survives four-decimal DXF coordinates');
      const invalid = await exportDxf(null, { outputDir: dir, inputPath, strips: [{ ...strip,
        manual_edits: [{ sourceIndex: 1, translation: [19, 0] }] }] });
      assert.equal(invalid.success, false, 'invalid manual placement must not be exported');
    }
    console.log('Shared-edge and manual-placement DXF export tests passed, including moves, deletions, and unlimited sheets.');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
