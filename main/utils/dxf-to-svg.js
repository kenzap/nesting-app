'use strict';

const DxfParser = require('dxf-parser');
const geometry = require('../../renderer/utils/dxf-geometry');
const { f, entityToSVGStr } = require('../../renderer/utils/dxf-svg');

// LightBurn's default palette: layer 01 blue, 02 red, 03 green.
const LASER_COLORS = { engrave: '#0000FF', cut: '#FF0000', sheet: '#00FF00' };
const KIND_ORDER = ['engrave', 'cut', 'sheet'];

// Only literal RGB values may enter SVG attributes.
function hex(color) {
  if (Number.isInteger(color) && color >= 0 && color <= 0xFFFFFF) {
    return '#' + color.toString(16).padStart(6, '0');
  }
  return typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color : undefined;
}

// Preserve the RGB value before the DXF writer approximates it with an ACI.
// For an explicit ACI, let dxf-parser resolve its full palette on readback.
function sourceColor(entity, layer) {
  const override = hex(entity.trueColor) ?? hex(entity.color);
  if (override) return override;
  const aci = entity.colorNumber ?? entity.colorIndex ?? entity.aci;
  if (aci && aci !== 256) return undefined;
  if (layer?.sourceColor != null) return hex(layer.sourceColor);
  return hex(layer?.trueColor) ?? hex(layer?.color);
}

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

// style: 'laser' (cut red, engrave blue, optimized order) or 'layers' (source
// colors, file order). startCorner names the sheet corner the laser path starts from.
function dxfToSvg(dxfText, bbox, { style = 'layers', startCorner = 'top-left', engravingLayers = [], sheetLayer = null, colorsByHandle } = {}) {
  const parsed = new DxfParser().parseSync(dxfText);
  const layers = parsed.tables?.layer?.layers || {};
  const engraving = new Set(engravingLayers);
  const width = Math.max(0, bbox.maxX - bbox.minX), height = Math.max(0, bbox.maxY - bbox.minY);
  let paths = (parsed.entities || []).map(entity => {
    const kind = entity.layer === sheetLayer ? 'sheet' : engraving.has(entity.layer) ? 'engrave' : 'cut';
    if (style !== 'laser') return { entity, kind };
    const box = geometry.entityBBox(entity);
    return box && { entity, box, kind, ...pathEnds(entity, box) };
  }).filter(Boolean);
  if (style === 'laser') {
    paths = orderForLaser(paths, {
      x: startCorner.endsWith('right') ? bbox.maxX : bbox.minX,
      y: startCorner.startsWith('bottom') ? bbox.minY : bbox.maxY,
    });
  }
  const body = paths.map(({ entity, kind }) => {
    let color = LASER_COLORS[kind];
    if (style !== 'laser') {
      const original = colorsByHandle?.get(entity.handle);
      const indexed = entity.color == null ? layers[entity.layer] : entity;
      // Only the adaptive foreground (ACI 7) changes on a white page. Explicit white stays white.
      color = hex(original) ?? (indexed?.colorIndex === 7 ? '#000000' : hex(indexed?.color) ?? '#000000');
    }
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

// Laser SVG from laser-paths.js output (kerf-compensated, tabbed, ordered):
// straight segments only, in the given order.
function svgFromPaths(paths, bbox) {
  const width = Math.max(0, bbox.maxX - bbox.minX), height = Math.max(0, bbox.maxY - bbox.minY);
  const body = paths.map(({ kind, points, closed }) => {
    const d = points.map(([x, y], i) => `${i ? 'L' : 'M'}${f(x - bbox.minX)},${f(bbox.maxY - y)}`).join(' ') + (closed ? ' Z' : '');
    return `<path d="${d}" stroke="${LASER_COLORS[kind]}" stroke-width="0.1" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">
${body}
</svg>
`;
}

module.exports = { dxfToSvg, svgFromPaths, polylinePath, orderForLaser, sourceColor };
