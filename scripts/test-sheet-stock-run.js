'use strict';

// A run with sheets on hand (nesting-service.js): they take parts first,
// the engine gets the rest renumbered from 0, and without an automatic
// sheet the run ends on them, saying how many parts didn't fit.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../renderer/services/nesting-service.js'), 'utf8');
const helpersSource = fs.readFileSync(path.join(__dirname, '../renderer/helpers.js'), 'utf8');

const items = () => [
  { id: 0, demand: 4, shape: { data: [[0, 0], [10, 0], [10, 10]] } },
  { id: 1, demand: 2, shape: { data: [[0, 0], [20, 0], [20, 20]] } },
];

function setup({ automatic = true, used = {}, strips = [{ stock_id: 's1', item_count: 3 }], settings = {}, fillError = null } = {}) {
  const button = () => ({ disabled: false, classList: { add() {}, remove() {} },
    addEventListener(_, fn) { this.click = fn; } });
  const state = {
    status: 'idle', files: [{}],
    sheets: automatic ? [{ width: 400, height: 400, widthMode: 'fixed' }] : [],
    lastPlacementExportItems: { 0: { name: 'a' }, 1: { name: 'b' } },
  };
  const dom = { startBtn: button(), stopBtn: button(), nestStats: {} };
  const calls = { runs: [], fills: [], tones: [], shown: [] };
  const window = {
    NestI18n: { t: (key, vars) => (vars?.count !== undefined ? `${key}:${vars.count}` : key) },
    setInterval: fn => fn,
    setTimeout: fn => fn,
    dispatchEvent() {},
    electronAPI: {
      async runSparrow(payload) { calls.runs.push(payload); return { success: true, runId: 'run-1' }; },
      async pollSparrow() {
        return { success: true, status: 'running', summary: { strips: [{ index: 0, item_count: 3, sheet_width: 400 }] } };
      },
      async stopSparrow() { return { success: true }; },
    },
  };
  const sheetStock = {
    sheetsInUse: () => [{ id: 's1' }],
    fill(payload, options) {
      calls.fills.push({ payload, options });
      return fillError ? Promise.reject(new Error(fillError))
        : Promise.resolve({ strips, used, inputPath: '/tmp/stock/input.json' });
    },
    cancelFill() {},
  };
  const context = vm.createContext({ window, clearInterval() {},
    CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    console: { error() {}, warn() {}, debug() {}, groupCollapsed() {}, groupEnd() {} } });
  vm.runInContext(helpersSource, context);
  vm.runInContext(source, context);
  window.NestNestingService.createNestingService({ state, dom,
    getCurrentNestingSettings: () => settings,
    exportPlacementJSON: async () => ({
      payload: { settings, items: items(), sheets: automatic ? [{ width: 400, height: 400, width_mode: 'fixed' }] : [] },
    }),
    setStatus: status => { state.status = status; },
    setNestStatsTone: tone => calls.tones.push(tone),
    showNestResult: index => calls.shown.push(index),
    renderTabs() {}, syncExportButton() {},
    sheetStock,
  }).bind();
  return { state, dom, calls };
}

(async () => {
  {
    // Three of part 0 went onto a sheet on hand; the engine nests the rest.
    const { state, dom, calls } = setup({ used: { 0: 3 }, settings: { partSpacing: 2, sheetMargin: 5, timeLimit: 30 } });
    await dom.startBtn.click();
    assert.deepEqual(JSON.parse(JSON.stringify(calls.fills[0].options)), { spacing: 2, margin: 5, timeLimitSeconds: 30 });
    assert.equal(calls.runs.length, 1, 'the automatic sheet still runs');
    const run = calls.runs[0];
    assert.deepEqual(run.items.map(item => [item.id, item.demand]), [[0, 1], [1, 2]], 'what is left, numbered from 0');
    assert.deepEqual(run.stock_items.map(item => item.id), [2, 3], 'stock parts follow the engine numbering');
    assert.deepEqual(Object.keys(state.lastPlacementExportItems), ['0', '1', '2', '3']);
    assert.equal(state.lastPlacementExportItems[2].name, 'a', 'stock part 2 is source part 0');
    assert.equal(state.nestResult.strips[0].stock_id, 's1', 'sheets on hand come first');
    assert.equal(state.nestResult.strips.length, 2);
  }
  {
    // Every part fitted on sheets on hand: no engine run.
    const { state, dom, calls } = setup({ used: { 0: 4, 1: 2 } });
    await dom.startBtn.click();
    assert.equal(calls.runs.length, 0);
    assert.equal(state.status, 'done');
    assert.equal(state.nestInputPath, '/tmp/stock/input.json', 'the export reads the stock input');
    assert.equal(state.nestRunId, null, 'no engine run to edit');
    assert.deepEqual(calls.shown, [0]);
  }
  {
    // No automatic sheet: what is left stays unplaced, and the run says so.
    const { state, dom, calls } = setup({ automatic: false, used: { 0: 3 } });
    await dom.startBtn.click();
    assert.equal(calls.runs.length, 0);
    assert.equal(state.status, 'done');
    assert.equal(dom.nestStats.textContent, 'stock.notPlaced:3');
    assert.equal(calls.tones.at(-1), 'warning');
  }
  {
    // No automatic sheet and nothing fits.
    const { state, dom, calls } = setup({ automatic: false, strips: [], used: {} });
    await dom.startBtn.click();
    assert.equal(calls.runs.length, 0);
    assert.equal(state.status, 'error');
    assert.match(String(dom.nestStats.textContent), /stock\.noneFit/);
  }
  {
    // Mirror trials renumber parts: refused before anything is filled.
    const { state, dom, calls } = setup({ settings: { mirrorMode: 'both' } });
    await dom.startBtn.click();
    assert.equal(calls.fills.length, 0);
    assert.equal(calls.runs.length, 0);
    assert.equal(state.status, 'error');
    assert.match(String(dom.nestStats.textContent), /stock\.noMirrorTrials/);
  }
  {
    // A failed fill is reported, not skipped silently.
    const { state, dom, calls } = setup({ fillError: 'stock.engineMissing' });
    await dom.startBtn.click();
    assert.equal(calls.runs.length, 0);
    assert.equal(state.status, 'error');
    assert.match(String(dom.nestStats.textContent), /stock\.engineMissing/);
  }
  console.log('Sheet stock run: fill first, renumbered rest, stock-only finish, unplaced count and refusals passed.');
})().catch(error => { console.error(error); process.exit(1); });
