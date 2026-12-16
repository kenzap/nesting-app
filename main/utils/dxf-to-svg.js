'use strict';

const DxfParser = require('dxf-parser');
const geometry = require('../../renderer/utils/dxf-geometry');
const { f, entityToSVGStr } = require('../../renderer/utils/dxf-svg');

// LightBurn's default palette: layer 01 blue, 02 red, 03 green.
const LASER_COLORS = { engrave: '#0000FF', cut: '#FF0000', sheet: '#00FF00' };
const KIND_ORDER = ['engrave', 'cut', 'sheet'];

// DXF color 7 is "white on dark, black on light"; on an SVG page it must be black.
const hex = color => Number.isInteger(color) && color !== 0xFFFFFF
  ? `#${color.toString(16).padStart(6, '0')}` : '#000000';

// Polylines keep their bulges as true arcs; the joined cut paths are polylines.
function polylinePath(entity, ox, maxY) {
  const vertices = entity.vertices || [];
  if (vertices.length < 2) return '';
  const closed = geometry.isPolylineClosed(entity);
  const x = p => f(p.x - ox), y = p => f(maxY - p.y);
  let d = `M${x(vertices[0])},${y(vertices[0])}`;
  const count = closed ? vertices.length : vertices.length - 1;
  for (let i = 0; i < count; i++) {
    const a = vertices[i], b = vertices[(i + 1) % vertices.length], bulge = Number(a.bulge) || 0;
    if (!bulge) { d += ` L${x(b)},${y(b)}`; continue; }
    const theta = 4 * Math.atan(Math.abs(bulge));
    const r = Math.hypot(b.x - a.x, b.y - a.y) / (2 * Math.sin(theta / 2));
    // Positive bulge sweeps CCW in Y-up DXF, which is sweep-flag 0 after the Y flip.
    d += ` A${f(r)},${f(r)},0,${theta > Math.PI ? 1 : 0},${bulge > 0 ? 0 : 1},${x(b)},${y(b)}`;
  }
  return closed ? `${d} Z` : d;
}

// Where the laser enters and leaves each path, in DXF coordinates.
function pathEnds(entity, box) {
  const point = p => p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
  let start = null, end = null;
  if (entity.type === 'LINE') [start, end] = [point(entity.vertices?.[0] || entity.start), point(entity.vertices?.[1] || entity.end)];
  else if (entity.type === 'ARC') {
    const at = angle => ({ x: entity.center.x + entity.radius * Math.cos(angle), y: entity.center.y + entity.radius * Math.sin(angle) });
    [start, end] = [at(entity.startAngle || 0), at(entity.endAngle || 0)];
  } else if (entity.type === 'CIRCLE') start = end = { x: entity.center.x + entity.radius, y: entity.center.y };
  else if (entity.vertices?.length) {
    start = point(entity.vertices[0]);
    end = geometry.isPolylineClosed(entity) ? start : point(entity.vertices[entity.vertices.length - 1]);
  } else {
    const points = entity.fitPoints?.length ? entity.fitPoints : entity.controlPoints || [];
    [start, end] = [point(points[0]), point(points[points.length - 1])];
  }
  const fallback = { x: box.minX, y: box.minY };
  return { start: start || fallback, end: end || start || fallback };
}

const boxArea = b => (b.maxX - b.minX) * (b.maxY - b.minY);
const inside = (inner, outer) => inner.minX >= outer.minX - 1e-6 && inner.maxX <= outer.maxX + 1e-6
  && inner.minY >= outer.minY - 1e-6 && inner.maxY <= outer.maxY + 1e-6 && boxArea(inner) < boxArea(outer);

// Engraving first, then cuts, then the sheet outline. Within a kind a path
// waits until everything inside it is done (holes and nested parts before the
// contour that frees them), and the nearest ready path is taken next.
// ponytail: bounding-box containment and greedy nearest neighbour, O(n²) per sheet;
// exact polygon containment / 2-opt if real jobs show bad orderings.
function orderForLaser(paths, cursor) {
  const ordered = [];
  for (const kind of KIND_ORDER) {
    const group = paths.filter(p => p.kind === kind);
    group.forEach(p => { p.waiting = 0; p.containers = []; });
    for (const outer of group) for (const inner of group) {
      if (inner !== outer && inside(inner.box, outer.box)) { outer.waiting++; inner.containers.push(outer); }
    }
    const remaining = new Set(group);
    while (remaining.size) {
      let best = null, bestDistance = Infinity;
      for (const p of remaining) {
        if (p.waiting) continue;
        const distance = Math.hypot(p.start.x - cursor.x, p.start.y - cursor.y);
        if (distance < bestDistance) { best = p; bestDistance = distance; }
      }
      remaining.delete(best);
      best.containers.forEach(outer => outer.waiting--);
      ordered.push(best);
      cursor = best.end;
    }
  }
  return ordered;
}

// style: 'laser' (cut red, engrave blue, optimized order) or 'layers' (source colors, file order).
// startCorner names the sheet corner the laser path starts from.
function dxfToSvg(dxfText, bbox, { style = 'laser', startCorner = 'top-left', engravingLayers = [], sheetLayer = null } = {}) {
  const parsed = new DxfParser().parseSync(dxfText);
  const layers = parsed.tables?.layer?.layers || {};
  const engraving = new Set(engravingLayers);
  const width = Math.max(0, bbox.maxX - bbox.minX), height = Math.max(0, bbox.maxY - bbox.minY);
  let paths = (parsed.entities || []).map(entity => {
    const box = geometry.entityBBox(entity);
    if (!box) return null;
    const kind = entity.layer === sheetLayer ? 'sheet' : engraving.has(entity.layer) ? 'engrave' : 'cut';
    return { entity, box, kind, ...pathEnds(entity, box) };
  }).filter(Boolean);
  if (style === 'laser') {
    paths = orderForLaser(paths, {
      x: startCorner.endsWith('right') ? bbox.maxX : bbox.minX,
      y: startCorner.startsWith('bottom') ? bbox.minY : bbox.maxY,
    });
  }
  const body = paths.map(({ entity, kind }) => {
    const color = style === 'laser' ? LASER_COLORS[kind] : hex(entity.color ?? layers[entity.layer]?.color);
    const stroke = 'stroke-width="0.1"';
    if (entity.type === 'LWPOLYLINE' || entity.type === 'POLYLINE') {
      const d = polylinePath(entity, bbox.minX, bbox.maxY);
      return d ? `<path d="${d}" stroke="${color}" ${stroke} fill="none" stroke-linecap="round" stroke-linejoin="round"/>` : '';
    }
    return entityToSVGStr(entity, bbox.minX, bbox.maxY, color, stroke);
  }).filter(Boolean).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">
${body}
</svg>
`;
}

module.exports = { dxfToSvg, polylinePath, orderForLaser };
