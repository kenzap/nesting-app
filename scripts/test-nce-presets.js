'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const reader = require('../main/formats/nce/reader');
const nce = require('../shared/profiles/nce');
const model = require('../shared/profiles/machines');
const catalog = require('../shared/profiles/catalog');
const { saveProfiles, loadProfiles } = require('../main/utils/profile-storage');

// No customer drawings in the repository. Include repeated names and keys,
// quoted delimiters, a GB18030 name, binary controls and inert action text.
function fixture() {
  const block = [];
  for (const count of [8, 16]) {
    block.push(Buffer.from([count, 0, 0, 0]));
    for (let i = 0; i < count; i++) {
      const fields = Buffer.from('Index=' + i + ';Color=123;Name="' + (i === 7 ? '\xc7\xd0\xc4\xa4' : 'Layer1') + '";'
        + 'Feedrate=' + (count === 8 ? 6000 : 14000) + ';CutPower=23;CutFocusPos=0;CutPressure=15.000000000000002;'
        + 'RemarksEx="RePressure\x1d0.8bar\x07";Unknown="a;b";Unknown=0;Action={Start={{"cmd","a;b"}}};'
        + (count === 16 ? 'GlobalParam="Example@1$";' : ''), 'latin1');
      block.push(Buffer.from([255, fields.length & 255, fields.length >> 8]), fields);
    }
  }
  return Buffer.concat([Buffer.from('NCEBIN WEIHONG-NAIKY\0\0CadID=123;'), ...block, Buffer.from('CadID=456;')]);
}

function libraryForTest() {
  const machine = model.newMachine('m', 'Laser');
  machine.controller = 'weihong';
  machine.materialIds = ['a'];
  return model.validate({ ...model.emptyLibrary(), machines: [machine], selectedMachineId: 'm',
    layers: ['cut', 'mark'].map(id => model.syncFields('layer', { id, machineId: 'm', name: id, operation: id }, machine)),
    materials: ['a', 'b'].map(id => model.syncFields('material', { id, name: id, thicknessMm: 1 })),
    recipes: [{ layerId: 'cut', materialId: 'a', parameters: { speed: 500, pressure: 2 } }] });
}

async function check(directory) {
  const bytes = fixture(), name = 'sample.nce', file = path.join(directory, name);
  fs.writeFileSync(file, bytes);
  const source = await reader.readFile(file);
  assert.deepEqual(fs.readFileSync(file), bytes);
  fs.unlinkSync(file);
  assert.throws(() => reader.extractSource(bytes.subarray(1), name));
  assert.throws(() => reader.extractSource(bytes.subarray(0, -50), name));
  assert.throws(() => reader.extractSource(Buffer.concat([bytes, bytes]), name));
  const bad = Buffer.from(bytes);
  bad.writeUInt16LE(65535, bytes.indexOf('Index=') - 2);
  assert.throws(() => reader.extractSource(bad, name));
  assert.throws(() => nce.readSource({ ...source, readerVersion: 999 }));
  const block = Buffer.from(source.data, 'base64');
  assert.ok(bytes.includes(block) && !block.includes('CadID'));
  const records = nce.readSource(source);
  assert.equal(records.length, 24);
  assert.equal(nce.valueOf(records[7], 'Name'), '切膜');
  assert.equal(nce.valueOf(records[8], 'GlobalParam'), 'Example@1$');
  assert.equal(nce.valueOf(records[0], 'Unknown'), null);
  assert.equal(nce.valueOf(records[0], 'Action'), '{Start={{"cmd","a;b"}}}');
  assert.equal(nce.valueOf(records[0], 'CutPressure'), '15.000000000000002');
  assert.equal(nce.valueOf(records[0], 'RemarksEx'), 'RePressure\x1d0.8bar\x07');

  const library = libraryForTest(), [machine] = library.machines;
  assert.deepEqual(model.readLibrary({ ...library, schemaVersion: 7 }), library);
  assert.equal(nce.addSource(machine, source), true);
  assert.equal(nce.addSource(machine, { ...source, name: 'copy.nce' }), false);
  const link = { sourceId: source.id, table: 'B', index: 0 };
  // Linking takes over the file's values; those it doesn't have stay.
  nce.linkLayer(library, model, 'cut', 'a', link);
  assert.deepEqual(library.recipes[0].parameters, { speed: 14000, pressure: 2, power: 23, focus: 0 });
  nce.linkLayer(library, model, 'mark', 'b', { ...link, table: 'A' });
  assert.deepEqual(machine.materialIds, ['a', 'b']);
  model.pruneRecipes(library, machine);
  assert.equal(library.recipes.length, 2);
  assert.equal(model.layerPlan(library, 'a')[0].cutSpeed, 14000);
  assert.ok(!JSON.stringify(model.layerPlan(library, 'a')).includes(source.id));
  for (const patch of [{ index: 16 }, { table: 'A', index: 8 }, { sourceId: 'missing' }, { table: 'C' }]) {
    assert.throws(() => model.validate({ ...library, recipes: [{ ...library.recipes[0], native: { ...link, ...patch } }] }));
  }
  const corrupted = structuredClone(library);
  corrupted.machines[0].nceSources[0].id = 'a'.repeat(64);
  corrupted.recipes = [];
  assert.throws(() => saveProfiles(directory, corrupted));
  assert.equal(saveProfiles(directory, library).success, true);
  const saved = loadProfiles(directory);
  assert.deepEqual(saved.machines[0].nceSources, [source]);
  assert.deepEqual(nce.resolve(saved.machines[0], saved.recipes[1].native), records[0]);
  const owner = saved.machines[0];
  owner.controller = 'generic';
  assert.equal(nce.resolve(owner, saved.recipes[0].native), null);
  assert.throws(() => nce.addSource(owner, source));
  assert.throws(() => nce.linkLayer(saved, model, 'cut', 'a', link));
  owner.controller = 'weihong';
  assert.deepEqual(nce.resolve(owner, saved.recipes[0].native), records[8]);
  nce.removeSource(saved, saved.machines[0], source.id);
  assert.deepEqual(model.validate(saved).recipes, library.recipes.map(({ native, ...rest }) => rest));
  const changed = Buffer.from(bytes);
  changed.write('4000', changed.indexOf('6000'));
  const another = reader.extractSource(changed, 'another.nce');
  checkPreset(source, another);
  await checkEditor(source, another);
}

// One import sets a material up; the layers keep their places in later files.
function checkPreset(source, another) {
  const library = libraryForTest(), [machine] = library.machines;
  library.layers = library.layers.filter(layer => layer.id === 'cut');
  const addLayer = operation => {
    library.layers.push(model.syncFields('layer', { id: operation, machineId: 'm', name: operation, operation }, machine));
    return library.layers.at(-1);
  };
  const links = id => nce.linksOf(library, machine, id).map(r => [r.layerId, r.native.sourceId === source.id ? 1 : 2, r.native.table + r.native.index]);
  assert.deepEqual(nce.applyPreset(library, model, machine, 'a', source, addLayer).map(layer => layer.id), ['cut', 'mark']);
  assert.deepEqual(links('a'), [['cut', 1, 'A0'], ['mark', 1, 'A1']]);
  model.validate(library);
  // A further layer is linked by hand, and follows into the next file and material.
  addLayer('film');
  nce.linkLayer(library, model, 'film', 'a', { sourceId: source.id, table: 'A', index: 7 });
  nce.applyPreset(library, model, machine, 'b', another, addLayer);
  assert.deepEqual(links('b'), [['cut', 2, 'A0'], ['mark', 2, 'A1'], ['film', 2, 'A7']]);
  assert.equal(machine.nceSources.length, 2);
  // A new file for a material replaces its old one, which goes when unused.
  nce.applyPreset(library, model, machine, 'a', another, addLayer);
  assert.deepEqual([nce.presetOf(library, machine, 'a').name, machine.nceSources.length], ['another.nce', 1]);
  assert.equal(nce.exportPresets(library, 'a').mixed, false);
  assert.deepEqual(nce.exportPresets(library, 'a').slots, { cut: 0, mark: 1, film: 7 });
  nce.unlinkLayer(library, machine, 'film', 'a');
  assert.equal(links('a').length, 2);
  nce.removePreset(library, machine, 'a');
  nce.removePreset(library, machine, 'b');
  assert.equal(machine.nceSources, undefined);
  assert.equal(library.recipes.find(r => r.layerId === 'cut' && r.materialId === 'a').parameters.speed, 4000);
  model.validate(library);
}

// Exercise the actual Settings draft, inspection, mapping and Apply/Cancel
// handlers without a window or an OS file dialog.
async function checkEditor(source, another) {
  class Element {
    constructor(text = '', value = '') {
      this.textContent = text;
      this.value = value;
      this.children = [];
      this.dataset = {};
      this.style = { setProperty() {} };
      this.listeners = {};
    }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    querySelector() { return null; }
    addEventListener(key, fn) { this.listeners[key] = fn; }
    setAttribute(key, value) { this[key] = value; }
    async fire(key) {
      assert.ok(!this.disabled);
      await this.listeners[key]({ target: this, currentTarget: this });
    }
    nodes() { return [this, ...this.children.flatMap(n => n instanceof Element ? n.nodes() : [])]; }
  }
  const dom = {}, byId = id => dom[id] ??= new Element();
  let saved = libraryForTest(), result = { canceled: true };
  const ctx = vm.createContext({ TextDecoder, atob, console, Option: Element,
    NestI18n: { t: key => key }, NestUnits: require('../shared/units'),
    document: { createElement: () => new Element(), getElementById: byId },
    electronAPI: {
      loadMachineProfiles: async () => ({ catalog, library: structuredClone(saved) }),
      saveMachineProfiles: async draft => { saved = model.validate(structuredClone(draft)); return { success: true, revision: 1 }; },
      importNcePreset: async () => result,
    },
  });
  ctx.window = ctx;
  for (const file of ['shared/profiles/nce', 'shared/profiles/machines', 'renderer/views/profile-fields',
    'renderer/views/nce-presets', 'renderer/views/settings-profiles']) {
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', file + '.js'), 'utf8'), ctx, { filename: file });
  }
  const editor = ctx.NestSettingsProfiles.createEditor({ system: () => 'metric', currency: () => '',
    refreshSearch() {}, reveal() {}, error(message) { if (message) throw new Error(message); } });
  const find = (key, value) => byId('machinesView').nodes().find(el => el[key] === value);
  const control = key => find('data-nce', key);
  const select = (key, value) => { const el = control(key); el.value = value; return el.fire('change'); };
  const openPresets = async () => {
    await editor.open();
    editor.showLayers();
    await find('className', 'profile-back').fire('click');
    await find('data-open', 'presets').fire('click');
  };
  const openPreset = async id => { await openPresets(); await find('data-open', id).fire('click'); };
  const importInto = id => find('data-import', id).fire('click');
  const back = () => find('className', 'profile-back').fire('click');
  // The file's layer that a layer of the machine uses; stays on its page.
  const chosen = async key => { await find('data-open', key).fire('click'); return control(key).value; };
  await openPreset('a');
  await importInto('a');
  assert.ok(find('data-import', 'a'));
  // Cancel drops an import.
  result = { source };
  await importInto('a');
  assert.equal(await chosen('cut'), '0');
  await back();
  assert.equal(await chosen('mark'), '1');
  editor.close();
  assert.equal(saved.machines[0].nceSources, undefined);

  await openPreset('a');
  await importInto('a');
  await find('data-open', 'parameters').fire('click');
  assert.equal(control('record').children.length, 24);
  // Shown without the rounding noise the file has.
  assert.ok(find('textContent', '15'));
  assert.equal(find('textContent', '15.000000000000002'), undefined);
  assert.equal(find('className', 'setting-row is-different'), undefined);
  await select('record', 'B1');
  await select('compare', 'A1');
  assert.ok(find('className', 'setting-row is-different'));
  await back();
  await chosen('mark');
  await select('mark', '7');
  assert.equal(await editor.save(), true);
  const stored = () => saved.recipes.map(r => [r.layerId, r.native && r.native.sourceId === source.id, r.native?.table, r.native?.index, r.parameters.speed]);
  assert.deepEqual(stored(), [['cut', true, 'A', 0, 6000], ['mark', true, 'A', 7, 6000]]);
  await select('mark', '');
  assert.equal(control('mark').value, '');
  assert.equal(byId('settingsUndo').hidden, true); // picking it again is enough
  await select('mark', '7');
  // Without any layer left the file goes, which Undo can bring back.
  await back();
  await chosen('cut');
  await select('cut', '');
  await back();
  await chosen('mark');
  await select('mark', '');
  assert.equal(byId('settingsUndo').hidden, false);
  await byId('settingsUndo').fire('click');
  assert.equal(control('mark').value, '7');
  await back();
  await chosen('cut');
  await select('cut', '0');
  await back();

  // Another file for the same material keeps the choice.
  await find('data-menu', 'preset').fire('click');
  result = { source: another };
  await find('textContent', 'nce.replace').fire('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await editor.save(), true);
  assert.deepEqual(stored(), [['cut', false, 'A', 0, 4000], ['mark', false, 'A', 7, 6000]]);
  assert.deepEqual(saved.machines[0].nceSources.map(s => s.name), ['another.nce']);
  await find('data-menu', 'preset').fire('click');
  await find('textContent', 'nce.unlink').fire('click');
  assert.ok(find('data-import', 'a'));
  editor.close();
}

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kenzap-nce-test-'));
check(directory).then(() => console.log('NCE tables, storage, mapping and Settings draft passed.'))
  .catch(err => { console.error(err); process.exitCode = 1; })
  .finally(() => fs.rmSync(directory, { recursive: true, force: true }));
