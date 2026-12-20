'use strict';

// Laser-ready paths for one exported sheet: every cut and engraving entity
// tessellated into polylines, connected pieces chained into contours, cut
// contours compensated for the beam width (kerf) and broken by holding tabs,
// all in laser order (dxf-to-svg.js orderForLaser). Feeds the laser SVG when
// kerf or tabs are set, and the G-code export.
const fs = require('fs');
const DxfParser = require('dxf-parser');
const geometry = require('../../renderer/utils/dxf-geometry');

let jstsCache = null;
// jsts ships a browser bundle; give it a CommonJS `exports` to fill.
function jsts() {
  if (!jstsCache) {
    const source = fs.readFileSync(require.resolve('jsts/dist/jsts.min.js'), 'utf8');
    jstsCache = {};
    new Function('exports', 'module', source)(jstsCache, { exports: jstsCache });
  }
  return jstsCache;
}

const KEY = point => `${Math.round(point[0] * 100)},${Math.round(point[1] * 100)}`;
const same = (a, b) => Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;

function arcPoints(center, radius, start, end) {
  const sweep = ((end - start) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
  const steps = geometry.arcSegmentCount(radius, sweep, 2, Math.PI / 15);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = start + (sweep * i) / steps;
    return [center.x + radius * Math.cos(angle), center.y + radius * Math.sin(angle)];
  });
}

// { points, closed } for one DXF entity, in its own coordinates.
function entityPath(entity) {
  const xy = point => [point.x, point.y];
  switch (entity.type) {
    case 'LINE': {
      const ends = geometry.getLineEndpoints(entity);
      return ends ? { points: [xy(ends.start), xy(ends.end)], closed: false } : null;
    }
    case 'ARC':
      return entity.center ? { points: arcPoints(entity.center, entity.radius, entity.startAngle || 0, entity.endAngle || 0), closed: false } : null;
    case 'CIRCLE':
      return entity.center ? { points: geometry.circleToPoints(entity).map(xy), closed: true } : null;
    case 'LWPOLYLINE':
    case 'POLYLINE': {
      const vertices = entity.vertices || [];
      if (vertices.length < 2) return null;
      const closed = geometry.isPolylineClosed(entity);
      const points = [xy(vertices[0])];
      const count = closed ? vertices.length : vertices.length - 1;
      for (let i = 0; i < count; i++) {
        const a = vertices[i], b = vertices[(i + 1) % vertices.length];
        geometry.bulgeToPoints(a, b, Number(a.bulge) || 0).forEach(point => points.push(xy(point)));
      }
      if (closed && same(points[0], points[points.length - 1])) points.pop();
      return { points, closed };
    }
    case 'ELLIPSE': {
      const points = geometry.ellipseToPoints(entity).map(xy);
      return points.length > 1 ? { points, closed: same(points[0], points[points.length - 1]) } : null;
    }
    case 'SPLINE': {
      const points = geometry.splineToPoints({ ...entity, knotValues: entity.knotValues || entity.knots }).map(xy);
      return points.length > 1 ? { points, closed: !!entity.closed } : null;
    }
    default:
      return null;
  }
}

// Joins open paths that meet end to end; a chain that returns to its start
// becomes a closed contour.
function chain(paths) {
  const closed = paths.filter(path => path.closed);
  const open = paths.filter(path => !path.closed).map(path => ({ ...path, points: [...path.points] }));
  const byEnd = new Map();
  const index = path => {
    for (const end of [path.points[0], path.points[path.points.length - 1]]) {
      const key = KEY(end);
      if (!byEnd.has(key)) byEnd.set(key, new Set());
      byEnd.get(key).add(path);
    }
  };
  open.forEach(index);
  const take = point => {
    const set = byEnd.get(KEY(point));
    const next = set && [...set][0];
    if (!next) return null;
    for (const end of [next.points[0], next.points[next.points.length - 1]]) byEnd.get(KEY(end))?.delete(next);
    return next;
  };
  const result = [];
  for (const start of open) {
    if (!byEnd.get(KEY(start.points[0]))?.has(start)) continue;
    take(start.points[0]);
    const points = start.points;
    for (let next = take(points[points.length - 1]); next; next = take(points[points.length - 1])) {
      const forward = same(next.points[0], points[points.length - 1]);
      (forward ? next.points : [...next.points].reverse()).slice(1).forEach(point => points.push(point));
      if (same(points[0], points[points.length - 1])) break;
    }
    const isClosed = points.length > 3 && same(points[0], points[points.length - 1]);
    if (isClosed) points.pop();
    result.push({ ...start, points, closed: isClosed });
  }
  return [...closed, ...result];
}

const area = points => geometry.polygonSignedArea(points.map(([x, y]) => ({ x, y })));
const inside = (point, points) => geometry.pointInPoly(point[0], point[1], points.map(([x, y]) => ({ x, y })));

// Outer contours grow and holes shrink by half the kerf, so the cut part
// keeps its drawn size. Nesting depth decides which is which: a part placed
// inside another part's hole is an outer contour again.
function compensate(contours, kerf) {
  const closed = contours.filter(contour => contour.closed && contour.kind === 'cut');
  closed.forEach(contour => { contour.area = Math.abs(area(contour.points)); });
  for (const contour of closed) {
    contour.depth = closed.filter(other => other !== contour && other.area > contour.area
      && inside(contour.points[0], other.points)).length;
  }
  if (!(kerf > 0)) return contours;
  const { geom, operation } = jsts();
  const factory = new geom.GeometryFactory();
  const params = new operation.buffer.BufferParameters();
  params.setJoinStyle(operation.buffer.BufferParameters.JOIN_MITRE);
  params.setMitreLimit(4);
  for (const contour of closed) {
    try {
      const ring = [...contour.points, contour.points[0]].map(([x, y]) => new geom.Coordinate(x, y));
      const shape = factory.createPolygon(factory.createLinearRing(ring));
      const result = operation.buffer.BufferOp.bufferOp(shape, (contour.depth % 2 ? -1 : 1) * kerf / 2, params);
      // A hole narrower than the kerf disappears: keep the drawn line.
      if (result.isEmpty() || result.getGeometryType() !== 'Polygon') continue;
      const points = result.getExteriorRing().getCoordinates().map(c => [c.x, c.y]);
      points.pop();
      // Start where the drawn contour started, so the order stays the same.
      const start = points.reduce((best, point, i) =>
        Math.hypot(point[0] - contour.points[0][0], point[1] - contour.points[0][1])
          < Math.hypot(points[best][0] - contour.points[0][0], points[best][1] - contour.points[0][1]) ? i : best, 0);
      contour.points = [...points.slice(start), ...points.slice(0, start)];
    } catch {
      // Invalid ring (self-intersecting drawing): cut it uncompensated.
    }
  }
  return contours;
}

// Splits a closed outer contour into pieces with `count` gaps of `width`,
// spread evenly along it, so the part stays held in the sheet.
function withTabs(points, count, width) {
  const ring = [...points, points[0]];
  const lengths = [0];
  for (let i = 1; i < ring.length; i++) lengths.push(lengths[i - 1] + Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]));
  const total = lengths[lengths.length - 1];
  if (!(total > count * width * 3)) return [{ points: ring, closed: false }];
  const at = distance => {
    let i = 1;
    while (i < lengths.length - 1 && lengths[i] < distance) i++;
    const t = (distance - lengths[i - 1]) / ((lengths[i] - lengths[i - 1]) || 1);
    return [ring[i - 1][0] + (ring[i][0] - ring[i - 1][0]) * t, ring[i - 1][1] + (ring[i][1] - ring[i - 1][1]) * t];
  };
  const between = (from, to) => [at(from), ...ring.filter((_, i) => lengths[i] > from && lengths[i] < to), at(to)];
  // Evenly spread, away from the pierce point; a gap that lands on a long
  // straight side moves to its middle, so tabs don't end up on corners.
  const step = total / count;
  const centers = [];
  for (let k = 0; k < count; k++) {
    let center = k * step + step / 2;
    const i = lengths.findIndex(length => length >= center);
    const segment = lengths[i] - lengths[i - 1];
    const middle = (lengths[i] + lengths[i - 1]) / 2;
    if (i > 0 && segment >= width * 6 && !centers.includes(middle) && middle > width && middle < total - width) center = middle;
    centers.push(center);
  }
  centers.sort((a, b) => a - b);
  const pieces = [];
  let from = 0;
  for (const center of centers) {
    pieces.push({ points: between(from, center - width / 2), closed: false });
    from = center + width / 2;
  }
  pieces.push({ points: between(from, total), closed: false });
  return pieces;
}

// dxfText: one exported sheet. Returns [{ kind, points: [[x, y]], closed }]
// in cutting order. kind: 'engrave' | 'cut' | 'sheet'.
function laserPaths(dxfText, {
  engravingLayers = [], sheetLayer = null, startCorner = 'bottom-left', bbox,
  kerf = 0, tabCount = 0, tabWidth = 0, orderForLaser,
} = {}) {
  const parsed = new DxfParser().parseSync(dxfText);
  const engraving = new Set(engravingLayers);
  const byKind = { engrave: [], cut: [], sheet: [] };
  for (const entity of parsed.entities || []) {
    const path = entityPath(entity);
    if (!path || path.points.length < 2) continue;
    const kind = entity.layer === sheetLayer ? 'sheet' : engraving.has(entity.layer) ? 'engrave' : 'cut';
    byKind[kind].push({ ...path, kind });
  }
  const contours = compensate([...chain(byKind.engrave), ...chain(byKind.cut), ...byKind.sheet], kerf);
  const box = points => geometry.bboxFromPoints(points.map(([x, y]) => ({ x, y })));
  const ordered = orderForLaser(contours.map(contour => ({
    ...contour,
    box: box(contour.points),
    start: { x: contour.points[0][0], y: contour.points[0][1] },
    end: contour.closed
      ? { x: contour.points[0][0], y: contour.points[0][1] }
      : { x: contour.points[contour.points.length - 1][0], y: contour.points[contour.points.length - 1][1] },
  })), {
    x: startCorner.endsWith('right') ? bbox.maxX : bbox.minX,
    y: startCorner.startsWith('bottom') ? bbox.minY : bbox.maxY,
  });
  return ordered.flatMap(contour => {
    const tabbed = contour.kind === 'cut' && contour.closed && contour.depth % 2 === 0 && tabCount > 0 && tabWidth > 0;
    return (tabbed ? withTabs(contour.points, tabCount, tabWidth) : [contour])
      .map(piece => ({ kind: contour.kind, points: piece.points, closed: piece.closed }));
  });
}

module.exports = { laserPaths, chain, compensate, withTabs, entityPath };
