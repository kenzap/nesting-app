'use strict';

// parse-dxf parses in a worker thread and returns the same data as an inline parse.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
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
    console.log('DXF parse worker: same result as an inline parse, errors reported.');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
