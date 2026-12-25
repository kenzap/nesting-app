const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const en = JSON.parse(fs.readFileSync(path.join(root, 'shared/locales/en/translation.json'), 'utf8'));

// English strings with {{param}} filled in, like i18next does.
function t(key, params = {}) {
  const text = key.split('.').reduce((node, part) => node?.[part], en);
  assert.equal(typeof text, 'string', `missing string ${key}`);
  return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(params[name]));
}

const listeners = {};
let intervals = 0;
const window = {
  NestI18n: { t },
  addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
  fire(type, detail) { (listeners[type] || []).forEach(fn => fn({ detail })); },
};
const context = vm.createContext({
  window,
  setInterval: () => ++intervals,
  clearInterval: () => {},
});
vm.runInContext(fs.readFileSync(path.join(root, 'renderer/views/run-countdown.js'), 'utf8'), context);
const { createRunCountdown, formatDuration } = window.NestRunCountdown;

assert.equal(formatDuration(42), '0:42');
assert.equal(formatDuration(41.2), '0:42', 'partial seconds round up, so the count starts at the full limit');
assert.equal(formatDuration(60), '1:00');
assert.equal(formatDuration(3725), '1:02:05');
assert.equal(formatDuration(-3), '0:00');

// A fake status chip: the dot, the label, classes and the title.
function classList() {
  const names = new Set();
  return {
    names,
    add: name => names.add(name),
    remove: name => names.delete(name),
    toggle: (name, on) => (on ? names.add(name) : names.delete(name)),
    contains: name => names.has(name),
  };
}
const style = {};
const dot = { classList: classList(), style: { setProperty: (k, v) => { style[k] = v; }, removeProperty: k => { delete style[k]; } } };
const label = { textContent: 'Running…' };
const chip = {
  classList: classList(),
  title: undefined,
  removeAttribute(name) { if (name === 'title') this.title = undefined; },
  querySelector: selector => (selector === '.status-dot' ? dot : label),
};
const state = { status: 'running' };
let clock = 1000;
const countdown = createRunCountdown({ state, dom: { statusChip: chip }, now: () => clock });
countdown.bind();

// Run pressed: the app prepares the job (setStatus('running') fires).
label.textContent = 'Running…';
window.fire('nest-status-changed');
assert.equal(label.textContent, 'Preparing…');
assert.equal(chip.title, undefined, 'no limit to show before the engine starts');
window.fire('nest-run-cutouts', { opening: 1 });
assert.equal(label.textContent, 'Preparing holes… 1');
window.fire('nest-run-cutouts', { opening: 2 });
label.textContent = 'Running…';
window.fire('nest-status-changed');
assert.equal(label.textContent, 'Preparing holes… 2', 'redrawing the chip preserves the current opening');
window.fire('nest-run-cutouts', { opening: 0 });
assert.equal(label.textContent, 'Preparing…', 'the hole message ends before solver setup');

window.fire('nest-run-started');
window.fire('nest-run-optimizing');
assert.equal(label.textContent, 'Running…', 'stock filling is visible before automatic nesting');
assert.equal(intervals, 0, 'sequential stock fills have no solver clock');
window.fire('nest-run-started', { seconds: 30, earlyStop: true });
window.fire('nest-run-optimizing');
assert.equal(label.textContent, '0:30 left');
clock += 3_000;
countdown.render();
assert.equal(label.textContent, '0:27 left', 'timed stock ticks independently of preview updates');
assert.equal(chip.title, 'Time limit 0:30 · may finish sooner');

// The engine starts, but sets up before it optimizes: still preparing, and
// its time limit is already running.
window.fire('nest-run-started', { seconds: 60, earlyStop: false });
window.fire('nest-run-cutouts', { opening: 3 });
assert.equal(label.textContent, 'Preparing…');
assert.ok(!chip.classList.contains('counting'));
assert.equal(chip.title, 'Time limit 1:00');
assert.equal(intervals, 1, 'automatic setup does not start an extra timer');

// A 10 s setup: counting starts at what is really left.
clock += 10_000;
window.fire('nest-run-optimizing');
assert.equal(label.textContent, '0:50 left');
assert.ok(chip.classList.contains('counting') && dot.classList.contains('timed'));
assert.equal(style['--run-progress'], '0.167turn', 'the pie already shows the setup time used');
assert.equal(intervals, 2, 'automatic nesting starts its own countdown');

clock += 8_400;
countdown.render();
assert.equal(label.textContent, '0:42 left');
assert.equal(style['--run-progress'], '0.307turn', 'the pie fills with elapsed time');

// setStatus('running') rewrites the label (polls, language change); the
// countdown draws over it again.
label.textContent = 'Running…';
window.fire('nest-status-changed');
assert.equal(label.textContent, '0:42 left');

// Budget spent: the engine is still writing its result.
clock += 42_000;
countdown.render();
assert.equal(label.textContent, 'Finishing…');
assert.ok(!chip.classList.contains('counting') && !dot.classList.contains('timed'));
assert.equal(style['--run-progress'], undefined);

// The run ends: the chip is setStatus()'s again.
state.status = 'done';
label.textContent = 'Complete';
window.fire('nest-status-changed');
assert.equal(label.textContent, 'Complete');
assert.equal(chip.title, undefined);

// A setup longer than the limit goes straight to "Finishing…".
state.status = 'running';
window.fire('nest-status-changed');
window.fire('nest-run-started', { seconds: 30, earlyStop: false });
clock += 45_000;
window.fire('nest-run-optimizing');
assert.equal(label.textContent, 'Finishing…');
state.status = 'done';
window.fire('nest-status-changed');

// Early stopping is mentioned in the tooltip; Stop says so in the chip.
state.status = 'running';
window.fire('nest-status-changed');
window.fire('nest-run-started', { seconds: 90, earlyStop: true });
window.fire('nest-run-optimizing');
assert.equal(chip.title, 'Time limit 1:30 · may finish sooner');
clock += 5_000;
window.fire('nest-run-stopping');
assert.equal(label.textContent, 'Stopping…');
assert.ok(!chip.classList.contains('counting'));
window.fire('nest-run-optimizing');
assert.equal(label.textContent, 'Stopping…', 'a late optimizing signal does not restart the count');
state.status = 'done';
window.fire('nest-status-changed');
assert.equal(chip.title, undefined);

// Stop while the app is still preparing: "Stopping…", no limit.
state.status = 'running';
window.fire('nest-status-changed');
window.fire('nest-run-cutouts', { opening: 1 });
window.fire('nest-run-stopping');
window.fire('nest-run-cutouts', { opening: 0 });
assert.equal(label.textContent, 'Stopping…');
assert.equal(chip.title, undefined);
state.status = 'idle';
label.textContent = 'Idle';
window.fire('nest-status-changed');
assert.equal(label.textContent, 'Idle');

// Signals with no run going on change nothing.
window.fire('nest-run-stopping');
window.fire('nest-run-started', { seconds: 60 });
window.fire('nest-run-optimizing');
assert.equal(label.textContent, 'Idle');

console.log('Run countdown: preparing, setup time counted, time left, pie progress, redraws, finishing, long setups, stopping, early-stop hint and cleanup passed.');
