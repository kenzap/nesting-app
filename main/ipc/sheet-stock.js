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
const { stockSlots, automaticSlots, runStockBarriers } = require('../utils/stock-barriers');
const { supportsStockBarriers } = require('./cutouts');
const { normalizeList } = require('../../shared/sheet-stock');
const { onStock, transform } = require('../../shared/placement-editor');

const MAX_COPIES = 200;
const PREVIEW_INTERVAL_MS = 200;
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

// Fills the given stock sheets, each up to its quantity, with
// the parts of payload (the engine's input). Answers one strip per filled
// copy, how many of each part went (used, by item id) and an input file for
// those strips' export. The engine wants its parts numbered from 0 without
// gaps, so the stock strips name part n as payload.items.length + n
// (stock_items), leaving 0… free for what the automatic sheet nests.
async function fillStock({ sheets, payload, spacing = 0, margin = 0, timeLimitSeconds = 60 }, { executable, supportsCutouts, isCancelled, onProgress, onStarted }) {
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
  function buildStrip(sheet, placed) {
    return stockStrip(sheet, placed.map(p => ({ ...p, item_id: p.item_id + offset })), stockItems);
  }
  function saveStrip(sheet, placements, snapshot) {
    if (sheet.outline) {
      for (const p of placements) {
        if (!onStock(transform(items[p.item_id].shape.data, p), sheet)) {
          throw new Error('Placement outside DXF stock material');
        }
      }
    }
    for (const { item_id: id } of placements) {
      items.find(item => item.id === id).demand -= 1;
      used[id] = (used[id] || 0) + 1;
    }
    const { json, strip } = snapshot || buildStrip(sheet, placements);
    const jsonPath = path.join(directory, `stock_${String(strips.length + 1).padStart(2, '0')}.json`);
    // Unlike automatic strips, stock coordinates already include the margin.
    json.stock_margin = strip.stock_margin = sheet.outline ? 0 : margin;
    strip.stock_placements = json.solution.layout.placed_items;
    if (sheet.outline) {
      json.stock_shape = strip.stock_shape = { outline: sheet.outline, voids: sheet.voids };
    }
    fs.writeFileSync(jsonPath, JSON.stringify(json));
    strips.push({ ...strip, index: strips.length, json_path: jsonPath });
  }
  margin = Math.max(0, Number(margin) || 0);
  spacing = Math.max(0, Number(spacing) || 0);
  const demand = items.reduce((n, item) => n + item.demand, 0);
  const slots = stockSlots(chosen, margin, demand, MAX_COPIES);
  const mixedWidths = slots.some(s => s.height !== slots[0].height);
  const irregular = slots.some(s => s.kind === 'dxf');
  const barriers = slots.length && await supportsStockBarriers(executable, mixedWidths, irregular);
  if (barriers && !isCancelled()) {
    const extra = automaticSlots(slots, payload, margin, demand, MAX_COPIES);
    if (extra.length && await supportsStockBarriers(executable, mixedWidths || extra[0].height !== slots[0].height, irregular, true)) {
      slots.push(...extra);
    }
    const plan = await runStockBarriers({
      directory, executable, slots, items, margin, spacing, isCancelled, onStarted, settings: payload.settings || {},
      seconds: Math.max(1, Math.ceil(Number(timeLimitSeconds) || 60)),
      preview: onProgress && (sheets => {
        const frames = sheets.map(({ sheet, placements }, index) => ({
          ...buildStrip(sheet, placements).strip, index, is_preview: true,
        }));
        onProgress({ strips: frames, is_preview: true });
      }),
    });
    for (const { sheet, placements } of plan) saveStrip(sheet, placements);
  }
  let copies = 0;
  for (const sheet of barriers ? [] : chosen) {
    for (let copy = 0; copy < sheet.quantity && copies < MAX_COPIES; copy++, copies++) {
      const remaining = items.filter(item => item.demand > 0);
      if (!remaining.length || isCancelled() || Date.now() >= deadline) break;
      // Only send the changing sheet. Reuse its last snapshot for export if
      // nothing else fitted, and flush any skipped batch before the next copy.
      let snapshot;
      let nextPreview = 0;
      function preview(placed) {
        snapshot = buildStrip(sheet, placed);
        onProgress({ ...snapshot.strip, index: strips.length, is_preview: true });
        nextPreview = Date.now() + PREVIEW_INTERVAL_MS;
      }
      const placements = await fillSheet(sheet, remaining, {
        spacing, margin,
        runCutout: request => runCutout(executable, request),
        isCancelled,
        onProgress: placed => {
          if (onProgress && Date.now() >= nextPreview) preview(placed);
        },
        timeLimitMs: Math.min(20000, deadline - Date.now()),
      });
      // Nothing more fits on this sheet: its other copies won't take any either.
      // After Stop, what is on this sheet stays; the loops above start no other.
      if (!placements.length) break;
      if (onProgress && snapshot?.strip.item_count !== placements.length) preview(placements);
      saveStrip(sheet, placements, snapshot);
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
  const reply = work => async (event, ...args) => {
    try {
      return { success: true, ...(await work(event, ...args)) };
    } catch (error) {
      return { success: false, error: error.message, errorCode: error.code };
    }
  };

  ipcMain.handle('sheet-stock-list', reply(() => ({ sheets: readStock() })));
  ipcMain.handle('sheet-stock-save', reply((_event, { sheets } = {}) => ({ sheets: writeStock(sheets) })));
  ipcMain.handle('sheet-stock-cancel', () => { generation++; return { success: true }; });
  ipcMain.handle('sheet-stock-fill', reply((event, request, requestId) => {
    const started = generation;
    const send = requestId == null ? undefined : progress => {
      if (!event.sender.isDestroyed() && generation === started) event.sender.send('sheet-stock-progress', requestId, progress);
    };
    return fillStock(request || {}, {
      executable: resolveNativeExecutable('packing'),
      supportsCutouts,
      isCancelled: () => generation !== started,
      onProgress: send,
      onStarted: budget => send?.({ phase: 'stock-started', budget }),
    });
  }));
}

module.exports = { registerSheetStockIpc, fillStock };
