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
    querySelectorAll: () => [], appendChild() {},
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
    openSettings: element(), closeSettings: element(), applySettings: element(), resetSettings: element(),
    settingsModal: element(), pierceTimePreset: preset, pierceTimeCustom: element(),
    settingsFields: [units, speed, currency, field('pierceTime', 'number')],
  };
  const state = { settings: NestSettings.normalizeSettings({ measurementSystem: 'metric', cutSpeed: 200 }) };
  const window = loadRenderer('../renderer/views/settings-modal', dom);
  const modal = window.NestSettingsModal.createSettingsModal({ state, dom });
  modal.bind();
  modal.open();
  assert.ok(currency.options.some(option => option.value === 'EUR' && option.text.includes('€')));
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
  await open();
  assert.equal(dom.exportSummaryTime.textContent, '3 min 2 s');
  assert.equal(dom.exportSummaryCost.textContent, '€3.03');
  assert.match(dom.estimateInputs.textContent, /10 in\/min/);
  assert.match(dom.estimateInputs.textContent, /30 in/);
  assert.match(dom.estimateRate.textContent, /€60\.00/);
  assert.equal(dom.printIncludeCost.checked, false);
  dom.exportTableBody.change({ target: { closest: () => ({ dataset: { sheet: '0' } }), matches: () => true, checked: false } });
  assert.equal(dom.exportSummaryTime.textContent, '2 min 1 s');
  assert.equal(dom.exportSummaryCost.textContent, '€2.02');
  const print = createPrinter();
  dom.printIncludeCost.checked = true;
  await dom.printReportBtn.click();
  const report = await print(payload);
  assert.equal(payload.strips.length, 1);
  assert.equal(payload.strips[0].sheet_number, 2);
  assert.match(report, /Estimated cut time/);
  assert.match(report, /Estimated cut cost/);
  assert.ok(report.includes(dom.exportSummaryTime.textContent));
  assert.ok(report.includes(dom.exportSummaryCost.textContent));

  assert.equal(dom.printIncludeCost.checked, false);
  await dom.printReportBtn.click();
  assert.equal(payload.cutCost.machineRate, undefined);
  assert.equal(payload.cutCost.costCurrency, undefined);
  // A stale caller supplying a rate without explicit consent must also omit the price.
  payload.cutCost.machineRate = 60;
  const privateReport = await print(payload);
  assert.match(privateReport, /2 min 1 s/);
  assert.doesNotMatch(privateReport, /Estimated cut cost|2\.02/);
  state.settings.machineRate = 0;
  await open();
  assert.equal(dom.printCostOption.hidden, true);
  assert.equal(dom.exportSummaryCostItem.hidden, true);
  state.settings.cutSpeed = 0;
  await open();
  assert.equal(dom.exportEstimate.hidden, true);
}

testSettings().then(testPrinting).then(() => console.log('cut estimate settings and print flow passed'));
