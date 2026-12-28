'use strict';

// Sheet stock: sheets the user has on hand (an offcut, a sheet left from
// another job, a smaller size bought in), added by size or from a DXF
// outline, each with a quantity. They are saved between jobs
// (main/ipc/sheet-stock.js) and filled before the automatic sheet in every
// nest of the same material (main/utils/stock-fill.js).
//
// A stock sheet: { id, kind: 'size' | 'dxf', name, material, materialId?, width, height,
// outline, voids, quantity, createdAt }. width runs along X (the sheet's
// length, as sheet.width does for the automatic sheet), height along Y.
// outline is null for a rectangle; a DXF sheet keeps its outer ring and
// voids (holes and anything already cut), all in mm with the bounding box
// at the origin.
(function defineSheetStock(root) {
  const MAX_SHEETS = 500;
  const MAX_QUANTITY = 999;
  const MAX_RING_POINTS = 1000;
  const MAX_VOIDS = 500;
  const round = value => Math.round(value * 100) / 100;

  function signedArea(ring) {
    let area = 0;
    ring.forEach(([x1, y1], i) => {
      const [x2, y2] = ring[(i + 1) % ring.length];
      area += x1 * y2 - x2 * y1;
    });
    return area / 2;
  }
  const ringArea = ring => Math.abs(signedArea(ring));

  function inside([x, y], ring) {
    let hit = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  }

  const bounds = ring => ring.reduce((b, [x, y]) => ({
    minX: Math.min(b.minX, x), minY: Math.min(b.minY, y), maxX: Math.max(b.maxX, x), maxY: Math.max(b.maxY, y),
  }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });

  function cleanRing(ring) {
    if (!Array.isArray(ring)) return null;
    if (ring.some(p => !Number.isFinite(p?.[0]) || !Number.isFinite(p?.[1]))) return null;
    const points = ring.map(([x, y]) => [round(x), round(y)]);
    // Drop repeats, including a closing point equal to the first.
    const unique = points.filter((p, i) => {
      const prev = points[(i + points.length - 1) % points.length];
      return i === 0 ? !(points.length > 1 && prev[0] === p[0] && prev[1] === p[1]) : !(prev[0] === p[0] && prev[1] === p[1]);
    });
    return unique.length >= 3 && unique.length <= MAX_RING_POINTS && ringArea(unique) > 1e-6 ? unique : null;
  }

  // Never turn a missing or unsupported cutout into usable material.
  function cleanVoids(rings = []) {
    if (!Array.isArray(rings) || rings.length > MAX_VOIDS) return null;
    const cleaned = rings.map(cleanRing);
    return cleaned.every(Boolean) ? cleaned : null;
  }

  const normalizeMaterial = value => String(value ?? '').trim().slice(0, 80);
  const sameMaterial = (a, b) => normalizeMaterial(a).toLowerCase() === normalizeMaterial(b).toLowerCase();

  function clampQuantity(value) {
    const n = Math.trunc(Number(value));
    return Number.isFinite(n) ? Math.min(MAX_QUANTITY, Math.max(1, n)) : 1;
  }

  // A stored or received sheet, checked; null when it can't be used.
  function validSheet(sheet) {
    if (!sheet || typeof sheet !== 'object') return null;
    const kind = sheet.kind === 'dxf' ? 'dxf' : 'size';
    const id = String(sheet.id || '').replace(/[^\w-]/g, '').slice(0, 40);
    if (!id) return null;
    // The entry in Settings → Materials the sheet was given, if any.
    const materialId = String(sheet.materialId || '').replace(/[^\w-]/g, '').slice(0, 100);
    const base = {
      id,
      kind,
      name: String(sheet.name ?? '').trim().slice(0, 80),
      material: normalizeMaterial(sheet.material),
      ...(materialId ? { materialId } : {}),
      quantity: clampQuantity(sheet.quantity),
      createdAt: Number.isFinite(Number(sheet.createdAt)) ? Number(sheet.createdAt) : 0,
    };
    if (kind === 'size') {
      const width = round(Number(sheet.width));
      const height = round(Number(sheet.height));
      if (!(width > 0 && height > 0 && width < 1e6 && height < 1e6)) return null;
      return { ...base, width, height, outline: null, voids: [] };
    }
    const outline = cleanRing(sheet.outline);
    const voids = cleanVoids(sheet.voids);
    if (!outline || ringArea(outline) <= 1 || !voids) return null;
    const box = bounds(outline);
    return { ...base, width: round(box.maxX), height: round(box.maxY), outline, voids };
  }

  let counter = 0;
  function newId(now = Date.now()) {
    counter = (counter + 1) % 1296;
    return `s${now.toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  }

  function sheetBySize({ width, height, quantity = 1, material = '', materialId, now = Date.now() }) {
    return validSheet({ id: newId(now), kind: 'size', width, height, quantity, material, materialId, createdAt: now });
  }

  // From a drawing's contours (largest first is not required): the largest
  // is the sheet, its holes and every other contour inside it are voids
  // (material already gone). The drawing is moved so its box starts at 0, 0.
  function sheetFromContours({ name = '', contours = [], quantity = 1, material = '', now = Date.now() }) {
    if (!Array.isArray(contours) || !contours.length) return null;
    const rings = contours.map(c => ({ outline: cleanRing(c?.outline), holes: cleanVoids(c?.holes) }));
    if (rings.some(c => !c.outline || !c.holes)) return null;
    rings.sort((a, b) => ringArea(b.outline) - ringArea(a.outline));
    const [main, ...rest] = rings;
    const voids = [...main.holes, ...rest.map(contour => contour.outline).filter(ring => inside(ring[0], main.outline))];
    const box = bounds(main.outline);
    const shift = ring => ring.map(([x, y]) => [x - box.minX, y - box.minY]);
    return validSheet({
      id: newId(now), kind: 'dxf', name, quantity, material, createdAt: now,
      outline: shift(main.outline), voids: voids.map(shift),
    });
  }

  // The sheets a nest in this material uses, in list order.
  function sheetsFor(list, material) {
    return (Array.isArray(list) ? list : []).filter(sheet => sameMaterial(sheet.material, material));
  }

  function normalizeList(list) {
    const seen = new Set();
    return (Array.isArray(list) ? list : []).map(validSheet)
      .filter(sheet => sheet && !seen.has(sheet.id) && seen.add(sheet.id))
      .slice(0, MAX_SHEETS);
  }

  // After an export: used = { id: copies cut }. A sheet whose quantity runs
  // out leaves the list.
  function consume(list, used) {
    return normalizeList(list).map(sheet => {
      const cut = Math.max(0, Math.trunc(Number(used?.[sheet.id]) || 0));
      return cut ? { ...sheet, quantity: sheet.quantity - cut } : sheet;
    }).filter(sheet => sheet.quantity > 0);
  }

  // Free area share of a DXF sheet: its outline less its voids.
  function materialArea(sheet) {
    if (!sheet) return 0;
    if (!sheet.outline) return sheet.width * sheet.height;
    return Math.max(0, ringArea(sheet.outline) - sheet.voids.reduce((sum, ring) => sum + ringArea(ring), 0));
  }

  // A small SVG of the sheet: outline filled, voids cut out.
  function thumbnailSvg(sheet, size = 40) {
    if (!sheet) return '';
    const w = sheet.width, h = sheet.height;
    const pad = Math.max(w, h) * 0.04;
    const path = ring => `M${ring.map(([x, y]) => `${round(x)},${round(h - y)}`).join('L')}Z`;
    const outer = sheet.outline ? path(sheet.outline) : `M0,0L${w},0L${w},${h}L0,${h}Z`;
    const d = [outer, ...(sheet.voids || []).map(path)].join('');
    const stroke = round(Math.max(w, h) / 40);
    return `<svg width="${size}" height="${size}" viewBox="${round(-pad)} ${round(-pad)} ${round(w + 2 * pad)} ${round(h + 2 * pad)}" `
      + `preserveAspectRatio="xMidYMid meet" aria-hidden="true"><path d="${d}" fill="currentColor" fill-opacity="0.18" `
      + `fill-rule="evenodd" stroke="currentColor" stroke-width="${stroke}" stroke-linejoin="round"/></svg>`;
  }

  const api = {
    MAX_QUANTITY, MAX_RING_POINTS, MAX_VOIDS, validSheet, sheetBySize, sheetFromContours, sheetsFor, normalizeList,
    consume, sameMaterial, normalizeMaterial, materialArea, thumbnailSvg, ringArea, inside, bounds,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.NestSheetStock = api;
})(typeof window !== 'undefined' ? window : globalThis);
