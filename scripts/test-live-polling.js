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
  // Inspect retention and await cleanup deterministically in this VM only.
  vm.runInNewContext(fs.readFileSync(sourcePath, 'utf8') +
    '\nObject.assign(module.exports, { sparrowRuns, pruneIntermediateSolutions });', {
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
  return { handlers, children, ...module.exports };
}

const svg = n => `<svg>${'<use href="#item_0"/>'.repeat(n)}</svg>`;
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const placements = count => Array.from({ length: count }, () => ({ item_id: 0 }));

async function checkCleanup(prune) {
  const dir = path.join(temp, 'cleanup');
  const intermediate = path.join(dir, 'output', 'sols_job', '1.svg');
  const finalDir = path.join(dir, 'output', 'final_job');
  const summary = path.join(finalDir, 'summary.json');
  const strips = ['01', '02'].map(id => ({
    svg_path: `output/final_job/strip_${id}.svg`, json_path: `output/final_job/strip_${id}.json`, item_count: 1,
  }));
  const valid = JSON.stringify({ solution: { layout: { placed_items: placements(1) } } });
  const keep = async reason => {
    await prune(dir, 'job');
    assert.ok(fs.existsSync(intermediate), reason);
  };
  write(intermediate, svg(1));
  write(path.join(dir, strips[0].svg_path), svg(1));
  await keep('an SVG-only fallback is not a complete layout');
  write(summary, JSON.stringify({ strip_count: 2, strips }));
  write(path.join(dir, strips[0].json_path), valid);
  const secondSvg = path.join(dir, strips[1].svg_path);
  const secondJson = path.join(dir, strips[1].json_path);
  write(secondSvg, svg(1));
  await keep('missing second placement file');
  write(secondJson, '{');
  await keep('truncated placement JSON');
  write(secondJson, '{}');
  await keep('missing placement data');
  write(secondJson, JSON.stringify({ solution: { layout: { placed_items: placements(2) } } }));
  await keep('placement count disagrees with the summary');
  write(secondJson, valid);
  fs.unlinkSync(secondSvg);
  await keep('missing second SVG');
  write(secondSvg, '');
  await keep('empty second SVG');
  write(secondSvg, svg(1));
  write(summary, JSON.stringify({ strip_count: 2, strips: strips.slice(0, 1) }));
  await keep('summary omits a sheet');
  write(summary, JSON.stringify({ strip_count: 2, strips }));
  await prune(dir, 'job');
  assert.ok(!fs.existsSync(intermediate), 'all sheets ready');
  assert.ok(fs.existsSync(secondJson) && fs.existsSync(secondSvg));

  const unlimited = path.join(temp, 'unlimited');
  const preview = path.join(unlimited, 'output', 'sols_job', '1.svg');
  write(preview, svg(1));
  write(path.join(unlimited, 'output', 'final_job.svg'), svg(1));
  await prune(unlimited, 'job');
  assert.ok(fs.existsSync(preview), 'unlimited jobs also need placement JSON');
  write(path.join(unlimited, 'output', 'final_job.json'), JSON.stringify({ solution: { placed_items: placements(1) } }));
  await prune(unlimited, 'job');
  assert.ok(!fs.existsSync(preview), 'complete unlimited layout');
}

(async () => {
  try {
    const { handlers, children, sparrowRuns, pruneIntermediateSolutions } = load();
    await checkCleanup(pruneIntermediateSolutions);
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

    const job = sparrowRuns.get(run.runId);
    const other = path.join(path.dirname(live), '..', 'strip_02', '1.svg');
    write(other, svg(1));
    await poll();
    const unchanged = job.previewCache.get(other);
    assert.ok(unchanged);
    for (let i = 2; i <= 25; i++) {
      const latest = path.join(path.dirname(live), `${i}.svg`);
      write(latest, svg(i));
      result = await poll();
      assert.equal(result.summary.strips[0].item_count, i);
      assert.equal(job.previewCache.get(other), unchanged, 'unchanged sheet reused');
      assert.ok(job.previewCache.has(latest));
      assert.equal(job.previewCache.size, 3, 'only two current SVGs and the job input');
    }

    const finalDir = path.join(run.runDir, 'output', 'final_job');
    write(path.join(finalDir, 'strip_01.svg'), svg(4));
    write(path.join(finalDir, 'strip_01.json'), JSON.stringify({ solution: { layout: { placed_items: placements(4) } } }));
    write(path.join(finalDir, 'summary.json'), JSON.stringify({
      strip_count: 1,
      strips: [{ index: 1, svg_path: 'output/final_job/strip_01.svg', json_path: 'output/final_job/strip_01.json' }],
    }));
    child.emit('close', 0, null);
    result = await poll();
    assert.equal(job.previewCache, null, 'finished jobs release their preview cache');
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
