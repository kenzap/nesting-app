'use strict';

(function defineExportService(globalScope) {
  function createExportService({
    state, dom, getCurrentNestingSettings = () => ({}), getStripPreviewSvg = () => '',
    // After an export: sheets on hand count down (views/sheet-stock.js).
    // Answers a note for the status line, or ''.
    onExported = async () => '',
    // The job's material when there is no automatic sheet.
    getMaterial = () => '',
    // What the machine in use says about cutting a material (cutRates in
    // shared/profiles/machines.js); {} without a machine.
    getCutRates = () => ({}),
    // The machine's layers for a material (layerPlan there); [] without one.
    getLayers = () => [],
    // What an NCE file needs for a material (exportPresets in
    // shared/profiles/nce.js); null when the machine takes none.
    getNcePresets = () => null,
  }) {
    const t = globalScope.NestI18n.t;
    const { resolveMeasurementSystem, unitLabel, formatLength, formatLongLength } = globalScope.NestUnits;
    let exportFolderPath = null;
    let exportFolderBookmark = null;
    // Per-sheet estimates for the whole nest: { lengths, pierces, runs, layers }, or a
    // pending promise of them. The summary sums the selected sheets.
    let cutEstimate;
    let estimates = null;
    // True once the estimate for this nest has come back without numbers.
    let estimateFailed = false;
    // Sheets (by index in the nest) to print and export, and the result they
    // were chosen for: a new nest selects all of its sheets again.
    let selected = new Set();
    let selectionFor = null;
    const thumbnails = new WeakMap();
    const byId = id => globalScope.document?.getElementById(id) || null;

    const PRINT_ICON = `
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M4 6V2.75C4 2.34 4.34 2 4.75 2h6.5c.41 0 .75.34.75.75V6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M4.75 10H3.5A1.5 1.5 0 012 8.5v-1A1.5 1.5 0 013.5 6h9A1.5 1.5 0 0114 7.5v1a1.5 1.5 0 01-1.5 1.5h-1.25" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M4.75 9.5h6.5V13a1 1 0 01-1 1h-4.5a1 1 0 01-1-1V9.5z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>
        <circle cx="11.5" cy="7.9" r=".7" fill="currentColor"/>
      </svg>
    `;

    const DOWNLOAD_ICON = `
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8 2v7.25M5.25 6.5L8 9.25 10.75 6.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M3 11.5V13a1 1 0 001 1h8a1 1 0 001-1v-1.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    `;

    const CARET_ICON = `
      <svg class="export-print-caret" width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
        <path d="M2.5 4l2.5 2.5L7.5 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    `;

    function setActionButtonLabel(button, label, iconMarkup, trailing = '') {
      if (!button) return;
      button.innerHTML = `${iconMarkup}<span>${label}</span>${trailing}`;
    }

    function exportErrorMessage(error) {
      if (['EBUSY', 'EPERM', 'EACCES', 'EROFS'].includes(error.code)) return t('export.writeBlocked');
      if (['ENOSPC', 'EDQUOT'].includes(error.code)) return t('export.diskFull');
      const nce = { NCE_MACHINE: 'nceMachine', NCE_PRESET: 'ncePreset', NCE_MIXED: 'nceMixed', NCE_LAYER: 'nceLayer', NCE_TEMPLATE: 'nceTemplate' }[error.code];
      if (nce) return t(`export.${nce}`, { ...error.details, material: globalScope.NestUnits.localMaterial(error.details?.material) || t('sheet.noMaterial') });
      return error.message || t('export.exportFailed');
    }

    // Returns true only when there's a completed (non-preview) solver result.
    // Used to gate the Print and Export actions so partial/preview runs can't be used.
    function canExportFinalSheets() {
      return !!(state.nestResult?.strips?.length && !state.nestResult?.is_preview);
    }

    function sheetModeForStrip(strip, sheet) {
      return String(strip?.sheet_width_mode || sheet?.widthMode || 'fixed');
    }

    function sheetMarginForStrip(strip) {
      return Math.max(0, Number(strip?.sheet_margin) || 0);
    }

    // The first displayed dimension is the strip height, not the length along it.
    function exportSheetHeightForStrip(strip, sheet) {
      return Number(strip?.strip_height) || Number(sheet?.height) || 0;
    }

    // Sparrow reports the usable width. Fixed sheets keep their configured outer
    // width; dynamically sized sheets restore both margin bands around that width.
    function exportSheetWidthForStrip(strip, sheet) {
      const mode = sheetModeForStrip(strip, sheet);
      if (mode === 'fixed') {
        const configuredWidth = Number(strip?.sheet_width ?? sheet?.width);
        if (Number.isFinite(configuredWidth) && configuredWidth > 0) return configuredWidth;
      }
      const rawWidth = Number(strip?.strip_width) || 0;
      return rawWidth > 0 ? rawWidth + (sheetMarginForStrip(strip) * 2) : 0;
    }

    // Recalculates density against the fixed target area so utilisation bars in the
    // export modal are accurate even when the sheet is in fixed-width mode.
    function exportSheetDensityForStrip(strip, sheet) {
      const rawDensity = Number(strip?.density);
      if (!Number.isFinite(rawDensity)) return 0;

      const rawWidth = Number(strip?.strip_width);
      const outerHeight = exportSheetHeightForStrip(strip, sheet);
      const margin = sheetMarginForStrip(strip);
      const rawHeight = outerHeight - (margin * 2);
      const targetWidth = exportSheetWidthForStrip(strip, sheet);

      if (!Number.isFinite(rawWidth) || rawWidth <= 0 || !Number.isFinite(rawHeight) || rawHeight <= 0 ||
          !Number.isFinite(outerHeight) || outerHeight <= 0) {
        return rawDensity;
      }
      if (sheetModeForStrip(strip, sheet) !== 'fixed' && margin === 0) return rawDensity;

      const usedArea = rawDensity * rawWidth * rawHeight;
      const outerArea = targetWidth * outerHeight;
      if (!Number.isFinite(outerArea) || outerArea <= 0) return rawDensity;
      return usedArea / outerArea;
    }

    function measurementSystem() {
      return resolveMeasurementSystem(getCurrentNestingSettings()?.measurementSystem);
    }

    function formatExportDimension(mm, unitSystem) {
      if (unitSystem === 'metric') return String(Math.ceil(Number(mm) || 0));
      return formatLength(mm, {
        system: unitSystem,
        imperialPrecision: 2,
        includeUnit: false,
      });
    }

    // Maps a utilisation percentage to a CSS modifier class used to colour the
    // progress bar: empty string = good (≥75%), 'warn' = medium, 'low' = poor.
    function utilClass(pct) {
      if (pct >= 75) return '';
      if (pct >= 50) return 'warn';
      return 'low';
    }
    const utilTone = pct => `util-${utilClass(pct) || 'good'}`;

    // Trims a long filesystem path down to the last two segments so it fits
    // in the folder label without overflowing the modal layout.
    function shortPath(fullPath) {
      const parts = (fullPath || '').replace(/\\/g, '/').split('/').filter(Boolean);
      return parts.slice(-2).join('/');
    }

    function refreshActionButtons() {
      syncSelection();
      const canPrint = canExportFinalSheets() && selected.size > 0;
      const canExport = canPrint;

      if (dom.printReportBtn) {
        // With pricing set up, Print asks which report to print.
        const choose = hasPricing();
        dom.printReportBtn.disabled = !canPrint;
        dom.printReportBtn.classList.remove('btn-success');
        setActionButtonLabel(dom.printReportBtn, t('export.print'), PRINT_ICON, choose ? CARET_ICON : '');
        if (choose) {
          dom.printReportBtn.setAttribute('aria-haspopup', 'menu');
          dom.printReportBtn.setAttribute('aria-controls', 'printMenu');
        } else {
          dom.printReportBtn.removeAttribute('aria-haspopup');
          dom.printReportBtn.removeAttribute('aria-controls');
        }
        if (!choose || !canPrint) closePrintMenu();
      }

      if (dom.exportSheetsBtn) {
        dom.exportSheetsBtn.disabled = !canExport;
        dom.exportSheetsBtn.classList.remove('btn-success');
        setActionButtonLabel(dom.exportSheetsBtn, t('export.export'), DOWNLOAD_ICON);
      }
    }

    // Stores the chosen folder path, updates the label, resets any success/error colour,
    // and enables the Export button so the user can immediately trigger the export.
    function applyExportFolder(folderPath, bookmark = null) {
      exportFolderPath = folderPath;
      exportFolderBookmark = bookmark || null;
      syncFolderLink();
      refreshActionButtons();
    }

    // Footer: "Export to <folder> ›" once a folder is known, otherwise a
    // "Choose Folder" link. Export also asks for a folder when none is set.
    function syncFolderLink() {
      const name = byId('exportFolderName');
      const link = dom.exportChooseFolder;
      if (!name || !link) return;
      name.textContent = exportFolderPath ? shortPath(exportFolderPath) : t('export.chooseFolder');
      link.title = exportFolderPath || '';
      link.classList.toggle('is-empty', !exportFolderPath);
    }

    // One status line under the sheets: the export result (with Open folder
    // and the feedback prompt), an error, or a short note.
    function showStatus(kind = null, text = '') {
      const row = byId('exportResult');
      if (!row) return;
      row.hidden = !kind;
      row.classList.toggle('is-error', kind === 'error');
      row.classList.toggle('is-note', kind === 'note');
      const textEl = byId('exportResultText');
      if (textEl) textEl.textContent = text;
      const success = kind === 'success';
      const openFolder = byId('exportOpenFolder');
      const canOpen = success && !!globalScope.electronAPI?.openLastExportFolder;
      if (openFolder) openFolder.hidden = !canOpen;
      const feedback = byId('exportResultFeedback');
      if (feedback) feedback.hidden = !success;
    }

    function normalizeStoredExportFolder(saved) {
      if (!saved) return null;
      if (typeof saved === 'string') {
        return saved.trim() ? { path: saved, bookmark: null } : null;
      }
      if (typeof saved?.path === 'string' && saved.path.trim()) {
        return {
          path: saved.path,
          bookmark: typeof saved?.bookmark === 'string' && saved.bookmark.trim()
            ? saved.bookmark
            : null,
        };
      }
      return null;
    }

    // On startup, reads __lastExportFolder from the app settings file and restores it
    // so the previous export destination is pre-filled without user action.
    async function loadLastExportFolder() {
      if (!window.electronAPI?.loadAppSettings) return;
      const result = await window.electronAPI.loadAppSettings();
      const saved = normalizeStoredExportFolder(result?.settings?.__lastExportFolder);
      if (saved) {
        applyExportFolder(saved.path, saved.bookmark);
      } else {
        refreshActionButtons();
      }
    }

    // Persists the chosen folder path into app settings so it survives app restarts.
    async function saveLastExportFolder(folderPath) {
      if (!window.electronAPI?.loadAppSettings || !window.electronAPI?.saveAppSettings) return;
      const result = await window.electronAPI.loadAppSettings();
      const settings = {
        ...(result?.settings || {}),
        __lastExportFolder: {
          path: folderPath,
          bookmark: exportFolderBookmark || null,
        },
      };
      await window.electronAPI.saveAppSettings(settings);
    }

    // Opens the native folder-picker dialog via Electron, then applies and persists the
    // chosen path if the user didn't cancel.
    async function chooseExportFolder() {
      if (!window.electronAPI?.chooseExportFolder) return null;
      const result = await window.electronAPI.chooseExportFolder();
      if (result?.path) {
        applyExportFolder(result.path, result.bookmark || null);
        await saveLastExportFolder(result.path);
        return result.path;
      }
      return null;
    }

    function jobMaterial() {
      return (state.sheets[0] ? state.sheets[0].material : getMaterial()) || '';
    }

    // The material a sheet of the nest is cut from. A sheet on hand has its own:
    // as it is in the list now, or as it was when nested once it is used up.
    function materialOf(strip) {
      if (!strip.stock_id) return { material: jobMaterial(), materialId: state.sheets[0]?.materialId };
      const sheet = state.stockSheets?.find(entry => entry.id === strip.stock_id);
      return sheet ? { material: sheet.material || '', materialId: sheet.materialId }
        : { material: strip.stock_material ?? jobMaterial(), materialId: strip.stock_material_id };
    }

    // { cutSpeed, pierceTime, passes } for a sheet, and whose speed it is.
    function ratesOf(strip) {
      const { cutSpeed, pierceTime, passes, machine, own } = getCutRates(materialOf(strip).materialId);
      return { cutSpeed, pierceTime, passes, source: [machine, !own && t('export.defaultSpeed')].filter(Boolean).join(', ') };
    }

    // Cut time per layer of a sheet, from an estimate; null before layers.
    function layerTimes(result, i, strip) {
      return result?.runs?.[i] && globalScope.NestUnits.layerMinutes(result.runs[i], result.layers[i], ratesOf(strip));
    }
    const total = times => (times.every(Number.isFinite) ? times.reduce((a, b) => a + b, 0) : null);

    const machineRate = () => getCutRates().machineRate;

    function buildExportStrips({ selectedOnly = false } = {}) {
      const sheet = state.sheets[0] || {};
      const matchIdentical = !!getCurrentNestingSettings()?.matchIdentical;
      return (state.nestResult?.strips || []).map((strip, i) => ({
        sheet_number: i + 1,
        index: strip.index,
        json_path: strip.json_path,
        manual_edits: strip.manual_edits,
        manual_edits_version: strip.manual_edits_version,
        ...(strip.cam ? { cam: { ...strip.cam, matchIdentical } } : {}),
        layers: getLayers(materialOf(strip).materialId),
        strip_width: strip.strip_width,
        strip_height: exportSheetHeightForStrip(strip, sheet),
        sheet_width: exportSheetWidthForStrip(strip, sheet),
        sheet_width_mode: sheetModeForStrip(strip, sheet),
        sheet_margin: sheetMarginForStrip(strip),
        density: exportSheetDensityForStrip(strip, sheet),
        item_count: strip.item_count,
        material: materialOf(strip).material,
        ...(strip.stock_id ? { stock_id: strip.stock_id } : {}),
      })).filter((_, i) => !selectedOnly || selected.has(i));
    }

    function exportGeometry({ selectedOnly = false } = {}) {
      const settings = getCurrentNestingSettings();
      return {
        inputPath: state.nestInputPath || null,
        exportItems: state.lastPlacementExportItems || {},
        strips: buildExportStrips({ selectedOnly }),
        includeSheetOutline: !!settings.includeSheetOutline,
        joinConnectedLinework: !!settings.joinConnectedLinework,
        removeSharedEdges: !!settings.removeSharedEdges,
        marks: { markText: settings.markText, markCount: settings.markCount, markHeight: settings.markHeight, markStyle: settings.markStyle },
        exportFormat: ['svg', 'nce'].includes(settings.exportFormat) ? settings.exportFormat : 'dxf',
      };
    }

    async function previewCam(index) {
      const geometry = exportGeometry();
      const result = await globalScope.electronAPI.estimateCutLength({
        ...geometry, strips: [geometry.strips[index]], camPreview: true,
      });
      if (!result?.success || !result.plan) throw new Error(result?.error || 'No CAM preview');
      return result.plan;
    }

    // Every line of a sheet with its layers, drawn, and its cut time:
    // { svg, lines, layers }.
    async function viewLayers(index) {
      const geometry = exportGeometry();
      const strip = geometry.strips[index];
      const result = await globalScope.electronAPI.estimateCutLength({ ...geometry, strips: [strip], layerView: true });
      if (!result?.success || !result.view) throw new Error(result?.error || 'No layers');
      return { ...result.view, layers: strip.layers };
    }

    async function estimateSharedEdges(indices) {
      const geometry = exportGeometry();
      const result = await globalScope.electronAPI.estimateCutLength({
        ...geometry, strips: indices.map(i => geometry.strips[i]), sharedEdgesOnly: true,
      });
      if (!result.success) throw new Error(result.error);
      return result;
    }

    async function measureSharedEdges(indices) {
      return (await estimateSharedEdges(indices)).sharedLengths;
    }

    // The edges an export of this sheet cuts once with "Deduplicate shared
    // edges" on: [x1, y1, x2, y2] in sheet millimetres, y up. `near`: those
    // too far apart for that by a hair, { segment, gap }.
    async function findSharedEdges(index) {
      const { sharedLengths, sharedSegments, sharedNear } = await estimateSharedEdges([index]);
      if (!Number.isFinite(sharedLengths?.[0]) || !Array.isArray(sharedSegments?.[0])) {
        throw new Error('Shared edges are unavailable for this sheet.');
      }
      return { lengthMm: sharedLengths[0], segments: sharedSegments[0], near: sharedNear?.[0] || [] };
    }

    const chosenStrips = () => (state.nestResult?.strips || []).filter((_, i) => selected.has(i));

    // A cost estimate needs a cutting speed for every sheet and an hourly rate.
    function hasPricing() {
      const strips = chosenStrips();
      return machineRate() > 0 && strips.length > 0 && strips.every(strip => ratesOf(strip).cutSpeed > 0);
    }

    // Cut length and pierces for every sheet of the nest, computed once in
    // the export worker; selecting sheets only re-sums them.
    function updateCutEstimate() {
      estimates = null;
      estimateFailed = false;
      cutEstimate = null;
      renderEstimates();
      if (!canExportFinalSheets() || !window.electronAPI?.estimateCutLength) return;
      const geometry = exportGeometry();
      const pending = window.electronAPI.estimateCutLength(geometry).then(result => {
        if (!result.success) throw new Error(result.error);
        return { lengths: result.lengths || [], pierces: result.pierces || [], runs: result.runs || [],
          layers: geometry.strips.map(strip => strip.layers) };
      }).catch(error => {
        console.warn('[Cut length]', error.message);
        return { lengths: [], pierces: [] };
      });
      cutEstimate = pending;
      pending.then(result => {
        if (pending !== cutEstimate) return;
        estimates = result.lengths.length === geometry.strips.length ? result : null;
        estimateFailed = !estimates;
        renderEstimates();
      });
    }

    // The summary shows the estimated cut time of the selected sheets when a
    // cutting speed is set; cost and the details are in the printed estimate.
    // Its tooltip says which speed each material got, or which sheets have none.
    function renderEstimates() {
      const item = byId('exportSummaryTimeItem');
      if (!item) return;
      const strips = state.nestResult?.strips || [];
      const picked = [...selected].filter(i => strips[i]).sort((a, b) => a - b);
      const rates = new Map(picked.map(i => [i, ratesOf(strips[i])]));
      const missing = picked.filter(i => !(rates.get(i).cutSpeed > 0));
      item.hidden = estimateFailed || !strips.some(strip => ratesOf(strip).cutSpeed > 0);
      if (item.hidden) return;
      const { cutMinutes, formatMinutes, formatInputLength, localNumber, localMaterial } = globalScope.NestUnits;
      const layered = picked.map(i => layerTimes(estimates, i, strips[i]));
      const minutes = picked.length ? total(picked.map((i, n) => (layered[n] ? total(layered[n].map(time => time.minutes))
        : cutMinutes(estimates?.lengths?.[i], estimates?.pierces?.[i], rates.get(i))))) : null;
      const system = measurementSystem();
      item.title = missing.length ? t('export.noSpeed', { sheets: missing.map(i => i + 1).join(', ') })
        : [...new Set(picked.map(i => {
          const { cutSpeed, source } = rates.get(i);
          return `${localMaterial(materialOf(strips[i]).material) || t('sheet.noMaterial')}: ${localNumber(formatInputLength(cutSpeed, system))} ${unitLabel(system)}/min (${source})`;
        })), ...layerLines(layered.flatMap(times => times || []))].join('\n');
      byId('exportSummaryTime').textContent = formatMinutes(minutes);
    }

    // "Pre-cut: 2 min 5 s", when there is more than one layer to tell apart.
    function layerLines(times) {
      const layers = new Map();
      for (const { id, name, minutes } of times) {
        const entry = layers.get(id) || layers.set(id, { name: name || t('cam.noLayer'), minutes: 0 }).get(id);
        entry.minutes += minutes;
      }
      return layers.size < 2 ? [] : [...layers.values()].map(({ name, minutes }) => `${name}: ${globalScope.NestUnits.formatMinutes(minutes)}`);
    }

    function sheetDimensions(strip, sheet, unitSystem) {
      return `${formatExportDimension(exportSheetHeightForStrip(strip, sheet), unitSystem)} × ${formatExportDimension(exportSheetWidthForStrip(strip, sheet), unitSystem)} ${unitLabel(unitSystem)}`;
    }

    // The sheet as drawn on the canvas, isolated in an <img> so its ids
    // (part definitions, patterns, filters) cannot clash with the canvas.
    function thumbnailMarkup(strip, index) {
      const cached = thumbnails.get(strip);
      if (!cached || cached.edits !== strip.manual_edits) {
        // The canvas draws 1-screen-pixel outlines (and a glow in dark mode),
        // which swamp parts shrunk to thumbnail size: use hairlines, no glow.
        const svg = (getStripPreviewSvg(index) || '').replace(/(<svg\b[^>]*>)/,
          '$1<style>*{stroke-width:.5px!important;filter:none!important}</style>');
        const url = svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : '';
        thumbnails.set(strip, { edits: strip.manual_edits, url });
      }
      const { url } = thumbnails.get(strip);
      return url ? `<img src="${url}" alt="" draggable="false">` : '';
    }

    function syncSelection() {
      const strips = state.nestResult?.strips || [];
      if (selectionFor !== state.nestResult) {
        selectionFor = state.nestResult;
        selected = new Set(strips.map((_, i) => i));
      }
      selected = new Set([...selected].filter(i => i < strips.length));
    }

    // Summary of the selected sheets; with one sheet a card (preview, size,
    // material) replaces the table, so no number is shown twice.
    function renderSummary() {
      const strips = state.nestResult?.strips || [];
      const sheet = state.sheets[0] || {};
      const chosen = strips.filter((_, i) => selected.has(i));
      const unitSystem = measurementSystem();

      byId('exportSummarySheetsItem').hidden = strips.length < 2;
      dom.exportSummarySheets.textContent = chosen.length === strips.length
        ? String(strips.length) : `${chosen.length} / ${strips.length}`;
      dom.exportSummaryParts.textContent = chosen.reduce((sum, strip) => sum + (strip.item_count || 0), 0);
      const densities = chosen
        .map(strip => exportSheetDensityForStrip(strip, sheet))
        .filter(value => Number.isFinite(value) && value > 0);
      const avgUtil = densities.length ? densities.reduce((sum, value) => sum + value, 0) / densities.length : null;
      const util = dom.exportSummaryUtil;
      util.textContent = Number.isFinite(avgUtil) ? `${globalScope.NestUnits.localNumber((avgUtil * 100).toFixed(1))}%` : '—';
      util.className = `export-summary-value${Number.isFinite(avgUtil) ? ` ${utilTone(avgUtil * 100)}` : ''}`;
      const totalMm = chosen.reduce((sum, strip) => sum + exportSheetWidthForStrip(strip, sheet), 0);
      dom.exportSummaryLength.textContent = chosen.length ? formatLongLength(totalMm, unitSystem) : '—';
      renderEstimates();

      const selectAll = byId('exportSelectAll');
      if (selectAll) {
        selectAll.checked = chosen.length === strips.length && strips.length > 0;
        selectAll.indeterminate = chosen.length > 0 && chosen.length < strips.length;
      }
      dom.exportTableBody.querySelectorAll('tr[data-sheet]').forEach(row => {
        const on = selected.has(Number(row.dataset.sheet));
        row.classList.toggle('is-unselected', !on);
        row.querySelector('.export-check').checked = on;
      });
      refreshActionButtons();
    }

    function populateExportModal() {
      const strips = state.nestResult?.strips || [];
      const sheet = state.sheets[0] || {};
      const unitSystem = measurementSystem();
      syncSelection();

      const jobName = byId('exportJobName');
      if (jobName) {
        jobName.textContent = state.nestResult?.name || '';
        jobName.hidden = !state.nestResult?.name;
      }

      const single = strips.length === 1;
      byId('exportSingleSheet').hidden = !single;
      byId('exportTableWrap').hidden = single;
      if (single) {
        byId('exportSingleThumb').innerHTML = thumbnailMarkup(strips[0], 0);
        byId('exportSingleSize').textContent = sheetDimensions(strips[0], sheet, unitSystem);
        byId('exportSingleMaterial').textContent = globalScope.NestUnits.localMaterial(materialOf(strips[0]).material) || '—';
      }

      dom.exportTableBody.innerHTML = '';
      if (!single) strips.forEach((strip, i) => {
        const density = exportSheetDensityForStrip(strip, sheet);
        const pct = Number.isFinite(density) && density > 0 ? density * 100 : null;
        const cls = Number.isFinite(pct) ? utilClass(pct) : '';
        const tr = document.createElement('tr');
        tr.dataset.sheet = String(i);
        tr.innerHTML = `
          <td><input type="checkbox" class="export-check" aria-label="${t('export.selectSheet', { number: i + 1 })}"></td>
          <td><span class="export-sheet-num">${i + 1}</span></td>
          <td><div class="export-thumb">${thumbnailMarkup(strip, i)}</div></td>
          <td style="font-variant-numeric:tabular-nums">${sheetDimensions(strip, sheet, unitSystem)}${strip.stock_kind === 'dxf' && strip.stock_name
            ? `<div class="export-sheet-name">${globalScope.NestHelpers.escapeHtml(strip.stock_name)}</div>` : ''}</td>
          <td style="color:var(--text-dim)">${globalScope.NestHelpers.escapeHtml(globalScope.NestUnits.localMaterial(materialOf(strip).material) || '—')}</td>
          <td style="font-variant-numeric:tabular-nums">${strip.item_count || 0}</td>
          <td>
            <div class="export-util-bar-wrap">
              <div class="export-util-bar">
                <div class="export-util-fill ${cls}" style="width:${Number.isFinite(pct) ? Math.min(100, pct).toFixed(1) : 0}%"></div>
              </div>
              <span class="export-util-pct">${Number.isFinite(pct) ? `${globalScope.NestUnits.localNumber(pct.toFixed(1))}%` : '—'}</span>
            </div>
          </td>
          <td style="font-variant-numeric:tabular-nums;color:var(--text-dim)">${formatLongLength(exportSheetWidthForStrip(strip, sheet), unitSystem)}</td>`;
        dom.exportTableBody.appendChild(tr);
      });

      if (state.nestResult?.is_preview) showStatus('note', t('export.finalizing'));
      else if (byId('exportResultText')?.textContent === t('export.finalizing')) showStatus(null);
      renderSummary();
      updateCutEstimate();
    }

    // Guards against opening the modal when there's no result, then populates it,
    // restores the saved folder if available, and shows the modal.
    function openExportModal() {
      if (!state.nestResult?.strips?.length) return;
      closePrintMenu();
      showStatus(null);
      syncFolderLink();
      populateExportModal();
      refreshActionButtons();
      dom.exportModal.classList.add('open');
    }

    // Enables or disables the toolbar export icon based on whether the solver has
    // produced any strips — keeps the button in sync after each nesting run.
    function syncExportButton() {
      if (dom.openExportBtn) {
        dom.openExportBtn.disabled = !state.nestResult?.strips?.length;
      }
      refreshActionButtons();
      if (dom.exportModal?.classList.contains('open')) populateExportModal();
    }

    function closePrintMenu() {
      const menu = byId('printMenu');
      if (menu) menu.hidden = true;
      dom.printReportBtn?.setAttribute('aria-expanded', 'false');
    }

    function togglePrintMenu() {
      const menu = byId('printMenu');
      if (!menu) return;
      if (!menu.hidden) {
        closePrintMenu();
        return;
      }
      menu.hidden = false;
      dom.printReportBtn.setAttribute('aria-expanded', 'true');
      menu.querySelector('[data-report]')?.focus();
    }

    // Prints the selected sheets as the sheet report or, with pricing, the
    // cost estimate. Rate and currency are sent only for the estimate, so a
    // sheet report handed to the shop floor never carries prices.
    async function printReport(report = 'sheets') {
      if (!canExportFinalSheets()) return;
      if (!window.electronAPI?.printSheetsReport) return;
      const estimate = report === 'estimate' && hasPricing();
      dom.printReportBtn.disabled = true;
      setActionButtonLabel(dom.printReportBtn, t('export.printing'), PRINT_ICON);
      showStatus(null);
      try {
        const sheet = state.sheets[0] || {};
        const strips = buildExportStrips({ selectedOnly: true });
        const { costCurrency } = getCurrentNestingSettings();
        const { machine } = getCutRates();
        const nested = state.nestResult.strips;
        const cut = await cutEstimate;
        const lengths = strips.map(strip => cut?.lengths?.[strip.sheet_number - 1]);
        const pierces = strips.map(strip => cut?.pierces?.[strip.sheet_number - 1]);
        // Only when the sheet needs more than its one cutting speed.
        const cutLayers = strips.map(strip => {
          const source = nested[strip.sheet_number - 1], main = ratesOf(source);
          const times = layerTimes(cut, strip.sheet_number - 1, source);
          const plain = times?.length === 1 && ['cutSpeed', 'pierceTime', 'passes'].every(key => times[0][key] === main[key]);
          return !times?.length || plain ? {} : { cutLayers: times.map(time => ({ ...time, name: time.name || t('cam.noLayer') })) };
        });
        const result = await window.electronAPI.printSheetsReport({
          report: estimate ? 'estimate' : 'sheets',
          jobName: state.nestResult.name || 'nesting-job',
          sheetMaterial: jobMaterial(),
          measurementSystem: measurementSystem(),
          cutCost: estimate ? { includeCost: true, machineRate: machineRate(), costCurrency, machine } : {},
          strips: strips.map((strip, i) => ({ ...strip, cut: ratesOf(nested[strip.sheet_number - 1]), ...cutLayers[i], estimatedCutLengthMm: lengths[i], estimatedPierces: pierces[i] })),
        });

        if (result?.canceled) {
          refreshActionButtons();
          showStatus('note', t('export.printCanceled'));
          return;
        }
        if (!result?.success) throw new Error(result?.error || t('export.printFailed'));

        dom.printReportBtn.classList.add('btn-success');
        setActionButtonLabel(dom.printReportBtn, t('export.printed'), PRINT_ICON);
        setTimeout(() => {
          refreshActionButtons();
        }, 2000);
      } catch (err) {
        console.error('[Print Report]', err);
        refreshActionButtons();
        showStatus('error', t('export.error', { message: err.message }));
      }
    }

    // Wires all modal interactions: open/close/cancel/overlay-click, folder picker,
    // a print action that opens the native print flow for the sheet report, and the
    // main export action which writes the DXF files.
    function bind() {
      dom.openExportBtn?.addEventListener('click', openExportModal);
      dom.exportClose?.addEventListener('click', () => dom.exportModal.classList.remove('open'));
      // helpers.js is loaded first in the app; some tests run this file without it.
      globalScope.NestHelpers?.onBackdropClick?.(dom.exportModal, () => dom.exportModal.classList.remove('open'));

      dom.exportChooseFolder?.addEventListener('click', async () => {
        await chooseExportFolder();
      });

      dom.exportTableBody?.addEventListener('change', event => {
        const row = event.target.closest('tr[data-sheet]');
        if (!row || !event.target.matches('.export-check')) return;
        const index = Number(row.dataset.sheet);
        if (event.target.checked) selected.add(index); else selected.delete(index);
        showStatus(null);
        renderSummary();
      });
      byId('exportSelectAll')?.addEventListener('change', event => {
        const count = state.nestResult?.strips?.length || 0;
        selected = new Set(event.target.checked ? Array.from({ length: count }, (_, i) => i) : []);
        showStatus(null);
        renderSummary();
      });
      byId('exportOpenFolder')?.addEventListener('click', async () => {
        const result = await window.electronAPI?.openLastExportFolder?.();
        if (result && !result.success) showStatus('error', t('export.error', { message: result.error }));
      });

      dom.printReportBtn?.addEventListener('click', () => {
        if (hasPricing()) togglePrintMenu();
        else printReport('sheets');
      });
      const menu = byId('printMenu');
      menu?.addEventListener('click', event => {
        const option = event.target.closest('[data-report]');
        if (!option) return;
        closePrintMenu();
        printReport(option.dataset.report);
      });
      menu?.addEventListener('keydown', event => {
        const options = [...menu.querySelectorAll('[data-report]')];
        const at = options.indexOf(globalScope.document.activeElement);
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closePrintMenu();
          dom.printReportBtn.focus();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const step = event.key === 'ArrowDown' ? 1 : -1;
          options[(at + step + options.length) % options.length]?.focus();
        } else if (event.key === 'Tab') {
          closePrintMenu();
        }
      });
      // Clicks outside the modal close it, so only clicks inside need to close the menu.
      dom.exportModal?.addEventListener('pointerdown', event => {
        if (!menu || menu.hidden) return;
        if (menu.contains(event.target) || dom.printReportBtn?.contains(event.target)) return;
        closePrintMenu();
      });
      dom.exportClose?.addEventListener('click', closePrintMenu);

      dom.exportSheetsBtn?.addEventListener('click', async () => {
        if (!canExportFinalSheets()) return;
        if (!exportFolderPath) {
          const chosenFolder = await chooseExportFolder();
          if (!chosenFolder) return;
        }
        syncSelection();
        if (!selected.size) return;
        dom.exportSheetsBtn.disabled = true;
        setActionButtonLabel(dom.exportSheetsBtn, t('export.exporting'), DOWNLOAD_ICON);
        showStatus(null);
        try {
          const geometry = exportGeometry({ selectedOnly: true });
          if (geometry.exportFormat === 'nce') {
            const chosen = chosenStrips();
            geometry.strips.forEach((strip, i) => { strip.nce = getNcePresets(materialOf(chosen[i]).materialId); });
          }
          const result = await window.electronAPI.exportSheetsDXF({
            outputDir: exportFolderPath,
            outputDirBookmark: exportFolderBookmark || null,
            jobName: state.nestResult.name || 'nesting-job',
            ...geometry,
          });
          if (!result?.success) {
            const error = new Error(result?.error || t('export.exportFailed'));
            error.code = result?.errorCode;
            error.details = result?.errorDetails;
            throw error;
          }

          dom.exportSheetsBtn.classList.add('btn-success');
          setActionButtonLabel(dom.exportSheetsBtn, t('export.exported'), DOWNLOAD_ICON);
          // The folder is already named in the footer ("Export to …").
          // Parts whose label didn't fit are exported without one; say so.
          const stockNote = await Promise.resolve(onExported(geometry)).catch(() => '');
          showStatus('success', [
            t('export.filesExported', { count: result.fileCount }),
            result.unlabeledCount > 0 && t('export.tooSmallToEngrave', { count: result.unlabeledCount }),
            result.unwritableCount > 0 && t('cam.unwritable', { number: result.unwritableCount }),
            result.skippedLeads > 0 && t('cam.skipped', { tool: t('cam.leads'), number: result.skippedLeads }),
            result.skippedTabs > 0 && t('cam.skipped', { tool: t('cam.tabs'), number: result.skippedTabs }),
            result.narrowCount > 0 && t('cam.kerfNarrow', { number: result.narrowCount }),
            result.uncorrectedCount > 0 && t('cam.kerfUncorrected', { number: result.uncorrectedCount }),
            result.leftOut?.length > 0 && t('export.nceLeftOut', { tools: result.leftOut.map(tool => t(`cam.${tool}`)).join(', ') }),
            stockNote,
          ].filter(Boolean).join(' · '));

          setTimeout(() => {
            refreshActionButtons();
          }, 3000);
        } catch (err) {
          console.error('[Export DXF]', err);
          refreshActionButtons();
          showStatus('error', t('export.error', { message: exportErrorMessage(err) }));
        }
      });
    }

    return {
      loadLastExportFolder,
      measureSharedEdges,
      findSharedEdges,
      previewCam,
      viewLayers,
      refreshUnits() {
        if (dom.exportModal?.classList.contains('open')) populateExportModal();
      },
      syncExportButton,
      bind,
    };
  }

  globalScope.NestExportService = { createExportService };
})(window);
