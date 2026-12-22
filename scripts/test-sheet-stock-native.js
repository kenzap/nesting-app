'use strict';

// Sheets on hand with the real engine's cutout mode: a sheet by size with
// two copies and an L-shaped DXF sheet with a hole take every part, the
// placements stay on the material, and part numbers line up with the
// stock_items the export reads (main/ipc/sheet-stock.js).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Flatten = require('@flatten-js/core');
const root = path.resolve(__dirname, '..');
const stock = require(path.join(root, 'shared/sheet-stock.js'));
const { fillStock } = require(path.join(root, 'main/ipc/sheet-stock.js'));
const { supportsCutouts } = require(path.join(root, 'main/ipc/cutouts.js'));
const { transform } = require(path.join(root, 'shared/cutout-packages.js'));
const platform = { darwin: 'macos', win32: 'windows' }[process.platform] || process.platform;
const binary = process.argv[2] || path.join(root, 'native', platform, 'bin', process.platform === 'win32' ? 'packing.exe' : 'packing');

const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const polygon = ring => new Flatten.Polygon(ring.map(([x, y]) => new Flatten.Point(x, y)));

(async () => {
  assert.ok(fs.existsSync(binary), `native engine missing at ${binary}`);
  const items = [
    { id: 0, demand: 6, allowed_orientations: [0, 90], shape: { type: 'simple_polygon', data: rect(300, 200) } },
    { id: 1, demand: 10, allowed_orientations: [0, 90], shape: { type: 'simple_polygon', data: rect(120, 80) } },
  ];
  const sized = stock.sheetBySize({ width: 900, height: 500, quantity: 2 });
  const lShape = stock.sheetFromContours({
    name: 'L', contours: [{ outline: [[0, 0], [800, 0], [800, 300], [300, 300], [300, 700], [0, 700]], holes: [rect(100, 100, 100, 100)] }],
  });

  for (const [sheets, label] of [[[sized], 'by size'], [[lShape], 'DXF']]) {
    const payload = { settings: {}, items: items.map(item => ({ ...item })) };
    const result = await fillStock({ sheets, payload, spacing: 5, margin: 10, timeLimitSeconds: 60 },
      { executable: binary, supportsCutouts, isCancelled: () => false });
    assert.ok(result.strips.length >= 1, `${label}: at least one sheet filled`);
    assert.ok(Object.values(result.used).reduce((a, b) => a + b, 0) >= 8, `${label}: parts placed`);
    const input = JSON.parse(fs.readFileSync(result.inputPath, 'utf8'));
    assert.deepEqual(input.stock_items.map(item => item.id), [2, 3], `${label}: stock parts numbered after the engine's`);
    const sheet = sheets[0];
    const material = sheet.outline
      ? sheet.voids.reduce((poly, ring) => Flatten.BooleanOperations.subtract(poly, polygon(ring)), polygon(sheet.outline))
      : polygon(rect(sheet.width - 20, sheet.height - 20, 10, 10));
    for (const strip of result.strips) {
      assert.equal(strip.stock_id, sheet.id);
      const placed = JSON.parse(fs.readFileSync(strip.json_path, 'utf8')).solution.layout.placed_items;
      assert.equal(placed.length, strip.item_count);
      for (const placement of placed) {
        const item = input.stock_items.find(entry => entry.id === placement.item_id);
        assert.ok(item, `${label}: placement names a stock part`);
        const shape = polygon(transform(item.shape.data, placement.transformation));
        assert.ok(Flatten.BooleanOperations.subtract(shape, material).area() < 1e-6, `${label}: part on the material`);
      }
    }
  }
  console.log('Sheet stock native: sheets by size and from DXF filled on the material.');
})().catch(error => { console.error(error); process.exit(1); });
