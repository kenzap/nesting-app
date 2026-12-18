'use strict';

const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const { overwriteTextFile } = require('../utils/safe-file-operations');
const { fillRemnant, remnantStrip, withoutLooseBits } = require('../utils/remnant-fill');
const { supportsCutouts } = require('./cutouts');
const { resolveNativeExecutable } = require('./sparrow');
const { createRemnant, remnantFromContour, validRemnant } = require('../../shared/remnants');
const { processSheets } = require('./export-dxf');

const MAX_REMNANTS = 500;

// The remnant library (shared/remnants.js), one JSON file next to the
// settings. Every write rereads the file, so it stays the single source.
function libraryPath() {
  return path.join(app.getPath('userData'), 'remnants.json');
}

function readLibrary() {
  try {
    const list = JSON.parse(fs.readFileSync(libraryPath(), 'utf8'))?.remnants;
    return (Array.isArray(list) ? list : []).map(validRemnant).filter(Boolean);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function writeLibrary(remnants) {
  fs.mkdirSync(path.dirname(libraryPath()), { recursive: true });
  overwriteTextFile(libraryPath(), JSON.stringify({ version: 1, remnants }, null, 1));
}

// One native cutout fill (main/workers/cutout-worker.js checks the result).
function runCutout(executable, request) {
  return new Promise(resolve => {
    const worker = new Worker(path.join(__dirname, '../workers/cutout-worker.js'), { workerData: { request, executable } });
    const timer = setTimeout(() => { worker.terminate(); resolve({ success: false }); }, 6000);
    worker.once('message', message => { clearTimeout(timer); resolve(message); });
    worker.once('error', () => { clearTimeout(timer); resolve({ success: false }); });
  });
}

function registerRemnantsIpc() {
  const reply = work => async (_event, ...args) => {
    try {
      return { success: true, ...(await work(...args)) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  // Remnants saved before a loose bit counted as one show without it too.
  ipcMain.handle('remnants-list', reply(() => ({ remnants: readLibrary().map(remnant => validRemnant(withoutLooseBits(remnant)) || remnant) })));

  const store = created => {
    const added = created.map(remnant => validRemnant(withoutLooseBits(remnant))).filter(Boolean);
    if (!added.length) throw new Error('Invalid remnant');
    const remnants = [...added, ...readLibrary()].slice(0, MAX_REMNANTS);
    writeLibrary(remnants);
    return { added: added.map(remnant => remnant.id), remnants };
  };

  // Drawn in a DXF: { name, material, outline, holes } (rings in mm, as
  // the renderer's DXF parser gives them).
  ipcMain.handle('remnants-add', reply(({ name, material, outline, holes } = {}) =>
    store([remnantFromContour({ name, material, outline, holes: Array.isArray(holes) ? holes : [] })].filter(Boolean))));

  // Ticked in the sheets list: used by the next nest.
  ipcMain.handle('remnants-select', reply(({ id, use } = {}) => {
    const remnants = readLibrary().map(entry => (entry.id === id ? { ...entry, use: use === true } : entry));
    writeLibrary(remnants);
    return { remnants };
  }));

  // Before a nest: fill the ticked remnants first (ids, in order) with the
  // parts of payload (the engine's input). Answers one sheet per remnant that
  // took parts, how many of each part went (used, by item id) and an input
  // file for those sheets' export when nothing is left for the engine.
  // The engine wants its parts numbered from 0 with no gaps, so the remnant
  // sheets name part n as payload.items.length + n (remnant_items).
  ipcMain.handle('remnants-fill', reply(async ({ ids = [], payload, spacing = 0 } = {}) => {
    const library = readLibrary();
    const chosen = (Array.isArray(ids) ? ids : []).map(id => library.find(entry => entry.id === id)).filter(Boolean);
    const items = (Array.isArray(payload?.items) ? payload.items : []).map(item => ({ ...item }));
    if (!chosen.length || !items.length) return { strips: [], used: {} };
    const executable = resolveNativeExecutable('packing');
    if (!await supportsCutouts(executable)) throw new Error('Remnants need an updated native engine');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-remnants-'));
    const offset = payload.items.length;
    const remnantItems = payload.items.map(item => ({ ...item, id: item.id + offset }));
    const strips = [];
    const used = {};
    for (const remnant of chosen) {
      // ponytail: one remnant after another, up to a few seconds each; a worker pool if many get ticked at once
      const placements = await fillRemnant(remnant, items.filter(item => item.demand > 0),
        Math.max(0, Number(spacing) || 0), request => runCutout(executable, request));
      if (!placements.length) continue;
      placements.forEach(({ item_id: id }) => {
        items.find(item => item.id === id).demand -= 1;
        used[id] = (used[id] || 0) + 1;
      });
      const { json, strip } = remnantStrip(remnant,
        placements.map(placement => ({ ...placement, item_id: placement.item_id + offset })), remnantItems);
      const jsonPath = path.join(directory, `remnant_${String(strips.length + 1).padStart(2, '0')}.json`);
      fs.writeFileSync(jsonPath, JSON.stringify(json));
      strips.push({ ...strip, index: strips.length, json_path: jsonPath });
    }
    const inputPath = path.join(directory, 'input.json');
    fs.writeFileSync(inputPath, JSON.stringify({ ...payload, remnant_items: remnantItems }));
    return { strips, used, inputPath };
  }));

  // After sheets are exported (geometry: the export geometry), what is left
  // of each sheet, not saved yet ({ sheetNumber, remnant }): a used
  // remnant's leftovers keep its name.
  ipcMain.handle('remnants-offcuts', reply(({ geometry, names = [], material } = {}) => {
    const library = readLibrary();
    const strips = Array.isArray(geometry?.strips) ? geometry.strips : [];
    const result = processSheets({ ...geometry, outlinesOnly: true }, true);
    if (!result.success) throw new Error(result.error);
    const offcuts = (result.sheets || []).map(cut => {
      const base = library.find(entry => entry.id === strips.find(strip => strip.sheet_number === cut.sheet_number)?.remnant_id);
      const offcut = createRemnant({
        name: base?.name ?? names[cut.sheet_number - 1], material: base?.material ?? material,
        width: cut.width, height: cut.height, outline: base?.outline || null,
        outlines: [...(base?.voids || []), ...cut.outlines], source: base?.source || 'job',
      });
      return offcut && { sheetNumber: cut.sheet_number, remnant: validRemnant(withoutLooseBits(offcut)) };
    }).filter(offcut => offcut?.remnant);
    return { offcuts };
  }));

  // Then: the remnants those sheets used leave the library, and the
  // offcuts chosen (keep) are saved.
  ipcMain.handle('remnants-after-export', reply(({ geometry, keep = [] } = {}) => {
    const library = readLibrary();
    const strips = Array.isArray(geometry?.strips) ? geometry.strips : [];
    const usedIds = new Set(strips.map(strip => strip.remnant_id).filter(id => library.some(entry => entry.id === id)));
    const added = (Array.isArray(keep) ? keep : []).map(validRemnant).filter(Boolean).map(withoutLooseBits).map(validRemnant).filter(Boolean);
    const remnants = [...added, ...library.filter(entry => !usedIds.has(entry.id))].slice(0, MAX_REMNANTS);
    writeLibrary(remnants);
    return { added: added.map(remnant => remnant.id), removed: [...usedIds], remnants };
  }));

  ipcMain.handle('remnants-rename', reply(({ id, name } = {}) => {
    const remnants = readLibrary().map(entry => (entry.id === id ? validRemnant({ ...entry, name }) : entry));
    writeLibrary(remnants);
    return { remnants };
  }));

  ipcMain.handle('remnants-remove', reply(({ id } = {}) => {
    const remnants = readLibrary().filter(entry => entry.id !== id);
    writeLibrary(remnants);
    return { remnants };
  }));
}

module.exports = { registerRemnantsIpc };
