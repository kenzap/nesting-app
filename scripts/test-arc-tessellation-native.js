'use strict';

// Parse the original curve, nest its collision contour and measure the actual
// DXF circles. Measuring only the solver polygons cannot detect this regression.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const DxfParser = require('dxf-parser');
const { processSheets } = require('../main/ipc/export-dxf');
const root = path.resolve(__dirname, '..');
const platform = { darwin: 'macos', win32: 'windows' }[process.platform] || process.platform;
const binary = process.argv[2] || path.join(root, 'native', platform, 'bin', process.platform === 'win32' ? 'packing.exe' : 'packing');

const sandbox = { console, URL, Blob, setTimeout, clearTimeout, addEventListener() {} };
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const file of [
  'node_modules/@flatten-js/core/dist/main.umd.js', 'node_modules/jsts/dist/jsts.min.js',
  'renderer/vendor/concaveman.js', 'node_modules/rbush/rbush.min.js',
  'shared/constants.js', 'shared/settings.js', 'shared/units.js', 'shared/dxf-units.js', 'shared/engraving-layout.js', 'renderer/helpers.js',
  'renderer/utils/dxf-color.js', 'renderer/utils/dxf-geometry.js', 'renderer/utils/dxf-svg.js',
  'renderer/utils/dxf-preview-state.js', 'renderer/services/dxf-layer-service.js',
  'renderer/services/dxf-export-metadata-service.js', 'renderer/services/dxf-flatten-service.js',
  'renderer/services/dxf-shape-detection-service.js', 'renderer/utils/contour-helpers.js',
  'renderer/services/contour-detection-jsts-service.js', 'renderer/services/contour-detection-service.js',
  'renderer/services/dxf-shape-structure-service.js', 'renderer/services/dxf-cutout-eligibility-service.js',
  'shared/part-mirroring.js', 'shared/kerf.js', 'renderer/services/dxf-preview-service.js', 'renderer/services/dxf-service.js',
]) {
  vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox, { filename: file });
  sandbox.Flatten = sandbox['@flatten-js/core'];
}

async function check(width, height) {
  const raw = '0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n8\nCUT\n10\n0\n20\n0\n40\n100\n0\nENDSEC\n0\nEOF\n';
  const settings = { multiSketchDetection:true, sketchContourMethod:'arrangement', measurementSystem:'metric',
    rotationStep:'none', engravingLayer:'off', sheetMargin:0, partSpacing:0, exactFitAssist:true };
  sandbox.parseDXFToShapes = sandbox.NestDxfPreviewService.parseDXFToShapes;
  sandbox.electronAPI = { parseDXF: async () => ({success:true, data:new DxfParser().parseSync(raw), raw}) };
  const state = { files:[{id:'a', path:'circle.dxf', name:'circle.dxf', qty:2}], sheets:[{width,height}] };
  const service = sandbox.NestDxfService.createDxfService({state, getCurrentNestingSettings:()=>settings});
  const payload = await service.buildPlacementPayload();
  assert.equal(payload.items[0].demand, 2);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'circle-contact-'));
  try {
    const inputPath = path.join(cwd, 'circles.json');
    fs.writeFileSync(inputPath, JSON.stringify({...payload, name:'circles'}));
    execFileSync(binary, ['--input', inputPath, '--global-time', '1', '--workers', '1', '--rng-seed', '42',
      '--min-item-separation', '0', '--strip-margin', '0', '--align-bottom-left', '--max-strip-length', String(width),
      '--exact-fit-assist'], {cwd, timeout:30000, windowsHide:true, stdio:'pipe'});
    const outputDir = path.join(cwd, 'dxf');
    const json_path = path.join(cwd, 'output', 'final_circles', 'strip_01.json');
    const result = processSheets({inputPath, outputDir, exportItems:state.lastPlacementExportItems,
      strips:[{index:1, json_path, sheet_width:width, strip_height:height, sheet_margin:0}]}, false);
    assert.ok(result.success, result.error);
    const file = fs.readdirSync(outputDir).find(name => name.endsWith('.dxf'));
    const circles = new DxfParser().parseSync(fs.readFileSync(path.join(outputDir, file),'utf8'))
      .entities.filter(e => e.type === 'CIRCLE');
    assert.deepEqual(circles.map(c=>c.radius), [100,100]);
    const [a,b] = circles.map(c=>c.center);
    const gap = Math.hypot(a.x-b.x, a.y-b.y) - 200;
    assert.ok(gap >= -1e-7, `exported circles overlap by ${-gap} mm`);
    for (const {x,y} of [a,b]) {
      assert.ok(x >= 100 - 1e-7 && y >= 100 - 1e-7 && x <= width-100+1e-7 && y <= height-100+1e-7);
    }
    console.log(`${width} × ${height} mm: exported circle clearance ${gap.toFixed(5)} mm`);
  } finally {
    fs.rmSync(cwd, {recursive:true, force:true});
  }
}

(async () => {
  for (const [w,h] of [[200.1,400.1], [201,401], [210,410]]) await check(w,h);
})().catch(error => { console.error(error); process.exitCode = 1; });
