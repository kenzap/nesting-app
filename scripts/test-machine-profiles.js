'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const profiles = require('../shared/profiles/machines');
const { loadProfiles, saveProfiles } = require('../main/utils/profile-storage');
const { emptyLibrary, changeType, newMachine, validate } = profiles;

function storage(dir) {
  const library = loadProfiles(dir);
  assert.deepEqual(library, emptyLibrary());
  assert.equal(fs.existsSync(dir), false, 'opening does not write');
  const machine = newMachine('first', 'Laser A');
  library.machines.push(machine);
  library.selectedMachineId = machine.id;
  machine.controller = 'weihong';
  machine.version = 'V12';
  machine.widthMm = 3048;
  machine.rate = 0;
  assert.equal(saveProfiles(dir, library).revision, 1);
  assert.deepEqual(loadProfiles(dir), { ...library, revision: 1 });
  assert.equal(saveProfiles(dir, library).conflict, true);
  assert.throws(() => validate({ ...library, selectedMachineId: null }));
  assert.throws(() => validate({ ...library, schemaVersion: 10 }));
  assert.throws(() => validate({ ...library, machines: [machine, { ...machine, name: 'other' }] }));
  assert.throws(() => validate({ ...library, machines: [machine, newMachine('other', ' laser a ')] }));
  for (const patch of [{ name: ' ' }, { type: 'unknown' }, { controller: 'ruida' }, { lens: '' },
    { widthMm: 0 }, { heightMm: Infinity }, { powerW: -2 }, { powerW: '5' }, { rate: -1 },
    { origin: 'foo' }, { format: 'nce' }, { action: 'macro' }]) {
    assert.throws(() => validate({ ...library, machines: [{ ...machine, ...patch }] }));
  }
  changeType(machine, 'co2');
  assert.equal(machine.controller, 'generic');
  assert.equal(machine.version, '');
  assert.equal(machine.cuttingHead, undefined);
  machine.controller = 'ruida';
  machine.lens = 'A';
  validate(library);
  changeType(machine, 'diode');
  machine.controller = 'grbl';
  machine.airAssist = 'yes';
  validate(library);
  const target = path.join(dir, 'profiles.json');
  const { materialIds, cutSpeed, pierceTime, ...stored } = machine;
  const legacy = { schemaVersion: 1, revision: 8, machines: [stored], selectedMachineId: machine.id };
  fs.writeFileSync(target, JSON.stringify(legacy));
  const migrated = loadProfiles(dir);
  assert.equal(migrated.schemaVersion, 9);
  assert.deepEqual(migrated.machines, [machine]);
  assert.equal(fs.readFileSync(target, 'utf8'), JSON.stringify(legacy));
  assert.equal(saveProfiles(dir, migrated).revision, 9);
  assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).schemaVersion, 9);
  fs.writeFileSync(target, 'invalid');
  assert.throws(() => loadProfiles(dir));
  assert.throws(() => saveProfiles(dir, library));
  assert.equal(fs.readFileSync(target, 'utf8'), 'invalid');
  assert.deepEqual(fs.readdirSync(dir), ['profiles.json']);
}

// Schema 2 kept materials per machine; they become one shared list.
function upgrade() {
  const machines = ['Bodor', 'Trumpf', 'Third'].map((name, i) => {
    const { materialIds, cutSpeed, pierceTime, ...item } = newMachine('m' + i, name);
    return item;
  });
  const steel = { name: 'Steel', thicknessMm: 2, grade: 'S235', category: 'metal', partSpacing: 3, sheetMargin: 5, grain: 'horizontal' };
  const layer = i => {
    const { rule, maxSize, sourceLayer, sourceColors, ...item } = profiles.syncFields('layer', { id: 'l' + i, name: 'Cut', machineId: 'm' + i }, machines[i]);
    return { ...item, priority: null };
  };
  const old = { schemaVersion: 2, revision: 4, selectedMachineId: 'm0', machines,
    materials: [{ ...steel, id: 'a', machineId: 'm0' }, { ...steel, id: 'b', machineId: 'm1', name: ' steel ', partSpacing: 9 },
      { ...steel, id: 'c', machineId: 'm2', category: '' }, { ...steel, id: 'd', machineId: 'm1', thicknessMm: 5 }],
    layers: [layer(0), layer(1), layer(2)],
    recipes: ['a', 'b', 'c'].map((materialId, i) => ({ materialId, layerId: 'l' + i, parameters: { speed: 1000 + i } })) };
  const before = JSON.stringify(old);
  const library = profiles.readLibrary(old);
  assert.equal(JSON.stringify(old), before, 'the saved data is not touched');
  assert.deepEqual(library.materials.map(m => [m.id, m.name]), [['a', 'Steel'], ['c', 'Steel (Third)'], ['d', 'Steel']]);
  assert.deepEqual(library.machines.map(m => m.materialIds), [['a'], ['a', 'd'], ['c']]);
  assert.deepEqual(library.recipes.map(r => [r.materialId, r.parameters.speed]), [['a', 1000], ['a', 1001], ['c', 1002]]);
  assert.ok(library.materials.every(m => !('partSpacing' in m || 'sheetMargin' in m || 'grain' in m || 'machineId' in m)));

  const [first] = library.machines, [entry] = library.recipes;
  for (const bad of [{ materialId: 'd' }, { materialId: 'missing' }, { layerId: 'missing' },
    { parameters: { power: 125 } }, { parameters: { passes: 2 } }, { parameters: { macro: 'text' } }]) {
    assert.throws(() => validate({ ...library, recipes: [{ ...entry, ...bad }] }));
  }
  assert.throws(() => validate({ ...library, recipes: [entry, entry] }));
  for (const materialIds of [undefined, ['missing'], ['a', 'a']]) {
    assert.throws(() => validate({ ...library, machines: [{ ...first, materialIds }, ...library.machines.slice(1)] }));
  }
  assert.throws(() => validate({ ...library, materials: [...library.materials, { ...library.materials[0], id: 'e', name: 'STEEL' }] }));

  // Another type keeps the parameters it has and drops the rest.
  entry.parameters = { speed: 1000, gas: 'O2' };
  changeType(first, 'co2');
  profiles.pruneRecipes(library, first);
  assert.deepEqual(entry.parameters, { speed: 1000 });
  validate(library);
}

// Estimates: the machine in use, its cutting operation and the material.
function rates() {
  const machine = { ...newMachine('m', 'Laser'), type: 'co2', rate: 0, materialIds: ['a', 'b'] };
  profiles.syncFields('machine', machine, machine);
  const layer = (id, operation, enabled = 'yes') => profiles.syncFields('layer', { id, name: id, machineId: 'm', operation, enabled }, machine);
  const material = id => profiles.syncFields('material', { id, name: id });
  const recipe = (materialId, layerId, parameters) => ({ materialId, layerId, parameters });
  const library = validate({ ...emptyLibrary(), selectedMachineId: 'm', machines: [machine], materials: [material('a'), material('b')],
    layers: [layer('e', 'engrave'), layer('p', 'precision'), layer('off', 'cut', 'no'), layer('c', 'cut')],
    recipes: [recipe('a', 'e', { speed: 9 }), recipe('a', 'p', { speed: 50 }), recipe('a', 'c', { speed: 100, passes: 2 }), recipe('b', 'c', { passes: 3 })] });
  const defaults = { machine: 'Laser', machineRate: 0, cutSpeed: null, pierceTime: 0.5, passes: 1, own: false };
  assert.deepEqual(profiles.cutRates(library, 'a'), { ...defaults, cutSpeed: 100, passes: 2, own: true });
  assert.deepEqual(profiles.cutRates(library, 'b'), defaults);
  machine.cutSpeed = 70;
  assert.deepEqual(profiles.cutRates(library, 'b'), { ...defaults, cutSpeed: 70 }, 'passes do not multiply a default speed');
  assert.deepEqual(profiles.cutRates(library, undefined), { ...defaults, cutSpeed: 70 });
  library.layers.pop();
  assert.equal(profiles.cutRates(library, 'a').cutSpeed, 50, 'precision cut stands in for a disabled cut');
  assert.deepEqual(profiles.cutRates(emptyLibrary(), 'a'), {});
}

// Schema 4 had operations without rules. The one that cut takes every line, so
// files and times stay as they were; nothing else runs until it is given lines.
function rules() {
  const machine = newMachine('m', 'Laser');
  machine.cutSpeed = 7000;
  machine.controller = 'weihong';
  profiles.syncFields('machine', machine, machine);
  machine.materialIds = ['a'];
  const old = (id, operation, enabled = 'yes') => ({ id, name: id, machineId: 'm', operation, enabled, color: '#4285f4', priority: 3, index: null,
    dxfLayer: '' });
  const library = profiles.readLibrary({ ...emptyLibrary(), schemaVersion: 4, selectedMachineId: 'm', machines: [machine],
    materials: [profiles.syncFields('material', { id: 'a', name: 'Steel' })],
    layers: [old('off', 'cut', 'no'), old('film', 'film'), old('first', 'cut'), old('second', 'cut')],
    recipes: [{ materialId: 'a', layerId: 'second', parameters: { speed: 500 } }] });
  assert.deepEqual(library.layers.map(l => [l.id, l.rule]), [['off', 'hand'], ['film', 'hand'], ['first', 'auto'], ['second', 'hand']]);
  assert.ok(library.layers.every(l => !('priority' in l)));
  const plan = profiles.layerPlan(library, 'a');
  assert.deepEqual(plan.map(l => [l.id, l.cuts, l.cutSpeed, l.pierceTime, l.passes]),
    [['film', false, null, 0, 1], ['first', true, 7000, 0.5, 1], ['second', true, 500, 0.5, 1]]);
  assert.deepEqual(profiles.layerPlan(emptyLibrary(), 'a'), []);
  assert.deepEqual(['cut', 'film', 'mark'].map(profiles.defaultRule), ['auto', 'every', 'auto']);
  // The first automatic layer of its type takes what has no match; a layer that
  // waits to be chosen keeps its name from being cut.
  assert.deepEqual(plan.map(l => [l.takes, l.names, l.spared]), [['', [], []], ['cuts', ['first'], ['film']], ['', [], []]]);
  // Schema 5 had rules for what names decide now.
  const older = { ...library, schemaVersion: 5, layers: library.layers.map((l, i) => ({ ...l, rule: ['dxf', 'marks', 'rest', 'hand'][i] })) };
  assert.deepEqual(profiles.readLibrary(older).layers.map(l => l.rule), ['auto', 'auto', 'auto', 'hand']);
  // A name belongs to one layer of the machine.
  let linked = profiles.linkName(library, 'first', ' BEND ');
  linked = profiles.linkName(profiles.linkName(linked, 'first', 'a,b'), 'second', 'bend');
  assert.deepEqual(linked.layers.map(l => l.sourceLayer), ['', '', 'a_b', 'bend']);
  assert.deepEqual(profiles.layerPlan(validate(linked), 'a')[1].names, ['first', 'a_b']);
  const v6 = { ...library, schemaVersion: 6, layers: library.layers.map(({ sourceColors, ...layer }) => layer) };
  const migrated = profiles.readLibrary(v6);
  assert.deepEqual(migrated, library);
  assert.ok(!('sourceColors' in v6.layers[0]));
  migrated.layers[2].sourceColors = '3, 255, #12AB34, #000000';
  migrated.layers[1].sourceColors = '4';
  const matching = profiles.layerPlan(validate(migrated), 'a');
  assert.deepEqual(matching[1].colors, [3, 255, '#12ab34', '#000000']);
  assert.deepEqual(matching[0].colors, [], 'manual layers never match automatically');
  assert.deepEqual(matching[1].sparedColors, [4]);
  for (const bad of [false, '0', '256', '-1', '3,', '3, #11223Z', 'blue', '#00f', '2.5']) {
    migrated.layers[2].sourceColors = bad;
    assert.throws(() => validate(migrated));
  }
  // The layer that takes the rest sets the time.
  library.layers[2].rule = 'hand';
  library.layers[3].rule = 'auto';
  assert.equal(profiles.cutRates(library, 'a').cutSpeed, 500);
  for (const bad of [{ rule: 'all' }, { maxSize: 0 }, { sourceLayer: 4 }]) {
    assert.throws(() => validate({ ...library, layers: [{ ...library.layers[2], ...bad }], recipes: [] }));
  }
}

// A machine has one kerf per material. Up to schema 8 each layer had one.
function kerfs() {
  const machine = newMachine('m', 'Laser');
  machine.materialIds = ['a', 'b', 'c'];
  const { kerfBy, ...old } = machine;
  const layer = (id, operation) => ({ ...profiles.syncFields('layer', { id, name: id, machineId: 'm', operation }, machine), compensation: 'outside' });
  const recipe = (materialId, layerId, parameters) => ({ materialId, layerId, parameters });
  const library = profiles.readLibrary({ ...emptyLibrary(), schemaVersion: 8, selectedMachineId: 'm', machines: [old],
    materials: ['a', 'b', 'c'].map(id => profiles.syncFields('material', { id, name: id })),
    layers: [layer('fine', 'precision'), layer('main', 'cut')],
    recipes: [recipe('a', 'fine', { kerf: 0.1 }), recipe('a', 'main', { kerf: 0.2, speed: 100 }), recipe('b', 'fine', { kerf: 0.3, speed: 5 }), recipe('c', 'main', { kerf: 0 })] });
  const [item] = library.machines;
  assert.deepEqual(item.kerfs, { a: 0.2, b: 0.3 });
  assert.equal(item.kerfBy, 'kenzap');
  assert.deepEqual(library.recipes, [recipe('a', 'main', { speed: 100 }), recipe('b', 'fine', { speed: 5 })]);
  assert.ok(library.layers.every(l => !('compensation' in l)));
  assert.deepEqual(profiles.kerfOf(library, 'a'), { width: 0.2, by: 'kenzap' });
  assert.deepEqual(profiles.kerfOf(library, undefined), { width: 0, by: 'kenzap' });
  assert.deepEqual(profiles.kerfOf(emptyLibrary(), 'a'), { width: 0, by: 'kenzap' });
  item.kerfBy = 'software';
  assert.equal(profiles.kerfOf(validate(library), 'b').by, 'software');
  // The general kerf counts where a preset has none; 0 is a value of its own.
  assert.equal(profiles.kerfOf(library, 'a', 0.4).width, 0.2);
  assert.equal(profiles.kerfOf(library, 'c', 0.4).width, 0.4);
  assert.equal(profiles.kerfOf(emptyLibrary(), undefined, 0.4).width, 0.4);
  profiles.setKerf(item, 'a', 0);
  assert.equal(profiles.kerfOf(validate(library), 'a', 0.4).width, 0);
  profiles.setKerf(item, 'a', null);
  profiles.setKerf(item, 'b', null);
  assert.ok(!('kerfs' in item));
  for (const bad of [{ a: -1 }, { a: NaN }, { a: null }, { a: 21 }, { a: '1' }, { x: 1 }, [], null]) {
    assert.throws(() => validate({ ...library, machines: [{ ...item, kerfs: bad }] }));
  }
  assert.throws(() => validate({ ...library, machines: [{ ...item, kerfBy: '' }] }));
  profiles.setKerf(item, 'a', NaN);
  assert.deepEqual([profiles.problem(library).scope, profiles.problem(library).materialId], ['preset', 'a']);
}

// Speed, pierce time and rate used to be app settings; machines take them over.
function estimates(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, data) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
  write('settings.json', { cutSpeed: 7000, pierceTime: 1, machineRate: 40 });
  const starter = { cutSpeed: 7000, pierceTime: 1, rate: 40 };
  const fresh = loadProfiles(dir);
  assert.deepEqual(fresh, { ...emptyLibrary(), starter });
  assert.equal(profiles.cutRates(fresh, 'a').cutSpeed, 7000, 'estimates go on without a machine');
  assert.throws(() => validate({ ...fresh, starter: { cutSpeed: 1 } }));

  const old = (id, rate) => {
    const { cutSpeed, pierceTime, ...item } = newMachine(id, id);
    return { ...item, rate };
  };
  const { starter: none, ...library } = emptyLibrary();
  write('profiles.json', { ...library, schemaVersion: 3, revision: 6, selectedMachineId: 'a', machines: [old('a', null), old('b', 0)] });
  const values = item => [item.cutSpeed, item.pierceTime, item.rate];
  const upgraded = loadProfiles(dir);
  assert.deepEqual(upgraded.machines.map(values), [[7000, 1, 40], [7000, 1, 0]]);
  assert.equal(upgraded.starter, null);
  upgraded.machines[0].cutSpeed = null;
  assert.equal(saveProfiles(dir, upgraded).revision, 7);
  assert.deepEqual(loadProfiles(dir).machines.map(values), [[null, 1, 40], [7000, 1, 0]], 'only once');
}

// A sheet keeps the link to its material; anything unsafe is dropped.
function sheets() {
  const { sheetBySize, normalizeList } = require('../shared/sheet-stock');
  const sheet = sheetBySize({ width: 10, height: 10, material: 'Steel', materialId: 'a-1' });
  assert.equal(normalizeList([sheet])[0].materialId, 'a-1');
  assert.equal('materialId' in sheetBySize({ width: 10, height: 10, material: 'Steel' }), false);
}

{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kenzap-profiles-'));
  try {
    storage(path.join(dir, 'store'));
    upgrade();
    rates();
    rules();
    kerfs();
    estimates(path.join(dir, 'estimates'));
    sheets();
    console.log('Machine profile validation, storage and upgrade passed. The Settings pages: npm run test:profiles-ui');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
