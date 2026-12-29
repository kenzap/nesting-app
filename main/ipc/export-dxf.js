const path = require('path');
const fs = require('fs');
const { overwriteTextFile, removeFileIfExists } = require('../utils/safe-file-operations');
const { normalizeSettings } = require('../../shared/settings');
const { isCutRecord, sheetCutLength, sheetPierceCount } = require('../utils/cut-length');
const { removeSharedEdges: removeDuplicateSharedEdges } = require('../utils/dxf-shared-edges');
const { expandPlacements, partOutline } = require('../../shared/cutout-packages');
const { moveLines, linesToCut } = require('../../shared/kerf');
const { dxfToSvg, sourceColor } = require('../utils/dxf-to-svg');
const { planSheet } = require('../utils/cam/plan');
const { createLayerPlan } = require('../utils/cam/layers');
const { labelSpots } = require('../utils/cam/label-spot');
const { sheetPaths } = require('../formats/nce/paths');
const { writeJob } = require('../formats/nce/writer');
const {
  DEFAULT_LAYOUT: ENGRAVING_LAYOUT_DEFAULTS,
  EXTRA_STROKES,
  labelTexts,
  layoutPartLabel,
  engravingLayerNames,
} = require('../../shared/engraving-layout');

const FALLBACK_LAYER_COLORS = ['#4f8ef7', '#f75f5f', '#4fcf8e', '#f7c34f', '#cf4ff7', '#4ff7e8', '#f77f4f'];
const SHEET_BOUNDARY_LAYER = Object.freeze({
  name: 'SHEET_BOUNDARY',
  color: '#9CA3AF',
});
// For labels, when neither the machine nor the drawings have a layer for them.
const MARK_LAYER = Object.freeze({ name: 'CAM_MARKS', color: '#16B8A3' });

// The folder of the last successful export, with its security-scoped
// bookmark on sandboxed macOS builds. "Open folder" can only open this one,
// never a path the renderer supplies.
let lastExport = null;

function registerExportDxfIpc() {
  const { ipcMain, shell } = require('electron');
  const { Worker } = require('node:worker_threads');
  const { withSecurityScopedAccess } = require('../utils/security-scoped-bookmarks');
  const processInWorker = (payload, estimateOnly) => new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, '../workers/sheet-export.js'), { workerData: { payload, estimateOnly } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => reject(new Error(`Sheet export worker exited (${code})`)));
  });
  ipcMain.handle('estimate-cut-length', (_event, payload) => processInWorker(payload, true));
  ipcMain.handle('export-sheets-dxf', async (_event, payload) => {
    try {
      // Keep DXF parsing and SVG conversion off the main thread for large sheets.
      const result = await withSecurityScopedAccess(payload.outputDirBookmark, () =>
        ['svg', 'nce'].includes(payload.exportFormat) || payload.strips.some(s => s.cam)
          ? processInWorker(payload, false) : processSheets(payload, false));
      if (result?.success) lastExport = { dir: result.outputDir, bookmark: payload.outputDirBookmark || null };
      return result;
    } catch (err) {
      return { success: false, error: err.message, errorCode: err.code, errorDetails: err.details };
    }
  });
  ipcMain.handle('open-last-export-folder', async () => {
    if (!lastExport?.dir) return { success: false, error: 'Nothing has been exported yet.' };
    try {
      const error = await withSecurityScopedAccess(lastExport.bookmark, () => shell.openPath(lastExport.dir));
      return error ? { success: false, error } : { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
}

function processSheets({
    outputDir,
    jobName,
    inputPath,
    exportItems = {},
    strips,
    includeSheetOutline,
    joinConnectedLinework,
    removeSharedEdges,
    marks, // { markText, markCount, markHeight, markStyle } as set now, not when nested
    sharedEdgesOnly = false,
    camPreview = false,
    layerView = false,
    exportFormat = 'dxf',
  }, estimateOnly) {
    try {
      if (!estimateOnly) fs.mkdirSync(outputDir, { recursive: true });
      const globalItemsById = {};
      const exportSettings = normalizeSettings({});
      if (inputPath && fs.existsSync(inputPath)) {
        try {
          const inputData = JSON.parse(fs.readFileSync(inputPath, 'utf-8'));
          Object.assign(exportSettings, normalizeSettings(inputData.settings || {}));
          // stock_items: every part as it was before some went onto stock
          // sheets (main/ipc/sheet-stock.js), for those sheets of the same job.
          [...(inputData.stock_items || []), ...(inputData.items || [])].forEach(item => { globalItemsById[item.id] = item; });
          exportItems = { ...(inputData.cutout_exports || {}), ...exportItems };
        } catch (e) {
          // Fall through — will export what it can.
        }
      }
      if (typeof includeSheetOutline === 'boolean') {
        exportSettings.includeSheetOutline = includeSheetOutline;
      }
      if (typeof joinConnectedLinework === 'boolean') exportSettings.joinConnectedLinework = joinConnectedLinework;
      if (typeof removeSharedEdges === 'boolean') exportSettings.removeSharedEdges = removeSharedEdges;
      if (marks) Object.assign(exportSettings, normalizeSettings({ ...exportSettings, ...marks }));

      const RAD = Math.PI / 180;
      const DEG = 180 / Math.PI;

      function applyTransform(pts, rotation, tx, ty) {
        const cos = Math.cos(rotation * RAD);
        const sin = Math.sin(rotation * RAD);
        return pts.map(([x, y]) => [
          cos * x - sin * y + tx,
          sin * x + cos * y + ty,
        ]);
      }

      function transformPoint(pt, rotation, tx, ty) {
        const cos = Math.cos(rotation * RAD);
        const sin = Math.sin(rotation * RAD);
        const x = Number(pt?.x || 0);
        const y = Number(pt?.y || 0);
        return {
          x: cos * x - sin * y + tx,
          y: sin * x + cos * y + ty,
          z: Number.isFinite(pt?.z) ? pt.z : 0,
        };
      }

      function rotateVector(pt, rotation) {
        const cos = Math.cos(rotation * RAD);
        const sin = Math.sin(rotation * RAD);
        const x = Number(pt?.x || 0);
        const y = Number(pt?.y || 0);
        return {
          x: cos * x - sin * y,
          y: sin * x + cos * y,
          z: Number.isFinite(pt?.z) ? pt.z : 0,
        };
      }

      function normalizeDegrees(value) {
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) return 0;
        return ((numeric % 360) + 360) % 360;
      }

      function roundUpDim(mm) {
        const numeric = Number(mm);
        return Number.isFinite(numeric) && numeric > 0 ? Math.ceil(numeric) : 0;
      }

      // Files are numbered by the sheet's number in the nest (sheet_number),
      // so exporting a subset keeps the names of the sheets it contains.
      function exportSheetFileBase(strip, orderIndex) {
        const displayIndex = Number(strip?.sheet_number) >= 1 ? Number(strip.sheet_number)
          : Number.isFinite(Number(orderIndex)) ? Number(orderIndex) + 1 : 1;
        const idx = String(displayIndex).padStart(2, '0');
        const width = roundUpDim(strip.sheet_width ?? strip.strip_width);
        const height = roundUpDim(strip.strip_height);
        return `${idx}_sheet_${height}x${width}`;
      }

      function polylineClosed(entity) {
        return !!(entity?.closed || entity?.shape || entity?.is3dPolygonMeshClosed);
      }

      function lwPolylineFlags(entity) {
        return (polylineClosed(entity) ? 1 : 0) |
          (entity?.hasContinuousLinetypePattern ? 128 : 0);
      }

      function polylineFlags(entity) {
        return (polylineClosed(entity) ? 1 : 0) |
          (entity?.includesCurveFitVertices ? 2 : 0) |
          (entity?.includesSplineFitVertices ? 4 : 0) |
          (entity?.is3dPolyline ? 8 : 0) |
          (entity?.is3dPolygonMesh ? 16 : 0) |
          (entity?.is3dPolygonMeshClosed ? 32 : 0) |
          (entity?.isPolyfaceMesh ? 64 : 0) |
          (entity?.hasContinuousLinetypePattern ? 128 : 0);
      }

      function polylineVertexFlags(vertex) {
        return (vertex?.curveFittingVertex ? 1 : 0) |
          (vertex?.curveFitTangent ? 2 : 0) |
          (vertex?.splineVertex ? 8 : 0) |
          (vertex?.splineControlPoint ? 16 : 0) |
          (vertex?.threeDPolylineVertex ? 32 : 0) |
          (vertex?.threeDPolylineMesh ? 64 : 0) |
          (vertex?.polyfaceMeshVertex ? 128 : 0);
      }

      function normalizeClosedPolylineVertices(vertices, closed) {
        if (!closed || !Array.isArray(vertices) || vertices.length < 2) return Array.isArray(vertices) ? vertices : [];
        const last = vertices[vertices.length - 1];
        if (!Number.isFinite(last?.bulge) || last.bulge === 0) return vertices;

        const zeroBulgeIndex = vertices.findIndex(vertex => !Number.isFinite(vertex?.bulge) || vertex.bulge === 0);
        if (zeroBulgeIndex < 0) return vertices;

        const startIndex = (zeroBulgeIndex + 1) % vertices.length;
        if (startIndex === 0) return vertices;
        return vertices.slice(startIndex).concat(vertices.slice(0, startIndex));
      }

      function approxAciFromHex(hex) {
        const mapping = {
          '#FF4444': 1,
          '#FFFF44': 2,
          '#44DD44': 3,
          '#44DDDD': 4,
          '#4488FF': 5,
          '#DD44DD': 6,
          '#0000FF': 5,
          '#FFFF00': 2,
          '#CCCCCC': 7,
          '#888888': 8,
        };
        return mapping[String(hex || '').toUpperCase()] || 7;
      }

      function entityColorCodes(entity) {
        if (!entity) return null;
        const aci = [entity.colorNumber, entity.colorIndex, entity.aci]
          .find(value => Number.isFinite(value));
        if (Number.isFinite(aci) && aci !== 256 && aci !== 0) {
          return { type: 'aci', value: Math.abs(Math.trunc(aci)) };
        }
        if (typeof entity.color === 'string') {
          return { type: 'aci', value: approxAciFromHex(entity.color) };
        }
        return null;
      }

      const LINEWORK_JOIN_EPSILON = 0.001;

      function clonePoint(point) {
        return {
          x: Number(point?.x || 0),
          y: Number(point?.y || 0),
          z: Number.isFinite(point?.z) ? Number(point.z) : 0,
        };
      }

      function pointKey(point, epsilon = LINEWORK_JOIN_EPSILON) {
        const z = Number.isFinite(point?.z) ? Number(point.z) : 0;
        return [
          Math.round(Number(point?.x || 0) / epsilon),
          Math.round(Number(point?.y || 0) / epsilon),
          Math.round(z / epsilon),
        ].join(':');
      }

      function pointsAlmostEqual(a, b, epsilon = LINEWORK_JOIN_EPSILON) {
        return !!a && !!b && Math.hypot(
          Number(a.x || 0) - Number(b.x || 0),
          Number(a.y || 0) - Number(b.y || 0),
          (Number.isFinite(a.z) ? Number(a.z) : 0) - (Number.isFinite(b.z) ? Number(b.z) : 0)
        ) <= epsilon;
      }

      function lineEndpoints(entity) {
        if (!entity || entity.type !== 'LINE') return null;
        const start = entity.start || (Array.isArray(entity.vertices) && entity.vertices.length >= 2 ? entity.vertices[0] : null);
        const end = entity.end || (Array.isArray(entity.vertices) && entity.vertices.length >= 2 ? entity.vertices[entity.vertices.length - 1] : null);
        if (!start || !end) return null;
        if (!Number.isFinite(start.x) || !Number.isFinite(start.y) || !Number.isFinite(end.x) || !Number.isFinite(end.y)) return null;
        return {
          start: clonePoint(start),
          end: clonePoint(end),
        };
      }

      function arcEndpoints(entity) {
        if (!entity || entity.type !== 'ARC' || !entity.center || !Number.isFinite(entity.radius)) return null;
        const startAngle = Number(entity.startAngle);
        const endAngle = Number(entity.endAngle);
        const radius = Number(entity.radius);
        if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle) || radius <= 0) return null;

        const fullTurn = Math.PI * 2;
        const sweep = ((endAngle - startAngle) % fullTurn + fullTurn) % fullTurn;
        if (sweep <= Number.EPSILON || sweep >= fullTurn - Number.EPSILON) return null;

        const center = clonePoint(entity.center);
        return {
          start: {
            x: center.x + (radius * Math.cos(startAngle)),
            y: center.y + (radius * Math.sin(startAngle)),
            z: center.z,
          },
          end: {
            x: center.x + (radius * Math.cos(endAngle)),
            y: center.y + (radius * Math.sin(endAngle)),
            z: center.z,
          },
          bulge: Math.tan(sweep / 4),
        };
      }

      function lineworkEndpoints(entity) {
        const endpoints = lineEndpoints(entity);
        if (endpoints) return { ...endpoints, bulge: 0 };
        return arcEndpoints(entity);
      }

      function lineworkJoinSignature(entity) {
        const color = entityColorCodes(entity);
        return JSON.stringify({
          layer: entity?.layer || '0',
          colorType: color?.type || null,
          colorValue: color?.value ?? null,
          svgColor: entity.svgColor,
          line: entity.line,
        });
      }

      // Copies can share an edge only when both cut it in the same layers.
      const sharedSignature = entity => lineworkJoinSignature({ ...entity, line: entity.layerKey });

      function orientedLineworkEntity(record, reverse = false) {
        if (!reverse) {
          return {
            entity: record.entity,
            start: record.start,
            end: record.end,
            startKey: record.startKey,
            endKey: record.endKey,
            bulge: record.bulge,
          };
        }
        return {
          entity: record.entity,
          start: record.end,
          end: record.start,
          startKey: record.endKey,
          endKey: record.startKey,
          bulge: -record.bulge,
        };
      }

      function joinedVertex(point, bulge) {
        const vertex = clonePoint(point);
        if (Number.isFinite(bulge) && Math.abs(bulge) > Number.EPSILON) vertex.bulge = bulge;
        return vertex;
      }

      function sharedLineworkPoint(previous, current) {
        // Keep curved segment endpoints exact; tiny source gaps are absorbed by
        // the neighboring straight segment when the polyline is made continuous.
        if (previous?.entity?.type === 'ARC') return previous.end;
        if (current?.entity?.type === 'ARC') return current.start;
        return current?.start || previous?.end;
      }

      function joinedLineworkVertices(chain, closed) {
        if (closed) {
          return chain.map((segment, index) => {
            const previous = chain[(index - 1 + chain.length) % chain.length];
            return joinedVertex(sharedLineworkPoint(previous, segment), segment.bulge);
          });
        }

        const vertices = chain.map((segment, index) => {
          const point = index === 0
            ? segment.start
            : sharedLineworkPoint(chain[index - 1], segment);
          return joinedVertex(point, segment.bulge);
        });
        vertices.push(joinedVertex(chain[chain.length - 1].end, 0));
        return vertices;
      }

      function joinConnectedLineworkEntities(entities) {
        if (!Array.isArray(entities) || entities.length < 2) return Array.isArray(entities) ? entities : [];

        const passthrough = [];
        const groups = new Map();

        entities.forEach(entity => {
          if (entity?.type !== 'LINE' && entity?.type !== 'ARC') {
            passthrough.push(entity);
            return;
          }
          const endpoints = lineworkEndpoints(entity);
          if (!endpoints) {
            passthrough.push(entity);
            return;
          }
          const signature = lineworkJoinSignature(entity);
          const record = {
            id: `${signature}:${groups.get(signature)?.length || 0}:${entity.handle || ''}`,
            entity,
            start: endpoints.start,
            end: endpoints.end,
            startKey: pointKey(endpoints.start),
            endKey: pointKey(endpoints.end),
            bulge: endpoints.bulge,
          };
          if (!groups.has(signature)) groups.set(signature, []);
          groups.get(signature).push(record);
        });

        const merged = [];

        groups.forEach(records => {
          const exactLines = new Set();
          records = records.filter(record => {
            if (record.entity.type !== 'LINE') return true;
            const key = [JSON.stringify(record.start), JSON.stringify(record.end)].sort().join('|');
            if (exactLines.has(key)) return false;
            exactLines.add(key);
            return true;
          });
          if (records.length < 2) {
            merged.push(...records.map(record => record.entity));
            return;
          }

          const byId = new Map(records.map(record => [record.id, record]));
          const endpointBuckets = new Map();
          let nextEndpoint = 0;
          const endpointKey = point => {
            const cell = pointKey(point).split(':').map(Number);
            for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
              const bucket = endpointBuckets.get([cell[0] + dx, cell[1] + dy, cell[2] + dz].join(':')) || [];
              const match = bucket.find(entry => pointsAlmostEqual(point, entry.point));
              if (match) return match.key;
            }
            const bucketKey = cell.join(':');
            if (!endpointBuckets.has(bucketKey)) endpointBuckets.set(bucketKey, []);
            const key = String(nextEndpoint++);
            endpointBuckets.get(bucketKey).push({ point, key });
            return key;
          };
          const adjacency = new Map();
          const addAdjacency = (key, id) => {
            if (!adjacency.has(key)) adjacency.set(key, []);
            adjacency.get(key).push(id);
          };
          records.forEach(record => {
            record.startKey = endpointKey(record.start);
            record.endKey = endpointKey(record.end);
            addAdjacency(record.startKey, record.id);
            addAdjacency(record.endKey, record.id);
          });
          const degreeOf = key => adjacency.get(key)?.length || 0;
          const unused = new Set(records.map(record => record.id));

          while (unused.size) {
            const seedId = unused.values().next().value;
            const seed = byId.get(seedId);
            unused.delete(seedId);
            const chain = [orientedLineworkEntity(seed, false)];

            let cursorKey = seed.endKey;
            while (degreeOf(cursorKey) === 2) {
              const candidates = (adjacency.get(cursorKey) || []).filter(id => unused.has(id));
              if (candidates.length !== 1) break;
              const nextRecord = byId.get(candidates[0]);
              const reverse = nextRecord.endKey === cursorKey;
              const oriented = orientedLineworkEntity(nextRecord, reverse);
              chain.push(oriented);
              unused.delete(nextRecord.id);
              cursorKey = oriented.endKey;
            }

            cursorKey = seed.startKey;
            while (degreeOf(cursorKey) === 2) {
              const candidates = (adjacency.get(cursorKey) || []).filter(id => unused.has(id));
              if (candidates.length !== 1) break;
              const nextRecord = byId.get(candidates[0]);
              const reverse = nextRecord.startKey === cursorKey;
              const oriented = orientedLineworkEntity(nextRecord, reverse);
              chain.unshift(oriented);
              unused.delete(nextRecord.id);
              cursorKey = oriented.startKey;
            }

            if (chain.length < 2) {
              merged.push(chain[0].entity);
              continue;
            }

            const closed = pointsAlmostEqual(chain[0].start, chain[chain.length - 1].end);
            const vertices = joinedLineworkVertices(chain, closed);

            merged.push({
              ...chain[0].entity,
              type: 'LWPOLYLINE',
              closed,
              vertices,
            });
          }
        });

        return [...passthrough, ...merged];
      }

      function writeColor(lines, entity) {
        const color = entityColorCodes(entity);
        if (!color) return;
        if (color.type === 'aci') {
          lines.push('62', String(color.value));
        }
      }

      function collectLayerDefs(parts) {
        const layerMap = new Map();
        const addLayer = (name, color, aci) => {
          const layerName = String(name || '0');
          const nextColor = color || '#CCCCCC';
          const existing = layerMap.get(layerName);
          if (!existing) {
            layerMap.set(layerName, { name: layerName, color: nextColor, aci });
            return;
          }
          if (color && (existing.color !== color || aci)) {
            layerMap.set(layerName, { name: layerName, color, aci });
          }
        };

        addLayer('0', '#CCCCCC');

        parts.forEach(({ item }) => {
          const exportItem = item.export;
          for (const { name, color, aci } of exportItem?.layers || []) {
            addLayer(name, color, Number.isInteger(aci) && aci > 0 && aci <= 255 ? aci : undefined);
          }
        });

        return [...layerMap.values()];
      }

      function ensureLayerDef(layerDefs, extraLayer) {
        if (!extraLayer?.name) return layerDefs;
        if (layerDefs.some(layer => layer.name === extraLayer.name)) return layerDefs;
        return [...layerDefs, { ...extraLayer }];
      }

      function buildSheetBoundaryEntities(frame) {
        if (!frame) return [];
        if (frame.stock) return [frame.stock.outline, ...frame.stock.voids].map(ring => ({
          type: 'LWPOLYLINE', layer: SHEET_BOUNDARY_LAYER.name, closed: true,
          vertices: ring.map(([x, y]) => ({ x, y, z: 0 })),
        }));
        return [{
          type: 'LWPOLYLINE',
          layer: SHEET_BOUNDARY_LAYER.name,
          closed: true,
          vertices: [
            { x: frame.minX, y: frame.minY, z: 0 },
            { x: frame.maxX, y: frame.minY, z: 0 },
            { x: frame.maxX, y: frame.maxY, z: 0 },
            { x: frame.minX, y: frame.maxY, z: 0 },
          ],
        }];
      }

      function synthesizeEngravingLayer(layers, idx) {
        const sourceLayers = Array.isArray(layers) ? layers.map(layer => ({ ...layer })) : [];
        if (!Number.isFinite(idx) || idx < 1) return sourceLayers;
        if (sourceLayers[idx - 1]?.name) return sourceLayers;
        sourceLayers[idx - 1] = {
          name: `Layer ${idx}`,
          color: sourceLayers[idx - 1]?.color || FALLBACK_LAYER_COLORS[(idx - 1) % FALLBACK_LAYER_COLORS.length],
        };
        return sourceLayers.filter(Boolean);
      }

      function getEngravingLayer(item) {
        const raw = exportSettings.engravingLayer;
        if (raw === 'off' || raw == null || raw === '' || raw === false) return null;
        const idx = Number.parseInt(String(raw), 10);
        if (!Number.isFinite(idx) || idx < 1) return null;
        const layers = synthesizeEngravingLayer(item?.export?.layers || [], idx);
        return layers[idx - 1] || null;
      }

      function labelForItem(item) {
        // Without the quantity tag of the file name, as in the DXF preview.
        if (item?.export?.part_label) return item.export.part_label;
        const sourceName = item?.export?.source_name || item?.dxf || '';
        return path.basename(String(sourceName)).replace(/\.dxf$/i, '');
      }
      // Every part name of the job: a short label must tell its part from all.
      const partNames = [...new Set([...Object.values(exportItems || {}).map(entry => ({ export: entry })), ...Object.values(globalItemsById)]
        .map(labelForItem).filter(Boolean))];

      function bboxFromPolygon(points) {
        if (!Array.isArray(points) || !points.length) return null;
        const xs = points.map(([x]) => x);
        const ys = points.map(([, y]) => y);
        return {
          minX: Math.min(...xs),
          maxX: Math.max(...xs),
          minY: Math.min(...ys),
          maxY: Math.max(...ys),
        };
      }

      const OUTLINE_FONT = {
        '.': [[[0.42,0.76],[0.58,0.76],[0.58,0.92],[0.42,0.92]]],
        '0': [
          [[0.22,0.08],[0.78,0.08],[0.92,0.22],[0.92,0.78],[0.78,0.92],[0.22,0.92],[0.08,0.78],[0.08,0.22]],
          [[0.34,0.26],[0.66,0.26],[0.74,0.34],[0.74,0.66],[0.66,0.74],[0.34,0.74],[0.26,0.66],[0.26,0.34]],
        ],
        '1': [
          [[0.24,0.26],[0.44,0.08],[0.64,0.08],[0.64,0.76],[0.78,0.76],[0.78,0.92],[0.22,0.92],[0.22,0.76],[0.46,0.76],[0.46,0.3],[0.34,0.42],[0.24,0.34]],
        ],
        '2': [
          [[0.14,0.22],[0.24,0.1],[0.76,0.1],[0.88,0.22],[0.88,0.38],[0.22,0.72],[0.22,0.78],[0.9,0.78],[0.9,0.92],[0.1,0.92],[0.1,0.7],[0.76,0.36],[0.76,0.24],[0.68,0.22],[0.24,0.22]],
        ],
        '3': [
          [[0.12,0.2],[0.24,0.1],[0.74,0.1],[0.88,0.22],[0.88,0.4],[0.74,0.5],[0.88,0.6],[0.88,0.78],[0.74,0.9],[0.24,0.9],[0.12,0.8],[0.28,0.7],[0.68,0.7],[0.74,0.64],[0.74,0.56],[0.66,0.5],[0.36,0.5],[0.36,0.36],[0.66,0.36],[0.74,0.3],[0.74,0.22],[0.68,0.2],[0.28,0.2]],
        ],
        '4': [
          [[0.58,0.1],[0.78,0.1],[0.78,0.9],[0.58,0.9]],
          [[0.14,0.46],[0.62,0.46],[0.62,0.62],[0.14,0.62]],
          [[0.14,0.46],[0.52,0.1],[0.7,0.1],[0.32,0.46]],
        ],
        '5': [
          [[0.14,0.1],[0.88,0.1],[0.88,0.24],[0.3,0.24],[0.3,0.42],[0.74,0.42],[0.88,0.56],[0.88,0.78],[0.74,0.92],[0.24,0.92],[0.12,0.82],[0.26,0.7],[0.68,0.7],[0.74,0.64],[0.74,0.58],[0.68,0.54],[0.14,0.54]],
        ],
        '6': [
          [[0.82,0.18],[0.7,0.08],[0.3,0.08],[0.14,0.22],[0.14,0.78],[0.28,0.92],[0.74,0.92],[0.88,0.78],[0.88,0.58],[0.74,0.44],[0.36,0.44],[0.3,0.38],[0.3,0.28],[0.36,0.22],[0.68,0.22],[0.74,0.28]],
          [[0.34,0.56],[0.68,0.56],[0.74,0.62],[0.74,0.74],[0.68,0.8],[0.34,0.8],[0.28,0.74],[0.28,0.62]],
        ],
        '7': [
          [[0.1,0.1],[0.9,0.1],[0.9,0.24],[0.48,0.92],[0.26,0.92],[0.66,0.24],[0.1,0.24]],
        ],
        '8': [
          [[0.24,0.08],[0.76,0.08],[0.88,0.2],[0.88,0.36],[0.76,0.48],[0.88,0.6],[0.88,0.8],[0.76,0.92],[0.24,0.92],[0.12,0.8],[0.12,0.6],[0.24,0.48],[0.12,0.36],[0.12,0.2]],
          [[0.3,0.22],[0.68,0.22],[0.74,0.28],[0.74,0.34],[0.68,0.4],[0.3,0.4],[0.26,0.34],[0.26,0.28]],
          [[0.3,0.56],[0.68,0.56],[0.74,0.62],[0.74,0.72],[0.68,0.78],[0.3,0.78],[0.26,0.72],[0.26,0.62]],
        ],
        '9': [
          [[0.24,0.08],[0.74,0.08],[0.88,0.22],[0.88,0.78],[0.72,0.92],[0.34,0.92],[0.2,0.82],[0.3,0.7],[0.68,0.7],[0.74,0.64],[0.74,0.52],[0.68,0.46],[0.24,0.46],[0.1,0.32],[0.1,0.22]],
          [[0.3,0.22],[0.66,0.22],[0.74,0.3],[0.74,0.38],[0.68,0.46],[0.32,0.46],[0.26,0.4],[0.26,0.28]],
        ],
        'A': [
          [[0.08,0.92],[0.38,0.08],[0.62,0.08],[0.92,0.92],[0.72,0.92],[0.64,0.68],[0.36,0.68],[0.28,0.92]],
          [[0.42,0.5],[0.58,0.5],[0.5,0.26]],
        ],
        'B': [
          [[0.12,0.08],[0.64,0.08],[0.82,0.2],[0.82,0.38],[0.68,0.5],[0.82,0.62],[0.82,0.8],[0.64,0.92],[0.12,0.92]],
          [[0.28,0.24],[0.58,0.24],[0.66,0.3],[0.66,0.4],[0.58,0.46],[0.28,0.46]],
          [[0.28,0.56],[0.58,0.56],[0.66,0.62],[0.66,0.74],[0.58,0.78],[0.28,0.78]],
        ],
        'C': [
          [[0.88,0.2],[0.74,0.08],[0.24,0.08],[0.08,0.24],[0.08,0.76],[0.24,0.92],[0.74,0.92],[0.88,0.8],[0.74,0.68],[0.64,0.76],[0.32,0.76],[0.24,0.68],[0.24,0.32],[0.32,0.24],[0.64,0.24],[0.74,0.32]],
        ],
        'D': [
          [[0.12,0.08],[0.56,0.08],[0.82,0.24],[0.82,0.76],[0.56,0.92],[0.12,0.92]],
          [[0.28,0.24],[0.5,0.24],[0.66,0.34],[0.66,0.66],[0.5,0.76],[0.28,0.76]],
        ],
        'E': [
          [[0.12,0.08],[0.88,0.08],[0.88,0.24],[0.28,0.24],[0.28,0.42],[0.72,0.42],[0.72,0.58],[0.28,0.58],[0.28,0.76],[0.88,0.76],[0.88,0.92],[0.12,0.92]],
        ],
        'F': [
          [[0.12,0.08],[0.88,0.08],[0.88,0.24],[0.28,0.24],[0.28,0.42],[0.72,0.42],[0.72,0.58],[0.28,0.58],[0.28,0.92],[0.12,0.92]],
        ],
        'G': [
          [[0.88,0.2],[0.74,0.08],[0.24,0.08],[0.08,0.24],[0.08,0.76],[0.24,0.92],[0.74,0.92],[0.88,0.78],[0.88,0.56],[0.56,0.56],[0.56,0.7],[0.72,0.7],[0.72,0.68],[0.64,0.76],[0.32,0.76],[0.24,0.68],[0.24,0.32],[0.32,0.24],[0.64,0.24],[0.74,0.32]],
        ],
        'H': [
          [[0.12,0.08],[0.28,0.08],[0.28,0.42],[0.72,0.42],[0.72,0.08],[0.88,0.08],[0.88,0.92],[0.72,0.92],[0.72,0.58],[0.28,0.58],[0.28,0.92],[0.12,0.92]],
        ],
        'I': [
          [[0.16,0.08],[0.84,0.08],[0.84,0.22],[0.58,0.22],[0.58,0.78],[0.84,0.78],[0.84,0.92],[0.16,0.92],[0.16,0.78],[0.42,0.78],[0.42,0.22],[0.16,0.22]],
        ],
        'J': [
          [[0.18,0.72],[0.34,0.72],[0.34,0.76],[0.42,0.84],[0.64,0.84],[0.72,0.76],[0.72,0.08],[0.88,0.08],[0.88,0.8],[0.7,0.92],[0.36,0.92],[0.18,0.8]],
        ],
        'K': [
          [[0.12,0.08],[0.28,0.08],[0.28,0.42],[0.72,0.08],[0.92,0.08],[0.5,0.42],[0.94,0.92],[0.74,0.92],[0.28,0.48],[0.28,0.92],[0.12,0.92]],
        ],
        'L': [
          [[0.12,0.08],[0.28,0.08],[0.28,0.76],[0.88,0.76],[0.88,0.92],[0.12,0.92]],
        ],
        'M': [
          [[0.08,0.92],[0.08,0.08],[0.28,0.08],[0.5,0.46],[0.72,0.08],[0.92,0.08],[0.92,0.92],[0.76,0.92],[0.76,0.34],[0.58,0.64],[0.42,0.64],[0.24,0.34],[0.24,0.92]],
        ],
        'N': [
          [[0.12,0.92],[0.12,0.08],[0.3,0.08],[0.72,0.66],[0.72,0.08],[0.88,0.08],[0.88,0.92],[0.72,0.92],[0.28,0.32],[0.28,0.92]],
        ],
        'O': [
          [[0.24,0.08],[0.76,0.08],[0.92,0.24],[0.92,0.76],[0.76,0.92],[0.24,0.92],[0.08,0.76],[0.08,0.24]],
          [[0.34,0.24],[0.66,0.24],[0.76,0.34],[0.76,0.66],[0.66,0.76],[0.34,0.76],[0.24,0.66],[0.24,0.34]],
        ],
        'P': [
          [[0.12,0.92],[0.12,0.08],[0.66,0.08],[0.84,0.22],[0.84,0.42],[0.66,0.56],[0.28,0.56],[0.28,0.92]],
          [[0.36,0.22],[0.58,0.22],[0.68,0.3],[0.68,0.4],[0.6,0.44],[0.36,0.44],[0.28,0.38],[0.28,0.28]],
        ],
        'Q': [
          [[0.24,0.08],[0.76,0.08],[0.92,0.24],[0.92,0.76],[0.76,0.92],[0.24,0.92],[0.08,0.76],[0.08,0.24]],
          [[0.34,0.24],[0.66,0.24],[0.76,0.34],[0.76,0.66],[0.66,0.76],[0.34,0.76],[0.24,0.66],[0.24,0.34]],
          [[0.58,0.64],[0.92,0.98],[0.78,1.0],[0.48,0.7]],
        ],
        'R': [
          [[0.12,0.92],[0.12,0.08],[0.64,0.08],[0.84,0.22],[0.84,0.4],[0.68,0.52],[0.48,0.52],[0.88,0.92],[0.66,0.92],[0.28,0.56],[0.28,0.92]],
          [[0.36,0.22],[0.58,0.22],[0.68,0.3],[0.68,0.4],[0.6,0.44],[0.36,0.44],[0.28,0.38],[0.28,0.28]],
        ],
        'S': [
          [[0.86,0.18],[0.72,0.08],[0.24,0.08],[0.1,0.2],[0.1,0.36],[0.24,0.48],[0.72,0.48],[0.78,0.54],[0.78,0.68],[0.7,0.76],[0.24,0.76],[0.12,0.86],[0.24,0.92],[0.76,0.92],[0.9,0.8],[0.9,0.62],[0.76,0.5],[0.28,0.5],[0.22,0.44],[0.22,0.28],[0.3,0.24],[0.74,0.24]],
        ],
        'T': [
          [[0.1,0.08],[0.9,0.08],[0.9,0.24],[0.58,0.24],[0.58,0.92],[0.42,0.92],[0.42,0.24],[0.1,0.24]],
        ],
        'U': [
          [[0.12,0.08],[0.28,0.08],[0.28,0.68],[0.34,0.76],[0.66,0.76],[0.72,0.68],[0.72,0.08],[0.88,0.08],[0.88,0.72],[0.72,0.92],[0.28,0.92],[0.12,0.72]],
        ],
        'V': [
          [[0.08,0.08],[0.28,0.08],[0.5,0.72],[0.72,0.08],[0.92,0.08],[0.6,0.92],[0.4,0.92]],
        ],
        'W': [
          [[0.08,0.08],[0.24,0.08],[0.34,0.66],[0.48,0.24],[0.62,0.66],[0.76,0.08],[0.92,0.08],[0.72,0.92],[0.56,0.92],[0.48,0.56],[0.4,0.92],[0.24,0.92]],
        ],
        'X': [
          [[0.1,0.08],[0.32,0.08],[0.5,0.36],[0.68,0.08],[0.9,0.08],[0.62,0.48],[0.92,0.92],[0.7,0.92],[0.5,0.62],[0.3,0.92],[0.08,0.92],[0.38,0.48]],
        ],
        'Y': [
          [[0.08,0.08],[0.28,0.08],[0.5,0.38],[0.72,0.08],[0.92,0.08],[0.58,0.54],[0.58,0.92],[0.42,0.92],[0.42,0.54]],
        ],
        'Z': [
          [[0.1,0.08],[0.9,0.08],[0.9,0.22],[0.34,0.78],[0.9,0.78],[0.9,0.92],[0.1,0.92],[0.1,0.78],[0.66,0.22],[0.1,0.22]],
        ],
        '-': [
          [[0.2,0.42],[0.8,0.42],[0.8,0.58],[0.2,0.58]],
        ],
        '_': [
          [[0.1,0.84],[0.9,0.84],[0.9,0.94],[0.1,0.94]],
        ],
        ' ': [],
      };

      const STROKE_FONT = {
        ...EXTRA_STROKES,
        '0': [[[0.1,0.1],[0.9,0.1]], [[0.9,0.1],[0.9,0.9]], [[0.9,0.9],[0.1,0.9]], [[0.1,0.9],[0.1,0.1]]],
        '1': [[[0.5,0.1],[0.5,0.9]], [[0.35,0.25],[0.5,0.1]], [[0.35,0.9],[0.65,0.9]]],
        '2': [[[0.1,0.2],[0.3,0.1]], [[0.3,0.1],[0.7,0.1]], [[0.7,0.1],[0.9,0.25]], [[0.9,0.25],[0.9,0.45]], [[0.9,0.45],[0.1,0.9]], [[0.1,0.9],[0.9,0.9]]],
        '3': [[[0.1,0.1],[0.9,0.1]], [[0.9,0.1],[0.6,0.5]], [[0.6,0.5],[0.9,0.9]], [[0.1,0.9],[0.9,0.9]], [[0.3,0.5],[0.7,0.5]]],
        '4': [[[0.8,0.1],[0.8,0.9]], [[0.1,0.55],[0.9,0.55]], [[0.1,0.55],[0.65,0.1]]],
        '5': [[[0.9,0.1],[0.1,0.1]], [[0.1,0.1],[0.1,0.5]], [[0.1,0.5],[0.7,0.5]], [[0.7,0.5],[0.9,0.65]], [[0.9,0.65],[0.9,0.9]], [[0.9,0.9],[0.1,0.9]]],
        '6': [[[0.8,0.1],[0.2,0.1]], [[0.2,0.1],[0.1,0.5]], [[0.1,0.5],[0.1,0.8]], [[0.1,0.8],[0.25,0.9]], [[0.25,0.9],[0.8,0.9]], [[0.8,0.9],[0.9,0.75]], [[0.9,0.75],[0.9,0.6]], [[0.9,0.6],[0.8,0.5]], [[0.8,0.5],[0.1,0.5]]],
        '7': [[[0.1,0.1],[0.9,0.1]], [[0.9,0.1],[0.35,0.9]]],
        '8': [[[0.2,0.1],[0.8,0.1]], [[0.8,0.1],[0.9,0.25]], [[0.9,0.25],[0.9,0.4]], [[0.9,0.4],[0.8,0.5]], [[0.8,0.5],[0.9,0.6]], [[0.9,0.6],[0.9,0.8]], [[0.9,0.8],[0.8,0.9]], [[0.8,0.9],[0.2,0.9]], [[0.2,0.9],[0.1,0.8]], [[0.1,0.8],[0.1,0.6]], [[0.1,0.6],[0.2,0.5]], [[0.2,0.5],[0.1,0.4]], [[0.1,0.4],[0.1,0.25]], [[0.1,0.25],[0.2,0.1]], [[0.2,0.5],[0.8,0.5]]],
        '9': [[[0.9,0.5],[0.2,0.5]], [[0.2,0.5],[0.1,0.4]], [[0.1,0.4],[0.1,0.2]], [[0.1,0.2],[0.2,0.1]], [[0.2,0.1],[0.8,0.1]], [[0.8,0.1],[0.9,0.2]], [[0.9,0.2],[0.9,0.9]], [[0.9,0.9],[0.2,0.9]]],
        'A': [[[0.1,0.9],[0.5,0.1]], [[0.5,0.1],[0.9,0.9]], [[0.25,0.6],[0.75,0.6]]],
        'B': [[[0.1,0.1],[0.1,0.9]], [[0.1,0.1],[0.75,0.1]], [[0.75,0.1],[0.9,0.25]], [[0.9,0.25],[0.9,0.4]], [[0.9,0.4],[0.75,0.5]], [[0.75,0.5],[0.1,0.5]], [[0.75,0.5],[0.9,0.6]], [[0.9,0.6],[0.9,0.8]], [[0.9,0.8],[0.75,0.9]], [[0.75,0.9],[0.1,0.9]]],
        'C': [[[0.9,0.2],[0.75,0.1]], [[0.75,0.1],[0.2,0.1]], [[0.2,0.1],[0.1,0.25]], [[0.1,0.25],[0.1,0.75]], [[0.1,0.75],[0.2,0.9]], [[0.2,0.9],[0.75,0.9]], [[0.75,0.9],[0.9,0.8]]],
        'D': [[[0.1,0.1],[0.1,0.9]], [[0.1,0.1],[0.7,0.1]], [[0.7,0.1],[0.9,0.3]], [[0.9,0.3],[0.9,0.7]], [[0.9,0.7],[0.7,0.9]], [[0.7,0.9],[0.1,0.9]]],
        'E': [[[0.9,0.1],[0.1,0.1]], [[0.1,0.1],[0.1,0.9]], [[0.1,0.5],[0.7,0.5]], [[0.1,0.9],[0.9,0.9]]],
        'F': [[[0.1,0.1],[0.1,0.9]], [[0.1,0.1],[0.9,0.1]], [[0.1,0.5],[0.7,0.5]]],
        'G': [[[0.9,0.25],[0.75,0.1]], [[0.75,0.1],[0.2,0.1]], [[0.2,0.1],[0.1,0.25]], [[0.1,0.25],[0.1,0.75]], [[0.1,0.75],[0.2,0.9]], [[0.2,0.9],[0.75,0.9]], [[0.75,0.9],[0.9,0.75]], [[0.9,0.75],[0.9,0.55]], [[0.9,0.55],[0.55,0.55]]],
        'H': [[[0.1,0.1],[0.1,0.9]], [[0.9,0.1],[0.9,0.9]], [[0.1,0.5],[0.9,0.5]]],
        'I': [[[0.2,0.1],[0.8,0.1]], [[0.5,0.1],[0.5,0.9]], [[0.2,0.9],[0.8,0.9]]],
        'J': [[[0.8,0.1],[0.8,0.8]], [[0.8,0.8],[0.65,0.9]], [[0.65,0.9],[0.3,0.9]], [[0.3,0.9],[0.15,0.75]]],
        'K': [[[0.1,0.1],[0.1,0.9]], [[0.9,0.1],[0.1,0.55]], [[0.35,0.45],[0.9,0.9]]],
        'L': [[[0.1,0.1],[0.1,0.9]], [[0.1,0.9],[0.9,0.9]]],
        'M': [[[0.1,0.9],[0.1,0.1]], [[0.1,0.1],[0.5,0.5]], [[0.5,0.5],[0.9,0.1]], [[0.9,0.1],[0.9,0.9]]],
        'N': [[[0.1,0.9],[0.1,0.1]], [[0.1,0.1],[0.9,0.9]], [[0.9,0.9],[0.9,0.1]]],
        'O': [[[0.2,0.1],[0.8,0.1]], [[0.8,0.1],[0.9,0.25]], [[0.9,0.25],[0.9,0.75]], [[0.9,0.75],[0.8,0.9]], [[0.8,0.9],[0.2,0.9]], [[0.2,0.9],[0.1,0.75]], [[0.1,0.75],[0.1,0.25]], [[0.1,0.25],[0.2,0.1]]],
        'P': [[[0.1,0.9],[0.1,0.1]], [[0.1,0.1],[0.8,0.1]], [[0.8,0.1],[0.9,0.25]], [[0.9,0.25],[0.9,0.4]], [[0.9,0.4],[0.8,0.5]], [[0.8,0.5],[0.1,0.5]]],
        'Q': [[[0.2,0.1],[0.8,0.1]], [[0.8,0.1],[0.9,0.25]], [[0.9,0.25],[0.9,0.75]], [[0.9,0.75],[0.8,0.9]], [[0.8,0.9],[0.2,0.9]], [[0.2,0.9],[0.1,0.75]], [[0.1,0.75],[0.1,0.25]], [[0.1,0.25],[0.2,0.1]], [[0.55,0.65],[0.9,1.0]]],
        'R': [[[0.1,0.9],[0.1,0.1]], [[0.1,0.1],[0.8,0.1]], [[0.8,0.1],[0.9,0.25]], [[0.9,0.25],[0.9,0.4]], [[0.9,0.4],[0.8,0.5]], [[0.8,0.5],[0.1,0.5]], [[0.45,0.5],[0.9,0.9]]],
        'S': [[[0.9,0.15],[0.75,0.1]], [[0.75,0.1],[0.2,0.1]], [[0.2,0.1],[0.1,0.25]], [[0.1,0.25],[0.1,0.4]], [[0.1,0.4],[0.2,0.5]], [[0.2,0.5],[0.8,0.5]], [[0.8,0.5],[0.9,0.6]], [[0.9,0.6],[0.9,0.8]], [[0.9,0.8],[0.8,0.9]], [[0.8,0.9],[0.2,0.9]], [[0.2,0.9],[0.1,0.85]]],
        'T': [[[0.1,0.1],[0.9,0.1]], [[0.5,0.1],[0.5,0.9]]],
        'U': [[[0.1,0.1],[0.1,0.75]], [[0.1,0.75],[0.2,0.9]], [[0.2,0.9],[0.8,0.9]], [[0.8,0.9],[0.9,0.75]], [[0.9,0.75],[0.9,0.1]]],
        'V': [[[0.1,0.1],[0.5,0.9]], [[0.5,0.9],[0.9,0.1]]],
        'W': [[[0.1,0.1],[0.25,0.9]], [[0.25,0.9],[0.5,0.45]], [[0.5,0.45],[0.75,0.9]], [[0.75,0.9],[0.9,0.1]]],
        'X': [[[0.1,0.1],[0.9,0.9]], [[0.9,0.1],[0.1,0.9]]],
        'Y': [[[0.1,0.1],[0.5,0.5]], [[0.9,0.1],[0.5,0.5]], [[0.5,0.5],[0.5,0.9]]],
        'Z': [[[0.1,0.1],[0.9,0.1]], [[0.9,0.1],[0.1,0.9]], [[0.1,0.9],[0.9,0.9]]],
        '-': [[[0.2,0.5],[0.8,0.5]]],
        '_': [[[0.1,0.9],[0.9,0.9]]],
        ' ': [],
      };

      // Placed parts whose label didn't fit even at the smallest letter size;
      // the export dialog reports them ("2 parts too small to engrave").
      let unlabeledCount = 0, unwritableCount = 0;

      // The label is laid out on the part as drawn, exactly as the DXF preview
      // shows it, then moved onto the sheet with the part. So every copy has
      // its label in the same place and size as the preview, whatever the
      // nesting rotation; a label that would then read upside down is turned
      // 180° about its own centre (the text box is symmetric, so it still fits).
      // Null when it doesn't fit.
      function buildLabel(part) {
        const { sourcePolygon, sourceHoles = [], rotation = 0, tx = 0, ty = 0, labelLayer } = part;
        const partLayout = layoutPartLabel({
          mode: exportSettings.markText,
          count: exportSettings.markCount,
          height: exportSettings.markHeight,
          name: part.label,
          number: part.sourceIndex + 1,
          names: partNames,
          outerPolygon: sourcePolygon,
          holes: sourceHoles,
        });
        if (!partLayout) return null;
        const layerName = labelLayer.name;
        const place = point => transformPoint(point, rotation, tx, ty);
        const centre = place(partLayout.center);
        const start = place(partLayout.point(0, 0));
        const ahead = place(partLayout.point(1, 0));
        const dx = ahead.x - start.x;
        const dy = ahead.y - start.y;
        const upsideDown = dx < -1e-9 || (Math.abs(dx) <= 1e-9 && dy < 0);
        const layout = {
          ...partLayout,
          point(along, up) {
            const p = place(partLayout.point(along, up));
            return upsideDown ? { x: 2 * centre.x - p.x, y: 2 * centre.y - p.y } : p;
          },
        };

        const { chars, charH, charW } = layout;
        const entities = [];
        // Letters without an outline would look odd between outlined ones.
        const style = chars.every(ch => OUTLINE_FONT[ch]) ? exportSettings.markStyle : 'simple';
        // Glyph points are in a unit box (y down); the layout places the text
        // box, which may be turned to fit the part, on the sheet.
        const glyphPoint = (point, ox) => {
          const placed = layout.point(ox + point[0] * charW, (1 - point[1]) * charH);
          return { x: +placed.x.toFixed(4), y: +placed.y.toFixed(4), z: 0 };
        };

        const pushLoop = (loop, ox) => {
          if (!Array.isArray(loop) || loop.length < 2) return;
          for (let i = 0; i < loop.length; i++) {
            const a = loop[i];
            const b = loop[(i + 1) % loop.length];
            entities.push({
              type: 'LINE',
              layer: layerName,
              start: glyphPoint(a, ox),
              end: glyphPoint(b, ox),
            });
          }
        };

        chars.forEach((ch, idx) => {
          const ox = idx * charW * ENGRAVING_LAYOUT_DEFAULTS.charAdvance;
          const loops = style === 'stroked' ? OUTLINE_FONT[ch] : null;
          if (Array.isArray(loops) && loops.length) {
            loops.forEach(loop => pushLoop(loop, ox));
            return;
          }
          const strokes = STROKE_FONT[ch] || [];
          strokes.forEach(([a, b]) => {
            entities.push({
              type: 'LINE',
              layer: layerName,
              start: glyphPoint(a, ox),
              end: glyphPoint(b, ox),
            });
          });
        });

        return { entities, repeats: !!partLayout.repeats, shortened: !!partLayout.shortened };
      }

      // The labels of a sheet as records like its linework, and how it went.
      function labelSheet(parts) {
        const records = [], // parts by source index, but for the number of marks
          info = { marks: 0, unmarked: [], unwritable: [], repeats: [], shortened: [] };
        if (exportSettings.markText === 'off') return { records, info };
        parts.forEach((part, owner) => {
          const label = part.placedPolygon?.length && buildLabel(part);
          if (!label) {
            info.unmarked.push(part.sourceIndex);
            if (!labelTexts(exportSettings.markText, part.label, part.sourceIndex + 1, partNames, exportSettings.markCount).length) info.unwritable.push(part.sourceIndex);
            return;
          }
          info.marks++;
          if (label.repeats) info.repeats.push(part.sourceIndex);
          if (label.shortened) info.shortened.push(part.sourceIndex);
          for (const entity of label.entities) {
            records.push({ entity: { ...entity, svgColor: part.svgColor }, owner, engravingLayer: entity.layer, rotation: 0, tx: 0, ty: 0 });
          }
        });
        return { records, info };
      }

      function writeEntity(lines, entity, rotation, tx, ty, emitDebug, nextHandle, ownerHandle, onHandle) {
        if (!entity?.type) {
          if (emitDebug) emitDebug.skipped.push({ reason: 'missing-type', entity: entity || null });
          return false;
        }
        const layer = entity.layer || '0';
        const pushHeader = (typeName) => {
          lines.push('0', typeName);
          const handle = nextHandle ? nextHandle() : null;
          onHandle?.(handle);
          if (handle) lines.push('5', handle);
          if (ownerHandle) lines.push('330', ownerHandle);
          lines.push('100', 'AcDbEntity');
          lines.push('8', layer);
          return handle;
        };

        if (entity.type === 'LINE') {
          const startPoint = entity.start || (Array.isArray(entity.vertices) && entity.vertices.length >= 2 ? entity.vertices[0] : null);
          const endPoint = entity.end || (Array.isArray(entity.vertices) && entity.vertices.length >= 2 ? entity.vertices[entity.vertices.length - 1] : null);
          if (!startPoint || !endPoint) {
            if (emitDebug) {
              emitDebug.skipped.push({
                reason: 'missing-geometry',
                type: entity.type,
                layer,
                hasStart: !!entity.start,
                hasEnd: !!entity.end,
                hasCenter: !!entity.center,
                radius: entity.radius ?? null,
                vertexCount: Array.isArray(entity.vertices) ? entity.vertices.length : 0,
                fitPointCount: Array.isArray(entity.fitPoints) ? entity.fitPoints.length : 0,
                controlPointCount: Array.isArray(entity.controlPoints) ? entity.controlPoints.length : 0,
              });
            }
            return false;
          }
          const start = transformPoint(startPoint, rotation, tx, ty);
          const end = transformPoint(endPoint, rotation, tx, ty);
          pushHeader('LINE');
          writeColor(lines, entity);
          lines.push('100', 'AcDbLine');
          lines.push('10', `${start.x}`, '20', `${start.y}`, '30', `${start.z || 0}`);
          lines.push('11', `${end.x}`, '21', `${end.y}`, '31', `${end.z || 0}`);
          if (emitDebug) emitDebug.emitted.LINE = (emitDebug.emitted.LINE || 0) + 1;
          return true;
        }

        if (entity.type === 'POINT' && entity.point) {
          const point = transformPoint(entity.point, rotation, tx, ty);
          pushHeader('POINT');
          writeColor(lines, entity);
          lines.push('100', 'AcDbPoint');
          lines.push('10', `${point.x}`, '20', `${point.y}`, '30', `${point.z || 0}`);
          if (emitDebug) emitDebug.emitted.POINT = (emitDebug.emitted.POINT || 0) + 1;
          return true;
        }

        if (entity.type === 'CIRCLE' && entity.center && Number.isFinite(entity.radius)) {
          const center = transformPoint(entity.center, rotation, tx, ty);
          pushHeader('CIRCLE');
          writeColor(lines, entity);
          lines.push('100', 'AcDbCircle');
          lines.push('10', `${center.x}`, '20', `${center.y}`, '30', `${center.z || 0}`);
          lines.push('40', `${entity.radius}`);
          if (emitDebug) emitDebug.emitted.CIRCLE = (emitDebug.emitted.CIRCLE || 0) + 1;
          return true;
        }

        if (entity.type === 'ARC' && entity.center && Number.isFinite(entity.radius)) {
          const center = transformPoint(entity.center, rotation, tx, ty);
          const startDeg = normalizeDegrees((Number(entity.startAngle || 0) * DEG) + rotation);
          const endDeg = normalizeDegrees((Number(entity.endAngle || 0) * DEG) + rotation);
          pushHeader('ARC');
          writeColor(lines, entity);
          lines.push('100', 'AcDbCircle');
          lines.push('10', `${center.x}`, '20', `${center.y}`, '30', `${center.z || 0}`);
          lines.push('40', `${entity.radius}`);
          // ARC inherits from CIRCLE, so strict DXF readers expect the circle
          // data to appear before the AcDbArc subclass marker.
          lines.push('100', 'AcDbArc');
          lines.push('50', `${startDeg}`);
          lines.push('51', `${endDeg}`);
          if (emitDebug) emitDebug.emitted.ARC = (emitDebug.emitted.ARC || 0) + 1;
          return true;
        }

        if (entity.type === 'LWPOLYLINE' && Array.isArray(entity.vertices) && entity.vertices.length >= 2) {
          const closed = polylineClosed(entity);
          const normalizedVertices = normalizeClosedPolylineVertices(entity.vertices, closed);
          const verts = normalizedVertices.map(vertex => transformPoint({
            x: vertex.x,
            y: vertex.y,
            z: Number.isFinite(vertex.z) ? vertex.z : (Number.isFinite(entity.elevation) ? entity.elevation : 0),
          }, rotation, tx, ty));
          const uniformWidth = Number.isFinite(entity.width) ? entity.width : 0;
          const extrusion = {
            x: Number.isFinite(entity.extrusionDirectionX) ? entity.extrusionDirectionX : 0,
            y: Number.isFinite(entity.extrusionDirectionY) ? entity.extrusionDirectionY : 0,
            z: Number.isFinite(entity.extrusionDirectionZ) ? entity.extrusionDirectionZ : 1,
          };

          pushHeader('LWPOLYLINE');
          writeColor(lines, entity);
          lines.push('100', 'AcDbPolyline');
          lines.push('90', `${verts.length}`);
          lines.push('70', `${lwPolylineFlags(entity)}`);
          // Emit constant width explicitly, even when zero, because some DXF
          // readers treat closed bulged LWPOLYLINEs more reliably when group
          // code 43 is present exactly like many source files export it.
          lines.push('43', `${uniformWidth}`);
          if (Number.isFinite(entity.elevation) && entity.elevation !== 0) lines.push('38', `${entity.elevation}`);
          if (Number.isFinite(entity.depth) && entity.depth !== 0) lines.push('39', `${entity.depth}`);
          if (extrusion.x !== 0 || extrusion.y !== 0 || extrusion.z !== 1) {
            lines.push('210', `${extrusion.x}`, '220', `${extrusion.y}`, '230', `${extrusion.z}`);
          }
          verts.forEach((point, index) => {
            const source = normalizedVertices[index] || {};
            lines.push('10', `${point.x}`, '20', `${point.y}`);
            if (uniformWidth === 0) {
              if (Number.isFinite(source.startWidth) && source.startWidth !== 0) lines.push('40', `${source.startWidth}`);
              if (Number.isFinite(source.endWidth) && source.endWidth !== 0) lines.push('41', `${source.endWidth}`);
            }
            if (Number.isFinite(source.bulge) && source.bulge !== 0) lines.push('42', `${source.bulge}`);
          });
          if (emitDebug) emitDebug.emitted.LWPOLYLINE = (emitDebug.emitted.LWPOLYLINE || 0) + 1;
          return true;
        }

        if (entity.type === 'POLYLINE' && Array.isArray(entity.vertices) && entity.vertices.length >= 2) {
          const closed = polylineClosed(entity);
          const normalizedVertices = normalizeClosedPolylineVertices(entity.vertices, closed);
          const extrusion = entity.extrusionDirection || {};
          const polylineHandle = pushHeader('POLYLINE');
          writeColor(lines, entity);
          lines.push('66', '1');
          lines.push('100', entity.is3dPolyline ? 'AcDb3dPolyline' : 'AcDb2dPolyline');
          lines.push('10', '0', '20', '0', '30', `${Number.isFinite(entity.elevation) ? entity.elevation : 0}`);
          if (Number.isFinite(entity.thickness) && entity.thickness !== 0) lines.push('39', `${entity.thickness}`);
          lines.push('70', `${polylineFlags(entity)}`);
          if (extrusion.x || extrusion.y || Number.isFinite(extrusion.z)) {
            lines.push(
              '210', `${Number(extrusion.x || 0)}`,
              '220', `${Number(extrusion.y || 0)}`,
              '230', `${Number.isFinite(extrusion.z) ? Number(extrusion.z) : 1}`
            );
          }

          normalizedVertices.forEach(vertex => {
            const point = transformPoint(vertex, rotation, tx, ty);
            lines.push('0', 'VERTEX');
            if (nextHandle) lines.push('5', nextHandle());
            if (ownerHandle) lines.push('330', ownerHandle);
            lines.push('100', 'AcDbEntity');
            lines.push('8', layer);
            lines.push('100', 'AcDbVertex');
            lines.push('100', entity.is3dPolyline ? 'AcDb3dPolylineVertex' : 'AcDb2dVertex');
            lines.push('10', `${point.x}`, '20', `${point.y}`, '30', `${point.z || 0}`);
            const flags = polylineVertexFlags(vertex);
            if (flags) lines.push('70', `${flags}`);
            if (Number.isFinite(vertex.startWidth) && vertex.startWidth !== 0) lines.push('40', `${vertex.startWidth}`);
            if (Number.isFinite(vertex.endWidth) && vertex.endWidth !== 0) lines.push('41', `${vertex.endWidth}`);
            if (Number.isFinite(vertex.bulge) && vertex.bulge !== 0) lines.push('42', `${vertex.bulge}`);
            if (Number.isFinite(vertex.faceA)) lines.push('71', `${vertex.faceA}`);
            if (Number.isFinite(vertex.faceB)) lines.push('72', `${vertex.faceB}`);
            if (Number.isFinite(vertex.faceC)) lines.push('73', `${vertex.faceC}`);
            if (Number.isFinite(vertex.faceD)) lines.push('74', `${vertex.faceD}`);
          });

          lines.push('0', 'SEQEND');
          if (nextHandle) lines.push('5', nextHandle());
          if (polylineHandle) lines.push('330', polylineHandle);
          lines.push('100', 'AcDbEntity');
          lines.push('8', layer);
          if (emitDebug) emitDebug.emitted.POLYLINE = (emitDebug.emitted.POLYLINE || 0) + 1;
          return true;
        }

        if (entity.type === 'ELLIPSE' && entity.center && entity.majorAxisEndPoint) {
          const center = transformPoint(entity.center, rotation, tx, ty);
          const major = rotateVector(entity.majorAxisEndPoint, rotation);
          pushHeader('ELLIPSE');
          writeColor(lines, entity);
          lines.push('100', 'AcDbEllipse');
          lines.push('10', `${center.x}`, '20', `${center.y}`, '30', `${center.z || 0}`);
          lines.push('11', `${major.x}`, '21', `${major.y}`, '31', `${major.z || 0}`);
          lines.push('40', `${entity.axisRatio || 1}`);
          const start = entity.startParameter ?? entity.startAngle;
          const end = entity.endParameter ?? entity.endAngle;
          if (Number.isFinite(start)) lines.push('41', `${start}`);
          if (Number.isFinite(end)) lines.push('42', `${end}`);
          if (emitDebug) emitDebug.emitted.ELLIPSE = (emitDebug.emitted.ELLIPSE || 0) + 1;
          return true;
        }

        if (entity.type === 'SPLINE' && (entity.controlPoints?.length || entity.fitPoints?.length)) {
          const controlPoints = (entity.controlPoints || []).map(point => transformPoint(point, rotation, tx, ty));
          const fitPoints = (entity.fitPoints || []).map(point => transformPoint(point, rotation, tx, ty));
          const knotValues = Array.isArray(entity.knotValues)
            ? entity.knotValues
            : (Array.isArray(entity.knots) ? entity.knots : []);
          const splineFlags =
            (entity.closed ? 1 : 0) |
            (entity.periodic ? 2 : 0) |
            (entity.rational ? 4 : 0) |
            (entity.planar ? 8 : 0) |
            (entity.linear ? 16 : 0);
          pushHeader('SPLINE');
          writeColor(lines, entity);
          lines.push('100', 'AcDbSpline');
          lines.push('70', `${splineFlags}`);
          lines.push('71', `${entity.degreeOfSplineCurve || 3}`);
          lines.push('72', `${knotValues.length}`);
          lines.push('73', `${controlPoints.length}`);
          lines.push('74', `${fitPoints.length}`);
          knotValues.forEach(knot => lines.push('40', `${knot}`));
          controlPoints.forEach(point => {
            lines.push('10', `${point.x}`, '20', `${point.y}`, '30', `${point.z || 0}`);
          });
          fitPoints.forEach(point => {
            lines.push('11', `${point.x}`, '21', `${point.y}`, '31', `${point.z || 0}`);
          });
          if (entity.startTangent) {
            const tangent = rotateVector(entity.startTangent, rotation);
            lines.push('12', `${tangent.x}`, '22', `${tangent.y}`, '32', `${tangent.z || 0}`);
          }
          if (entity.endTangent) {
            const tangent = rotateVector(entity.endTangent, rotation);
            lines.push('13', `${tangent.x}`, '23', `${tangent.y}`, '33', `${tangent.z || 0}`);
          }
          if (entity.normalVector) {
            lines.push(
              '210', `${Number(entity.normalVector.x || 0)}`,
              '220', `${Number(entity.normalVector.y || 0)}`,
              '230', `${Number.isFinite(entity.normalVector.z) ? Number(entity.normalVector.z) : 1}`
            );
          }
          if (emitDebug) emitDebug.emitted.SPLINE = (emitDebug.emitted.SPLINE || 0) + 1;
          return true;
        }

        if (emitDebug) {
          emitDebug.skipped.push({
            reason: 'missing-geometry',
            type: entity.type,
            layer,
            hasStart: !!entity.start,
            hasEnd: !!entity.end,
            hasCenter: !!entity.center,
            radius: entity.radius ?? null,
            vertexCount: Array.isArray(entity.vertices) ? entity.vertices.length : 0,
            fitPointCount: Array.isArray(entity.fitPoints) ? entity.fitPoints.length : 0,
            controlPointCount: Array.isArray(entity.controlPoints) ? entity.controlPoints.length : 0,
          });
        }
        return false;
      }

      function isRenderableExportEntity(entity) {
        return ['LINE', 'CIRCLE', 'ARC', 'LWPOLYLINE', 'POLYLINE', 'ELLIPSE', 'SPLINE'].includes(entity?.type);
      }

      // Computes a bounding box over all transformed geometry in the sheet.
      // A supplied outer frame keeps the DXF at its physical sheet dimensions
      // instead of collapsing to the occupied nesting geometry.
      function computeSheetBbox(sheetEntities, sheetFrame = null) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const expand = (x, y) => {
          if (!Number.isFinite(x) || !Number.isFinite(y)) return;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        };
        const expandR = (x, y, r) => { expand(x - r, y - r); expand(x + r, y + r); };
        sheetEntities.forEach(({ entity, rotation, tx, ty }) => {
          if (!entity) return;
          if (entity.type === 'LINE') {
            const s = transformPoint(entity.start || {}, rotation, tx, ty);
            const e = transformPoint(entity.end || {}, rotation, tx, ty);
            expand(s.x, s.y); expand(e.x, e.y);
          } else if (entity.type === 'CIRCLE') {
            const c = transformPoint(entity.center || {}, rotation, tx, ty);
            expandR(c.x, c.y, Number(entity.radius) || 0);
          } else if (entity.type === 'ARC') {
            // Use a conservative circle envelope — good enough for EXTMIN/EXTMAX.
            const c = transformPoint(entity.center || {}, rotation, tx, ty);
            expandR(c.x, c.y, Number(entity.radius) || 0);
          } else if (entity.type === 'LWPOLYLINE' || entity.type === 'POLYLINE') {
            (entity.vertices || []).forEach(v => {
              const p = transformPoint(v, rotation, tx, ty);
              expand(p.x, p.y);
            });
          } else if (entity.type === 'ELLIPSE' && entity.center) {
            const c = transformPoint(entity.center, rotation, tx, ty);
            const major = entity.majorAxisEndPoint;
            const r = major ? Math.hypot(Number(major.x) || 0, Number(major.y) || 0) : 0;
            expandR(c.x, c.y, r);
          } else if (entity.type === 'SPLINE') {
            [...(entity.controlPoints || []), ...(entity.fitPoints || [])].forEach(pt => {
              const p = transformPoint(pt, rotation, tx, ty);
              expand(p.x, p.y);
            });
          }
        });
        if (sheetFrame) {
          expand(sheetFrame.minX, sheetFrame.minY);
          expand(sheetFrame.maxX, sheetFrame.maxY);
        }
        return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
      }

      function buildDXF(
        sheetEntities,
        layerDefs,
        emitDebug,
        sheetFrame = null,
        includeSheetOutline = false,
        svgColorsByHandle = null,
      ) {
        const lines = [];
        const L = s => lines.push(s);
        let handleSeed = 0x100;
        const nextHandle = () => (handleSeed++).toString(16).toUpperCase();
        const beginTable = (name, count) => {
          const handle = nextHandle();
          L('0'); L('TABLE');
          L('2'); L(name);
          L('5'); L(handle);
          L('330'); L('0');
          L('100'); L('AcDbSymbolTable');
          L('70'); L(String(count));
          return handle;
        };
        const sheetBoundaryEntities = includeSheetOutline
          ? buildSheetBoundaryEntities(sheetFrame)
          : [];

        // Compute drawing extents up front so the HEADER can reference them.
        // Many viewers (and all cutting-machine software) require $EXTMIN/$EXTMAX
        // to know the drawing boundaries before reading entity data.
        const bbox = computeSheetBbox(sheetEntities, sheetFrame);
        const bMinX = bbox ? +bbox.minX.toFixed(4) : 0;
        const bMinY = bbox ? +bbox.minY.toFixed(4) : 0;
        const bMaxX = bbox ? +bbox.maxX.toFixed(4) : 0;
        const bMaxY = bbox ? +bbox.maxY.toFixed(4) : 0;

        L('0'); L('SECTION');
        L('2'); L('HEADER');
        L('9'); L('$ACADVER');
        L('1'); L('AC1015');
        L('9'); L('$INSUNITS');
        L('70'); L('4');
        L('9'); L('$MEASUREMENT');
        L('70'); L('1');
        L('9'); L('$HANDSEED');
        L('5');
        const handSeedValueIndex = lines.length;
        L('0');
        L('9'); L('$INSBASE');
        L('10'); L('0.0');
        L('20'); L('0.0');
        L('30'); L('0.0');
        L('9'); L('$EXTMIN');
        L('10'); L(`${bMinX}`);
        L('20'); L(`${bMinY}`);
        L('30'); L('0.0');
        L('9'); L('$EXTMAX');
        L('10'); L(`${bMaxX}`);
        L('20'); L(`${bMaxY}`);
        L('30'); L('0.0');
        L('9'); L('$LIMMIN');
        L('10'); L('0.0');
        L('20'); L('0.0');
        L('9'); L('$LIMMAX');
        L('10'); L(`${Math.ceil(bMaxX)}`);
        L('20'); L(`${Math.ceil(bMaxY)}`);
        L('9'); L('$CLAYER');
        L('8'); L('0');
        L('9'); L('$LTSCALE');
        L('40'); L('1.0');
        L('9'); L('$TEXTSTYLE');
        L('7'); L('STANDARD');
        L('0'); L('ENDSEC');

        L('0'); L('SECTION');
        L('2'); L('TABLES');

        beginTable('VPORT', 0);
        L('0'); L('ENDTAB');

        const ltypeTableHandle = beginTable('LTYPE', 3);
        L('0'); L('LTYPE');
        L('5'); L(nextHandle());
        L('330'); L(ltypeTableHandle);
        L('100'); L('AcDbSymbolTableRecord');
        L('100'); L('AcDbLinetypeTableRecord');
        L('2'); L('BYBLOCK');
        L('70'); L('0');
        L('3'); L('');
        L('72'); L('65');
        L('73'); L('0');
        L('40'); L('0.0');
        L('0'); L('LTYPE');
        L('5'); L(nextHandle());
        L('330'); L(ltypeTableHandle);
        L('100'); L('AcDbSymbolTableRecord');
        L('100'); L('AcDbLinetypeTableRecord');
        L('2'); L('BYLAYER');
        L('70'); L('0');
        L('3'); L('');
        L('72'); L('65');
        L('73'); L('0');
        L('40'); L('0.0');
        L('0'); L('LTYPE');
        L('5'); L(nextHandle());
        L('330'); L(ltypeTableHandle);
        L('100'); L('AcDbSymbolTableRecord');
        L('100'); L('AcDbLinetypeTableRecord');
        L('2'); L('CONTINUOUS');
        L('70'); L('0');
        L('3'); L('Solid line');
        L('72'); L('65');
        L('73'); L('0');
        L('40'); L('0.0');
        L('0'); L('ENDTAB');

        const styleTableHandle = beginTable('STYLE', 1);
        L('0'); L('STYLE');
        L('5'); L(nextHandle());
        L('330'); L(styleTableHandle);
        L('100'); L('AcDbSymbolTableRecord');
        L('100'); L('AcDbTextStyleTableRecord');
        L('2'); L('STANDARD');
        L('70'); L('0');
        L('40'); L('0.0');
        L('41'); L('1.0');
        L('50'); L('0.0');
        L('71'); L('0');
        L('42'); L('1.0');
        L('3'); L('');
        // Group code 4 (BigFont filename) intentionally omitted — an empty value
        // produces a blank line in the output that many DXF parsers reject.
        L('0'); L('ENDTAB');

        beginTable('VIEW', 0);
        L('0'); L('ENDTAB');

        beginTable('UCS', 0);
        L('0'); L('ENDTAB');

        const appidTableHandle = beginTable('APPID', 1);
        L('0'); L('APPID');
        L('5'); L(nextHandle());
        L('330'); L(appidTableHandle);
        L('100'); L('AcDbSymbolTableRecord');
        L('100'); L('AcDbRegAppTableRecord');
        L('2'); L('ACAD');
        L('70'); L('0');
        L('0'); L('ENDTAB');

        beginTable('DIMSTYLE', 0);
        L('0'); L('ENDTAB');

        const blockTableHandle = beginTable('BLOCK_RECORD', 2);
        const modelSpaceHandle = nextHandle();
        L('0'); L('BLOCK_RECORD');
        L('5'); L(modelSpaceHandle);
        L('330'); L(blockTableHandle);
        L('100'); L('AcDbSymbolTableRecord');
        L('100'); L('AcDbBlockTableRecord');
        L('2'); L('*MODEL_SPACE');
        const paperSpaceHandle = nextHandle();
        L('0'); L('BLOCK_RECORD');
        L('5'); L(paperSpaceHandle);
        L('330'); L(blockTableHandle);
        L('100'); L('AcDbSymbolTableRecord');
        L('100'); L('AcDbBlockTableRecord');
        L('2'); L('*PAPER_SPACE');
        L('0'); L('ENDTAB');

        const layerTableHandle = beginTable('LAYER', layerDefs.length);
        layerDefs.forEach(layer => {
          L('0'); L('LAYER');
          L('5'); L(nextHandle());
          L('330'); L(layerTableHandle);
          L('100'); L('AcDbSymbolTableRecord');
          L('100'); L('AcDbLayerTableRecord');
          L('2'); L(layer.name);
          L('70'); L('0');
          L('62'); L(String(layer.aci ?? approxAciFromHex(layer.color)));
          L('6'); L('CONTINUOUS');
        });
        L('0'); L('ENDTAB');

        L('0'); L('ENDSEC');

        L('0'); L('SECTION');
        L('2'); L('BLOCKS');
        L('0'); L('BLOCK');
        L('5'); L(nextHandle());
        L('330'); L(modelSpaceHandle);
        L('100'); L('AcDbEntity');
        L('8'); L('0');
        L('100'); L('AcDbBlockBegin');
        L('2'); L('*MODEL_SPACE');
        L('70'); L('0');
        L('10'); L('0');
        L('20'); L('0');
        L('30'); L('0');
        L('3'); L('*MODEL_SPACE');
        L('1'); L('');
        L('0'); L('ENDBLK');
        L('5'); L(nextHandle());
        L('330'); L(modelSpaceHandle);
        L('100'); L('AcDbEntity');
        L('8'); L('0');
        L('100'); L('AcDbBlockEnd');
        L('0'); L('BLOCK');
        L('5'); L(nextHandle());
        L('330'); L(paperSpaceHandle);
        L('100'); L('AcDbEntity');
        L('8'); L('0');
        L('100'); L('AcDbBlockBegin');
        L('2'); L('*PAPER_SPACE');
        L('70'); L('0');
        L('10'); L('0');
        L('20'); L('0');
        L('30'); L('0');
        L('3'); L('*PAPER_SPACE');
        L('1'); L('');
        L('0'); L('ENDBLK');
        L('5'); L(nextHandle());
        L('330'); L(paperSpaceHandle);
        L('100'); L('AcDbEntity');
        L('8'); L('0');
        L('100'); L('AcDbBlockEnd');
        L('0'); L('ENDSEC');

        L('0'); L('SECTION');
        L('2'); L('ENTITIES');

        // Generated handles stay unique across parts, even when two input
        // drawings use the same layer name for different colors.
        function emit(entity, color, rotation = 0, tx = 0, ty = 0) {
          writeEntity(lines, entity, rotation, tx, ty, emitDebug, nextHandle, modelSpaceHandle,
            svgColorsByHandle && (handle => svgColorsByHandle.set(handle, color)));
        }
        sheetBoundaryEntities.forEach(entity => emit(entity, SHEET_BOUNDARY_LAYER.color));
        sheetEntities.forEach(({ entity, rotation, tx, ty }) => {
          emit(entity, entity.svgColor, rotation, tx, ty);
        });
        L('0'); L('ENDSEC');

        const namedObjHandle = nextHandle();
        const groupDictHandle = nextHandle();
        L('0'); L('SECTION');
        L('2'); L('OBJECTS');
        L('0'); L('DICTIONARY');
        L('5'); L(namedObjHandle);
        L('330'); L('0');
        L('100'); L('AcDbDictionary');
        L('281'); L('1');
        L('3'); L('ACAD_GROUP');
        L('350'); L(groupDictHandle);
        L('0'); L('DICTIONARY');
        L('5'); L(groupDictHandle);
        L('330'); L(namedObjHandle);
        L('100'); L('AcDbDictionary');
        L('281'); L('1');
        L('0'); L('ENDSEC');

        L('0'); L('EOF');

        // HANDSEED is the next unused handle, including vertices and dictionaries.
        lines[handSeedValueIndex] = handleSeed.toString(16).toUpperCase();
        return lines.join('\n');
      }

      let fileCount = 0;
      let skippedLeads = 0, skippedTabs = 0;
      // NCE files are written once every sheet has its presets: all or none.
      const nceFiles = [], leftOut = new Set();
      // The lines to cut run half a kerf beside those of the drawing, unless
      // the machine's own program moves them. Copies of a part share the work.
      const moved = new Map();
      let narrowCount = 0, uncorrectedCount = 0;
      function correctKerf(exportItem, entities, place, layerPlan) {
        const cuts = new Set(entities.filter(entity => {
          const record = layerPlan.assign({ ...place, entity });
          return isCutRecord(record) && (record.layers || !place.engravingNames.includes(entity.layer || '0'));
        }));
        const key = entities.map((entity, i) => `${entity.line ?? i}${cuts.has(entity) ? '+' : '-'}`).join();
        const known = moved.get(exportItem)?.get(key);
        const result = known || moveLines(entities, exportItem.part_polygon, exportItem.kerf.width, entity => cuts.has(entity));
        if (!known) moved.set(exportItem, new Map(moved.get(exportItem)).set(key, result));
        if (cuts.size) {
          narrowCount += result.narrow;
          if (!result.outline) uncorrectedCount++;
        }
        return { outline: result.outline, entities: entities.flatMap((entity, i) => linesToCut({ ...entity, kerf: result.entities[i].kerf })) };
      }
      const lengths = estimateOnly ? Array(strips.length).fill(null) : null;
      const pierces = estimateOnly ? Array(strips.length).fill(null) : null;
      const runs = estimateOnly ? Array(strips.length).fill(null) : null; // per layer, see cam/layers.js
      let view = null;
      const sharedLengths = estimateOnly && sharedEdgesOnly ? Array(strips.length).fill(null) : null;
      const sharedSegments = sharedLengths && Array(strips.length).fill(null);
      const sharedNear = sharedLengths && Array(strips.length).fill(null);

      for (let exportIndex = 0; exportIndex < strips.length; exportIndex++) {
        const strip = strips[exportIndex];
        if (!strip.json_path || !fs.existsSync(strip.json_path)) continue;
        const asNce = exportFormat === 'nce' && !camPreview && !layerView && !sharedEdgesOnly;
        // How NcEditor stores lead-ins and micro-joints is not known. As plain
        // lines they would run at the cutting speed, so they are left out.
        let { cam } = strip;
        if (asNce && cam) {
          if (cam.leadType !== 'none' && cam.leadLength > 0) leftOut.add('leads');
          if (cam.tabCount > 0) leftOut.add('tabs');
          cam = { ...cam, leadType: 'none', tabCount: 0 };
        }

        let stripData;
        try {
          stripData = JSON.parse(fs.readFileSync(strip.json_path, 'utf-8'));
        } catch (e) {
          continue;
        }

        const placementEditor = require('../../shared/placement-editor');
        const originalPlacements = placementEditor.readPlacements(stripData);
        const editorItems = Object.fromEntries(Object.entries(globalItemsById).map(([id, item]) =>
          [id, { ...item, export: exportItems[id] }]));
        const editFrame = { width: Number(strip.sheet_width), height: Number(strip.strip_height),
          stockMargin: stripData.stock_margin,
          stock: stripData.stock_shape,
          margin: Math.max(0, Number(strip.sheet_margin ?? exportSettings.sheetMargin) || 0) };
        const editSpacing = Math.max(0, Number(exportSettings.partSpacing) || 0);
        let placedItems, parts;
        if (strip.manual_edits !== undefined && strip.manual_edits_version === placementEditor.EDIT_VERSION) {
          const model = placementEditor.editableLayout(originalPlacements, editorItems, strip.manual_edits, strip.manual_edits_version);
          placedItems = placementEditor.validateEdits(model.original, model.edits, model.items, editFrame, editSpacing);
          parts = placedItems.map(placement => ({ placement, item: model.items[placement.item_id] }));
        } else {
          if (strip.manual_edits !== undefined && strip.manual_edits_version !== undefined && strip.manual_edits_version !== 1) {
            throw new Error('Unsupported placement edit version.');
          }
          placedItems = strip.manual_edits === undefined ? originalPlacements
            : placementEditor.validateEdits(originalPlacements, strip.manual_edits, editorItems, editFrame, editSpacing);
          parts = expandPlacements(placedItems, globalItemsById, exportItems);
        }
        let sheetEntities = [];
        const engravings = [];
        const debugRows = [];
        const emitDebug = { emitted: {}, skipped: [] };
        const sheetWidth = Number(strip.sheet_width);
        const sheetHeight = Number(strip.strip_height);
        const sheetMargin = Math.max(0, Number(strip.sheet_margin ?? exportSettings.sheetMargin) || 0);
        const sheetFrame = Number.isFinite(sheetWidth) && sheetWidth > 0 &&
          Number.isFinite(sheetHeight) && sheetHeight > 0
          ? {
              minX: 0,
              minY: 0,
              maxX: sheetWidth,
              maxY: sheetHeight,
              margin: sheetMargin + (Number(stripData.stock_margin) || 0),
              stock: stripData.stock_shape,
            }
          : null;

        const asSvg = exportFormat === 'svg';
        const layerPlan = createLayerPlan(strip.layers, cam?.lineLayers, transformPoint);
        parts.forEach(({ placement, item }, owner) => {
          const exportItem = item.export;
          if (!item?.shape?.data) return;
          const rotation = Number(placement.transformation?.rotation) || 0;
          const rawTx = Number(placement.transformation?.translation?.[0]) || 0;
          const rawTy = Number(placement.transformation?.translation?.[1]) || 0;
          const tx = rawTx + sheetMargin;
          const ty = rawTy + sheetMargin;
          const sourcePolygon = partOutline(exportItem, item);
          const transformed = applyTransform(sourcePolygon, rotation, tx, ty);
          if (editFrame.stock && !placementEditor.onStock(transformed, editFrame.stock)) {
            throw new Error('Placement outside DXF stock material');
          }
          const open = points => (points[0] && points[points.length - 1] &&
            Math.abs(points[0][0] - points[points.length - 1][0]) < 0.01 &&
            Math.abs(points[0][1] - points[points.length - 1][1]) < 0.01
            ? points.slice(0, -1) : points);
          // Where the outline is cut: that of the part, or half a kerf outside.
          const byKenzap = exportItem?.kerf?.by === 'kenzap';
          let pts = open(byKenzap ? applyTransform(exportItem.polygon, rotation, tx, ty) : transformed);
          // The part as drawn, for its label (see buildLabel).
          const closesOnItself = sourcePolygon.length > 3
            && Math.abs(sourcePolygon[0][0] - sourcePolygon[sourcePolygon.length - 1][0]) < 0.01
            && Math.abs(sourcePolygon[0][1] - sourcePolygon[sourcePolygon.length - 1][1]) < 0.01;
          const engravingNames = engravingLayerNames(exportItem?.layers, exportSettings.engravingLayer, strip.layers);
          const engravingLayer = engravingNames[0] || null;
          // The machine's layer for marks takes the labels, whatever they are
          // drawn on here.
          const labelLayer = (!layerPlan.marks && getEngravingLayer(item)) || MARK_LAYER;
          engravings.push({
            copyKey: exportItem?.source_file_id != null && exportItem.source_shape_id != null
              ? JSON.stringify([exportItem.source_file_id, exportItem.source_shape_id])
              : item.id ?? placement.item_id,
            sourceIndex: strip.manual_edits && strip.manual_edits_version === placementEditor.EDIT_VERSION
              ? strip.manual_edits[owner].sourceIndex : owner,
            rotation,
            tx,
            ty,
            sourcePolygon: closesOnItself ? sourcePolygon.slice(0, -1) : sourcePolygon,
            sourceHoles: Array.isArray(item.export?.holes) ? item.export.holes : [],
            placedPolygon: pts,
            labelLayer,
            svgColor: labelLayer === MARK_LAYER ? MARK_LAYER.color : asSvg && sourceColor({}, labelLayer),
            label: labelForItem(item),
          });
          let rawEntities = (item.export?.entities || []).filter(isRenderableExportEntity);
          if (asSvg) {
            const layers = new Map((exportItem?.layers || []).map(layer => [layer.name, layer]));
            rawEntities = rawEntities.map(entity => ({
              ...entity, svgColor: sourceColor(entity, layers.get(entity.layer || '0')),
            }));
          }
          let edgeMetadata = { owner, outerContour: pts, engravingLayer, engravingNames };
          const drawn = rawEntities.length > 0;
          rawEntities = layerPlan.tag(rawEntities, exportItem?.entities, engravings.at(-1), { ...edgeMetadata, rotation, tx, ty }, exportItem?.layers);
          if (drawn && byKenzap) {
            const corrected = correctKerf(exportItem, rawEntities, { ...edgeMetadata, rotation, tx, ty }, layerPlan);
            rawEntities = corrected.entities;
            edgeMetadata.kerfWidth = exportItem.kerf.width;
            // An outline that can't be followed is cut as it is drawn.
            if (!corrected.outline) {
              pts = open(transformed);
              engravings.at(-1).placedPolygon = pts;
              edgeMetadata = { ...edgeMetadata, outerContour: pts, kerfWidth: 0 };
            }
          }
          const entities = asNce || exportSettings.joinConnectedLinework || cam?.bridgeGroup || (cam?.leadType !== 'none' && cam?.leadLength > 0)
            ? joinConnectedLineworkEntities(rawEntities)
            : rawEntities;
          let usedFallback = false;
          if (drawn) {
            entities.forEach(entity => {
              sheetEntities.push(layerPlan.assign({
                ...edgeMetadata,
                entity,
                rotation,
                tx,
                ty,
              }));
            });
          } else {
            usedFallback = true;
            const outline = {
              type: 'LWPOLYLINE',
              layer: '0',
              svgColor: asSvg ? sourceColor({}, exportItem?.layers?.find(layer => layer.name === '0')) : undefined,
              closed: true,
              vertices: pts.map(([x, y]) => ({ x, y, z: 0 })),
            };
            const place = { ...edgeMetadata, rotation: 0, tx: 0, ty: 0 };
            for (const entity of layerPlan.tag([outline], null, engravings.at(-1), place)) {
              sheetEntities.push(layerPlan.assign({ ...place, entity }));
            }
          }

          if (sharedLengths) return;
          debugRows.push({
            item_id: placement.item_id,
            has_global_item: !!globalItemsById[placement.item_id],
            has_export_item: !!exportItem,
            source_name: exportItem?.source_name || item?.dxf || null,
            export_layer_count: Array.isArray(exportItem?.layers) ? exportItem.layers.length : 0,
            export_entity_count: Array.isArray(exportItem?.entities) ? exportItem.entities.length : 0,
            joined_linework_enabled: !!exportSettings.joinConnectedLinework,
            joined_entity_count: entities.length,
            renderable_entity_count: entities.length,
            polygon_point_count: Array.isArray(sourcePolygon) ? sourcePolygon.length : 0,
            used_fallback_polygon: usedFallback,
            engraving_layer: engravingLayer,
            label: labelForItem(item),
            rotation,
            raw_translation: [rawTx, rawTy],
            translation_offset: [sheetMargin, sheetMargin],
            translation: [tx, ty],
          });
        });

        const complete = parts.every(({ item }) => item?.shape?.data) && (parts.length || Number(strip.item_count) === 0);
        if (layerView && complete && sheetFrame) {
          const all = layerPlan.allRecords();
          const drawnAs = [];
          const svg = dxfToSvg(buildDXF(all, collectLayerDefs(parts), { emitted: {}, skipped: [] }, sheetFrame, false),
            sheetFrame, null, index => { drawnAs.push(all[index]); });
          view = { svg, lines: layerPlan.lines(drawnAs) };
        }
        let removedSharedLengthMm = 0, sharedOwners = new Map();
        // The machine's program needs the whole outline of each part to move it.
        const byMachine = parts.some(({ item }) => item.export?.kerf?.by === 'software');
        if (byMachine && sharedLengths) {
          if (complete) [sharedLengths[exportIndex], sharedSegments[exportIndex], sharedNear[exportIndex]] = [0, [], []];
          continue;
        }
        if (!byMachine && (sharedLengths || exportSettings.removeSharedEdges)) {
          const cleanup = removeDuplicateSharedEdges(sheetEntities, {
            transformPoint, signature: sharedSignature, measureOnly: !!sharedLengths,
          });
          // Measure potential savings even if the user's actual export keeps duplicates.
          if (sharedLengths) {
            if (complete) {
              sharedLengths[exportIndex] = cleanup.removedLengthMm;
              const flat = ([a, b]) => [a.x, a.y, b.x, b.y];
              sharedSegments[exportIndex] = cleanup.segments.map(flat);
              sharedNear[exportIndex] = cleanup.near.map(({ segment, gap }) => ({ segment: flat(segment), gap }));
            }
            continue;
          }
          sheetEntities = cleanup.records;
          sharedOwners = cleanup.sharedOwners;
          removedSharedLengthMm = cleanup.removedLengthMm;
          if (exportSettings.joinConnectedLinework && cleanup.affectedOwners.size) {
            const byOwner = new Map();
            for (const record of sheetEntities) {
              if (!byOwner.has(record.owner)) byOwner.set(record.owner, []);
              byOwner.get(record.owner).push(record);
            }
            sheetEntities = [...byOwner.values()].flatMap(records => cleanup.affectedOwners.has(records[0].owner)
              ? joinConnectedLineworkEntities(records.map(r => r.entity)).map(entity => ({ ...records.find(r => r.entity.line === entity.line), entity }))
              : records);
          }
        }
        const preview = estimateOnly && camPreview;
        if ((preview || cam || (asNce && !estimateOnly)) && (!complete || !sheetFrame)) throw new Error('Incomplete CAM geometry');
        // Without CAM settings a file still gets the safe cutting order. An
        // estimate does not depend on it.
        const planned = cam || preview || (!estimateOnly && complete && sheetFrame);
        // An estimate needs the labels only for the time of the layer they are on.
        const labels = labelSheet(!estimateOnly || preview || layerPlan.marks ? engravings : []);
        unwritableCount += labels.info.unwritable.length;
        unlabeledCount += labels.info.unmarked.length - labels.info.unwritable.length;
        const plan = planned && planSheet(sheetEntities, engravings, sheetFrame, cam || {}, transformPoint, labels.records);
        if (plan) {
          sheetEntities = plan.records;
          skippedLeads += plan.info.requestedLeads - plan.info.leads.length;
          skippedTabs += plan.info.requestedTabs - plan.info.tabs.length;
        } else {
          sheetEntities.push(...labels.records);
        }
        sheetEntities = layerPlan.expand(sheetEntities);
        if (estimateOnly && !preview) {
          if (complete) {
            runs[exportIndex] = layerPlan.runs(sheetEntities);
            lengths[exportIndex] = sheetCutLength(sheetEntities);
            pierces[exportIndex] = sheetPierceCount(sheetEntities);
          }
          continue;
        }
        if (asNce) {
          const paths = sheetPaths(sheetEntities, { layers: strip.layers, presets: strip.nce, material: strip.material,
            partOrder: plan.info.order.map(part => part.owner), transformPoint });
          nceFiles.push([path.join(outputDir, `${exportSheetFileBase(strip, exportIndex)}.nce`), writeJob(strip.nce.template, paths)]);
          continue;
        }
        const includeSheetOutline = !!exportSettings.includeSheetOutline && !!sheetFrame;
        let layerDefs = includeSheetOutline
          ? ensureLayerDef(collectLayerDefs(parts), SHEET_BOUNDARY_LAYER)
          : collectLayerDefs(parts);
        const labelLayers = layerPlan.marks || !labels.records.length ? [] : engravings.map(part => part.labelLayer);
        for (const layer of [...plan?.layers || [], ...labelLayers, ...layerPlan.defs(sheetEntities)]) layerDefs = ensureLayerDef(layerDefs, layer);
        const svgColorsByHandle = asSvg ? new Map() : null;
        const dxf = buildDXF(
          sheetEntities,
          layerDefs,
          emitDebug,
          sheetFrame,
          includeSheetOutline,
          svgColorsByHandle,
        );
        if (preview) {
          if (emitDebug.skipped.length) throw new Error('Unsupported entities in CAM preview');
          const { info } = plan;
          const spots = labelSpots(engravings);
          const order = info.order.map(part => ({ ...part, spot: spots[part.owner] }));
          // What each element of the drawing is: the file holds the sheet
          // outline, then the linework and labels in cutting order.
          // `cuts` lists per part the elements that free it, a neighbour's
          // included when that one cuts an edge for both.
          const layerColors = new Map((strip.layers || []).map(layer => [layer.id, layer.color]));
          const colors = [], kinds = [], drawnBy = engravings.map(() => []), first = includeSheetOutline ? 1 : 0;
          const svg = dxfToSvg(dxf, sheetFrame, svgColorsByHandle, index => {
            const record = sheetEntities[index - first];
            const kind = index < first ? 'outline' : record && isCutRecord(record) ? 'cut' : 'mark';
            if (kind === 'cut') drawnBy[record.owner]?.push(kinds.length);
            colors.push(layerColors.get(record?.layerId) || null);
            kinds.push(kind);
          });
          const joinedWith = owner => info.bridged?.find(members => members.includes(owner)) || [owner];
          const cuts = engravings.map(({ sourceIndex }, owner) => ({ sourceIndex,
            elements: [...joinedWith(owner), ...sharedOwners.get(owner) || []].flatMap(id => drawnBy[id] || []) }));
          return { success: true, plan: { ...info, ...labels.info, kerf: parts.find(({ item }) => item.export?.kerf?.by === 'kenzap')?.item.export.kerf.width || 0, narrowCount, uncorrectedCount, order, length: sheetCutLength(sheetEntities), svg, kinds, colors, cuts } };
        }
        const fileBase = exportSheetFileBase(strip, exportIndex);
        const outPath = path.join(outputDir, `${fileBase}.${asSvg ? 'svg' : 'dxf'}`);
        const debugPath = path.join(outputDir, `${fileBase}.debug.json`);
        // The sheet frame keeps SVG coordinates aligned with the sheet origin.
        const bbox = asSvg && (sheetFrame || computeSheetBbox(sheetEntities) || { minX: 0, minY: 0, maxX: 0, maxY: 0 });
        overwriteTextFile(outPath, asSvg ? dxfToSvg(dxf, bbox, svgColorsByHandle) : dxf);
        if (exportSettings.exportDebug) {
          overwriteTextFile(debugPath, JSON.stringify({
            strip_index: strip.index,
            strip_json_path: strip.json_path,
            input_path: inputPath || null,
            sheet_width_mode: strip.sheet_width_mode || null,
            sheet_width: strip.sheet_width ?? null,
            strip_width: strip.strip_width ?? null,
            strip_height: strip.strip_height ?? null,
            sheet_frame: sheetFrame,
            sheet_boundary_layer: includeSheetOutline ? SHEET_BOUNDARY_LAYER.name : null,
            export_item_key_count: Object.keys(exportItems || {}).length,
            placed_item_count: placedItems.length,
            sheet_entity_count: sheetEntities.length,
            removed_shared_edge_length_mm: removedSharedLengthMm,
            engraving_count: engravings.length,
            emitted_entity_counts: emitDebug.emitted,
            skipped_entity_count: emitDebug.skipped.length,
            skipped_entity_samples: emitDebug.skipped.slice(0, 40),
            layer_defs: layerDefs,
            rows: debugRows,
          }, null, 2));
        } else {
          removeFileIfExists(debugPath);
        }
        fileCount++;
      }

      for (const [target, bytes] of nceFiles) overwriteTextFile(target, bytes);
      fileCount += nceFiles.length;
      if (sharedLengths) return { success: true, sharedLengths, sharedSegments, sharedNear };
      return estimateOnly ? { success: true, lengths, pierces, runs, view }
        : { success: true, fileCount, outputDir, unlabeledCount, unwritableCount, skippedLeads, skippedTabs, narrowCount, uncorrectedCount, leftOut: [...leftOut] };
    } catch (err) {
      return { success: false, error: err.message, errorCode: err.code, errorDetails: err.details };
    }
}

module.exports = {
  registerExportDxfIpc,
  processSheets,
};
