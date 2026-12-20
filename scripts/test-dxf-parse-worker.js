'use strict';

// parse-dxf parses in a worker thread and returns the same data as an inline parse.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { Worker } = require('node:worker_threads');
const { once } = require('node:events');
const { createDxfParsePool } = require('../main/utils/dxf-parse-pool');
const DxfParser = require('dxf-parser');

const handlers = new Map();
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { getPath: () => os.tmpdir(), isPackaged: false },
      dialog: {},
      shell: {},
      ipcMain: { handle: (name, fn) => handlers.set(name, fn), on() {} },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dxf-parse-worker-'));

async function checkPool(text) {
  const workers = [];
  let reads = 0;
  const pool = createDxfParsePool(async () => {
    reads++;
    return text;
  }, {
    idleMs: 100,
    createWorker() {
      const worker = new Worker(require.resolve('../main/workers/dxf-parse.js'));
      workers.push(worker);
      return worker;
    },
  });
  try {
    const batch = Array.from({ length: 10 }, (_, i) => pool.parse(i + '.dxf', null));
    assert.equal(reads, 2, 'queued requests must not read ahead');
    assert.equal(pool.parse('0.dxf', null), batch[0], 'share an active parse');
    assert.equal(pool.parse('9.dxf', null), batch[9], 'share a queued parse');
    const otherAccess = pool.parse('9.dxf', 'different bookmark');
    assert.notEqual(otherAccess, batch[9]);
    await Promise.all([...batch, otherAccess]);
    assert.equal(reads, 11);
    assert.equal(workers.length, 2, 'reuse both workers across the batch');

    // Keep the test alive while the pool's unreferenced idle timers expire.
    const timeout = setTimeout(() => assert.fail('workers did not retire'), 3000);
    try {
      await Promise.all(workers.filter(w => w.threadId !== -1).map(w => once(w, 'exit')));
    } finally {
      clearTimeout(timeout);
    }
    await pool.parse('0.dxf', null);
    assert.equal(workers.length, 3, 'restart on demand');
    assert.equal(reads, 12, 'completed results are not cached');
  } finally {
    pool.close();
  }
  await assert.rejects(pool.parse('0.dxf', null), /closed/);
}

async function checkRecovery(text) {
  let first = true;
  const pool = createDxfParsePool(async () => text, {
    createWorker() {
      if (!first) return new Worker(require.resolve('../main/workers/dxf-parse.js'));
      first = false;
      return new Worker('process.exit(1)', { eval: true });
    },
  });
  try {
    await assert.rejects(pool.parse('part.dxf', null), /exited/);
    assert.ok((await pool.parse('part.dxf', null)).success, 'replace a crashed worker');
  } finally {
    pool.close();
  }
}

(async () => {
  try {
    require('../main/ipc/files').registerFileIpc({ getMainWindow: () => null });
    const parse = handlers.get('parse-dxf');
    assert.ok(parse, 'parse-dxf handler registered');

    const lines = Array.from({ length: 2000 }, (_, i) => `0\nLINE\n8\nCUT\n10\n${i}\n20\n0\n11\n${i}\n21\n10\n`).join('');
    const text = `0\nSECTION\n2\nENTITIES\n${lines}0\nENDSEC\n0\nEOF\n`;
    const file = path.join(temp, 'part.dxf');
    fs.writeFileSync(file, text);

    const result = await parse(null, { filePath: file });
    assert.equal(result.success, true, result.error);
    assert.equal(result.raw, text);
    assert.deepEqual(result.data, new DxfParser().parseSync(text));

    const missing = await parse(null, { filePath: path.join(temp, 'missing.dxf') });
    assert.equal(missing.success, false);
    fs.writeFileSync(file, 'invalid');
    assert.equal((await parse(null, file)).success, false);
    fs.writeFileSync(file, text);
    assert.equal((await parse(null, file)).success, true, 'retry after a malformed drawing');
    const sample = text.replace(lines, '');
    await checkPool(sample);
    await checkRecovery(sample);
    console.log('DXF parse pool passed concurrency, reuse, recovery and idle shutdown checks.');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
