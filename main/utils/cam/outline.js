'use strict';

const G = require('../../../renderer/utils/dxf-geometry');
const { recordEdges } = require('../dxf-shared-edges');
const { openEndpoints } = require('../cut-length');

// Classify the original paths before adding lead-ins or splitting a tab.
// Curves have no straight intervals: use their perimeter endpoints.
function isOuter(record, transformPoint) {
  const edges = recordEdges(record, transformPoint);
  if (edges?.some(e => e.outer)) return true;
  const { entity, rotation, tx, ty, outerContour } = record;
  if (entity.type === 'CIRCLE') {
    const c = transformPoint(entity.center, rotation, tx, ty);
    // The solver circumscribes the circle, so compare tangent distances.
    return outerContour.every(([x, y], i) => {
      const [u, v] = outerContour[(i + 1) % outerContour.length];
      const len = Math.hypot(u - x, v - y);
      return !len || Math.abs(Math.abs((u - x) * (y - c.y) - (v - y) * (x - c.x)) / len - entity.radius) < 0.01;
    });
  }
  const ends = G.getArcEndpoints(entity);
  const p = ends?.start || entity.vertices?.[0] || entity.controlPoints?.[0];
  if (!p) return false;
  const a = transformPoint(p, rotation, tx, ty);
  return outerContour.some(([x, y]) => Math.hypot(a.x - x, a.y - y) < 0.01);
}

const JOIN = 0.01; // mm

function pointsOf(entity) {
  switch (entity.type) {
    case 'CIRCLE': return G.circleToPoints(entity);
    case 'ELLIPSE': return G.ellipseToPoints(entity);
    case 'SPLINE': return G.splineToPoints({ ...entity, knotValues: entity.knotValues || entity.knots });
    case 'ARC': {
      const turn = 2 * Math.PI, start = entity.startAngle || 0;
      const sweep = (((entity.endAngle || 0) - start) % turn + turn) % turn;
      return Array.from({ length: 33 }, (_, i) => ({ x: entity.center.x + entity.radius * Math.cos(start + sweep * i / 32),
        y: entity.center.y + entity.radius * Math.sin(start + sweep * i / 32) }));
    }
    case 'POLYLINE': case 'LWPOLYLINE':
      return G.polylineVerticesToPoints(entity.vertices || [], !!(entity.closed || entity.shape));
    default: return openEndpoints(entity) || [];
  }
}

const bounds = points => points.reduce(([a, b, c, d], [x, y]) =>
  [Math.min(a, x), Math.min(b, y), Math.max(c, x), Math.max(d, y)], [Infinity, Infinity, -Infinity, -Infinity]);

// The records of one part grouped into pieces that meet end to end, in the
// order they are drawn.
function connectedPieces(group) {
  const parent = group.map((_, i) => i);
  const root = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const grid = new Map();
  group.forEach(({ entity }, i) => {
    for (const p of openEndpoints(entity) || []) {
      const x = Math.round(p.x / JOIN), y = Math.round(p.y / JOIN);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const other = grid.get(`${x + dx},${y + dy}`);
        if (other !== undefined) parent[root(i)] = root(other);
      }
      if (!grid.has(`${x},${y}`)) grid.set(`${x},${y}`, i);
    }
  });
  const pieces = new Map();
  group.forEach((record, i) => {
    const id = root(i);
    if (!pieces.has(id)) pieces.set(id, []);
    pieces.get(id).push(record);
  });
  return [...pieces.values()];
}

/**
 * The records of one part that make up its outline; the rest are holes and
 * other inner cuts. Pieces that meet end to end belong together. Pieces that
 * span the whole part are its outline too, even if a curve was simplified for
 * nesting and no longer matches it point by point.
 */
function outerRecords(group, transformPoint) {
  const outer = new Set();
  for (const records of connectedPieces(group)) {
    const [{ outerContour }] = records;
    const spansPart = () => {
      const whole = bounds(outerContour);
      const own = bounds(records.flatMap(({ entity, rotation, tx, ty }) =>
        pointsOf(entity).map(p => transformPoint(p, rotation, tx, ty)).map(p => [p.x, p.y])));
      const slack = Math.max(0.05, 0.01 * Math.min(whole[2] - whole[0], whole[3] - whole[1]));
      return whole.every((value, i) => Math.abs(value - own[i]) <= slack);
    };
    if (records.some(record => record.bridged || isOuter(record, transformPoint)) || spansPart()) {
      records.forEach(record => outer.add(record));
    }
  }
  return outer;
}

module.exports = { outerRecords, connectedPieces, pointsOf, bounds, JOIN };
