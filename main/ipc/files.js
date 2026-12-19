const { app, dialog, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { Worker } = require('node:worker_threads');
const { cleanupTempArtifacts } = require('../utils/temp-retention');
const {
  isMasBuild,
  normalizeBookmark,
  withSecurityScopedAccess,
} = require('../utils/security-scoped-bookmarks');
const { t } = require('../i18n');

// ponytail: fixed cap, parsing runs synchronously in the main process.
const MAX_DXF_BYTES = 200 * 1024 * 1024;
const EXTERNAL_HOSTS = ['kenzap.com', 'github.com', 'reddit.com', 'linkedin.com'];
function isAllowedExternalUrl(value) {
  try {
    const { protocol, hostname } = new URL(value);
    return protocol === 'https:' && EXTERNAL_HOSTS.some(host => hostname === host || hostname.endsWith(`.${host}`));
  } catch (_) {
    return false;
  }
}

function registerFileIpc({ getMainWindow, logDiagnostic }) {
  const isDev = !app.isPackaged || process.argv.includes('--dev');

  // Was the app used before this launch? Answered from disk the first time
  // any settings/job-state handler runs, i.e. before this session can write
  // either file, and after startup has settled the userData path
  // (app.setName moves it).
  let priorInstall = null;
  function hadPriorInstall() {
    if (priorInstall === null) {
      const dir = app.getPath('userData');
      priorInstall = fs.existsSync(path.join(dir, 'settings.json'))
        || fs.existsSync(path.join(dir, 'job-state.json'))
        || fs.existsSync(path.join(dir, 'session.sqlite'));
    }
    return priorInstall;
  }

  ipcMain.on('to-planar-graph-sync', (event, payload) => {
    try {
      const toPlanarGraphLib = require('to-planar-graph');
      event.returnValue = {
        success: true,
        data: toPlanarGraphLib.toPlanarGraph(
          payload?.nodes || [],
          payload?.edges || [],
          payload?.gapTolerance
        ),
      };
    } catch (err) {
      event.returnValue = {
        success: false,
        error: err.message,
      };
    }
  });

  ipcMain.on('discover-planar-faces-sync', (event, payload) => {
    try {
      const planarFaceDiscoveryLib = require('planar-face-discovery');
      const solver = new planarFaceDiscoveryLib.PlanarFaceTree();
      event.returnValue = {
        success: true,
        data: solver.discover(payload?.nodes || [], payload?.edges || []),
      };
    } catch (err) {
      event.returnValue = {
        success: false,
        error: err.message,
      };
    }
  });

  // Parse a DXF file and return structured entity data.
  ipcMain.handle('parse-dxf', async (event, payload) => {
    try {
      const target = typeof payload === 'string' ? { filePath: payload } : (payload || {});
      const filePath = target.filePath || '';
      const bookmark = normalizeBookmark(target.bookmark);
      if (!filePath) {
        return { success: false, error: 'No DXF path provided' };
      }
      // The path comes from the renderer: only ever read DXF files from it.
      if (path.extname(filePath).toLowerCase() !== '.dxf') {
        return { success: false, error: 'Only .dxf files can be opened' };
      }

      const DxfParser = require('dxf-parser');
      const parser = new DxfParser();
      const { content, dxf } = await withSecurityScopedAccess(bookmark, async () => {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) throw new Error('Not a file');
        if (stat.size > MAX_DXF_BYTES) throw new Error(`DXF file is larger than ${MAX_DXF_BYTES / 1024 / 1024} MB`);
        const text = fs.readFileSync(filePath, 'utf-8');
        return {
          content: text,
          dxf: parser.parseSync(text),
        };
      });
      return { success: true, data: dxf, raw: content };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // Open file dialog for DXF files.
  ipcMain.handle('open-file-dialog', async () => {
    const result = await dialog.showOpenDialog(getMainWindow(), {
      title: t('dialog.selectDxf'),
      filters: [{ name: t('dialog.dxfFiles'), extensions: ['dxf'] }],
      properties: ['openFile', 'multiSelections'],
      securityScopedBookmarks: isMasBuild(),
    });
    logDiagnostic?.('dxf-picker-closed', { canceled: result.canceled, selectedCount: result.filePaths.length });
    if (result.canceled) return [];
    return Promise.all(result.filePaths.map(async (filePath, index) => {
      const bookmark = normalizeBookmark(result.bookmarks?.[index]);
      const size = await withSecurityScopedAccess(bookmark, async () => fs.statSync(filePath).size);
      return {
        path: filePath,
        name: path.basename(filePath),
        size,
        bookmark,
      };
    }));
  });

  ipcMain.handle('save-placement-json', async (event, payload) => {
    try {
      const safeName = String(payload?.name || 'nesting-job')
        .replace(/[^a-z0-9-_]+/gi, '-')
        .replace(/^-+|-+$/g, '') || 'nesting-job';
      const tempDir = path.join(app.getPath('temp'), 'nestkit-debug');
      await cleanupTempArtifacts(tempDir);
      fs.mkdirSync(tempDir, { recursive: true });

      const fileName = `${safeName}-placement.json`;
      const filePath = path.join(tempDir, fileName);
      fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf-8');

      return { success: true, path: filePath, directory: tempDir };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('open-external-url', async (event, targetUrl) => {
    try {
      const url = String(targetUrl || '').trim();
      if (!url) return { success: false, error: 'No URL provided' };
      // The renderer shows text from untrusted DXF files, so only https links
      // to the project's own sites may leave the app (no file:, ms-*: etc.).
      if (!isAllowedExternalUrl(url)) return { success: false, error: 'URL not allowed' };
      await shell.openExternal(url);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('load-app-settings', async () => {
    try {
      const priorInstall = hadPriorInstall();
      const settingsPath = path.join(app.getPath('userData'), 'settings.json');
      let settings = {};
      if (fs.existsSync(settingsPath)) {
        settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) || {};
      }

      // Versions before the setup assistant never wrote this key. Decide
      // once (fresh install → show it, upgrade → skip it) and persist the
      // answer so a later launch can't flip it.
      if (!('onboardingCompleted' in settings)) {
        settings = { ...settings, onboardingCompleted: priorInstall };
        fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
        fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');
      }
      return { success: true, settings };
    } catch (err) {
      return { success: false, error: err.message, settings: {} };
    }
  });

  ipcMain.handle('save-app-settings', async (event, settings) => {
    try {
      hadPriorInstall();
      const settingsPath = path.join(app.getPath('userData'), 'settings.json');
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(settingsPath, JSON.stringify(settings || {}, null, 2), 'utf-8');
      return { success: true, path: settingsPath };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  let sessionQueue = Promise.resolve();
  function sessionRequest(operation, payload) {
    const run = () => new Promise((resolve, reject) => {
      const started = performance.now();
      const worker = new Worker(path.join(__dirname, '../workers/session-storage.js'), {
        workerData: { directory: app.getPath('userData'), operation, payload },
      });
      worker.once('message', result => resolve({ ...result, readMs: Math.round(performance.now() - started) }));
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error(`Session worker exited (${code})`)));
    });
    const result = sessionQueue.then(run).catch(error => ({ success: false, error: error.message }));
    sessionQueue = result.then(() => {});
    return result;
  }
  ipcMain.handle('load-job-state', () => sessionRequest('load'));
  ipcMain.handle('save-job-state', (_event, payload) => {
    hadPriorInstall();
    return sessionRequest('save', payload);
  });

  ipcMain.handle('write-debug-svg', async (event, payload) => {
    try {
      if (!isDev) {
        return { success: false, error: 'Debug SVG export is disabled in production' };
      }
      const safeName = String(payload?.name || 'debug-contour')
        .replace(/[^a-z0-9-_]+/gi, '-')
        .replace(/^-+|-+$/g, '') || 'debug-contour';
      const debugDir = path.join(app.getPath('userData'), 'debug');
      fs.mkdirSync(debugDir, { recursive: true });

      const fileName = `${safeName}.svg`;
      const filePath = path.join(debugDir, fileName);
      fs.writeFileSync(filePath, String(payload?.svg || ''), 'utf-8');

      return { success: true, path: filePath, directory: debugDir };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('write-debug-json', async (event, payload) => {
    try {
      if (!isDev) {
        return { success: false, error: 'Debug JSON export is disabled in production' };
      }
      const safeName = String(payload?.name || 'debug-contour')
        .replace(/[^a-z0-9-_]+/gi, '-')
        .replace(/^-+|-+$/g, '') || 'debug-contour';
      const debugDir = path.join(app.getPath('userData'), 'debug');
      fs.mkdirSync(debugDir, { recursive: true });

      const fileName = `${safeName}.json`;
      const filePath = path.join(debugDir, fileName);
      fs.writeFileSync(filePath, JSON.stringify(payload?.data ?? null, null, 2), 'utf-8');

      return { success: true, path: filePath, directory: debugDir };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // Open a folder picker for DXF export destination.
  ipcMain.handle('choose-export-folder', async () => {
    const result = await dialog.showOpenDialog(getMainWindow(), {
      title: t('dialog.chooseExportFolder'),
      properties: ['openDirectory', 'createDirectory'],
      securityScopedBookmarks: isMasBuild(),
    });
    if (result.canceled || !result.filePaths.length) return { canceled: true };
    return {
      path: result.filePaths[0],
      bookmark: normalizeBookmark(result.bookmarks?.[0]),
    };
  });
}

module.exports = { registerFileIpc, isAllowedExternalUrl };
