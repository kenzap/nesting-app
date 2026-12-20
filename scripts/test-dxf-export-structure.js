'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const DxfParser = require('dxf-parser');

const sourcePath = path.resolve(__dirname, '../main/ipc/export-dxf.js');
let exportDxf;
const mod = { exports: {} };
vm.runInNewContext(fs.readFileSync(sourcePath, 'utf8'), {
  module: mod, process, console, __dirname: path.dirname(sourcePath),
  require(name) {
    if (name === 'electron') return { ipcMain: { handle(key, handler) {
      if (key === 'export-sheets-dxf') exportDxf = handler;
    } } };
    if (name === '../utils/security-scoped-bookmarks') return { withSecurityScopedAccess: (_, fn) => fn() };
    return createRequire(sourcePath)(name);
  },
});
mod.exports.registerExportDxfIpc();

function inspect(text) {
  const lines = text.split(/\r?\n/), records = [];
  let record, section;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]), value = lines[i + 1];
    if (code === 0) {
      record = { type: value, tags: [], section };
      records.push(record);
    }
    record.tags.push([code, value]);
    if (record.type === 'SECTION' && code === 2) record.section = section = value;
  }
  const value = (r, code) => r.tags.find(t => t[0] === code)?.[1];
  const handles = records.filter(r => r.type !== 'SECTION').map(r => value(r, 5)).filter(Boolean);
  assert.equal(new Set(handles).size, handles.length, 'object handles remain unique');
  const max = handles.reduce((n, h) => Math.max(n, parseInt(h, 16)), 0);
  const seed = parseInt(lines[lines.indexOf('$HANDSEED') + 2], 16);
  assert.equal(seed, max + 1, 'HANDSEED follows every entity, vertex, SEQEND, and dictionary');
  assert.equal(lines[lines.indexOf('$ACADVER') + 2], 'AC1015', 'export targets AutoCAD 2000');
  assert.equal(lines[lines.indexOf('$INSUNITS') + 2], '4', 'export declares millimeter coordinates');
  assert.equal(lines[lines.indexOf('$MEASUREMENT') + 2], '1');
  const objects = records.filter(r => r.type !== 'SECTION' && value(r, 5));
  const byHandle = new Map(objects.map(r => [value(r, 5), r]));
  const blocks = new Map(records.filter(r => r.type === 'BLOCK_RECORD').map(r => [value(r, 2), value(r, 5)]));
  let table, blockOwner, polyline;
  for (const r of records) {
    if (r.type === 'SECTION') continue;
    if (value(r, 5)) {
      const owner = value(r, 330);
      assert.ok(owner, `${r.type} has an explicit owner`);
      assert.ok(owner === '0' || byHandle.has(owner), `${r.type} owner resolves to an exported object`);
      assert.equal(r.tags.filter(t => t[0] === 330).length, 1, 'exactly one ownership link');
    }
    if (r.section === 'TABLES') {
      if (r.type === 'TABLE') {
        table = r;
        assert.equal(value(r, 330), '0', 'symbol tables have a null owner');
      } else if (r.type === 'ENDTAB') table = null;
      else if (value(r, 5)) {
        assert.equal(value(r, 330), value(table, 5), 'table entries belong to their containing table');
      }
    }
    if (r.type === 'LTYPE') {
      assert.notEqual(value(r, 3), undefined, 'linetype description is present');
      assert.equal(value(r, 72), '65');
      assert.equal(value(r, 73), '0');
      assert.equal(Number(value(r, 40)), 0);
    }
    if (r.type === 'BLOCK') blockOwner = blocks.get(value(r, 2));
    if (r.type === 'BLOCK' || r.type === 'ENDBLK') {
      assert.equal(value(r, 330), blockOwner, 'block delimiters belong to the corresponding block record');
    }
    if (r.section === 'ENTITIES' && value(r, 5)) {
      assert.equal(value(r, 330), r.type === 'SEQEND' ? polyline : blocks.get('*MODEL_SPACE'),
        'drawing entities belong to model space; SEQEND belongs to its polyline');
      if (r.type === 'POLYLINE') polyline = value(r, 5);
      if (r.type === 'SEQEND') polyline = null;
    }
  }
  const dictionaries = records.filter(r => r.type === 'DICTIONARY');
  assert.equal(value(dictionaries[0], 330), '0', 'root dictionary has explicit null ownership');
  assert.equal(value(dictionaries[1], 330), value(dictionaries[0], 5));
  assert.equal(value(dictionaries[0], 350), value(dictionaries[1], 5), 'dictionary child link resolves');
  let parent;
  for (const r of records) {
    if (r.type === 'POLYLINE') {
      parent = r;
      const threeD = !!(Number(value(r, 70)) & 8);
      assert.ok(r.tags.some(([code, v]) => code === 100 && v === (threeD ? 'AcDb3dPolyline' : 'AcDb2dPolyline')),
        'polyline subclass must agree with its dimension flag');
    } else if (r.type === 'VERTEX') {
      assert.ok(parent, 'vertices belong to a polyline');
      const threeD = !!(Number(value(parent, 70)) & 8);
      assert.ok(r.tags.some(([code, v]) => code === 100 && v === (threeD ? 'AcDb3dPolylineVertex' : 'AcDb2dVertex')));
      assert.equal(!!(Number(value(r, 70)) & 32), threeD, 'vertex dimensionality matches its parent');
    } else if (r.type === 'SEQEND') parent = null;
  }
  return { max, records };
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-dxf-structure-'));
  try {
    const inputPath = path.join(dir, 'input.json'), jsonPath = path.join(dir, 'sheet.json');
    const polygon = [[0, 0], [100, 0], [100, 100], [0, 100]];
    fs.writeFileSync(inputPath, JSON.stringify({ items: [{ id: 0, shape: { data: polygon } }],
      settings: { engravingLayer: 'off', sheetMargin: 0 } }));
    async function write(entities, rotation = 0, translation = [0, 0], includeSheetOutline = false) {
      fs.writeFileSync(jsonPath, JSON.stringify({ solution: { layout: { placed_items: [{ item_id: 0,
        transformation: { rotation, translation } }] } } }));
      const result = await exportDxf(null, { outputDir: dir, inputPath, includeSheetOutline,
        exportItems: { 0: { polygon, entities } }, joinConnectedLinework: false, removeSharedEdges: false,
        strips: [{ index: 1, json_path: jsonPath, sheet_width: 1000, strip_height: 1000 }] });
      assert.equal(result.success, true, result.error);
      return fs.readFileSync(path.join(dir, '01_sheet_1000x1000.dxf'), 'utf8');
    }
    const twoD = { type: 'POLYLINE', layer: '0', shape: true,
      vertices: [{ x: 0, y: 0, bulge: 0.5 }, { x: 10, y: 0 }, { x: 10, y: 10 }] };
    const threeD = { type: 'POLYLINE', layer: '0', is3dPolyline: true,
      vertices: [{ x: 1, y: 2, z: 3, threeDPolylineVertex: true },
        { x: 4, y: 5, z: 6, threeDPolylineVertex: true }] };
    const flatThreeD = { ...threeD, vertices: threeD.vertices.map(v => ({ ...v, z: 0 })) };
    const small = await write([twoD, threeD, flatThreeD], 90, [20, 30]);
    const smallInfo = inspect(small);
    const parsed = new DxfParser().parseSync(small).entities;
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0].shape, true, 'closed contour is preserved');
    assert.equal(parsed[0].vertices[0].bulge, 0.5, 'curved segments are preserved');
    assert.equal(parsed[1].is3dPolyline, true);
    assert.deepEqual(parsed[1].vertices.map(v => [v.x, v.y, v.z]), [[18, 31, 3], [15, 34, 6]],
      '3D coordinates retain their original placement transform');
    assert.equal(parsed[2].is3dPolyline, true, 'planar 3D polylines are not silently converted');

    const big = await write([{ ...threeD, vertices: Array.from({ length: 66000 }, (_, i) =>
      ({ x: i % 1000, y: Math.floor(i / 1000), z: 0, threeDPolylineVertex: true })) }]);
    const bigInfo = inspect(big);
    assert.ok(bigInfo.max > 0xFFFF, 'fixture exceeds the old hardcoded handle seed');
    assert.equal(bigInfo.records.filter(r => r.type === 'VERTEX').length, 66000, 'no vertex simplification');
    assert.equal(inspect(await write([twoD, threeD, flatThreeD], 90, [20, 30])).max, smallInfo.max,
      'handle allocation resets for each exported file');
    inspect(await write([], 0, [0, 0], true));

    if (process.argv[2]) {
      const original = new DxfParser().parseSync(fs.readFileSync(process.argv[2], 'utf8')).entities;
      const rewritten = await write(original);
      inspect(rewritten);
      const roundTrip = new DxfParser().parseSync(rewritten).entities;
      const geometry = entities => entities.map(e => ({ type: e.type, vertices: e.vertices?.map(v =>
        [v.x, v.y, v.z || 0, v.bulge || 0]), start: e.start, end: e.end, center: e.center, radius: e.radius,
        startAngle: e.startAngle, endAngle: e.endAngle, shape: e.shape, is3dPolyline: e.is3dPolyline }));
      assert.deepEqual(geometry(roundTrip), geometry(original), 'supplied file geometry remains unchanged');
      if (process.argv[3]) fs.writeFileSync(process.argv[3], rewritten, { flag: 'wx' });
      console.log(`Supplied DXF: ${original.length} entities re-exported with consistent polyline types and unchanged geometry.`);
    }
    fs.writeFileSync(jsonPath, JSON.stringify({ solution: { layout: { placed_items: [{ item_id: 0,
      transformation: { rotation: 0, translation: [0, 0] } }] } } }));
    const svgResult = await exportDxf(null, { outputDir: dir, inputPath, exportFormat: 'svg',
      exportItems: { 0: { polygon, entities: [
        { type: 'LINE', layer: '0', start: { x: 0, y: 0 }, end: { x: 100, y: 0 } },
        { type: 'ARC', layer: '0', center: { x: 50, y: 50 }, radius: 10, startAngle: 0, endAngle: 90 },
        { type: 'CIRCLE', layer: '0', center: { x: 20, y: 20 }, radius: 5 },
      ] } }, joinConnectedLinework: false, removeSharedEdges: false,
      strips: [{ index: 1, json_path: jsonPath, sheet_width: 1000, strip_height: 1000 }] });
    assert.equal(svgResult.success, true, svgResult.error);
    const svg = fs.readFileSync(path.join(dir, '01_sheet_1000x1000.svg'), 'utf8');
    assert.match(svg, /width="1000mm" height="1000mm" viewBox="0 0 1000 1000"/, 'SVG is sized in millimetres');
    assert.match(svg, /<line x1="0.000" y1="1000.000" x2="100.000" y2="1000.000"/, 'DXF Y-up is flipped to SVG Y-down');
    assert.match(svg, / A10.000,10.000,/, 'arcs stay true arcs');
    assert.match(svg, /<circle cx="20.000" cy="980.000" r="5.000"/);
    assert.doesNotMatch(svg, /stroke="#ffffff"/i, 'white (DXF color 7) is drawn black so it is visible on paper');
    assert.match(svg, /stroke="#000000"/, 'default SVG preserves the adaptive DXF foreground');
    const svgModule = require('../main/utils/dxf-to-svg');
    assert.equal(svgModule.polylinePath({ type: 'LWPOLYLINE', shape: false,
      vertices: [{ x: 0, y: 0, bulge: 1 }, { x: 10, y: 0 }] }, 0, 0), 'M0.000,0.000 A5.000,5.000,0,0,0,10.000,0.000',
      'a bulge becomes a true SVG arc with the flipped sweep');
    const laserResult = await exportDxf(null, { outputDir: dir, inputPath, exportFormat: 'svg', svgStyle: 'laser',
      exportItems: { 0: { polygon, entities: [{ type: 'CIRCLE', layer: '0', center: { x: 20, y: 20 }, radius: 5 }] } },
      strips: [{ index: 1, json_path: jsonPath, sheet_width: 1000, strip_height: 1000 }] });
    assert.equal(laserResult.success, true, laserResult.error);
    assert.match(fs.readFileSync(path.join(dir, '01_sheet_1000x1000.svg'), 'utf8'), /stroke="#FF0000"/, 'laser SVGs cut in red');
    const box = (minX, minY, size) => ({ minX, minY, maxX: minX + size, maxY: minY + size });
    const route = (name, minX, minY, size, kind = 'cut') => ({ name, kind, box: box(minX, minY, size),
      start: { x: minX, y: minY }, end: { x: minX, y: minY } });
    const order = (corner, paths) => svgModule.orderForLaser(paths, corner).map(p => p.name).join(',');
    assert.equal(order({ x: 0, y: 0 }, [route('outer', 0, 0, 100), route('hole', 40, 40, 10), route('text', 80, 80, 5, 'engrave')]),
      'text,hole,outer', 'engraving first, then holes before the contour that frees them');
    assert.equal(order({ x: 0, y: 0 }, [route('far', 200, 0, 10), route('near', 20, 0, 10)]), 'near,far');
    assert.equal(order({ x: 300, y: 0 }, [route('far', 200, 0, 10), route('near', 20, 0, 10)]), 'far,near',
      'the chosen start corner decides where the path begins');
    const lineDxf = await write([{ type: 'LINE', layer: '0', start: { x: 0, y: 0 }, end: { x: 5, y: 0 } }]);
    const layerSvg = svgModule.dxfToSvg(lineDxf, { minX: 0, minY: 0, maxX: 10, maxY: 10 });
    assert.match(layerSvg, /stroke="#000000"/, 'layer colors keep DXF color 7 visible as black');
    const gcodeRequest = { outputDir: dir, inputPath, exportFormat: 'gcode',
      exportItems: { 0: { polygon, entities: [
        { type: 'CIRCLE', layer: '0', center: { x: 20, y: 20 }, radius: 5 },
        { type: 'LWPOLYLINE', layer: '0', shape: true, vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] },
      ] } }, joinConnectedLinework: false, removeSharedEdges: false, includeSheetOutline: true,
      strips: [{ index: 1, json_path: jsonPath, sheet_width: 1000, strip_height: 1000 }] };
    const noSpeed = await exportDxf(null, { ...gcodeRequest, laser: {} });
    assert.equal(noSpeed.success, false);
    assert.equal(noSpeed.errorCode, 'NO_CUT_SPEED', 'G-code needs a cutting speed');
    const gcodeResult = await exportDxf(null, { ...gcodeRequest, laser: { cutSpeed: 600, cutPower: 50, kerfWidth: 0.2, tabCount: 2, tabWidth: 1 } });
    assert.equal(gcodeResult.success, true, gcodeResult.error);
    const gcode = fs.readFileSync(path.join(dir, '01_sheet_1000x1000.nc'), 'utf8');
    assert.match(gcode, /^; 01_sheet_1000x1000 - Kenzap Nesting/);
    assert.match(gcode, /M4 S500\nG1 X[\d.]+ Y[\d.]+ F600/, 'half power at the set speed');
    assert.ok(!/X1000/.test(gcode), 'the sheet outline is never cut');
    // The circle (a hole) first, then the outline in three pieces around its two tabs.
    assert.equal(gcode.split('\n').filter(line => line.startsWith('M4')).length, 4);
    assert.ok(/X-0\.1 Y-0\.1|X-0\.1 Y/.test(gcode) || gcode.includes('X100.1'), 'outline grown by half the kerf');
    console.log('SVG export: millimetre sizing, Y flip, lines, arcs and circles, laser colors, arcs in joined paths and cut order passed.');
    const segment = (x, extra = {}) => ({ type: 'LINE', layer: 'CUT',
      start: { x, y: 0 }, end: { x: x + 10, y: 0 }, ...extra });
    for (const joinConnectedLinework of [false, true]) {
      const result = await exportDxf(null, { outputDir: dir, inputPath, exportFormat: 'svg',
        joinConnectedLinework,
        exportItems: [{ polygon, layers: [{ name: 'CUT', color: '#FF4444', sourceColor: 0x336699 }],
          entities: [segment(0), segment(10), segment(20, { trueColor: 0x225511 }),
            segment(30, { colorIndex: 2 }), segment(40, { colorIndex: 255 })] }],
        strips: [{ index: 1, json_path: jsonPath, sheet_width: 100, strip_height: 100 }] });
      assert.equal(result.success, true, result.error);
      const text = fs.readFileSync(path.join(dir, '01_sheet_100x100.svg'), 'utf8');
      const paths = text.match(/<(?:line|path) [^>]+>/g);
      assert.equal(paths.length, joinConnectedLinework ? 4 : 5);
      assert.equal(paths.filter(p => p.startsWith('<path ')).length, Number(joinConnectedLinework));
      assert.match(text, /stroke="#336699"/);
      assert.match(text, /stroke="#225511"/);
      assert.match(text, /stroke="#ffff00"/i, 'explicit ACI overrides the layer');
      assert.match(text, /stroke="#ffffff"/i, 'ACI 255 stays white');
    }
    // Two drawings can reuse layer names with different colors.
    const part = (names, colors) => ({
      polygon,
      layers: names.map((name, i) => ({ name, color: colors[i] })),
      entities: names.map((layer, i) => ({ type: 'CIRCLE', layer, center: { x: 50, y: 50 }, radius: 40 - 10 * i })),
    });
    const parts = [
      part(['CUT', 'MARK', 'SHEET_BOUNDARY'], ['#FF4444', '#FFCC55', '#123456']),
      part(['MARK', 'CUT'], ['#BBBBBB', '#2468AC']),
    ];
    parts[1].entities[1].trueColor = 0x0088AA;
    const ellipse = { type: 'ELLIPSE', layer: 'CUT', center: { x: 50, y: 50 },
      majorAxisEndPoint: { x: 10, y: 0 }, axisRatio: 0.5 };
    parts[0].entities.push(
      { ...ellipse, startAngle: 0, endAngle: Math.PI / 2 },
      { ...ellipse, startParameter: Math.PI / 2, endParameter: 0 },
      { ...ellipse, startParameter: 0, endParameter: Math.PI * 2 },
    );
    parts[1].entities.push({ ...ellipse, layer: 'MARK', startParameter: Math.PI * 1.5, endParameter: 0 });
    fs.writeFileSync(inputPath, JSON.stringify({ items: parts.map((_, id) => ({ id, shape: { data: polygon } })),
      settings: { engravingLayer: '2', sheetMargin: 0 } }));
    fs.writeFileSync(jsonPath, JSON.stringify({ solution: { layout: { placed_items: [
      { item_id: 0, transformation: { rotation: 0, translation: [0, 0] } },
      { item_id: 1, transformation: { rotation: 90, translation: [200, 0] } },
    ] } } }));
    const mixedSheet = { outputDir: dir, inputPath, exportItems: parts, includeSheetOutline: true,
      strips: [{ index: 1, json_path: jsonPath, sheet_width: 200, strip_height: 100 }] };
    for (const exportFormat of ['dxf', 'svg']) {
      const result = await exportDxf(null, { ...mixedSheet, exportFormat });
      assert.equal(result.success, true, result.error);
    }
    const dxf = new DxfParser().parseSync(fs.readFileSync(path.join(dir, '01_sheet_100x200.dxf'), 'utf8'));
    const text = fs.readFileSync(path.join(dir, '01_sheet_100x200.svg'), 'utf8');
    const circles = [...text.matchAll(/<circle cx="([^"]+)" cy="[^"]+" r="([^"]+)" stroke="([^"]+)"/g)]
      .map(([, x, r, color]) => [Number(x), Number(r), color.toUpperCase()]);
    assert.deepEqual(circles.map(([x, r]) => [x, r]),
      dxf.entities.filter(e => e.type === 'CIRCLE').map(e => [e.center.x, e.radius]),
      'SVG keeps the DXF entity order across parts, nested contours and engraving layers');
    assert.deepEqual(circles, [
      [50, 40, '#FF4444'], [50, 30, '#FFCC55'], [50, 20, '#123456'],
      [150, 40, '#BBBBBB'], [150, 30, '#0088AA'],
    ]);
    assert.equal(text.match(/stroke="#9CA3AF"/gi)?.length, 1, 'the generated sheet keeps its own outline color');
    assert.equal(text.match(/<ellipse /g)?.length, 1, 'only a full ellipse is closed');
    assert.ok(text.includes('M60.000,50.000 A10.000,5.000,0.000,0,0,50.000,45.000'));
    assert.ok(text.includes('M50.000,45.000 A10.000,5.000,0.000,1,0,60.000,50.000'));
    assert.ok(text.includes('M155.000,50.000 A10.000,5.000,-90.000,0,0,150.000,40.000'));
    console.log('SVG export: millimetre sizing, Y flip, geometry, DXF colors, path joining and entity order passed.');
    console.log('DXF structure: polyline types, geometry, small/large handle counters, ownership links, and linetype records passed.');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
