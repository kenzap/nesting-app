'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Parser = require('dxf-parser');
const { processSheets } = require('../main/ipc/export-dxf');
const { sheetCutLength } = require('../main/utils/cut-length');
const { dxfToSvg } = require('../main/utils/dxf-to-svg');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-cam-'));
const inputPath = path.join(dir, 'input.json');
const json_path = path.join(dir, 'sheet.json');
const polygon = [[0, 0], [40, 0], [40, 20], [0, 20]];
const outline = { type: 'LWPOLYLINE', layer: 'CUT', closed: true,
  vertices: polygon.map(([x, y]) => ({ x, y })) };
const circle = { type: 'CIRCLE', layer: 'CUT', center: { x: 8, y: 10 }, radius: 2 };
const exportItems = { 0: { polygon, entities: [outline, circle], source_name: 'TEST.dxf',
  holes: [[[6, 8], [10, 8], [10, 12], [6, 12]]], layers: [{ name: 'CUT', color: '#202020' }] } };
function layout(translations, rotation = 0, stock_shape) {
  fs.writeFileSync(json_path, JSON.stringify({ stock_shape, solution: { layout: { placed_items:
    translations.map((translation, i) => ({ item_id: 0, transformation: {
      translation, rotation: Array.isArray(rotation) ? rotation[i] : rotation,
    } })) } } }));
}
let marks = { markText: 'off' };
function run(cam, extra = {}, estimate = true) {
  const result = processSheets({ inputPath, exportItems, outputDir: dir,
    strips: [{ index: 1, sheet_width: 120, strip_height: 80, json_path, cam }], marks, ...extra }, estimate);
  assert.ok(result.success, result.error);
  return result;
}
const preview = (cam, extra) => run(cam, { camPreview: true, ...extra }).plan;
const approx = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.0001, actual + ' != ' + expected);
try {
  fs.writeFileSync(inputPath, JSON.stringify({ items: [{ id: 0, shape: { data: polygon } }],
    settings: { engravingLayer: 'off', sheetMargin: 0 } }));
  layout([[10, 10], [65, 10]]);
  assert.deepEqual(preview(undefined).order.map(p => p.sourceIndex), [0, 1]);
  const cam = { leadLength: 3, tabCount: 2, tabWidth: 1.5,
    order: 'manual', sequence: [1, 0], holesFirst: true };
  marks = { markText: 'number', markHeight: 4 };
  const plan = preview(cam);
  assert.deepEqual(plan.order.map(p => p.sourceIndex), [1, 0]);
  assert.equal(plan.leads.length, 2);
  assert.equal(plan.tabs.length, 4);
  assert.equal(plan.marks, 2);
  approx(plan.length, 240 + 8 * Math.PI);
  const count = kind => plan.kinds.filter(k => k === kind).length;
  assert.equal(plan.kinds.length, plan.svg.match(/<(path|line|circle|ellipse) /g).length, 'every drawn element has a kind');
  assert.ok(count('mark') > 0 && count('cut') === 6 && !count('outline'), JSON.stringify(plan.kinds));
  assert.equal(plan.cuts.length, plan.order.length);
  assert.ok(plan.cuts.every(({ elements }) => elements.length && elements.every(i => plan.kinds[i] === 'cut')));
  assert.equal(preview(cam, { includeSheetOutline: true }).kinds.filter(k => k === 'outline').length, 1);
  const estimate = run(cam);
  approx(estimate.lengths[0], plan.length);
  assert.equal(estimate.pierces[0], 6, 'each copy has two open runs and a hole');
  run(cam, {}, false);
  const dxf = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.dxf'))), 'utf8');
  assert.equal(plan.svg, dxfToSvg(dxf, { minX: 0, minY: 0, maxX: 120, maxY: 80 }));
  const parsed = new Parser().parseSync(dxf);
  assert.ok(parsed.tables.layer.layers.CAM_MARKS);
  const cuts = parsed.entities.filter(e => e.layer === 'CUT');
  assert.equal(cuts[0].type, 'CIRCLE');
  assert.equal(cuts[0].center.x, 73);
  approx(sheetCutLength(cuts.map(entity => ({ entity }))), plan.length);
  assert.equal(cuts.filter(e => e.type === 'LWPOLYLINE' && !e.shape).length, 4);
  run(cam, { exportFormat: 'svg' }, false);
  const svg = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.svg'))), 'utf8');
  assert.equal(svg, preview(cam, { exportFormat: 'svg' }).svg);
  marks = { markText: 'name', markHeight: 4 };
  assert.deepEqual([preview().marks, preview().unmarked], [2, []]);
  marks = { markText: 'name', markHeight: 60 };
  assert.deepEqual([preview().marks, preview().unmarked], [0, [0, 1]]);
  marks = { markText: 'off' };
  assert.equal(preview({ ...cam, excludedTabs: [1] }).tabs.length, 2);
  assert.equal(preview({ ...cam, order: 'left' }).order[0].owner, 0);
  assert.equal(preview({ ...cam, order: 'nearest' }).order[0].owner, 0);
  // The right copy leaves its common edge to the left one, so it needs both.
  layout([[10, 10], [50, 10]]);
  const [left, right] = preview({}, { removeSharedEdges: true }).cuts.map(part => part.elements);
  assert.equal(left.length, 2);
  assert.ok(right.length > 2 && left.every(i => right.includes(i)), JSON.stringify([left, right]));
  layout([[10, 10], [65, 10], [10, 42]]);
  assert.deepEqual(preview({ order: 'spread' }).order.map(p => p.owner), [0, 1, 2]);
  assert.deepEqual(preview({ order: 'nearest' }).order.map(p => p.owner), [0, 2, 1]);
  layout([[10, 10], [50, 10]]);
  const touching = preview({ tabCount: 4 }, { removeSharedEdges: true });
  assert.equal(touching.tabs.length, 6);
  approx(touching.length, 240 - 20 - 6 + 8 * Math.PI);
  assert.equal(preview({ tabCount: 4 }).tabs.length, 6);
  layout([[10, 10], [50.0005, 10]]);
  assert.equal(preview({ tabCount: 4 }, { removeSharedEdges: true }).tabs.length, 6);
  assert.equal(run({ tabCount: 4 }, { removeSharedEdges: true }, false).skippedTabs, 2);
  layout([[0, 0]]);
  assert.equal(preview({ leadLength: 100 }).leads.length, 0);
  assert.equal(run({ leadLength: 100 }, {}, false).skippedLeads, 1);
  layout([[60, 10]], 90);
  approx(preview({ leadLength: 3 }).length, 123 + 4 * Math.PI);
  layout([[10, 10]], 0, { outline: [[10,10],[50,10],[50,30],[10,30]], voids: [] });
  assert.equal(preview({ leadLength: 3 }).leads.length, 0, 'lead cannot leave DXF stock');
  const arc = { leadLength: 9, leadType: 'arc' };
  const radius = 18 / Math.PI;
  layout([[10, 10]]);
  const curved = preview(arc);
  assert.equal(curved.leads.length, 1);
  const [[start, at, shape, drawing]] = curved.leads;
  assert.ok(Math.abs(Math.hypot(drawing.dx, drawing.dy) - 1) < 1e-9 && drawing.size > 0 && Number.isInteger(drawing.sourceIndex));
  approx(shape.radius, radius);
  approx(start.x, at.x - radius);
  approx(start.y, at.y - radius);
  approx(curved.length, 129 + 4 * Math.PI);
  approx(run(arc).lengths[0], curved.length);
  run(arc, {}, false);
  const arcDxf = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.dxf'))), 'utf8');
  const arcEntity = new Parser().parseSync(arcDxf).entities.find(e => e.type === 'LWPOLYLINE');
  approx(arcEntity.vertices[0].bulge, -Math.tan(Math.PI / 8));
  approx(arcEntity.vertices[0].x, start.x);
  approx(arcEntity.vertices[0].y, start.y);
  assert.equal(curved.svg, dxfToSvg(arcDxf, { minX: 0, minY: 0, maxX: 120, maxY: 80 }));
  assert.match(curved.svg, / A5\.730,5\.730,0,0,1,/);
  approx(preview({ ...arc, tabCount: 2, tabWidth: 1.5 }).length, 126 + 4 * Math.PI);
  approx(preview({ ...arc, leadType: 'none' }).length, 120 + 4 * Math.PI);
  // The arc crosses a void that the straight chord would miss.
  layout([[10, 10]], 0, { outline: [[0,0],[120,0],[120,80],[0,80]],
    voids: [[[25.7,8],[26.3,8],[26.3,8.6],[25.7,8.6]]] });
  assert.equal(preview(arc).leads[0][1].y, 30);
  layout([[10, 10], [118, 10]], [0, 90]);
  // Copy 2 has only 2 mm on its local bottom edge. Match both to the top.
  assert.deepEqual(preview(arc).leads.map(([, p]) => [p.x, p.y]), [[30, 10], [98, 30]]);
  const matched = preview({ ...arc, matchIdentical: true });
  assert.deepEqual(matched.leads.map(([, p]) => [p.x, p.y]), [[30, 30], [98, 30]]);
  approx(matched.length, 258 + 8 * Math.PI);
  const fallback = preview({ ...arc, matchIdentical: true }, { exportItems: {} });
  assert.deepEqual(fallback.leads.map(([, p]) => [Math.round(p.x), Math.round(p.y)]), [[30, 30], [98, 30]]);
  layout([[10, 10]]);
  outline.vertices.reverse();
  const reversed = preview(arc);
  assert.equal(reversed.leads[0][2].sweep, 0);
  approx(reversed.length, curved.length);
  outline.vertices.reverse();

  // Holes: the lead starts in the scrap and is shortened to fit.
  const holes = extra => preview({ leadLength: 3, leadHoles: true, ...extra });
  const within = ([from], x, y, r) => Math.hypot(from.x - x, from.y - y) < r;
  layout([[10, 10]]);
  assert.equal(preview({ leadLength: 3 }).leads.length, 1, 'holes are left alone unless asked for');
  for (const leadType of ['straight', 'arc']) {
    const both = holes({ leadType });
    assert.equal(both.leads.length, 2);
    assert.deepEqual([both.requestedLeads, both.missedHoles], [2, []]);
    const [inner] = both.leads.filter(lead => lead[3].hole);
    assert.ok(within(inner, 18, 20, 1.7), `starts inside the 4 mm hole: ${JSON.stringify(inner)}`);
    approx(Math.hypot(inner[1].x - 18, inner[1].y - 20), 2);
    const reach = inner[2] ? inner[2].radius * Math.PI / 2 : Math.hypot(inner[0].x - inner[1].x, inner[0].y - inner[1].y);
    assert.ok(reach > .5 && reach < 3, 'shorter than asked for');
    approx(both.length, 120 + 3 + 4 * Math.PI + reach);
    run({ leadLength: 3, leadHoles: true, leadType }, {}, false);
    const text = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.dxf'))), 'utf8');
    const rounds = new Parser().parseSync(text).entities.filter(e => e.type === 'LWPOLYLINE' && e.vertices.length === 4);
    assert.equal(rounds.length, 1);
    assert.ok(within([rounds[0].vertices[0]], 18, 20, 1.7) && rounds[0].layer === 'CUT');
    assert.ok(rounds[0].vertices.slice(1).every(v => Math.abs(Math.hypot(v.x - 18, v.y - 20) - 2) < 1e-6));
    assert.equal(both.svg, dxfToSvg(text, { minX: 0, minY: 0, maxX: 120, maxY: 80 }));
  }
  assert.equal(run({ leadLength: 3, leadHoles: true }).pierces[0], 2, 'a lead adds no pierce');
  // A slot, a square cut-out, and a part nested in one.
  const window = { type: 'LWPOLYLINE', layer: 'CUT', closed: true, vertices: [[14, 5], [24, 5], [24, 15], [14, 15]].map(([x, y]) => ({ x, y })) };
  const slot = { type: 'LWPOLYLINE', layer: 'CUT', closed: true, vertices: [{ x: 30, y: 6, bulge: 1 }, { x: 34, y: 6 }, { x: 34, y: 14, bulge: 1 }, { x: 30, y: 14 }] };
  const island = { type: 'CIRCLE', layer: 'CUT', center: { x: 19, y: 10 }, radius: 1 };
  exportItems[0].entities = [outline, slot, window, island];
  for (const rotation of [0, 90, 37]) {
    layout([[50, 20]], rotation);
    for (const leadType of ['straight', 'arc']) {
      const plan = holes({ leadType });
      assert.equal(plan.requestedLeads, 3, 'the island is no hole');
      const a = rotation * Math.PI / 180, back = ({ x, y }) => [Math.cos(a) * (x - 50) + Math.sin(a) * (y - 20), Math.cos(a) * (y - 20) - Math.sin(a) * (x - 50)];
      const starts = plan.leads.filter(lead => lead[3].hole).map(([from]) => back(from));
      assert.equal(starts.length, 2);
      assert.ok(starts.some(([x, y]) => x > 30.4 && x < 33.6 && y > 4.5 && y < 15.5), `in the slot: ${JSON.stringify(starts)}`);
      assert.ok(starts.some(([x, y]) => x > 14.4 && x < 23.6 && y > 5.4 && y < 14.6), `in the window: ${JSON.stringify(starts)}`);
      const added = plan.leads.reduce((sum, [p, q, bend]) => sum + (bend ? bend.radius * Math.PI / 2 : Math.hypot(p.x - q.x, p.y - q.y)), 0);
      approx(plan.length, run(undefined).lengths[0] + added);
    }
  }
  exportItems[0].entities = [outline, { ...circle, radius: .2 }];
  layout([[10, 10]]);
  assert.deepEqual(holes({}).missedHoles.map(({ sourceIndex }) => sourceIndex), [0], 'too small for any lead');
  assert.equal(run({ leadLength: 3, leadHoles: true }, {}, false).skippedLeads, 1);
  exportItems[0].entities = [outline, circle];
  layout([[10, 10], [118, 10]], [0, 90]);
  const same = holes({ matchIdentical: true }).leads.filter(lead => lead[3].hole).map(([, p]) => p);
  approx(same[0].x - 10, same[1].y - 10);
  approx(same[0].y - 10, 118 - same[1].x);
  layout([[10, 10]]);
  exportItems[0].entities = polygon.map(([x, y], i) => {
    const [u, v] = polygon[(i + 1) % polygon.length];
    return { type: 'LINE', layer: 'CUT', start: { x, y }, end: { x: u, y: v } };
  });
  const joined = preview({ leadLength: 2 });
  assert.equal(joined.leads.length, 1);
  approx(joined.length, 122);
  assert.equal(run(undefined).lengths[0], 120);
  exportItems[0].entities = [outline, circle];

  // Bridges: neighbours share one outline and one pierce.
  const total = result => [result.lengths[0], result.pierces[0]];
  layout([[10, 10], [55, 10]]);
  const [apart, piercesApart] = total(run(undefined));
  assert.equal(piercesApart, 4);
  const bridged = preview({ bridgeGroup: 2, bridgeWidth: 4 });
  assert.equal(bridged.bridges.length, 1);
  approx(bridged.length, apart - 8 + 10); // two 4 mm openings, two 5 mm sides
  const [joinedLength, joinedPierces] = total(run({ bridgeGroup: 2, bridgeWidth: 4 }));
  approx(joinedLength, bridged.length);
  assert.equal(joinedPierces, 3);
  assert.deepEqual(bridged.cuts.map(part => part.elements.length), [3, 3], 'both parts are freed by the joint outline');
  assert.deepEqual(preview({ bridgeGroup: 2, excludedBridges: [1] }).bridges, []);
  const everything = { bridgeGroup: 2, bridgeWidth: 4, leadLength: 3, leadHoles: true, tabCount: 1, tabWidth: 1, holesFirst: true };
  const all = preview(everything);
  assert.deepEqual([all.leads.length, all.requestedLeads, all.tabs.length, all.requestedTabs], [3, 3, 1, 1], 'one lead and tab for the pair');
  assert.equal(run(everything).pierces[0], 3);
  run({ bridgeGroup: 2, bridgeWidth: 4 }, {}, false);
  const area = points => Math.abs(points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]; return sum + p.x * q.y - q.x * p.y; }, 0) / 2);
  const readPolylines = () => new Parser().parseSync(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.dxf'))), 'utf8'))
    .entities.filter(e => e.type === 'LWPOLYLINE');
  const [ring1, ...others] = readPolylines();
  assert.equal(others.length, 0);
  approx(area(ring1.vertices), 2 * 800 + 5 * 4);
  // Every rotation and winding, in a grid, with the group size as the limit.
  for (const flip of [false, true]) {
    if (flip) outline.vertices.reverse();
    layout([[10, 10], [55, 10], [10, 34], [95, 54]], [0, 0, 0, 180]);
    for (const [bridgeGroup, bridges, outlines] of [[2, 2, 2], [3, 2, 2], [4, 3, 1]]) {
      const grid = preview({ bridgeGroup, bridgeWidth: 4 });
      assert.equal(grid.bridges.length, bridges, `groups of ${bridgeGroup}`);
      run({ bridgeGroup, bridgeWidth: 4 }, {}, false);
      const rings = readPolylines();
      assert.equal(rings.length, outlines);
      const size = quad => Math.abs(quad.reduce((sum, p, i) => { const q = quad[(i + 1) % 4]; return sum + p.x * q.y - q.x * p.y; }, 0) / 2);
      assert.ok(Math.abs(rings.reduce((sum, e) => sum + area(e.vertices), 0) - 3200 - grid.bridges.reduce((sum, q) => sum + size(q), 0)) < .001);
    }
    if (flip) outline.vertices.reverse();
  }
  layout([[10, 10], [50, 10]]);
  assert.equal(preview({ bridgeGroup: 2 }).bridges.length, 0, 'touching parts leave no room for a bridge');
  layout([[10, 10], [85, 10]]);
  assert.equal(preview({ bridgeGroup: 2 }).bridges.length, 0, 'too far apart');
  layout([[10, 10], [55, 10]], 0, { outline: [[0,0],[120,0],[120,80],[0,80]], voids: [[[51,0],[54,0],[54,40],[51,40]]] });
  assert.equal(preview({ bridgeGroup: 2 }).bridges.length, 0, 'no bridge over missing material');

  // Order: a part in a cut-out goes before the part around it, always; holes
  // go before the outline unless switched off, however the outline is drawn.
  const big = [[0, 0], [70, 0], [70, 60], [0, 60]], opening = [[10, 10], [60, 10], [60, 50], [10, 50]];
  const small = [[0, 0], [12, 0], [12, 12], [0, 12]];
  const ringOf = (points, layer = 'CUT') => ({ type: 'LWPOLYLINE', layer, closed: true, vertices: points.map(([x, y]) => ({ x, y })) });
  const before = fs.readFileSync(inputPath, 'utf8');
  fs.writeFileSync(inputPath, JSON.stringify({ items: [big, opening.map(([x, y]) => [x - 5, y - 5]).map(([x, y]) => [x * .6, y * .6]), small].map((data, id) => ({ id, shape: { data } })),
    settings: { engravingLayer: 'off', sheetMargin: 0 } }));
  const middle = opening.map(([x, y]) => [(x - 5) * .6, (y - 5) * .6]);
  const innerHole = middle.map(([x, y]) => [x * .8 + 3, y * .8 + 3]);
  const nestItems = Object.fromEntries([[big, opening], [middle, innerHole], [small, null]].map(([data, cut], id) => [id, { polygon: data,
    entities: [ringOf(data), ...(cut ? [ringOf(cut)] : [])], holes: [], layers: [{ name: 'CUT', color: '#202020' }] }]));
  const nest = items => fs.writeFileSync(json_path, JSON.stringify({ solution: { layout: { placed_items: items.map(([item_id, x, y]) => ({ item_id,
    transformation: { rotation: 0, translation: [x, y] } })) } } }));
  // A small part in a frame in a larger frame, and one beside them.
  nest([[0, 5, 5], [1, 20, 18], [2, 33, 30], [2, 90, 5]]);
  const owners = (cam, extra) => preview(cam, { exportItems: nestItems, ...extra }).order.map(p => p.owner);
  assert.deepEqual(owners(undefined), [2, 1, 0, 3]);
  for (const order of ['left', 'nearest', 'spread', 'manual']) {
    const list = owners({ order, sequence: [0, 3, 1] });
    assert.ok(list.indexOf(2) < list.indexOf(1) && list.indexOf(1) < list.indexOf(0), `${order}: ${list}`);
  }
  assert.deepEqual(owners({ order: 'manual', sequence: [3, 0] }), [3, 2, 1, 0], 'moved up only as far as needed');
  assert.equal(preview(undefined, { exportItems: nestItems }).nested, 2);
  run(undefined, { exportItems: nestItems }, false);
  const areas = readPolylines().map(e => Math.round(area(e.vertices)));
  assert.deepEqual(areas, [144, Math.round(720 * .64), 720, 2000, 4200, 144], 'a plain export is in this order too');
  fs.writeFileSync(inputPath, before);
  const oval = Array.from({ length: 72 }, (_, i) => [20 + 20 * Math.cos(i * Math.PI / 36), 10 + 10 * Math.sin(i * Math.PI / 36)]);
  const sides = polygon.map(([x, y], i) => ({ type: 'LINE', layer: 'CUT', start: { x, y }, end: { x: polygon[(i + 1) % 4][0], y: polygon[(i + 1) % 4][1] } }));
  const slotLine = { ...ringOf([[10, 0], [30, 0], [30, 20], [10, 20]]) };
  slotLine.vertices[1].bulge = 1; slotLine.vertices[3].bulge = 1;
  layout([[10, 10]]);
  for (const [name, polygonOf, edge] of [['polyline', polygon, [outline]], ['lines', polygon, sides],
    ['ellipse', oval, [{ type: 'ELLIPSE', layer: 'CUT', center: { x: 20, y: 10 }, majorAxisEndPoint: { x: 20, y: 0 }, axisRatio: .5, startAngle: 0, endAngle: 2 * Math.PI }]],
    ['rounded, simplified', [[20, 0], [30, 0], [37.2, 3], [40, 10.1], [37, 17.1], [30, 20], [10, 20], [2.9, 17], [0, 9.9], [3, 2.9], [10, 0]], [slotLine]]]) {
    const items = { 0: { ...exportItems[0], polygon: polygonOf, entities: [...edge, circle] } };
    const first = cam => { run(cam, { exportItems: items }, false);
      return new Parser().parseSync(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.dxf'))), 'utf8')).entities[0].type; };
    assert.equal(first(undefined), 'CIRCLE', `${name}: hole first by default`);
    assert.equal(first({ holesFirst: false }), edge[0].type, `${name}: as drawn when switched off`);
  }

  // Skeleton cuts: the offcut, and slices that keep clear of the parts.
  layout([[10, 10], [10, 40]]);
  const kept = preview({ skeleton: 'offcut' });
  assert.deepEqual(kept.skeleton.lines, [[{ x: 52, y: 0 }, { x: 52, y: 80 }]]);
  assert.deepEqual(kept.skeleton.offcut, { x: 52, y: 0, width: 68, height: 80 });
  approx(kept.length, preview(undefined).length + 80);
  assert.equal(preview({ skeleton: 'offcut', leadLength: 3 }).skeleton.lines[0][0].x, 52);
  const distance = ([a, b]) => {
    let least = Infinity;
    for (let i = 0; i <= 200; i++) {
      const x = a.x + (b.x - a.x) * i / 200, y = a.y + (b.y - a.y) * i / 200;
      for (const bottom of [10, 40]) least = Math.min(least, Math.hypot(Math.max(10 - x, 0, x - 50), Math.max(bottom - y, 0, y - bottom - 20)));
    }
    return least;
  };
  for (const skeleton of ['slice', 'both']) {
    const { skeleton: { lines, offcut } } = preview({ skeleton, skeletonSpacing: 30, skeletonGap: 3 });
    assert.ok(lines.length > 4);
    assert.ok(lines.every(cut => distance(cut) > 3 - 1e-6), JSON.stringify(lines));
    if (offcut) assert.ok(lines.slice(0, -1).every(cut => cut.every(p => p.x <= offcut.x + 1e-6)), 'the saved strip stays whole');
  }
  run({ skeleton: 'both', skeletonSpacing: 30 }, {}, false);
  const withScrap = new Parser().parseSync(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.dxf'))), 'utf8'));
  assert.ok(withScrap.tables.layer.layers.CAM_SCRAP);
  const layersInOrder = withScrap.entities.map(e => e.layer === 'CAM_SCRAP');
  assert.ok(layersInOrder.lastIndexOf(false) < layersInOrder.indexOf(true), 'scrap is cut last');
  layout([[10, 10]], 0, { outline: [[0,0],[120,0],[120,40],[90,80],[0,80]], voids: [[[70,20],[80,20],[80,30],[70,30]]] });
  const shaped = preview({ skeleton: 'slice', skeletonSpacing: 25 }).skeleton.lines;
  assert.ok(shaped.length && shaped.every(([a, b]) => [a, b].every(({ x, y }) => y <= 80 && (y <= 40 || x <= 120 - (y - 40) * .75 + 1e-6))), 'only on the material');
  layout([[1, 1], [79, 59]]);
  assert.deepEqual(preview({ skeleton: 'offcut' }).skeleton, { lines: [], offcut: null }, 'nothing worth keeping');
  layout([[10, 10]]);
  exportItems[0].entities = polygon.map(([x, y], i) => ({ type: 'LINE', layer: 'CUT', start: { x, y }, end: { x: polygon[(i + 1) % 4][0], y: polygon[(i + 1) % 4][1] } }));
  const { largestCircle, labelSpots } = require('../main/utils/cam/label-spot');
  const corner = [[0, 0], [100, 0], [100, 20], [20, 20], [20, 100], [0, 100]];
  const spot = largestCircle(corner);
  assert.ok(spot.radius > 9.5 && (spot.x < 20 || spot.y < 20), 'the number of an L-shaped part is on the part');
  const ring = [[0, 0], [100, 0], [100, 100], [0, 100]], hole = [[20, 20], [80, 20], [80, 80], [20, 80]];
  const nested = [{ placedPolygon: ring, sourceHoles: [hole], rotation: 0, tx: 0, ty: 0 },
    { placedPolygon: [[40, 40], [60, 40], [60, 60], [40, 60]], rotation: 0, tx: 0, ty: 0 }];
  const [around] = labelSpots(nested), [alone] = labelSpots(nested.slice(0, 1));
  assert.ok(Math.max(Math.abs(around.x - 50), Math.abs(around.y - 50)) > 30, 'and beside a part nested in its hole');
  assert.ok(Math.abs(alone.x - 50) < 2 && Math.abs(alone.y - 50) < 2, 'an empty hole may be covered');
  const planned = preview({ order: 'left' }).order;
  assert.ok(planned.every(p => p.spot.radius > 0), 'the preview says where the numbers go');
  console.log('CAM geometry, ordering, marks, clearance, estimates and preview/export parity passed.');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
