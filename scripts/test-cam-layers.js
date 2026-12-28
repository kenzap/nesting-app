'use strict';

// The machine's layers on a sheet: which lines they get, what the file calls
// them, their order, and the length per layer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Parser = require('dxf-parser');
const { processSheets } = require('../main/ipc/export-dxf');
const { layerMinutes } = require('../shared/units');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-layers-'));
const inputPath = path.join(dir, 'input.json'), json_path = path.join(dir, 'sheet.json');
const polygon = [[0, 0], [60, 0], [60, 40], [0, 40]];
const line = (x1, y1, x2, y2, layer = 'CUT') => ({ type: 'LINE', layer, start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, vertices: [{ x: x1, y: y1 }, { x: x2, y: y2 }] });
const circle = (x, y, radius) => ({ type: 'CIRCLE', layer: 'CUT', center: { x, y }, radius });
// The outline in four pieces, a small and a large hole, a bend line and an engraved line.
const entities = [line(0, 0, 60, 0), line(60, 0, 60, 40), line(60, 40, 0, 40), line(0, 40, 0, 0),
  circle(10, 10, 2), circle(40, 20, 10), line(20, 0, 20, 40, 'BEND'), line(2, 35, 8, 35, 'TEXT')];
const OUTLINE = 0, SMALL = 4, LARGE = 5, BEND = 6, TEXT = 7;
const exportItems = { 0: { polygon, entities, source_name: 'A.dxf', source_file_id: 'a', source_shape_id: 's', holes: [],
  layers: [{ name: 'CUT', color: '#202020' }, { name: 'BEND', color: '#FF4444' }, { name: 'TEXT', color: '#44DD44' }] } };
const placed = translation => ({ item_id: 0, transformation: { translation, rotation: 0 } });
const layout = list => fs.writeFileSync(json_path, JSON.stringify({ solution: { layout: { placed_items: list.map(placed) } } }));
const settings = engravingLayer => fs.writeFileSync(inputPath, JSON.stringify({ items: [{ id: 0, shape: { data: polygon } }],
  settings: { engravingLayer, sheetMargin: 0 } }));

const layer = (id, rule, more = {}) => ({ id, name: id, color: '#e0762f', cuts: true, rule, maxSize: 5, dxfLayer: '',
  names: rule === 'auto' ? [id.toLowerCase()] : [], takes: '', spared: [], cutSpeed: 1000, pierceTime: 0, passes: 1, ...more });
const cut = layer('Cut', 'auto', { takes: 'cuts' }), pre = layer('Pre/cut', 'holes', { cutSpeed: 500, pierceTime: 6 });
const bend = layer('Bend', 'auto', { cuts: false, dxfLayer: 'MARK_IT' });
const film = layer('Film', 'every', { cuts: false, cutSpeed: null });

function run(layers, cam, extra = {}, estimate = true) {
  const result = processSheets({ inputPath, exportItems, outputDir: dir,
    strips: [{ index: 1, sheet_width: 200, strip_height: 80, json_path, cam, ...(layers ? { layers } : {}) }], ...extra }, estimate);
  assert.ok(result.success, result.error);
  return result;
}
const file = (layers, cam, extra) => {
  run(layers, cam, extra, false);
  return fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith(extra?.exportFormat || '.dxf'))), 'utf8');
};
const names = (layers, cam, extra) => new Parser().parseSync(file(layers, cam, extra)).entities.map(e => e.layer);
const view = (layers, cam) => run(layers, cam, { layerView: true }).view.lines;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `${a} != ${b}`);

try {
  settings('off');
  layout([[5, 5], [80, 5]]);

  // One layer for everything without a name of its own: nothing changes.
  for (const join of [false, true]) {
    for (const cam of [undefined, { leadLength: 3, tabCount: 2 }]) {
      const extra = { joinConnectedLinework: join };
      assert.equal(file([cut], cam, extra), file(null, cam, extra));
      const [plain, layered] = [run(null, cam, extra), run([cut], cam, extra)];
      near(plain.lengths[0], layered.lengths[0]);
      assert.equal(plain.pierces[0], layered.pierces[0]);
      near(layered.runs[0][0].length, layered.lengths[0]);
      assert.equal(plain.runs[0], null);
    }
  }

  // Rules: the first layer in the list that names a line gets it.
  const all = [film, pre, bend, cut];
  const lines = view(all);
  const of = (list, id, copy = 0) => list.find(l => l.line === id && l.sourceIndex === copy);
  assert.equal(lines.length, 10);
  assert.deepEqual([OUTLINE, SMALL, LARGE, BEND, TEXT].map(id => of(lines, id).layers),
    [['Film', 'Cut'], ['Film', 'Pre/cut'], ['Film', 'Cut'], ['Bend'], ['Film', 'Cut']]);
  assert.deepEqual([of(lines, OUTLINE).outer, of(lines, OUTLINE).closed, of(lines, SMALL).outer, of(lines, SMALL).size, of(lines, BEND).closed],
    [true, true, false, 4, false]);
  assert.ok(lines.every(l => l.elements.length));
  assert.equal(new Set(lines.flatMap(l => l.elements)).size, 16);
  assert.deepEqual(of(view([cut, pre]), SMALL).layers, ['Pre/cut'], 'the rest comes last wherever it stands in the list');
  assert.deepEqual(of(view([bend]), OUTLINE).layers, []);

  // The file: layer after layer, under the layers' names; "Cut" keeps the drawing's.
  assert.deepEqual([...new Set(names(all))], ['Film', 'Pre_cut', 'MARK_IT', 'CUT', 'TEXT']);
  const table = new Parser().parseSync(file(all)).tables.layer.layers;
  assert.equal(table.Pre_cut.colorIndex, 30);
  assert.ok(file(all, undefined, { exportFormat: 'svg' }).includes('#e0762f'));
  assert.equal(names([bend]).length, 16, 'lines without a layer are still cut');
  assert.deepEqual([...new Set(names([cut, pre]))].at(-1), 'Pre_cut', 'the list is the order');

  // Names: a match keeps the drawing's spelling, a linked name takes the layer's.
  const same = layer('bend', 'auto', { cuts: false }), engrave = layer('Engrave', 'auto', { cuts: false, names: ['engrave', 'bend'] });
  assert.deepEqual([...new Set(names([same, cut]))], ['BEND', 'CUT', 'TEXT']);
  assert.deepEqual([...new Set(names([engrave, cut]))], ['Engrave', 'CUT', 'TEXT']);
  assert.deepEqual([...new Set(names([layer('Text', 'hand'), cut], { lineLayers: { parts: { '["a","s"]': { [BEND]: ['Text'] } } } }))], ['TEXT', 'CUT'], 'one spelling per file');
  assert.deepEqual([OUTLINE, BEND, TEXT].map(id => of(view([same, cut]), id).unknown), [false, false, true]);
  // Its layer is off: not cut through instead.
  assert.deepEqual(of(view([{ ...cut, spared: ['bend'] }]), BEND).layers, []);
  // A small hole is one whatever its layer is called, unless that is no cut.
  assert.deepEqual(of(view([layer('CUT', 'auto', { cuts: false }), pre]), SMALL).layers, ['CUT']);

  // Same drawing layer, two touching colors. Match source metadata, never the
  // theme palette. Rules, named layers and choices outrank color matches.
  const source = layer('Default', 'auto', { takes: 'cuts' });
  const green = layer('Green', 'auto', { colors: [3], color: '#16b8a3' });
  const blue = layer('Blue', 'auto', { colors: ['#0000ff'], cuts: false });
  const palette = [source, green, blue];
  const coloredItems = { 0: { ...exportItems[0],
    layers: [{ name: 'CUT', color: '#44dd44', sourceColor: 0x00ff00, aci: 3 }, { name: 'BEND', color: '#0000ff' }],
    entities: entities.map((e, i) => i === 1 ? { ...e, trueColor: 255, colorIndex: 3 }
      : i === TEXT ? { ...e, colorIndex: 5, color: 255 } : e) } };
  const mapped = (layers, cam) => run(layers, cam, { exportItems: coloredItems, layerView: true }).view.lines;
  const colors = mapped(palette);
  assert.deepEqual([0, 1, SMALL, LARGE, BEND, TEXT].map(i => of(colors, i).layers),
    [['Green'], ['Blue'], ['Green'], ['Green'], ['Default'], ['Blue']]);
  assert.equal(of(colors, TEXT).unknown, false);
  assert.deepEqual(of(mapped([...palette, cut]), 1).layers, ['Cut'], 'name wins even when ordered last');
  assert.deepEqual(of(mapped([...palette, pre]), SMALL).layers, ['Pre/cut'], 'hole rule wins');
  assert.deepEqual(of(mapped([...palette, pre], { lineLayers: { copies: { 0: { [SMALL]: ['Blue'] } } } }), SMALL).layers, ['Blue']);
  assert.deepEqual(of(mapped([blue, { ...source, sparedColors: [3] }]), LARGE).layers, []);
  const extra = { exportItems: coloredItems, joinConnectedLinework: true };
  const playback = run(palette, undefined, { ...extra, camPreview: true }).plan;
  assert.equal(playback.colors.length, playback.kinds.length);
  assert.ok(playback.colors.includes(green.color) && playback.colors.includes(blue.color));
  const assignedNames = names(palette, undefined, extra);
  assert.ok(assignedNames.includes('Green') && assignedNames.includes('Blue'));
  assert.ok(file(palette, undefined, { ...extra, exportFormat: 'svg' }).includes('#16b8a3'));
  assert.equal(new Parser().parseSync(file(null, undefined, extra)).tables.layer.layers.CUT.colorIndex, 3);

  // By hand: one copy, all copies, and "Don't cut".
  const parts = { '["a","s"]': { [LARGE]: ['Pre/cut', 'Cut'], [TEXT]: [] } };
  const cam = { lineLayers: { parts, copies: { 1: { [LARGE]: null, [SMALL]: ['Cut'] } } } };
  const picked = view([pre, cut], cam);
  assert.deepEqual(of(picked, LARGE).layers, ['Pre/cut', 'Cut']);
  assert.deepEqual([of(picked, LARGE, 1).layers, of(picked, LARGE, 1).hand], [['Cut'], false]);
  assert.deepEqual([of(picked, SMALL, 1).layers, of(picked, SMALL, 1).hand], [['Cut'], true]);
  assert.ok(of(picked, TEXT).skipped && of(picked, TEXT).elements.length, 'still on the canvas');
  assert.ok(!names([pre, cut], cam).includes('TEXT'));
  assert.deepEqual(of(view([cut], cam), LARGE).layers, ['Cut'], 'falls back to what is left');
  assert.deepEqual(of(view([layer('Other', 'auto', { takes: 'cuts' })], cam), LARGE).layers, ['Other'], 'another machine: automatic again');
  assert.ok(of(view([], cam), TEXT).skipped, 'without a machine too');
  const none = Object.fromEntries([OUTLINE, SMALL, LARGE, BEND, TEXT].map(id => [id, []]));
  assert.deepEqual(names([cut], { lineLayers: { copies: { 0: none, 1: none } } }), [], 'no outline is made up for a part left out');

  // Length and time per layer.
  const { runs: [runs], lengths, pierces } = run(all);
  const lengthOf = id => runs.find(r => r.layer === id);
  near(lengthOf('Pre/cut').length, 2 * 4 * Math.PI);
  assert.equal(lengthOf('Pre/cut').pierces, 2);
  near(lengthOf('Bend').length, 80);
  near(lengthOf('Cut').length, 2 * (200 + 20 * Math.PI + 6));
  near(lengths[0], lengthOf('Cut').length + lengthOf('Pre/cut').length);
  assert.equal(pierces[0], 8);
  near(lengthOf('Film').length, lengths[0]);
  const times = layerMinutes(runs, all, { cutSpeed: 1 });
  near(times.find(t => t.id === 'Pre/cut').minutes, 8 * Math.PI / 500 + 0.2);
  assert.ok(!times.some(t => t.id === 'Film'), 'no speed, not timed');

  // Engraving and generated labels.
  settings(3);
  assert.deepEqual(of(view([cut, film]), TEXT).layers, [], 'the rest does not take engraving');
  const mark = layer('Mark', 'auto', { cuts: false, takes: 'marks' });
  assert.deepEqual(of(view([mark, cut]), TEXT).layers, ['Mark']);
  const marked = names([cut, mark]);
  assert.equal(marked.filter(name => name === 'TEXT').length, 2, 'engraving keeps its name');
  assert.ok(marked.filter(name => name === 'Mark').length > 2, 'the labels go there too');
  assert.equal(marked.at(-1), 'Mark');
  assert.ok(names([mark, cut], undefined, { marks: { markText: 'number' } }).filter(name => name === 'Mark').length > 2);
  assert.ok(!names([mark, cut], undefined, { marks: { markText: 'number' } }).includes('CAM_MARKS'));
  const kinds = run([mark, cut], undefined, { camPreview: true }).plan.kinds;
  assert.equal(kinds[0], 'mark');
  assert.equal(kinds.at(-1), 'cut');
  settings('off');

  // Shared edges: once for copies in the same layers, twice otherwise.
  layout([[5, 5], [65, 5]]);
  const length = (lineLayers, removeSharedEdges) => run([pre, cut], { lineLayers }, { removeSharedEdges, joinConnectedLinework: true }).lengths[0];
  near(length(undefined, false) - length(undefined, true), 40);
  const apart = { copies: { 1: { [OUTLINE]: ['Pre/cut'] } } };
  near(length(apart, false), length(apart, true));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('Machine layers: rules, hand choices, file names, order and length per layer passed.');
