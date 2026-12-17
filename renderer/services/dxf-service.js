'use strict';

(function defineDxfService(globalScope) {
  function createDxfService({ state, getCurrentNestingSettings }) {
    const { FALLBACK_PALETTE = [] } = globalScope.NestDxfLayerService || {};
    const { DXF_SHAPE_CACHE_VERSION = 1 } = globalScope.NestConstants || {};
    const {
      buildAllowedOrientations,
      sanitizePolygonPoints,
      clonePlain,
      effectiveFileQty,
      partLabelFromName,
      buildJobName,
    } = globalScope.NestHelpers;
    const cutouts = globalScope.NestCutoutPackages;
    const preparedCutouts = new Map();
    let cutoutGeneration = 0;
    let cutoutTimer;
    let preparingCutouts = false;

    // Run is held (nesting-service checks the flag) until holes are prepared,
    // otherwise the run would nest every hole empty.
    // progress is appended as ' 3/12' (holes done / holes to try) so a long
    // preparation visibly moves on.
    function showCutoutsBusy(busy, progress = '') {
      state.preparingCutouts = busy;
      const document = window.document;
      const button = document?.getElementById('startBtn');
      if (!button) return;
      const t = globalScope.NestI18n.t;
      button.classList.toggle('cutouts-preparing', busy);
      button.title = busy ? t('app.preparingCutouts') + progress : t('app.startNesting');
      const dot = document.querySelector('#statusChip .status-dot');
      const label = document.querySelector('#statusChip .status-label');
      if (!dot || !label) return;
      const key = busy ? 'app.preparingCutouts' : `app.status.${state.status}`;
      dot.className = 'status-dot ' + (busy ? 'running' : state.status);
      label.textContent = t(key) + (busy ? progress : '');
      label.dataset.i18n = key;
    }

    function scheduleCutouts() {
      clearTimeout(cutoutTimer);
      cutoutGeneration++;
      window.electronAPI?.cancelCutoutPreparation?.();
      if (!getCurrentNestingSettings().allowCutoutNesting) {
        preparedCutouts.clear();
        showCutoutsBusy(false);
        return;
      }
      showCutoutsBusy(state.status !== 'running');
      cutoutTimer = setTimeout(prepareCutouts, 400);
    }

    async function prepareCutouts() {
      if (preparingCutouts) {
        cutoutTimer = setTimeout(prepareCutouts, 400);
        return;
      }
      const generation = cutoutGeneration;
      try {
        await runCutoutPreparation(generation);
      } finally {
        // A newer schedule keeps the indicator on until its own pass ends.
        if (generation === cutoutGeneration) showCutoutsBusy(false);
      }
    }

    async function runCutoutPreparation(generation) {
      if (!getCurrentNestingSettings().allowCutoutNesting || state.supportsCutoutNesting === false || state.status === 'running'
          || !state.files.length || !state.files.every(file => file.shapes?.length)
          || !window.electronAPI?.prepareCutout) return;
      const shapes = state.files.flatMap(file => file.shapes);
      if (shapes.length > 512 || shapes.reduce((sum, shape) => sum + (shape.polygonPoints?.length || 0)
          + (shape.holes || []).reduce((n, hole) => n + (hole.points?.length || 0), 0), 0) > 20000
          || shapes.reduce((sum, shape) => sum + (shape.exportEntities?.length || 0), 0) > 10000) return;
      preparingCutouts = true;
      try {
        const currentSettings = getCurrentNestingSettings();
        for (const file of state.files) {
          if (file._shapeCacheVersion !== DXF_SHAPE_CACHE_VERSION
              || file._multiSketchDetection !== !!currentSettings.multiSketchDetection
              || String(file._sketchContourMethod || 'auto') !== String(currentSettings.sketchContourMethod || 'auto')) {
            await ensureFileShapes(file);
          }
          if (generation !== cutoutGeneration || state.status === 'running') return;
        }
        const { items, exportItems, settings } = await buildPlacementPayload({ prepareOnly: true });
        const total = cutouts.candidateJobs(items, exportItems, settings.partSpacing).length;
        let done = 0;
        for (const job of cutouts.preparationJobs(items, exportItems, settings.partSpacing, preparedCutouts)) {
          if (generation !== cutoutGeneration || state.status === 'running') break;
          showCutoutsBusy(true, ` ${++done}/${total}`);
          if (preparedCutouts.has(job.key)) continue;
          // The native search returns nothing when a batch is too hard for its
          // budget, so retry with the larger half of the candidates.
          let items = job.request.items, result;
          for (;;) {
            result = await window.electronAPI.prepareCutout({ ...job.request, items });
            if (generation !== cutoutGeneration || !result.success || result.placements?.length
                || items.length === 1) break;
            items = items.slice(0, Math.ceil(items.length / 2));
          }
          if (generation !== cutoutGeneration) break;
          // Sampling failure is only an exhausted attempt, not a geometric impossibility.
          preparedCutouts.set(job.key, result.success ? result : { placements: [] });
          if (preparedCutouts.size > 64) preparedCutouts.delete(preparedCutouts.keys().next().value);
          if (!result.success) console.warn('[Cutouts] Preparation skipped:', result.error);
          if (result.unsupported) break;
        }
      } catch (error) {
        console.warn('[Cutouts] Preparation skipped:', error.message);
      } finally {
        preparingCutouts = false;
      }
    }
    window.addEventListener('nest-cutout-input-changed', scheduleCutouts);
    window.addEventListener('nest-status-changed', scheduleCutouts);

    function engravingLayerIndex(settings = getCurrentNestingSettings()) {
      const raw = settings?.engravingLayer;
      if (raw === 'off' || raw === false || raw == null || raw === '') return null;
      const parsed = Number.parseInt(String(raw), 10);
      return Number.isFinite(parsed) && parsed >= 1 ? parsed : 2;
    }

    function batchLayerTemplateAtIndex(targetIndex, excludeFileId = null) {
      if (!Number.isFinite(targetIndex) || targetIndex < 1) return null;
      for (const file of state.files || []) {
        if (excludeFileId && file?.id === excludeFileId) continue;
        const layer = Array.isArray(file?.layers) ? file.layers[targetIndex - 1] : null;
        if (layer?.name || layer?.color) return { ...layer };
      }
      return null;
    }

    function synthesizeEngravingLayer(layers, settings = getCurrentNestingSettings(), excludeFileId = null) {
      const targetIndex = engravingLayerIndex(settings);
      const sourceLayers = Array.isArray(layers) ? layers.map(layer => ({ ...layer })) : [];
      if (targetIndex === null) return sourceLayers;
      if (sourceLayers[targetIndex - 1]?.name) return sourceLayers;

      const batchTemplate = batchLayerTemplateAtIndex(targetIndex, excludeFileId);
      const fallbackColor = FALLBACK_PALETTE.length
        ? FALLBACK_PALETTE[(targetIndex - 1) % FALLBACK_PALETTE.length]
        : '#4488FF';
      sourceLayers[targetIndex - 1] = {
        name: batchTemplate?.name || `Layer ${targetIndex}`,
        color: batchTemplate?.color || sourceLayers[targetIndex - 1]?.color || fallbackColor,
      };
      return sourceLayers.filter(Boolean);
    }

    // Guarantees a file has parsed shapes with export metadata before they're used.
    // If the shapes are already fully populated, skips the expensive IPC round-trip.
    async function ensureFileShapes(file) {
      const settings = getCurrentNestingSettings();
      const matchesSketchMode = file._multiSketchDetection === !!settings.multiSketchDetection;
      const sketchContourMethod = String(settings?.sketchContourMethod || 'auto');
      const matchesContourMethod = String(file?._sketchContourMethod || 'auto') === sketchContourMethod;
      const hasUsableShapes = Array.isArray(file.shapes) && file.shapes.length;
      const hasExportMetadata = hasUsableShapes && file.shapes.every(shape => Array.isArray(shape.exportEntities));
      const hasLayerTable = Array.isArray(file.layers) && file.layers.length;
      const matchesCacheVersion = file._shapeCacheVersion === DXF_SHAPE_CACHE_VERSION;
      if (matchesSketchMode && matchesContourMethod && matchesCacheVersion && hasUsableShapes && hasExportMetadata && hasLayerTable) return file.shapes;
      if (!file.path || !window.electronAPI?.parseDXF || typeof window.parseDXFToShapes !== 'function') {
        throw new Error(`No parsed shapes available for ${file.name}`);
      }

      const result = await window.electronAPI.parseDXF(file.path, file.bookmark || null);
      if (!result?.success || !result.data) {
        throw new Error(result?.error || `Failed to parse ${file.name}`);
      }

      const parsed = window.parseDXFToShapes(result.data, result.raw, settings, file.dxfUnits?.fallbackSystem);
      if (!parsed?.shapes?.length) {
        throw new Error(`No nestable shapes found in ${file.name}`);
      }

      const savedShapesById = new Map((file.shapes || []).map(shape => [shape.id, shape]));
      file.shapes = parsed.shapes.map((shape, index) => {
        const saved = savedShapesById.get(shape.id) || file.shapes?.[index] || null;
        return {
          ...shape,
          qty: Math.max(1, Number.parseInt(saved?.qty, 10) || file.qty || shape.qty || 1),
          visible: saved ? saved.visible !== false : shape.visible,
        };
      });
      file.layers = synthesizeEngravingLayer(parsed.layers || [], settings, file.id);
      file._multiSketchDetection = !!settings.multiSketchDetection;
      file._sketchContourMethod = sketchContourMethod;
      file._shapeCacheVersion = DXF_SHAPE_CACHE_VERSION;
      file.dxfUnits = parsed.dxfUnits;
      file.qty = effectiveFileQty(file);
      return file.shapes;
    }

    // Best-effort background parse triggered right after a file is added to the list.
    // Silently swallows errors so a parse failure doesn't break the UI or file list rendering.
    async function hydrateFileShapesForList(file, onHydrated) {
      if (!file || !file.path || (Array.isArray(file.shapes) && file.shapes.length)) return;
      if (!window.electronAPI?.parseDXF || typeof window.parseDXFToShapes !== 'function') return;

      try {
        await ensureFileShapes(file);
        if (typeof onHydrated === 'function') onHydrated(file);
      } catch (error) {
        console.warn(`[DXF] Failed to pre-parse ${file.name}:`, error.message);
      }
    }

    // Assembles the full JSON payload the Sparrow solver expects.
    // Iterates all files, sanitises polygon points, assigns integer IDs, and builds
    // the exportItems side-table so the export pipeline can look up layer/entity data by ID.
    async function buildPlacementPayload({ prepareOnly = false } = {}) {
      let items = [];
      let exportItems = {};
      let nextId = 0;
      const settings = getCurrentNestingSettings();
      const allowedOrientations = buildAllowedOrientations(settings.rotationStep);

      for (const file of prepareOnly ? [] : state.files) {
        await ensureFileShapes(file);
        file.layers = synthesizeEngravingLayer(file.layers || [], settings, file.id);
      }

      for (const file of state.files) {
        const shapes = (prepareOnly ? file.shapes : await ensureFileShapes(file)).filter(shape => shape.visible !== false);
        shapes.forEach(shape => {
          const extractedPoints = sanitizePolygonPoints(shape.polygonPoints);
          const engravingIndex = engravingLayerIndex(settings);
          const engravingLayer = engravingIndex === null ? null : file.layers?.[engravingIndex - 1]?.name;
          const points = globalScope.NestDxfExportMetadataService.recoverStraightContour(
            extractedPoints, shape.exportEntities || [], engravingLayer);
          if (points.length < 3) return;
          const itemId = nextId++;
          const eligibleHoles = (shape.holes || []).filter(hole => hole.nestingEligible === true
            && hole.sourceLayers?.length === 1 && hole.sourceLayers[0] !== engravingLayer);
          const cutLayer = eligibleHoles[0]?.sourceLayers[0]
            ?? (shape.holes?.length ? globalScope.NestDxfExportMetadataService
              .previewBoundaryLayer(points, shape.exportEntities || []) : undefined);
          // Displayed material does not depend on whether an opening is safe
          // for nesting. Engraving contours must never toggle the material fill.
          const materialHoles = (shape.holes || []).filter(hole =>
            !(engravingLayer !== null && hole.sourceLayers?.includes(engravingLayer))
            && (cutLayer === undefined || (hole.sourceLayers?.length === 1 && hole.sourceLayers[0] === cutLayer)));
          const holeRings = holes => holes.map(hole => sanitizePolygonPoints(hole.points || []))
            .filter(ring => ring.length >= 3).map(ring => ring.map(point => [point.x, point.y]));

          items.push({
            id: itemId,
            demand: Math.max(1, parseInt(shape.qty || 1, 10)),
            dxf: file.path || file.name,
            allowed_orientations: [...allowedOrientations],
            shared_edge_segments: prepareOnly ? [] : globalScope.NestDxfExportMetadataService
              .sharedStraightSegments(shape.exportEntities || []),
            shape: {
              type: 'simple_polygon',
              data: points.map(point => [point.x, point.y]),
            },
          });

          exportItems[itemId] = {
            source_file_id: file.id,
            source_file: file.path || file.name,
            source_name: file.name,
            source_shape_id: shape.id,
            part_label: partLabelFromName(file.name),
            layers: prepareOnly ? [] : clonePlain(synthesizeEngravingLayer(file.layers || [], settings, file.id)),
            entities: prepareOnly ? [] : clonePlain(shape.exportEntities || []),
            polygon: points.map(point => [point.x, point.y]),
            holes: clonePlain(
              (shape.holes || [])
                .map(hole => sanitizePolygonPoints(hole?.points || []))
                .filter(holePoints => holePoints.length >= (settings.allowCutoutNesting ? 3 : 4))
                .map(holePoints => holePoints.map(point => [point.x, point.y]))
            ),
            cutout_holes: holeRings(eligibleHoles),
            material_holes: holeRings(materialHoles),
          };
          if (settings.mirrorMode === 'mirrored') {
            items[itemId] = globalScope.NestPartMirroring.mirrorItem(items[itemId]);
            exportItems[itemId] = globalScope.NestPartMirroring.mirrorExport(exportItems[itemId]);
          } else if (settings.mirrorMode === 'both') {
            items[itemId].allow_mirror = true;
          }
        });
      }

      if (!items.length) {
        throw new Error(globalScope.NestI18n.t('nesting.noExportableShapes'));
      }

      if (prepareOnly) return { items, exportItems, settings };
      clearTimeout(cutoutTimer);
      cutoutGeneration++;
      showCutoutsBusy(false);
      window.electronAPI?.cancelCutoutPreparation?.();
      if (settings.allowCutoutNesting && preparedCutouts.size) {
        const packaged = cutouts.packageItems(items, exportItems,
          [...cutouts.preparationJobs(items, exportItems, settings.partSpacing, preparedCutouts)], preparedCutouts);
        items = packaged.items;
        exportItems = packaged.exports;
        // Keep assembled geometry intact; loose copies can still be mirrored.
        for (const item of items) {
          if (exportItems[item.id].cutout_children?.length) delete item.allow_mirror;
        }
      }
      state.lastPlacementExportItems = exportItems;

      return {
        name: buildJobName(state.files),
        settings,
        items,
        sheets: state.sheets.map(sheet => ({
          id: sheet.id,
          width: sheet.widthMode === 'unlimited' ? null : sheet.width,
          height: sheet.height,
          width_mode: sheet.widthMode || 'fixed',
          quantity: 'auto',
          material: sheet.material || '',
        })),
        strip_height: state.sheets[0]?.height || 0,
        // Persist the package manifest with the solver input for diagnostics/recovery.
        ...(Object.values(exportItems).some(item => item.cutout_children?.length) ? { cutout_exports: exportItems } : {}),
      };
    }

    // Calls buildPlacementPayload and writes the result to disk via the Electron bridge.
    // Returns the file path so the nesting service can log it and pass it to Sparrow.
    async function exportPlacementJSON() {
      const payload = await buildPlacementPayload();
      if (!window.electronAPI?.savePlacementJSON) {
        throw new Error(globalScope.NestI18n.t('nesting.placementExportUnavailable'));
      }

      const result = await window.electronAPI.savePlacementJSON(payload);
      if (!result?.success) {
        throw new Error(result?.error || globalScope.NestI18n.t('nesting.placementSaveFailed'));
      }

      state.lastExportPath = result.path;
      return { payload, path: result.path, directory: result.directory };
    }

    return {
      ensureFileShapes,
      hydrateFileShapesForList,
      buildPlacementPayload,
      exportPlacementJSON,
    };
  }

  globalScope.NestDxfService = { createDxfService };
})(window);
