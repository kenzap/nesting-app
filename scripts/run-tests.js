'use strict';

// Runs every scripts/test-*.js with Node, one after another, and fails if any
// of them fails. Tests that need a window (*-ui, run with Electron) are run by
// `npm run test:ui`; tests that drive the bundled packing engine (*-native) are
// included only with --native, since they need this platform's binary.
//   npm test                 # everything that runs headless
//   npm test -- --native     # plus the native engine tests
//   npm test -- cutout       # only tests whose file name contains "cutout"
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const native = args.includes('--native');
const filters = args.filter(arg => !arg.startsWith('--'));
const files = fs.readdirSync(__dirname)
  .filter(name => /^test-.*\.js$/.test(name) && !name.includes('-ui'))
  .filter(name => native || !name.includes('-native'))
  .filter(name => !filters.length || filters.some(filter => name.includes(filter)))
  .sort();

const failed = [];
for (const name of files) {
  const started = Date.now();
  const result = spawnSync(process.execPath, [path.join(__dirname, name)], { encoding: 'utf8' });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.status === 0) {
    console.log(`ok   ${name} (${seconds}s)`);
  } else {
    failed.push(name);
    console.log(`FAIL ${name} (${seconds}s)\n${(result.stdout || '') + (result.stderr || '')}`.trimEnd());
  }
}
console.log(`\n${files.length - failed.length}/${files.length} passed${failed.length ? `; failed: ${failed.join(', ')}` : ''}`);
process.exitCode = failed.length ? 1 : 0;
