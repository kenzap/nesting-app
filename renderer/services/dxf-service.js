'use strict';

(function defineDxfService(globalScope) {
  function createDxfService({ state, getCurrentNestingSettings, getMachineLayers = () => [], getKerf = () => null }) {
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
    let activeSearch = null;

    function cancelCutouts() {
      clearTimeout(cutoutTimer);
      cutoutGeneration++;
      window.electronAPI?.cancelCutoutPreparation?.();
    }

    function scheduleCutouts() {
      // Run takes over the current search. A redraw or a delayed input
      // notification must not cancel work for the run's snapshot.
      if (state.status === 'running') {
        clearTimeout(cutoutTimer);
        return;
      }
      cancelCutouts();
      if (!getCurrentNestingSettings().allowCutoutNesting) {
        preparedCutouts.clear();
        return;
      }
      cutoutTimer = setTimeout(prepareCutouts, 400);
    }

    function canPrepareCutouts(settings) {
      if (!settings.allowCutoutNesting || state.supportsCutoutNesting === false
          || !state.files.length || !state.files.every(file => file.shapes?.length)
          || !window.electronAPI?.prepareCutout) return false;
      const shapes = state.files.flatMap(file => file.shapes);
      return shapes.length <= 512 && shapes.reduce((sum, shape) => sum + (shape.polygonPoints?.length || 0)
          + (shape.holes || []).reduce((n, hole) => n + (hole.points?.length || 0), 0), 0) <= 20000
          && shapes.reduce((sum, shape) => sum + (shape.exportEntities?.length || 0), 0) <= 10000;
    }

    async function searchCutout(job, generation) {
      // Keep the full request as the cache key even when a smaller retry
      // succeeds. Older engines may omit the exhaustion flag.
      let result;
      for (const batch of cutouts.searchBatches(job.request)) {
        result = await window.electronAPI.prepareCutout({ ...job.request, items: batch });
        if (generation !== cutoutGeneration) return;
        if (!result.success || result.placements?.length) break;
        // A completed search of the larger half says nothing about the smaller half.
        if (batch === job.request.items && result.exhausted === false) break;
      }
      preparedCutouts.set(job.key, result.success ? result : { placements: [] });
      if (preparedCutouts.size > 64) preparedCutouts.delete(preparedCutouts.keys().next().value);
      if (!result.success) console.warn('[Cutouts] Preparation skipped:', result.error);
      return result;
    }

    async function prepareOpenings({ items, exportItems, settings }, generation, onProgress) {
      let searches = 0;
      const isCurrent = () => generation === cutoutGeneration && (!!onProgress || state.status !== 'running');
      for (const job of cutouts.preparationJobs(items, exportItems, settings.partSpacing, preparedCutouts)) {
        if (!isCurrent()) break;
        if (preparedCutouts.has(job.key)) continue;
        onProgress?.(++searches);
        // The worker handles one hole at a time. If Run arrived mid-search,
        // wait for its result and reuse it only when the exact key matches.
        if (activeSearch) {
          await activeSearch;
          if (!isCurrent()) break;
          if (preparedCutouts.has(job.key)) continue;
        }
        activeSearch = searchCutout(job, generation);
        try {
          const result = await activeSearch;
          if (result?.unsupported) break;
        } finally {
          activeSearch = null;
        }
      }
    }

    // Warm the cache silently. Only a user-started run reports progress.
    async function prepareCutouts() {
      const currentSettings = getCurrentNestingSettings();
      if (state.status === 'running' || !canPrepareCutouts(currentSettings)) return;
      const generation = cutoutGeneration;
      try {
        for (const file of state.files) {
          if (file._shapeCacheVersion !== DXF_SHAPE_CACHE_VERSION
              || file._multiSketchDetection !== !!currentSettings.multiSketchDetection
              || String(file._sketchContourMethod || 'auto') !== String(currentSettings.sketchContourMethod || 'auto')) {
            await ensureFileShapes(file);
          }
          if (generation !== cutoutGeneration || state.status === 'running') return;
        }
        const payload = await buildPlacementPayload({ prepareOnly: true });
        await prepareOpenings(payload, generation);
      } catch (error) {
        console.warn('[Cutouts] Preparation skipped:', error.message);
      }
    }
    window.addEventListener('nest-cutout-input-changed', scheduleCutouts);
    window.addEventListener('nest-status-changed', scheduleCutouts);
    window.addEventListener('nest-run-stopping', cancelCutouts);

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
        sourceColor: batchTemplate?.sourceColor ?? sourceLayers[targetIndex - 1]?.sourceColor,
      };
      return sourceLayers.filter(Boolean);
    }

    const pendingShapes = new WeakMap();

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

      // Run can start while the list is still loading this file. Share shape conversion too.
      const key = JSON.stringify([file.path, file.bookmark, settings.multiSketchDetection,
        sketchContourMethod, settings.measurementSystem, file.dxfUnits?.fallbackSystem, settings.engravingLayer]);
      const pending = pendingShapes.get(file);
      if (pending?.key === key) return pending.promise;
      const promise = loadFileShapes(file, settings, sketchContourMethod);
      pendingShapes.set(file, { key, promise });
      try {
        return await promise;
      } finally {
        if (pendingShapes.get(file)?.promise === promise) pendingShapes.delete(file);
      }
    }

    async function loadFileShapes(file, settings, sketchContourMethod) {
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
      // Keep only source layers in the cache. Other files may still be parsing.
      file.layers = parsed.layers || [];
      file._multiSketchDetection = !!settings.multiSketchDetection;
      file._sketchContourMethod = sketchContourMethod;
      file._shapeCacheVersion = DXF_SHAPE_CACHE_VERSION;
      file.dxfUnits = parsed.dxfUnits;
      file.qty = effectiveFileQty(file);
      return file.shapes;
    }

    // DXF text is parsed in worker threads, so a few files can be read at once
    // while this thread turns the previous ones into shapes.
    async function ensureAllFileShapes(files, limit = 2) {
      const queue = [...files];
      await Promise.all(Array.from({ length: limit }, async () => {
        while (queue.length) await ensureFileShapes(queue.shift());
      }));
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
    async function buildPlacementPayload({ prepareOnly = false, onCutoutProgress } = {}) {
      const generation = cutoutGeneration;
      let items = [];
      let exportItems = {};
      let nextId = 0;
      const settings = getCurrentNestingSettings();
      const allowedOrientations = buildAllowedOrientations(settings.rotationStep);
      const machineLayers = getMachineLayers();
      const kerf = getKerf();
      if (kerf?.mixed && !prepareOnly) {
        const { formatLength, resolveMeasurementSystem } = globalScope.NestUnits;
        const system = resolveMeasurementSystem(settings.measurementSystem);
        const widths = kerf.mixed.map(width => formatLength(width, { system, metricPrecision: 3, imperialPrecision: 4 })).join(', ');
        throw Object.assign(new Error(globalScope.NestI18n.t('nesting.mixedKerf', { widths })), { code: 'MIXED_KERF' });
      }

      if (!prepareOnly) await ensureAllFileShapes(state.files);

      for (const file of state.files) {
        const shapes = (prepareOnly ? file.shapes : await ensureFileShapes(file)).filter(shape => shape.visible !== false);
        // Resolve missing engraving layers in file order after the batch is ready.
        // Labels go to the machine's layer for marks, if it has one.
        const layers = machineLayers.some(layer => layer.takes === 'marks') ? (file.layers || []).map(layer => ({ ...layer }))
          : synthesizeEngravingLayer(file.layers || [], settings, file.id);
        const engraving = globalScope.NestEngravingLayout.engravingLayerNames(layers, settings.engravingLayer, machineLayers);
        shapes.forEach(shape => {
          const cutEntities = (shape.exportEntities || []).filter(entity => !engraving.includes(entity.layer));
          const extractedPoints = sanitizePolygonPoints(shape.polygonPoints);
          const contour = globalScope.NestDxfGeometry.createNestingContour(cutEntities);
          const recovered = globalScope.NestDxfExportMetadataService.recoverStraightContour(
            extractedPoints, cutEntities);
          const points = contour(recovered);
          if (points.length < 3) return;
          const itemId = nextId++;
          const eligibleHoles = (shape.holes || []).filter(hole => hole.nestingEligible === true
            && hole.sourceLayers?.length === 1 && !engraving.includes(hole.sourceLayers[0]));
          const cutLayer = eligibleHoles[0]?.sourceLayers[0]
            ?? (shape.holes?.length ? globalScope.NestDxfExportMetadataService
              .previewBoundaryLayer(points, shape.exportEntities || []) : undefined);
          // Displayed material does not depend on whether an opening is safe
          // for nesting. Engraving contours must never toggle the material fill.
          const materialHoles = (shape.holes || []).filter(hole =>
            !hole.sourceLayers?.some(name => engraving.includes(name))
            && (cutLayer === undefined || (hole.sourceLayers?.length === 1 && hole.sourceLayers[0] === cutLayer)));
          // Keep the same coordinates for display, material and nesting. The
          // layout editor distinguishes extra linework by comparing rings.
          const rings = new Map((shape.holes || []).map(hole => [
            hole, contour(sanitizePolygonPoints(hole.points || []), true).map(p => [p.x, p.y]),
          ]));
          const holeRings = (holes, min = 3) => holes.map(hole => rings.get(hole)).filter(ring => ring.length >= min);
          // Parts are nested by the outline the machine cuts along: half a
          // kerf outside the part, and inside its cut-outs. The export moves
          // the lines in the same way (main/ipc/export-dxf.js).
          const drawn = points.map(point => [point.x, point.y]);
          const { moveOutline, moveLines, linesToCut } = globalScope.NestKerf || {};
          const moved = kerf?.width > 0 ? moveLines(cutEntities, drawn, kerf.width).entities.flatMap(linesToCut) : [];
          const outline = (kerf?.width > 0 && moveOutline(drawn, kerf.width / 2, moved)) || drawn;
          const openings = kerf?.width > 0 ? holeRings(eligibleHoles).map(ring => moveOutline(ring, -kerf.width / 2, moved)).filter(Boolean)
            : holeRings(eligibleHoles);
          const cutLines = outline === drawn ? shape.exportEntities || [] : moved;

          items.push({
            id: itemId,
            demand: Math.max(1, parseInt(shape.qty || 1, 10)),
            dxf: file.path || file.name,
            allowed_orientations: [...allowedOrientations],
            shared_edge_segments: prepareOnly ? [] : globalScope.NestDxfExportMetadataService
              .sharedStraightSegments(cutLines),
            shape: {
              type: 'simple_polygon',
              data: outline,
            },
          });

          exportItems[itemId] = {
            source_file_id: file.id,
            source_file: file.path || file.name,
            source_name: file.name,
            source_shape_id: shape.id,
            part_label: partLabelFromName(file.name),
            layers: prepareOnly ? [] : clonePlain(layers),
            entities: prepareOnly ? [] : clonePlain(shape.exportEntities || []),
            polygon: outline,
            ...(outline === drawn ? {} : { part_polygon: drawn, kerf: { width: kerf.width, by: kerf.by } }),
            holes: holeRings(shape.holes || [], settings.allowCutoutNesting ? 3 : 4),
            cutout_holes: openings,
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
      // The parts list and sheet settings can change while Run waits.
      const name = buildJobName(state.files);
      const sheets = state.sheets.map(sheet => ({
        id: sheet.id,
        width: sheet.widthMode === 'unlimited' ? null : sheet.width,
        height: sheet.height,
        width_mode: sheet.widthMode || 'fixed',
        quantity: 'auto',
        material: sheet.material || '',
      }));
      if (onCutoutProgress) {
        if (canPrepareCutouts(settings)) {
          try {
            await prepareOpenings({ items, exportItems, settings }, generation, onCutoutProgress);
          } catch (error) {
            console.warn('[Cutouts] Preparation skipped:', error.message);
          }
        }
        if (generation !== cutoutGeneration) throw new Error('Nesting stopped during preparation');
      } else {
        cancelCutouts();
      }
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
        name,
        settings,
        items,
        sheets,
        strip_height: sheets[0]?.height || 0,
        // Persist the package manifest with the solver input for diagnostics/recovery.
        ...(Object.values(exportItems).some(item => item.cutout_children?.length) ? { cutout_exports: exportItems } : {}),
      };
    }

    // Calls buildPlacementPayload and writes the result to disk via the Electron bridge.
    // Returns the file path so the nesting service can log it and pass it to Sparrow.
    async function exportPlacementJSON(onCutoutProgress) {
      let showingProgress = false;
      const payload = await buildPlacementPayload({ onCutoutProgress(opening) {
        showingProgress = true;
        onCutoutProgress?.(opening);
      } });
      if (showingProgress) onCutoutProgress?.(0);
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
