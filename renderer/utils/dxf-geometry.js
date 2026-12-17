(function attachNestDxfGeometry(global) {
  'use strict';

  // Shared numeric constants used throughout geometry calculations.
  // EPS is the "effectively zero area" threshold; LOOP_TOLERANCE is the snap
  // distance for merging nearly-identical graph nodes into one.
  const EPS = 1e-6;
  const TWO_PI = Math.PI * 2;
  const LOOP_TOLERANCE = 1e-3;

  // Ray-casting point-in-polygon test. Used to decide whether one contour
  // lies inside another when building the hole hierarchy.
  function pointInPoly(px, py, vertices) {
    let inside = false;
    const n = vertices.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = vertices[i].x;
      const yi = vertices[i].y;
      const xj = vertices[j].x;
      const yj = vertices[j].y;
      if (((yi > py) !== (yj > py)) &&
          (px < (xj - xi) * (py - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  // Euclidean distance between two {x, y} points. Used wherever edge lengths
  // or chord lengths need to be compared.
  function dist(a, b) {
    return Math.hypot((b.x || 0) - (a.x || 0), (b.y || 0) - (a.y || 0));
  }

  // Returns true when two points are within eps of each other.
  // Used to detect shared vertices when stitching edges into loops.
  function samePoint(a, b, eps = 1e-4) {
    return !!a && !!b && Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;
  }

  // Search neighboring cells so close joins are not lost at grid boundaries.
  function createEndpointSnapper(tolerance) {
    const cells = new Map();
    return point => {
      const x = Math.floor(point.x / tolerance);
      const y = Math.floor(point.y / tolerance);
      let nearest = null;
      let distance = tolerance;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const candidate of cells.get(`${x + dx},${y + dy}`) || []) {
            const gap = dist(point, candidate);
            if (gap <= distance) {
              nearest = candidate;
              distance = gap;
            }
          }
        }
      }
      if (nearest) return nearest;
      const canonical = { x: point.x, y: point.y };
      const key = `${x},${y}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(canonical);
      return canonical;
    };
  }

  // dxf-parser names the DXF closure bit `shape`; exported records use `closed`.
  // An open polyline may also explicitly repeat its first vertex to form a ring.
  function isPolylineClosed(entity) {
    if (entity?.closed ?? entity?.shape ?? false) return true;
    const vertices = entity?.vertices;
    return Array.isArray(vertices) && vertices.length >= 3 &&
      samePoint(vertices[0], vertices[vertices.length - 1], EPS);
  }

  // Extracts {start, end} from a LINE entity regardless of whether the parser
  // stored the data in ent.start/ent.end or ent.vertices, normalising the
  // two formats into one consistent shape.
  function getLineEndpoints(ent) {
    if (!ent || ent.type !== 'LINE') return null;
    if (ent.start && ent.end &&
        Number.isFinite(ent.start.x) && Number.isFinite(ent.start.y) &&
        Number.isFinite(ent.end.x) && Number.isFinite(ent.end.y)) {
      return { start: ent.start, end: ent.end };
    }
    if (Array.isArray(ent.vertices) && ent.vertices.length >= 2) {
      const start = ent.vertices[0];
      const end = ent.vertices[ent.vertices.length - 1];
      if (Number.isFinite(start?.x) && Number.isFinite(start?.y) &&
          Number.isFinite(end?.x) && Number.isFinite(end?.y)) {
        return { start, end };
      }
    }
    return null;
  }

  // Calculates the physical start and end {x, y} points of an ARC entity from
  // its centre, radius, and start/end angles so the arc can be treated as an
  // edge with known endpoints when building contour graphs.
  function getArcEndpoints(ent) {
    if (!ent || ent.type !== 'ARC' || !ent.center || !Number.isFinite(ent.radius)) return null;
    const startAngle = Number.isFinite(ent.startAngle) ? ent.startAngle : 0;
    const endAngle = Number.isFinite(ent.endAngle) ? ent.endAngle : 0;
    return {
      start: {
        x: ent.center.x + ent.radius * Math.cos(startAngle),
        y: ent.center.y + ent.radius * Math.sin(startAngle),
      },
      end: {
        x: ent.center.x + ent.radius * Math.cos(endAngle),
        y: ent.center.y + ent.radius * Math.sin(endAngle),
      },
    };
  }

  // Snaps a point to a grid of size eps and returns a string key so that
  // nearly-identical points are merged into the same node in the contour graph.
  function pointKey(point, eps = LOOP_TOLERANCE) {
    return `${Math.round(point.x / eps)},${Math.round(point.y / eps)}`;
  }

  // Removes consecutive duplicate points from an array to avoid zero-length
  // edges. When closed=true it also strips the repeated closing vertex so
  // polygon algorithms don't double-count it.
  function dedupePoints(points, closed = false) {
    const out = [];
    points.forEach(point => {
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
      if (!out.length || !samePoint(out[out.length - 1], point)) out.push({ x: point.x, y: point.y });
    });
    if (closed && out.length > 2 && samePoint(out[0], out[out.length - 1])) out.pop();
    return out;
  }

  // Returns a compact string key for a single point, snapped to a coarser grid
  // than pointKey. Used to build Set-based signatures for whole-polygon
  // deduplication rather than graph-node merging.
  function pointSig(point, precision = 1e-4) {
    return `${Math.round(point.x / precision)},${Math.round(point.y / precision)}`;
  }

  // Generates a canonical string for a closed polygon that is identical
  // regardless of starting vertex or winding direction. Used to detect and
  // discard duplicate contours extracted from the same DXF layer.
  function normalizedClosedPointSignature(points, precision = 1e-4) {
    const ring = dedupePoints(points, true);
    if (!ring.length) return '';
    const forward = ring.map(point => pointSig(point, precision));
    const backward = [...forward].reverse();
    const rotations = sequence => {
      const out = [];
      for (let i = 0; i < sequence.length; i++) {
        out.push(sequence.slice(i).concat(sequence.slice(0, i)).join('|'));
      }
      return out;
    };
    return [...rotations(forward), ...rotations(backward)].sort()[0] || '';
  }

  // Computes the axis-aligned bounding box of a point array. Used as a quick
  // spatial index for containment pre-tests and layout calculations.
  function bboxFromPoints(points) {
    if (!points.length) return null;
    const xs = points.map(point => point.x);
    const ys = points.map(point => point.y);
    return {
      minX: Math.min(...xs),
      maxX: Math.max(...xs),
      minY: Math.min(...ys),
      maxY: Math.max(...ys),
    };
  }

  // Shoelace formula for signed polygon area. A positive result means CCW
  // winding; negative means CW. Used by normalizeWindingCCW to fix winding order.
  function polygonSignedArea(points) {
    let area = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      area += a.x * b.y - b.x * a.y;
    }
    return area / 2;
  }

  // Reverses the point order if the polygon is CW so everything downstream
  // can assume CCW winding without needing to check itself.
  function normalizeWindingCCW(points) {
    if (polygonSignedArea(points) < 0) points.reverse();
    return points;
  }

  // Finds a point guaranteed to be inside the polygon, first trying the
  // centroid and falling back to a triangle centroid. Used as a probe point
  // for containment tests when building the hole hierarchy.
  function interiorPoint(points) {
    if (!points.length) return null;
    const avg = points.reduce((acc, point) => ({
      x: acc.x + point.x / points.length,
      y: acc.y + point.y / points.length,
    }), { x: 0, y: 0 });
    if (pointInPoly(avg.x, avg.y, points)) return avg;
    const a = points[0];
    const b = points[1] || points[0];
    const c = points[2] || points[0];
    return {
      x: (a.x + b.x + c.x) / 3,
      y: (a.y + b.y + c.y) / 3,
    };
  }

  // Quick bounding-box pre-test run before the more expensive pointInPoly check.
  // Avoids the full ray-cast for points that are obviously outside the bbox.
  function bboxContainsPoint(bbox, point, eps = 1e-4) {
    return point.x >= bbox.minX - eps && point.x <= bbox.maxX + eps &&
           point.y >= bbox.minY - eps && point.y <= bbox.maxY + eps;
  }

  // Merges two bounding boxes into one that covers both. Handles null inputs so
  // callers can accumulate a bbox by starting with null and unioning each entity.
  function unionBBox(a, b) {
    if (!a) return b || null;
    if (!b) return a || null;
    return {
      minX: Math.min(a.minX, b.minX),
      minY: Math.min(a.minY, b.minY),
      maxX: Math.max(a.maxX, b.maxX),
      maxY: Math.max(a.maxY, b.maxY),
    };
  }

  // Adjusts an end angle so the arc sweeps in the intended direction (CCW or CW)
  // without wrapping past the start angle unexpectedly. Required because DXF
  // arcs can straddle the 0/2π boundary.
  function normalizeAngleSpan(start, end, ccw) {
    let s = start;
    let e = end;
    if (ccw) {
      while (e <= s) e += TWO_PI;
    } else {
      while (e >= s) e -= TWO_PI;
    }
    return { start: s, end: e };
  }

  function bulgeToArcInfo(start, end, bulge) {
    if (!bulge || Math.abs(bulge) < EPS) return null;
    const chord = dist(start, end);
    if (chord < EPS) return null;
    const theta = 4 * Math.atan(bulge);
    const radius = (chord * (1 + bulge * bulge)) / (4 * Math.abs(bulge));
    const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
    const ux = (end.x - start.x) / chord;
    const uy = (end.y - start.y) / chord;
    const leftNormal = { x: -uy, y: ux };
    const offset = chord * (1 - bulge * bulge) / (4 * bulge);
    const center = { x: mid.x + leftNormal.x * offset, y: mid.y + leftNormal.y * offset };
    const startAngle = Math.atan2(start.y - center.y, start.x - center.x);
    const rawEndAngle = Math.atan2(end.y - center.y, end.x - center.x);
    const span = normalizeAngleSpan(startAngle, rawEndAngle, bulge > 0);
    return {
      center,
      radius,
      startAngle: span.start,
      endAngle: span.end,
      theta: span.end - span.start,
    };
  }

  // Number of chords for an arc of `radius` spanning `span` radians. Besides
  // each caller's minimum count and maximum angular step, the chord's sagitta
  // (how far the true arc bulges past it) is kept under ARC_CHORD_TOLERANCE:
  // the solver nests these polygons but the exported DXF cuts the true arcs,
  // so a fixed angular step let large convex arcs of neighbouring parts
  // overlap on the sheet (0.21 mm at R100 with 48 chords). Small arcs are
  // unchanged. Tolerance is in drawing units, before any unit scaling.
  // ponytail: fixed tolerance; make it a setting if inch drawings need it.
  const ARC_CHORD_TOLERANCE = 0.02;
  const MAX_CHORDS_PER_TURN = 720;
  function arcSegmentCount(radius, span, minSteps, maxStep) {
    const sweep = Math.abs(span);
    let steps = Math.max(minSteps, Math.ceil(sweep / maxStep));
    if (Number.isFinite(radius) && radius > ARC_CHORD_TOLERANCE) {
      const chordStep = 2 * Math.acos(1 - ARC_CHORD_TOLERANCE / radius);
      steps = Math.max(steps, Math.ceil(sweep / chordStep));
    }
    return Math.min(steps, Math.max(minSteps, Math.ceil(sweep / TWO_PI * MAX_CHORDS_PER_TURN)));
  }

  // Converts a DXF polyline bulge value into a sequence of arc points so that
  // curved polyline segments are tessellated correctly. Bulge encodes tan(θ/4)
  // of the included arc angle, which this function decodes into centre + radius.
  function bulgeToPoints(start, end, bulge, maxStepDeg = 12) {
    if (!bulge || Math.abs(bulge) < EPS) return [{ x: end.x, y: end.y }];
    const arc = bulgeToArcInfo(start, end, bulge);
    if (!arc) return [];
    const delta = arc.theta;
    const steps = arcSegmentCount(arc.radius, delta, 2, (maxStepDeg * Math.PI) / 180);
    const points = [];
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const angle = arc.startAngle + delta * t;
      points.push({
        x: arc.center.x + arc.radius * Math.cos(angle),
        y: arc.center.y + arc.radius * Math.sin(angle),
      });
    }
    points[points.length - 1] = { x: end.x, y: end.y };
    return points;
  }

  // Tessellates a DXF ELLIPSE entity into a flat point array, handling the
  // rotation of the major axis and partial ellipses (start/end parameters).
  // Needed because the nesting solver works with point polygons, not parametric curves.
  function ellipseToPoints(ent, forceClosed = false) {
    if (!ent.center || !ent.majorAxisEndPoint) return [];
    const rx = Math.hypot(ent.majorAxisEndPoint.x, ent.majorAxisEndPoint.y);
    const ry = rx * Math.abs(ent.axisRatio || 1);
    if (rx < EPS || ry < EPS) return [];
    const baseAngle = Math.atan2(ent.majorAxisEndPoint.y, ent.majorAxisEndPoint.x);
    const startParam = ent.startParameter ?? ent.startAngle ?? 0;
    const endParamRaw = ent.endParameter ?? ent.endAngle ?? TWO_PI;
    const closed = forceClosed || Math.abs((endParamRaw - startParam) % TWO_PI) < 1e-4 ||
      Math.abs(Math.abs(endParamRaw - startParam) - TWO_PI) < 1e-4;
    const span = normalizeAngleSpan(startParam, endParamRaw, true);
    const delta = closed ? TWO_PI : span.end - span.start;
    // Flattest point of the ellipse: largest radius of curvature, a²/b.
    const stepCount = arcSegmentCount(Math.max(rx, ry) ** 2 / Math.min(rx, ry), delta, 24, Math.PI / 18);
    const points = [];
    for (let i = 0; i <= stepCount; i++) {
      if (!closed && i === stepCount) {
        const angle = span.start + delta;
        points.push({
          x: ent.center.x + rx * Math.cos(angle) * Math.cos(baseAngle) - ry * Math.sin(angle) * Math.sin(baseAngle),
          y: ent.center.y + rx * Math.cos(angle) * Math.sin(baseAngle) + ry * Math.sin(angle) * Math.cos(baseAngle),
        });
        break;
      }
      if (closed && i === stepCount) break;
      const t = i / stepCount;
      const angle = span.start + delta * t;
      points.push({
        x: ent.center.x + rx * Math.cos(angle) * Math.cos(baseAngle) - ry * Math.sin(angle) * Math.sin(baseAngle),
        y: ent.center.y + rx * Math.cos(angle) * Math.sin(baseAngle) + ry * Math.sin(angle) * Math.cos(baseAngle),
      });
    }
    return dedupePoints(points, closed);
  }

  // Expands a LWPOLYLINE/POLYLINE vertex array into a flat point array by
  // converting any bulge values to arc point sequences. This is the primary
  // path for turning polyline geometry into solver-ready polygons.
  function polylineVerticesToPoints(vertices, close = true) {
    if (!vertices || vertices.length < 2) return [];
    const points = [{ x: vertices[0].x, y: vertices[0].y }];
    for (let i = 0; i < vertices.length - 1; i++) {
      points.push(...bulgeToPoints(vertices[i], vertices[i + 1], vertices[i].bulge || 0));
    }
    if (close) {
      const last = vertices[vertices.length - 1];
      points.push(...bulgeToPoints(last, vertices[0], last.bulge || 0));
    }
    return dedupePoints(points, close);
  }

  function evaluateBSplinePoint(controlPoints, knots, degree, parameter, weights = []) {
    const lastControlIndex = controlPoints.length - 1;
    let span = degree;
    if (parameter >= knots[lastControlIndex + 1] - EPS) {
      span = lastControlIndex;
    } else {
      let low = degree;
      let high = lastControlIndex + 1;
      span = Math.floor((low + high) / 2);
      while (parameter < knots[span] || parameter >= knots[span + 1]) {
        if (parameter < knots[span]) high = span;
        else low = span;
        span = Math.floor((low + high) / 2);
      }
    }

    const work = [];
    for (let j = 0; j <= degree; j++) {
      const controlIndex = span - degree + j;
      const point = controlPoints[controlIndex];
      const rawWeight = weights[controlIndex] ?? point?.weight ?? point?.w ?? 1;
      const weight = Number.isFinite(Number(rawWeight)) ? Number(rawWeight) : 1;
      work.push({ x: point.x * weight, y: point.y * weight, weight });
    }

    for (let level = 1; level <= degree; level++) {
      for (let j = degree; j >= level; j--) {
        const knotIndex = span - degree + j;
        const denominator = knots[knotIndex + degree - level + 1] - knots[knotIndex];
        const alpha = Math.abs(denominator) <= EPS
          ? 0
          : (parameter - knots[knotIndex]) / denominator;
        work[j] = {
          x: (1 - alpha) * work[j - 1].x + alpha * work[j].x,
          y: (1 - alpha) * work[j - 1].y + alpha * work[j].y,
          weight: (1 - alpha) * work[j - 1].weight + alpha * work[j].weight,
        };
      }
    }

    const result = work[degree];
    if (!result || Math.abs(result.weight) <= EPS) return null;
    return { x: result.x / result.weight, y: result.y / result.weight };
  }

  // Evaluates a DXF SPLINE from its degree, knot vector, and control points.
  // Control points generally do not lie on the curve, so connecting them or
  // passing a Catmull-Rom path through them can create false loops and tails.
  function splineToPoints(ent) {
    const controlPoints = Array.isArray(ent?.controlPoints) ? ent.controlPoints : [];
    const knots = Array.isArray(ent?.knotValues) ? ent.knotValues.map(Number) : [];
    const degree = Number(ent?.degreeOfSplineCurve);
    const validControlPoints = controlPoints.length > degree && controlPoints.every(point =>
      Number.isFinite(point?.x) && Number.isFinite(point?.y)
    );
    const validKnots = Number.isInteger(degree) && degree >= 1 &&
      knots.length >= controlPoints.length + degree + 1 &&
      knots.every(Number.isFinite) &&
      knots.every((value, index) => index === 0 || value >= knots[index - 1]);

    if (validControlPoints && validKnots) {
      const lastControlIndex = controlPoints.length - 1;
      const domainStart = knots[degree];
      const domainEnd = knots[lastControlIndex + 1];
      if (Number.isFinite(domainStart) && Number.isFinite(domainEnd) && domainEnd - domainStart > EPS) {
        const weights = Array.isArray(ent.weights) ? ent.weights : [];
        const samplesPerSpan = Math.max(8, degree * 4);
        const sampled = [];

        for (let span = degree; span <= lastControlIndex; span++) {
          const start = knots[span];
          const end = knots[span + 1];
          if (!Number.isFinite(start) || !Number.isFinite(end) || end - start <= EPS) continue;
          for (let step = 0; step < samplesPerSpan; step++) {
            const parameter = start + (end - start) * (step / samplesPerSpan);
            const point = evaluateBSplinePoint(controlPoints, knots, degree, parameter, weights);
            if (point) sampled.push(point);
          }
        }

        const endPoint = evaluateBSplinePoint(controlPoints, knots, degree, domainEnd, weights);
        if (endPoint) sampled.push(endPoint);
        if (sampled.length >= 2) return dedupePoints(sampled, !!ent.closed);
      }
    }

    const fallback = (ent.fitPoints && ent.fitPoints.length > 1)
      ? ent.fitPoints
      : controlPoints;
    return dedupePoints(fallback.map(point => ({ x: point.x, y: point.y })), !!ent.closed);
  }

  // Tessellates a CIRCLE into 48 evenly-spaced points so it can be treated as
  // a closed polygon by the nesting solver and geometry helpers.
  function circleToPoints(ent) {
    if (!ent.center || !ent.radius || ent.radius < EPS) return [];
    const steps = arcSegmentCount(ent.radius, TWO_PI, 48, TWO_PI / 48);
    const points = [];
    for (let i = 0; i < steps; i++) {
      const angle = (i / steps) * TWO_PI;
      points.push({
        x: ent.center.x + ent.radius * Math.cos(angle),
        y: ent.center.y + ent.radius * Math.sin(angle),
      });
    }
    return points;
  }

  // Returns any one representative point from an entity without full tessellation.
  // Used as a quick containment probe to decide which layer or group an entity
  // belongs to.
  function samplePoint(ent) {
    if (!ent || typeof ent !== 'object') return null;
    switch (ent.type) {
      case 'CIRCLE':
      case 'ARC':
      case 'ELLIPSE':
        return ent.center && Number.isFinite(ent.center.x) && Number.isFinite(ent.center.y) ? ent.center : null;
      case 'LINE': {
        const endpoints = getLineEndpoints(ent);
        if (!endpoints) return null;
        return {
          x: (endpoints.start.x + endpoints.end.x) / 2,
          y: (endpoints.start.y + endpoints.end.y) / 2,
        };
      }
      case 'LWPOLYLINE':
      case 'POLYLINE':
        return ent.vertices?.find(vertex => Number.isFinite(vertex?.x) && Number.isFinite(vertex?.y)) || null;
      case 'SPLINE': {
        const points = (ent.fitPoints && ent.fitPoints.length) ? ent.fitPoints : (ent.controlPoints || []);
        const valid = points.filter(point => Number.isFinite(point?.x) && Number.isFinite(point?.y));
        return valid[Math.floor(valid.length / 2)] || null;
      }
      default:
        return null;
    }
  }

  // Same as samplePoint but wrapped in try/catch so a malformed entity doesn't
  // crash the caller. Returns null on any error.
  function safeSamplePoint(ent) {
    try {
      return samplePoint(ent);
    } catch (_) {
      return null;
    }
  }

  // Returns the unit vector pointing from point a to point b. Used when
  // comparing edge directions to detect nearly-collinear segments.
  function vectorBetween(a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  }

  // Returns the absolute angle in radians between two direction vectors.
  // Used to measure how sharply two edges diverge at a shared vertex.
  function angleDelta(a, b) {
    const dot = (a.x * b.x) + (a.y * b.y);
    const cross = (a.x * b.y) - (a.y * b.x);
    return Math.abs(Math.atan2(cross, dot));
  }

  // Returns the arc endpoints plus each axis extremum crossed by its CCW
  // sweep. Those are the only points needed for an exact axis-aligned bbox.
  function arcExtremaPoints(ent) {
    if (!ent?.center ||
        !Number.isFinite(ent.center.x) ||
        !Number.isFinite(ent.center.y) ||
        !Number.isFinite(ent.radius) ||
        ent.radius < 0) {
      return [];
    }

    const start = Number.isFinite(ent.startAngle) ? ent.startAngle : 0;
    const rawEnd = Number.isFinite(ent.endAngle) ? ent.endAngle : start;
    const span = normalizeAngleSpan(start, rawEnd, true);
    const sweep = span.end - span.start;

    if (sweep >= TWO_PI - EPS) {
      return [
        { x: ent.center.x - ent.radius, y: ent.center.y },
        { x: ent.center.x + ent.radius, y: ent.center.y },
        { x: ent.center.x, y: ent.center.y - ent.radius },
        { x: ent.center.x, y: ent.center.y + ent.radius },
      ];
    }

    const angles = [span.start, span.end];
    [0, Math.PI / 2, Math.PI, Math.PI * 1.5].forEach(cardinal => {
      let angle = cardinal;
      while (angle < span.start - EPS) angle += TWO_PI;
      if (angle <= span.end + EPS) angles.push(angle);
    });

    return angles.map(angle => ({
      x: ent.center.x + ent.radius * Math.cos(angle),
      y: ent.center.y + ent.radius * Math.sin(angle),
    }));
  }

  // Computes the bounding box of any supported DXF entity type by tessellating
  // or reading its geometry. Used for spatial indexing and layout bounds checks.
  function entityBBox(ent) {
    const xs = [];
    const ys = [];
    switch (ent.type) {
      case 'LWPOLYLINE':
      case 'POLYLINE':
        if (!ent.vertices) return null;
        polylineVerticesToPoints(ent.vertices, isPolylineClosed(ent)).forEach(vertex => { xs.push(vertex.x); ys.push(vertex.y); });
        break;
      case 'LINE': {
        const endpoints = getLineEndpoints(ent);
        if (!endpoints) return null;
        xs.push(endpoints.start.x, endpoints.end.x);
        ys.push(endpoints.start.y, endpoints.end.y);
        break;
      }
      case 'CIRCLE':
        if (!ent.center ||
            !Number.isFinite(ent.center.x) ||
            !Number.isFinite(ent.center.y) ||
            !Number.isFinite(ent.radius) ||
            ent.radius < 0) {
          return null;
        }
        xs.push(ent.center.x - ent.radius, ent.center.x + ent.radius);
        ys.push(ent.center.y - ent.radius, ent.center.y + ent.radius);
        break;
      case 'ARC':
        arcExtremaPoints(ent).forEach(point => {
          xs.push(point.x);
          ys.push(point.y);
        });
        break;
      case 'ELLIPSE':
        ellipseToPoints(ent, false).forEach(point => { xs.push(point.x); ys.push(point.y); });
        break;
      case 'SPLINE':
        splineToPoints(ent).forEach(point => { xs.push(point.x); ys.push(point.y); });
        break;
      default:
        return null;
    }
    if (!xs.length) return null;
    return {
      minX: Math.min(...xs),
      maxX: Math.max(...xs),
      minY: Math.min(...ys),
      maxY: Math.max(...ys),
    };
  }

  // Ensures a polygon point array ends with a copy of the first point (the
  // "closed ring" convention the nesting solver expects) without creating a
  // duplicate if the ring is already closed.
  function closePointRing(points) {
    const ring = dedupePoints(points, true);
    if (!ring.length) return [];
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (!samePoint(first, last)) ring.push({ x: first.x, y: first.y });
    return ring;
  }

  const geometry = {
    EPS,
    TWO_PI,
    LOOP_TOLERANCE,
    pointInPoly,
    dist,
    samePoint,
    isPolylineClosed,
    createEndpointSnapper,
    getLineEndpoints,
    getArcEndpoints,
    pointKey,
    dedupePoints,
    pointSig,
    normalizedClosedPointSignature,
    bboxFromPoints,
    polygonSignedArea,
    normalizeWindingCCW,
    interiorPoint,
    bboxContainsPoint,
    unionBBox,
    normalizeAngleSpan,
    bulgeToArcInfo,
    arcSegmentCount,
    bulgeToPoints,
    ellipseToPoints,
    polylineVerticesToPoints,
    splineToPoints,
    circleToPoints,
    samplePoint,
    safeSamplePoint,
    vectorBetween,
    angleDelta,
    entityBBox,
    closePointRing,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = geometry;
  else global.NestDxfGeometry = geometry;
})(typeof window !== 'undefined' ? window : globalThis);
