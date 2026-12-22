'use strict';

// Sheet stock (shared/sheet-stock.js): sheets the user has on hand, saved
// between jobs in one JSON file next to the settings, and filled before the
// automatic sheet in a nest (main/utils/stock-fill.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const { overwriteTextFile } = require('../utils/safe-file-operations');
const { fillSheet, stockStrip } = require('../utils/stock-fill');
const { normalizeList } = require('../../shared/sheet-stock');

const MAX_COPIES = 200;
let userDataPath = null;

function stockPath() {
  return path.join(userDataPath(), 'sheet-stock.json');
}

function readStock() {
  try {
    return normalizeList(JSON.parse(fs.readFileSync(stockPath(), 'utf8'))?.sheets);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function writeStock(sheets) {
  const list = normalizeList(sheets);
  fs.mkdirSync(path.dirname(stockPath()), { recursive: true });
  overwriteTextFile(stockPath(), JSON.stringify({ version: 1, sheets: list }));
  return list;
}

// One native cutout fill; main/workers/cutout-worker.js checks the result.
function runCutout(executable, request) {
  return new Promise(resolve => {
    const worker = new Worker(path.join(__dirname, '../workers/cutout-worker.js'), { workerData: { request, executable } });
    const timer = setTimeout(() => { worker.terminate(); resolve({ success: false }); }, 6000);
    worker.once('message', message => { clearTimeout(timer); resolve(message); });
    worker.once('error', () => { clearTimeout(timer); resolve({ success: false }); });
  });
}

// Fills the given stock sheets, in order and each up to its quantity, with
// the parts of payload (the engine's input). Answers one strip per filled
// copy, how many of each part went (used, by item id) and an input file for
// those strips' export. The engine wants its parts numbered from 0 without
// gaps, so the stock strips name part n as payload.items.length + n
// (stock_items), leaving 0… free for what the automatic sheet nests.
async function fillStock({ sheets, payload, spacing = 0, margin = 0, timeLimitSeconds = 60 }, { executable, supportsCutouts, isCancelled }) {
  const chosen = normalizeList(sheets);
  const items = (Array.isArray(payload?.items) ? payload.items : []).map(item => ({ ...item }));
  if (!chosen.length || !items.length) return { strips: [], used: {}, inputPath: null };
  if (!await supportsCutouts(executable)) {
    const error = new Error('Your sheets need an updated native engine');
    error.code = 'CUTOUT_UNSUPPORTED';
    throw error;
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-stock-'));
  const offset = items.length;
  const stockItems = payload.items.map(item => ({ ...item, id: item.id + offset }));
  const deadline = Date.now() + Math.max(10, Number(timeLimitSeconds) || 60) * 1000;
  const strips = [];
  const used = {};
  let copies = 0;
  for (const sheet of chosen) {
    for (let copy = 0; copy < sheet.quantity && copies < MAX_COPIES; copy++, copies++) {
      const remaining = items.filter(item => item.demand > 0);
      if (!remaining.length || isCancelled() || Date.now() >= deadline) break;
      const placements = await fillSheet(sheet, remaining, {
        spacing: Math.max(0, Number(spacing) || 0),
        margin: Math.max(0, Number(margin) || 0),
        runCutout: request => runCutout(executable, request),
        isCancelled,
        timeLimitMs: Math.min(20000, deadline - Date.now()),
      });
      // Nothing more fits on this sheet: its other copies won't take any either.
      if (!placements.length) break;
      placements.forEach(({ item_id: id }) => {
        items.find(item => item.id === id).demand -= 1;
        used[id] = (used[id] || 0) + 1;
      });
      const { json, strip } = stockStrip(sheet,
        placements.map(placement => ({ ...placement, item_id: placement.item_id + offset })), stockItems);
      const jsonPath = path.join(directory, `stock_${String(strips.length + 1).padStart(2, '0')}.json`);
      fs.writeFileSync(jsonPath, JSON.stringify(json));
      strips.push({ ...strip, index: strips.length, json_path: jsonPath });
    }
  }
  const inputPath = path.join(directory, 'input.json');
  fs.writeFileSync(inputPath, JSON.stringify({ ...payload, stock_items: stockItems }));
  return { strips, used, inputPath, offset };
}

// ipcMain and app come from the caller (sparrow.js), like the cutout IPC.
function registerSheetStockIpc({ ipcMain, app, resolveNativeExecutable, supportsCutouts }) {
  userDataPath = () => app.getPath('userData');
  let generation = 0;
  const reply = work => async (_event, ...args) => {
    try {
      return { success: true, ...(await work(...args)) };
    } catch (error) {
      return { success: false, error: error.message, errorCode: error.code };
    }
  };

  ipcMain.handle('sheet-stock-list', reply(() => ({ sheets: readStock() })));
  ipcMain.handle('sheet-stock-save', reply(({ sheets } = {}) => ({ sheets: writeStock(sheets) })));
  ipcMain.handle('sheet-stock-cancel', () => { generation++; return { success: true }; });
  ipcMain.handle('sheet-stock-fill', reply(request => {
    const started = generation;
    return fillStock(request || {}, {
      executable: resolveNativeExecutable('packing'),
      supportsCutouts,
      isCancelled: () => generation !== started,
    });
  }));
}

module.exports = { registerSheetStockIpc, fillStock };
