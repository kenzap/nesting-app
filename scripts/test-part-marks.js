'use strict';

// Labels on the parts: what they say, small parts, where they go, and the
// settings they come from.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DxfParser = require('dxf-parser');
const { EXTRA_STROKES, sanitizeLabelText, labelTexts, layoutPartLabel, engravingLayerNames } = require('../shared/engraving-layout');
const { normalizeSettings } = require('../shared/settings');
const { processSheets } = require('../main/ipc/export-dxf');

const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
const texts = (...args) => labelTexts(...args).map(({ text }) => text);

// ── What a label says ──
const names = ['Bracket_A12', 'Clip_A12', 'Plate-7'];
assert.deepEqual(texts('off', 'Plate-7', 1, names), []);
assert.deepEqual(texts('number', 'Plate-7', 3, names), ['3']);
assert.deepEqual(labelTexts('last', 'Plate-7', 1, names, 2), [{ text: 'e-7' }]);
assert.deepEqual(labelTexts('last', 'Clip_A12', 1, names, 2), [{ text: '12', repeats: true }], 'the choice stands, and says that it repeats');
assert.deepEqual(texts('last', '44924_1', 1, [], 2), ['4_1']);
assert.deepEqual(texts('last', '44924_1', 1, [], 1), ['1']);

// ── Other alphabets ──
assert.equal(sanitizeLabelText('КБ.01 - Пластина'), 'KБ.01 - ПЛACTИHA'); // the first is drawn with the Latin K
assert.equal(sanitizeLabelText('Й'.normalize('NFD')), 'Й', 'a Mac file name');
assert.equal(sanitizeLabelText('Šķērslis Größe (2)'), 'SKERSLIS GROSSE  2');
const plates = ['01', '02', '05'].map(n => `КБ.${n} - Пластина`);
assert.deepEqual(texts('name', plates[0], 1, plates), [plates[0], 'КБ.01'], 'ИНА ends them all');
assert.deepEqual([1, 2, 3, 4, 9].flatMap(count => ['first', 'last'].map(side => texts(side, plates[1], 1, plates, count).join())),
  ['К', 'а', 'КБ', 'на', 'КБ.0', 'ина', 'КБ.02', 'тина', 'КБ.02 - Пласт', '2 - Пластина'], 'each choice differs');
assert.deepEqual(texts('last', 'A-7', 1, [], 9), ['A-7'], 'a name with fewer');
assert.deepEqual(labelTexts('first', plates[1], 1, plates, 3), [{ text: 'КБ.0', repeats: true }]);
assert.deepEqual(texts('first', '零件', 1, [], 1), []);

// ── Part number: the first word with one ──
const partNumber = (name, all = []) => labelTexts('part-number', name, 1, all);
assert.deepEqual(plates.map(name => partNumber(name, plates)), [[{ text: 'КБ.01' }], [{ text: 'КБ.02' }], [{ text: 'КБ.05' }]]);
assert.deepEqual(partNumber('Bracket_A12', names), [{ text: 'A12', repeats: true }], 'Clip_A12 has it too');
assert.deepEqual(['Plate-705', 'Лист (B-7), 3 mm', 'Опора', '零件 7', '零件7'].map(name => partNumber(name).map(({ text }) => text).join()), ['Plate-705', 'B-7', 'Опора', '7', '']);
assert.equal(normalizeSettings({ markText: 'part-number' }).markText, 'part-number');
assert.deepEqual(texts('first', plates[0], 1, [plates[0], 'Опора 7'], 2), ['КБ']);
assert.deepEqual(labelTexts('last', 'АВ', 1, ['АВ', 'AB'], 2), [{ text: 'АВ', repeats: true }], 'Cyrillic and Latin letters that look the same');
assert.deepEqual(texts('name', '零件-7', 1, ['零件-7', '板-8']), ['零件-7', '7'], 'what can be drawn is enough');
assert.deepEqual(texts('name', '零件', 1, ['零件']), []);
assert.deepEqual(texts('name', '零件-7', 1, ['零件-7', '板-7']), []);
for (const [letter, strokes] of Object.entries(EXTRA_STROKES)) {
  assert.ok(strokes.length && strokes.flat(2).every(n => n >= 0.1 && n <= 0.9), letter);
}
for (const letter of 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯҐЄІЇЎЉЊЏЋЂЈЅЃЌ') assert.ok(sanitizeLabelText(letter), letter);

assert.deepEqual(texts('first', 'Clip_A12', 1, names, 1), ['C']);
assert.deepEqual(labelTexts('first', 'clip', 1, ['clip', 'Cover'], 1), [{ text: 'c', repeats: true }], 'letters are engraved in capitals');
assert.deepEqual(labelTexts('name', 'Plate-7', 1, names), [{ text: 'Plate-7' }, { text: '7', shortened: true }]);
assert.deepEqual(texts('name', 'Clip_A12', 1, names), ['Clip_A12'], 'a name is not shortened to what another part has too');

// ── Small parts ──
const fit = (w, h, more) => layoutPartLabel({ mode: 'name', name: 'BRACKET_A12', number: 1, names: ['BRACKET_A12', 'X'], outerPolygon: rect(w, h), ...more });
assert.equal(fit(300, 200).text, 'BRACKET_A12');
const small = fit(18, 12);
assert.ok(small.text === 'A12' && small.shortened && small.charH >= 3 && small.charH < 6, JSON.stringify(small));
assert.equal(fit(18, 12, { names: ['BRACKET_A12', 'CLIP_A12'] }), null);
assert.equal(fit(5, 5), null);
assert.equal(fit(300, 200, { height: 7 }).charH, 7);
assert.equal(fit(18, 12, { height: 7 }), null, 'a set height is kept');

// ── Engraving by name ──
const machine = [{ name: 'Mark', names: ['mark'], cuts: false, takes: 'marks' }, { name: 'Cut', names: ['cut'], cuts: true, takes: 'cuts' }];
const engraving = (layers, setting, on) => engravingLayerNames(layers.map(name => ({ name })), setting, on);
assert.deepEqual(engraving(['CUT', 'TEXT'], '2'), ['TEXT']);
assert.deepEqual(engraving(['CUT', 'TEXT'], 'off'), []);
assert.deepEqual(engraving(['MARK', 'CUT'], '2'), ['CUT'], 'without a machine the place decides');
assert.deepEqual(engraving(['MARK', 'CUT'], '2', machine), ['MARK']);
assert.deepEqual(engraving(['CUT', 'MARK'], 'off', machine), ['MARK']);
assert.deepEqual(engraving(['MARK', 'OUTLINE'], '2', machine), ['MARK'], 'something must be left to cut');
assert.deepEqual(engraving(['CUT', 'TEXT'], '2', machine), ['TEXT'], 'an unknown name is still found by its place');
assert.deepEqual(engraving(['CUT', 'MARK'], '2', machine.slice(1)), ['MARK'], 'nothing changes without a layer for marks');

// ── Settings from before ──
const read = input => { const { markText, markHeight, markStyle, engravingLayer } = normalizeSettings(input); return [markText, markHeight, markStyle, engravingLayer]; };
assert.deepEqual(read({}), ['name', 0, 'simple', '2']);
assert.deepEqual(read({ engravingLayer: '3', engravingStyle: 'stroked' }), ['name', 0, 'stroked', '3']);
assert.deepEqual(read({ engravingLayer: '2', engravingStyle: 'last-two-digits' }), ['last', 0, 'simple', '2']);
const counted = input => { const { markText, markCount } = normalizeSettings(input); return [markText, markCount]; };
assert.deepEqual(counted({ engravingLayer: '2', engravingStyle: 'last-two-digits' }), ['last', 2]);
assert.deepEqual(counted({ engravingLayer: '2', engravingStyle: 'first-char' }), ['first', 1]);
assert.deepEqual(counted({ markText: 'first-three-chars' }), ['first', 3]);
assert.deepEqual(counted(normalizeSettings({ markText: 'last', markCount: 7 })), ['last', 7]);
assert.deepEqual([0, 12, 2.4, 'x'].map(markCount => counted({ markCount })[1]), [1, 9, 2, 3]);
assert.deepEqual(read({ engravingLayer: 'off', engravingStyle: 'first-char' }), ['off', 0, 'simple', 'off']);
assert.deepEqual(read({ markText: 'number', markHeight: 4, engravingLayer: 'off' }), ['number', 4, 'simple', 'off'], 'set since: stays');
assert.deepEqual(read({ markText: 'x', markHeight: -1, markStyle: 'x' }), ['name', 0, 'simple', '2']);
assert.ok(!('engravingStyle' in normalizeSettings({ engravingStyle: 'simple' })));

// ── A sheet ──
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-part-marks-'));
try {
  const parts = [[300, 200, 'Bracket_A12-qty2', 'Bracket_A12'], [18, 12, 'Plate-705', 'Plate-705'], [4, 4, 'Pin', 'Pin']];
  const inputPath = path.join(dir, 'input.json'), json_path = path.join(dir, 'sheet.json');
  // Nested with the labels off: what is set now counts.
  fs.writeFileSync(inputPath, JSON.stringify({ items: parts.map(([w, h], id) => ({ id, shape: { data: rect(w, h) } })), settings: { markText: 'off', sheetMargin: 0 } }));
  fs.writeFileSync(json_path, JSON.stringify({ solution: { layout: { placed_items: [[0, 0], [310, 0], [340, 0]].map((translation, item_id) => ({ item_id, transformation: { rotation: 0, translation } })) } } }));
  const exportItems = Object.fromEntries(parts.map(([w, h, name, part_label], id) => [id, { polygon: rect(w, h), source_name: `${name}.dxf`, part_label, holes: [], layers: [{ name: 'CUT' }, { name: 'TEXT' }],
    entities: [{ type: 'LWPOLYLINE', layer: 'CUT', shape: true, vertices: rect(w, h).map(([x, y]) => ({ x, y })) }] }]));
  const layers = machine.map(layer => ({ ...layer, id: layer.name, color: '#16b8a3', rule: 'auto', maxSize: 5, dxfLayer: '', spared: [], cutSpeed: 1000, pierceTime: 0, passes: 1 }));
  const run = (marks, more = {}, estimate = false) => {
    const result = processSheets({ inputPath, exportItems, outputDir: dir, marks, strips: [{ index: 1, json_path, sheet_width: 400, strip_height: 200, ...more }], ...(estimate ? { camPreview: true } : {}) }, estimate);
    assert.ok(result.success, result.error);
    if (estimate) return result.plan;
    const file = fs.readdirSync(dir).find(name => name.endsWith('.dxf'));
    return { ...result, entities: new DxfParser().parseSync(fs.readFileSync(path.join(dir, file), 'utf8')).entities };
  };
  const plan = run({ markText: 'name', markHeight: 0, markStyle: 'simple' }, {}, true);
  assert.deepEqual([plan.marks, plan.unmarked, plan.unwritable, plan.shortened, plan.repeats], [2, [2], [], [1], []]);
  const short = run({ markText: 'last', markCount: 2 }, {}, true);
  assert.deepEqual([short.marks, short.unmarked, short.shortened], [2, [2], []]);
  // A quantity in the file name is not part of the name.
  const lines = result => result.entities.filter(entity => entity.type === 'LINE');
  const inPart = (result, x0, x1) => lines(result).filter(({ vertices }) => vertices.every(v => v.x > x0 && v.x < x1)).length;
  const twelve = run({ markText: 'last', markCount: 2 });
  exportItems[0].part_label = 'Other_12';
  assert.equal(inPart(twelve, 0, 300), inPart(run({ markText: 'last', markCount: 2 }), 0, 300));
  exportItems[0].part_label = parts[0][3];

  // Off, by place, on their own layer, and on the machine's.
  const on = result => [...new Set(lines(result).map(entity => entity.layer))];
  assert.deepEqual(on(run({ markText: 'off' })), []);
  assert.deepEqual(on(run(undefined)), [], 'without a word from the app the saved job decides');
  assert.equal(twelve.unlabeledCount, 1);
  assert.deepEqual(on(twelve), ['TEXT']);
  assert.ok(twelve.entities[0].layer === 'TEXT' && twelve.entities.at(-1).layer === 'CUT', 'labels before cuts');
  for (const markText of ['name', 'number', 'last']) assert.deepEqual(on(run({ markText }, { layers })), ['Mark']);
  fs.writeFileSync(inputPath, fs.readFileSync(inputPath, 'utf8').replace('"markText"', '"engravingLayer":"off","markText"'));
  assert.deepEqual(on(run({ markText: 'name' })), ['CAM_MARKS']);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('Part marks: texts, unique short names, small parts, engraving layers by name, old settings, and labels in the file passed.');
