'use strict';

const { getLineEndpoints, splineToPoints, ellipseGeometry } = require('../../renderer/utils/dxf-geometry');
const turn = 2 * Math.PI;

function pathLength(points, closed, useBulges = false) {
  let length = 0;
  for (let i = 0; i < points.length - (closed ? 0 : 1); i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    const bulge = useBulges && Math.abs(a.bulge || 0);
    length += bulge ? chord * Math.atan(bulge) * (bulge + 1 / bulge) : chord;
  }
  return length;
}

function entityLength(entity) {
  switch (entity.type) {
    case 'LINE': {
      const ends = getLineEndpoints(entity);
      return ends ? pathLength([ends.start, ends.end], false) : 0;
    }
    case 'CIRCLE': return entity.center ? turn * Math.abs(entity.radius) : 0;
    case 'ARC': {
      const sweep = (((entity.endAngle || 0) - (entity.startAngle || 0)) % turn + turn) % turn;
      return entity.center ? sweep * Math.abs(entity.radius) : 0;
    }
    case 'POLYLINE':
    case 'LWPOLYLINE':
      return pathLength(entity.vertices || [], entity.closed || entity.shape || entity.is3dPolygonMeshClosed, true);
    case 'ELLIPSE': {
      if (!entity.center || !entity.majorAxisEndPoint) return 0;
      const { rx: major, ry: minor, startParam: start, span: sweep } = ellipseGeometry(entity);
      const steps = Math.max(8, Math.ceil(128 * sweep / turn));
      const step = sweep / steps;
      let sum = 0;
      for (let i = 0; i < steps; i++) {
        const t = start + (i + 0.5) * step;
        sum += Math.hypot(major * Math.sin(t), minor * Math.cos(t));
      }
      return sum * step;
    }
    case 'SPLINE':
      return pathLength(splineToPoints({ ...entity, knotValues: entity.knotValues || entity.knots }), entity.closed);
    default: return 0;
  }
}

// The generated sheet outline is added only after estimating and cleaning parts.
// A source drawing may have its own cut layer called SHEET_BOUNDARY.
const isCutRecord = ({ entity, engravingLayer }) => (entity.layer || '0') !== engravingLayer;

function sheetCutLength(records) {
  let length = 0;
  for (const record of records) {
    if (isCutRecord(record)) length += entityLength(record.entity);
  }
  return Number.isFinite(length) ? length : null;
}

// Start and end of an open entity, or null for one that closes on itself
// (a circle, closed polyline, full ellipse or closed spline is one cut).
function openEndpoints(entity) {
  switch (entity.type) {
    case 'LINE': {
      const ends = getLineEndpoints(entity);
      return ends ? [ends.start, ends.end] : null;
    }
    case 'ARC': {
      if (!entity.center) return null;
      const at = angle => ({ x: entity.center.x + entity.radius * Math.cos(angle), y: entity.center.y + entity.radius * Math.sin(angle) });
      return [at(entity.startAngle || 0), at(entity.endAngle || 0)];
    }
    case 'POLYLINE':
    case 'LWPOLYLINE': {
      const vertices = entity.vertices || [];
      if (entity.closed || entity.shape || entity.is3dPolygonMeshClosed || vertices.length < 2) return null;
      return [vertices[0], vertices[vertices.length - 1]];
    }
    case 'ELLIPSE': {
      if (!entity.center || !entity.majorAxisEndPoint) return null;
      const { full, start, end } = ellipseGeometry(entity);
      return full ? null : [start, end];
    }
    case 'SPLINE': {
      if (entity.closed) return null;
      const points = splineToPoints({ ...entity, knotValues: entity.knotValues || entity.knots });
      return points.length >= 2 ? [points[0], points[points.length - 1]] : null;
    }
    default: return null;
  }
}

// Number of separate cuts (pierces) on a sheet. Open entities that meet end
// to end form one continuous chain, as joined or shared-edge linework is cut
// in one pass; a chain that ends on a corner of a closed contour continues
// that cut (shared-edge cleanup leaves one part closed and its neighbour open
// against it). Closed contours that merely touch stay separate cuts.
// Engraving and the sheet outline are not cut.
function sheetPierceCount(records) {
  // Source vertices are local to a copy. Only world-space endpoints can join.
  const keyOf = (point, record) => {
    const angle = (record.rotation || 0) * Math.PI / 180;
    const x = point.x * Math.cos(angle) - point.y * Math.sin(angle) + (record.tx || 0);
    const y = point.x * Math.sin(angle) + point.y * Math.cos(angle) + (record.ty || 0);
    return `${Math.round(x * 100)},${Math.round(y * 100)}`;
  };
  const parent = new Map();
  const add = key => { if (!parent.has(key)) parent.set(key, key); return key; };
  const find = key => {
    let root = key;
    while (parent.get(root) !== root) root = parent.get(root);
    while (parent.get(key) !== root) { const next = parent.get(key); parent.set(key, root); key = next; }
    return root;
  };
  const union = (a, b) => parent.set(find(a), find(b));

  const cuts = [];
  const closed = [];
  for (const record of records) {
    if (!isCutRecord(record)) continue;
    const ends = openEndpoints(record.entity);
    if (ends) {
      const [a, b] = ends.map(point => add(keyOf(point, record)));
      union(a, b);
      cuts.push(a);
    } else if (entityLength(record.entity) > 0) {
      const id = add(`closed:${closed.length}`);
      closed.push({ id, record });
      cuts.push(id);
    }
  }
  // Attach closed polylines to open chains that end on one of their corners.
  for (const { id, record } of closed) {
    for (const vertex of record.entity.vertices || []) {
      const key = keyOf(vertex, record);
      if (parent.has(key)) union(id, key);
    }
  }
  return new Set(cuts.map(find)).size;
}

module.exports = { openEndpoints, isCutRecord, sheetCutLength, sheetPierceCount };
