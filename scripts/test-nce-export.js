'use strict';

// NCE export: the file's structure, the machine layer and place in the order
// of every path, its curves, and what stops an export.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { processSheets } = require('../main/ipc/export-dxf');
const { adler32, extractSource } = require('../main/formats/nce/reader');
const { writeJob, maxSegments } = require('../main/formats/nce/writer');
const { entityPoints } = require('../main/formats/nce/paths');
const nce = require('../shared/profiles/nce');
const model = require('../shared/profiles/machines');

const near = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b}`);

// An imported file with its drawing before the tables. No customer data.
function sample() {
  const tables = [];
  for (const count of [8, 16]) {
    tables.push(Buffer.from([count, 0, 0, 0]));
    for (let i = 0; i < count; i++) {
      const fields = Buffer.from(`Index=${i % 24};Color=1;Name="L${i}";Feedrate=${1000 + i};CutPower=50;`, 'latin1');
      tables.push(Buffer.from([255, fields.length, 0]), fields);
    }
  }
  const header = Buffer.alloc(64);
  header.write('NCEBIN WEIHONG-NAIKY');
  header.fill(7, 38, 50);
  const body = Buffer.concat([Buffer.from('drawing'), ...tables, Buffer.from('rest')]);
  header.writeUInt32LE(adler32(body), 30);
  return Buffer.concat([header, body]);
}

// Reads what the writer makes, and nothing else.
function readJob(bytes) {
  let at = 64;
  assert.equal(bytes.readUInt32LE(30), adler32(bytes.subarray(64)));
  const u32 = () => bytes.readUInt32LE((at += 4) - 4);
  const blob = () => {
    const size = bytes.readUInt16LE(at) & 0x7fff;
    assert.ok(bytes.readUInt16LE(at) & 0x8000);
    at += 2 + size;
    return bytes.subarray(at - size, at);
  };
  const text = () => { const size = bytes[at++]; return bytes.toString('ascii', at, at += size); };
  const pair = () => { const b = blob(); return [b.readUInt32LE(0), b.readUInt32LE(4)]; };
  const doubles = b => Array.from({ length: b.length / 8 }, (_, i) => b.readDoubleLE(i * 8));
  assert.deepEqual(pair(), [1, 0]);
  const drawn = Array.from({ length: u32() }, () => {
    const type = u32(), [id, slot] = pair();
    assert.equal(text(), '');
    if (type === 0x1200) { const [x, y, u, v] = doubles(blob()); return { id, slot, points: [[x, y, 0], [u, v, 0]] }; }
    assert.equal(type, 0x1840);
    const flags = [...blob()], start = doubles(blob()), count = u32(), values = doubles(blob());
    assert.equal(values.length, count * 3);
    return { id, slot, closed: !!flags[1], points: [[...start, 0], ...Array.from({ length: count }, (_, i) => values.slice(i * 3, i * 3 + 3))] };
  });
  assert.deepEqual(pair(), [2, 0]);
  assert.equal(u32(), 0);
  assert.deepEqual(pair(), [1, 0]);
  const cut = Array.from({ length: u32() }, () => {
    assert.equal(u32(), 0x1200);
    const [sequence, slot] = pair(), info = text(), head = blob();
    let [x, y] = doubles(head.subarray(0, 16));
    const moves = blob(), values = doubles(blob());
    assert.deepEqual([head.readUInt32LE(24), head.readUInt32LE(28)], [moves.length, values.length * 8]);
    const points = [[x, y, 0]];
    for (const move of moves) {
      if (move === 0x21) { const [u, v, bulge] = values.splice(0, 3); points.push([x = u, y = v, bulge]); continue; }
      assert.equal(move >> 4, 1);
      if (move & 1) x = values.shift();
      if (move & 2) y = values.shift();
      points.push([x, y, 0]);
    }
    assert.equal(values.length, 0);
    return { sequence, slot, id: Number(/^CadID=(\d+);CamFlag=Main;$/.exec(info)[1]), points };
  });
  // Both copies of a shape are the same, and the paths are numbered in order.
  assert.deepEqual(cut.map(c => c.id), drawn.map(d => d.id));
  cut.forEach((c, i) => {
    assert.equal(c.sequence, i + 2);
    assert.equal(c.slot, drawn[i].slot);
    assert.deepEqual(c.points, drawn[i].points);
  });
  const start = at;
  at += nce.readTables(bytes.subarray(at)).length;
  const tables = bytes.subarray(start, at);
  assert.deepEqual([u32(), u32(), at], [1, 0, bytes.length]);
  return { cut, drawn, tables };
}

const source = extractSource(sample(), 'sample.nce');
const changed = sample();
changed[60] ^= 1; // not part of the checksum
assert.ok(extractSource(changed, 'a.nce').header);
changed[changed.length - 1] ^= 1;
assert.equal(extractSource(changed, 'a.nce').header, undefined);

// The tables and header come from the imported file unchanged.
{
  const bytes = writeJob(source, [{ slot: 3, points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] }]);
  const original = sample();
  assert.deepEqual(readJob(bytes).tables, Buffer.from(source.data, 'base64'));
  assert.deepEqual(bytes.subarray(0, 30), original.subarray(0, 30));
  assert.deepEqual(bytes.subarray(34, 64), original.subarray(34, 64));
  const points = Array.from({ length: maxSegments + 1 }, (_, i) => ({ x: i, y: i % 2, bulge: i ? 0.1 : 0 }));
  assert.equal(readJob(writeJob(source, [{ slot: 0, points }])).cut[0].points.length, maxSegments + 1);
  for (const slot of [8, -1, undefined]) assert.throws(() => writeJob(source, [{ slot, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }]));
  assert.throws(() => writeJob(source, [{ slot: 0, points: [{ x: 0, y: 0 }, { x: NaN, y: 1 }] }]));
}

// Curves: arcs stay arcs, bulges move from the start of a segment to its end.
{
  const circle = entityPoints({ type: 'CIRCLE', center: { x: 10, y: 5 }, radius: 2 });
  assert.deepEqual(circle.map(p => Math.round((p.bulge || 0) * 1e9) / 1e9), [0, 1, 1]);
  near(circle[1].x, 8); near(circle[1].y, 5);
  assert.deepEqual([circle[2].x, circle[2].y], [circle[0].x, circle[0].y]);
  const quarter = entityPoints({ type: 'ARC', center: { x: 0, y: 0 }, radius: 1, startAngle: 1.5 * Math.PI, endAngle: 0 });
  assert.equal(quarter.length, 2);
  near(quarter[0].y, -1); near(quarter[1].x, 1); near(quarter[1].bulge, Math.tan(Math.PI / 8));
  const slot = entityPoints({ type: 'LWPOLYLINE', closed: true, vertices: [{ x: 0, y: 0 }, { x: 4, y: 0, bulge: 1 }, { x: 4, y: 2 }, { x: 0, y: 2, bulge: 0.5 }] });
  assert.deepEqual(slot.map(p => p.bulge || 0), [0, 0, 1, 0, 0.5]);
  const ellipse = entityPoints({ type: 'ELLIPSE', center: { x: 0, y: 0 }, majorAxisEndPoint: { x: 4, y: 0 }, axisRatio: 0.5 });
  assert.deepEqual(ellipse[0], ellipse.at(-1));
  assert.ok(ellipse.every(p => Math.abs((p.x / 4) ** 2 + (p.y / 2) ** 2 - 1) < 1e-9));
}

// A sheet: marks first, then the parts in their order, holes before outlines.
async function exportWindow() {
  const element = () => ({ dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, removeAttribute() {},
    addEventListener(name, fn) { this[name] = fn; }, querySelectorAll: () => [], querySelector: () => null });
  const ids = {}, find = id => (ids[id] ??= element());
  const i18n = require('../shared/i18n').createI18n('en');
  let sent, answer;
  const window = { NestSettings: require('../shared/settings'), NestUnits: require('../shared/units'),
    NestI18n: { t: i18n.t.bind(i18n), getLanguage: () => 'en' }, NestHelpers: { escapeHtml: text => text }, addEventListener() {},
    electronAPI: { chooseExportFolder: async () => ({ path: '/out' }), exportSheetsDXF: async payload => { sent = payload; return answer; } } };
  window.document = { getElementById: find, querySelectorAll: () => [], createElement: element };
  const file = require.resolve('../renderer/services/export-service');
  require('node:vm').runInNewContext(fs.readFileSync(file, 'utf8'),
    { window, document: window.document, console: { ...console, error() {} }, setTimeout() {} }, { filename: file });
  const { normalizeSettings } = window.NestSettings;
  let settings = normalizeSettings({ exportFormat: 'nce' });
  assert.equal(settings.exportFormat, 'nce');
  const dom = { exportSheetsBtn: element() };
  const service = window.NestExportService.createExportService({ dom, getCurrentNestingSettings: () => settings,
    state: { sheets: [{ width: 80, height: 80, material: 'Steel', materialId: 'a' }],
      nestResult: { strips: [{ strip_width: 50, strip_height: 80, item_count: 1 }] } },
    getNcePresets: id => ({ for: id }) });
  service.bind();
  const click = async result => { answer = result; await dom.exportSheetsBtn.click(); return find('exportResultText').textContent; };
  assert.match(await click({ success: true, fileCount: 1, leftOut: ['leads'] }), /Not in NCE files yet: Leads/);
  assert.equal(sent.exportFormat, 'nce');
  assert.equal(sent.strips[0].nce.for, 'a');
  const text = await click({ success: false, error: 'x', errorCode: 'NCE_PRESET', errorDetails: { layers: 'Mark', material: '' } });
  assert.match(text, /No preset for Mark with this material: Not specified/);
  settings = normalizeSettings({ exportFormat: 'dxf' });
  await click({ success: true, fileCount: 1 });
  assert.equal(sent.strips[0].nce, undefined);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-nce-'));
try {
  const inputPath = path.join(dir, 'input.json'), json_path = path.join(dir, 'sheet.json');
  const polygon = [[0, 0], [60, 0], [60, 40], [0, 40]];
  const line = (x1, y1, x2, y2, layer = 'CUT') => ({ type: 'LINE', layer, start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, vertices: [{ x: x1, y: y1 }, { x: x2, y: y2 }] });
  // The outline in pieces drawn both ways, with a rounded corner.
  const entities = [line(0, 0, 60, 0), line(60, 40, 60, 0), line(60, 40, 5, 40),
    { type: 'ARC', layer: 'CUT', center: { x: 5, y: 35 }, radius: 5, startAngle: Math.PI / 2, endAngle: Math.PI }, line(0, 35, 0, 0),
    { type: 'CIRCLE', layer: 'CUT', center: { x: 40, y: 20 }, radius: 10 }, line(50, 5, 50, 15, 'MARK'), line(10, 5, 10, 35, 'MARK')];
  const exportItems = { 0: { polygon, entities, source_name: 'A.dxf', source_file_id: 'a', source_shape_id: 's', holes: [],
    layers: [{ name: 'CUT' }, { name: 'MARK' }] } };
  fs.writeFileSync(inputPath, JSON.stringify({ items: [{ id: 0, shape: { data: polygon } }], settings: { engravingLayer: 'off', sheetMargin: 0 } }));
  fs.writeFileSync(json_path, JSON.stringify({ solution: { layout: { placed_items: [[5, 5], [80, 5]]
    .map(translation => ({ item_id: 0, transformation: { translation, rotation: 0 } })) } } }));

  const machine = model.newMachine('m', 'Laser');
  Object.assign(machine, { type: 'fiber', controller: 'weihong', materialIds: ['a'] });
  const layers = [['mark', 'Mark'], ['cut', 'CUT']].map(([id, name]) => model.syncFields('layer', { id, machineId: 'm', name, operation: id }, machine));
  const library = model.validate({ ...model.emptyLibrary(), machines: [machine], selectedMachineId: 'm', layers,
    materials: [model.syncFields('material', { id: 'a', name: 'Steel', thicknessMm: 1 })] });
  assert.deepEqual(nce.exportPresets(library, 'a'), { mixed: false, template: null, slots: {} });
  // A file imported before exports existed gets its header by importing again.
  const { header, ...old } = source;
  const own = library.machines[0];
  assert.equal(nce.addSource(own, old), true);
  assert.equal(nce.addSource(own, source), true);
  assert.equal(own.nceSources.length, 1);
  assert.equal(own.nceSources[0].header, header);
  assert.equal(nce.addSource(own, source), false);
  assert.throws(() => nce.readSource({ ...source, header: 'x' }));
  nce.linkLayer(library, model, 'cut', 'a', { sourceId: source.id, table: 'A', index: 0 });
  nce.linkLayer(library, model, 'mark', 'a', { sourceId: source.id, table: 'B', index: 9 });
  model.validate(library);
  const presets = nce.exportPresets(library, 'a');
  assert.deepEqual(presets.slots, { cut: 0, mark: 1 });

  const run = (more = {}, options = {}) => {
    const outputDir = fs.mkdtempSync(path.join(dir, 'out-'));
    const result = processSheets({ inputPath, exportItems, outputDir, exportFormat: 'nce', ...options,
      strips: [{ index: 1, sheet_width: 200, strip_height: 80, json_path, material: 'Steel', layers: model.layerPlan(library, 'a'), nce: presets, ...more }] }, false);
    const files = fs.readdirSync(outputDir);
    return { ...result, files, job: files.length ? readJob(fs.readFileSync(path.join(outputDir, files[0]))) : null };
  };
  const plain = run();
  assert.ok(plain.success, plain.error);
  assert.ok(plain.files.length === 1 && plain.files[0].endsWith('.nce'));
  assert.deepEqual(plain.leftOut, []);
  const { cut } = plain.job;
  assert.deepEqual(cut.map(c => c.slot), [1, 1, 1, 1, 0, 0, 0, 0]);
  // Marks go to the nearest next line, part by part, in either direction.
  assert.deepEqual(cut.slice(0, 4).map(c => c.points.map(p => p.slice(0, 2))),
    [[[15, 10], [15, 40]], [[55, 20], [55, 10]], [[90, 10], [90, 40]], [[130, 20], [130, 10]]]);
  // Per part the hole, then the outline as one closed path.
  for (const [i, x] of [[4, 5], [6, 80]]) {
    assert.deepEqual(cut[i].points.map(p => p[2]).map(Math.round), [0, 1, 1]);
    near(cut[i].points[0][0], x + 50); near(cut[i].points[0][1], 25);
    const outline = cut[i + 1].points;
    assert.equal(outline.length, 6);
    assert.deepEqual(outline[0], outline.at(-1).map((v, n) => (n === 2 ? 0 : v)));
    // Left turns bulge the other way when the outline runs clockwise.
    let area = 0;
    outline.forEach((p, n) => { const q = outline[(n + 1) % outline.length]; area += p[0] * q[1] - q[0] * p[1]; });
    near(outline.find(p => p[2])[2], Math.sign(area) * Math.tan(Math.PI / 8), 1e-9);
  }
  // With a kerf the cuts move by half of it, the marks don't.
  const { moveOutline } = require('../shared/kerf');
  const kerfed = run({}, { exportItems: { 0: { ...exportItems[0], polygon: moveOutline(polygon, 0.1), part_polygon: polygon, kerf: { width: 0.2, by: 'kenzap' } } } }).job.cut;
  assert.deepEqual(kerfed.map(c => c.slot), cut.map(c => c.slot));
  assert.deepEqual(kerfed.slice(0, 4), cut.slice(0, 4));
  near(Math.abs(kerfed[4].points[0][0] - kerfed[4].points[1][0]), 19.8);
  assert.equal(kerfed[5].points.length, 6);
  const span = axis => { const own = kerfed[5].points.map(p => p[axis]); return Math.max(...own) - Math.min(...own); };
  near(span(0), 60.2); near(span(1), 40.2);
  // The order set by hand is the order in the file.
  const manual = run({ cam: { order: 'manual', sequence: [1, 0] } }).job.cut;
  assert.ok(manual[4].points[0][0] > 100 && manual[6].points[0][0] < 100);
  assert.ok(manual[0].points[0][0] > 80);
  // Lead-ins and micro-joints are left out, and the export says so.
  const led = run({ cam: { leadType: 'arc', leadLength: 3, tabCount: 2 } });
  assert.deepEqual(led.leftOut, ['leads', 'tabs']);
  assert.deepEqual(led.job, plain.job);
  // Generated labels run with the marks; a machine without a layer for them says so.
  const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const withLabels = on => fs.writeFileSync(inputPath, JSON.stringify({ ...input, settings: { ...input.settings, engravingLayer: on ? 'TEXT' : 'off' } }));
  withLabels(true);
  const labelled = run();
  assert.ok(labelled.success, labelled.error);
  const slots = labelled.job.cut.map(c => c.slot);
  assert.ok(slots.filter(slot => slot === 1).length > 4 && slots.lastIndexOf(1) < slots.indexOf(0));
  assert.equal(run({ layers: model.layerPlan(library, 'a').filter(layer => layer.cuts) }).errorCode, 'NCE_LAYER');
  withLabels(false);
  // The sheet outline would be cut.
  assert.deepEqual(run({}, { includeSheetOutline: true }).job, plain.job);

  // Nothing is written unless every line has a layer and every layer a preset.
  const fails = (more, code, details) => {
    const result = run(more);
    assert.equal(result.success, false);
    assert.equal(result.errorCode, code);
    assert.deepEqual(result.errorDetails, details);
    assert.deepEqual(result.files, []);
  };
  fails({ nce: null }, 'NCE_MACHINE', undefined);
  fails({ nce: { ...presets, mixed: true } }, 'NCE_MIXED', { material: 'Steel' });
  fails({ nce: { ...presets, slots: { cut: 0 } } }, 'NCE_PRESET', { layers: 'Mark', material: 'Steel' });
  fails({ layers: [] }, 'NCE_LAYER', { layers: 'CUT, MARK' });
  fails({ nce: { ...presets, template: { name: 'old.nce', data: source.data } } }, 'NCE_TEMPLATE', { name: 'old.nce' });
  // A machine that takes no NCE files keeps its presets to itself.
  own.controller = 'generic';
  assert.equal(nce.exportPresets(library, 'a'), null);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
exportWindow().then(() => console.log('NCE export tests passed.'));
