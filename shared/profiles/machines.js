'use strict';

// The renderer and main process use the same schema. The main process always
// uses its bundled catalog, regardless of what the renderer sends to save.
function createProfileModel({ types, controllers, fields }) {
  const nce = typeof module !== 'undefined' && module.exports ? require('./nce') : window.NestNce;
  const emptyLibrary = () => ({
    schemaVersion: 9, revision: 0, selectedMachineId: null,
    // Estimate values from before there were machines, for the first one added.
    starter: null,
    machines: [], materials: [], layers: [], recipes: [],
  });
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const known = (obj, key) => typeof key === 'string' && Object.hasOwn(obj, key);
  const active = (field, machine, operation) => {
    // Materials are shared, so their fields never depend on a machine.
    return (!field.requires || types[machine.type].capabilities.includes(field.requires)
        || controllers[machine.controller].capabilities.includes(field.requires))
      && (!field.operations || field.operations.includes(operation));
  };

  function choices(key, field, machine) {
    if (key === 'type') return Object.keys(types);
    if (key === 'controller') return types[machine.type].controllers;
    if (key === 'operation') {
      return [...types[machine.type].operations, ...(controllers[machine.controller].operations || [])];
    }
    return field.choices;
  }

  function syncFields(scope, item, machine) {
    if (scope === 'layer') item.operation ??= fields.layer.operation.default;
    for (const [key, field] of Object.entries(fields[scope])) {
      if (!active(field, machine, item.operation)) delete item[key];
      else if (!Object.hasOwn(item, key)) {
        item[key] = field.default ?? (['text', 'select'].includes(field.kind) ? '' : null);
      }
    }
    return item;
  }

  function newMachine(id, name) {
    const item = { id, name, type: 'fiber', controller: 'generic', materialIds: [] };
    return syncFields('machine', item, item);
  }

  function changeType(machine, type) {
    if (type === machine.type) return;
    Object.assign(machine, { type, controller: 'generic', version: '' });
    syncFields('machine', machine, machine);
  }

  // ACI numbers match an index exactly. Hex values match resolved RGB,
  // including explicit true colors. Empty means no color rule.
  const colorTokens = text => text.trim() ? text.split(',').map(token => token.trim().toLowerCase()) : [];
  const validColorToken = token => /^#[0-9a-f]{6}$/.test(token) || (/^[1-9]\d{0,2}$/.test(token) && Number(token) <= 255);
  const validSourceColors = text => typeof text === 'string' && text.length <= fields.layer.sourceColors.maxLength
    && !/[\x00-\x1f]/.test(text) && colorTokens(text).every(validColorToken);
  const colorsOf = layer => colorTokens(layer.sourceColors).map(token => token.startsWith('#') ? token : Number(token));

  function validValue(key, field, value, machine) {
    if (key === 'sourceColors') return validSourceColors(value);
    switch (field.kind) {
      case 'text': return typeof value === 'string' && value.length <= (field.maxLength || 100) && !/[\x00-\x1f]/.test(value);
      case 'color': return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
      case 'select': return choices(key, field, machine).includes(value);
      case 'length':
      case 'speed':
      case 'number':
        return value === null || (Number.isFinite(value)
          && (!field.integer || Number.isSafeInteger(value))
          && (field.signed || value >= 0) && (!field.positive || value > 0)
          && (field.max === undefined || value <= field.max));
      default: return false;
    }
  }

  const metadata = { machine: ['id', 'materialIds', 'nceSources', 'kerfs'], layer: ['id', 'machineId'], material: ['id'], recipe: [] };
  function badField(scope, item, machine, operation) {
    for (const key of Object.keys(item)) {
      if (!metadata[scope].includes(key) && !known(fields[scope], key)) return key;
    }
    for (const [key, field] of Object.entries(fields[scope])) {
      const present = Object.hasOwn(item, key);
      if (!active(field, machine, operation)) {
        if (present) return key;
      } else if (scope !== 'recipe' || present) {
        if (!present || !validValue(key, field, item[key], machine)) return key;
      }
    }
    return null;
  }

  const identity = item => JSON.stringify([item.machineId, item.name.trim().toLowerCase(), item.grade?.trim().toLowerCase(), item.thicknessMm]);

  // Drops the parameters a layer's machine or operation no longer has.
  function pruneRecipes(library, machine) {
    const layers = new Map(library.layers.filter(l => l.machineId === machine.id).map(l => [l.id, l]));
    library.recipes = library.recipes.filter(entry => {
      const { layerId, parameters } = entry;
      const layer = layers.get(layerId);
      if (!layer) return true;
      for (const key of Object.keys(parameters)) {
        if (!active(fields.recipe[key], machine, layer.operation)) delete parameters[key];
      }
      return !!entry.native || Object.keys(parameters).length > 0;
    });
  }

  function problem(library) {
    const machines = new Map(), materials = new Map(), layers = new Map();
    const pairs = new Set(), indices = new Set();
    for (const [scope, items] of Object.entries({ material: materials, machine: machines, layer: layers })) {
      const names = new Set();
      for (const item of library[scope + 's']) {
        const fail = (field, message = 'invalidValue') => ({ scope, item, field, message });
        if (!record(item) || typeof item.id !== 'string' || !/^[\w-]{1,100}$/.test(item.id) || items.has(item.id)) return fail('id');
        const machine = scope === 'layer' ? machines.get(item.machineId) : item;
        if (scope !== 'material' && (!machine || !known(types, machine.type) || !types[machine.type].controllers.includes(machine.controller))) return fail('controller');
        if (scope === 'machine' && (!Array.isArray(item.materialIds) || new Set(item.materialIds).size !== item.materialIds.length
          || item.materialIds.some(id => !materials.has(id)))) return fail('materialIds');
        if (scope === 'machine' && Object.hasOwn(item, 'nceSources')) {
          if (!Array.isArray(item.nceSources)) return fail('nceSources');
          const ids = new Set();
          for (const source of item.nceSources) {
            try { nce.readSource(source); } catch { return fail('nceSources'); }
            if (ids.has(source.id)) return fail('nceSources');
            ids.add(source.id);
          }
        }
        if (scope === 'machine' && Object.hasOwn(item, 'kerfs')) {
          if (!record(item.kerfs)) return fail('kerfs');
          for (const [materialId, kerf] of Object.entries(item.kerfs)) {
            if (!item.materialIds.includes(materialId)) return fail('kerfs');
            if (kerf === null || !validValue('kerf', fields.preset.kerf, kerf)) return { scope: 'preset', item, materialId, field: 'kerf', message: 'invalidValue' };
          }
        }
        const key = badField(scope, item, machine, item.operation);
        if (key) return fail(key);
        if (!item.name.trim() || names.has(identity(item))) return fail('name', scope === 'machine' ? 'unique' : 'uniqueEntry');
        names.add(identity(item));
        if (scope === 'layer' && item.index !== null) {
          const index = item.machineId + '/' + item.index;
          if (indices.has(index)) return fail('index', 'duplicateIndex');
          indices.add(index);
        }
        items.set(item.id, item);
      }
    }
    if (machines.size ? !machines.has(library.selectedMachineId) : library.selectedMachineId !== null) return { field: 'selectedMachineId' };
    for (const item of library.recipes) {
      if (!record(item) || Object.keys(item).some(k => !['materialId', 'layerId', 'parameters', 'native'].includes(k))
        || !record(item.parameters)) return { field: 'recipe' };
      const layer = layers.get(item.layerId), material = materials.get(item.materialId);
      if (!layer || !material || !machines.get(layer.machineId).materialIds.includes(material.id)) return { field: 'recipe' };
      if (Object.hasOwn(item, 'native') && !nce.validLink(machines.get(layer.machineId), item.native)) return { field: 'native' };
      const pair = item.materialId + '/' + item.layerId;
      if (pairs.has(pair)) return { field: 'recipe' };
      pairs.add(pair);
      const field = badField('recipe', item.parameters, machines.get(layer.machineId), layer.operation);
      if (field) return { scope: 'recipe', field, item, message: 'invalidValue' };
    }
    return null;
  }

  const cuts = layer => layer.operation === 'cut' || layer.operation === 'precision';

  const mine = (library, machineId) => library.layers.filter(layer => layer.machineId === machineId);

  // The automatic layers that take what no layer is named after: `cuts` the
  // lines to cut, `marks` engraving and labels. The first of its kind in the list.
  function fallbacks(layers) {
    const own = layers.filter(layer => layer.rule === 'auto' && layer.enabled !== 'no');
    const first = (...operations) => own.find(layer => operations.includes(layer.operation));
    return { cuts: first('cut') || first('precision'), marks: first('mark', 'engrave') || first('score') };
  }

  // The drawing layers an automatic layer takes: its own name and those linked
  // to it. A comma separates them, so one inside a name is stored as "_".
  const linkText = name => name.trim().replace(/,/g, '_');
  const linksOf = layer => layer.sourceLayer.split(',').map(name => name.trim()).filter(Boolean);
  const namesOf = layer => [linkText(layer.name), ...linksOf(layer)].map(name => name.toLowerCase());

  // The library with a drawing layer's name linked to this layer only.
  function linkName(library, layerId, name) {
    const text = linkText(name), same = other => other.toLowerCase() === text.toLowerCase();
    const machineId = library.layers.find(layer => layer.id === layerId)?.machineId;
    return { ...library, layers: library.layers.map(layer => {
      if (layer.machineId !== machineId) return layer;
      const links = linksOf(layer).filter(other => !same(other));
      if (layer.id === layerId) links.push(text);
      return { ...layer, sourceLayer: links.join(', ') };
    }) };
  }

  // The layer that cuts parts out.
  function cuttingLayer(library, machineId) {
    const layers = mine(library, machineId).filter(layer => layer.enabled !== 'no');
    return fallbacks(layers).cuts || layers.find(layer => layer.operation === 'cut') || layers.find(layer => layer.operation === 'precision');
  }

  // What a new layer applies to, until the user says otherwise.
  const defaultRule = operation => (operation === 'film' ? 'every' : 'auto');

  // The layers in use for a sheet of this material, in the order they run:
  // what main/utils/cam/layers.js needs to give each line its layers. A
  // cutting layer without a speed of its own runs at the machine's general
  // one; any other has none, and is not timed.
  function layerPlan(library, materialId) {
    const machine = library.machines.find(item => item.id === library.selectedMachineId);
    if (!machine) return [];
    const general = machine.cutSpeed ?? cutRates(library, materialId).cutSpeed;
    const all = mine(library, machine.id), rest = fallbacks(all);
    const works = layer => layer.enabled !== 'no' && layer.rule === 'auto';
    // A bend line must not be cut through because its layer is turned off or
    // waits to be chosen by hand.
    const inactiveMarks = all.filter(layer => !cuts(layer) && !works(layer));
    const spared = inactiveMarks.flatMap(namesOf);
    const sparedColors = inactiveMarks.flatMap(colorsOf);
    return all.filter(layer => layer.enabled !== 'no').map(layer => {
      const { speed, pierceTime, passes } = library.recipes
        .find(r => r.layerId === layer.id && r.materialId === materialId)?.parameters || {};
      const own = speed > 0, cutting = cuts(layer);
      return {
        id: layer.id, name: layer.name.trim(), color: layer.color, cuts: cutting,
        rule: layer.rule, maxSize: layer.maxSize,
        names: layer.rule === 'auto' ? namesOf(layer) : [],
        colors: layer.rule === 'auto' ? colorsOf(layer) : [],
        sparedColors: layer === rest.cuts ? sparedColors : [],
        takes: layer === rest.cuts ? 'cuts' : layer === rest.marks ? 'marks' : '',
        spared: layer === rest.cuts ? spared : [],
        dxfLayer: layer.dxfLayer.trim(),
        cutSpeed: own ? speed : cutting ? general : null,
        pierceTime: cutting ? pierceTime ?? machine.pierceTime ?? 0 : 0,
        passes: own && passes > 1 ? passes : 1,
      };
    });
  }

  // What estimates use for a material on the machine in use: { machine,
  // machineRate, cutSpeed, pierceTime, passes, own }. The machine's defaults
  // stand in for what its table doesn't say; `own` tells the speed is the
  // material's.
  function cutRates(library, materialId) {
    const machine = library.machines.find(item => item.id === library.selectedMachineId);
    const defaults = machine || library.starter;
    if (!defaults) return {};
    const layer = machine && cuttingLayer(library, machine.id);
    const { speed, pierceTime, passes } = (layer && library.recipes
      .find(r => r.layerId === layer.id && r.materialId === materialId)?.parameters) || {};
    const own = speed > 0;
    return {
      machine: machine?.name || '', machineRate: defaults.rate, own,
      cutSpeed: own ? speed : defaults.cutSpeed,
      pierceTime: pierceTime ?? defaults.pierceTime ?? 0,
      // Passes describe the material's own speed, not an average one.
      passes: own && passes > 1 ? passes : 1,
    };
  }

  // How wide a machine cuts a material, where that differs from the kerf set
  // for all nesting. 0 corrects nothing; null is the general kerf again.
  function setKerf(machine, materialId, kerf) {
    const { [materialId]: _, ...rest } = machine.kerfs || {};
    if (kerf !== null) rest[materialId] = kerf;
    if (Object.keys(rest).length) machine.kerfs = rest;
    else delete machine.kerfs;
  }

  // For the machine in use: { width, by }, `by` "kenzap" when the files have
  // the corrected lines, "software" when the machine's program moves them.
  // `general` is the kerf from the nesting settings.
  function kerfOf(library, materialId, general = 0) {
    const machine = library.machines.find(item => item.id === library.selectedMachineId);
    return { width: machine?.kerfs?.[materialId] ?? general, by: machine?.kerfBy || 'kenzap' };
  }

  const schema = emptyLibrary();
  const STARTER = ['cutSpeed', 'pierceTime', 'rate'];
  const validStarter = value => value === null || (record(value) && Object.keys(value).length === STARTER.length
    && STARTER.every(key => validValue(key, fields.machine[key], value[key])));

  // Up to schema 3, cutting speed, pierce time and hourly rate were app
  // settings shared by all machines. Null when none were set.
  function starterFrom({ cutSpeed, pierceTime, machineRate } = {}) {
    if (!(cutSpeed > 0) && !(machineRate > 0)) return null;
    const starter = { cutSpeed: cutSpeed > 0 ? cutSpeed : null, pierceTime: pierceTime ?? fields.machine.pierceTime.default,
      rate: machineRate > 0 ? machineRate : null };
    return validStarter(starter) ? starter : null;
  }

  // Each machine takes the shared values, where it has none of its own.
  function ownEstimates(data, settings) {
    if (!Array.isArray(data.machines) || !data.machines.every(record)) throw new Error('Invalid profile library');
    const starter = starterFrom(settings);
    return { ...data, schemaVersion: 4, starter: data.machines.length ? null : starter,
      machines: data.machines.map(({ rate = null, ...machine }) => ({
        ...machine, cutSpeed: starter?.cutSpeed ?? null,
        pierceTime: starter?.pierceTime ?? fields.machine.pierceTime.default, rate: rate ?? starter?.rate ?? null,
      })) };
  }

  // Schema 5 says which lines a layer applies to, and the order of the list is
  // the order they run in. The layer that was used for cutting takes every
  // line, so files and times stay as they were; the others wait to be chosen.
  function addRules(data) {
    if (![data.machines, data.layers].every(list => Array.isArray(list) && list.every(record))) throw new Error('Invalid profile library');
    const main = new Set(data.machines.map(machine => cuttingLayer(data, machine.id)));
    const layers = data.layers.map(layer => {
      const { priority, ...item } = layer;
      return { ...item, rule: main.has(layer) ? 'auto' : 'hand', maxSize: fields.layer.maxSize.default, sourceLayer: '' };
    });
    return { ...data, schemaVersion: 6, layers };
  }

  // Schema 6 matches layers by name; the rules for "everything else", one layer
  // of the drawing and engraving became part of that.
  function matchByName(data) {
    if (!Array.isArray(data.layers) || !data.layers.every(record)) throw new Error('Invalid profile library');
    return { ...data, schemaVersion: 6, layers: data.layers.map(layer => (
      ['rest', 'dxf', 'marks'].includes(layer.rule) ? { ...layer, rule: 'auto' } : layer)) };
  }

  // Up to schema 8 each cutting layer had a kerf of its own, and a side to
  // correct to. Neither was used. A material has one now, that of the layer
  // that cuts parts out.
  function oneKerf(data) {
    if (![data.machines, data.layers, data.recipes].every(list => Array.isArray(list) && list.every(record))) throw new Error('Invalid profile library');
    const recipes = data.recipes.map(entry => {
      const { kerf, ...parameters } = entry.parameters || {};
      return { ...entry, parameters };
    }).filter(entry => entry.native || Object.keys(entry.parameters).length);
    const machines = data.machines.map(({ kerfs: _, ...machine }) => {
      const item = { ...machine, kerfBy: fields.machine.kerfBy.default };
      const main = cuttingLayer(data, machine.id), own = mine(data, machine.id);
      for (const materialId of machine.materialIds) {
        const kerfOn = layer => data.recipes.find(r => r.layerId === layer?.id && r.materialId === materialId)?.parameters?.kerf;
        setKerf(item, materialId, [main, ...own].map(kerfOn).find(kerf => kerf > 0 && kerf <= fields.preset.kerf.max) ?? null);
      }
      return item;
    });
    return { ...data, schemaVersion: 9, machines, recipes, layers: data.layers.map(({ compensation, ...layer }) => layer) };
  }

  function validate(library) {
    if (!record(library) || library.schemaVersion !== schema.schemaVersion || !Number.isSafeInteger(library.revision)
      || library.revision < 0 || !['machines', 'materials', 'layers', 'recipes'].every(k => Array.isArray(library[k]))
      || Object.keys(library).some(key => !known(schema, key)) || !validStarter(library.starter) || problem(library)) {
      throw new Error('Invalid profile library');
    }
    return library;
  }

  // Schema 2 kept a list of materials per machine. They become one list: the
  // same material on two machines is merged, unless its other values differ;
  // then the second keeps its values under the machine's name.
  function shareMaterials(data) {
    const { machines, materials, recipes } = data;
    if (![machines, materials, recipes].every(list => Array.isArray(list) && list.every(record))
      || [...machines, ...materials].some(item => typeof item.name !== 'string')) throw new Error('Invalid profile library');
    const shared = [], merged = new Map(), owned = new Map(machines.map(m => [m.id, new Set()]));
    const values = item => JSON.stringify(Object.keys(fields.material).filter(k => !['name', 'grade'].includes(k)).map(k => item[k]));
    // Spacing, margin and grain were saved here but never used: nesting takes
    // them from its own settings.
    for (const { machineId, partSpacing, sheetMargin, grain, ...item } of materials) {
      if (!owned.has(machineId) || merged.has(item.id)) throw new Error('Invalid profile library');
      let match = shared.find(other => identity(other) === identity(item));
      if (match && values(match) !== values(item)) {
        const suffix = ` (${machines.find(m => m.id === machineId).name.trim()})`.slice(0, 60);
        const base = item.name.trim().slice(0, 100 - suffix.length - 4);
        let n = 1;
        do item.name = base + suffix + (n++ > 1 ? ' ' + (n - 1) : '');
        while (shared.some(other => identity(other) === identity(item)));
        match = null;
      }
      if (!match) shared.push(match = item);
      merged.set(item.id, match.id);
      owned.get(machineId).add(match.id);
    }
    return { ...data, schemaVersion: 3, materials: shared,
      machines: machines.map(m => ({ ...m, materialIds: [...owned.get(m.id)] })),
      recipes: recipes.map(r => ({ ...r, materialId: merged.get(r.materialId) })) };
  }

  // Upgrade in memory. Loading Settings alone never rewrites an existing file.
  // `settings` are the app settings; without `data` there is no file yet.
  function readLibrary(data, settings) {
    if (!data) return { ...emptyLibrary(), starter: starterFrom(settings) };
    if (data.schemaVersion === 1) {
      if (Object.keys(data).some(k => !['schemaVersion', 'revision', 'selectedMachineId', 'machines'].includes(k))) {
        throw new Error('Unrecognized fields in legacy library');
      }
      data = { ...data, schemaVersion: 2, materials: [], layers: [], recipes: [] };
    }
    if (data.schemaVersion === 2) data = shareMaterials(data);
    if (data.schemaVersion === 3) data = ownEstimates(data, settings);
    if (data.schemaVersion === 4) data = addRules(data);
    if (data.schemaVersion === 5) data = matchByName(data);
    if (data.schemaVersion === 6) {
      if (!Array.isArray(data.layers) || !data.layers.every(record)) throw new Error('Invalid profile library');
      data = { ...data, schemaVersion: 7, layers: data.layers.map(layer => ({ ...layer, sourceColors: '' })) };
    }
    // Sources and recipe links are optional, so older machines stay unchanged.
    if (data.schemaVersion === 7) data = { ...data, schemaVersion: 8 };
    if (data.schemaVersion === 8) data = oneKerf(data);
    return validate(data);
  }

  return { fields, controllers, active, choices, syncFields, emptyLibrary, newMachine, changeType, identity, pruneRecipes, cuts, cuttingLayer, defaultRule, fallbacks, linksOf, linkName, validSourceColors, layerPlan, cutRates, setKerf, kerfOf, problem, validate, readLibrary };
}

if (typeof module !== 'undefined' && module.exports) module.exports = createProfileModel(require('./catalog'));
else window.NestProfileModel = createProfileModel;
