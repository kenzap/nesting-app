'use strict';

(function defineNestStore(globalScope) {
  const PARTS_HISTORY_LIMIT = 10;
  // Geometry is immutable between parses. Editable fields live on each shape wrapper.
  const versions = new WeakMap();
  function versionOf(shapes) {
    if (!versions.has(shapes)) versions.set(shapes, {});
    return versions.get(shapes);
  }
  function linkGeometry(original, copy) {
    if (Array.isArray(original) && Array.isArray(copy)) versions.set(copy, versionOf(original));
  }
  function copyHistoryFiles(files) {
    return files.map(file => {
      const shapes = file.shapes?.map(shape => ({ ...shape })) ?? file.shapes;
      linkGeometry(file.shapes, shapes);
      return { ...file, shapes, layers: file.layers?.map(layer => ({ ...layer })) ?? file.layers };
    });
  }

  async function readSavedSession(raw) {
    const worker = new Worker('workers/session-reader.js');
    try {
      return await new Promise((resolve, reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onerror = event => reject(new Error(event.message || 'Session reader failed'));
        worker.onmessageerror = () => reject(new Error('Could not receive saved session'));
        worker.postMessage(raw);
      });
    } finally {
      worker.terminate();
    }
  }

  function createAppStore() {
    // The single source of truth for the whole renderer. All modules read from
    // and write to this object — no hidden module-level caches.
    const state = {
      files: [],
      partsHistory: [],
      sheets: [],
      status: 'idle',
      zoom: 1,
      nestResult: null,
      nestStockItems: null,
      lastExportPath: null,
      settings: {},
      editingSheetId: null,
      activeStripIndex: 0,
      lastPlacementExportItems: null,
      partFitWarnings: [],
      nestInputPath: null,
      // Part spacing (mm) the current nestResult was computed with. Kept apart
      // from the live setting so the result's stats stay correct if the user
      // edits spacing after the run.
      nestRunPartSpacing: 0,
    };

    let persistJobTimer = null;
    let idleSave = null;
    let activeSave = null;
    let saveAgain = false;
    let retained = new Set();
    let restoreFailed = false;

    function snapshotFiles(files, copyGeometry) {
      const { clonePlain, effectiveFileQty } = globalScope.NestHelpers;
      return (Array.isArray(files) ? files : [])
        .filter(file => file && typeof file === 'object' && !Array.isArray(file))
        .map(file => ({
          id: file.id,
          name: file.name,
          size: file.size || 0,
          path: file.path || null,
          bookmark: file.bookmark || null,
          qty: effectiveFileQty(file),
          colorIndex: Number.isInteger(file.colorIndex) ? file.colorIndex : null,
          shapes: copyGeometry ? clonePlain(file.shapes || null) : file.shapes || null,
          layers: copyGeometry ? clonePlain(file.layers || null) : file.layers || null,
          _multiSketchDetection: typeof file._multiSketchDetection === 'boolean' ? file._multiSketchDetection : null,
          _sketchContourMethod: file._sketchContourMethod || null,
          _shapeCacheVersion: Number.isFinite(file._shapeCacheVersion) ? file._shapeCacheVersion : null,
          dxfUnits: file.dxfUnits ? { ...file.dxfUnits } : null,
        }));
    }

    function snapshotPartsHistory(entries, copyGeometry) {
      return (Array.isArray(entries) ? entries : [])
        .filter(entry => entry && typeof entry.id === 'string' && entry.id
          && Number.isFinite(entry.timestamp) && entry.timestamp >= 0
          && Array.isArray(entry.snapshot))
        .slice(-PARTS_HISTORY_LIMIT)
        .map(entry => ({
          id: entry.id,
          timestamp: entry.timestamp,
          source: entry.source === 'loaded' ? 'loaded' : 'run',
          snapshot: snapshotFiles(entry.snapshot, copyGeometry),
        }));
    }

    // Serialises job files, sheets and recent parts history, leaving
    // out runtime-only fields like nestResult or zoom. This is the shape that
    // gets written to the job-state JSON file on disk.
    function snapshotJobState(copyGeometry = true) {
      return {
        files: snapshotFiles(state.files, copyGeometry),
        partsHistory: snapshotPartsHistory(state.partsHistory, copyGeometry),
        sheets: state.sheets.map(sheet => ({
          id: sheet.id,
          width: sheet.width ?? null,
          height: sheet.height ?? null,
          widthMode: sheet.widthMode || 'fixed',
          material: sheet.material || '',
          ...(sheet.materialId ? { materialId: sheet.materialId } : {}),
        })),
        // Without an automatic sheet: the material of the sheets on hand in use.
        ...(typeof state.stockMaterial === 'string' ? { stockMaterial: state.stockMaterial } : {}),
      };
    }

    // Sends the current job snapshot to the main process via IPC so it can be
    // written to the job-state JSON file. Logs an error if the save fails so
    // silent data-loss is visible in the console.
    async function writeSession() {
      const job = snapshotJobState(false);
      const geometry = {};
      const pending = new Map();
      const referenced = new Set();
      const files = [...job.files, ...job.partsHistory.flatMap(entry => entry.snapshot)];
      for (const file of files) {
        if (!Array.isArray(file.shapes)) continue;
        const version = versionOf(file.shapes);
        if (version.id && retained.has(version.id)) {
          file.geometryId = version.id;
          referenced.add(version.id);
        } else {
          if (!pending.has(version)) {
            const token = 'new-' + pending.size;
            pending.set(version, token);
            geometry[token] = file.shapes.map(({ qty, visible, partLabel, ...shape }) => shape);
          }
          file.geometryId = pending.get(version);
        }
        file.shapeEdits = file.shapes.map(({ qty, visible, partLabel }) => ({ qty, visible, partLabel }));
        delete file.shapes;
      }
      const result = await window.electronAPI.saveJobState({ job, geometry });
      if (!result?.success) throw new Error(result?.error || 'Session save failed');
      for (const [version, token] of pending) {
        version.id = result.ids[token];
        referenced.add(version.id);
      }
      retained = referenced;
    }

    function persistJobStateNow() {
      if (idleSave !== null) window.cancelIdleCallback(idleSave);
      idleSave = null;
      if (persistJobTimer) window.clearTimeout(persistJobTimer);
      persistJobTimer = null;
      if (!window.electronAPI?.saveJobState || restoreFailed) return;
      saveAgain = true;
      if (!activeSave) {
        activeSave = (async () => {
          do {
            saveAgain = false;
            try { await writeSession(); }
            catch (error) { console.error('[Job State] Failed to save:', error); }
          } while (saveAgain);
          activeSave = null;
        })();
      }
      return activeSave;
    }

    // Debounces disk writes with a 120 ms timer so rapid state changes (e.g.
    // clicking quantity up/down repeatedly) are coalesced into a single write
    // instead of hammering the filesystem on every keystroke.
    function schedulePersistJobState({ whenIdle = false } = {}) {
      // Imported file metadata uses the ordinary debounce. Geometry produced
      // later by background parsing can wait for a quiet frame.
      if (whenIdle && window.requestIdleCallback) {
        if (idleSave === null && !persistJobTimer) {
          idleSave = window.requestIdleCallback(() => {
            idleSave = null;
            persistJobStateNow();
          }, { timeout: 2000 });
        }
        return;
      }
      if (idleSave !== null) window.cancelIdleCallback(idleSave);
      idleSave = null;
      if (persistJobTimer) window.clearTimeout(persistJobTimer);
      persistJobTimer = window.setTimeout(() => {
        persistJobTimer = null;
        persistJobStateNow();
      }, 120);
    }

    function flushPendingSession() {
      return persistJobTimer || idleSave !== null ? persistJobStateNow() : activeSave;
    }

    // Reads the saved job-state file on startup and restores files, sheets and history into
    // state. Returns true if anything was restored so the caller can skip the
    // blank-slate initialisation path.
    async function hydrateJobState(timings = {}) {
      if (!window.electronAPI?.loadJobState) return false;
      let saved;
      try {
        const response = await window.electronAPI.loadJobState();
        if (!response.success) throw new Error(response.error);
        if (response.raw == null) return false;
        timings.readMs = response.readMs;
        timings.sessionChars = response.raw.length + Object.values(response.geometry || {}).reduce((n, raw) => n + raw.length, 0);
        const result = await readSavedSession(response);
        if (!result.success) throw new Error(result.error);
        timings.parseMs = result.parseMs;
        saved = result.state;
      } catch (error) {
        timings.restoreFailed = 1;
        restoreFailed = true;
        console.warn('[Job State] Failed to load:', error.message);
        return false;
      }
      if (!saved) return false;
      for (const file of [...(saved.files || []), ...(saved.partsHistory || []).flatMap(entry => entry?.snapshot || [])]) {
        if (file?.geometryId && Array.isArray(file.shapes)) {
          versionOf(file.shapes).id = file.geometryId;
          retained.add(file.geometryId);
          delete file.geometryId;
        }
      }

      const { effectiveFileQty } = globalScope.NestHelpers;
      state.files = Array.isArray(saved.files)
        ? saved.files.map(file => ({
            ...file,
            qty: effectiveFileQty(file),
            _multiSketchDetection: typeof file?._multiSketchDetection === 'boolean' ? file._multiSketchDetection : null,
            _sketchContourMethod: file?._sketchContourMethod || null,
            _shapeCacheVersion: Number.isFinite(file?._shapeCacheVersion) ? file._shapeCacheVersion : null,
          }))
        : [];
      state.sheets = Array.isArray(saved.sheets) ? saved.sheets : [];
      state.stockMaterial = typeof saved.stockMaterial === 'string' ? saved.stockMaterial : undefined;
      // JSON parsing already gave every history entry its own geometry.
      state.partsHistory = snapshotPartsHistory(saved.partsHistory, false);
      return state.files.length > 0 || state.sheets.length > 0 || state.partsHistory.length > 0;
    }

    return {
      state,
      snapshotJobState,
      persistJobStateNow,
      flushPendingSession,
      schedulePersistJobState,
      hydrateJobState,
    };
  }

  globalScope.NestStore = { createAppStore, PARTS_HISTORY_LIMIT, copyHistoryFiles, linkGeometry };
})(window);
