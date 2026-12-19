'use strict';

// Live polling: changed preview files are re-read, logs are only sent with a
// failure, and intermediate solutions are removed once the final layout exists.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '..');
const sourcePath = path.join(root, 'main/ipc/sparrow.js');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'live-polling-test-'));

function load() {
  const handlers = new Map();
  const children = [];
  const realRequire = createRequire(sourcePath);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(sourcePath, 'utf8'), {
    module, __dirname: path.dirname(sourcePath), setTimeout,
    console: { info() {}, warn() {} },
    process: { platform: 'win32', resourcesPath: temp, argv: [], env: {} },
    require(name) {
      if (name === 'electron') return {
        app: { isPackaged: false, on() {}, getPath: () => temp },
        ipcMain: { handle: (key, fn) => handlers.set(key, fn) },
      };
      if (name === 'child_process') return {
        execFile: (file, args, options, callback) => callback(null, '--stop-file'),
        spawn() {
          const child = new EventEmitter();
          child.stdout = new EventEmitter();
          child.stderr = new EventEmitter();
          child.kill = () => true;
          children.push(child);
          return child;
        },
      };
      if (name === '../utils/temp-retention') return { cleanupTempArtifacts() {} };
      if (name === './cutouts') return { registerCutoutIpc() {}, supportsCutouts: async () => false };
      if (name === '../utils/diagnostics') return { logDiagnostic() {}, stderrTail: text => text.slice(-100) };
      return realRequire(name);
    },
  });
  module.exports.registerSparrowIpc();
  return { handlers, children };
}

const svg = n => `<svg>${'<use href="#item_0"/>'.repeat(n)}</svg>`;
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

(async () => {
  try {
    const { handlers, children } = load();
    const payload = { name: 'job', items: [], sheets: [{ width: 300, height: 300 }], settings: { sheetMargin: 2 } };
    const run = await handlers.get('run-sparrow')(null, payload);
    assert.equal(run.success, true, run.error);
    const child = children[0];
    const poll = () => handlers.get('poll-sparrow')(null, run.runId);

    const live = path.join(run.runDir, 'output', 'sols_job', 'strip_01', '1.svg');
    write(live, svg(1));
    child.stdout.emit('data', Buffer.from('[EXPL] starting optimization\n'));
    let result = await poll();
    assert.equal(result.status, 'running');
    assert.equal(result.optimizing, true);
    assert.equal(result.stdout, '', 'logs are not copied on every poll');
    assert.equal(result.summary.strips[0].item_count, 1);
    assert.equal(result.summary.sheet_width, 300, 'sheet metadata comes from the run input');
    assert.equal(result.summary.sheet_margin, 2);

    write(live, svg(3));
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(live, later, later);
    result = await poll();
    assert.equal(result.summary.strips[0].item_count, 3, 'a rewritten preview is read again');

    const finalDir = path.join(run.runDir, 'output', 'final_job');
    write(path.join(finalDir, 'strip_01.svg'), svg(4));
    write(path.join(finalDir, 'summary.json'), JSON.stringify({
      strip_count: 1,
      strips: [{ index: 1, svg_path: 'output/final_job/strip_01.svg', json_path: 'output/final_job/strip_01.json' }],
    }));
    child.emit('close', 0, null);
    result = await poll();
    assert.equal(result.status, 'completed');
    assert.equal(result.summary.strips[0].is_preview, false);
    assert.equal(result.summary.strips[0].svg, svg(4));
    for (let i = 0; i < 50 && fs.existsSync(path.dirname(path.dirname(live))); i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(!fs.existsSync(path.dirname(path.dirname(live))), 'intermediate solutions are removed');
    assert.ok(fs.existsSync(path.join(finalDir, 'strip_01.svg')), 'the final layout is kept');

    const failed = await handlers.get('run-sparrow')(null, { ...payload, name: 'broken' });
    children[1].stderr.emit('data', Buffer.from('x'.repeat(500) + 'boom'));
    children[1].emit('close', 1, null);
    result = await handlers.get('poll-sparrow')(null, failed.runId);
    assert.equal(result.status, 'error');
    assert.match(result.stderr, /boom$/, 'a failure carries the log tail');
    assert.ok(result.stderr.length <= 100);
    console.log('Live polling: cached preview reads, sheet metadata, log tails on failure, and intermediate cleanup passed.');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
