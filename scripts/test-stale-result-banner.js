const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const listeners = {};
const window = {
  NestI18n: { t: (_, { count }) => count + ' parts' },
  addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
  fire(type) { (listeners[type] || []).forEach(fn => fn()); },
};
const context = vm.createContext({ window });
for (const file of ['renderer/helpers.js', 'renderer/views/stale-result-banner.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
}
const { partsSignature, totalPartCount } = window.NestHelpers;

// The signature follows what a run would nest: visible shape quantities,
// hidden shapes, and files added or removed. Unparsed files count by file qty.
const files = () => [
  { id: 'a', shapes: [{ qty: 3 }, { qty: 1, visible: false }] },
  { id: 'b', qty: 2 },
];
const base = partsSignature(files());
assert.equal(partsSignature(files()), base, 'same parts, same signature');
assert.equal(partsSignature(files(), 'original'), base, 'legacy jobs default to original only');
const more = files(); more[0].shapes[0].qty = 4;
assert.notEqual(partsSignature(more), base, 'a quantity change is a different job');
const shown = files(); shown[0].shapes[1].visible = true;
assert.notEqual(partsSignature(shown), base, 'showing a hidden shape is a different job');
assert.notEqual(partsSignature(files().slice(1)), base, 'removing a file is a different job');
assert.equal(totalPartCount(files()), 5, 'total counts visible shapes plus unparsed file quantities');
assert.equal(totalPartCount([]), 0);

// The notice shows only while a finished layout is on screen and the parts
// list no longer matches the run that made it. There are two copies: the
// status bar's and the export dialog's (which closes before re-nesting).
const startClicks = [];
function fakeNotice(inModal) {
  const labels = { '.stale-result-before': {}, '.stale-result-after': {} };
  const counts = { querySelector: key => labels[key] };
  const notice = {
    hidden: true, labels, counts, modal: inModal ? { classList: { remove: name => { notice.closed = name; } } } : null,
    rerun: { addEventListener: (type, fn) => { notice.click = fn; } },
    querySelector: key => key === '.stale-result-counts' ? counts : notice.rerun,
    closest: () => notice.modal,
  };
  return notice;
}
const bar = fakeNotice(false);
const exportNotice = fakeNotice(true);
const statusbarClasses = new Set();
const state = { files: files(), status: 'done', nestResult: { strips: [] }, nestPartsSignature: base, nestPartCount: 5 };
const dom = {
  staleResultNotices: [bar, exportNotice],
  canvasStatusbar: { classList: { toggle: (name, on) => (on ? statusbarClasses.add(name) : statusbarClasses.delete(name)) } },
  startBtn: { disabled: false, click: () => startClicks.push(1) },
};
let kerf = null;
window.NestStaleResultBanner.createStaleResultBanner({ state, dom, getKerf: () => kerf }).bind();
assert.equal(bar.hidden, true, 'matching layout: no notice');
state.settings = { mirrorMode: 'both' };
window.fire('nest-parts-changed');
assert.equal(bar.hidden, false, 'global mirroring changes require re-nesting');
assert.equal(bar.counts.hidden, true, 'quantities have not changed');
state.settings.mirrorMode = 'original';
window.fire('nest-parts-changed');
assert.equal(bar.hidden, true, 'restoring the previous mode clears the warning');
assert.equal(statusbarClasses.has('stale'), false);

state.files[0].shapes[0].qty = 9;
window.fire('nest-parts-changed');
for (const notice of [bar, exportNotice]) {
  assert.equal(notice.hidden, false, 'changed quantity: both notices show');
  assert.equal(notice.counts.hidden, false);
  assert.equal(notice.labels['.stale-result-before'].textContent, '5');
  assert.equal(notice.labels['.stale-result-after'].textContent, '11 parts');
}
assert.equal(statusbarClasses.has('stale'), true, 'the status bar stats dim');
state.files = [{ id: 'other', qty: 5 }];
window.fire('nest-parts-changed');
assert.equal(bar.hidden, false);
assert.equal(bar.counts.hidden, true, 'same total with different files needs no count comparison');
state.files = [];
window.fire('nest-parts-changed');
assert.equal(bar.rerun.disabled, true);
state.files = files();

state.files[0].shapes[0].qty = 3;
window.fire('nest-parts-changed');
assert.equal(bar.hidden, true, 'changing it back hides the notice');
assert.equal(exportNotice.hidden, true);
assert.equal(statusbarClasses.has('stale'), false);

state.files[0].shapes[0].qty = 9;
state.status = 'running';
window.fire('nest-status-changed');
assert.equal(bar.hidden, true, 'hidden while a run is in progress');

state.status = 'done';
state.nestResult = null;
window.fire('nest-canvas-rendered');
assert.equal(bar.hidden, true, 'hidden when there is no layout');

state.nestResult = { strips: [] };
window.fire('nest-canvas-rendered');
assert.equal(bar.hidden, false);
assert.equal(bar.rerun.disabled, false);
bar.click();
assert.equal(startClicks.length, 1, 'Re-nest starts a run');
exportNotice.click();
assert.equal(exportNotice.closed, 'open', 'Re-nest from the export dialog closes it first');
assert.equal(startClicks.length, 2);
dom.startBtn.disabled = true;
bar.click();
assert.equal(startClicks.length, 2, 'Re-nest does nothing while Run is unavailable');

// Another kerf: the outlines were nested for the old one.
dom.startBtn.disabled = false;
state.files = files();
for (const [nested, now, stale] of [['null', null, false], ['null', { width: .2, by: 'kenzap' }, true],
  [JSON.stringify({ width: .2, by: 'kenzap' }), { width: .2, by: 'kenzap' }, false], [JSON.stringify({ width: .2, by: 'kenzap' }), { width: .2, by: 'software' }, true],
  [JSON.stringify({ width: .2, by: 'kenzap' }), undefined, false]]) {
  state.nestKerf = nested;
  kerf = now;
  window.fire('nest-machine-changed');
  assert.equal(bar.hidden, !stale, `${nested} → ${JSON.stringify(now)}`);
}

console.log('Stale result notice: signature changes, kerf, totals, both copies, status bar dimming, runs and missing layouts, and Re-nest passed.');
