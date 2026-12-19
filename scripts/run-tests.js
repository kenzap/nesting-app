'use strict';

// Runs every scripts/test-*.js with Node, one after another, and fails if any
// of them fails. Tests that need a window (*-ui, run with Electron) are run by
// `npm run test:ui`. Only --native runs *-native.js and the native portion
// of the cutout nesting suite.
//   npm test                 # headless tests without launching the engine
//   npm test -- --native     # plus the native engine tests
//   npm test -- cutout       # only tests whose file name contains "cutout"
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const native = args.includes('--native');
const filters = args.filter(arg => arg !== '--native');
const files = fs.readdirSync(__dirname)
  .filter(name => /^test-.*\.js$/.test(name) && !name.endsWith('-ui.js'))
  .filter(name => native || !name.endsWith('-native.js'))
  .filter(name => !filters.length || filters.some(filter => name.includes(filter)))
  .sort();

if (!files.length) {
  console.error(filters.length ? `No tests matched: ${filters.join(', ')}` : 'No tests found.');
  process.exit(1);
}

const failed = [];
for (const name of files) {
  const started = Date.now();
  const testArgs = [path.join(__dirname, name)];
  if (!native && name === 'test-cutout-nesting.js') testArgs.push('--skip-native');
  const result = spawnSync(process.execPath, testArgs, { encoding: 'utf8' });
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
