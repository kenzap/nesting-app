'use strict';
// The figures beside the run status: elapsed time, then sheets, material use
// and duration. The canvas view's own maths supplies the material use.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const en = JSON.parse(read('shared/locales/en/translation.json'));
function t(key, params = {}) {
  const find = name => name.split('.').reduce((node, part) => node?.[part], en);
  const text = find(key) ?? find(`${key}_${params.count === 1 ? 'one' : 'other'}`);
  assert.equal(typeof text, 'string', `missing string ${key}`);
  return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(params[name]));
}

const listeners = {};
let timers = 0;
const window = {
  NestI18n: { t },
  NestUnits: require('../shared/units'),
  addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
  fire(type, detail) { (listeners[type] || []).forEach(fn => fn({ detail })); },
};
const context = vm.createContext({ window, setInterval: () => { timers += 1; return 1; }, clearInterval: () => { timers -= 1; } });
vm.runInContext(read('renderer/views/run-countdown.js'), context);
vm.runInContext(read('renderer/views/run-summary.js'), context);

const state = { status: 'idle', nestResult: null };
const statusDetail = { textContent: '' };
const statusChip = { title: '', removeAttribute() { this.title = ''; } };
let clock = 5_000;
let use = 0.8241;
window.NestRunSummary.createRunSummary({ state, dom: { statusChip, statusDetail }, materialUse: () => use, now: () => clock }).bind();
const status = value => { state.status = value; window.fire('nest-status-changed'); };

status('idle');
assert.equal(statusDetail.textContent, '', 'nothing to report yet');

status('running');
assert.equal(statusDetail.textContent, '0:00 elapsed');
clock += 18_900;
status('running');
assert.equal(statusDetail.textContent, '0:18 elapsed', 'repeated status updates do not restart the clock');
assert.equal(timers, 1);
state.nestResult = { is_preview: true, strips: [{}] };
window.fire('nest-canvas-rendered');
assert.equal(statusDetail.textContent, '0:18 elapsed', 'previews leave the clock alone');

clock += 53_400;
state.nestResult = { strips: [{}, {}, {}, {}] };
status('done');
assert.equal(timers, 0);
assert.equal(statusDetail.textContent, '4 sheets · 82% · 1:12');
assert.equal(statusChip.title, '4 sheets · Utilization: 82.4% · 1:12 elapsed');
clock += 60_000;
use = 0.5;
state.nestResult = { strips: [{}] };
window.fire('nest-canvas-rendered');
assert.equal(statusDetail.textContent, '1 sheet · 50% · 1:12', 'edits change the figures, not the duration');
use = null;
window.fire('nest-canvas-rendered');
assert.equal(statusDetail.textContent, '1 sheet · 1:12', 'an unknown material use is left out');

status('running');
assert.equal(statusDetail.textContent, '0:00 elapsed', 'the next run starts from zero');
status('error');
assert.equal(statusDetail.textContent, '');
assert.equal(statusChip.title, '');

// Material use weighs each sheet by its area.
const source = read('renderer/views/canvas-view.js');
const functions = ['materialUse', 'displayStripDensity', 'displayStripWidth', 'stripSheetConfig', 'currentSheetConfig'].map(name => {
  const start = source.indexOf(`    function ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n    }\n', start) + 7);
}).join('\n');
const canvas = { state: { sheets: [], nestResult: null }, getCurrentNestingSettings: () => ({ sheetMargin: 0 }) };
vm.runInNewContext(functions, canvas);
const sheet = (width, height, density) => ({ sheet_width_mode: 'fixed', sheet_width: width, strip_width: width, strip_height: height, sheet_margin: 0, density });
canvas.state.nestResult = { strips: [sheet(1000, 1000, 0.9), sheet(100, 1000, 0.1)] };
assert.ok(Math.abs(canvas.materialUse() - 910 / 1100) < 1e-9);
canvas.state.nestResult = { strips: [sheet(1000, 1000, 0.9), sheet(100, 1000, undefined)] };
assert.equal(canvas.materialUse(), null);

// The choice between the detailed and the compact display is a saved setting.
const { normalizeSettings } = require('../shared/settings');
assert.equal(normalizeSettings({}).runStatusStyle, 'detailed');
assert.equal(normalizeSettings({ runStatusStyle: 'compact' }).runStatusStyle, 'compact');
assert.equal(normalizeSettings({ runStatusStyle: 'other' }).runStatusStyle, 'detailed');

console.log('Run summary: elapsed time, results, edits, next run, errors and material use passed.');
