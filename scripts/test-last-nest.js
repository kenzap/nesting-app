'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { saveLastNest, loadLastNest, lastNestEditorData } = require('../main/ipc/last-nest');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'last-nest-test-'));
try {
  const temp = path.join(root, 'temp');
  const run = path.join(temp, 'nestkit-runs', 'job-1');
  const keep = path.join(root, 'userData', 'last-nest');
  fs.mkdirSync(run, { recursive: true });
  const write = (name, text) => { fs.writeFileSync(path.join(run, name), text); return path.join(run, name); };
  const sheet = id => JSON.stringify({ solution: { layout: { placed_items: [{ item_id: id, transformation: { rotation: 90, translation: [5, 6] } }] } } });
  const nest = {
    inputPath: write('job.json', JSON.stringify({ items: [{ id: 0, shape: { data: [[0, 0], [1, 0], [1, 1]] } }] })),
    exportItems: { 0: { polygon: [[0, 0], [1, 0], [1, 1]] } },
    activeStripIndex: 1,
    result: { strips: [
      { index: 1, json_path: write('final_1.json', sheet(0)), svg_path: write('final_1.svg', '<svg/>'), svg: '<svg/>' },
      { index: 2, json_path: write('final_2.json', sheet(0)), svg_path: null },
    ] },
  };
  const copies = new Map();

  saveLastNest(keep, nest, [temp], copies);
  const saved = loadLastNest(keep).nest;
  for (const file of [saved.inputPath, saved.result.strips[0].json_path, saved.result.strips[0].svg_path, saved.result.strips[1].json_path]) {
    assert.ok(file.startsWith(keep), `${file} is copied out of the temp folder`);
  }
  assert.equal(saved.result.strips[1].svg_path, null);
  assert.equal(nest.result.strips[0].json_path, path.join(run, 'final_1.json'), 'the running app keeps the run paths');

  // A manual move saves again with the run's paths: nothing is copied twice.
  const before = fs.readdirSync(keep).sort();
  nest.result.strips[1].manual_edits = [{ id: 3 }];
  saveLastNest(keep, nest, [temp], copies);
  assert.deepEqual(fs.readdirSync(keep).sort(), before);
  assert.deepEqual(loadLastNest(keep).nest.result.strips[1].manual_edits, [{ id: 3 }]);

  // After the run folder is cleaned up (and the app restarted) it still loads,
  // the editor can read it, and saving the kept layout copies nothing.
  fs.rmSync(run, { recursive: true });
  const restored = loadLastNest(keep).nest;
  assert.deepEqual(restored.exportItems, nest.exportItems);
  const editor = lastNestEditorData(keep);
  assert.deepEqual(Object.keys(editor.items), ['0']);
  assert.equal(editor.strips.length, 2);
  assert.equal(editor.strips[0].json_path, restored.result.strips[0].json_path, 'the editor matches sheets by the kept paths');
  assert.equal(editor.strips[0].placements[0].transformation.rotation, 90);
  saveLastNest(keep, restored, [temp], new Map());
  assert.deepEqual(fs.readdirSync(keep).sort(), before);

  // Paths outside the temp folders are never read.
  const secret = path.join(root, 'secret.json');
  fs.writeFileSync(secret, '{}');
  saveLastNest(keep, { result: { strips: [{ json_path: secret }] } }, [temp], copies);
  assert.equal(loadLastNest(keep).nest, null, 'a layout without its sheet files is not restored');
  assert.deepEqual(fs.readdirSync(keep), ['nest.json'], 'files of the previous layout are removed');

  // A new job clears it.
  saveLastNest(keep, null, [temp], copies);
  assert.deepEqual(fs.readdirSync(keep), []);
  assert.equal(loadLastNest(keep).nest, null);
  console.log('Last layout: copied once out of temp, restored with manual edits, editable after restart, outside paths refused, cleared by a new job.');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
