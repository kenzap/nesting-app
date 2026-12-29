'use strict';

const CONTACT_TOLERANCE = 0.001;
const NUMERIC_EPSILON = 1e-8;
// Edges up to this far apart look as if they touch. Only for a warning.
const NEAR_DISTANCE = 0.5;

function plain2d(entity) {
  if (entity.is3dPolyline || entity.is3dPolygonMesh || entity.is3dPolygonMeshClosed || entity.isPolyfaceMesh
    || entity.includesCurveFitVertices || entity.includesSplineFitVertices) return false;
  if (['width', 'thickness', 'depth', 'elevation'].some(key => Number(entity[key] || 0) !== 0)) return false;
  const normal = entity.extrusionDirection || {
    x: entity.extrusionDirectionX, y: entity.extrusionDirectionY, z: entity.extrusionDirectionZ,
  };
  return !Number(normal.x || 0) && !Number(normal.y || 0) && Number(normal.z ?? 1) === 1;
}

function pathSegments(entity) {
  if (!plain2d(entity)) return null;
  let points;
  let closed = false;
  if (entity.type === 'LINE') {
    points = [entity.start || entity.vertices?.[0], entity.end || entity.vertices?.at(-1)];
  } else if (['LWPOLYLINE', 'POLYLINE'].includes(entity.type)) {
    points = entity.vertices;
    closed = !!(entity.closed || entity.shape);
  } else return null;
  if (!Array.isArray(points) || points.length < 2 || points.some(p => !p
    || p.curveFittingVertex || p.splineVertex || p.splineControlPoint || p.threeDPolylineVertex
    || !Number.isFinite(p.x) || !Number.isFinite(p.y) || Number(p.z || 0) !== 0
    || !Number.isFinite(Number(p.bulge ?? 0)) || Number(p.startWidth || 0) !== 0 || Number(p.endWidth || 0) !== 0)) return null;
  if (closed && points.length < 3) return null;
  return points.slice(0, closed ? points.length : -1).map((a, i) => ({ a, b: points[(i + 1) % points.length] }));
}

function mergeIntervals(intervals) {
  const merged = [];
  for (const [lo, hi] of intervals.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && lo <= last[1] + NUMERIC_EPSILON) last[1] = Math.max(last[1], hi);
    else merged.push([lo, hi]);
  }
  return merged;
}

function pointAt(edge, distance) {
  return { x: edge.a.x + edge.ux * distance, y: edge.a.y + edge.uy * distance };
}

function overlap(edge, a, b, tolerance, angularTolerance = 1e-6) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const length = Math.hypot(vx, vy);
  if (length <= NUMERIC_EPSILON || Math.abs(edge.ux * vy - edge.uy * vx) > angularTolerance * length) return null;
  const distance = p => Math.abs(edge.ux * (p.y - edge.a.y) - edge.uy * (p.x - edge.a.x));
  if (distance(a) > tolerance || distance(b) > tolerance) return null;
  const project = p => edge.ux * (p.x - edge.a.x) + edge.uy * (p.y - edge.a.y);
  const p = project(a);
  const q = project(b);
  const lo = Math.max(0, Math.min(p, q));
  const hi = Math.min(edge.length, Math.max(p, q));
  return hi > lo + NUMERIC_EPSILON ? [lo, hi] : null;
}

// `kerf` is the width of the cut the contour was enlarged for, if it was.
function onOuterContour(edge, contour, kerf = 0) {
  // Only the solver outline is rounded. Never apply this allowance to cut-to-cut contact.
  const tolerance = 0.005;
  // Its curves are chords. Moved outward, the first chord of a rounded inside
  // corner meets the straight edge a little before the edge's own end.
  const ends = tolerance + 0.1 * kerf;
  if (!Array.isArray(contour) || contour.length < 3) return false;
  const intervals = [];
  for (let i = 0; i < contour.length; i++) {
    const a = contour[i];
    const b = contour[(i + 1) % contour.length];
    const interval = overlap(edge, { x: a[0], y: a[1] }, { x: b[0], y: b[1] }, tolerance, 0.01);
    if (interval) intervals.push(interval);
  }
  const merged = mergeIntervals(intervals);
  return merged.length === 1 && merged[0][0] <= ends && merged[0][1] >= edge.length - ends;
}

function recordEdges(record, transformPoint) {
  const segments = pathSegments(record.entity);
  return segments?.map(({ a: sourceA, b: sourceB }) => {
    const a = transformPoint(sourceA, record.rotation, record.tx, record.ty);
    const b = transformPoint(sourceB, record.rotation, record.tx, record.ty);
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const edge = { sourceA, sourceB, a, b, length,
      ux: (b.x - a.x) / length, uy: (b.y - a.y) / length,
      minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x),
      minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y),
      remaining: [[0, length]] };
    edge.outer = !Number(sourceA.bulge) && length > CONTACT_TOLERANCE && onOuterContour(edge, record.outerContour, record.kerfWidth);
    return edge;
  });
}

function sourcePoint(edge, distance) {
  const t = distance / edge.length;
  return { x: edge.sourceA.x + (edge.sourceB.x - edge.sourceA.x) * t,
    y: edge.sourceA.y + (edge.sourceB.y - edge.sourceA.y) * t, z: 0 };
}

// Keep contiguous runs together, including true bulge arcs, but never bridge a removed span.
function splitRecord(record, edges) {
  const runs = [];
  const same = (a, b) => a && b && Math.hypot(a.x - b.x, a.y - b.y) < NUMERIC_EPSILON;
  for (const edge of edges) {
    if (edge.length <= NUMERIC_EPSILON) continue;
    for (const [lo, hi] of edge.remaining) {
      const start = sourcePoint(edge, lo);
      if (edge.sourceA.bulge) start.bulge = edge.sourceA.bulge;
      const end = sourcePoint(edge, hi);
      const last = runs.at(-1);
      if (same(last?.at(-1), start)) last.splice(-1, 1, start, end);
      else runs.push([start, end]);
    }
  }
  if (runs.length > 1 && (record.entity.closed || record.entity.shape) && same(runs.at(-1).at(-1), runs[0][0])) {
    runs[0] = runs.pop().slice(0, -1).concat(runs[0]);
  }
  return runs.map(vertices => ({ ...record, entity: { ...record.entity,
    type: vertices.length === 2 && !vertices[0].bulge ? 'LINE' : 'LWPOLYLINE',
    start: vertices[0], end: vertices.at(-1), vertices, closed: false, shape: false } }));
}

/** Remove only redundant straight outer edges; never union whole part polygons. */
function removeSharedEdges(records, { transformPoint, signature, tolerance = CONTACT_TOLERANCE, measureOnly = false }) {
  const byEntity = new Map();
  const groups = new Map();
  records.forEach((record, recordIndex) => {
    const entity = record.entity;
    if ((entity.layer || '0') === record.engravingLayer) return;
    const edges = recordEdges(record, transformPoint);
    if (!edges) return;
    if (!measureOnly) byEntity.set(recordIndex, edges);
    const key = JSON.stringify([signature(entity), entity.lineType || entity.lineTypeName || null]);
    if (!groups.has(key)) groups.set(key, []);
    for (const edge of edges) {
      edge.recordIndex = recordIndex;
      if (edge.outer) groups.get(key).push(edge);
    }
  });

  let removedLengthMm = 0;
  // Look a little farther for a diagnostic, never for removing geometry.
  const search = measureOnly ? Math.max(tolerance, NEAR_DISTANCE) : tolerance;
  const near = []; // { segment, gap }: edges that almost touch
  const segments = []; // the edges cut once, in sheet coordinates
  const affectedOwners = new Set();
  const sharedOwners = new Map(); // owner whose edge went -> owners cutting it instead
  const affectedEntities = new Set();
  for (const edges of groups.values()) {
    edges.sort((a, b) => a.minX - b.minX || a.recordIndex - b.recordIndex);
    let active = [];
    for (const edge of edges) {
      active = active.filter(other => other.maxX + search >= edge.minX);
      const covered = [];
      for (const other of active) {
        const owner = records[edge.recordIndex].owner;
        if (owner != null && owner === records[other.recordIndex].owner) continue;
        if (other.minY > edge.maxY + search || edge.minY > other.maxY + search) continue;
        // Compare against retained intervals only: a chain of near-parallel
        // edges must not let a removed edge erase another distant edge.
        for (const [lo, hi] of other.remaining) {
          const a = pointAt(other, lo), b = pointAt(other, hi);
          const interval = overlap(edge, a, b, tolerance);
          if (interval && interval[1] - interval[0] > tolerance) {
            covered.push(interval);
            if (!sharedOwners.has(owner)) sharedOwners.set(owner, new Set());
            sharedOwners.get(owner).add(records[other.recordIndex].owner);
          }
          else if (measureOnly && !interval) {
            const span = overlap(edge, a, b, search);
            if (span && span[1] - span[0] > 1) {
              const gap = Math.abs(edge.ux * (a.y - edge.a.y) - edge.uy * (a.x - edge.a.x));
              if (gap > tolerance) near.push({ segment: [pointAt(edge, span[0]), pointAt(edge, span[1])], gap });
            }
          }
        }
      }
      if (covered.length) {
        edge.remaining = [];
        let cursor = 0;
        for (const [lo, hi] of mergeIntervals(covered)) {
          if (lo > cursor + NUMERIC_EPSILON) edge.remaining.push([cursor, lo]);
          removedLengthMm += hi - lo;
          segments.push([pointAt(edge, lo), pointAt(edge, hi)]);
          cursor = hi;
        }
        if (cursor < edge.length - NUMERIC_EPSILON) edge.remaining.push([cursor, edge.length]);
        affectedEntities.add(edge.recordIndex);
        affectedOwners.add(records[edge.recordIndex].owner);
      }
      if (edge.remaining.length) active.push(edge);
    }
  }

  if (measureOnly) return { removedLengthMm, segments, near };
  const output = records.flatMap((record, index) => {
    if (!affectedEntities.has(index)) return [record];
    return splitRecord(record, byEntity.get(index));
  });
  return { records: output, removedLengthMm, affectedOwners, sharedOwners };
}

module.exports = { plain2d, removeSharedEdges, CONTACT_TOLERANCE, recordEdges, pointAt, sourcePoint, splitRecord };
