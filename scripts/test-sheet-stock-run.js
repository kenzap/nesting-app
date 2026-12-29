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
  const calls = { runs: [], fills: [], tones: [], shown: [], events: [] };
  const window = {
    NestI18n: { t: (key, vars) => (vars?.count !== undefined ? `${key}:${vars.count}` : key) },
    setInterval: fn => fn,
    setTimeout: fn => fn,
    dispatchEvent(event) {
      calls.events.push(event.type);
      if (event.type === 'nest-run-started') calls.budget = event.detail;
    },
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
  return { state, dom, calls, sheetStock, window };
}

(async () => {
  for (const end of ['done', 'stop', 'stopLayout', 'stopPart', 'error', 'automatic', 'stopHandoff']) {
    const { state, dom, calls, sheetStock, window } = setup({ automatic: end === 'automatic' || end === 'stopHandoff' });
    let finish, progress;
    sheetStock.fill = (_, options) => new Promise(resolve => {
      finish = resolve;
      progress = options.onProgress;
    });
    const run = dom.startBtn.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.events, ['nest-run-started', 'nest-run-optimizing']);
    const budget = { seconds: 30, earlyStop: true };
    progress({ phase: 'stock-started', budget });
    assert.equal(calls.budget, budget);
    assert.equal(state.nestResult, null, 'the clock starts before the first sheet');
    assert.deepEqual(calls.events.slice(-2), ['nest-run-started', 'nest-run-optimizing']);
    const frame = (index, count) => ({ index, stock_id: 's1', item_count: count, is_preview: true });
    progress(frame(0, 1));
    progress(frame(0, 2));
    progress(frame(1, 1));
    assert.equal(state.status, 'running');
    assert.equal(state.nestResult.is_preview, true);
    assert.equal(state.lastPlacementExportItems[2].name, 'a');
    assert.equal(state.nestResult.strips[0].item_count, 2);
    assert.deepEqual(calls.shown, [0, 0, 1]);
    state.activeStripIndex = 0;
    progress(frame(1, 2));
    assert.equal(calls.shown.at(-1), 0, 'stay on a manually selected tab');
    state.activeStripIndex = 1;
    progress({ is_preview: true, strips: [frame(0, 4)] });
    assert.equal(state.nestResult.strips.length, 1, 'a global plan can retire a sheet');
    assert.equal(state.activeStripIndex, 0);
    progress({ is_preview: true, strips: [frame(0, 2), frame(1, 2)] });
    assert.equal(calls.events.length, 4, 'preview updates never restart the clock');
    if (end.startsWith('stop') && end !== 'stopHandoff') {
      await dom.stopBtn.click();
      progress({ phase: 'stock-started', budget });
      assert.equal(calls.events.at(-1), 'nest-run-stopping');
      progress(frame(1, 3));
      assert.equal(state.nestResult.strips[1].item_count, 2);
    }
    const strips = [0, 1].map(index => ({ index, stock_id: 's1', item_count: 2 }));
    if (end === 'stopHandoff') window.electronAPI.pollSparrow = async () => ({ success: true, status: 'running' });
    finish(end === 'error' ? Promise.reject(new Error('fill failed')) : end === 'stop' ? { strips: [], used: {} }
      : { strips, used: end === 'stopPart' ? { 0: 3 } : { 0: 4, ...(end === 'stopLayout' ? { 1: items()[1].demand } : {}) } });
    await run;
    if (end === 'stopHandoff') {
      assert.equal(state.nestResult.is_preview, true);
      window.setTimeout = setImmediate;
      window.electronAPI.pollSparrow = async () => ({ success: true, status: 'stopped' });
      await dom.stopBtn.click();
      assert.equal(state.status, 'done', 'the finished sheets on hand stay when the automatic sheets are stopped');
      assert.equal(state.nestResult.strips.length, 2);
      assert.ok(!state.nestResult.is_preview && state.nestResult.strips.every(s => s.stock_id && !s.is_preview));
      assert.match(dom.nestStats.textContent, /stoppedPartial/);
    } else if (end === 'stopLayout' || end === 'stopPart') {
      assert.equal(state.status, 'done', 'Stop keeps the best layout so far');
      assert.equal(state.nestResult.strips.length, 2);
      assert.ok(!state.nestResult.is_preview, 'and it can be exported');
      assert.equal(dom.stopBtn.disabled, true);
      assert.equal(/stoppedPartial/.test(dom.nestStats.textContent || ''), end === 'stopPart', 'missing parts are named');
    } else if (end === 'stop' || end === 'error') {
      assert.equal(state.nestResult, null);
      assert.deepEqual(Object.keys(state.lastPlacementExportItems), ['0', '1']);
      assert.equal(state.status, end === 'stop' ? 'idle' : 'error');
    } else {
      assert.ok(!state.nestResult.strips[0].is_preview);
      assert.equal(state.nestResult.strips.length, end === 'automatic' ? 3 : 2);
      if (end === 'automatic') {
        assert.equal(state.lastPlacementExportItems[0].name, 'b');
        assert.equal(state.activeStripIndex, 2);
      } else {
        assert.equal(state.status, 'done');
        assert.ok(!state.nestResult.is_preview);
      }
    }
  }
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
    const strips = [
      { stock_id: 's1', stock_kind: 'size', item_count: 4 },
      { stock_kind: 'size', item_count: 2 },
    ];
    const { state, dom, calls } = setup({ used: { 0: 4, 1: 2 }, strips });
    await dom.startBtn.click();
    assert.equal(calls.runs.length, 0, 'a complete combined plan never starts another automatic run');
    assert.equal(state.status, 'done');
    assert.deepEqual(state.nestResult.strips, strips);
    assert.equal(state.lastPlacementExportItems[3].name, 'b', 'automatic sheets keep the combined export IDs');
  }
  {
    // Every part fitted on sheets on hand: no engine run.
    const { state, dom, calls } = setup({ used: { 0: 4, 1: 2 } });
    await dom.startBtn.click();
    assert.equal(calls.runs.length, 0);
    assert.equal(state.status, 'done');
    assert.equal(state.nestInputPath, '/tmp/stock/input.json', 'the export reads the stock input');
    assert.equal(state.nestRunId, null, 'no automatic engine run');
    assert.deepEqual(state.nestStockItems.map(item => item.id), [2, 3], 'editor uses stock placement IDs');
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
