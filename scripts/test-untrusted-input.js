'use strict';

// DXF files come from customers and the internet: their layer, block and file
// names must never become markup, and the main process must not open arbitrary
// URLs or read arbitrary files on the renderer's behalf.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');

const root = path.resolve(__dirname, '..');

// escapeHtml: the shared helper used by every innerHTML sink of DXF text.
const window = {};
vm.runInNewContext(fs.readFileSync(path.join(root, 'renderer/helpers.js'), 'utf8'), { window, console });
const { escapeHtml } = window.NestHelpers;
assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
assert.equal(escapeHtml("a'b&c"), 'a&#39;b&amp;c');
assert.equal(escapeHtml(null), '');

// Main-process IPC handlers, with Electron stubbed out.
const handlers = new Map();
const opened = [];
const electron = {
  app: { isPackaged: true, getPath: () => os.tmpdir() },
  dialog: {},
  shell: { openExternal: async url => { opened.push(url); } },
  ipcMain: { on() {}, handle: (name, handler) => handlers.set(name, handler) },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'electron' ? electron : load.call(this, request, ...rest);
};
const { registerFileIpc, isAllowedExternalUrl } = require('../main/ipc/files');
Module._load = load;
registerFileIpc({ getMainWindow: () => null, logDiagnostic() {} });

for (const url of ['https://kenzap.com/nesting-support/#form', 'https://www.reddit.com/r/kenzap/', 'https://github.com/kenzap/nesting-app/releases']) {
  assert.equal(isAllowedExternalUrl(url), true, url);
}
for (const url of ['file:///C:/Windows/System32/calc.exe', 'ms-msdt:/id', 'search-ms:query=x', 'http://kenzap.com/',
  'https://kenzap.com.evil.example/', 'https://evilkenzap.com/', 'javascript:alert(1)', 'not a url']) {
  assert.equal(isAllowedExternalUrl(url), false, url);
}

(async () => {
  const openUrl = handlers.get('open-external-url');
  assert.equal((await openUrl(null, 'file:///C:/Windows/System32/calc.exe')).success, false);
  assert.equal((await openUrl(null, 'https://kenzap.com/nesting-support/')).success, true);
  assert.deepEqual(opened, ['https://kenzap.com/nesting-support/'], 'only the allowed URL reached the shell');

  const parse = handlers.get('parse-dxf');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'untrusted-input-'));
  try {
    const secret = path.join(dir, 'id_rsa');
    fs.writeFileSync(secret, 'PRIVATE KEY');
    const refused = await parse(null, { filePath: secret });
    assert.equal(refused.success, false, 'non-DXF paths are refused');
    assert.equal(refused.raw, undefined, 'and nothing is read back');
    fs.mkdirSync(path.join(dir, 'folder.dxf'));
    assert.equal((await parse(null, { filePath: path.join(dir, 'folder.dxf') })).success, false, 'directories are refused');
    const dxf = path.join(dir, 'part.DXF');
    fs.writeFileSync(dxf, '0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n');
    const parsed = await parse(null, { filePath: dxf });
    assert.equal(parsed.success, true, 'a real DXF (any extension case) still parses');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('Untrusted input: HTML escaping, external URL allowlist and DXF-only file reads passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
