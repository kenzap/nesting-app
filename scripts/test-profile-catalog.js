'use strict';

const assert = require('node:assert/strict');
const { types, controllers, fields } = require('../shared/profiles/catalog');
const model = require('../shared/profiles/machines');
const translations = require('../shared/locales');
const allCapabilities = new Set();
const allOperations = new Set();
let combinations = 0;

// Every supported combination must build a valid library using just the
// declarative defaults. No machine-specific numeric parameters are implied.
for (const type of Object.values(types)) {
  assert.ok(type.controllers.includes('generic'));
  for (const controller of type.controllers) {
    assert.ok(Object.hasOwn(controllers, controller), controller);
    const machine = model.newMachine('device', type.id);
    model.changeType(machine, type.id);
    machine.controller = controller;
    model.syncFields('machine', machine, machine);
    for (const cap of [...type.capabilities, ...controllers[controller].capabilities]) allCapabilities.add(cap);
    const operations = model.choices('operation', fields.layer.operation, machine);
    assert.ok(operations.includes(fields.layer.operation.default));
    assert.equal(new Set(operations).size, operations.length);
    for (const operation of operations) {
      allOperations.add(operation);
      const material = model.syncFields('material', { id: 'm', name: 'Stock' });
      machine.materialIds = [material.id];
      const layer = model.syncFields('layer', { id: 'l', name: 'Layer', machineId: machine.id, operation }, machine);
      const recipe = { materialId: material.id, layerId: layer.id, parameters: {} };
      const library = { ...model.emptyLibrary(), machines: [machine], selectedMachineId: machine.id,
        materials: [material], layers: [layer], recipes: [recipe] };
      model.validate(library);
      for (const [key, field] of Object.entries(fields.recipe)) {
        const value = field.choices?.[1] ?? (field.kind === 'text' ? 'sample' : 1);
        recipe.parameters = { [key]: value };
        if (model.active(field, machine, operation)) model.validate(library);
        else assert.throws(() => model.validate(library));
      }
      combinations++;
    }
  }
}

for (const [code, locale] of Object.entries(translations)) {
  function check(key) {
    const value = key.split('.').reduce((obj, part) => obj?.[part], locale);
    assert.ok(typeof value === 'string' && value.trim(), code + ': ' + key);
  }
  for (const id of [...Object.keys(types), ...allOperations]) check('profiles.' + id);
  for (const group of Object.values(fields)) {
    for (const [key, field] of Object.entries(group)) {
      assert.ok(['length', 'number', 'speed', 'text', 'color', 'select'].includes(field.kind));
      if (field.requires) assert.ok(allCapabilities.has(field.requires), field.requires);
      for (const op of field.operations || []) assert.ok(allOperations.has(op), op);
      check(field.label || 'profiles.' + key);
      for (const choice of field.choices || []) {
        if (!choice || key === 'format' || choice === 'none') continue;
        if (key === 'category') check('onboarding.materials.' + choice + 'Name');
        else check((key === 'origin' ? 'settings.' : 'profiles.') + choice);
      }
    }
  }
}
console.log('Verified ' + combinations + ' machine, controller and operation combinations.');
