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
const { supportsCutouts, supportsStockBarriers } = require(path.join(root, 'main/ipc/cutouts.js'));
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
    const previews = [];
    const result = await fillStock({ sheets, payload, spacing: 5, margin: 10, timeLimitSeconds: 1 },
      { executable: binary, supportsCutouts, isCancelled: () => false, onProgress: strip => previews.push(strip) });
    assert.ok(result.strips.length >= 1, `${label}: at least one sheet filled`);
    assert.ok(Object.values(result.used).reduce((a, b) => a + b, 0) >= 8, `${label}: parts placed`);
    const input = JSON.parse(fs.readFileSync(result.inputPath, 'utf8'));
    assert.deepEqual(input.stock_items.map(item => item.id), [2, 3], `${label}: stock parts numbered after the engine's`);
    const sheet = sheets[0];
    const material = sheet.outline
      ? sheet.voids.reduce((poly, ring) => Flatten.BooleanOperations.subtract(poly, polygon(ring)), polygon(sheet.outline))
      : polygon(rect(sheet.width - 20, sheet.height - 20, 10, 10));
    for (const strip of result.strips) {
      const updates = previews.flatMap(frame => frame.strips || [frame]).filter(frame => frame.index === strip.index);
      assert.ok(updates.length > 0);
      assert.ok(updates.every(frame => frame.is_preview && !frame.json_path && !frame.stock_placements));
      if (!previews[0].strips) assert.equal(updates.at(-1).svg, strip.svg, 'sequential preview matches the finished sheet');
      assert.ok(!strip.is_preview);
      assert.equal(strip.stock_id, sheet.id);
      const saved = JSON.parse(fs.readFileSync(strip.json_path, 'utf8'));
      const placed = saved.solution.layout.placed_items;
      if (sheet.kind === 'size') {
        assert.deepEqual(strip.stock_placements, placed);
        assert.equal(strip.stock_margin, 10);
        assert.equal(saved.stock_margin, 10);
      } else {
        assert.deepEqual(strip.stock_placements, placed);
        assert.deepEqual(strip.stock_shape, { outline: sheet.outline, voids: sheet.voids });
        assert.deepEqual(saved.stock_shape, strip.stock_shape);
      }
      assert.equal(placed.length, strip.item_count);
      for (const placement of placed) {
        const item = input.stock_items.find(entry => entry.id === placement.item_id);
        assert.ok(item, `${label}: placement names a stock part`);
        const shape = polygon(transform(item.shape.data, placement.transformation));
        assert.ok(Flatten.BooleanOperations.subtract(shape, material).area() < 1e-6, `${label}: part on the material`);
      }
    }
  }
  if (await supportsStockBarriers(binary)) {
    const part = (w, h, demand, id = 0) => ({
      id, demand, allowed_orientations: [0], shape: { type: 'simple_polygon', data: rect(w, h) },
    });
    const run = async (lengths, parts, margin = 0, spacing = 0, heights = []) => {
      const sheets = lengths.map((width, i) => ({ ...stock.sheetBySize({ width, height: heights[i] ?? 100 }), id: 's' + i }));
      const payload = { items: parts, settings: { exactFitAssist: true, workers: 1, rngSeed: 42 } };
      const frames = [];
      const result = await fillStock({ sheets, payload, margin, spacing, timeLimitSeconds: 1 },
        { executable: binary, supportsCutouts, isCancelled: () => false, onProgress: frame => frames.push(frame) });
      assert.ok(frames.length && frames.every(frame => frame.is_preview && frame.strips?.length));
      const usedSlots = new Set();
      for (const strip of result.strips) {
        const sheet = sheets.find(s => s.id === strip.stock_id);
        assert.ok(sheet && !usedSlots.has(sheet.id), 'only available stock may be used');
        usedSlots.add(sheet.id);
        assert.equal(strip.sheet_width, sheet.width);
        assert.equal(strip.strip_height, sheet.height);
        const shapes = [];
        for (const p of JSON.parse(fs.readFileSync(strip.json_path)).solution.layout.placed_items) {
          const item = parts[p.item_id - parts.length];
          const points = transform(item.shape.data, p.transformation);
          for (const [x, y] of points) {
            assert.ok(x >= margin && x <= sheet.width - margin && y >= margin && y <= sheet.height - margin);
          }
          const shape = polygon(points);
          for (const previous of shapes) {
            assert.ok(Flatten.BooleanOperations.intersect(shape, previous).area() < 1e-7);
            assert.ok(shape.distanceTo(previous)[0] >= spacing - 0.001);
          }
          shapes.push(shape);
        }
      }
      return result;
    };
    assert.ok(await supportsStockBarriers(binary, true, true, true), 'rebuild helper for combined stock barriers');
    const combined = async (length, automatic, parts, margin = 0, mode = 'fixed') => {
      const fixed = stock.sheetBySize({ width: length, height: 1250, material: 'SG270' });
      const payload = { items: parts, settings: { exactFitAssist: true, workers: 1, rngSeed: 42 },
        sheets: [{ width: automatic, height: 1250, width_mode: mode, material: 'sg270' }] };
      const result = await fillStock({ sheets: [fixed], payload, margin, timeLimitSeconds: 2 },
        { executable: binary, supportsCutouts, isCancelled: () => false });
      const job = JSON.parse(fs.readFileSync(path.join(path.dirname(result.inputPath), 'stock-barriers.json')));
      assert.equal(job.stock_auto_start, 1);
      assert.deepEqual(job.stock_lengths.slice(0, 2), [length - 2 * margin, automatic - 2 * margin]);
      assert.ok(result.strips.every(s => !s.stock_id || s.stock_id === fixed.id));
      assert.ok(result.strips.filter(s => s.stock_id).length <= 1);
      assert.deepEqual(parts.map(p => result.used[p.id]), parts.map(p => p.demand));
      return result.strips;
    };
    const lengths = [2800, 2500, 500, 2200];
    const joint = await combined(3000, 5000, lengths.map((w, id) => part(w, 1250, 1, id)));
    assert.deepEqual(joint.map(s => s.sheet_width), [3000, 5000]);
    assert.ok(joint[0].stock_id && !joint[1].stock_id, 'only inventory gets deducted on export');
    assert.deepEqual(joint.map(s => s.stock_placements.map(p => lengths[p.item_id - lengths.length]).sort((a,b) => a-b)),
      [[500, 2500], [2200, 2800]], 'reconsider fixed assignments to avoid a second automatic sheet');
    const same = await combined(3000, 3000, [part(3000, 1250, 3)]);
    assert.deepEqual(same.map(s => !!s.stock_id), [true, false, false]);
    const larger = await combined(5000, 3000, [part(2500, 1250, 1)]);
    assert.ok(larger.length === 1 && larger[0].stock_id, 'prefer inventory even if a new sheet would be smaller');
    const cropped = await combined(1000, 5000, [part(2000, 1230, 1)], 10, 'max');
    assert.equal(cropped.length, 1);
    assert.ok(!cropped[0].stock_id, 'unused stock is not consumed');
    assert.equal(cropped[0].sheet_width_mode, 'max');
    assert.equal(cropped[0].strip_width, 2020);
    assert.deepEqual(cropped[0].stock_placements[0].transformation.translation, [10, 10]);
    console.log('Combined barriers: fixed priority, reassignment, automatic copies and maximum length passed.');
    const tight = await run([110, 210], [part(100, 90, 4)], 5);
    assert.deepEqual(tight.used, { 0: 3 }, 'exact contacts fill available copies without inventing a fourth slot');
    assert.deepEqual(tight.strips.map(s => s.item_count), [1, 2]);
    const skipped = await run([100, 200], [part(180, 90, 1)]);
    assert.deepEqual(skipped.strips.map(s => s.stock_id), ['s1'], 'empty slot does not consume stock');
    const smaller = await run([200, 100, 100], [part(85, 80, 2)], 3, 2);
    assert.equal(smaller.strips.length, 1, 'prefer one sheet when total stock length ties');
    assert.equal(smaller.strips[0].stock_id, 's0');
    const partial = await run([100, 200], [part(250, 30, 1), part(175, 70, 2, 1), part(80, 75, 4, 2)], 4, 2);
    assert.deepEqual(partial.used, { 1: 1, 2: 1 });
    const mixedWidths = await supportsStockBarriers(binary, true);
    if (!process.argv[2] && ['darwin', 'win32'].includes(process.platform)) {
      assert.ok(mixedWidths, 'the bundled helper must advertise mixed-width stock');
    }
    if (mixedWidths) {
      const area = await run([160, 100], [part(80, 45, 1)], 3, 2, [60, 140]);
      assert.deepEqual(area.strips.map(s => s.stock_id), ['s0'], 'prefer 9600 over 14000 mm2 despite extra length');
      const stepped = await run([110, 110], [part(100, 90, 2), part(100, 50, 1, 1)], 5, 0, [60, 100]);
      assert.deepEqual(stepped.used, { 0: 1, 1: 1 }, 'exact fits respect the blocked cap and margins');
      const spaced = await run([170, 100], [part(85, 110, 2), part(75, 45, 2, 1)], 4, 3, [60, 125]);
      assert.deepEqual(spaced.used, { 0: 1, 1: 2 }, 'tall parts cannot enter the narrow sheet');
    }
    const masks = await supportsStockBarriers(binary, true, true);
    if (!process.argv[2] && ['darwin', 'win32'].includes(process.platform)) assert.ok(masks);
    if (masks) {
      const remnant = stock.sheetFromContours({ name:'two arms', quantity:2, contours:[{
        outline:[[0,0],[150,0],[150,60],[60,60],[60,140],[0,140]],
        holes:[rect(20,20,20,20)],
      }] });
      const full = stock.sheetBySize({ width: 110, height: 110 });
      const pieces = [part(100,100,1), part(90,60,2,1), part(60,80,2,2)];
      const budgets = [], previews = [];
      const mixed = await fillStock({ sheets:[full,remnant], margin:5, timeLimitSeconds:2,
        payload:{items:pieces, settings:{exactFitAssist:true,preferredAlignment:'top-right'}} }, {
        executable:binary, supportsCutouts, isCancelled:()=>false, onStarted:b=>budgets.push(b),
        onProgress:frame=>previews.push(frame),
      });
      assert.equal(budgets.length,1);
      assert.ok(previews.length && previews.every(p=>p.is_preview && p.strips?.length));
      assert.deepEqual(mixed.used,{0:1,1:2,2:2});
      assert.deepEqual(mixed.strips.map(s=>s.stock_id),[full.id,remnant.id,remnant.id]);
      const job = JSON.parse(fs.readFileSync(path.join(path.dirname(mixed.inputPath),'stock-barriers.json')));
      assert.deepEqual(job.stock_masks,[null,0,0]);
      assert.equal(job.stock_shapes.length,1);
      for (const s of mixed.strips.slice(1)) {
        assert.equal(s.stock_margin,0);
        const material = Flatten.BooleanOperations.subtract(polygon(remnant.outline),polygon(remnant.voids[0]));
        for (const p of s.stock_placements) {
          const poly = polygon(transform(pieces[p.item_id-pieces.length].shape.data,p.transformation));
          assert.ok(Flatten.BooleanOperations.subtract(poly,material).area()<1e-6);
        }
        assert.ok(Math.abs(s.density-10200/13400)<1e-9);
      }
      const donut = stock.sheetFromContours({contours:[{outline:rect(100,100),holes:[rect(8,8,46,46)]}]});
      const blocked = await fillStock({sheets:[donut],timeLimitSeconds:1,
        payload:{items:[part(95,95,1)],settings:{exactFitAssist:true}}}, {
        executable:binary,supportsCutouts,isCancelled:()=>false,
      });
      assert.equal(blocked.strips.length,0,'a part cannot completely cover a void');
      const angled = stock.sheetFromContours({contours:[{
        outline:[[0,0],[400,0],[400,80],[180,300],[0,300]],
        holes:[[[100,60],[160,90],[100,120],[40,90]],rect(50,40,220,40)],
      }]});
      const sloped = await fillStock({sheets:[angled],spacing:2,timeLimitSeconds:2,
        payload:{items:[part(60,40,15)],settings:{preferredAlignment:'top-right'}}}, {
        executable:binary,supportsCutouts,isCancelled:()=>false,
      });
      assert.ok(sloped.used[0]>=6,'non-contact solver fills a sloping remnant');
      const usable = angled.voids.reduce((p,v)=>Flatten.BooleanOperations.subtract(p,polygon(v)),polygon(angled.outline));
      for (const p of sloped.strips[0].stock_placements) {
        const placed = polygon(transform(rect(60,40),p.transformation));
        assert.ok(Flatten.BooleanOperations.subtract(placed,usable).area()<1e-6);
      }
    }
    // Two complete plans exist: 2 x 260 x 200 takes less material than the
    // 2 x 230 x 250 the first construction ends up with.
    {
      const angle = [[0, 0], [100, 0], [100, 30], [30, 30], [30, 100], [0, 100]];
      const arrow = [[0, 0], [40, 0], [40, 25], [20, 45], [0, 25]];
      const mixed = [[angle, 8], [arrow, 26]].map(([data, demand], id) => ({
        id, demand, allowed_orientations: [0, 90, 180, 270], shape: { type: 'simple_polygon', data } }));
      const small = stock.sheetBySize({ width: 260, height: 200, quantity: 2 });
      const large = stock.sheetBySize({ width: 230, height: 250, quantity: 2 });
      const cheaper = await fillStock({ sheets: [small, large], timeLimitSeconds: 4,
        payload: { items: mixed, settings: { workers: 3, rngSeed: 7 } } },
      { executable: binary, supportsCutouts, isCancelled: () => false });
      assert.deepEqual(cheaper.used, { 0: 8, 1: 26 });
      assert.deepEqual(cheaper.strips.map(s => s.stock_id), [small.id, small.id], 'exchange sheets for smaller ones');
    }
    // The contact plan wins almost immediately. Independent trial previews
    // must keep arriving without replacing the complete, validated result.
    const stockSheets = [1250, 1700, 2000].map((width, i) =>
      stock.sheetBySize({ width, height: mixedWidths && i === 0 ? 1110 : 1250 }));
    const demand = [part(1050, 250, 6), part(610, 315, 10, 1)];
    for (const item of demand) item.allowed_orientations = [0, 90];
    let launched;
    const updates = [];
    const timed = await fillStock({ sheets: stockSheets, timeLimitSeconds: 3,
      payload: { items: demand, settings: { exactFitAssist: true, workers: 3 } } }, {
      executable: binary, supportsCutouts, isCancelled: () => false,
      onStarted: budget => {
        assert.deepEqual(budget, { seconds: 3, earlyStop: false });
        launched = Date.now();
      },
      onProgress: frame => updates.push({ time: Date.now() - launched, svg: frame.strips.map(s => s.svg).join('') }),
    });
    assert.ok(updates.some(u => u.time >= 500 && u.svg !== updates[0].svg), 'live geometry after initial construction');
    assert.deepEqual(timed.used, { 0: 6, 1: 10 });
    // Stop keeps the best layout so far, and does not wait for the time limit.
    let cancelled = false;
    const began = Date.now();
    const stopped = await fillStock({ sheets: stockSheets, timeLimitSeconds: 30,
      payload: { items: demand, settings: { exactFitAssist: true, workers: 3 } } }, {
      executable: binary, supportsCutouts, isCancelled: () => cancelled,
      onProgress: () => setTimeout(() => { cancelled = true; }, 700),
    });
    assert.ok(cancelled && Date.now() - began < 12000, 'stopped long before the limit');
    assert.deepEqual(stopped.used, { 0: 6, 1: 10 });
    assert.ok(stopped.strips.length && stopped.strips.every(s => !s.is_preview && fs.existsSync(s.json_path)), 'ready to export');
    const early = await fillStock({ sheets: [sized], payload: { items, settings: {} }, timeLimitSeconds: 10 },
      { executable: binary, supportsCutouts, isCancelled: () => true });
    assert.deepEqual([early.strips, early.used], [[], {}], 'nothing to keep before the engine starts');
    console.log('Variable stock barriers: exact fits, margins, spacing, skipped slots, quantity and partial plans passed.');
  }
  console.log('Sheet stock native: sheets by size and from DXF filled on the material.');
})().catch(error => { console.error(error); process.exit(1); });
