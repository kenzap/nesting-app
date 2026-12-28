'use strict';

// Drives the Layers tool in the real app, with the real export worker, on a
// sheet with two copies of a part.
//   electron scripts/test-cam-layers-ui.js [folder for screenshots]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');
const model = require('../shared/profiles/machines');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kenzap-layers-ui-'));
const shots = process.argv[2] && path.resolve(process.argv[2]);
const finish = error => {
  if (error) console.error(error);
  fs.rmSync(dir, { recursive: true, force: true });
  app.exit(error ? 1 : 0);
};
process.on('unhandledRejection', finish);
setTimeout(() => finish(new Error('Timed out')), 50000);
app.setPath('userData', dir);
const write = (name, data) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
write('settings.json', { onboardingCompleted: true, measurementSystem: 'metric', language: 'en' });

const machine = Object.assign(model.newMachine('m', 'Bodor'), { cutSpeed: 6000, materialIds: ['steel'], controller: 'weihong' });
const layer = (id, name, operation, color, rule, more = {}) => ({ ...model.syncFields('layer', { id, name, machineId: 'm', operation, color, rule }, machine), ...more });
const empty = { ...model.emptyLibrary(), materials: [model.syncFields('material', { id: 'steel', name: 'Steel', thicknessMm: 2 })] };
const library = { ...empty, selectedMachineId: 'm', machines: [machine],
  layers: [layer('film', 'Film removal', 'film', '#16b8a3', 'every', { enabled: 'no' }), layer('pre', 'Pre-cut', 'cut', '#e0762f', 'holes', { maxSize: 5 }),
    layer('mark', 'Mark', 'mark', '#b05cd6', 'auto'), layer('cut', 'Cut', 'cut', '#4285f4', 'auto')],
  recipes: [{ materialId: 'steel', layerId: 'pre', parameters: { speed: 600 } }] };
model.validate(library);
write('profiles.json', library);

const polygon = [[0, 0], [60, 0], [60, 40], [0, 40]];
const line = (x1, y1, x2, y2, layerName = 'CUT') => ({ type: 'LINE', layer: layerName, start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, vertices: [{ x: x1, y: y1 }, { x: x2, y: y2 }] });
const circle = (x, y, radius) => ({ type: 'CIRCLE', layer: 'CUT', center: { x, y }, radius });
const entities = [line(0, 0, 60, 0), line(60, 0, 60, 40), line(60, 40, 0, 40), line(0, 40, 0, 0), circle(8, 8, 2), circle(40, 20, 10), line(20, 0, 20, 40, 'BEND')];
const exportItems = { 0: { polygon, entities, source_name: 'A.dxf', source_file_id: 'a', source_shape_id: 's', holes: [], layers: [{ name: 'CUT', color: '#202020' }] } };
const placements = [[5, 5], [80, 5]].map(translation => ({ item_id: 0, transformation: { rotation: 0, translation } }));
const items = [{ id: 0, demand: 2, dxf: 'A.dxf', shape: { type: 'simple_polygon', data: polygon } }];
write('input.json', { items, settings: { engravingLayer: 'off', sheetMargin: 0 } });
write('sheet.json', { solution: { layout: { placed_items: placements } } });
const json = path.join(dir, 'sheet.json');
const result = { name: 'job', total_shared_edge_length_mm: 0, strips: [{ index: 1, json_path: json, sheet_width_mode: 'fixed', sheet_width: 160,
  strip_width: 160, strip_height: 60, sheet_margin: 0, item_count: 2, density: 0.5, shared_edge_length_mm: 0, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 60"><rect width="160" height="60"/></svg>' }] };

app.getLocaleCountryCode = () => 'US'; // numbers with a dot, on any computer
require('../main');

app.whenReady().then(async () => {
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await new Promise(resolve => setTimeout(resolve, 50));
  win.webContents.setBackgroundThrottling(false); // hidden: timers would lag
  ipcMain.removeHandler('load-placement-editor');
  ipcMain.handle('load-placement-editor', () => ({ success: true, items: { 0: items[0] }, strips: [{ json_path: json, placements }] }));
  const problems = [];
  win.webContents.on('console-message', event => { if (['error', 'warning'].includes(event.level)) problems.push(event.message); });
  if (win.webContents.isLoading()) await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  const helpers = `
    const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)];
    const wait = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
    const until = async test => { for (let i = 0; i < 120; i++) { if (test()) return true; await wait(40); } throw new Error('Never happened: ' + test); };
    const lineAt = key => $('.cam-line[data-line="' + key + '"]');
    const hit = (key, shiftKey = false) => lineAt(key).querySelector('.cam-line-hit').dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, shiftKey, clientX: 500, clientY: 300 }));
    const colors = key => [...lineAt(key).querySelectorAll('.cam-line-under, .cam-line-main')].filter((n, i, list) => list.findIndex(m => m.className.baseVal === n.className.baseVal && m.dataset.layer === n.dataset.layer) === i).map(n => n.dataset.layer || '');
    const chips = () => all('.cam-chip').map(n => n.textContent);
    const option = name => all('#camLineMenu button').find(n => n.textContent.includes(name));
    const checks = () => all('#camLineMenu [role="menuitemcheckbox"]').map(n => n.ariaChecked);
    const settled = async () => { await wait(700); await until(() => $('.cam-line') && !$('#layoutEditMessage').textContent); };
    const cam = () => state.nestResult.strips[0].cam || null;
    const press = (key, more = {}) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));`;
  const run = body => win.webContents.executeJavaScript(`(async () => { ${helpers} ${body} })()`)
    .catch(error => { throw new Error(`${error.message}\nin: ${body}\n${problems.join('\n')}`); });
  const shot = async name => {
    if (!shots) return;
    await new Promise(resolve => setTimeout(resolve, 400));
    fs.writeFileSync(path.join(shots, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };

  await run(`await until(() => window.layoutEditorApi && materialLibrary.machineInUse());
    Object.assign(state, { status: 'done', nestRunId: 'test', activeStripIndex: 0, nestRunPartSpacing: 0, nestInputPath: ${JSON.stringify(path.join(dir, 'input.json'))},
      lastPlacementExportItems: ${JSON.stringify(exportItems)}, sheets: [{ id: 1, width: 160, height: 60, widthMode: 'fixed', material: 'Steel, 2 mm', materialId: 'steel' }], nestResult: ${JSON.stringify(result)} });
    canvasViewApi.showNestResult(0); layoutEditorApi.sync(); $('#editLayout').click(); await until(() => layoutEditorApi.isActive());
    press('y'); await until(() => $('.cam-line'));`);

  // Rules decide; a layer that is off has no chip.
  // An unknown name is cut like the rest until it is linked, once for good.
  assert.deepEqual(await run(`await settled(); return [chips(), colors('0:6')]`), [['Pre-cut2', 'Mark0', 'Cut6', 'BEND2'], ['cut']]);
  assert.deepEqual(await run(`const chip = () => $('.cam-chip.is-unknown'); chip().click(); return [$('#camLineMenu strong').textContent, all('#camLineMenu .cam-option').map(n => n.textContent), all('.cam-line.is-lit').length, chip().ariaExpanded]`),
    ['Choose the layer for BEND', ['Mark', 'Cut'], 2, 'true']);
  await shot('link');
  assert.deepEqual(await run(`$('.cam-chip.is-unknown').click(); const shut = !$('#camLineMenu') && !$('.cam-line.is-lit'); $('.cam-chip.is-unknown').click(); press('Escape');
    const again = !$('#camLineMenu') && !$('.cam-line.is-lit') && layoutEditorApi.isActive(); $('.cam-chip.is-unknown').click(); option('Mark').click(); await until(() => chips().join() === 'Pre-cut2,Mark2,Cut4');
    return [shut, again, $('#canvasHint').textContent, (await electronAPI.loadMachineProfiles()).library.layers.map(l => l.sourceLayer)]`),
    [true, true, 'BEND now goes to Mark', ['', '', 'BEND', '']]);
  assert.deepEqual(await run(`await settled(); return chips()`), ['Pre-cut2', 'Mark2', 'Cut4']);
  assert.deepEqual(await run(`return ['0:0', '0:4', '0:5', '0:6'].map(colors)`), [['cut'], ['pre'], ['cut'], ['mark']]);
  await shot('layers');

  // A name isolates its lines, and Escape brings the others back.
  assert.deepEqual(await run(`$('.cam-chip').click(); const lit = all('.cam-line.is-lit').map(n => n.dataset.line).sort(); press('Escape');
    return [lit, all('.cam-line.is-lit').length, layoutEditorApi.isActive()]`), [['0:4', '1:4'], 0, true]);

  // Choosing by hand reaches the same line of the other copy, at once.
  assert.deepEqual(await run(`hit('0:5'); return [$('#camLineMenu strong').textContent, $('#camLineMenu small').textContent, checks(), all('.cam-line.is-selected').length]`),
    ['Hole · Ø 20 mm', 'DXF layer CUT · Automatic: Cut', ['false', 'false', 'true', 'true'], 2]);
  await shot('line');
  assert.deepEqual(await run(`option('Pre-cut').click(); return [colors('0:5'), colors('1:5'), checks(), $('#camLineMenu small').textContent, !!option('Back to automatic')]`),
    [['pre', 'cut'], ['pre', 'cut'], ['true', 'false', 'true', 'true'], 'DXF layer CUT · Set by hand', true]);
  assert.deepEqual(await run(`await settled(); return [colors('1:5'), checks(), cam().lineLayers, chips()]`),
    [['pre', 'cut'], ['true', 'false', 'true', 'true'], { parts: { '["a","s"]': { 5: ['pre', 'cut'] } } }, ['Pre-cut4', 'Mark2', 'Cut4']]);
  await shot('both');

  // One copy only, "Don't cut", and back to automatic for that copy.
  assert.deepEqual(await run(`option('Same line').click(); option('Don’t cut').click(); await settled(); const both = [colors('0:5'), colors('1:5'), lineAt('0:5').classList.contains('is-skipped'), chips().at(-1)];
    option('Back to automatic').click(); await settled(); return [...both, colors('0:5'), colors('1:5'), cam().lineLayers.copies]`),
    [[''], ['pre', 'cut'], true, 'Not cut1', ['cut'], ['pre', 'cut'], { 0: { 5: null } }]);
  // Several lines with Shift.
  assert.deepEqual(await run(`press('Escape'); const closed = !$('#camLineMenu') && layoutEditorApi.isActive(); hit('0:4'); hit('0:6', true); return [closed, $('#camLineMenu strong').textContent, checks().slice(0, 3)]`),
    [true, 'Lines: 2', ['mixed', 'mixed', 'false']]);
  // Undo, and Reset for everything.
  assert.deepEqual(await run(`press('Escape'); press('z', { ctrlKey: true }); press('z', { metaKey: true }); await settled(); const undone = colors('0:5');
    all('.cam-link').find(n => n.textContent === 'Reset').click(); await settled(); return [undone.length, cam(), chips(), all('.cam-link').length]`), [2, null, ['Pre-cut2', 'Mark2', 'Cut4'], 1]);

  // The order plays through and gives the lines back.
  assert.equal(await run(`$('.cam-order-play').click(); await wait(30); const said = $('#layoutEditMessage').textContent; if (!$('.cam-lines.is-playing')) throw new Error('Not playing');
    await until(() => !$('.cam-lines.is-playing')); return said`), 'Pre-cut · Lines: 2');
  assert.equal(await run(`return $('#layoutEditMessage').textContent`), '');

  // "Edit layers" opens the machine; what changes there shows here.
  assert.deepEqual(await run(`$('.cam-link.is-main').click(); await until(() => $('.profile-layer')); $('.profile-switch').click(); $('#applySettings').click();
    await until(() => chips()[0].startsWith('Film')); await settled(); return [chips(), colors('0:0'), colors('0:6')]`), [['Film removal6', 'Pre-cut2', 'Mark2', 'Cut4'], ['film', 'cut'], ['mark']]);
  await shot('film');
  // Its layer for marks tells engraving by name; without one the place in the drawing does.
  const askedForLayer = () => run(`await settingsModalApi.open(); await wait(100); const shown = !$('#engravingSettings').hidden; $('#cancelSettings').click(); return shown`);
  assert.equal(await askedForLayer(), false);
  // The export names its layers and tells the time per layer.
  assert.deepEqual(await run(`press('Escape'); await until(() => !layoutEditorApi.isActive()); exportServiceApi.syncExportButton(); $('#openExport').click(); await until(() => /s$/.test($('#exportSummaryTime').textContent));
    const title = $('#exportSummaryTimeItem').title.split('\\n'); return [title.length, title[1].split(':')[0], title[2].split(':')[0]]`), [3, 'Pre-cut', 'Cut']);
  await shot('export');
  await run(`$('#exportClose').click(); await electronAPI.saveMachineProfiles({ ...${JSON.stringify(empty)}, revision: 2 }).then(r => { if (!r.success) throw new Error('Not saved'); });
    await materialLibrary.load(); machinePickerApi.render(); $('#editLayout').click(); await until(() => layoutEditorApi.isActive()); press('y'); await wait(200);`);
  assert.deepEqual(await run(`return [$('.cam-panel-note').textContent, all('.cam-line').length]`), ['Add a machine to set up its layers.', 0]);
  await shot('no-machine');
  assert.equal(await askedForLayer(), true);
  assert.deepEqual(problems.filter(text => !/Security Warning|Electron/.test(text)), []);
  console.log('Layers tool: rules, choices by hand, order, Settings link and times passed.');
  finish();
});
