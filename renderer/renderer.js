'use strict';

// ─── Platform detection ───────────────────────────────────────────────────────
// We sniff the OS once at startup so CSS can tweak things like scrollbar style
// or window-control spacing that differ between Mac, Windows and Linux.
const platformString = String(
  navigator.userAgentData?.platform ||
  navigator.platform ||
  navigator.userAgent ||
  ''
).toLowerCase();

if (platformString.includes('win')) {
  document.body.classList.add('platform-win');
} else if (platformString.includes('mac')) {
  document.body.classList.add('platform-mac');
} else {
  document.body.classList.add('platform-linux');
}

// ─── DOM references ───────────────────────────────────────────────────────────
// Single lookup at startup so every other function can grab an element cheaply
// by name instead of calling getElementById each time.
const dom = {
  startBtn: document.getElementById('startBtn'),
  stopBtn: document.getElementById('stopBtn'),
  statusChip: document.getElementById('statusChip'),
  statusDetail: document.getElementById('statusDetail'),
  feedbackBanner: document.getElementById('feedbackBanner'),
  feedbackBannerAction: document.getElementById('feedbackBannerAction'),
  feedbackBannerClose: document.getElementById('feedbackBannerClose'),
  fileList: document.getElementById('fileList'),
  partsTotals: document.getElementById('partsTotals'),
  staleResultNotices: document.querySelectorAll('.stale-result'),
  sheetList: document.getElementById('sheetList'),
  dropZone: document.getElementById('dropZone'),
  clearFilesBtn: document.getElementById('clearFilesBtn'),
  addFileBtn: document.getElementById('addFileBtn'),
  sidebarActions: document.getElementById('partsSidebarActions'),
  addSheetBtn: document.getElementById('addSheetBtn'),
  emptyState: document.getElementById('emptyState'),
  viewport: document.getElementById('viewport'),
  svgContainer: document.getElementById('svgContainer'),
  canvasTabs: document.getElementById('canvasTabs'),
  previousSheet: document.getElementById('previousSheet'),
  nextSheet: document.getElementById('nextSheet'),
  canvasZoom: document.getElementById('canvasZoom'),
  zoomLabel: document.getElementById('zoomLabel'),
  sheetDimensionBadge: document.getElementById('sheetDimensionBadge'),
  nestStats: document.getElementById('nestStats'),
  canvasStatusbar: document.getElementById('canvasStatusbar'),
  openSettings: document.getElementById('openSettings'),
  settingsModal: document.getElementById('settingsModal'),
  closeSettings: document.getElementById('closeSettings'),
  applySettings: document.getElementById('applySettings'),
  cancelSettings: document.getElementById('cancelSettings'),
  settingsFields: Array.from(document.getElementById('settingsModal').querySelectorAll('[data-setting-key]')),
  sheetModal: document.getElementById('sheetModal'),
  addSheetBtnDialog: document.getElementById('addSheetBtn'),
  confirmSheet: document.getElementById('confirmSheet'),
  cancelSheet: document.getElementById('cancelSheet'),
  closeSheet: document.getElementById('closeSheet'),
  sheetWidth: document.getElementById('sheetWidth'),
  sheetHeight: document.getElementById('sheetHeight'),
  sheetWidthMode: document.getElementById('sheetWidthMode'),
  sheetMaterial: document.getElementById('sheetMaterial'),
  zoomIn: document.getElementById('zoomIn'),
  zoomOut: document.getElementById('zoomOut'),
  fitView: document.getElementById('fitView'),
  exportModal: document.getElementById('exportModal'),
  exportClose: document.getElementById('exportClose'),
  printReportBtn: document.getElementById('printReport'),
  exportSheetsBtn: document.getElementById('exportSheets'),
  exportChooseFolder: document.getElementById('exportChooseFolder'),
  exportFolderLabel: document.getElementById('exportFolderLabel'),
  exportTableBody: document.getElementById('exportTableBody'),
  exportSummarySheets: document.getElementById('exportSummarySheets'),
  exportSummaryUtil: document.getElementById('exportSummaryUtil'),
  exportSummaryParts: document.getElementById('exportSummaryParts'),
  exportSummaryLength: document.getElementById('exportSummaryLength'),
  exportFeedbackAction: document.getElementById('exportFeedbackAction'),
  openExportBtn: document.getElementById('openExport'),
  canvasArea: document.getElementById('canvasArea'),
};

// ─── App state + shared helpers ───────────────────────────────────────────────
// The store owns everything that needs to survive between UI actions: loaded
// files, sheets, the last solver result, etc. Persistence (save/load) is
// handled inside createAppStore so the rest of the app doesn't have to think
// about it.
const { state, schedulePersistJobState, persistJobStateNow, hydrateJobState, flushPendingSession } = window.NestStore.createAppStore();
window.flushPendingSession = flushPendingSession;
const { DEFAULT_ENGRAVING_COLOR } = window.NestConstants;
const { FALLBACK_PALETTE = [] } = window.NestDxfLayerService || {};
const { partLabelFromName } = window.NestHelpers;
const customSelectsApi = window.NestCustomSelects?.createModalCustomSelects?.() || null;
const linuxAppMenuApi = window.NestLinuxAppMenu?.createLinuxAppMenu?.() || null;
const FEEDBACK_BANNER_STORAGE_KEY = 'kenzap.feedback-banner.dismissedAt.v2';
const FEEDBACK_BANNER_FIRST_SEEN_KEY = 'kenzap.feedback-banner.firstSeenAt.v1';
const FEEDBACK_SUPPORT_URL = 'https://kenzap.com/nesting-support/';
const FEEDBACK_BANNER_COOLDOWN_MS = 60 * 24 * 60 * 60 * 1000;
const FEEDBACK_BANNER_FIRST_SHOW_DELAY_MS = 14 * 24 * 60 * 60 * 1000;

// Timer used to auto-clear drag-debug messages after a few seconds.
let dragDebugTimer = null;

// ─── Status chip ──────────────────────────────────────────────────────────────
// Updates the small coloured dot + text in the top bar that tells the user
// whether the solver is idle, running, finished or in an error state.
function setStatus(status) {
  state.status = status;
  const dot = dom.statusChip.querySelector('.status-dot');
  const label = dom.statusChip.querySelector('.status-label');
  dot.className = 'status-dot ' + status;
  const t = window.NestI18n.t;
  const labels = {
    idle: t('app.status.idle'),
    running: t('app.status.running'),
    done: t('app.status.done'),
    error: t('app.status.error'),
  };
  label.textContent = labels[status] || status;
  // Keeps a later translation pass from putting back the initial "Idle".
  if (labels[status]) label.dataset.i18n = `app.status.${status}`;
  window.dispatchEvent(new CustomEvent('nest-status-changed'));
}

// Tints the bottom status bar red when the solver returns an error so the
// problem is obvious even if the user isn't looking at the chip.
function setNestStatsTone(tone = '') {
  if (!dom.canvasStatusbar) return;
  dom.canvasStatusbar.classList.toggle('error', tone === 'error');
  dom.canvasStatusbar.classList.toggle('warning', tone === 'warning');
}

// Toggles the dotted-grid placeholder that fills the canvas area when no
// nesting result is loaded yet.
function syncViewportEmptyState(isEmpty) {
  if (!dom.viewport) return;
  dom.viewport.classList.toggle('empty-grid', !!isEmpty);
}

function setFeedbackBannerVisible(isVisible) {
  if (!dom.feedbackBanner) return;
  dom.feedbackBanner.hidden = !isVisible;
}

function dismissFeedbackBanner() {
  try {
    window.localStorage?.setItem(FEEDBACK_BANNER_STORAGE_KEY, String(Date.now()));
  } catch {
    // Ignore persistence failures and still hide the banner for this session.
  }
  setFeedbackBannerVisible(false);
}

async function openFeedbackUrl(source = 'desktop-app') {
  const url = new URL(FEEDBACK_SUPPORT_URL);
  if (source === 'export-modal') {
    try {
      const result = await window.electronAPI?.getAppMeta?.();
      const environment = String(result?.meta?.environment || '').trim();
      const version = String(result?.meta?.version || '').trim();
      if (environment) url.searchParams.set('environment', environment);
      if (version) url.searchParams.set('version', version);
    } catch (error) {
      console.warn('[Feedback] Could not include app details in support URL:', error);
    }
  }
  url.searchParams.set('source', source);
  url.hash = 'form';
  if (window.electronAPI?.openExternalUrl) {
    window.electronAPI.openExternalUrl(url.href).catch(error => {
      console.error('[Feedback] Failed to open support URL:', error);
    });
    return;
  }
  window.open(url.href, '_blank', 'noopener');
}

function bindFeedbackBanner() {
  dom.exportFeedbackAction?.addEventListener('click', () => { void openFeedbackUrl('export-modal'); });
  if (!dom.feedbackBanner || !dom.feedbackBannerAction || !dom.feedbackBannerClose) return;
  let showBanner = true;
  let dismissed = false;
  try {
    const now = Date.now();
    const firstSeenRaw = window.localStorage?.getItem(FEEDBACK_BANNER_FIRST_SEEN_KEY);
    let firstSeenAt = Number(firstSeenRaw);
    if (!Number.isFinite(firstSeenAt) || firstSeenAt <= 0) {
      firstSeenAt = now;
      window.localStorage?.setItem(FEEDBACK_BANNER_FIRST_SEEN_KEY, String(firstSeenAt));
    }

    const rawValue = window.localStorage?.getItem(FEEDBACK_BANNER_STORAGE_KEY);
    if (rawValue) {
      const dismissedAt = Number(rawValue);
      if (Number.isFinite(dismissedAt) && dismissedAt > 0) {
        dismissed = (now - dismissedAt) < FEEDBACK_BANNER_COOLDOWN_MS;
      } else {
        // Migrate any older non-timestamp value into a fresh cooldown window.
        window.localStorage?.setItem(FEEDBACK_BANNER_STORAGE_KEY, String(now));
        dismissed = true;
      }
    }
    showBanner = !dismissed && (now - firstSeenAt) >= FEEDBACK_BANNER_FIRST_SHOW_DELAY_MS;
  } catch {
    showBanner = false;
  }
  setFeedbackBannerVisible(showBanner);

  dom.feedbackBannerAction.addEventListener('click', () => {
    void openFeedbackUrl('feedback-banner');
    dismissFeedbackBanner();
  });
  dom.feedbackBannerClose.addEventListener('click', dismissFeedbackBanner);
}

// ─── Service APIs ─────────────────────────────────────────────────────────────
// Each "service" or "view" module is a self-contained unit that owns a slice of
// the UI. We wire them together here by passing in the shared state, dom refs,
// and any cross-module callbacks they need.

// The materials from Settings, as the sheet dialogs offer them.
const materialLibrary = window.NestMaterialPicker.createMaterialLibrary({
  getSystem: () => window.NestUnits.resolveMeasurementSystem(state.settings?.measurementSystem),
  manage: () => openSettingsPage('material'),
  getKerf: () => currentNestingSettings().kerf || 0,
});

// Changes one setting outside Settings.
async function saveSetting(key, value) {
  state.settings = { ...currentNestingSettings(), [key]: value };
  settingsModalApi.applySettingsToDialog(state.settings);
  const result = await window.electronAPI?.saveAppSettings?.(state.settings);
  if (result && !result.success) throw new Error(result.error);
}

function openSettingsPage(name) {
  settingsModalApi.open();
  settingsModalApi.showPage(name);
}

// The machine in use, at the foot of the sidebar.
const machinePickerApi = window.NestMachinePicker.createMachinePicker({
  library: materialLibrary,
  manage: () => openSettingsPage('machine'),
  showError(text) {
    setNestStatsTone('error');
    dom.nestStats.textContent = text;
    dom.nestStats.title = '';
  },
});

// After Settings: estimates read the machine's values from the library, and
// sheets show a material by name, so they follow a rename.
async function refreshSheetMaterials() {
  await materialLibrary.load();
  const sheets = materialLibrary.rename(state.sheets);
  if (sheets) {
    state.sheets = sheets;
    sheetsPaneApi?.renderSheets();
    schedulePersistJobState();
  }
  materialLibrary.refresh();
  machinePickerApi.render();
  await sheetStockApi?.renameMaterials();
}

// Settings modal — reads/writes solver parameters (gap, spacing, rotation, etc.)
// and triggers a preview refresh whenever the user hits Apply.
const settingsModalApi = window.NestSettingsModal.createSettingsModal({
  contactSupport: () => { void openFeedbackUrl('machine-settings'); },
  enhanceSelects: customSelectsApi?.enhanceModalSelects,
  onProfilesSaved: () => refreshSheetMaterials(),
  state,
  dom,
  onSettingsApplied: () => {
    window.dispatchEvent(new CustomEvent('nest-parts-changed'));
    void refreshSheetMaterials(); // names carry the thickness in the unit in use
    if (typeof window.refreshDXFPreview === 'function') window.refreshDXFPreview();
    sheetsPaneApi?.renderSheets();
    sheetModalApi?.syncUnits();
    measureToolApi?.onUnitsChanged();
    measureToolApi?.onLanguageChanged();
    partsHistoryApi?.onLanguageChanged();
    exportServiceApi?.refreshUnits();
    filesPaneApi?.syncFileColors();
    if (state.nestResult && (state.sheets.length || state.stockSheets?.length)) canvasViewApi.showNestResult(state.activeStripIndex || 0);
  },
});

// Onboarding modal — first-launch wizard that collects a material pick +
// optional feedback opt-in. Opens from `bootstrapRenderer()` at the bottom
// of this file; re-openable in future via `onboardingModalApi.open({ force: true })`
// if we add a "Setup assistant" entry to the main Settings modal.
const onboardingModalApi = window.NestOnboardingModal?.createOnboardingModal?.({
  state,
  dom,
  onApplied: () => {
    // Refresh the updated sheet and workspace defaults, then persist the job.
    sheetsPaneApi?.renderSheets();
    sheetModalApi?.syncUnits();
    measureToolApi?.onUnitsChanged();
    exportServiceApi?.refreshUnits();
    settingsModalApi.applySettingsToDialog(state.settings);
    schedulePersistJobState();
  },
});
window.electronAPI?.onAppMenuCommand?.(({ action } = {}) => {
  if (action === 'open-settings') settingsModalApi.open();
  else if (action === 'toggle-measure') measureToolApi.toggle();
  else if (action === 'toggle-cursor-coords') toggleShowCursorCoords();
  else if (action === 'reset-layout') window.layoutEditorApi?.resetLayout();
  else if (action === 'toggle-layout-edit') window.layoutEditorApi?.toggle();
  else if (action === 'canvas-fit-view') canvasViewApi.fitView();
  else if (action === 'canvas-zoom-in') canvasViewApi.zoomIn();
  else if (action === 'canvas-zoom-out') canvasViewApi.zoomOut();
});
window.electronAPI?.onCrashReportingPreferenceChanged?.(({ enabled } = {}) => {
  if (!state.settings) return;
  state.settings.automaticCrashReporting = enabled === true;
  settingsModalApi.applySettingsToDialog(state.settings);
});

// View → Live Coordinates. Flips state.settings.showCursorCoords, persists it
// so the choice survives restart, and syncs the measure tool immediately so
// the chip appears / disappears without waiting for a redraw.
async function toggleShowCursorCoords() {
  if (!state.settings) return;
  const next = !state.settings.showCursorCoords;
  state.settings.showCursorCoords = next;
  measureToolApi?.setShowCursorCoords(next);
  try {
    await window.electronAPI?.saveAppSettings?.(state.settings);
  } catch (err) {
    console.error('[Settings] Failed to persist showCursorCoords toggle:', err);
  }
}

// Snapshot of the current solver settings so other modules don't have to reach
// into the settings modal directly.
function currentNestingSettings() {
  return settingsModalApi.currentNestingSettings();
}

// Returns which layer (1-based) of a drawing holds engraving, and takes labels
// without a machine layer for them; null when none does.
function engravingLayerIndex(settings = currentNestingSettings()) {
  const raw = settings?.engravingLayer;
  if (raw === 'off' || raw === false || raw == null || raw === '') return null;
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 2;
}

function batchLayerAtIndex(index) {
  if (!Number.isFinite(index) || index < 1) return null;
  for (const file of state.files || []) {
    const layer = Array.isArray(file?.layers) ? file.layers[index - 1] : null;
    if (layer?.name || layer?.color) return layer;
  }
  return null;
}

// Picks the best available colour for engraving text: uses the configured
// layer colour when present, then falls back to a constant
// default so the label is always visible regardless of DXF layer setup.
function resolveEngravingColor(layers = []) {
  if (machineMarkLayer()) return machineMarkLayer().color;
  const idx = engravingLayerIndex();
  if (idx !== null && layers[idx - 1]?.color) return layers[idx - 1].color;
  if (idx !== null && batchLayerAtIndex(idx)?.color) return batchLayerAtIndex(idx).color;
  if (idx !== null && FALLBACK_PALETTE.length) return FALLBACK_PALETTE[(idx - 1) % FALLBACK_PALETTE.length];
  return DEFAULT_ENGRAVING_COLOR;
}

// The machine's layer for engraving and labels, if it has one.
function machineMarkLayer() {
  return materialLibrary.layerPlan().find(layer => layer.takes === 'marks');
}

// How wide the machine in use cuts the job's sheets (forSheets in shared/kerf.js).
const jobKerf = () => window.NestKerf.forSheets([...state.sheets, ...sheetStockApi?.sheetsInUse() || []]
  .map(sheet => materialLibrary.kerf(sheet.materialId)));

// DXF service — parses DXF files into shape data and builds the JSON payload
// that the solver and the export pipeline both consume.
const dxfServiceApi = window.NestDxfService.createDxfService({
  state,
  getCurrentNestingSettings: currentNestingSettings,
  getMachineLayers: () => materialLibrary.layerPlan(),
  getKerf: jobKerf,
});

// Canvas view — renders the solver's SVG output into the viewport, manages
// per-sheet tabs, and handles pan/zoom.
const canvasViewApi = window.NestCanvasView.createCanvasView({
  state,
  dom,
  getCurrentNestingSettings: currentNestingSettings,
  setNestStatsTone,
  syncViewportEmptyState,
});

window.addEventListener('nest-theme-changed', () => {
  filesPaneApi?.syncFileColors();
  if (typeof window.refreshDXFPreview === 'function') window.refreshDXFPreview();
  if (state.sheets.length || state.stockSheets?.length) {
    canvasViewApi.showNestResult(state.activeStripIndex || 0);
  }
});

// Sheets pane — the list of configured sheets in the left sidebar.  Keeps the
// tab row in sync whenever sheets are added, removed or reordered.
let sheetModalApi = null;
let sheetStockApi = null;
const sheetsPaneApi = window.NestSheetsPane.createSheetsPane({
  state,
  dom,
  schedulePersistJobState,
  getOpenSheetEditor: () => sheetModalApi?.openSheetEditor,
  renderTabs: canvasViewApi.renderTabs,
  getStock: () => sheetStockApi,
});

// Sheets on hand — saved between jobs and filled before the automatic sheet.
sheetStockApi = window.NestSheetStockView.createSheetStockView({
  state,
  dom,
  materials: materialLibrary,
  getSettings: currentNestingSettings,
  schedulePersistJobState,
  renderSheets: () => sheetsPaneApi.renderSheets(),
  showMessage(tone, text) {
    setNestStatsTone(tone);
    dom.nestStats.textContent = text;
    dom.nestStats.title = '';
  },
});

// Sheet modal — the dialog for adding or editing a single sheet (dimensions,
// material, infinite-roll vs fixed-size mode).
sheetModalApi = window.NestSheetModal.createSheetModal({
  state,
  dom,
  schedulePersistJobState,
  renderSheets: sheetsPaneApi.renderSheets,
  materialPicker: materialLibrary.picker(dom.sheetMaterial, document.getElementById('sheetMaterialLink')),
  getStock: () => sheetStockApi,
});
// Sheets on hand by size open in the same "Sheet by size" dialog.
sheetStockApi.setSizeEditor(id => sheetModalApi.openStockSheet(id));

// Export service — the DXF export modal that shows per-sheet utilisation and
// writes one .dxf file per sheet to a user-chosen folder.
const exportServiceApi = window.NestExportService.createExportService({
  state,
  dom,
  getCurrentNestingSettings: currentNestingSettings,
  getStripPreviewSvg: index => canvasViewApi.stripPreviewSvg(index),
  onExported: geometry => sheetStockApi.afterExport(geometry),
  getMaterial: () => sheetStockApi.currentMaterial(),
  getCutRates: materialId => materialLibrary.cutRates(materialId),
  getLayers: materialId => materialLibrary.layerPlan(materialId),
  getNcePresets: materialId => materialLibrary.ncePresets(materialId),
});

// Files pane — the list of loaded DXF files in the left sidebar with per-shape
// quantity controls and the sketch-preview button.
const filesPaneApi = window.NestFilesPane.createFilesPane({
  state,
  dom,
  schedulePersistJobState,
  hydrateFileShapesForList: dxfServiceApi.hydrateFileShapesForList,
});

// Out-of-date notice over the canvas once the parts list no longer matches
// the layout on screen.
const staleResultBannerApi = window.NestStaleResultBanner.createStaleResultBanner({ state, dom, getKerf: jobKerf });
const runCountdownApi = window.NestRunCountdown.createRunCountdown({ state, dom });
const runSummaryApi = window.NestRunSummary.createRunSummary({
  state, dom, materialUse: () => canvasViewApi.materialUse(),
});

// Parts history — persisted snapshot stack that powers the revert popover
// in the Parts header. Snapshots only fire when a nesting run starts, so this
// needs the files pane (for renderFiles) but must exist before the nesting
// service (which triggers the snapshot).
const partsHistoryApi = window.NestPartsHistory.createPartsHistory({
  state,
  dom,
  renderFiles: filesPaneApi.renderFiles,
  schedulePersistJobState,
  persistJobStateNow,
});
partsHistoryApi.init();

// Nesting service — kicks off and monitors a solver run, polls for results, and
// hands the finished placement data to the canvas view.
const nestingServiceApi = window.NestNestingService.createNestingService({
  state,
  dom,
  getCurrentNestingSettings: currentNestingSettings,
  exportPlacementJSON: dxfServiceApi.exportPlacementJSON,
  setStatus,
  setNestStatsTone,
  showNestResult: canvasViewApi.showNestResult,
  renderTabs: canvasViewApi.renderTabs,
  syncExportButton: exportServiceApi.syncExportButton,
  partsHistory: partsHistoryApi,
  setPartFitWarnings: filesPaneApi.setFitWarnings,
  sheetStock: sheetStockApi,
  getKerf: jobKerf,
});

// DXF preview modal — opens the shape-selection overlay where users can pick
// which contours to include and set per-shape quantities.
const dxfPreviewModalApi = window.NestDxfPreviewModalView.createDxfPreviewModal({
  state,
});

// Measure tool — bottom-left coord readout (always on) + click-to-measure
// mode toggled by the ruler button in the canvas toolbar or by the
// View → Measure menu item.
const measureToolApi = window.NestMeasureTool.createMeasureTool({
  state,
  dom,
});
measureToolApi.init();
// Exposed globally so canvas-view (defined earlier) can reset the measurement
// when the user switches sheet tabs — otherwise a ruler drawn against one
// sheet lingers on top of another sheet's parts.
window.measureToolApi = measureToolApi;

// Status info — the ⓘ with the sheet's details in the status bar.
window.statusInfoApi = window.NestStatusInfo.createStatusInfo({ state, dom });

// Sheet strip — the small sheet previews in the canvas footer.
window.sheetStripApi = window.NestSheetStrip.createSheetStrip({
  state,
  dom,
  canvasView: canvasViewApi,
  getSettings: currentNestingSettings,
});
window.sheetStripApi.bind();

window.layoutEditorApi = window.NestPlacementEditorView.createPlacementEditorView({
  state, dom, canvasView: canvasViewApi,
  measureSharedEdges: exportServiceApi.measureSharedEdges,
});
window.layoutEditorApi.bind();

// Cut toolbar — takes the place of Run / Stop while a layout is edited.
window.NestCamToolbar.createCamToolbar({
  state,
  editor: window.layoutEditorApi,
  findSharedEdges: exportServiceApi.findSharedEdges,
  previewCam: exportServiceApi.previewCam,
  viewLayers: exportServiceApi.viewLayers,
  hasMachine: () => !!materialLibrary.machineInUse(),
  manageLayers: () => settingsModalApi.openLayers(),
  async linkLayer(name, layerId) {
    const problem = await materialLibrary.linkLayer(name, layerId);
    machinePickerApi.render(); // redraws the tool with the new layers
    return problem;
  },
  getSettings: currentNestingSettings,
  // "Cut shared edges once" is the export setting "Deduplicate shared edges".
  saveSetting,
}).bind();

// Part-name tooltip — a cursor-following label naming the source file of the
// part under the pointer. It is a cursor readout like the coordinate chip, so
// it follows the same View → Live Coordinates switch, and it steps aside while
// the measure tool is active so it never crowds the crosshair and snap ring.
const partHoverTooltipApi = window.NestPartHoverTooltip.createPartHoverTooltip({
  state,
  dom,
  isEnabled: () => measureToolApi.isShowCursorCoords() && !measureToolApi.isActive()
    // It would cover the cuts being watched.
    && window.layoutEditorApi.getTool() !== 'preview',
});
partHoverTooltipApi.init();

// ─── Global surface ───────────────────────────────────────────────────────────
// A handful of functions need to be reachable from other script files (notably
// dxf-preview.js which runs in its own module scope).  We attach only what is
// genuinely cross-module; everything else stays local.
window.state = state;
window.renderFiles = filesPaneApi.renderFiles;
window.schedulePersistJobState = schedulePersistJobState;
window.getCurrentNestingSettings = currentNestingSettings;
window.getPartLabelText = partLabelFromName;
window.getPartLabelConfig = (layers = []) => {
  const { markText, markCount, markHeight, markStyle } = currentNestingSettings();
  return {
    enabled: markText !== 'off',
    color: resolveEngravingColor(layers),
    onMachineLayer: !!machineMarkLayer(),
    text: markText,
    count: markCount,
    height: markHeight,
    style: markStyle,
    names: state.files.map(file => partLabelFromName(file.name)),
  };
};
window.removeJobFileById = filesPaneApi.removeJobFileById;
window.openDXFPreview = dxfPreviewModalApi.openDXFPreview;
window.parseDXFToShapes = window.NestDxfPreviewService.parseDXFToShapes;
window.refreshDXFPreview = dxfPreviewModalApi.refreshDXFPreview;

window.addEventListener('nest-language-changed', () => {
  setStatus(state.status || 'idle');
  filesPaneApi.renderFiles();
  sheetsPaneApi.renderSheets();
  sheetModalApi.updateSheetModeControls();
  measureToolApi.onLanguageChanged();
  partsHistoryApi.onLanguageChanged();
  exportServiceApi.refreshUnits();
  canvasViewApi.renderTabs();
  canvasViewApi.showNestResult(state.activeStripIndex || 0);
  dxfPreviewModalApi.refreshLabels();
});

// ─── Drag-and-drop helpers ────────────────────────────────────────────────────

// Shows lightweight, user-facing import status during drag-and-drop without
// exposing raw browser event details in production builds.
function showDragDebug(message, details = '') {
  const normalized = String(message || '');
  const previousText = dom.nestStats.textContent;
  const previousTitle = dom.nestStats.title;
  let userMessage = window.NestI18n.t('parts.dropToImport');
  if (/^added\s+\d+/i.test(normalized)) {
    const count = Number.parseInt(normalized.match(/^added\s+(\d+)/i)?.[1], 10) || 0;
    userMessage = window.NestI18n.t('parts.imported', { count });
  } else if (/^drop ignored:/i.test(normalized)) {
    userMessage = window.NestI18n.t('parts.noneInDrop');
  }

  if (details) console.debug('[DND]', normalized, details);
  else if (normalized) console.debug('[DND]', normalized);

  setNestStatsTone('');
  dom.nestStats.textContent = userMessage;
  dom.nestStats.title = '';
  if (dragDebugTimer) window.clearTimeout(dragDebugTimer);
  dragDebugTimer = window.setTimeout(() => {
    if (dom.nestStats.textContent === userMessage) {
      dom.nestStats.textContent = previousText || window.NestI18n.t('parts.dropToImport');
      dom.nestStats.title = previousTitle || '';
    }
  }, 5000);
}

// Converts the browser's raw FileList into the plain objects the app uses
// internally, filtering out anything that isn't a .dxf file.  Electron exposes
// a real filesystem path on each File; we grab that so the solver can read it.
function normalizeDroppedFiles(fileList) {
  const files = [...fileList]
    .filter(f => f.name.toLowerCase().endsWith('.dxf'))
    .map(f => ({
      name: f.name,
      size: f.size,
      path: f.path || window.electronAPI?.getPathForDroppedFile?.(f) || null,
    }));
  showDragDebug(
    `normalized ${files.length} DXF file${files.length === 1 ? '' : 's'}`,
    files.map(f => `${f.name} :: ${f.path || 'no-path'}`).join('\n')
  );
  return files;
}

// GNOME file managers can expose local drops as URI text instead of File
// objects, particularly under Wayland or strict Snap confinement.
function droppedFileFromUri(uri) {
  try {
    const url = new URL(String(uri || '').trim());
    if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) return null;
    let filePath = decodeURIComponent(url.pathname);
    if (/^\/[a-z]:\//i.test(filePath)) filePath = filePath.slice(1);
    const name = filePath.split(/[\\/]/).filter(Boolean).pop() || '';
    if (!name) return null;
    return { name, size: 0, path: filePath };
  } catch {
    return null;
  }
}

function extractDroppedUriFiles(dt) {
  const payloads = [];
  ['text/uri-list', 'x-special/gnome-copied-files'].forEach(type => {
    try {
      const payload = dt?.getData?.(type);
      if (payload) payloads.push(payload);
    } catch {
      // Continue with the standard FileList when a drag source blocks access.
    }
  });

  return payloads
    .flatMap(payload => String(payload).split(/\r?\n/))
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#') && !/^(copy|cut)$/i.test(line))
    .map(droppedFileFromUri)
    .filter(Boolean);
}

// Some Windows drag sources populate DataTransfer.items more reliably than
// DataTransfer.files, while GNOME can provide file URIs. Normalize all three
// representations and de-duplicate by path/name.
function extractDroppedFileObjects(dt) {
  const files = [];
  const seen = new Set();

  const pushFile = (file) => {
    if (!file) return;
    const name = String(file.name || '');
    if (!name) return;
    const path = file.path || window.electronAPI?.getPathForDroppedFile?.(file) || '';
    const key = `${path}::${name}::${file.size || 0}`;
    if (seen.has(key)) return;
    seen.add(key);
    files.push(file);
  };

  Array.from(dt?.files || []).forEach(pushFile);
  Array.from(dt?.items || [])
    .filter(item => item?.kind === 'file')
    .forEach(item => {
      try {
        pushFile(item.getAsFile());
      } catch {
        // Ignore per-item extraction failures and keep the rest of the drop.
      }
    });
  extractDroppedUriFiles(dt).forEach(pushFile);

  return files;
}

// Quick guard used in drag-enter/over handlers: returns true when the
// DataTransfer actually carries file content rather than, say, selected text.
function dataTransferHasFiles(dt) {
  if (!dt) return false;
  if (dt.files?.length) return true;
  if (Array.from(dt.items || []).some(item => item.kind === 'file')) return true;
  return Array.from(dt.types || []).some(type => (
    type === 'text/uri-list' || type === 'x-special/gnome-copied-files'
  ));
}

// Central handler for any drop event.  Extracts files from the DataTransfer,
// hands them to the files pane, and logs what happened to the debug bar.
// Returns true when at least one DXF was found and accepted.
function handleDroppedDataTransfer(dt) {
  showDragDebug(
    `drop received: ${dt?.files?.length || 0} file${dt?.files?.length === 1 ? '' : 's'}`,
    [
      `types: ${Array.from(dt?.types || []).join(', ') || 'none'}`,
      ...Array.from(dt?.files || []).map(f => `${f.name} :: ${f.path || 'no-path'}`),
    ].join('\n')
  );
  const files = normalizeDroppedFiles(extractDroppedFileObjects(dt));
  if (!files.length) {
    showDragDebug('drop ignored: no DXF files found');
    return false;
  }
  filesPaneApi.addFiles(files);
  showDragDebug(
    `added ${files.length} DXF file${files.length === 1 ? '' : 's'}`,
    files.map(f => `${f.name} :: ${f.path || 'no-path'}`).join('\n')
  );
  return true;
}

// The left-side lists overflow vertically but they live inside a flex layout
// that prevents the default scroll behaviour.  This fixes wheel-scroll so
// they feel natural without breaking parent-container scroll.
function bindExplicitListScroll(listEl) {
  if (!listEl) return;
  listEl.addEventListener('wheel', e => {
    if (listEl.scrollHeight <= listEl.clientHeight) return;
    e.preventDefault();
    listEl.scrollTop += e.deltaY;
  }, { passive: false });
}

// A DXF file dropped on the Sheets section is a sheet on hand, not a part:
// it opens the "Sheet from DXF" dialog, one file at a time.
function handleSheetDrop(dt) {
  const files = normalizeDroppedFiles(extractDroppedFileObjects(dt));
  if (!files.length) return false;
  sheetStockApi.importDxf(files[0]);
  if (files.length > 1) {
    setNestStatsTone('warning');
    dom.nestStats.textContent = window.NestI18n.t('stock.dropOne');
    dom.nestStats.title = '';
  }
  return true;
}

// Wires up all drag-and-drop surfaces: the dedicated drop zone in the sidebar,
// the canvas area (so you can drop onto a result mid-session), and a global
// window-level listener that catches drops landing anywhere else on the page.
function bindDragAndDrop() {
  dom.dropZone.addEventListener('dragover', e => {
    e.preventDefault();
    dom.dropZone.classList.add('drag-over');
  });
  dom.dropZone.addEventListener('dragenter', e => {
    e.preventDefault();
    dom.dropZone.classList.add('drag-over');
  });
  dom.dropZone.addEventListener('dragleave', () => dom.dropZone.classList.remove('drag-over'));
  dom.dropZone.addEventListener('drop', e => {
    e.preventDefault();
    dom.dropZone.classList.remove('drag-over');
    handleDroppedDataTransfer(e.dataTransfer);
  });

  // Clicking the drop zone opens the native file picker as an alternative to
  // dragging — useful on touchpads or when files are buried deep in Finder.
  dom.dropZone.addEventListener('click', async () => {
    if (window.electronAPI?.openFileDialog) {
      const files = await window.electronAPI.openFileDialog();
      filesPaneApi.addFiles(files);
    }
  });

  dom.canvasArea.addEventListener('dragover', e => e.preventDefault());
  dom.canvasArea.addEventListener('drop', e => {
    e.preventDefault();
    handleDroppedDataTransfer(e.dataTransfer);
  });

  // The Sheets section takes files as sheets (handleSheetDrop); everywhere
  // else they are parts. The highlight shows which one a drop will be.
  const sheetsSection = document.querySelector('.sheets-section');
  const overSheets = e => !!sheetStockApi && !!sheetsSection?.contains(e.target);
  const showDropTarget = e => {
    if (!dataTransferHasFiles(e.dataTransfer)) return;
    const sheets = overSheets(e);
    sheetsSection?.classList.toggle('drag-over', sheets);
    dom.dropZone.classList.toggle('drag-over', !sheets);
  };
  const clearDropTarget = () => {
    dom.dropZone.classList.remove('drag-over');
    sheetsSection?.classList.remove('drag-over');
  };

  // Capture-phase listeners on the window catch drops that miss every named
  // target (e.g. the user drags onto the title bar area).
  window.addEventListener('dragenter', e => {
    e.preventDefault();
    showDragDebug(`dragenter: files=${e.dataTransfer?.files?.length || 0} items=${e.dataTransfer?.items?.length || 0}`);
    showDropTarget(e);
  }, true);

  window.addEventListener('dragover', e => {
    e.preventDefault();
    showDragDebug(`dragover: files=${e.dataTransfer?.files?.length || 0} items=${e.dataTransfer?.items?.length || 0}`);
    showDropTarget(e);
  }, true);

  window.addEventListener('drop', e => {
    e.preventDefault();
    clearDropTarget();
    if (overSheets(e)) {
      e.stopPropagation();
      handleSheetDrop(e.dataTransfer);
      return;
    }
    handleDroppedDataTransfer(e.dataTransfer);
  }, true);

  // Remove the highlight when the drag leaves the entire browser window,
  // not just one individual element (dragleave fires for every child otherwise).
  window.addEventListener('dragleave', e => {
    if (e.target === document || e.target === document.documentElement || e.target === document.body) {
      clearDropTarget();
    }
  }, true);
}

// Closes any modal when the user clicks the dark overlay behind it.
// The sheet modal has its own close logic, so we delegate to that API
// instead of just removing the class directly.
function bindOverlayClose() {
  [dom.settingsModal, dom.sheetModal].forEach(modal => {
    window.NestHelpers.onBackdropClick(modal, () => {
      if (modal === dom.sheetModal) {
        sheetModalApi.closeSheetDialog();
        return;
      }
      settingsModalApi.close();
    });
  });
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────
// Called once on page load.  Binds all event listeners, restores persisted job
// state (files + sheets from the last session), and brings every service module
// to life.  Order matters: sheets must render before tabs, and settings must
// load before the first preview attempt.
(async function bootstrapRenderer() {
  const timings = { bootstrapStartMs: performance.now() };
  if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
    let count = 0;
    let longest = 0;
    const collect = entries => {
      for (const entry of entries) {
        count++;
        longest = Math.max(longest, entry.duration);
      }
    };
    const observer = new PerformanceObserver(list => collect(list.getEntries()));
    observer.observe({ type: 'longtask', buffered: true });
    setTimeout(() => {
      collect(observer.takeRecords());
      observer.disconnect();
      window.electronAPI.reportStartupTimings({ rendererLongTasks: count, rendererLongestTaskMs: longest });
    }, 120000);
  }
  await window.NestI18n?.initialize?.();
  filesPaneApi.bind();
  staleResultBannerApi.bind();
  runCountdownApi.bind();
  runSummaryApi.bind();
  sheetsPaneApi.renderSheets();
  sheetModalApi.bind();
  sheetStockApi.bind();
  settingsModalApi.bind();
  canvasViewApi.bind();
  exportServiceApi.bind();
  nestingServiceApi.bind();
  bindFeedbackBanner();
  bindDragAndDrop();
  bindOverlayClose();
  bindExplicitListScroll(dom.fileList);
  bindExplicitListScroll(dom.sheetList);
  customSelectsApi?.enhanceModalSelects?.();
  linuxAppMenuApi?.bind?.();

  const settingsStarted = performance.now();
  await settingsModalApi.loadPersistedSettings(timings);
  timings.settingsMs = performance.now() - settingsStarted;
  measureToolApi?.setShowCursorCoords(state.settings?.showCursorCoords !== false);
  measureToolApi?.onUnitsChanged();
  void materialLibrary.load().then(library => {
    machinePickerApi.render();
    // NCE was chosen for a Weihong machine that is gone.
    if (state.settings.exportFormat === 'nce' && library && !library.machines.some(item => item.controller === 'weihong')) {
      saveSetting('exportFormat', 'dxf').catch(error => console.error('[Settings] Failed to save the file format:', error));
    }
  });
  exportServiceApi.loadLastExportFolder();
  sheetModalApi.syncUnits();
  sheetModalApi.updateSheetModeControls();
  syncViewportEmptyState(true);

  // Restore the previous session's files and sheets, then re-render both lists.
  // If nothing was saved (first launch), we start clean.
  const restoreStarted = performance.now();
  const restored = await hydrateJobState(timings);
  timings.restoreMs = performance.now() - restoreStarted;
  const renderStarted = performance.now();
  if (!restored) {
    state.files = [];
    state.sheets = [];
  }

  // Older saved jobs may have shape quantities but not the preview-setting
  // metadata used to decide whether those saved shapes are still valid. When
  // that metadata is missing, opening the preview would reparse the DXF and
  // reset quantities back to 1. Backfill it once from the current settings.
  const currentSettings = currentNestingSettings();
  const contourMethod = String(currentSettings?.sketchContourMethod || 'auto');
  const multiSketchDetection = !!currentSettings?.multiSketchDetection;
  let backfilledLegacyFileMetadata = false;
  state.files.forEach(file => {
    if (!Array.isArray(file?.shapes) || !file.shapes.length) return;
    if (typeof file._multiSketchDetection !== 'boolean') {
      file._multiSketchDetection = multiSketchDetection;
      backfilledLegacyFileMetadata = true;
    }
    if (!file._sketchContourMethod) {
      file._sketchContourMethod = contourMethod;
      backfilledLegacyFileMetadata = true;
    }
  });
  if (backfilledLegacyFileMetadata) schedulePersistJobState();

  // Parts history is created before async job hydration, so capture the true
  // restored baseline only after saved files and compatibility metadata load.
  partsHistoryApi.captureBaseline();
  filesPaneApi.renderFiles();
  sheetsPaneApi.renderSheets();
  exportServiceApi.syncExportButton();
  canvasViewApi.showNestResult(state.activeStripIndex || 0);

  // First-launch onboarding — opens the modal only if the user hasn't
  // completed (or skipped) it before. The modal applies a material preset
  // to settings and seeds the first sheet when the workspace is empty.
  // Re-renders fire via the modal's `onApplied` callback so the user
  // sees their new defaults instantly rather than on next launch.
  onboardingModalApi?.open();

  // "Setup assistant" row in Settings → Privacy re-opens the onboarding
  // modal in force mode (ignores `onboardingCompleted`). Used when the
  // user switches materials or wants to redo the opt-in choices.
  const reopenOnboardingBtn = document.getElementById('reopenOnboarding');
  reopenOnboardingBtn?.addEventListener('click', () => {
    settingsModalApi.close?.();
    onboardingModalApi?.open({ force: true });
  });
  timings.readyMs = performance.now();
  timings.renderMs = timings.readyMs - renderStarted;
  window.electronAPI.reportStartupTimings({
    ...timings, fileCount: state.files.length, historyCount: state.partsHistory.length,
  });
})();
