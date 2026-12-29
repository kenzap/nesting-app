'use strict';

// Sheets on hand: the shared model (shared/sheet-stock.js), the fill
// around a stand-in cutout engine (main/utils/stock-fill.js) and the
// stock IPC's numbering of the parts it takes (main/ipc/sheet-stock.js).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const stock = require(path.join(root, 'shared/sheet-stock.js'));
const { fillSheet, stockStrip, outlineOf } = require(path.join(root, 'main/utils/stock-fill.js'));
const { fillStock } = require(path.join(root, 'main/ipc/sheet-stock.js'));
const { stockSlots, automaticSlots } = require('../main/utils/stock-barriers');

const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

// ── Model ─────────────────────────────────────────────────────

const bySize = stock.sheetBySize({ width: 1500, height: 1250, quantity: 3, material: ' S280GD ' });
assert.equal(bySize.kind, 'size');
assert.equal(bySize.outline, null);
assert.equal(bySize.material, 'S280GD', 'material is trimmed');
assert.equal(bySize.quantity, 3);
assert.equal(stock.sheetBySize({ width: 0, height: 100 }), null, 'a sheet needs a size');
assert.equal(stock.validSheet({ ...bySize, quantity: 5000 }).quantity, stock.MAX_QUANTITY);
assert.equal(stock.validSheet({ ...bySize, quantity: -2 }).quantity, 1);

// A drawing away from the origin, with a hole and a loose contour inside
// it (material already gone) and one outside it (ignored).
const dxf = stock.sheetFromContours({
  name: 'offcut-a',
  material: 'S280GD',
  contours: [
    { outline: rect(50, 50, 600, 600) },
    { outline: rect(1000, 500, 100, 200), holes: [rect(100, 100, 200, 300)] },
    { outline: rect(80, 80, 1500, 100) },
  ],
});
assert.equal(dxf.kind, 'dxf');
assert.equal(dxf.width, 1000, 'the largest contour is the sheet');
assert.equal(dxf.height, 500);
assert.deepEqual(dxf.outline[0], [0, 0], 'moved to the origin');
assert.equal(dxf.voids.length, 2, 'its hole and the contour inside it are voids');
assert.ok(dxf.voids.some(ring => ring.some(([x, y]) => x === 100 && y === 100)), 'voids move with the outline');
assert.equal(stock.sheetFromContours({ contours: [{ outline: [[0, 0], [1, 1]] }] }), null);
assert.equal(stock.materialArea(dxf), 1000 * 500 - 100 * 100 - 50 * 50);
assert.match(stock.thumbnailSvg(dxf), /^<svg [^>]*viewBox=/);
const withHole = hole => stock.sheetFromContours({ contours: [{ outline: rect(100, 100), holes: [hole] }] });
assert.equal(withHole(rect(0.5, 0.5, 10, 10)).voids.length, 1, 'keep sub-mm holes');
assert.equal(withHole([...rect(5, 5), [NaN, 0]]), null, 'invalid hole cannot become usable area');
assert.equal(withHole(Array.from({ length: stock.MAX_RING_POINTS + 1 }, (_, i) => [i, i % 2])), null);
assert.equal(stock.validSheet({ ...dxf, voids: Array(stock.MAX_VOIDS + 1).fill(rect(5, 5)) }), null);

const list = [bySize, dxf, stock.sheetBySize({ width: 800, height: 600, material: 'AlMg3' })];
assert.deepEqual(stock.sheetsFor(list, 's280gd').map(sheet => sheet.id), [bySize.id, dxf.id],
  'material matches ignoring case, in list order');
assert.equal(stock.normalizeList([...list, list[0], { id: '', kind: 'size' }]).length, 3, 'duplicates and invalid sheets are dropped');

const consumed = stock.consume(list, { [bySize.id]: 2, [dxf.id]: 1 });
assert.equal(consumed.find(sheet => sheet.id === bySize.id).quantity, 1, 'cut copies come off the quantity');
assert.equal(consumed.some(sheet => sheet.id === dxf.id), false, 'a used-up sheet leaves the list');
assert.equal(consumed.length, 2);

// ── Fill ──────────────────────────────────────────────────────

assert.deepEqual(outlineOf(bySize, 10), [[10, 10], [1490, 10], [1490, 1240], [10, 1240]], 'a sheet by size keeps the margin');
assert.equal(outlineOf(dxf, 10), dxf.outline, 'a DXF outline is used as drawn');

// A stand-in for the native cutout mode: puts up to two copies in the
// region's lower-left corner when they fit there side by side.
function fakeCutout(requests) {
  return async request => {
    requests.push(request);
    const [item] = request.items;
    const xs = request.hole.map(p => p[0]), ys = request.hole.map(p => p[1]);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const iw = Math.max(...item.shape.data.map(p => p[0])), ih = Math.max(...item.shape.data.map(p => p[1]));
    const placements = [];
    for (let i = 0; i < Math.min(2, item.demand); i++) {
      const x = box.x + 1 + i * (iw + request.spacing + 1);
      if (x + iw > box.x + box.w - 1 || ih > box.h - 2) break;
      placements.push({ item_id: item.id, transformation: { rotation: 0, translation: [x, box.y + 1] } });
    }
    return { success: true, placements };
  };
}

(async () => {
  const items = [
    { id: 0, demand: 3, allowed_orientations: [0], shape: { type: 'simple_polygon', data: rect(100, 50) } },
    { id: 1, demand: 1, allowed_orientations: [0], shape: { type: 'simple_polygon', data: rect(5000, 50) } },
  ];
  const requests = [];
  const short = { ...bySize, width: 500, quantity: 2 };
  assert.deepEqual(stockSlots([short, { ...short, width: 800, quantity: 1 }], 5, 5, 200).map(s => s.width), [500, 500, 800]);
  assert.deepEqual(stockSlots([short, dxf], 0, 5, 200), [short, short, dxf]);
  const editor = require('../shared/placement-editor');
  const notched = { outline: [[0,0],[100,0],[100,100],[55,100],[55,30],[45,30],[45,100],[0,100]],
    voids: [rect(10, 10, 10, 10).reverse()] };
  assert.equal(editor.onStock(rect(5, 5, 120, 10), notched), false, 'completely off the sheet');
  assert.equal(editor.onStock(rect(80, 10, 5, 45), notched), false, 'all corners inside but edge crosses notch');
  assert.equal(editor.onStock(rect(30, 30), notched), false, 'enclosed void');
  assert.equal(editor.onStock(rect(25, 30, 20, 0), notched), true, 'contact on hole and outer edges');
  const frame = { width: 100, height: 100, margin: 0, stock: notched };
  const at = (x, y) => [{item_id:0, transformation:{translation:[x,y],rotation:0}}];
  const parts = [{shape:{data:rect(30,30)}}];
  assert.equal(editor.validateMove(at(0,0), 0, parts, frame), 'bounds');
  assert.equal(editor.validateMove(at(60,0), 0, parts, frame), null);
  assert.equal(editor.stats(at(60,0), parts, frame).density, 900/9200);
  assert.deepEqual(stockSlots([short, { ...short, material: short.material + 'B' }], 0, 5, 200), []);
  // A sheet without a material is planned together with the others, wherever it is in the list.
  const plain = { ...short, material: '' };
  assert.deepEqual(stockSlots([short, plain], 0, 5, 200), [short, short, plain, plain]);
  assert.deepEqual(stockSlots([plain, short], 0, 5, 200), [plain, plain, short, short]);
  assert.deepEqual(stockSlots([plain, short, { ...short, material: 'other' }], 0, 5, 200), []);
  const automatic = (slots, material) => automaticSlots(slots,
    { sheets: [{ width: 500, height: 100, material }] }, 0, 5, 200).length > 0;
  assert.ok(automatic([plain, short], short.material) && automatic([plain, short], ''));
  assert.ok(!automatic([plain, short], 'other'));
  const wider = { ...short, height: short.height + 1, quantity: 1 };
  assert.deepEqual(stockSlots([short, wider], 0, 5, 200), [short, short, wider]);
  const auto = { width: 500, height: 100, width_mode: 'fixed', material: short.material };
  const extra = (sheet, settings = {}) => automaticSlots([short], { sheets: [sheet], settings }, 5, 500, 200);
  assert.equal(extra(auto).length, 199, 'the native 200 slot limit includes fixed copies');
  assert.deepEqual(extra({ ...auto, material: 'other' }), []);
  assert.deepEqual(extra({ ...auto, width_mode: 'unlimited' }), []);
  assert.deepEqual(extra({ ...auto, width: 10 }), []);
  assert.deepEqual(extra(auto, { multiSheetStrategy: 'by-height' }), []);
  const counts = [];
  const placements = await fillSheet(stock.sheetBySize({ width: 400, height: 200 }), items, {
    spacing: 5, margin: 10, runCutout: fakeCutout(requests),
    onProgress: placed => counts.push(placed.length),
  });
  assert.deepEqual(counts, [2, 3], 'accepted batches update the same sheet cumulatively');
  assert.equal(placements.filter(p => p.item_id === 0).length, 3, 'every copy that fits goes on');
  assert.equal(placements.some(p => p.item_id === 1), false, 'a part larger than the sheet is never sent');
  assert.ok(requests.every(request => request.items.length === 1 && request.spacing === 5));
  assert.ok(requests.every(request => request.hole.every(([x, y]) => x >= 10 && y >= 10 && x <= 390 && y <= 190)),
    'parts stay inside the margin');

  let cancelled = false;
  const stopped = await fillSheet(stock.sheetBySize({ width: 400, height: 200 }), items, {
    runCutout: async request => { cancelled = true; return fakeCutout([])(request); }, isCancelled: () => cancelled,
    onProgress: () => assert.fail('an in-flight result after cancellation must not be previewed'),
  });
  assert.ok(stopped.length <= 2, 'a cancelled fill stops after the request in flight');

  const strip = stockStrip(dxf, [{ item_id: 7, transformation: { rotation: 0, translation: [10, 10] } }],
    [{ id: 7, shape: { data: rect(100, 50) } }]);
  assert.equal(strip.strip.stock_id, dxf.id);
  assert.equal(strip.strip.stock_name, 'offcut-a');
  assert.equal(strip.strip.sheet_margin, 0, 'placements are already in sheet coordinates');
  assert.match(strip.strip.svg, /href="#item_7"/);
  assert.match(strip.strip.svg, /id="stock_voids"/, 'missing material is hatched');
  assert.ok(Math.abs(strip.strip.density - 5000 / stock.materialArea(dxf)) < 1e-9);

  // ── IPC numbering ───────────────────────────────────────────
  const engine = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stock-test-')), 'packing');
  const payload = { settings: {}, items: items.map(item => ({ ...item })) };
  const unsupported = await fillStock({ sheets: [bySize], payload }, {
    executable: engine, supportsCutouts: async () => false, isCancelled: () => false,
  }).catch(error => error);
  assert.equal(unsupported.code, 'CUTOUT_UNSUPPORTED');
  const none = await fillStock({ sheets: [], payload }, { executable: engine, supportsCutouts: async () => true, isCancelled: () => false });
  assert.deepEqual(none.strips, [], 'no sheets on hand, nothing to do');

  console.log('Sheet stock: model, material filter, count-down, fill, strips and IPC guards passed.');
})().catch(error => { console.error(error); process.exit(1); });
