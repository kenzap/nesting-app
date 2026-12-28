'use strict';

const DxfParser = require('dxf-parser');
const geometry = require('../../renderer/utils/dxf-geometry');
const { f, entityToSVGStr } = require('../../renderer/utils/dxf-svg');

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
  if (layer?.aci === 7 && layer.trueColor == null) return '#000000';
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

// onDrawn(index) reports the DXF entity behind each SVG element, in order.
function dxfToSvg(dxfText, bbox, colorsByHandle, onDrawn) {
  const parsed = new DxfParser().parseSync(dxfText);
  const layers = parsed.tables?.layer?.layers || {};
  const drawn = (index, markup) => { if (markup) onDrawn?.(index); return markup; };
  const width = Math.max(0, bbox.maxX - bbox.minX), height = Math.max(0, bbox.maxY - bbox.minY);
  const body = (parsed.entities || []).map((entity, index) => {
    const original = colorsByHandle?.get(entity.handle);
    const indexed = entity.color == null ? layers[entity.layer] : entity;
    // Only the adaptive foreground (ACI 7) changes on a white page. Explicit white stays white.
    const color = hex(original) ?? (indexed?.colorIndex === 7 ? '#000000' : hex(indexed?.color) ?? '#000000');
    const stroke = 'stroke-width="0.1"';
    if (entity.type === 'LWPOLYLINE' || entity.type === 'POLYLINE') {
      const d = polylinePath(entity, bbox.minX, bbox.maxY);
      return drawn(index, d ? `<path d="${d}" stroke="${color}" ${stroke} fill="none" stroke-linecap="round" stroke-linejoin="round"/>` : '');
    }
    return drawn(index, entityToSVGStr(entity, bbox.minX, bbox.maxY, color, stroke));
  }).filter(Boolean).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">
${body}
</svg>
`;
}

module.exports = { dxfToSvg, polylinePath, sourceColor };
