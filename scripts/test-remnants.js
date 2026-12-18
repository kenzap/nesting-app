'use strict';

// Remnants: the voids of a cut sheet, free area, what survives reading the
// library back, and the outlines export hands over for one sheet.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { createRemnant, remnantFromContour, validRemnant, voidsOf, freeArea, thumbnailSvg } = require('../shared/remnants');

const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

// A part nested in a frame's hole lies inside the frame's void: dropped.
const frame = rect(100, 100);
const inner = rect(20, 20, 40, 40);
const apart = rect(50, 50, 200, 0);
assert.equal(voidsOf([frame, inner, apart]).length, 2);

const remnant = createRemnant({ name: '  Retal  ', material: 'wood', width: 300, height: 300, outlines: [frame, inner, apart], source: 'job', now: 1 });
assert.equal(remnant.name, 'Retal');
assert.equal(remnant.source, 'job');
assert.equal(freeArea(remnant).free, 300 * 300 - 100 * 100 - 50 * 50);
assert.ok(Math.abs(freeArea(remnant).share - 77500 / 90000) < 1e-9);

// A measured piece has no voids and gets a name from its size.
const measured = createRemnant({ width: 120, height: 80 });
assert.equal(measured.voids.length, 0);
assert.equal(measured.name, '120 × 80');
assert.equal(freeArea(measured).share, 1);

// Drawn in a DXF: an L-shaped piece with a hole, partly left of the origin.
const ell = [[-10, 0], [90, 0], [90, 40], [30, 40], [30, 100], [-10, 100]];
const drawn = remnantFromContour({ name: 'L', outline: ell, holes: [rect(10, 10, 0, 10)] });
assert.equal(drawn.source, 'dxf');
assert.equal(drawn.width, 100, 'moved onto the origin');
assert.equal(drawn.height, 100, 'y already on it: kept');
assert.deepEqual(drawn.outline[0], [0, 0]);
assert.deepEqual(drawn.voids[0][0], [10, 10]);
assert.equal(freeArea(drawn).free, 100 * 40 + 40 * 60 - 100);
assert.match(thumbnailSvg(drawn), /^<svg[^>]*><path d="M0,100/, 'the outline, not the rectangle');
assert.equal(validRemnant(JSON.parse(JSON.stringify(drawn))).outline.length, 6, 'survives the library file');

// Nesting into a remnant (main/utils/remnant-fill.js).
const { freeRegions, withoutLooseBits, fillRemnant, remnantStrip, ringArea } = require('../main/utils/remnant-fill');
const sheet = { width: 300, height: 300, voids: [rect(150, 150, 75, 75), rect(40, 40, 10, 10), rect(30, 300, 270, 0)] };
const regions = freeRegions(sheet);
assert.equal(regions.length, 1, 'voids inside the material are joined to its edge');
assert.ok(Math.abs(ringArea(regions[0]) - (90000 - 152 * 152 - 42 * 42 - 31 * 300)) < 100, 'the free material, less a 1 mm margin round each void and the thin slits');
assert.ok(Math.abs(ringArea(freeRegions(drawn)[0]) - freeArea(drawn).free) < 50, 'a drawn outline is the material');
// A C-shaped part open towards the near edge: the slit must start on the
// C itself, not in the material it wraps.
const cShape = [[50, 50], [150, 50], [150, 150], [50, 150], [50, 140], [140, 140], [140, 60], [50, 60]];
const withC = { width: 300, height: 300, voids: [cShape] };
assert.equal(freeRegions(withC).length, 1);
assert.ok(Math.abs(ringArea(freeRegions(withC)[0]) - (90000 - ringArea(cShape) - 580)) < 50, 'a C-shaped void (580 mm round, 1 mm margin) is joined to the edge');
// Material boxed in by cut parts falls out: it becomes a void.
const box = { width: 300, height: 300, voids: [rect(100, 10, 100, 100), rect(100, 10, 100, 190), rect(10, 80, 100, 110), rect(10, 80, 190, 110)] };
const solid = withoutLooseBits(box);
assert.equal(solid.voids.length, 5, 'the boxed-in square is dropped');
assert.ok(Math.abs(ringArea(solid.voids[4]) - 79 * 79) < 1, 'less half a millimetre round it');
// Held only by a neck under 1 mm (a wall stopping 0.6 mm short): loose too.
const necked = { ...box, voids: [...box.voids.slice(0, 3), rect(10, 79.4, 190, 110)] };
assert.equal(withoutLooseBits(necked).voids.length, 5, 'a thin neck does not hold');
assert.equal(freeRegions(box).length, 1, 'only the main piece is filled');
assert.equal(withoutLooseBits(withC), withC, 'one piece: unchanged');

(async () => {
  // The cutout mode packs as many copies as it can: this stand-in has room
  // for three parts of 0 in all, two at a time, none of 1.
  const square = { id: 0, demand: 5, allowed_orientations: [0], shape: { data: rect(50, 50) } };
  const big = { id: 1, demand: 1, allowed_orientations: [0], shape: { data: rect(200, 200) } };
  const requests = [];
  let room = 3;
  const runCutout = async request => {
    requests.push(request);
    const [item] = request.items;
    const count = item.id === 0 ? Math.min(item.demand, room, 2) : 0;
    room -= count;
    return { success: true, placements: Array.from({ length: count }, (_, k) => ({ item_id: 0, transformation: { rotation: 0, translation: [(3 - room - k) * 60, 0] } })) };
  };
  const placed = await fillRemnant(sheet, [big, square], 1, runCutout);
  assert.equal(placed.length, 3, 'asks again for what is left of a part');
  assert.equal(requests.filter(r => r.items.some(i => i.id === 1)).length, 1, 'a shape that did not fit is not tried again');
  assert.ok(requests.every(r => r.items.length === 1 && r.hole.length >= 3 && r.parent.length === 4 && r.spacing === 1));
  const squares = requests.filter(r => r.items[0].id === 0);
  assert.ok(ringArea(squares[1].hole) < ringArea(squares[0].hole) - 2 * 50 * 50, 'placed parts are cut away from the free material');

  const { json, strip } = remnantStrip({ ...drawn, id: 'r1' }, placed.map(p => ({ ...p, item_id: 7 })), [{ id: 7, shape: { data: rect(50, 50) } }]);
  assert.equal(json.solution.layout.placed_items.length, 3);
  assert.equal(strip.remnant_id, 'r1');
  assert.match(strip.svg, /<g id="item_7">\s*<path[^>]*fill="#7A7A7A" fill-opacity="0.5"/, 'parts drawn as the engine draws them');
  assert.match(strip.svg, /id="remnant_voids"[^]*fill="url\(#remnantHatch\)"/, 'voids hatched');
  assert.equal((strip.svg.match(/<use href="#item_7"/g) || []).length, 3);
  console.log('remnant fill tests passed');
})().catch(error => { console.error(error); process.exitCode = 1; });

// Read back from disk: broken entries are dropped, odd fields cleaned.
assert.equal(validRemnant({ id: 'a', width: 0, height: 10 }), null);
assert.equal(validRemnant({ id: '', width: 10, height: 10 }), null);
assert.equal(validRemnant('x'), null);
const cleaned = validRemnant({ id: 'r1<script>', width: '50', height: 40, voids: [[[0, 0], [1, 'x'], [1, 1]], 'bad', [[0, 0], [5, 0], [5, 5]]], source: 'other' });
assert.equal(cleaned.id, 'r1script');
assert.equal(cleaned.width, 50);
assert.equal(cleaned.voids.length, 1, 'rings with fewer than 3 valid points are dropped');
assert.equal(cleaned.source, 'manual');

// One sheet's placed outlines, from the export code, in sheet millimetres.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-remnants-'));
try {
  const inputPath = path.join(directory, 'input.json');
  const sheetPath = path.join(directory, 'sheet.json');
  fs.writeFileSync(inputPath, JSON.stringify({ items: [{ id: 0, shape: { data: rect(10, 20) } }], settings: { engravingLayer: 'off' } }));
  fs.writeFileSync(sheetPath, JSON.stringify({ solution: { layout: { placed_items: [
    { item_id: 0, transformation: { rotation: 0, translation: [5, 5] } },
    { item_id: 0, transformation: { rotation: 90, translation: [100, 0] } },
  ] } } }));
  const load = Module._load;
  Module._load = function stub(request, ...rest) {
    return request === 'electron' ? { ipcMain: { handle() {} } } : load.call(this, request, ...rest);
  };
  const { processSheets } = require('../main/ipc/export-dxf');
  Module._load = load;
  const result = processSheets({ inputPath, outlinesOnly: true,
    strips: [{ sheet_number: 1, json_path: sheetPath, sheet_width: 300, strip_height: 200, sheet_margin: 2 }] }, true);
  assert.equal(result.success, true, result.error);
  const [sheet] = result.sheets;
  assert.equal(sheet.width, 300);
  assert.equal(sheet.height, 200);
  assert.deepEqual(sheet.outlines[0][0], [7, 7], 'placements are offset by the sheet margin');
  const turned = sheet.outlines[1].map(([x, y]) => [Math.round(x), Math.round(y)]);
  assert.deepEqual(turned[1], [102, 12], 'turned with the part');
  assert.equal(fs.readdirSync(directory).length, 2, 'nothing is written');
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}

console.log('remnants tests passed');
