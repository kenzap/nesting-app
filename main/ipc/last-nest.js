'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { overwriteTextFile, removeFileIfExists } = require('../utils/safe-file-operations');

const MAX_BYTES = 64 * 1024 * 1024;

// The last finished layout, kept across restarts. Its sheet files live in a
// temp run folder that is cleaned after a day, so they are copied into
// userData/last-nest and the saved layout points at the copies. The app
// keeps using the run's own paths until it restarts.
const inside = (file, dir) => {
  const relative = path.relative(dir, file);
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
};

// Paths come from the renderer: only result files from a temp folder (or
// already kept copies) are read, nothing else on disk.
function keepable(file, dir, tempRoots) {
  if (typeof file !== 'string' || !/\.(json|svg)$/i.test(file)) return null;
  const resolved = path.resolve(file);
  if (!inside(resolved, dir) && !tempRoots.some(root => inside(resolved, root))) return null;
  const stat = fs.statSync(resolved, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size <= MAX_BYTES ? { resolved, stat } : null;
}

// Source path -> its copy, so saving again after a manual move copies nothing.
function saveLastNest(dir, nest, tempRoots, copies = new Map()) {
  if (!nest?.result?.strips?.length) {
    if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir)) removeFileIfExists(path.join(dir, name));
    copies.clear();
    return { success: true, nest: null };
  }
  fs.mkdirSync(dir, { recursive: true });
  const token = Date.now().toString(36);
  const kept = new Set(['nest.json']);
  let count = 0;
  const keep = file => {
    const source = keepable(file, dir, tempRoots);
    if (!source) return null;
    const { resolved, stat } = source;
    if (inside(resolved, dir)) {
      kept.add(path.basename(resolved));
      return resolved;
    }
    const known = copies.get(resolved);
    if (known && known.mtimeMs === stat.mtimeMs && known.size === stat.size && fs.existsSync(known.copy)) {
      kept.add(path.basename(known.copy));
      return known.copy;
    }
    const copy = path.join(dir, `${token}-${count++}${path.extname(resolved).toLowerCase()}`);
    fs.copyFileSync(resolved, copy);
    copies.set(resolved, { copy, mtimeMs: stat.mtimeMs, size: stat.size });
    kept.add(path.basename(copy));
    return copy;
  };
  const saved = {
    ...nest,
    inputPath: keep(nest.inputPath),
    result: {
      ...nest.result,
      strips: nest.result.strips.map(strip => ({
        ...strip,
        json_path: keep(strip.json_path),
        svg_path: keep(strip.svg_path),
      })),
    },
  };
  overwriteTextFile(path.join(dir, 'nest.json'), JSON.stringify(saved));
  for (const name of fs.readdirSync(dir)) {
    if (!kept.has(name)) removeFileIfExists(path.join(dir, name));
  }
  for (const [source, { copy }] of copies) if (!kept.has(path.basename(copy))) copies.delete(source);
  return { success: true };
}

function loadLastNest(dir) {
  const file = path.join(dir, 'nest.json');
  if (!fs.existsSync(file)) return { success: true, nest: null };
  const nest = JSON.parse(fs.readFileSync(file, 'utf8'));
  // A layout whose sheet files are gone cannot be exported or edited.
  const usable = nest?.result?.strips?.length
    && nest.result.strips.every(strip => strip.json_path && fs.existsSync(strip.json_path));
  return { success: true, nest: usable ? nest : null };
}

// What the placement editor reads from a run (sparrow.js, load-placement-editor),
// here from the kept layout after a restart.
function lastNestEditorData(dir) {
  const { nest } = loadLastNest(dir);
  if (!nest) throw new Error('Final placement data is unavailable.');
  const read = file => (file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
  const { readPlacements } = require('../../shared/placement-editor');
  const input = read(nest.inputPath);
  return {
    success: true,
    items: Object.fromEntries((input?.items || []).map(item => [item.id, item])),
    exportItems: input?.cutout_exports || {},
    strips: nest.result.strips.map(strip => ({ json_path: strip.json_path, placements: readPlacements(read(strip.json_path)) })),
  };
}

function registerLastNestIpc() {
  const { app, ipcMain } = require('electron');
  const dir = () => path.join(app.getPath('userData'), 'last-nest');
  const tempRoots = () => [...new Set([app.getPath('temp'), os.tmpdir()].map(root => path.resolve(root)))];
  const copies = new Map();
  const guard = fn => (...args) => {
    try { return fn(...args); } catch (error) { return { success: false, error: error.message }; }
  };
  ipcMain.handle('last-nest-load', guard(() => loadLastNest(dir())));
  ipcMain.handle('last-nest-save', guard((_event, nest) => saveLastNest(dir(), nest, tempRoots(), copies)));
  ipcMain.handle('last-nest-editor', guard(() => lastNestEditorData(dir())));
}

module.exports = { registerLastNestIpc, saveLastNest, loadLastNest, lastNestEditorData };
