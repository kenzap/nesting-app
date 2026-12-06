'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { parentPort, workerData } = require('node:worker_threads');

function filesIn(job) {
  return [...(job.files || []), ...(job.partsHistory || []).flatMap(entry => entry?.snapshot || [])];
}

function migrate(job, putGeometry) {
  for (const file of filesIn(job)) {
    if (!Array.isArray(file?.shapes)) continue;
    const edits = [];
    const geometry = file.shapes.map(({ qty, visible, partLabel, ...shape }) => {
      edits.push({ qty, visible, partLabel });
      return shape;
    });
    file.geometryId = putGeometry(geometry);
    file.shapeEdits = edits;
    delete file.shapes;
  }
  return job;
}

function run({ directory, operation, payload }) {
  const databasePath = path.join(directory, 'session.sqlite');
  const legacyPath = path.join(directory, 'job-state.json');
  if (operation === 'load' && !fs.existsSync(databasePath) && !fs.existsSync(legacyPath)) {
    return { success: true, raw: null };
  }
  fs.mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(databasePath);
  try {
    db.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS session (id INTEGER PRIMARY KEY CHECK(id = 1), json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS geometry (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      BEGIN IMMEDIATE;`);
    const insert = db.prepare('INSERT OR IGNORE INTO geometry VALUES (?, ?)');
    function putGeometry(shapes) {
      const raw = JSON.stringify(shapes);
      const id = createHash('sha256').update(raw).digest('hex');
      insert.run(id, raw);
      return id;
    }
    const write = db.prepare('INSERT OR REPLACE INTO session VALUES (1, ?)');
    if (operation === 'load') {
      let raw = db.prepare('SELECT json FROM session WHERE id = 1').get()?.json;
      if (!raw && fs.existsSync(legacyPath)) {
        const old = JSON.parse(fs.readFileSync(legacyPath, 'utf8'));
        raw = JSON.stringify(migrate(old || {}, putGeometry));
        write.run(raw);
      }
      const geometry = {};
      for (const row of db.prepare('SELECT id, json FROM geometry').iterate()) geometry[row.id] = row.json;
      db.exec('COMMIT');
      return { success: true, raw: raw || null, geometry };
    }
    const ids = {};
    for (const [token, shapes] of Object.entries(payload.geometry)) ids[token] = putGeometry(shapes);
    const used = new Set();
    const exists = db.prepare('SELECT 1 FROM geometry WHERE id = ?');
    for (const file of filesIn(payload.job)) {
      if (!file.geometryId) continue;
      file.geometryId = ids[file.geometryId] || file.geometryId;
      if (!used.has(file.geometryId) && !exists.get(file.geometryId)) throw new Error('Missing session geometry');
      used.add(file.geometryId);
    }
    write.run(JSON.stringify(payload.job));
    const remove = db.prepare('DELETE FROM geometry WHERE id = ?');
    for (const { id } of db.prepare('SELECT id FROM geometry').all()) {
      if (!used.has(id)) remove.run(id);
    }
    db.exec('COMMIT');
    return { success: true, ids };
  } finally {
    db.close(); // An uncommitted transaction rolls back on close.
  }
}

try {
  parentPort.postMessage(run(workerData));
} catch (error) {
  parentPort.postMessage({ success: false, error: error.message });
}
