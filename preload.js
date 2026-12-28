const { contextBridge, ipcRenderer, webUtils } = require('electron');

const PRODUCT_NAME = 'Kenzap Nesting';
const APP_DESCRIPTION = 'DXF nesting desktop application with live preview and production DXF export.';
const WEBSITE_URL = 'https://kenzap.com/nesting/';
const SUPPORT_URL = 'https://kenzap.com/nesting-support/';
const RELEASES_URL = 'https://github.com/kenzap/nesting-app/releases';
const REDDIT_URL = 'https://www.reddit.com/r/kenzap/';
const LINKEDIN_URL = 'https://www.linkedin.com/company/kenzap';
let stockFillId = 0;

contextBridge.exposeInMainWorld('electronAPI', {
  getLocalization: () => ipcRenderer.invoke('get-localization'),
  setAppLanguage: (preference) => ipcRenderer.invoke('set-app-language', preference),
  onAppLanguageChanged: (handler) => {
    if (typeof handler !== 'function') return () => {};
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on('app-language-changed', listener);
    return () => ipcRenderer.removeListener('app-language-changed', listener);
  },
  openFileDialog: () => ipcRenderer.invoke('open-file-dialog'),
  getPathForDroppedFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  parseDXF:       (filePath, bookmark = null) => ipcRenderer.invoke('parse-dxf', { filePath, bookmark }),
  savePlacementJSON: (payload) => ipcRenderer.invoke('save-placement-json', payload),
  prepareCutout: (request) => ipcRenderer.invoke('prepare-cutout', request),
  cancelCutoutPreparation: () => ipcRenderer.send('cancel-cutout-preparation'),
  openExternalUrl: (url) => ipcRenderer.invoke('open-external-url', url),
  appMenuAction: (action) => ipcRenderer.invoke('app-menu-action', action),
  setLayoutResetAvailable: (available) => ipcRenderer.send('layout-reset-availability', !!available),
  setLayoutEditState: (state) => ipcRenderer.send('layout-edit-state', { canEdit: !!state?.canEdit, active: !!state?.active }),
  onAppMenuCommand: (handler) => {
    if (typeof handler !== 'function') return () => {};
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on('app-menu-command', listener);
    return () => ipcRenderer.removeListener('app-menu-command', listener);
  },
  getAppMeta: async () => {
    try {
      const result = await ipcRenderer.invoke('get-app-meta');
      if (result?.success && result.meta) return result;
    } catch {
      // Fall through to local defaults when the handler is unavailable.
    }

    return {
      success: true,
      meta: {
        productName: PRODUCT_NAME,
        description: APP_DESCRIPTION,
        version: '',
        environment: process.platform === 'win32'
          ? 'Windows'
          : process.platform === 'darwin'
            ? 'macOS'
            : 'Linux',
        websiteUrl: WEBSITE_URL,
        supportUrl: SUPPORT_URL,
        releasesUrl: RELEASES_URL,
        redditUrl: REDDIT_URL,
        linkedInUrl: LINKEDIN_URL,
      },
    };
  },
  getSystemTheme: () => ipcRenderer.invoke('get-system-theme'),
  getSystemLocale: () => ipcRenderer.invoke('get-system-locale'),
  onSystemThemeChanged: (handler) => {
    if (typeof handler !== 'function') return () => {};
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on('system-theme-changed', listener);
    return () => ipcRenderer.removeListener('system-theme-changed', listener);
  },
  onCrashReportingPreferenceChanged: (handler) => {
    if (typeof handler !== 'function') return () => {};
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on('crash-reporting-preference-changed', listener);
    return () => ipcRenderer.removeListener('crash-reporting-preference-changed', listener);
  },
  importNcePreset: () => ipcRenderer.invoke('import-nce-preset'),
  loadMachineProfiles: () => ipcRenderer.invoke('load-machine-profiles'),
  saveMachineProfiles: draft => ipcRenderer.invoke('save-machine-profiles', draft),
  loadAppSettings: () => ipcRenderer.invoke('load-app-settings'),
  saveAppSettings: (settings) => ipcRenderer.invoke('save-app-settings', settings),
  // Only fires when the user ticks an opt-in box in the onboarding dialog
  // AND provides a valid email. See main/ipc/feedback.js for the gate
  // behaviour and the Netlify endpoint config.
  submitOnboarding: (payload) => ipcRenderer.invoke('submit-onboarding', payload),
  loadJobState: () => ipcRenderer.invoke('load-job-state'),
  reportStartupTimings: timings => ipcRenderer.send('startup-timings', timings),
  saveJobState: (jobState) => ipcRenderer.invoke('save-job-state', jobState),
  sheetStock: {
    list: () => ipcRenderer.invoke('sheet-stock-list'),
    save: sheets => ipcRenderer.invoke('sheet-stock-save', { sheets }),
    fill: async (request, onProgress) => {
      if (typeof onProgress !== 'function') return ipcRenderer.invoke('sheet-stock-fill', request);
      const id = ++stockFillId;
      const listener = (_event, requestId, strip) => {
        if (requestId === id) onProgress(strip);
      };
      ipcRenderer.on('sheet-stock-progress', listener);
      try {
        return await ipcRenderer.invoke('sheet-stock-fill', request, id);
      } finally {
        ipcRenderer.removeListener('sheet-stock-progress', listener);
      }
    },
    cancel: () => ipcRenderer.invoke('sheet-stock-cancel'),
  },
  writeDebugSVG: (payload) => ipcRenderer.invoke('write-debug-svg', payload),
  writeDebugJSON: (payload) => ipcRenderer.invoke('write-debug-json', payload),
  getNativeEngineInfo: () => ipcRenderer.invoke('get-native-engine-info'),
  runSparrow: (payload, options) => ipcRenderer.invoke('run-sparrow', payload, options),
  pollSparrow: (runId) => ipcRenderer.invoke('poll-sparrow', runId),
  loadPlacementEditor: (runId) => ipcRenderer.invoke('load-placement-editor', runId),
  stopSparrow: (runId) => ipcRenderer.invoke('stop-sparrow', runId),
  chooseExportFolder: () => ipcRenderer.invoke('choose-export-folder'),
  printSheetsReport: (payload) => ipcRenderer.invoke('print-sheets-report', payload),
  estimateCutLength: payload => ipcRenderer.invoke('estimate-cut-length', payload),
  openLastExportFolder: () => ipcRenderer.invoke('open-last-export-folder'),
  exportSheetsDXF: (payload) => ipcRenderer.invoke('export-sheets-dxf', payload),
});
