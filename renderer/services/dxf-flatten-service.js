(function attachNestDxfFlattenService(global) {
  'use strict';

  const Flatten = global.Flatten || global['@flatten-js/core'];
  const RBush = global.RBush;
  const geometry = global.NestDxfGeometry;

  if (!Flatten || !geometry) {
    global.NestDxfFlattenService = {
      buildSketchGroups() { return []; },
      extractPolygonForEntities() { return null; },
    };
    return;
  }

  const {
    EPS,
    TWO_PI,
    LOOP_TOLERANCE,
    getLineEndpoints,
    bulgeToArcInfo,
    polylineVerticesToPoints,
    ellipseToPoints,
    splineToPoints,
    circleToPoints,
    polygonSignedArea,
    entityBBox,
    safeSamplePoint,
    closePointRing,
  } = geometry;

  function isEntityClosed(entity) {
    if (!entity?.type) return false;
    if (entity.type === 'CIRCLE') return true;
    if ((entity.type === 'LWPOLYLINE' || entity.type === 'POLYLINE') && entity.vertices?.length >= 3) {
      return geometry.isPolylineClosed(entity);
    }
    if (entity.type === 'ELLIPSE') {
      const start = entity.startParameter ?? entity.startAngle ?? 0;
      const end = entity.endParameter ?? entity.endAngle ?? TWO_PI;
      return Math.abs(Math.abs(end - start) - TWO_PI) < 1e-4 || Math.abs((end - start) % TWO_PI) < 1e-4;
    }
    if (entity.type === 'SPLINE') return !!entity.closed;
    return false;
  }

  function sampleArcPoints(entity) {
    if (!entity?.center || !Number.isFinite(entity.radius)) return [];
    const start = Number.isFinite(entity.startAngle) ? entity.startAngle : 0;
    const rawEnd = Number.isFinite(entity.endAngle) ? entity.endAngle : start;
    let end = rawEnd;
    while (end <= start) end += TWO_PI;
    const span = end - start;
    const steps = geometry.arcSegmentCount(entity.radius, span, 12, Math.PI / 18);
    const points = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const angle = start + span * t;
      points.push({
        x: entity.center.x + entity.radius * Math.cos(angle),
        y: entity.center.y + entity.radius * Math.sin(angle),
      });
    }
    return points;
  }

  function entityToPolylinePoints(entity) {
    if (!entity?.type) return [];
    switch (entity.type) {
      case 'LINE': {
        const endpoints = getLineEndpoints(entity);
        return endpoints ? [endpoints.start, endpoints.end] : [];
      }
      case 'ARC':
        return sampleArcPoints(entity);
      case 'CIRCLE':
        return circleToPoints(entity);
      case 'LWPOLYLINE':
      case 'POLYLINE':
        return Array.isArray(entity.vertices)
          ? polylineVerticesToPoints(entity.vertices, geometry.isPolylineClosed(entity))
          : [];
      case 'ELLIPSE':
        return ellipseToPoints(entity, isEntityClosed(entity));
      case 'SPLINE':
        return splineToPoints(entity);
      default:
        return [];
    }
  }

  function entityToFlattenRecord(entity) {
    const points = entityToPolylinePoints(entity);
    const bbox = entityBBox(entity);
    if (!bbox) return null;

    const segments = [];
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      if (!a || !b) continue;
      if (Math.hypot(b.x - a.x, b.y - a.y) <= EPS) continue;
      segments.push(new Flatten.Segment(new Flatten.Point(a.x, a.y), new Flatten.Point(b.x, b.y)));
    }
    if (isEntityClosed(entity) && points.length > 2) {
      const a = points[points.length - 1];
      const b = points[0];
      if (Math.hypot(b.x - a.x, b.y - a.y) > EPS) {
        segments.push(new Flatten.Segment(new Flatten.Point(a.x, a.y), new Flatten.Point(b.x, b.y)));
      }
    }

    let polygon = null;
    if (isEntityClosed(entity) && points.length >= 3) {
      try {
        polygon = new Flatten.Polygon(points.map(point => [point.x, point.y]));
      } catch (_) {
        polygon = null;
      }
    }

    return {
      entity,
      bbox,
      points,
      segments,
      polygon,
      samplePoint: safeSamplePoint(entity),
      closed: isEntityClosed(entity),
    };
  }

  function polylineShapesFromVertices(vertices, close) {
    if (!Array.isArray(vertices) || vertices.length < 2) return [];
    const shapes = [];
    const segmentCount = close ? vertices.length : vertices.length - 1;
    for (let i = 0; i < segmentCount; i++) {
      const start = vertices[i];
      const end = vertices[(i + 1) % vertices.length];
      if (!start || !end) continue;
      const bulge = start.bulge || 0;
      if (Math.abs(bulge) > EPS) {
        const arc = bulgeToArcInfo(start, end, bulge);
        if (arc && Number.isFinite(arc.radius) && arc.radius > EPS) {
          shapes.push(new Flatten.Arc(
            new Flatten.Point(arc.center.x, arc.center.y),
            arc.radius,
            arc.startAngle,
            arc.endAngle,
            arc.theta >= 0
          ));
          continue;
        }
      }
      if (Math.hypot(end.x - start.x, end.y - start.y) <= EPS) continue;
      shapes.push(new Flatten.Segment(
        new Flatten.Point(start.x, start.y),
        new Flatten.Point(end.x, end.y)
      ));
    }
    return shapes;
  }

  function sampledSegmentShapes(points, close) {
    const shapes = [];
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      if (!a || !b) continue;
      if (Math.hypot(b.x - a.x, b.y - a.y) <= EPS) continue;
      shapes.push(new Flatten.Segment(new Flatten.Point(a.x, a.y), new Flatten.Point(b.x, b.y)));
    }
    if (close && points.length > 2) {
      const a = points[points.length - 1];
      const b = points[0];
      if (Math.hypot(b.x - a.x, b.y - a.y) > EPS) {
        shapes.push(new Flatten.Segment(new Flatten.Point(a.x, a.y), new Flatten.Point(b.x, b.y)));
      }
    }
    return shapes;
  }

  function entityToFlattenPolygon(entity) {
    if (!isEntityClosed(entity)) return null;
    try {
      if (entity.type === 'CIRCLE' && entity.center && Number.isFinite(entity.radius)) {
        const polygon = new Flatten.Polygon();
        polygon.addFace([
          new Flatten.Circle(
            new Flatten.Point(entity.center.x, entity.center.y),
            entity.radius
          ).toArc(true),
        ]);
        return polygon;
      }

      if ((entity.type === 'LWPOLYLINE' || entity.type === 'POLYLINE') && Array.isArray(entity.vertices) && entity.vertices.length >= 2) {
        const shapes = polylineShapesFromVertices(entity.vertices, geometry.isPolylineClosed(entity));
        if (!shapes.length) return null;
        const polygon = new Flatten.Polygon();
        polygon.addFace(shapes);
        return polygon;
      }

      if (entity.type === 'ELLIPSE' || entity.type === 'SPLINE') {
        const points = entityToPolylinePoints(entity);
        if (points.length < 3) return null;
        const polygon = new Flatten.Polygon();
        polygon.addFace(sampledSegmentShapes(points, true));
        return polygon;
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  function sampleFlattenArc(arc, includeStart = true) {
    const delta = arc.counterClockwise ? arc.sweep : -arc.sweep;
    const steps = geometry.arcSegmentCount(arc.r, delta, 12, Math.PI / 18);
    const points = [];
    const startIndex = includeStart ? 0 : 1;
    for (let i = startIndex; i <= steps; i++) {
      const t = i / steps;
      const angle = arc.startAngle + delta * t;
      points.push({
        x: arc.pc.x + arc.r * Math.cos(angle),
        y: arc.pc.y + arc.r * Math.sin(angle),
      });
    }
    return points;
  }

  function faceToPoints(face) {
    const points = [];
    for (const edge of face) {
      const shape = edge.shape;
      if (!shape) continue;
      if (shape instanceof Flatten.Segment) {
        if (!points.length) points.push({ x: shape.start.x, y: shape.start.y });
        points.push({ x: shape.end.x, y: shape.end.y });
        continue;
      }
      if (shape instanceof Flatten.Arc) {
        points.push(...sampleFlattenArc(shape, !points.length));
      }
    }
    return closePointRing(points);
  }

  function sampledClosedEntityPolygon(entity) {
    if (!isEntityClosed(entity)) return null;
    const polygonPoints = closePointRing(entityToPolylinePoints(entity));
    if (polygonPoints.length < 4) return null;
    const area = Math.abs(polygonSignedArea(polygonPoints.slice(0, -1)));
    if (!Number.isFinite(area) || area <= EPS) return null;
    return {
      polygonPoints,
      area,
      faceCount: 1,
    };
  }

  function extractPolygonForEntities(entities) {
    const polygonEntries = entities
      .map(entity => ({
        entity,
        polygon: entityToFlattenPolygon(entity),
      }))
      // Some exporters mark retraced straight splines as closed. They have
      // no area and can make the polygon Boolean operation loop indefinitely.
      // Keep their source linework, but never treat it as a filled polygon.
      .filter(entry => entry.polygon && Math.abs(entry.polygon.area()) > EPS);
    if (!polygonEntries.length) return null;

    const sampledFallback = polygonEntries.length === 1
      ? sampledClosedEntityPolygon(polygonEntries[0].entity)
      : null;

    let merged = polygonEntries[0].polygon;
    for (let i = 1; i < polygonEntries.length; i++) {
      try {
        merged = Flatten.BooleanOperations.unify(merged, polygonEntries[i].polygon);
      } catch (_) {
        // Keep the polygons we can merge; disconnected faces are still preserved
        // by unify when it succeeds, so failure here just means we skip this one.
      }
    }

    const faces = [...merged.faces];
    if (!faces.length) return sampledFallback;

    const rankedFaces = faces
      .slice()
      .sort((a, b) => {
        const areaDelta = Math.abs(b.area()) - Math.abs(a.area());
        if (Math.abs(areaDelta) > EPS) return areaDelta;
        return Math.abs(b.orientation()) - Math.abs(a.orientation());
      });
    const primary = rankedFaces[0];
    if (!primary) return sampledFallback;

    const polygonPoints = faceToPoints(primary);
    if (polygonPoints.length < 4) return sampledFallback;

    const primaryArea = Math.abs(primary.area());
    if (sampledFallback) {
      const sampledArea = sampledFallback.area;
      const sampledRatioMin = sampledArea * 0.25;
      const sampledRatioMax = sampledArea * 4;
      const polygonArea = Math.abs(polygonSignedArea(polygonPoints.slice(0, -1)));
      const referenceArea = Number.isFinite(polygonArea) && polygonArea > EPS ? polygonArea : primaryArea;
      const suspiciousMismatch = !Number.isFinite(referenceArea) ||
        referenceArea <= EPS ||
        referenceArea < sampledRatioMin ||
        referenceArea > sampledRatioMax;

      if (suspiciousMismatch) return sampledFallback;
    }

    return {
      polygonPoints,
      area: primaryArea,
      faceCount: faces.length,
    };
  }

  function bboxGap(a, b) {
    const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
    const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
    return Math.hypot(dx, dy);
  }

  function recordsConnected(a, b) {
    if (!a || !b) return false;
    if (bboxGap(a.bbox, b.bbox) > LOOP_TOLERANCE * 20) return false;

    // Keep tiny comparisons cheap; index dense curves lazily and reuse their
    // trees across record pairs. Only the broad phase changes, not the tests.
    const useIndex = Math.max(a.segments.length, b.segments.length) >= 16 &&
      a.segments.length * b.segments.length >= 256;
    const indexA = useIndex && a.segments.length > b.segments.length;
    const indexedRecord = indexA ? a : b;
    const queryRecord = indexA ? b : a;
    if (useIndex && !indexedRecord.segmentIndex) {
      indexedRecord.segmentIndex = new RBush();
      indexedRecord.segmentIndex.load(indexedRecord.segments.map(segment => ({
        minX: Math.min(segment.ps.x, segment.pe.x),
        minY: Math.min(segment.ps.y, segment.pe.y),
        maxX: Math.max(segment.ps.x, segment.pe.x),
        maxY: Math.max(segment.ps.y, segment.pe.y),
        segment,
      })));
    }

    for (const query of queryRecord.segments) {
      const candidates = useIndex
        ? indexedRecord.segmentIndex.search({
          minX: Math.min(query.ps.x, query.pe.x) - LOOP_TOLERANCE,
          minY: Math.min(query.ps.y, query.pe.y) - LOOP_TOLERANCE,
          maxX: Math.max(query.ps.x, query.pe.x) + LOOP_TOLERANCE,
          maxY: Math.max(query.ps.y, query.pe.y) + LOOP_TOLERANCE,
        })
        : indexedRecord.segments;
      for (const candidate of candidates) {
        const segment = useIndex ? candidate.segment : candidate;
        const sa = indexA ? segment : query;
        const sb = indexA ? query : segment;
        if (sa.intersect(sb).length) return true;
        if (sa.ps.distanceTo(sb.ps)[0] <= LOOP_TOLERANCE) return true;
        if (sa.ps.distanceTo(sb.pe)[0] <= LOOP_TOLERANCE) return true;
        if (sa.pe.distanceTo(sb.ps)[0] <= LOOP_TOLERANCE) return true;
        if (sa.pe.distanceTo(sb.pe)[0] <= LOOP_TOLERANCE) return true;
      }
    }

    if (a.polygon && b.samplePoint) {
      try {
        if (a.polygon.contains(new Flatten.Point(b.samplePoint.x, b.samplePoint.y))) return true;
      } catch (_) {}
    }
    if (b.polygon && a.samplePoint) {
      try {
        if (b.polygon.contains(new Flatten.Point(a.samplePoint.x, a.samplePoint.y))) return true;
      } catch (_) {}
    }

    return false;
  }

  function buildSketchGroups(entities) {
    const records = entities
      .map(entityToFlattenRecord)
      .filter(Boolean);
    if (!records.length) return [];

    const parent = records.map((_, index) => index);
    const find = index => {
      let current = index;
      while (parent[current] !== current) {
        parent[current] = parent[parent[current]];
        current = parent[current];
      }
      return current;
    };
    const union = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    if (!RBush) throw new Error('DXF grouping requires the RBush spatial index');
    const index = new RBush();
    index.load(records.map((record, id) => ({ ...record.bbox, id })));
    const tolerance = LOOP_TOLERANCE * 20;

    for (let i = 0; i < records.length; i++) {
      const bbox = records[i].bbox;
      const nearby = index.search({
        minX: bbox.minX - tolerance,
        minY: bbox.minY - tolerance,
        maxX: bbox.maxX + tolerance,
        maxY: bbox.maxY + tolerance,
      });
      for (const candidate of nearby) {
        const j = candidate.id;
        if (j <= i || find(i) === find(j)) continue;
        if (recordsConnected(records[i], records[j])) union(i, j);
      }
    }

    const groups = new Map();
    records.forEach((record, index) => {
      const root = find(index);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(record.entity);
    });

    return [...groups.values()].sort((a, b) => b.length - a.length);
  }

  global.NestDxfFlattenService = {
    buildSketchGroups,
    extractPolygonForEntities,
  };
})(window);
