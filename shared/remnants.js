'use strict';

// Remnants: what is left of a sheet after cutting, kept in a library
// (main/ipc/remnants.js) to nest on later. A remnant is the whole sheet
// rectangle in the frame it was cut in (exports use the same origin, so it
// goes back on the laser in the same corner) plus the voids where parts
// were cut out: their outer rings, holes included, since a part's holes
// fall out with it. A remnant imported from a DXF has an outline instead of
// the full rectangle (its bounding box), and its holes as voids.
(function defineRemnants(globalScope) {
  const MAX_VOIDS = 2000;
  const MAX_POINTS = 200000;
  const round = value => Math.round(value * 100) / 100;

  function ringArea(ring) {
    let area = 0;
    ring.forEach(([x1, y1], i) => {
      const [x2, y2] = ring[(i + 1) % ring.length];
      area += x1 * y2 - x2 * y1;
    });
    return Math.abs(area) / 2;
  }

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

  // Outer rings of the parts cut from a sheet; a part nested in another's
  // hole already lies in that void, so it is dropped.
  function voidsOf(outlines) {
    const rings = (outlines || []).map(ring => (ring || []).map(([x, y]) => [round(Number(x)), round(Number(y))])
      .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))).filter(ring => ring.length >= 3);
    const boxes = rings.map(bounds);
    return rings.filter((ring, i) => !rings.some((other, j) => j !== i && ringArea(other) > ringArea(ring)
      && boxes[j].minX <= boxes[i].minX && boxes[j].minY <= boxes[i].minY
      && boxes[j].maxX >= boxes[i].maxX && boxes[j].maxY >= boxes[i].maxY && inside(ring[0], other)));
  }

  function createRemnant({ name, material = '', width, height, outline = null, outlines = [], source = 'manual', now = Date.now() }) {
    return validRemnant({
      id: `r${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`,
      name, material, width, height, outline, voids: voidsOf(outlines), source, createdAt: now,
    });
  }

  // A remnant drawn in a DXF: the largest contour is the material, its holes
  // the voids. Drawings left of or below the origin are moved onto it;
  // otherwise the drawing's origin is the laser's.
  function remnantFromContour({ name, material, outline, holes = [] }) {
    const box = bounds(outline || []);
    if (!Number.isFinite(box.minX)) return null;
    const dx = Math.min(0, box.minX);
    const dy = Math.min(0, box.minY);
    const move = ring => ring.map(([x, y]) => [x - dx, y - dy]);
    return createRemnant({
      name, material, width: box.maxX - dx, height: box.maxY - dy,
      outline: move(outline), outlines: holes.map(move), source: 'dxf',
    });
  }

  // Remnants are read back from disk: keep only well-formed fields.
  function validRemnant(remnant) {
    if (!remnant || typeof remnant !== 'object') return null;
    const width = Number(remnant.width);
    const height = Number(remnant.height);
    if (!(width > 0 && width <= 1e5 && height > 0 && height <= 1e5)) return null;
    const id = String(remnant.id || '').replace(/[^\w-]/g, '').slice(0, 40);
    if (!id) return null;
    let points = 0;
    const ringOf = ring => (Array.isArray(ring) ? ring : []).map(point => [Number(point?.[0]), Number(point?.[1])])
      .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
    const outline = ringOf(remnant.outline).slice(0, MAX_POINTS);
    const voids = (Array.isArray(remnant.voids) ? remnant.voids : []).slice(0, MAX_VOIDS)
      .map(ringOf)
      .filter(ring => ring.length >= 3 && (points += ring.length) <= MAX_POINTS);
    return {
      id,
      name: String(remnant.name || '').trim().slice(0, 80) || `${round(width)} × ${round(height)}`,
      material: String(remnant.material || '').slice(0, 60),
      width,
      height,
      ...(outline.length >= 3 ? { outline } : {}),
      voids,
      source: ['job', 'dxf'].includes(remnant.source) ? remnant.source : 'manual',
      use: remnant.use === true,
      createdAt: Number.isFinite(Number(remnant.createdAt)) ? Number(remnant.createdAt) : 0,
    };
  }

  // Material left, in mm², and as a share of the sheet.
  function freeArea(remnant) {
    const total = remnant.outline ? ringArea(remnant.outline) : remnant.width * remnant.height;
    const used = remnant.voids.reduce((sum, ring) => sum + ringArea(ring), 0);
    const free = Math.max(0, total - used);
    return { free, share: total > 0 ? free / total : 0 };
  }

  // A small picture: the material, with the voids cut out (y up, as cut).
  function thumbnailSvg(remnant, size = 96) {
    const { width: w, height: h } = remnant;
    const ring = points => `M${points.map(([x, y]) => `${round(x)},${round(h - y)}`).join(' L')} Z`;
    return `<svg class="remnant-thumb" viewBox="${-w * 0.03} ${-h * 0.03} ${w * 1.06} ${h * 1.06}" width="${size}" height="${size}" aria-hidden="true">`
      + `<path d="${remnant.outline ? ring(remnant.outline) : `M0,0 H${w} V${h} H0 Z`} ${remnant.voids.map(ring).join(' ')}" fill-rule="evenodd"`
      + ' fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1" vector-effect="non-scaling-stroke"/></svg>';
  }

  const api = { createRemnant, remnantFromContour, validRemnant, voidsOf, freeArea, thumbnailSvg, ringArea, inside };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  globalScope.NestRemnants = api;
})(typeof window !== 'undefined' ? window : globalThis);
