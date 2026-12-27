'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const NestSettings = require('../shared/settings');
const NestUnits = require('../shared/units');
const i18n = require('../shared/i18n').createI18n('en');
const t = i18n.t.bind(i18n);

function element() {
  return {
    dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(name, fn) { this[name] = fn; },
    querySelectorAll: () => [], querySelector: () => null, appendChild() {},
    setAttribute(name, value) { this[name] = value; }, removeAttribute(name) { delete this[name]; },
    focus() {}, contains: () => false,
  };
}

function loadRenderer(file, dom, electronAPI = {}) {
  const document = { getElementById: id => dom[id], querySelectorAll: () => [], createElement: element };
  const window = {
    document, electronAPI, NestSettings, NestUnits, NestI18n: { t, getLanguage: () => 'en' },
    NestHelpers: { escapeHtml: text => text }, addEventListener() {}, dispatchEvent() {},
  };
  const filename = require.resolve(file);
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    window, document, console, CustomEvent: class {},
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
  }, { filename });
  return window;
}

async function testSettings() {
  const field = (settingKey, type) => ({ ...element(), dataset: { settingKey }, type, min: '0', max: '' });
  const units = field('measurementSystem', 'select-one');
  const speed = field('cutSpeed', 'number');
  const currency = field('costCurrency', 'select-one');
  currency.options = [];
  currency.add = option => currency.options.push(option);
  const preset = {
    ...element(), options: ['0', '0.5', '2', 'custom'].map(value => ({ value, dataset: {} })),
    _syncCustomSelect() { this.visibleValue = this.value; },
  };
  preset.options[1].dataset.presetLabel = 'settings.pierceThinMetal';
  const dom = {
    openSettings: element(), closeSettings: element(), applySettings: element(), cancelSettings: element(),
    settingsModal: element(), pierceTimePreset: preset, pierceTimeCustom: element(),
    settingsFields: [units, speed, currency, field('pierceTime', 'number')],
  };
  const state = { settings: NestSettings.normalizeSettings({ measurementSystem: 'metric', cutSpeed: 200 }) };
  const window = loadRenderer('../renderer/views/settings-modal', dom);
  const modal = window.NestSettingsModal.createSettingsModal({ state, dom });
  modal.bind();
  modal.open();
  assert.ok(currency.options.some(option => option.value === 'EUR' && option.text.includes('€')));
  assert.ok(currency.options.some(option => option.value === 'SGD' && option.text === 'SGD (S$)'));
  preset.value = '2';
  preset.change();
  preset._syncCustomSelect();
  modal.close();
  modal.open();
  assert.equal(preset.visibleValue, '0.5', 'cancel restores the Linux trigger as well as the select');
  modal.applySettingsToDialog({ ...state.settings, pierceTime: 0.35 });
  assert.equal(preset.visibleValue, 'custom');
  assert.equal(dom.pierceTimeCustom.hidden, false);

  units.value = 'imperial';
  units.change();
  assert.equal(speed.value, '7.874');
  assert.match(preset.options[1].textContent, /0\.118 in/);
  assert.equal(speed.dataset.stepperStep, '1');
  currency.value = 'EUR';
  await modal.persistCurrentSettings();
  assert.equal(state.settings.cutSpeed, 200, 'saving the rounded display must preserve mm/min');
  assert.equal(state.settings.costCurrency, 'EUR');
  speed.value = '10';
  units.value = 'metric';
  units.change();
  assert.equal(speed.value, '254');
  assert.match(preset.options[1].textContent, /3 mm/);
  assert.equal(speed.dataset.stepperStep, '100');
  await modal.persistCurrentSettings();
  assert.equal(state.settings.cutSpeed, 254);

  // The remembered lead has no field here; saving the dialog keeps it.
  Object.assign(state.settings, { leadType: 'arc', leadLength: 4.5 });
  await modal.persistCurrentSettings();
  assert.deepEqual([state.settings.leadType, state.settings.leadLength], ['arc', 4.5]);
  const lead = ({ leadType, leadLength, matchIdentical }) => [leadType, leadLength, matchIdentical];
  assert.deepEqual(lead(NestSettings.normalizeSettings({})), ['', 3, false]);
  assert.deepEqual(lead(NestSettings.normalizeSettings({ leadType: 'none', leadLength: 0 })), ['', 3, false]);
}

// Capture the HTML passed to Electron without opening the system print dialog.
function createPrinter() {
  let print, html;
  class BrowserWindow {
    async loadURL(url) { html = decodeURIComponent(url.slice(url.indexOf(',') + 1)); }
    webContents = { executeJavaScript: async () => {}, print: (_, done) => done(true) };
    isDestroyed() { return false; }
    destroy() {}
  }
  const filename = require.resolve('../main/ipc/export-report');
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: mod, console, process,
    require(name) {
      if (name === 'electron') return { BrowserWindow, ipcMain: { handle: (_, fn) => { print = fn; } } };
      if (name === '../i18n') return { t, getLocalizationState: () => ({ language: 'en' }) };
      return createRequire(filename)(name);
    },
  }, { filename });
  mod.exports.registerExportReportIpc();
  return async payload => {
    const result = await print(null, payload);
    assert.ok(result.success, result.error);
    return html;
  };
}

async function testPrinting() {
  const markup = fs.readFileSync(require.resolve('../renderer/index.html'), 'utf8');
  const dom = Object.fromEntries([...markup.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, element()]));
  dom.openExportBtn = dom.openExport;
  dom.printReportBtn = dom.printReport;
  const state = {
    settings: NestSettings.normalizeSettings({
      cutSpeed: 254, pierceTime: 0.5, machineRate: 60, costCurrency: 'EUR', measurementSystem: 'imperial',
    }),
    sheets: [{ width: 80, height: 80 }],
    nestResult: { strips: [1, 2].map(() => ({ strip_width: 50, strip_height: 80, item_count: 1 })) },
  };
  let payload;
  const window = loadRenderer('../renderer/services/export-service', dom, {
    estimateCutLength: async () => ({ success: true, lengths: [254, 508], pierces: [1, 2] }),
    printSheetsReport: async data => { payload = data; return { success: true, canceled: true }; },
  });
  const service = window.NestExportService.createExportService({ state, dom, getCurrentNestingSettings: () => state.settings });
  service.bind();
  const open = async () => { dom.openExportBtn.click(); await new Promise(setImmediate); };
  const choose = async report => {
    dom.printReportBtn.click();
    assert.equal(dom.printMenu.hidden, false, 'with pricing, Print opens the report menu');
    await dom.printMenu.click({ target: { closest: () => ({ dataset: { report } }) } });
    assert.equal(dom.printMenu.hidden, true);
    await new Promise(setImmediate);
  };
  await open();
  assert.equal(dom.exportSummaryTimeItem.hidden, false);
  assert.equal(dom.exportSummaryTime.textContent, '3 min 2 s');
  dom.exportTableBody.change({ target: { closest: () => ({ dataset: { sheet: '0' } }), matches: () => true, checked: false } });
  assert.equal(dom.exportSummaryTime.textContent, '2 min 1 s');
  assert.match(dom.printReportBtn.innerHTML, /export-print-caret/);

  const print = createPrinter();
  await choose('estimate');
  assert.equal(payload.report, 'estimate');
  assert.equal(payload.strips.length, 1);
  assert.equal(payload.strips[0].sheet_number, 2);
  const estimate = await print(payload);
  assert.match(estimate, /Cut Cost Estimate/);
  assert.match(estimate, /2 min 1 s/);
  assert.match(estimate, /€2\.02/);
  assert.match(estimate, /€60\.00 per hour/);
  assert.match(estimate, /10 in\/min/);
  assert.match(estimate, /Basis of estimate/);

  await choose('sheets');
  assert.equal(payload.report, 'sheets');
  assert.equal(payload.cutCost.machineRate, undefined);
  assert.equal(payload.cutCost.costCurrency, undefined);
  const sheetReport = await print(payload);
  assert.match(sheetReport, /2 min 1 s/);
  assert.doesNotMatch(sheetReport, /Estimated cut cost|2\.02/);
  // A stale caller asking for the estimate without explicit consent gets no prices.
  const privateReport = await print({ ...payload, report: 'estimate', cutCost: { ...payload.cutCost, machineRate: 60 } });
  assert.doesNotMatch(privateReport, /Cut Cost Estimate|2\.02/);

  state.settings.costCurrency = 'SGD';
  await open();
  await choose('estimate');
  assert.ok((await print(payload)).includes('S$2.02'));

  // Without a rate, Print prints the sheet report straight away.
  state.settings.machineRate = 0;
  await open();
  assert.doesNotMatch(dom.printReportBtn.innerHTML, /export-print-caret/);
  dom.printReportBtn.click();
  await new Promise(setImmediate);
  assert.notEqual(dom.printMenu.hidden, false);
  assert.equal(payload.report, 'sheets');
  assert.equal(dom.exportSummaryTimeItem.hidden, false);
  state.settings.cutSpeed = 0;
  await open();
  assert.equal(dom.exportSummaryTimeItem.hidden, true);

  state.settings.measurementSystem = 'metric';
  state.sheets = [];
  const rows = [];
  dom.exportTableBody.appendChild = row => rows.push(row.innerHTML);
  state.nestResult = { strips: [2000, 2000, 2000, 1000, 6000].map((length, index) => ({
    stock_id: 's' + index, sheet_width: length, strip_width: length, strip_height: 1250, item_count: 1,
  })) };
  await open();
  assert.equal(rows.length, 5);
  state.nestResult.strips.forEach((strip, i) => assert.ok(rows[i].includes(`1250 × ${strip.sheet_width} mm`)));
  state.sheets = [{ height: 900 }];
  state.nestResult = { strips: [state.nestResult.strips[0]] };
  await open();
  assert.equal(dom.exportSingleSize.textContent, '1250 × 2000 mm', 'stock size overrides the automatic sheet');
  delete state.nestResult.strips[0].strip_height;
  await open();
  assert.equal(dom.exportSingleSize.textContent, '900 × 2000 mm', 'legacy results use the configured height');

  // Matching comes from the Machine setting for every sheet with cut options.
  const cam = { leadType: 'arc', leadLength: 3 };
  state.nestResult = { strips: [{ strip_width: 50, strip_height: 80, item_count: 1, cam },
    { strip_width: 50, strip_height: 80, item_count: 1 }] };
  for (const matchIdentical of [true, false]) {
    state.settings.matchIdentical = matchIdentical;
    await open();
    dom.printReportBtn.click();
    await new Promise(setImmediate);
    assert.equal(payload.strips[0].cam.matchIdentical, matchIdentical);
    assert.equal(payload.strips[1].cam, undefined);
  }
  assert.deepEqual(cam, { leadType: 'arc', leadLength: 3 }, 'the sheet itself is unchanged');
}

testSettings().then(testPrinting).then(() => console.log('cut estimate settings and print flow passed'));
