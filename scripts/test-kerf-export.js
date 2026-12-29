'use strict';

// The kerf in exported files: parts nested by their cut outlines keep their
// size, a line between two is cut once, marks stay, and a machine that
// corrects by itself gets the drawing's own lines.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Parser = require('dxf-parser');
const { processSheets } = require('../main/ipc/export-dxf');
const { moveOutline, moveLines, linesToCut } = require('../shared/kerf');
const editor = require('../shared/placement-editor');
const G = require('../renderer/utils/dxf-geometry');
const { mirrorExport } = require('../shared/part-mirroring');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-kerf-'));
const inputPath = path.join(dir, 'input.json'), json_path = path.join(dir, 'sheet.json');
const KERF = 0.2;
const near = (a, b, text = '') => assert.ok(Math.abs(a - b) < 1e-3, `${text} ${a} != ${b}`);
const line = (x1, y1, x2, y2, layer = 'CUT') => ({ type: 'LINE', layer, start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, vertices: [{ x: x1, y: y1 }, { x: x2, y: y2 }] });
const polygon = [[0, 0], [60, 0], [60, 40], [0, 40]];
const entities = [line(0, 0, 60, 0), line(60, 0, 60, 40), line(60, 40, 0, 40), line(0, 40, 0, 0),
  { type: 'CIRCLE', layer: 'CUT', center: { x: 40, y: 20 }, radius: 10 },
  { type: 'CIRCLE', layer: 'CUT', center: { x: 10, y: 10 }, radius: 0.05 },
  line(2, 35, 8, 35, 'TEXT')];

function part(by, drawing = entities) {
  return { polygon: moveOutline(polygon, KERF / 2), part_polygon: polygon, kerf: { width: KERF, by }, entities: drawing,
    source_name: 'A.dxf', source_file_id: 'a', source_shape_id: 's', holes: [], cutout_holes: [], material_holes: [],
    layers: [{ name: 'CUT', color: '#202020' }, { name: 'TEXT', color: '#44DD44' }] };
}
function run(item, options = {}, estimate = false) {
  fs.writeFileSync(inputPath, JSON.stringify({ items: [{ id: 0, shape: { data: item.polygon } }], settings: { engravingLayer: 'TEXT', sheetMargin: 0 } }));
  const { layers, cam, placed, ...rest } = options;
  // Side by side without spacing: one kerf between the parts themselves.
  const at = x => ({ item_id: 0, transformation: { translation: [x, 5], rotation: 0 } });
  fs.writeFileSync(json_path, JSON.stringify({ solution: { layout: { placed_items: placed || [at(70), at(70 + 60 + KERF)] } } }));
  const result = processSheets({ inputPath, exportItems: { 0: item }, outputDir: dir, removeSharedEdges: true, joinConnectedLinework: false, marks: { markText: 'off' },
    strips: [{ index: 1, sheet_width: placed ? 400 : 250, strip_height: placed ? 300 : 80, json_path, cam, layers }], ...rest }, estimate);
  assert.ok(result.success, result.error);
  return result;
}
function file(item, options) {
  const result = run(item, options);
  const name = fs.readdirSync(dir).find(f => f.endsWith('.dxf'));
  return { result, entities: new Parser().parseSync(fs.readFileSync(path.join(dir, name), 'utf8')).entities };
}
const upright = (list, x) => list.filter(e => e.type === 'LINE' && e.vertices.every(v => Math.abs(v.x - x) < 1e-3));

try {
  // Without a kerf nothing changes, whatever else is known.
  const { kerf, part_polygon, ...plain } = part('kenzap');
  const drawn = file({ ...plain, polygon });
  assert.equal(drawn.result.narrowCount, 0);
  near(drawn.entities.find(e => e.type === 'CIRCLE').radius, 10);

  const cutLayer = { id: 'cut', name: 'CUT', color: '#e0762f', cuts: true, rule: 'auto', maxSize: 5, dxfLayer: '', names: ['cut'], takes: 'cuts', spared: [], cutSpeed: 1000, pierceTime: 0, passes: 1 };
  const markLayer = { ...cutLayer, id: 'mark', name: 'TEXT', cuts: false, names: ['text'], takes: 'marks' };
  for (const layers of [undefined, [cutLayer, markLayer]]) {
    const { result, entities: cut } = file(part('kenzap'), { layers });
    // The line between the parts runs once, in the middle of the gap.
    assert.equal(upright(cut, 130 + KERF / 2).length, 1, 'one common line');
    assert.equal(upright(cut, 70 - KERF / 2).length, 1);
    assert.equal(upright(cut, 190 + KERF * 1.5).length, 1);
    const circles = cut.filter(e => e.type === 'CIRCLE');
    // A pinhole narrower than the cut stays as drawn, and is reported.
    assert.deepEqual(circles.map(c => Math.round(c.radius * 1e3) / 1e3).sort(), [0.05, 0.05, 9.9, 9.9]);
    const marks = cut.filter(e => e.layer === 'TEXT');
    assert.deepEqual(marks.map(m => m.vertices.map(v => [Math.round(v.x * 1e3), Math.round(v.y * 1e3)])),
      [[[72000, 40000], [78000, 40000]], [[132200, 40000], [138200, 40000]]], 'marks stay');
    assert.equal(result.narrowCount, 2);
    assert.equal(result.uncorrectedCount, 0);
    near(run(part('kenzap'), { layers, sharedEdgesOnly: true }, true).sharedLengths[0], 40 + KERF);
  }

  // Two angles with rounded corners pushed into each other in the layout
  // editor. The nesting outline has chords in the inside corner, so with a wide
  // cut its straight sides end a little early; they are still one line to cut.
  for (const width of [0.2, 0.5, 1, 1.9, 2, 2.1, 5]) {
    const b = Math.tan(Math.PI / 8);
    const angle = { type: 'LWPOLYLINE', layer: 'CUT', closed: true, vertices: [[1, 0], [129, 0, b], [130, 1], [130, 39, b], [129, 40], [41, 40, -b], [40, 41],
      [40, 109, b], [39, 110], [1, 110, b], [0, 109], [0, 1, b]].map(([x, y, bulge]) => ({ x, y, z: 0, ...(bulge ? { bulge } : {}) })) };
    const outline = G.createNestingContour([angle])(G.polylineVerticesToPoints(angle.vertices, true)).map(({ x, y }) => [x, y]);
    const [cut] = moveLines([angle], outline, width).entities.flatMap(linesToCut), { vertices } = cut;
    const item = { ...part('kenzap', [angle]), polygon: moveOutline(outline, width / 2, [cut]), part_polygon: outline, kerf: { width, by: 'kenzap' } };
    const segments = vertices.map((v, i) => [v, vertices[(i + 1) % vertices.length]]).filter(([v]) => !v.bulge).map(([v, u]) => [v.x, v.y, u.x, u.y]);
    const items = [{ shape: { data: item.polygon }, export: item, shared_edge_segments: segments }];
    const at = (x, y, rotation) => ({ item_id: 0, transformation: { translation: [x, y], rotation } });
    // The second one turned around, 0.6 mm away from where both of its sides touch.
    const loose = [at(10, 30, 0), at(180 + width + 0.6, 110 + width + 0.6, 180)];
    const edit = { sourceIndex: 1, rotation: 180, translation: loose[1].transformation.translation };
    const snap = editor.findEdgeSnap(loose, 1, edit, items, { width: 400, height: 300, margin: 0 }, 0, editor.prepareEdgeSnap(loose, 1, items), { distanceLimit: 2 });
    assert.ok(snap, `kerf ${width}: snaps`);
    const placed = [loose[0], at(...snap.edit.translation, snap.edit.rotation)];
    // Along the arms, and at the end of each arm.
    const shared = run(item, { placed, sharedEdgesOnly: true }, true);
    const length = 88 - width + 2 * 38;
    assert.deepEqual(shared.sharedNear[0], [], `kerf ${width}: nothing almost touches`);
    assert.ok(Math.abs(shared.sharedLengths[0] - length) < 0.01, `kerf ${width}: ${shared.sharedLengths[0]} mm shared, expected ${length}`);
  }

  // Preview knows the width of the cut, but only where Kenzap moved the lines.
  const plan = run(part('kenzap'), { camPreview: true }, true).plan;
  near(plan.kerf, KERF);
  assert.equal(plan.narrowCount, 2);
  assert.equal(run(part('software'), { camPreview: true }, true).plan.kerf, 0);

  // The machine moves the lines: the file has them as drawn, each part its own.
  const own = file(part('software'));
  for (const x of [70, 130, 130 + KERF, 190 + KERF]) assert.equal(upright(own.entities, x).length, 1, `line at ${x}`);
  assert.deepEqual(own.entities.filter(e => e.type === 'CIRCLE').map(c => c.radius), [10, 0.05, 10, 0.05]);
  const shared = run(part('software'), { sharedEdgesOnly: true }, true);
  assert.deepEqual([shared.sharedLengths[0], shared.sharedSegments[0], shared.sharedNear[0]], [0, [], []]);

  // A drawing with a gap: its outline can't be moved, and that is reported.
  const gap = file(part('kenzap', [line(0, 0, 55, 0), ...entities.slice(1)]));
  assert.equal(gap.result.uncorrectedCount, 2);
  assert.equal(upright(gap.entities, 70).length, 1);
  near(gap.entities.find(e => e.type === 'CIRCLE').radius, 10 - KERF / 2, 'its holes are still corrected');

  // Without linework the outline itself is cut, a half kerf outside.
  const bare = file(part('kenzap', []));
  assert.equal(Math.min(...bare.entities.flatMap(e => e.vertices.map(v => Math.round(v.x * 1e3)))), 69900);

  // SVG files have the same lines.
  run(part('kenzap'), { exportFormat: 'svg' });
  const svg = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.svg'))), 'utf8');
  assert.equal((svg.match(/r="9\.90*"/g) || []).length, 2);

  // Mirrored parts are as wide as the others.
  const mirrored = file(mirrorExport(part('kenzap')), { removeSharedEdges: false });
  const xs = mirrored.entities.filter(e => e.type === 'LINE' && e.layer === 'CUT').flatMap(e => e.vertices.map(v => v.x));
  near(Math.min(...xs), 10 - KERF / 2);
  near(Math.max(...xs), 130 + KERF * 1.5);

  // A part nested in a cut-out is corrected like any other.
  const square = [[0, 0], [8, 0], [8, 8], [0, 8]];
  const inner = { ...part('kenzap', square.map(([x, y], i) => line(x, y, ...square[(i + 1) % 4]))), polygon: moveOutline(square, KERF / 2), part_polygon: square };
  const packed = file({ ...part('kenzap'), cutout_children: [{ item: { id: 1, shape: { data: inner.polygon } }, export: inner,
    transformation: { translation: [36, 16], rotation: 0 } }] });
  for (const x of [106 - KERF / 2, 114 + KERF / 2]) assert.equal(upright(packed.entities, x).length, 1, `inner part at ${x}`);

  // Leads and joined lines start from the corrected outline.
  const joined = file(part('kenzap'), { cam: { leadType: 'straight', leadLength: 3 }, joinConnectedLinework: true });
  const box = joined.entities.filter(e => e.layer === 'CUT' && e.vertices).flatMap(e => e.vertices.map(v => v.y));
  assert.ok(box.some(y => Math.abs(y - (5 - KERF / 2)) < 1e-3) && box.some(y => Math.abs(y - (45 + KERF / 2)) < 1e-3));
  console.log('Kerf in exports: part and hole sizes, common lines, marks, layers, mirrored parts, parts in cut-outs, leads and machine correction passed.');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
