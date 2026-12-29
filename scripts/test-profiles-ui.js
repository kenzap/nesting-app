'use strict';

// Drives the real app (main process, preload and page) on an empty profile:
// Settings → Machines and Materials, and the material choice on sheets.
//   electron scripts/test-profiles-ui.js [folder for screenshots]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kenzap-profiles-ui-'));
const shots = process.argv[2] && path.resolve(process.argv[2]);
const finish = error => {
  if (error) console.error(error);
  fs.rmSync(dir, { recursive: true, force: true });
  app.exit(error ? 1 : 0);
};
process.on('unhandledRejection', finish);
setTimeout(() => finish(new Error('Timed out')), 50000);

app.setPath('userData', dir);
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ onboardingCompleted: true, measurementSystem: 'metric', language: 'en', cutSpeed: 1234 }));
// Saved by the version that kept materials per machine.
const equipment = { controller: 'generic', widthMm: null, heightMm: null, powerW: 1000, manufacturer: '', model: '', version: '', origin: '', format: '', rate: null };
fs.writeFileSync(path.join(dir, 'profiles.json'), JSON.stringify({
  schemaVersion: 2, revision: 3, selectedMachineId: 'm1',
  machines: [{ ...equipment, id: 'm1', name: 'Bodor', type: 'fiber', controller: 'weihong', cuttingHead: '' },
    { ...equipment, id: 'm2', name: 'Small', type: 'diode', airAssist: '' }],
  materials: [{ id: 'steel', name: 'Steel', machineId: 'm1', thicknessMm: 2, grade: 'S235', category: 'metal', partSpacing: 0, sheetMargin: 0, grain: '' }],
  layers: [{ id: 'cut', name: 'Layer 1', machineId: 'm1', operation: 'cut', color: '#4285f4', enabled: 'yes', priority: null, index: null, dxfLayer: '', compensation: '' }],
  recipes: [{ materialId: 'steel', layerId: 'cut', parameters: { speed: 6000 } }],
}));
const library = () => JSON.parse(fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8'));

app.getLocaleCountryCode = () => 'US'; // numbers with a dot, on any computer
require('../main');

// The tables of an NCE file, as the reader returns them. No customer drawings here.
function presetSource() {
  const blocks = [];
  for (const count of [8, 16]) {
    blocks.push(Buffer.from([count, 0, 0, 0]));
    for (let i = 0; i < count; i++) {
      const [speed, power] = [[6000, 50], [14000, 23]][i % 8] || [1000, 100];
      const text = Buffer.from(`Index=${i};Name="Layer${i % 8 + 1}";Feedrate=${speed};CutPower=${power};CutFrequency=4000;CutDutyCycle=35;CutFocusPos=-1.8;Remarks="${['2mm cut', '2mm mark'][i % 8] || ''}";`);
      blocks.push(Buffer.from([255, text.length & 255, text.length >> 8]), text);
    }
  }
  const data = Buffer.concat(blocks);
  return { id: require('node:crypto').createHash('sha256').update(data).digest('hex'), name: 'Steel 2mm.nce', variant: 'naiky-8-16', readerVersion: 1, data: data.toString('base64') };
}

app.whenReady().then(async () => {
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await new Promise(resolve => setTimeout(resolve, 50));
  // The window is on screen while this runs: a real click there would change the page.
  win.setIgnoreMouseEvents(true);
  const problems = [];
  win.webContents.on('console-message', event => { if (event.level === 'error') problems.push(event.message); });
  if (win.webContents.isLoading()) await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  const helpers = `
    const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)];
    const page = () => $('.settings-page:not([hidden])');
    const button = (text, root = page()) => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === text);
    const field = name => page().querySelector('[data-profile-field="' + name + '"]');
    const type = (node, value) => { node.value = value; node.dispatchEvent(new Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); };
    const layers = () => all('.profile-layer').map(r => [...r.children].slice(1, 3).map(c => c.textContent).join('|') + (r.classList.contains('is-off') ? '|off' : ''));
    const openLayer = (n = 0) => all('.profile-layer-name')[n].click();
    const back = () => page().querySelector('.profile-back').click();
    const sub = name => $('[data-open="' + name + '"]').click();
    const machine = (n = 0, name = 'layers') => { nav('machine'); all('#machinesView .profile-machine')[n].click(); if (name) sub(name); };
    // A preset's lines, one for each layer, and the presets of a machine.
    const lines = () => all('#machinesView .profile-open').map(r => [...r.querySelectorAll('.setting-label bdi, .profile-summary')].map(c => c.textContent).join('|') || r.textContent);
    const list = () => all('#machinesView .profile-open').map(r => r.querySelector('.setting-label').textContent + '|' + r.querySelector('.profile-summary').textContent);
    const openLine = (n = 0) => all('#machinesView .profile-open')[n].click();
    const heading = () => $('#machinesView h2').textContent;
    const remove = name => { page().querySelector('.profile-head [data-menu]').click(); button(name, $('.profile-menu')).click(); };
    const addLayer = name => { $('[data-menu="layers"]').click(); button(name, $('.profile-menu')).click(); };
    const rows = () => all('#materialsView .profile-machine').map(r => r.querySelector('strong').textContent + '|' + (r.querySelector('small')?.textContent || ''));
    const openMaterial = (n = 0) => all('#materialsView .profile-machine')[n].click();
    const wait = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
    const until = async test => { for (let i = 0; i < 80; i++) { if (test()) return true; await wait(40); } throw new Error('Never happened: ' + test); };
    const nav = name => $('#settingsNav-' + name).click();
    const note = () => $('#settingsNote').textContent;
    const openSettings = async () => { $('#openSettings').click(); await until(() => $('#machinesView .profile-add')); };
    const closed = () => until(() => !$('#settingsModal').classList.contains('open'));`;
  const run = body => win.webContents.executeJavaScript(`(async () => { ${helpers} ${body} })()`)
    .catch(error => { throw new Error(`${error.message}\nin: ${body}\n${problems.join('\n')}`); });
  const shot = async name => {
    if (!shots) return;
    await new Promise(resolve => setTimeout(resolve, 350));
    fs.writeFileSync(path.join(shots, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  await run(`await until(() => $('#openSettings')); await wait(400);`);

  // The upgraded library: opening shows it and writes nothing.
  assert.deepEqual(await run(`await openSettings(); nav('machine');
    return all('#machinesView .profile-machine strong').map(n => n.textContent).concat(all('.profile-badge').length)`), ['Bodor', 'Small', 1]);
  await shot('machines');
  if (shots) { await run(`nav('general')`); await shot('general'); await run(`nav('machine')`); }
  assert.equal(library().schemaVersion, 2);
  // The layer that cut takes everything; its values are the material's preset.
  assert.deepEqual(await run(`machine(); const rules = layers(); back(); sub('presets'); const presets = list(); openLine(); return [rules, presets, heading(), lines()]`),
    [['Layer 1|Everything else'], ['Steel S235, 2 mm|6000 mm/min'], 'Steel S235, 2 mm', ['Layer 1|6000 mm/min']]);
  // It took over the values that used to be shared settings.
  assert.deepEqual(await run(`back(); back(); return ['cutSpeed', 'pierceTime', 'rate'].map(key => field('machine.' + key).value)`), ['1234', '0.5', '']);
  if (shots) {
    await run(`sub('details'); type(field('machine.widthMm'), '3200'); type(field('machine.heightMm'), '1250'); document.activeElement.blur()`);
    await shot('machine-details');
    await run(`back()`);
  }
  // Support can make a preset: the link opens the app's support page in the browser.
  const { shell } = require('electron'), openExternal = shell.openExternal, opened = [];
  shell.openExternal = async url => { opened.push(url); };
  await run(`sub('details'); $('.profile-note button').click(); await wait(150); back()`);
  shell.openExternal = openExternal;
  assert.deepEqual(opened, ['https://kenzap.com/nesting-support/?source=machine-settings#form']);
  await shot('machine');
  // Only a machine without a speed explains what is missing.
  assert.deepEqual(await run(`const hint = $('#machinesView .setting-hint'), was = hint.hidden, speed = field('machine.cutSpeed'); type(speed, ''); const empty = hint.hidden; type(speed, '1234'); return [was, empty, hint.hidden]`), [true, false, true]);

  // Empty fields show the machine's general value.
  assert.deepEqual(await run(`type(field('machine.cutSpeed'), '4000'); sub('presets'); openLine(); openLine();
    const hints = ['speed', 'pierceTime', 'power'].map(key => field('recipe.' + key).placeholder); type(field('recipe.speed'), '');
    back(); const line = lines()[0], tip = !!$('#machinesView .profile-open[title]'); back(); return [hints, line, tip, list()]`),
    [['4000', '0.5', ''], 'Layer 1|4000 mm/min', true, ['Steel S235, 2 mm|Not set']]);
  assert.deepEqual(await run(`openLine(); openLine(); const seen = heading(); type(field('recipe.speed'), '7000'); type(field('recipe.power'), '80'); back(); const line = lines()[0]; back(); return [seen, line, list()[0]]`),
    ['Layer 1', 'Layer 1|7000 mm/min · 80%', 'Steel S235, 2 mm|7000 mm/min · 80%']);
  // One kerf per material, above the layers; the note follows who corrects it.
  assert.deepEqual(await run(`openLine(); const says = () => $('#machinesView .setting-hint').textContent, off = [says(), !!field('preset.kerf')]; field('preset.kerfOverride').click();
    const before = says(), kerf = field('preset.kerf'); off.push(kerf.value, document.activeElement === kerf); type(kerf, '-1');
    $('#applySettings').click(); await wait(); const issue = [$('#settingsError').textContent, heading(), field('preset.kerf').getAttribute('aria-invalid')];
    type(field('preset.kerf'), '0.15'); back(); back(); sub('details'); type(field('machine.kerfBy'), 'software'); back(); sub('presets'); openLine();
    const after = $('#machinesView .setting-hint').textContent, kept = field('preset.kerf').value;
    back(); back(); sub('details'); type(field('machine.kerfBy'), 'kenzap'); back(); sub('presets'); return [off, before, issue, after, kept]`),
  [['Uses 0 mm from Nesting.', false, '0', true], 'Width of material the cut removes. Kenzap moves the cut lines by half of it, so parts and holes keep their size.',
    ['Check the highlighted value and its range.', 'Steel S235, 2 mm', 'true'],
    'Width of material the cut removes. Kenzap leaves room for it, and the machine software moves the cut lines.', '0.15']);
  if (shots) { await run(`openLine()`); await shot('kerf'); await run(`back(); back(); sub('details')`); await shot('kerf-machine'); await run(`back(); sub('presets')`); }
  await run(`document.activeElement.blur()`);
  await shot('presets-typed');
  await run(`openLine(); openLine(); document.activeElement.blur()`);
  await shot('values');
  // A layer's own page has rules only.
  assert.deepEqual(await run(`machine(); openLayer(); document.activeElement.blur(); return [field('layer.dxfLayer').placeholder, !!field('layer.maxSize'), !!field('recipe.speed')]`), ['As in the drawing', false, false]);
  await shot('row');

  // A preset for a new material puts it in the shared list too, and opens it.
  const presets = `machine(0, 'presets');`;
  assert.deepEqual(await run(`${presets} button('+ Add preset').click(); const empty = field('material.name'); button('Add material').click();
    await wait(); const problem = $('.profile-new .profile-error').textContent;
    type(field('material.name'), 'Steel'); type(field('material.grade'), 's235'); type(field('material.thicknessMm'), '2'); button('Add material').click(); await wait();
    const same = $('.profile-new .profile-error').textContent;
    type(field('material.thicknessMm'), '5'); button('Add material').click(); await wait(); const opened = heading(), line = lines()[0], said = note(); back();
    return [!!empty, problem === same && !!problem, opened, line, said, list()]`),
    [true, true, 'Steel s235, 5 mm', 'Layer 1|4000 mm/min', '', ['Steel S235, 2 mm|7000 mm/min · 80%', 'Steel s235, 5 mm|Not set']]);
  assert.deepEqual(await run(`nav('material'); return rows()`), ['Steel S235, 2 mm|Metal · Set up on: Bodor', 'Steel s235, 5 mm|Set up on: Bodor']);

  // Deleting a material takes its values along; Undo brings everything back.
  assert.deepEqual(await run(`openMaterial(); remove('Delete'); const left = rows().length;
    $('#settingsUndo').click(); back(); const again = rows().length; ${presets}
    return [left, again, list()[0]]`), [1, 2, 'Steel S235, 2 mm|7000 mm/min · 80%']);
  assert.deepEqual(await run(`openLine(); remove('Remove preset'); const left = list(), said = note(); $('#settingsUndo').click(); return [left, said, heading(), lines()]`),
    [['Steel s235, 5 mm|Not set'], 'Steel S235, 2 mm removed from Bodor', 'Steel S235, 2 mm', ['Layer 1|7000 mm/min · 80%']]);
  // A removed one can be picked again from Materials.
  assert.deepEqual(await run(`remove('Remove preset'); button('+ Add preset').click(); const choice = $('.profile-picker select'), names = [...choice.options].map(o => o.textContent); type(choice, choice.options[1].value);
    const made = [names, heading(), lines()]; const undo = $('#settingsUndo').hidden; remove('Remove preset'); ${presets} return [...made, undo, list().length]`), [['—', 'Steel S235, 2 mm'], 'Steel S235, 2 mm', ['Layer 1|4000 mm/min'], true, 1]);
  await run(`button('+ Add preset').click(); const choice = $('.profile-picker select'); type(choice, 'steel'); openLine(); type(field('recipe.speed'), '7000'); type(field('recipe.power'), '80');`);
  await run(`nav('material')`);
  await shot('materials');
  await run(`openMaterial(); document.activeElement.blur()`);
  await shot('material');
  // A copy asks for its thickness, a new one for its name. The title follows.
  assert.deepEqual(await run(`const title = () => $('#materialsView h2').textContent; remove('Duplicate'); const made = [title(), field('material.name').value, document.activeElement === field('material.thicknessMm')];
    type(field('material.thicknessMm'), '3'); made.push(title()); back(); made.push(rows()[1]); openMaterial(1); remove('Delete'); made.push(rows().length);
    button('+ Add material').click(); made.push(document.activeElement === field('material.name')); remove('Delete'); made.push(rows().length); return made`),
    ['Steel S235', 'Steel', true, 'Steel S235, 3 mm', 'Steel S235, 3 mm|Metal', 2, true, 2]);

  // Layers: a new one says what it applies to; the list is the order they run.
  assert.deepEqual(await run(`machine(); addLayer('Film removal');
    if (document.activeElement !== field('layer.name')) throw new Error('A new layer is named first');
    const dots = all('[data-profile-field="layer.color"]'); dots[3].click(); if (dots.length !== 7) throw new Error('A color is picked from the set');
    type(field('layer.name'), 'Peel'); const hint = field('layer.dxfLayer').placeholder; back(); const color = all('.profile-layer i')[1].style.background;
    return [layers(), hint, color]`), [['Layer 1|Everything else', 'Peel|All cut lines'], 'Peel', 'rgb(176, 92, 214)']);
  if (shots) { await run(`openLayer(1); $('.profile-lines').open = true; document.activeElement.blur()`); await shot('options'); await run(`back(); openLayer(0); $('.profile-lines').open = true; $('.is-colors').scrollIntoView({ block: 'center' }); document.activeElement.blur()`); await shot('colors'); await run(`back()`); }
  assert.deepEqual(await run(`const key = (n, name) => all('.profile-grip')[n].dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    key(1, 'ArrowUp'); const up = layers().map(t => t.split('|')[0]), at = all('.profile-grip').indexOf(document.activeElement); key(0, 'ArrowUp'); return [up, at, layers().length]`), [['Peel', 'Layer 1'], 0, 2]);
  // Dragging: onto the lower half of the last row.
  assert.deepEqual(await run(`const drag = (from, to, half) => { const list = all('.profile-layer'), dataTransfer = new DataTransfer(), box = list[to].getBoundingClientRect(), clientY = box.top + box.height * half;
      list[from].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer })); list[to].dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer, clientY }));
      list[to].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientY })); return layers().map(t => t.split('|')[0]); };
    return [drag(0, 1, .9), drag(1, 0, .1), drag(0, 1, .1)]`), [['Layer 1', 'Peel'], ['Peel', 'Layer 1'], ['Peel', 'Layer 1']]);
  assert.deepEqual(await run(`const look = () => { back(); const text = layers()[2]; openLayer(2); return text; };
    addLayer('Cut'); const added = look(); type(field('layer.rule'), 'holes'); type(field('layer.maxSize'), '8'); const holes = look();
    type(field('layer.rule'), 'auto'); type(field('layer.name'), 'BEND'); const title = $('#machinesView h2').textContent, named = look(); type(field('layer.sourceLayer'), 'INNER, Fold'); const linked = look();
    const main = [...$('#machinesView .settings-card').children].flatMap(n => (n.matches('details') ? [] : [...n.querySelectorAll('[data-profile-field]')]));
    return [added, holes, title, named, linked, [...new Set(main.map(n => n.dataset.profileField))]]`),
    ['Cut|DXF layer Cut', 'Cut|Holes up to 8 mm', 'BEND', 'BEND|DXF layer BEND', 'BEND|DXF layer BEND, INNER, Fold',
      ['layer.name', 'layer.operation', 'layer.color']]);
  assert.deepEqual(await run(`const fieldColors = field('layer.sourceColors'), green = all('.profile-aci')[2];
    type(fieldColors, '#12AB34'); green.click(); const picked = [fieldColors.value, green.getAttribute('aria-pressed')];
    green.click(); const off = fieldColors.value; type(fieldColors, ''); type(field('layer.rule'), 'hand');
    const hidden = !field('layer.sourceColors'); type(field('layer.rule'), 'auto'); back(); return [...picked, off, hidden]`),
    ['#12AB34, 3', 'true', '#12AB34', true]);
  // The first automatic layer of its type takes the rest, also after a move.
  assert.deepEqual(await run(`const grips = () => all('.profile-grip'); grips()[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })); const moved = layers().map(l => l.split('|').slice(0, 2).join());
    grips()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); return moved`), ['Peel,All cut lines', 'BEND,Everything else', 'Layer 1,DXF layer Layer 1']);
  await shot('layer-list');
  assert.deepEqual(await run(`openLayer(2); remove('Delete layer'); const left = layers().length; all('.profile-switch')[1].click(); const off = [layers()[1], !!$('.profile-warning')]; all('.profile-switch')[1].click(); return [left, off, !!$('.profile-warning')]`),
    [2, ['Layer 1|DXF layer Layer 1|off', true], false]);
  // A type without them drops them.
  assert.deepEqual(await run(`back(); sub('details'); type(field('machine.type'), 'co2'); const said = note(); back(); const names = $('[data-open="layers"] .profile-summary').textContent;
    sub('presets'); openLine(all('#machinesView .profile-open').length - 1); openLine(); const gas = field('recipe.gas'), speed = field('recipe.speed').value; $('#settingsUndo').click();
    const type_ = field('machine.type').value; back(); const kept = $('[data-open="layers"] .profile-summary').textContent;
    return [said.includes('Peel'), names, gas, speed, kept, type_]`), [true, 'Layer 1', null, '7000', 'Peel, Layer 1', 'fiber']);

  // A preset: one file sets up a material, its cut layer and a new mark layer.
  const { ipcMain } = require('electron');
  ipcMain.removeHandler('import-nce-preset');
  ipcMain.handle('import-nce-preset', async () => ({ source: presetSource() }));
  assert.deepEqual(await run(`sub('presets'); sub('steel'); $('[data-import="steel"]').click(); await until(() => !$('[data-import]')); return [heading(), note(), lines()]`),
    ['Steel S235, 2 mm', 'Steel 2mm.nce set up Mark, Layer 1', ['8', 'Mark|2 · Layer2 · 2mm mark|14000 mm/min · 23%', 'Peel|Not set', 'Layer 1|1 · Layer1 · 2mm cut|6000 mm/min · 50%']]);
  await run(`document.activeElement.blur()`);
  await shot('preset');
  // All parameters: plain rows on the page's own scroll, with a filter and a comparison.
  const parameters = `all('.nce-values .setting-row').map(r => [...r.children].map(c => c.textContent).join('|') + (r.classList.contains('is-different') ? '*' : ''))`;
  assert.deepEqual(await run(`sub('parameters'); document.activeElement.blur(); const shown = ${parameters}, box = $('.nce-values'); return [shown.length, shown[1], shown[2], box.scrollHeight === box.clientHeight]`), [8, 'Name|Layer1', 'Feedrate|6000', true]);
  await shot('parameters');
  assert.deepEqual(await run(`type($('[data-nce="compare"]'), 'A1'); type($('.profile-box [type="search"]'), 'cut'); return ${parameters}`),
    ['|A0|A1', 'CutPower|50|23*', 'CutFrequency|4000|4000', 'CutDutyCycle|35|35', 'CutFocusPos|-1.8|-1.8', 'Remarks|2mm cut|2mm mark*']);
  await shot('parameters-compared');
  assert.deepEqual(await run(`type($('.profile-box [type="search"]'), 'nothing'); const none = $('.nce-values').textContent; back(); return [none.includes('nothing'), heading()]`), [true, 'Steel S235, 2 mm']);
  assert.deepEqual(await run(`back(); document.activeElement.blur(); return list()`), ['Steel s235, 5 mm|Not set', 'Steel S235, 2 mm|Steel 2mm.nce']);
  await shot('presets');
  assert.deepEqual(await run(`back(); sub('layers'); const rules = layers(); document.activeElement.blur(); return rules`), ['Mark|Labels and engraving', 'Peel|All cut lines', 'Layer 1|Everything else']);
  await shot('layers-preset');
  // Its values are read-only; the layer it uses in the file can be changed.
  assert.deepEqual(await run(`back(); sub('presets'); sub('steel'); openLine(3); document.activeElement.blur(); return [field('recipe.speed'), !!field('recipe.pierceTime'), $('[data-nce]').value]`), [null, true, '0']);
  await shot('values-preset');
  assert.deepEqual(await run(`type($('[data-nce]'), '1'); back(); const other = lines()[3]; openLine(3); type($('[data-nce]'), ''); const typed = field('recipe.speed').value; back(); const none = lines()[3]; openLine(3); type($('[data-nce]'), '0'); back();
    return [other, typed, none, lines()[3]]`), ['Layer 1|2 · Layer2 · 2mm mark|14000 mm/min · 23%', '14000', 'Layer 1|14000 mm/min · 23%', 'Layer 1|1 · Layer1 · 2mm cut|6000 mm/min · 50%']);
  // Without the file its values stay, and can be typed over.
  assert.deepEqual(await run(`remove('Remove file'); const kept = [!!$('[data-import]'), lines()[2]]; openLine(2); kept.push(field('recipe.speed').value); type(field('recipe.speed'), '7000'); type(field('recipe.power'), '80');
    machine(); openLayer(0); remove('Delete layer'); back(); return [...kept, $('[data-open="layers"] .profile-summary').textContent]`), [true, 'Layer 1|6000 mm/min · 50%', '6000', 'Peel, Layer 1']);

  // The menu: Escape closes it, not Settings. A copy brings its table along.
  assert.deepEqual(await run(`$('[data-menu="machine"]').click(); const first = document.activeElement.textContent;
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const shut = !$('.profile-menu') && $('#settingsModal').classList.contains('open');
    $('[data-menu="machine"]').click(); button('Duplicate').click();
    const name = field('machine.name').value; back(); return [first, shut, name, $('[data-open="layers"] .profile-summary').textContent]`), ['Duplicate', true, 'Bodor 2', 'Peel, Layer 1']);

  // Search finds machines by name, and the materials set up on them.
  assert.deepEqual(await run(`type($('#settingsSearch'), 'bodor'); const hits = all('.profile-hit').filter(n => n.offsetParent).map(n => n.textContent.slice(0, 5));
    type($('#settingsSearch'), 'cutting speed'); const speed = all('.profile-hit').filter(n => n.offsetParent).length; type($('#settingsSearch'), ''); return [hits, speed]`), [['Bodor', 'Bodor', 'Steel', 'Steel'], 3]);

  // A bad value is shown where it is, also from another page.
  assert.deepEqual(await run(`nav('machine'); all('#machinesView .profile-machine')[2].click(); sub('details'); type(field('machine.powerW'), '-5'); nav('general');
    $('#applySettings').click(); await until(() => !$('#settingsError').hidden);
    return [document.activeElement.dataset.profileField, document.activeElement.getAttribute('aria-invalid')]`), ['machine.powerW', 'true']);
  await run(`type(field('machine.powerW'), '60'); $('#applySettings').click(); await closed();`);
  const saved = library();
  assert.equal(saved.schemaVersion, 9);
  assert.deepEqual(saved.machines.map(item => item.materialIds.length), [2, 0, 2]);
  assert.equal(saved.recipes.length, 2);
  assert.deepEqual(saved.machines.map(item => item.cutSpeed), [4000, 1234, 4000]);

  // Estimates read the saved machine at once.
  assert.deepEqual(await run(`return materialLibrary.cutRates('steel')`), { machine: 'Bodor', machineRate: null, own: true, cutSpeed: 7000, pierceTime: 0.5, passes: 1 });

  // The picker at the foot of the sidebar changes the machine in use.
  assert.deepEqual(await run(`const name = () => $('#machinePickerName').textContent; await until(() => name() === 'Bodor');
    $('#machinePicker').click(); return [...$('#machinePickerMenu').querySelectorAll('button')].map(n => n.textContent + (n.ariaChecked === 'true' ? '*' : ''))`), ['Bodor*', 'Small', 'Bodor 2', 'Manage machines']);
  await shot('machine-menu');
  assert.deepEqual(await run(`button('Small', $('#machinePickerMenu')).click(); await until(() => $('#machinePickerName').textContent === 'Small'); return materialLibrary.cutRates('steel').machine`), 'Small');
  assert.equal(library().selectedMachineId, 'm2');
  await shot('machine-picker');
  assert.deepEqual(await run(`$('#machinePicker').click(); button('Manage machines', $('#machinePickerMenu')).click(); await until(() => $('#machinesView .profile-add')); const shown = !!$('#machinesView').offsetParent;
    all('#machinesView .profile-machine')[0].click(); button('Use this machine').click(); $('#applySettings').click(); await closed(); await until(() => $('#machinePickerName').textContent === 'Bodor'); return shown`), true);

  // A sheet takes a material from the list.
  assert.deepEqual(await run(`sheetModalApi.openSheetEditor(null, { mode: 'predefined' }); await until(() => $('#sheetMaterial').options.length === 3);
    type($('#sheetMaterial'), 'steel'); $('#confirmSheet').click(); await until(() => state.stockSheets.length);
    const { material, materialId } = state.stockSheets[0]; return [material, materialId, $('#sheetList').textContent.includes('Steel')]`).then(r => r.slice(0, 2)), ['Steel S235, 2 mm', 'steel']);
  await run(`sheetModalApi.openStockSheet(state.stockSheets[0].id); await wait(200);`);
  assert.equal(await run(`return $('#sheetMaterial').value`), 'steel');
  // The kerf of the machine in use shows under the material.
  const setKerf = (machineId, width) => run(`const { library } = await electronAPI.loadMachineProfiles(); const own = library.machines.find(m => m.id === 'm1');
    const was = library.selectedMachineId; library.selectedMachineId = '${machineId}'; if (${width}) own.kerfs = { steel: ${width} }; else delete own.kerfs;
    const saved = await electronAPI.saveMachineProfiles(library); await materialLibrary.load(); materialLibrary.refresh(); return [was, saved.success]`);
  const [used, saved1] = await setKerf('m1', 0.15);
  assert.ok(saved1);
  assert.deepEqual(await run(`const hint = $('#sheetMaterial').closest('.ob-num').nextElementSibling, select = $('#sheetMaterial');
    const seen = [hint.hidden, hint.textContent]; type(select, ''); seen.push(hint.hidden); type(select, 'steel');
    return [...seen, hint.hidden, materialLibrary.kerf('steel'), jobKerf()]`),
  [false, 'Kerf 0.15 mm', true, false, { width: 0.15, by: 'kenzap' }, { width: 0.15, by: 'kenzap' }]);
  await shot('sheet-kerf');
  // The general kerf under Part spacing counts until a preset overrides it.
  await run(`await openSettings(); nav('nesting'); type($('[data-setting-key="kerf"]'), '0.2')`);
  await shot('nesting-kerf');
  assert.deepEqual(await run(`machine(${library().machines.findIndex(m => m.id === 'm1')}, 'presets'); $('[data-open="steel"]').click(); const own = () => field('preset.kerf'), on = () => field('preset.kerfOverride').checked;
    const seen = [on(), own().value]; type(own(), ''); seen.push(on(), own().placeholder); type(own(), '0'); seen.push(on()); type(own(), '');
    back(); $('[data-open="steel"]').click(); seen.push(on(), !!own(), $('#machinesView .setting-hint').textContent); return seen`),
  [true, '0.15', false, '0.2', true, false, false, 'Uses 0.2 mm from Nesting.']);
  await shot('kerf-off');
  assert.deepEqual(await run(`$('#applySettings').click(); await closed(); await until(() => jobKerf()?.width === .2); return [state.settings.kerf, jobKerf()]`), [0.2, { width: 0.2, by: 'kenzap' }]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).kerf, 0.2);
  // Inches keep the value.
  assert.deepEqual(await run(`await openSettings(); type($('[data-setting-key="measurementSystem"]'), 'imperial'); const inches = $('[data-setting-key="kerf"]').value;
    type($('[data-setting-key="measurementSystem"]'), 'metric'); const mm = $('[data-setting-key="kerf"]').value; type($('[data-setting-key="kerf"]'), '0'); $('#applySettings').click(); await closed(); return [inches, mm, jobKerf()]`),
  ['0.00787', '0.2', null]);
  assert.deepEqual(await setKerf(used, 0), ['m1', true]);
  // The choice opens from anywhere in its field, label included.
  assert.deepEqual(await run(`const box = $('#sheetMaterial').closest('.ob-num'); box.scrollIntoView({ block: 'center' }); const at = box.getBoundingClientRect();
    return [[8, 8], [40, 16], [at.width / 2, at.height / 2], [at.width - 8, at.height - 8], [at.width - 20, 40]].map(([x, y]) => document.elementFromPoint(at.x + x, at.y + y).id)`), Array(5).fill('sheetMaterial'));
  await shot('sheet');
  // The switch says what it does as it is now.
  assert.deepEqual(await run(`const box = $('#sheetAsNeeded'), seen = []; for (let i = 0; i < 2; i++) { seen.push([box.checked, $('#sheetAsNeededHint').textContent.split(' ').slice(0, 3).join(' ')]); box.click(); } return seen`),
    [[false, 'Only this many'], [true, 'A new sheet']]);
  // The link in the field opens Settings on top; Cancel leaves the choice alone.
  assert.deepEqual(await run(`$('#sheetMaterialLink').click(); await until(() => $('#materialsView .profile-add')); await wait(300);
    const box = $('#settingsModal .modal').getBoundingClientRect(), top = document.elementFromPoint(box.x + box.width / 2, box.y + 20);
    const seen = [!!top.closest('#settingsModal'), !!$('#materialsView').offsetParent]; $('#cancelSettings').click(); await closed();
    return [...seen, $('#sheetModal').classList.contains('open'), $('#sheetMaterial').value]`), [true, true, true, 'steel']);
  // A material added there is chosen here.
  assert.deepEqual(await run(`$('#sheetMaterialLink').click(); await until(() => $('#materialsView .profile-add')); button('+ Add material').click(); type(field('material.name'), 'Brass'); $('#applySettings').click(); await closed();
    await until(() => $('#sheetMaterial').selectedOptions[0].textContent === 'Brass'); $('#confirmSheet').click(); await until(() => state.stockSheets[0].material === 'Brass'); return $('#sheetModal').classList.contains('open')`), false);
  assert.equal(library().materials.length, 3);

  // The choice follows a change of language while the dialog is open.
  assert.deepEqual(await run(`const first = () => $('#sheetMaterial').options[0].textContent, before = first(); await NestI18n.changeLanguage('de'); const after = first(); await NestI18n.changeLanguage('en'); return [before, after, first()]`),
    ['Not specified', 'Nicht angegeben', 'Not specified']);

  // The dialog for a sheet from a file has the same link.
  assert.equal(await run(`$('#stockSheetModal').classList.add('open'); $('#stockSheetMaterialLink').click(); await until(() => $('#settingsModal').classList.contains('open')); await wait(200); const shown = !!$('#materialsView').offsetParent; $('#cancelSettings').click(); await closed(); await wait(200); return shown`), true);
  await shot('stock');
  await run(`$('#stockSheetModal').classList.remove('open')`);

  // Renaming the material renames the sheet; deleting it keeps the text.
  await run(`await openSettings(); nav('material'); openMaterial(2); type(field('material.name'), 'Bronze'); $('#applySettings').click(); await until(() => state.stockSheets[0].material === 'Bronze');`);
  assert.equal(await run(`await openSettings(); nav('material'); openMaterial(2); remove('Delete'); $('#applySettings').click(); await closed(); await wait(200);
    sheetModalApi.openStockSheet(state.stockSheets[0].id); await wait(200); const text = $('#sheetMaterial').selectedOptions[0].textContent; sheetModalApi.closeSheetDialog(); return text`), 'Bronze');

  // An automatic sheet keeps its link over a restart (the saved job).
  assert.deepEqual(await run(`sheetModalApi.openSheetEditor(); await until(() => $('#sheetMaterial').querySelector('[value="steel"]')); type($('#sheetMaterial'), 'steel'); $('#confirmSheet').click();
    await until(() => state.sheets.length); return [state.sheets[0].materialId, state.sheets[0].material]`), ['steel', 'Steel S235, 2 mm']);

  // The first machine takes the values from before there were machines.
  const kept = fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8');
  fs.rmSync(path.join(dir, 'profiles.json'));
  assert.deepEqual(await run(`await openSettings(); nav('machine'); const added = () => { button('+ Add machine').click(); back(); return field('machine.cutSpeed').value; }, speeds = [added()];
    back(); speeds.push(added()); $('#cancelSettings').click(); return speeds`), ['1234', '']);
  fs.writeFileSync(path.join(dir, 'profiles.json'), kept);

  // The Settings pages in light theme, right to left.
  if (shots) {
    await run(`document.documentElement.dataset.theme = 'light'; await NestI18n.changeLanguage('ar'); await openSettings(); machine(); openLayer(1); document.activeElement.blur();`);
    await shot('light-rtl');
    await run(`back(); document.activeElement.blur();`);
    await shot('light-rtl-layers');
    await run(`back(); document.activeElement.blur();`);
    await shot('light-rtl-machine');
    await run(`sub('details'); document.activeElement.blur();`);
    await shot('light-rtl-details');
    await run(`back(); sub('presets'); openLine(); document.activeElement.blur();`);
    await shot('light-rtl-preset');
    await run(`openLine(); document.activeElement.blur();`);
    await shot('light-rtl-values');
    await run(`nav('material'); openMaterial(); document.activeElement.blur();`);
    await shot('light-rtl-material');
    await run(`$('#cancelSettings').click(); await closed(); sheetModalApi.openStockSheet(state.stockSheets[0].id); await wait(900)`);
    await shot('light-rtl-sheet');
    await run(`sheetModalApi.closeSheetDialog(); await openSettings(); nav('machine')`);
    await run(`await NestI18n.changeLanguage('de'); document.documentElement.dataset.theme = ''; nav('machine'); $('#machinesView .profile-machine').click()`);
    await shot('german');
    await run(`$('#cancelSettings').click(); await closed(); await NestI18n.changeLanguage('en')`);
  }

  // NCE is offered while there is a Weihong machine. Without one it becomes DXF.
  const settings = () => JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  const format = `const format = () => { const node = $('[data-setting-key="exportFormat"]'); return [node.value, [...node.options].map(o => o.value).join()]; }, controller = value => { machine(0, 'details'); type(field('machine.controller'), value); };`;
  const [dxf, nce, none] = [['dxf', 'dxf,svg,nce'], ['nce', 'dxf,svg,nce'], ['dxf', 'dxf,svg']];
  await run(`await openSettings(); while (all('#machinesView .profile-machine').length > 1) { machine(1, null); remove('Delete'); }
    ${format} type($('[data-setting-key="exportFormat"]'), 'nce'); $('#applySettings').click(); await closed();`);
  assert.equal(settings().exportFormat, 'nce');
  assert.deepEqual(await run(`await openSettings(); ${format} const seen = [format()]; machine(0, null); remove('Delete'); seen.push(format()); $('#settingsUndo').click(); seen.push(format());
    controller('generic'); seen.push(format()); controller('weihong'); seen.push(format()); controller('generic'); type($('[data-setting-key="exportFormat"]'), 'svg'); controller('weihong'); seen.push(format()[0]);
    $('#cancelSettings').click(); await closed(); await openSettings(); seen.push(format()); return seen`), [nce, none, nce, none, nce, 'svg', nce]);
  await run(`machine(0, null); remove('Delete'); nav('export'); await wait(100);`);
  await shot('export-no-nce');
  await run(`$('#applySettings').click(); await closed();`);
  assert.equal(settings().exportFormat, 'dxf');
  assert.deepEqual(await run(`await openSettings(); ${format} const gone = format(); button('+ Add machine', $('#machinesView')).click(); controller('weihong'); const back_ = format(); return [gone, back_]`), [none, dxf]);
  await run(`$('#cancelSettings').click(); await closed();`);
  // One left over from before is put right when the app starts.
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ ...settings(), exportFormat: 'nce' }));
  win.webContents.reload();
  await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  await run(`await until(() => state.settings?.exportFormat === 'dxf'); await wait(200);`);
  assert.equal(settings().exportFormat, 'dxf');

  // In a region with a decimal comma, texts have the comma. Inputs and what is
  // saved keep the dot.
  app.getLocaleCountryCode = () => 'LV';
  win.webContents.reload();
  await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  await run(`await until(() => state.settings && NestUnits.localNumber(1.5) === '1,5'); await wait(300);
    await openSettings(); nav('material'); openMaterial(); type(field('material.grade'), '1.4301'); type(field('material.thicknessMm'), '1.5');`);
  await shot('comma-material');
  assert.deepEqual(await run(`const title = page().querySelector('h2, h3, .profile-title')?.textContent, input = field('material.thicknessMm').value; $('#applySettings').click(); await closed(); await wait(300);
    sheetModalApi.openSheetEditor(); await until(() => $('#sheetMaterial').querySelector('[value="steel"]')); type($('#sheetMaterial'), 'steel'); const option = $('#sheetMaterial').selectedOptions[0].textContent;
    $('#confirmSheet').click(); await wait(300); return [input, option, state.sheets[0].material, $('#sheetList .sheet-material').textContent.split(' · ')[0]]`),
  ['1.5', 'Steel 1.4301, 1,5 mm', 'Steel 1.4301, 1.5 mm', 'Steel 1.4301, 1,5 mm']);
  await shot('comma-sheet');
  assert.deepEqual(await run(`await openSettings(); nav('export'); await wait(100); const help = $('#settingsModal').innerHTML; $('#cancelSettings').click(); await closed(); return [help.includes('0,001 mm'), /0\\.001|\\{\\{/.test(help)]`), [true, false]);

  // A damaged file is left alone, and other settings still save.
  fs.writeFileSync(path.join(dir, 'profiles.json'), 'broken');
  problems.length = 0;
  assert.equal(await run(`$('#openSettings').click(); await until(() => !$('#machineLoadError').hidden); $('#costCurrency').value = 'EUR';
    $('#applySettings').click(); await closed(); return state.settings.costCurrency`), 'EUR');
  assert.equal(fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8'), 'broken');
  assert.ok(problems.every(text => text.includes('[Profiles]')), problems.join('\n'));
  console.log('Machines, Materials and the sheet material choice passed.');
  finish();
});
