'use strict';

// Parallel attempts: one engine per seed, the run ends when all have exited,
// and the best complete layout wins.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { normalizeSettings } = require('../shared/settings');

// 'auto' survives normalization; numbers are clamped to 1-8.
assert.deepEqual(['auto', '3', 99, 0].map(v => normalizeSettings({ parallelAttempts: v }).parallelAttempts), ['auto', 3, 8, 1]);
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '..');
const sourcePath = path.join(root, 'main/ipc/sparrow.js');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-attempts-test-'));

const handlers = new Map();
const spawned = [];
const realRequire = createRequire(sourcePath);
const sandboxModule = { exports: {} };
vm.runInNewContext(fs.readFileSync(sourcePath, 'utf8'), {
  module: sandboxModule, __dirname: path.dirname(sourcePath), setTimeout,
  console: { info() {}, warn() {} },
  process: { platform: 'win32', resourcesPath: temp, argv: [], env: {} },
  require(name) {
    if (name === 'electron') return {
      app: { isPackaged: false, on() {}, getPath: () => temp },
      ipcMain: { handle: (key, fn) => handlers.set(key, fn) },
    };
    if (name === 'child_process') return {
      execFile: (file, args, options, callback) => callback(null, '--stop-file'),
      spawn(file, args, options) {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.killed = [];
        child.kill = signal => { child.killed.push(signal); return true; };
        spawned.push({ child, args, cwd: options.cwd });
        return child;
      },
    };
    if (name === '../utils/temp-retention') return { cleanupTempArtifacts() {} };
    if (name === '../utils/diagnostics') return { logDiagnostic() {}, stderrTail: text => text };
    if (name === './cutouts') return { registerCutoutIpc() {}, supportsCutouts: async () => false };
    return realRequire(name);
  },
});
sandboxModule.exports.registerSparrowIpc();

function writeFinal(dir, widths) {
  const finalDir = path.join(dir, 'output', 'final_job');
  fs.mkdirSync(finalDir, { recursive: true });
  const strips = widths.map((width, i) => {
    const svgPath = `output/final_job/strip_0${i + 1}.svg`;
    fs.writeFileSync(path.join(dir, svgPath), `<svg data-width="${width}"/>`);
    return { index: i + 1, svg_path: svgPath, json_path: svgPath.replace('.svg', '.json'), strip_width: width, item_count: i ? 1 : 3 - (widths.length - 1) };
  });
  fs.writeFileSync(path.join(finalDir, 'summary.json'), JSON.stringify({ max_strip_length: 300, strip_count: strips.length, strips }));
}

const arg = (args, flag) => args[args.indexOf(flag) + 1];

(async () => {
  try {
    const payload = { name: 'job', items: [{ id: 0, demand: 3 }], sheets: [{ width: 300, height: 300 }] };
    const run = await handlers.get('run-sparrow')(null, payload, { parallelAttempts: 3, rngSeed: 42, workers: 2 });
    assert.equal(run.success, true, run.error);
    assert.equal(spawned.length, 3, 'one engine per attempt');
    assert.deepEqual(spawned.map(s => arg(s.args, '--rng-seed')), ['42', '43', '44']);
    assert.equal(new Set(spawned.map(s => arg(s.args, '--input'))).size, 3, 'each attempt has its own input and folder');
    assert.equal(new Set(spawned.map(s => arg(s.args, '--stop-file'))).size, 1, 'one Stop reaches every attempt');
    spawned.forEach(s => {
      assert.equal(s.args.filter(a => a === '--rng-seed').length, 1);
      assert.equal(arg(s.args, '--workers'), '2');
      assert.ok(fs.existsSync(arg(s.args, '--input')));
    });

    writeFinal(spawned[0].cwd, [300, 240]);
    writeFinal(spawned[1].cwd, [300, 300, 10]);
    writeFinal(spawned[2].cwd, [131, 300]);
    spawned[0].child.emit('close', 0, null);
    spawned[1].child.emit('close', 0, null);
    let result = await handlers.get('poll-sparrow')(null, run.runId);
    assert.equal(result.status, 'running', 'the run lasts until every attempt has finished');

    spawned[2].child.emit('close', 0, null);
    result = await handlers.get('poll-sparrow')(null, run.runId);
    assert.equal(result.status, 'completed');
    assert.equal(result.runDir, spawned[2].cwd, 'fewest sheets, then the shortest last sheet, wins');
    assert.equal(result.inputPath, arg(spawned[2].args, '--input'));
    assert.deepEqual([...result.summary.strips].map(s => s.strip_width), [300, 131], 'the fullest sheet comes first');

    spawned.length = 0;
    const single = await handlers.get('run-sparrow')(null, payload, { rngSeed: 7 });
    assert.equal(spawned.length, 1, 'one attempt by default');
    assert.equal(arg(spawned[0].args, '--rng-seed'), '7');
    await handlers.get('stop-sparrow')(null, single.runId);
    spawned[0].child.emit('close', 0, null);
    assert.equal((await handlers.get('poll-sparrow')(null, single.runId)).status, 'stopped');
    console.log('Parallel attempts: seeds, separate folders, shared Stop, waiting for all, and best-layout selection passed.');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
