'use strict';

// The observed WEIHONG-NAIKY parameter tables. This identifier describes
// their layout, not the version of NcEditor or the surrounding job file.
(function defineNce(root) {
  const variant = 'naiky-8-16';
  const readerVersion = 1;
  const maxBytes = 512 * 1024;
  let decoder;

  // Preserve order, duplicate keys, numeric spelling, quotes and nested
  // structures. The raw bytes are authoritative, including RemarksEx controls.
  function fieldsOf(text) {
    const fields = [];
    const key = /([a-zA-Z_0-9]+)=/y;
    let offset = 0;
    while (offset < text.length) {
      const match = key.exec(text);
      if (!match || fields.length >= 2048) throw new Error('Malformed NCE parameter');
      // Action can contain nested tables and quoted strings. It is inert data.
      let quoted = false, depth = 0;
      offset = key.lastIndex;
      while (offset < text.length) {
        const c = text[offset];
        if (c === '"') quoted = !quoted;
        if (!quoted) {
          if (c === '{') depth++;
          if (c === '}' && --depth < 0) throw new Error('Unbalanced NCE table');
          if (c === ';' && !depth) break;
        }
        offset++;
      }
      if (offset >= text.length) throw new Error('Unterminated NCE parameter');
      fields.push([match[1], text.slice(key.lastIndex, offset)]);
      key.lastIndex = ++offset;
    }
    return fields;
  }

  function valueOf(record, name) {
    const values = record.fields.filter(([key]) => key === name);
    if (values.length !== 1) return null;
    const value = values[0][1];
    return value.startsWith('"') ? value.slice(1, -1).replaceAll('""', '"') : value;
  }

  function readTables(bytes) {
    decoder ??= new TextDecoder('gb18030', { fatal: true });
    const view = new DataView(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, maxBytes));
    const records = [];
    let offset = 0;
    for (const [table, count] of [['A', 8], ['B', 16]]) {
      if (view.getUint32(offset, true) !== count) throw new Error('Unsupported NCE table');
      offset += 4;
      for (let index = 0; index < count; index++) {
        if (view.getUint8(offset++) !== 0xff) throw new Error('Missing NCE record');
        const size = view.getUint16(offset, true);
        offset += 2;
        if (!size || offset + size > view.byteLength) throw new Error('Truncated NCE record');
        const fields = fieldsOf(decoder.decode(bytes.subarray(offset, offset + size)));
        const record = { table, index, fields };
        if (valueOf(record, 'Index') !== String(index) || valueOf(record, 'Name') == null
            || valueOf(record, 'Feedrate') == null || valueOf(record, 'CutPower') == null) {
          throw new Error('Unexpected NCE record layout');
        }
        records.push(record);
        offset += size;
      }
    }
    return { records, length: offset };
  }

  function readSource(source) {
    if (!source || source.variant !== variant || source.readerVersion !== readerVersion
      || typeof source.id !== 'string' || !/^[0-9a-f]{64}$/.test(source.id)
      || typeof source.name !== 'string' || source.name.length > 255 || !/\.nce$/i.test(source.name)
      || /[\x00-\x1f/\\]/.test(source.name) || typeof source.data !== 'string'
      || source.data.length > Math.ceil(maxBytes / 3) * 4
      // Sources imported before exports existed have no header.
      || (Object.hasOwn(source, 'header') && (typeof source.header !== 'string' || !/^TkNFQklOIFdFSUhPTkctTkFJS1[A-Za-z0-9+/]{60}==$/.test(source.header)))
      || Object.keys(source).length !== (Object.hasOwn(source, 'header') ? 6 : 5)) {
      throw new Error('Invalid NCE source');
    }
    const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(source.data)
      : Uint8Array.from(atob(source.data), char => char.charCodeAt(0));
    const { records, length } = readTables(bytes);
    if (length !== bytes.length) throw new Error('Unexpected data after NCE tables');
    return records;
  }

  function validLink(machine, link) {
    return !!link && typeof link === 'object' && Object.keys(link).length === 3
      && !!machine.nceSources?.some(s => s.id === link.sourceId)
      && Number.isInteger(link.index) && link.index >= 0
      && ((link.table === 'A' && link.index < 8) || (link.table === 'B' && link.index < 16));
  }

  function resolve(machine, link) {
    // Keep references dormant when a machine temporarily switches controllers.
    if (machine.controller !== 'weihong' || !validLink(machine, link)) return null;
    const source = machine.nceSources.find(s => s.id === link.sourceId);
    return readSource(source).find(row => row.table === link.table && row.index === link.index);
  }

  function addSource(machine, source) {
    if (machine.controller !== 'weihong') throw new Error('Expected Weihong machine');
    readSource(source);
    const known = machine.nceSources?.find(s => s.id === source.id);
    if (known) {
      if (known.header || !source.header) return false;
      known.header = source.header;
      return true;
    }
    machine.nceSources = [...machine.nceSources || [], source];
    return true;
  }

  function unlink(library, recipe) {
    const index = library.recipes.indexOf(recipe);
    if (index < 0) return;
    delete recipe.native;
    if (!Object.keys(recipe.parameters).length) library.recipes.splice(index, 1);
  }

  function removeSource(library, machine, sourceId) {
    const own = new Set(library.layers.filter(l => l.machineId === machine.id).map(l => l.id));
    for (const recipe of [...library.recipes]) {
      if (own.has(recipe.layerId) && recipe.native?.sourceId === sourceId) unlink(library, recipe);
    }
    machine.nceSources = machine.nceSources.filter(source => source.id !== sourceId);
    if (!machine.nceSources.length) delete machine.nceSources;
  }

  // The values Kenzap shows and times with. Never interpret remarks, pressure,
  // gas codes, delays or other controller-specific settings as generic values.
  const copies = [
    ['speed', 'Feedrate', 'mm/min'], ['power', 'CutPower', '%'],
    ['frequency', 'CutFrequency', 'Hz'], ['duty', 'CutDutyCycle', '%'], ['focus', 'CutFocusPos', 'mm'],
  ];

  function candidates(row, model, machine, layer) {
    return copies.flatMap(([key, name, unit]) => {
      const field = model.fields.recipe[key], raw = valueOf(row, name);
      if (!model.active(field, machine, layer.operation) || !raw || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return [];
      const value = Number(raw);
      if (!Number.isFinite(value) || (!field.signed && value < 0) || (field.positive && value <= 0)
          || (field.max != null && value > field.max)) return [];
      return [{ key, name, unit, value }];
    });
  }

  // Links a layer to one of the preset's layers and takes over its values. An
  // older value the file has no counterpart for goes, so what Kenzap shows is
  // what the file holds.
  function linkLayer(library, model, layerId, materialId, link) {
    const layer = library.layers.find(l => l.id === layerId);
    const machine = layer && library.machines.find(m => m.id === layer.machineId);
    const row = machine && resolve(machine, link);
    if (!row || !library.materials.some(m => m.id === materialId)) throw new Error('Invalid NCE preset');
    let recipe = library.recipes.find(r => r.layerId === layerId && r.materialId === materialId);
    if (!recipe) library.recipes.push(recipe = { layerId, materialId, parameters: {} });
    if (!machine.materialIds.includes(materialId)) machine.materialIds.push(materialId);
    recipe.native = { ...link };
    for (const [key] of copies) delete recipe.parameters[key];
    for (const { key, value } of candidates(row, model, machine, layer)) recipe.parameters[key] = value;
  }

  const ownLayers = (library, machine) => library.layers.filter(layer => layer.machineId === machine.id);

  function linksOf(library, machine, materialId) {
    const own = new Set(ownLayers(library, machine).map(layer => layer.id));
    return library.recipes.filter(r => r.native && own.has(r.layerId) && (materialId === undefined || r.materialId === materialId));
  }

  // The file a material's values come from.
  function presetOf(library, machine, materialId) {
    if (machine.controller !== 'weihong') return null;
    const [link] = linksOf(library, machine, materialId);
    return (link && machine.nceSources?.find(source => source.id === link.native.sourceId)) || null;
  }

  // Files no material uses any more.
  function dropUnused(library, machine) {
    const used = new Set(linksOf(library, machine).map(r => r.native.sourceId));
    for (const source of [...machine.nceSources || []]) if (!used.has(source.id)) removeSource(library, machine, source.id);
  }

  /**
   * Sets a material up from one file. NcEditor keeps cutting values in its first
   * layer and marking values in the second; a machine without such a layer gets
   * one from `addLayer(operation)`. A layer that was linked before, also for
   * another material, keeps its place in the file.
   */
  function applyPreset(library, model, machine, materialId, source, addLayer) {
    addSource(machine, source);
    const marking = ['mark', 'engrave', 'score'];
    const rest = model.fallbacks(ownLayers(library, machine));
    const find = test => ownLayers(library, machine).find(test);
    const roles = [rest.cuts || find(model.cuts) || addLayer('cut'),
      rest.marks || find(layer => marking.includes(layer.operation)) || addLayer('mark')];
    const known = linksOf(library, machine);
    for (const layer of ownLayers(library, machine)) {
      const links = known.filter(r => r.layerId === layer.id);
      const before = links.find(r => r.materialId === materialId) || links[0];
      const index = before ? before.native.index % 8 : roles.indexOf(layer);
      if (index >= 0) linkLayer(library, model, layer.id, materialId, { sourceId: source.id, table: 'A', index });
    }
    dropUnused(library, machine);
    const set = new Set(linksOf(library, machine, materialId).map(r => r.layerId));
    return ownLayers(library, machine).filter(layer => set.has(layer.id));
  }

  function unlinkLayer(library, machine, layerId, materialId) {
    for (const recipe of linksOf(library, machine, materialId)) if (recipe.layerId === layerId) unlink(library, recipe);
    dropUnused(library, machine);
  }

  // The values stay, and can be edited again.
  function removePreset(library, machine, materialId) {
    for (const recipe of linksOf(library, machine, materialId)) unlink(library, recipe);
    dropUnused(library, machine);
  }

  /**
   * What an NCE export of a sheet needs (main/formats/nce): the imported file
   * the material's presets are in, and the preset's place in it per layer.
   * null when the machine in use does not take NCE files.
   */
  function exportPresets(library, materialId) {
    const machine = library.machines.find(item => item.id === library.selectedMachineId);
    if (machine?.controller !== 'weihong') return null;
    const own = new Set(library.layers.filter(layer => layer.machineId === machine.id).map(layer => layer.id));
    const links = library.recipes.filter(recipe => recipe.materialId === materialId && own.has(recipe.layerId)
      && validLink(machine, recipe.native));
    const sources = new Set(links.map(({ native }) => native.sourceId));
    const { name, header, data } = machine.nceSources?.find(source => sources.has(source.id)) || {};
    return {
      // A job has one set of tables.
      mixed: sources.size > 1,
      template: name ? { name, header, data } : null,
      // Table B repeats the eight layers of table A, once per piercing stage.
      slots: Object.fromEntries(links.map(({ layerId, native }) => [layerId, native.index % 8])),
    };
  }

  const api = { variant, readerVersion, readTables, readSource, valueOf, validLink, resolve,
    addSource, removeSource, unlink, candidates, linkLayer, linksOf, presetOf, applyPreset, unlinkLayer, removePreset, exportPresets };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NestNce = api;
})(typeof window !== 'undefined' ? window : globalThis);
