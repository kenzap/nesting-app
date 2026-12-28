'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const DxfParser = require('dxf-parser');
const units = require('../shared/dxf-units');
const display = require('../shared/units');
const root = path.resolve(__dirname, '..');
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10,
  `${actual} should equal ${expected}`);

const originals = [
  { type: 'LINE', layer: 'CUT', start: {x:.123456789,y:.987654321,z:.01}, end:{x:3,y:3,z:0} },
  { type: 'CIRCLE', layer: 'CUT', center:{x:1.5,y:1.5,z:0}, radius:.123456789 },
  { type: 'ARC', layer: 'CUT', center:{x:1,y:1}, radius:.3, startAngle:.3, endAngle:1.8 },
  { type: 'LWPOLYLINE', layer:'CUT', closed:true, elevation:.1, width:.01,
    vertices:[{x:0,y:0,bulge:.5,startWidth:.02,endWidth:.03},{x:1,y:0},{x:1,y:1}] },
  { type: 'ELLIPSE', layer:'MARK', center:{x:1,y:1}, majorAxisEndPoint:{x:.5,y:.1},
    axisRatio:.4,startParameter:.1,endParameter:2.3 },
  { type: 'SPLINE', layer:'MARK', degreeOfSplineCurve:2,
    controlPoints:[{x:0,y:0},{x:.123456789,y:1},{x:2,y:0}],fitPoints:[{x:.2,y:.3}],
    knotValues:[0,0,0,1,1,1],weights:[1,.8,1],startTangent:{x:.2,y:.3},
    normalVector:{x:0,y:0,z:1},extrusionDirection:{x:0,y:0,z:1} },
];
const before = JSON.stringify(originals);
const scaled = units.normalizeEntities(originals, {$INSUNITS:1});
close(scaled.entities[0].start.x, .123456789 * 25.4);
close(scaled.entities[1].radius, .123456789 * 25.4);
close(scaled.entities[2].radius, .3 * 25.4);
assert.equal(scaled.entities[2].startAngle, .3);
assert.equal(scaled.entities[3].vertices[0].bulge, .5);
close(scaled.entities[3].vertices[0].startWidth,.02 * 25.4);
close(scaled.entities[3].elevation,.1 * 25.4);
assert.equal(scaled.entities[4].axisRatio,.4);
assert.equal(scaled.entities[4].endParameter,2.3);
close(scaled.entities[4].majorAxisEndPoint.x,.5 * 25.4);
close(scaled.entities[5].controlPoints[1].x,.123456789 * 25.4);
close(scaled.entities[5].startTangent.x,.2 * 25.4);
assert.deepEqual(scaled.entities[5].normalVector, originals[5].normalVector);
assert.deepEqual(scaled.entities[5].extrusionDirection, originals[5].extrusionDirection);
assert.deepEqual(scaled.entities[5].knotValues, originals[5].knotValues);
assert.deepEqual(scaled.entities[5].weights, originals[5].weights);
assert.equal(JSON.stringify(originals),before);
for (let i=0;i<20;i++) assert.deepEqual(units.normalizeEntities(originals,{$INSUNITS:1}),scaled);
for (const header of [{},{$INSUNITS:0},{$INSUNITS:99},{$INSUNITS:'bad'},{$MEASUREMENT:0,$LUNITS:4}]) {
  assert.equal(units.resolve(header).assumed,true);
  assert.equal(units.resolve(header).scaleToMm,1);
  assert.equal(units.resolve(header,'imperial').scaleToMm,25.4);
}
assert.equal(units.resolve({$INSUNITS:1},'metric').scaleToMm,25.4,'declared inches override metric settings');
assert.equal(units.resolve({$INSUNITS:4},'imperial').scaleToMm,1,'declared mm override imperial settings');
display.setSystemLocales(['en-US']);
assert.equal(units.resolve({},'auto').scaleToMm,25.4);
display.setSystemLocales(['de-DE']);
assert.equal(units.resolve({},'auto').scaleToMm,1);
display.setSystemLocales([]);
assert.equal(units.resolve({$INSUNITS:2}).scaleToMm,304.8);
assert.equal(units.resolve({$INSUNITS:5}).scaleToMm,10);
assert.equal(units.resolve({$INSUNITS:6}).scaleToMm,1000);
assert.throws(()=>units.normalizeEntities([{type:'CIRCLE',radius:Number.MAX_VALUE}],{$INSUNITS:1}));

const sandbox = { console, URL, Blob, setTimeout, clearTimeout, addEventListener() {} };
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const file of [
  'node_modules/@flatten-js/core/dist/main.umd.js',
  'shared/constants.js','shared/settings.js','shared/units.js','shared/dxf-units.js',
  'node_modules/jsts/dist/jsts.min.js','renderer/vendor/concaveman.js','node_modules/rbush/rbush.min.js',
  'renderer/utils/dxf-color.js','renderer/utils/dxf-geometry.js','renderer/utils/dxf-svg.js',
  'renderer/utils/dxf-preview-state.js','renderer/services/dxf-layer-service.js',
  'renderer/services/dxf-export-metadata-service.js','renderer/services/dxf-flatten-service.js',
  'renderer/services/dxf-shape-detection-service.js','renderer/utils/contour-helpers.js',
  'renderer/services/contour-detection-jsts-service.js','renderer/services/contour-detection-service.js',
  'renderer/services/dxf-shape-structure-service.js','renderer/services/dxf-cutout-eligibility-service.js',
  'renderer/services/dxf-preview-service.js',
]) {
  vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),sandbox,{filename:file});
  sandbox.Flatten = sandbox['@flatten-js/core'];
}
const raw = '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n'
  + '0\nLWPOLYLINE\n8\nCUT\n90\n4\n70\n1\n10\n0\n20\n0\n10\n3\n20\n0\n10\n3\n20\n3\n10\n0\n20\n3\n'
  + '0\nCIRCLE\n8\nCUT\n10\n1.5\n20\n1.5\n40\n0.25\n0\nENDSEC\n0\nEOF\n';
const source = new DxfParser().parseSync(raw);
const sourceBefore = JSON.stringify(source);
const parse = sandbox.NestDxfPreviewService.parseDXFToShapes;
const settings = {multiSketchDetection:true,sketchContourMethod:'auto',engravingLayer:'off',measurementSystem:'imperial'};
let parsed = parse(source,raw,settings);
close(parsed.shapes[0].bbox.w,76.2);
assert.equal(display.formatLength(parsed.shapes[0].bbox.w,{system:'imperial'}),'3 in');
assert.equal(parsed.shapes[0].holes.length,1);
close(parsed.shapes[0].exportEntities.find(e=>e.type==='CIRCLE').radius,6.35);
for (let i=0;i<8;i++) {
  settings.measurementSystem = i%2 ? 'metric':'imperial';
  close(parse(source,raw,settings).shapes[0].bbox.w,76.2);
}
assert.equal(JSON.stringify(source),sourceBefore,'parsing must not mutate source coordinates');
const unitlessSource = {...source,header:{}};
close(parse(unitlessSource,raw,{...settings,measurementSystem:'metric'}).shapes[0].bbox.w,3);
close(parse(unitlessSource,raw,{...settings,measurementSystem:'imperial'}).shapes[0].bbox.w,76.2);
assert.ok(!fs.readFileSync(path.join(root,'renderer/index.html'),'utf8').includes('pvImportUnits'),
  'preview no longer exposes a per-file unit control');

const state = { files:[{id:'inch',path:'inch.dxf',name:'inch.dxf',qty:7,
  shapes:[{...parsed.shapes[0],qty:7}],layers:parsed.layers,_shapeCacheVersion:16,
  _multiSketchDetection:true,_sketchContourMethod:'auto'}],sheets:[] };
let reads = 0;
sandbox.electronAPI = { parseDXF: async filePath=>{reads++;return {success:true,data:filePath==='unitless.dxf'?unitlessSource:source,raw};} };
sandbox.parseDXFToShapes = parse;
sandbox.NestEngravingLayout = require('../shared/engraving-layout');
sandbox.NestHelpers = {buildAllowedOrientations:()=>[0,90],sanitizePolygonPoints:p=>p,
  clonePlain:v=>JSON.parse(JSON.stringify(v)),effectiveFileQty:()=>7,partLabelFromName:n=>n,buildJobName:()=> 'unit-test'};
sandbox.getCurrentNestingSettings = ()=>settings;
vm.runInContext(fs.readFileSync(path.join(root,'renderer/services/dxf-service.js'),'utf8'),sandbox);
const service = sandbox.NestDxfService.createDxfService({state,getCurrentNestingSettings:()=>settings});

// Exercise the real preview SVG and the same serialized entities CAM receives.
function checkColors() {
  sandbox.NestHelpers.escapeHtml = String;
  sandbox.NestDxfEngravingPreviewService = {};
  vm.runInContext(fs.readFileSync(path.join(root,'renderer/views/dxf-preview-canvas.js'),'utf8'),sandbox);
  const canvas = sandbox.NestDxfPreviewCanvasView.createDxfPreviewCanvasView({getLayerConfig: () => ({enabled:false})});
  const svg = shapes => canvas.buildPreviewSVG(shapes,[{x:0,y:0}],null,null,560);
  const palette = Array.from({length:255}, (_, i) => i+1);
  const drawing = (layers, circles) => [0,'SECTION',2,'TABLES',0,'TABLE',2,'LAYER',70,layers.length,
    ...layers.flatMap(([name,...codes]) => [0,'LAYER',2,name,70,0,...codes,6,'CONTINUOUS']),
    0,'ENDTAB',0,'ENDSEC',0,'SECTION',2,'ENTITIES',
    ...circles.flatMap(([name,...codes],i) => [0,'CIRCLE',8,name,...codes,10,5*i,20,0,40,1]),
    0,'ENDSEC',0,'EOF',''].join('\n');
  const read = text => parse(new DxfParser().parseSync(text), text, {...settings, multiSketchDetection:false});
  const indexed = drawing(palette.map(i=>['L'+i,62,i]),palette.map(i=>['L'+i,62,256]));
  const {layers,shapes} = read(indexed);
  const items = shapes[0].outerBoundaryItems;
  assert.equal(items.length,255);
  const defs = new DxfParser().parseSync(indexed).tables.layer.layers;
  for (const [i, layer] of layers.entries()) {
    assert.equal(layer.aci,i+1);
    assert.equal(layer.sourceColor,defs[layer.name].color);
    assert.equal(items[i].color, '#' + layer.sourceColor.toString(16).padStart(6,'0'));
  }
  for (const c of ['#00ff00','#0000ff','#bf00ff']) assert.ok(svg(shapes).includes('stroke="'+c+'"'));
  const mixed = read(drawing([['A',62,3,420,0x123456], ['B',62,5]], [
    ['A'], ['A',62,256], ['A',5,'AB',420,0,62,1], ['A',420,0x123abc,62,256],
    ['B',62,200], ['B',62,0], ['B'], ['MISSING']]));
  const colors = mixed.shapes[0].outerBoundaryItems.map(item=>item.color);
  assert.deepEqual(Array.from(colors.slice(0,7)),['#123456','#123456','#000000','#123abc','#bf00ff','#ffffff','#0000ff']);
  assert.equal(mixed.layers[2].sourceColor,undefined);
  assert.ok(svg(mixed.shapes).includes('stroke="#123abc"'));
  sandbox.document = {documentElement:{getAttribute:()=> 'light'}};
  assert.ok(svg(mixed.shapes).includes('stroke="#1a1d28"'));
  delete sandbox.document;
  const {createLayerPlan} = require('../main/utils/cam/layers');
  const profiles = require('../shared/profiles/machines');
  const machine = profiles.newMachine('m','Test');
  const library = {...profiles.emptyLibrary(), machines:[machine], selectedMachineId:'m',
    layers:['3', '#123456', '#000000', '#123ABC', '200', '7', '5', '#4f8ef7'].map((sourceColors,i) =>
      profiles.syncFields('layer',{id:'op'+i, name:'Op '+i, machineId:'m', sourceColors, operation:'mark'},machine))};
  const plan = createLayerPlan(profiles.layerPlan(profiles.validate(library)),null,p=>p);
  const entities = JSON.parse(JSON.stringify(mixed.shapes[0].exportEntities));
  plan.tag(entities,entities,{sourceIndex:0},{owner:0,outerContour:[[0,0],[100,0],[100,100],[0,100]]},mixed.layers);
  assert.deepEqual(plan.lines(plan.allRecords()).map(line=>line.layers[0]),
    ['op1','op1','op2','op3','op4','op5','op6',undefined]);
}
checkColors();

async function checkBatchLayers() {
  const etch = raw.replace('CIRCLE\n8\nCUT', 'CIRCLE\n8\nETCH');
  const batchSettings = { ...settings, engravingLayer: 2 };
  for (const order of [['A', 'B'], ['B', 'A']]) {
    const files = ['A', 'B'].map(id => ({ id, name: id + '.dxf', path: id + '.dxf' }));
    const batch = { files, sheets: [] };
    const api = sandbox.NestDxfService.createDxfService({
      state: batch, getCurrentNestingSettings: () => batchSettings,
    });
    const waiting = new Map();
    let requests = 0;
    sandbox.electronAPI.parseDXF = filePath => new Promise(resolve => {
      requests++;
      waiting.set(filePath, resolve);
    });
    const background = api.hydrateFileShapesForList(files[1]);
    const placement = api.buildPlacementPayload();
    assert.equal(requests, 2, 'Run shares the background parse');
    for (const id of order) {
      const text = id === 'A' ? etch : raw;
      waiting.get(id + '.dxf')({ success: true, data: new DxfParser().parseSync(text), raw: text });
      await api.ensureFileShapes(files.find(file => file.id === id));
    }
    await Promise.all([background, placement]);
    assert.equal(batch.lastPlacementExportItems[1].layers[1].name, 'ETCH', 'inherit the batch engraving layer');
    assert.equal(files[1].layers.length, 1, 'keep inferred layers out of the source cache');
  }
}

(async()=>{
  let payload = await service.buildPlacementPayload();
  assert.equal(reads,1,'old geometry cache reparses once');
  assert.equal(payload.items[0].demand,7,'quantity survives cache refresh');
  close(Math.max(...payload.items[0].shape.data.map(p=>p[0])),76.2);
  await service.buildPlacementPayload();
  assert.equal(reads,1,'a current cache is not converted again');
  settings.measurementSystem = 'metric';
  await service.buildPlacementPayload();
  assert.equal(reads,1,'display units do not invalidate geometry');
  const metricSource = {...source,header:{$INSUNITS:4}};
  const metric = parse(metricSource,raw,settings);
  state.files.push({id:'metric',path:'metric.dxf',name:'metric.dxf',shapes:metric.shapes,layers:metric.layers,
    _shapeCacheVersion:sandbox.NestConstants.DXF_SHAPE_CACHE_VERSION,
    _multiSketchDetection:true,_sketchContourMethod:'auto'});
  const mixed = await service.buildPlacementPayload();
  close(Math.max(...mixed.items[0].shape.data.map(p=>p[0])),76.2);
  close(Math.max(...mixed.items[1].shape.data.map(p=>p[0])),3);
  state.files.pop();
  // Capture the fallback once, including across restart and forced reparsing.
  const declaredFile = state.files[0];
  state.files = [{id:'unitless',path:'unitless.dxf',name:'unitless.dxf',qty:1}];
  settings.measurementSystem = 'imperial';
  await service.buildPlacementPayload();
  close(state.files[0].shapes[0].bbox.w,76.2);
  assert.equal(state.files[0].dxfUnits.fallbackSystem,'imperial');
  settings.measurementSystem = 'metric';
  await service.buildPlacementPayload();
  close(state.files[0].shapes[0].bbox.w,76.2,'display changes do not resize a unitless part');
  state.files = JSON.parse(JSON.stringify(state.files));
  state.files[0]._shapeCacheVersion = 0;
  await service.buildPlacementPayload();
  close(state.files[0].shapes[0].bbox.w,76.2);

  const previewService = sandbox.NestDxfPreviewService.createDxfPreviewService();
  state.files[0]._shapeCacheVersion = 0;
  const preview = await previewService.preparePreviewData({state,fileId:'unitless',filename:'unitless.dxf'});
  close(preview.data.shapes[0].bbox.w,76.2,'preview reparse preserves imported scale');
  // A fresh unitless import now follows metric settings.
  state.files = [{id:'fresh',path:'unitless.dxf',name:'unitless.dxf',qty:1}];
  await service.buildPlacementPayload();
  close(state.files[0].shapes[0].bbox.w,3);
  // Legacy overrides must not supersede declared units after migration.
  state.files = [{...declaredFile,importUnits:'mm',_importUnits:'mm',_shapeCacheVersion:13}];
  payload = await service.buildPlacementPayload();
  close(state.files[0].shapes[0].bbox.w,76.2);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'dxf-unit-roundtrip-'));
  try {
    let exportDxf;
    const sourcePath = path.join(root,'main/ipc/export-dxf.js'), mod = {exports:{}};
    vm.runInNewContext(fs.readFileSync(sourcePath,'utf8'),{
      module:mod,process,console,__dirname:path.dirname(sourcePath),require(name){
        if(name==='electron')return {ipcMain:{handle(key,fn){if(key==='export-sheets-dxf')exportDxf=fn;}}};
        if(name==='../utils/security-scoped-bookmarks')return {withSecurityScopedAccess:(_,fn)=>fn()};
        return createRequire(sourcePath)(name);
      },
    });
    mod.exports.registerExportDxfIpc();
    const inputPath=path.join(dir,'input.json'),jsonPath=path.join(dir,'sheet.json');
    fs.writeFileSync(inputPath,JSON.stringify(payload));
    fs.writeFileSync(jsonPath,JSON.stringify({solution:{layout:{placed_items:[{item_id:0,
      transformation:{rotation:0,translation:[0,0]}}]}}}));
    const metadata = {...state.lastPlacementExportItems[0],entities:[...state.lastPlacementExportItems[0].entities,...scaled.entities]};
    const result = await exportDxf(null,{outputDir:dir,inputPath,includeSheetOutline:false,
      exportItems:{0:metadata},joinConnectedLinework:false,removeSharedEdges:false,
      strips:[{index:1,json_path:jsonPath,sheet_width:100,strip_height:100}]});
    assert.equal(result.success,true,result.error);
    const exported=new DxfParser().parseSync(fs.readFileSync(path.join(dir,'01_sheet_100x100.dxf'),'utf8'));
    assert.equal(exported.header.$ACADVER,'AC1015');
    assert.equal(exported.header.$INSUNITS,4);
    close(Math.max(...exported.entities.filter(e=>/POLYLINE/.test(e.type)).flatMap(e=>e.vertices.map(p=>p.x))),76.2);
    close(exported.entities.find(e=>e.type==='LINE').vertices[0].x,.123456789*25.4);
    close(exported.entities.find(e=>e.type==='ARC').radius,.3*25.4);
    close(exported.entities.find(e=>e.type==='ELLIPSE').majorAxisEndPoint.x,.5*25.4);
    close(exported.entities.find(e=>e.type==='SPLINE').controlPoints[1].x,.123456789*25.4);
    assert.deepEqual(units.normalizeEntities(exported.entities,exported.header,'imperial').entities,exported.entities,
      'reimporting millimeter output does not scale a second time');

    // dxf-parser drops the layer's group 420 and reports a separate entity override.
    const colored = raw.replace('2\nENTITIES', '2\nTABLES\n0\nTABLE\n2\nLAYER\n70\n1\n0\nLAYER\n2\nCUT\n70\n0\n62\n3\n420\n1193046\n0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES')
      .replace('CIRCLE\n8\nCUT', 'CIRCLE\n5\nAA\n8\nCUT\n62\n1\n420\n43981');
    for (const measurementSystem of ['metric','imperial']) {
      settings.measurementSystem = measurementSystem;
      // Some producers omit handles, leaving only the parser's resolved RGB.
      const drawing = measurementSystem === 'metric' ? colored : colored.replace('5\nAA\n', '');
      const { shapes, layers } = parse(new DxfParser().parseSync(drawing),drawing,settings);
      state.files = [{...declaredFile,shapes,layers,_shapeCacheVersion:sandbox.NestConstants.DXF_SHAPE_CACHE_VERSION}];
      fs.writeFileSync(inputPath,JSON.stringify(await service.buildPlacementPayload()));
      const result = await exportDxf(null,{outputDir:dir,inputPath,exportFormat:'svg',
        exportItems:state.lastPlacementExportItems,
        strips:[{index:1,json_path:jsonPath,sheet_width:304.8,strip_height:152.4,sheet_margin:6.35}]});
      assert.equal(result.success,true,result.error);
      const svg = fs.readFileSync(path.join(dir,'01_sheet_153x305.svg'),'utf8');
      assert.match(svg,/width="304.8mm" height="152.4mm" viewBox="0 0 304.8 152.4"/);
      assert.match(svg,/<path d="M6.350,146.050 L82.550,146.050 [^"]+" stroke="#123456"/);
      assert.match(svg,/<circle cx="44.450" cy="107.950" r="6.350" stroke="#00abcd"/i);
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  await checkBatchLayers();
  console.log('DXF units: declared-unit priority, metric/imperial/auto fallback, stable imported size, curves, precision, cache refresh and millimeter export round trip passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
