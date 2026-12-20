'use strict';

// Engraving labels take the largest size that fits the part: horizontal when
// it fits well, otherwise turned 90° or along the part's long axis, anywhere
// in the part (not only its middle). Preview (SVG, y down) and DXF export
// (y up) get the same on-screen result, and the export reports parts too
// small for any label.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const DxfParser = require('dxf-parser');

const { layoutEngravingLabel, longAxisAngle } = require('../shared/engraving-layout.js');

const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const turn = (points, degrees) => {
  const r = (degrees * Math.PI) / 180;
  return points.map(([x, y]) => [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)]);
};
const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} vs ${b}`);

function inside(point, polygon) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ax, ay] = polygon[i];
    const [bx, by] = polygon[j];
    if ((ay > point.y) !== (by > point.y) && point.x < ((bx - ax) * (point.y - ay)) / (by - ay) + ax) hit = !hit;
  }
  return hit;
}

// The text box's corners and edge midpoints lie in material.
function assertBoxInside(name, layout, outer, holes = []) {
  const { totalW, totalH } = layout;
  for (const [a, u] of [[0, 0], [totalW, 0], [totalW, totalH], [0, totalH], [totalW / 2, 0], [totalW / 2, totalH], [0, totalH / 2], [totalW, totalH / 2]]) {
    const p = layout.point(a, u);
    assert.ok(inside(p, outer), `${name}: text box stays inside the part`);
    holes.forEach(hole => assert.ok(!inside(p, hole), `${name}: text box stays out of holes`));
  }
}

const label = (outerPolygon, options = {}) => layoutEngravingLabel({ text: 'PART-12', outerPolygon, ...options });

// Wide part: horizontal, full size, centred.
const wide = label(rect(300, 60));
assert.equal(wide.angle, 0);
near(wide.charH, 20, 1e-9, 'wide part gets the largest letters');
near(wide.center.x, 150, 1e-6, 'centred across');
near(wide.center.y, 30, 1e-6, 'centred up');
assert.ok(wide.point(10, 0).x > wide.point(0, 0).x, 'horizontal text reads left to right');

// Tall strip: horizontal can't fit, so the text turns 90° and reads bottom to top.
assert.equal(label(rect(30, 300)).angle, 90);
const tall = label(rect(30, 300));
assert.ok(tall.charH >= 10, `tall strip gets readable letters (${tall.charH})`);
assert.ok(tall.point(10, 0).y > tall.point(0, 0).y, 'turned text reads bottom to top');
assertBoxInside('tall strip', tall, rect(30, 300));

// Turning only wins when it is clearly bigger: a near-square part stays horizontal.
assert.equal(label(rect(110, 90)).angle, 0, 'near-square part keeps horizontal text');

// A strip lying at 35° gets text along it.
const slanted = turn(rect(300, 30), 35);
near(longAxisAngle(slanted.map(([x, y]) => ({ x, y }))), 35, 1e-6, 'long axis');
const along = label(slanted);
near(along.angle, 35, 1e-6, 'text follows the strip');
assertBoxInside('35° strip', along, slanted);
// Upside-down directions are folded back: a strip at 145° reads at -35°.
near(label(turn(rect(300, 30), 145)).angle, -35, 1e-6, 'never upside down');

// L-shape: the label finds room in an arm rather than the empty corner.
const ell = [[0, 0], [200, 0], [200, 25], [25, 25], [25, 200], [0, 200]];
const inArm = label(ell);
assert.ok(inArm.charH >= 15, `L-shape label uses an arm (${inArm.charH})`);
assertBoxInside('L-shape', inArm, ell);

// A big hole in the middle pushes the label into the band beside it.
const plate = rect(200, 100);
const hole = rect(120, 60, 40, 20);
const besideHole = label(plate, { holes: [hole] });
assertBoxInside('plate with hole', besideHole, plate, [hole]);

// Bevelled cutouts come from the parser as overlapping holes: the cutout's
// outer rectangle, its four bevel strips and its inner rectangle. Overlaps
// must not cancel out into "material" (a 1900×640 part with three such
// cutouts once got no label at all). The label goes in the solid band beside
// the cutouts, with room to spare rather than pressed against them.
const bevelled = (x0, x1) => [
  rect(x1 - x0, 20, x0, 240), rect(20, 160, x1 - 20, 240), rect(x1 - x0, 20, x0, 380), rect(20, 160, x0, 240),
  rect(x1 - x0 - 40, 120, x0 + 20, 260), rect(x1 - x0, 160, x0, 240),
];
const cutoutPlate = rect(1900, 640);
const cutouts = [...bevelled(240, 680), ...bevelled(800, 1070), ...bevelled(1190, 1660)];
const beside = layoutEngravingLabel({ text: 'E4', outerPolygon: cutoutPlate, holes: cutouts, yDown: true });
assert.ok(beside, 'a part with overlapping cutout holes still gets a label');
near(beside.charH, 20, 1e-9, 'full size in the band beside the cutouts');
near(beside.center.x, 950, 1e-6, 'centred across the part');
assertBoxInside('bevelled cutouts', beside, cutoutPlate, cutouts.slice(-1).concat(bevelled(240, 680).slice(-1), bevelled(800, 1070).slice(-1)));
const gap = Math.min(Math.abs(beside.center.y - 400), Math.abs(beside.center.y - 240)) - beside.totalH / 2;
assert.ok(gap >= beside.clearance * 2, `not pressed against the cutouts (${gap.toFixed(1)} mm)`);

// Too small for minCharHeight: no label.
assert.equal(label(rect(20, 20)), null);

// Preview space is y-down: the same part drawn upside down in y gives the
// same text direction on screen, mirrored position.
const mirrored = rect(30, 300).map(([x, y]) => [x, -y]);
const preview = label(mirrored, { yDown: true });
assert.equal(preview.angle, tall.angle);
near(preview.charH, tall.charH, 1e-9, 'same size on screen');
near(preview.center.y, -tall.center.y, 1e-6, 'same place on screen');
assert.ok(preview.point(10, 0).y < preview.point(0, 0).y, 'y-down: reading bottom to top means y decreases');

// Copies of a part differ only by position; the layout moves with them.
const moved = label(rect(30, 300, 1000, 500));
near(moved.center.x - tall.center.x, 1000, 1e-6, 'copy moved in x');
near(moved.center.y - tall.center.y, 500, 1e-6, 'copy moved in y');
near(moved.point(3, 4).x - tall.point(3, 4).x, 1000, 1e-6, 'glyph points move with the copy');

// ── DXF export: turned labels are written, and too-small parts are counted ──
const sourcePath = path.resolve(__dirname, '../main/ipc/export-dxf.js');
let exportDxf;
const mod = { exports: {} };
vm.runInNewContext(fs.readFileSync(sourcePath, 'utf8'), {
  module: mod, process, console, __dirname: path.dirname(sourcePath),
  require(name) {
    if (name === 'electron') return { ipcMain: { handle(key, handler) { if (key === 'export-sheets-dxf') exportDxf = handler; } } };
    if (name === '../utils/security-scoped-bookmarks') return { withSecurityScopedAccess: (_, fn) => fn() };
    return createRequire(sourcePath)(name);
  },
});
mod.exports.registerExportDxfIpc();

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-engraving-fit-'));
  try {
    const strip = rect(30, 300);
    const tiny = rect(15, 15);
    const wide = rect(300, 60);
    const inputPath = path.join(dir, 'input.json');
    const jsonPath = path.join(dir, 'sheet.json');
    fs.writeFileSync(inputPath, JSON.stringify({
      items: [{ id: 0, shape: { data: strip } }, { id: 1, shape: { data: tiny } }, { id: 2, shape: { data: wide } }],
      settings: { engravingLayer: '1', engravingStyle: 'simple', sheetMargin: 0 },
    }));
    // Each copy and where it lands on the 2000×2000 sheet.
    const copies = [
      { item_id: 0, rotation: 0, translation: [100, 100], region: rect(30, 300, 100, 100) },
      { item_id: 0, rotation: 90, translation: [700, 100], region: rect(300, 30, 400, 100) },
      { item_id: 1, rotation: 0, translation: [900, 100] },
      { item_id: 1, rotation: 0, translation: [1000, 100] },
      { item_id: 2, rotation: 0, translation: [100, 700], region: rect(300, 60, 100, 700) },
      { item_id: 2, rotation: 180, translation: [800, 960], region: rect(300, 60, 500, 900) },
    ];
    fs.writeFileSync(jsonPath, JSON.stringify({ solution: { layout: { placed_items: copies.map(({ item_id, rotation, translation }) =>
      ({ item_id, transformation: { rotation, translation } })) } } }));
    const outline = polygon => ({ type: 'LWPOLYLINE', layer: 'CUT', shape: true, vertices: polygon.map(([x, y]) => ({ x, y })) });
    const item = (polygon, name) => ({ polygon, entities: [outline(polygon)], source_name: name, layers: [{ name: 'CUT' }] });
    const result = await exportDxf(null, {
      outputDir: dir, inputPath, includeSheetOutline: false, joinConnectedLinework: false, removeSharedEdges: false,
      exportItems: { 0: item(strip, 'PART-12.dxf'), 1: item(tiny, 'TINY-9.dxf'), 2: item(wide, 'WIDE-3.dxf') },
      strips: [{ index: 1, json_path: jsonPath, sheet_width: 2000, strip_height: 2000 }],
    });
    assert.equal(result.success, true, result.error);
    assert.equal(result.unlabeledCount, 2, 'both copies of the tiny part are reported');

    const file = fs.readdirSync(dir).find(name => name.endsWith('.dxf'));
    const strokes = new DxfParser().parseSync(fs.readFileSync(path.join(dir, file), 'utf8')).entities
      .filter(entity => entity.type === 'LINE');
    const labelOn = region => {
      const lines = strokes.filter(line => line.vertices.every(v => inside(v, region)));
      const xs = lines.flatMap(line => line.vertices.map(v => v.x));
      const ys = lines.flatMap(line => line.vertices.map(v => v.y));
      return { lines, minX: Math.min(...xs), minY: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    };
    const [upright, turned, , , wideUpright, wideTurned] = copies.map(copy => copy.region && labelOn(copy.region));
    const labelled = [upright, turned, wideUpright, wideTurned];
    assert.equal(labelled.reduce((n, label) => n + label.lines.length, 0), strokes.length, 'every stroke lies on its own part');

    // The label is laid out on the part as drawn (as the preview shows it)
    // and moves with the part: on the strip placed upright it runs along the
    // strip; on the copy rotated 90° (now lying flat) it turns with it.
    assert.ok(upright.h > upright.w, 'upright strip: label runs up the strip');
    assert.ok(turned.w > turned.h, 'rotated strip: label turned with the part');
    near(turned.w, upright.h, 1e-3, 'same label size on both copies');
    // Same place on the part as the preview: the preview's layout of the part
    // as drawn, moved by the copy's placement.
    const previewOfStrip = label(strip);
    near(upright.minX + upright.w / 2, 100 + previewOfStrip.center.x, 0.5, 'label where the preview puts it (x)');
    near(upright.minY + upright.h / 2, 100 + previewOfStrip.center.y, 0.5, 'label where the preview puts it (y)');

    // A copy placed upside down keeps its label readable: turned 180° about
    // its centre, it matches the upright copy's strokes exactly.
    const shape = ({ lines, minX, minY }) => lines
      .map(line => line.vertices.map(v => `${(v.x - minX).toFixed(3)},${(v.y - minY).toFixed(3)}`).sort().join(' '))
      .sort();
    assert.deepEqual(shape(wideTurned), shape(wideUpright), 'upside-down copy reads the right way up');
    // "No label": the engraving layer keeps only what is drawn on it.
    fs.readdirSync(dir).filter(name => name.endsWith('.dxf')).forEach(name => fs.rmSync(path.join(dir, name)));
    const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
    input.settings.engravingStyle = 'none';
    fs.writeFileSync(inputPath, JSON.stringify(input));
    const plain = await exportDxf(null, {
      outputDir: dir, inputPath, includeSheetOutline: false, joinConnectedLinework: false, removeSharedEdges: false,
      exportItems: { 0: item(strip, 'PART-12.dxf'), 1: item(tiny, 'TINY-9.dxf'), 2: item(wide, 'WIDE-3.dxf') },
      strips: [{ index: 1, json_path: jsonPath, sheet_width: 2000, strip_height: 2000 }],
    });
    assert.equal(plain.success, true, plain.error);
    assert.equal(plain.unlabeledCount, 0, 'no label, so none is missing');
    const plainFile = fs.readdirSync(dir).find(name => name.endsWith('.dxf'));
    assert.equal(new DxfParser().parseSync(fs.readFileSync(path.join(dir, plainFile), 'utf8')).entities
      .filter(entity => entity.type === 'LINE').length, 0, 'no label strokes are written');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('Engraving fit: horizontal preference, turned and long-axis text, L-shapes, holes, overlapping cutout holes, too-small parts, y-down preview, copies, and export (labels follow each copy rotation, never upside down, too-small count) passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
