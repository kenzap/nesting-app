'use strict';

const { app, dialog, ipcMain, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { t } = require('../i18n');
const { EXTENSION, MAX_BYTES, readJobDocument } = require('../../shared/job-file');
const { validate: validateCutout } = require('../utils/cutout-validate');

const RECENT_LIMIT = 8;

// Saved hole fills are used only if they still pass the checks a fresh
// native result gets: an edited file can't slip in overlapping parts.
function checkedCutouts(entries) {
  return entries.filter(([key, result]) => {
    try {
      validateCutout(JSON.parse(key), result);
      return true;
    } catch {
      return false;
    }
  });
}

// Recently saved or opened jobs, newest first, kept in userData. The
// renderer may only reopen paths from this list.
const recentFile = () => path.join(app.getPath('userData'), 'recent-jobs.json');
function readRecent() {
  try {
    const list = JSON.parse(fs.readFileSync(recentFile(), 'utf-8'));
    return Array.isArray(list) ? list.filter(item => typeof item === 'string').slice(0, RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}
function remember(filePath) {
  const list = [filePath, ...readRecent().filter(item => item !== filePath)].slice(0, RECENT_LIMIT);
  try {
    fs.writeFileSync(recentFile(), JSON.stringify(list), 'utf-8');
  } catch (error) {
    console.warn('[Jobs] Could not update recent jobs:', error.message);
  }
}

async function readJobFile(filePath) {
  const stat = await fs.promises.stat(filePath);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Job file is too large');
  const job = readJobDocument(JSON.parse(await fs.promises.readFile(filePath, 'utf-8')));
  job.cutouts = checkedCutouts(job.cutouts);
  remember(filePath);
  return { success: true, job, name: path.basename(filePath, `.${EXTENSION}`) };
}

// Save and open nesting jobs (.knest); see shared/job-file.js for the format.
function registerJobFilesIpc({ getMainWindow }) {
  const filters = () => [{ name: t('dialog.jobFiles'), extensions: [EXTENSION] }];

  ipcMain.handle('save-job-file', async (_event, { document, defaultName } = {}) => {
    try {
      const json = JSON.stringify(document);
      if (json.length > MAX_BYTES) throw new Error('Job is too large to save');
      const safeName = String(defaultName || 'nesting-job').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 120) || 'nesting-job';
      const result = await dialog.showSaveDialog(getMainWindow(), {
        title: t('dialog.saveJob'),
        defaultPath: `${safeName}.${EXTENSION}`,
        filters: filters(),
      });
      if (result.canceled || !result.filePath) return { success: false, canceled: true };
      await fs.promises.writeFile(result.filePath, json, 'utf-8');
      remember(result.filePath);
      return { success: true, path: result.filePath, name: path.basename(result.filePath) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // With a path: one of the recent jobs. Without: the open dialog.
  ipcMain.handle('open-job-file', async (_event, { path: recentPath } = {}) => {
    try {
      if (recentPath) {
        if (!readRecent().includes(recentPath)) throw new Error('Not a recent job');
        return await readJobFile(recentPath);
      }
      const result = await dialog.showOpenDialog(getMainWindow(), {
        title: t('dialog.openJob'),
        filters: filters(),
        properties: ['openFile'],
      });
      if (result.canceled || !result.filePaths.length) return { success: false, canceled: true };
      return await readJobFile(result.filePaths[0]);
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Native menu under the Open job button: recent jobs, then "Open…".
  // Resolves to a recent path, 'browse', or null when dismissed. With no
  // recent jobs it resolves 'browse' straight away.
  ipcMain.handle('pick-recent-job', (_event, { x, y } = {}) => {
    const recent = readRecent().filter(item => fs.existsSync(item));
    if (!recent.length) return 'browse';
    return new Promise(resolve => {
      let chosen = null;
      const pick = value => () => { chosen = value; resolve(value); };
      const menu = Menu.buildFromTemplate([
        ...recent.map(item => ({ label: path.basename(item, `.${EXTENSION}`).replace(/&/g, '&&'), toolTip: item, click: pick(item) })),
        { type: 'separator' },
        { label: t('jobs.browse'), click: pick('browse') },
      ]);
      menu.popup({
        window: getMainWindow(),
        x: Math.round(Number(x) || 0),
        y: Math.round(Number(y) || 0),
        // On some platforms the menu closes before the click fires.
        callback: () => setTimeout(() => resolve(chosen), 100),
      });
    });
  });
}

module.exports = { registerJobFilesIpc };
