'use strict';

// Kerf: the width of material the beam burns away. A part keeps its drawn size
// when its outline is cut half a kerf outside the drawing and its holes half a
// kerf inside. That happens to every part before nesting, so the layout, shared
// cuts, leads, tabs and files all work with the same moved lines.
//
// The lines are moved as what they are: a line stays a line and an arc an arc.
// Only splines and ellipses, whose offset is neither, become fine polylines.
(function defineKerf(root) {
  const inNode = typeof module !== 'undefined' && module.exports;
  const G = inNode ? require('../renderer/utils/dxf-geometry') : root.NestDxfGeometry;
  let library = null;
  // Its browser build is all jsts ships; Node has to hand it an `exports`.
  function jstsLibrary() {
    if (root.jsts || !inNode) return root.jsts;
    if (!library) {
      const source = require('node:fs').readFileSync(require.resolve('jsts/dist/jsts.min.js'), 'utf8');
      new Function('exports', 'module', source)(library = {}, { exports: library });
    }
    return library;
  }
  const TURN = 2 * Math.PI;
  const JOIN = 0.02; // mm, a gap in the drawing that is still one line
  const EPS = 1e-7;
  // Corners stay sharp up to this many half kerfs from the drawn corner; a
  // sharper one is rounded, or it would grow a long spike.
  const MITRE = 4;

  const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
  const dot = (a, b) => a.x * b.x + a.y * b.y;
  const cross = (a, b) => a.x * b.y - a.y * b.x;
  const move = (p, v, k) => ({ x: p.x + v.x * k, y: p.y + v.y * k });
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const unit = v => { const l = Math.hypot(v.x, v.y); return { x: v.x / l, y: v.y / l }; };
  const right = v => ({ x: v.y, y: -v.x });
  const turnOf = value => ((value % TURN) + TURN) % TURN;

  // ── Pieces: lines and arcs with a direction ──────────────────

  const line = (a, b) => ({ a, b });
  // `ccw` is the way it runs. `span` is always positive.
  function arc(a, b, c, r, ccw, span) { return { a, b, c, r, ccw, span }; }
  const angleOf = (c, p) => Math.atan2(p.y - c.y, p.x - c.x);
  const spanOf = (p, a = p.a, b = p.b) => turnOf(p.ccw ? angleOf(p.c, b) - angleOf(p.c, a) : angleOf(p.c, a) - angleOf(p.c, b));
  const reversed = p => ({ ...p, a: p.b, b: p.a, ...(p.c ? { ccw: !p.ccw } : {}) });
  function tangent(p, at) {
    if (!p.c) return unit(sub(p.b, p.a));
    const out = unit(sub(at, p.c));
    return p.ccw ? { x: -out.y, y: out.x } : { x: out.y, y: -out.x };
  }
  function pointsOn(p) {
    if (!p.c) return [p.a];
    const steps = Math.max(1, G.arcSegmentCount(p.r, p.span, 1, Math.PI / 24));
    const from = angleOf(p.c, p.a), way = p.ccw ? 1 : -1;
    return Array.from({ length: steps }, (_, i) => (i === 0 ? p.a : {
      x: p.c.x + p.r * Math.cos(from + way * p.span * i / steps), y: p.c.y + p.r * Math.sin(from + way * p.span * i / steps),
    }));
  }
  const sampled = ring => ring.flatMap(pointsOn);
  const areaOf = points => G.polygonSignedArea(points);

  // ── Moving a ring ────────────────────────────────────────────

  function shift(p, d) {
    if (!p.c) {
      const n = right(unit(sub(p.b, p.a)));
      return line(move(p.a, n, d), move(p.b, n, d));
    }
    const r = p.ccw ? p.r + d : p.r - d;
    if (r <= EPS) return null;
    const at = q => move(p.c, unit(sub(q, p.c)), r);
    return arc(at(p.a), at(p.b), p.c, r, p.ccw, p.span);
  }

  // Where the endless line or full circle of `p` meets that of `q`.
  function meets(p, q) {
    if (!p.c && !q.c) {
      const u = sub(p.b, p.a), v = sub(q.b, q.a), k = cross(u, v);
      if (Math.abs(k) < 1e-12 * Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y)) return [];
      return [move(p.a, u, cross(sub(q.a, p.a), v) / k)];
    }
    if (p.c && q.c) {
      const d = dist(p.c, q.c);
      if (d < EPS || d > p.r + q.r || d < Math.abs(p.r - q.r)) return [];
      const u = unit(sub(q.c, p.c)), along = (d * d + p.r * p.r - q.r * q.r) / (2 * d);
      const h = Math.sqrt(Math.max(0, p.r * p.r - along * along)), foot = move(p.c, u, along);
      return [move(foot, right(u), h), move(foot, right(u), -h)];
    }
    const [l, c] = p.c ? [q, p] : [p, q];
    const u = unit(sub(l.b, l.a)), foot = move(l.a, u, dot(sub(c.c, l.a), u));
    const rest = c.r * c.r - dist(foot, c.c) ** 2;
    if (rest < 0) return [];
    return [move(foot, u, Math.sqrt(rest)), move(foot, u, -Math.sqrt(rest))];
  }

  // Joins the moved pieces of a counterclockwise ring again; positive `d`
  // moves outward. Null when they no longer form one simple ring.
  function moveRing(ring, d) {
    let pieces = ring.map(p => ({ from: p, to: shift(p, d) })).filter(p => p.to);
    while (pieces.length > 1) {
      const n = pieces.length;
      const joints = pieces.map((p, i) => joint(p, pieces[(i + 1) % n], d));
      const next = pieces.map(({ to }, i) => {
        const before = joints[(i + n - 1) % n], after = joints[i];
        if (!before || !after) return null;
        const a = before.round ? before.round.b : before.at, b = after.round ? after.round.a : after.at;
        if (!to.c) return dot(sub(b, a), sub(to.b, to.a)) > EPS * dist(to.a, to.b) ? line(a, b) : null;
        const span = spanOf(to, a, b);
        // Its ends have passed each other.
        if (span < EPS || span > Math.PI + to.span / 2 + EPS) return null;
        return arc(a, b, to.c, to.r, to.ccw, span);
      });
      if (next.every(Boolean)) {
        return pieces.flatMap(({ from }, i) => [{ ...next[i], from, source: from.source },
          ...(joints[i].round ? [{ ...joints[i].round, from, source: from.source, join: true }] : [])]);
      }
      // What a corner has swallowed goes, one at a time: its neighbours meet.
      const gone = next.findIndex(p => !p);
      if (next.filter(p => !p).length === n) return null;
      const lost = next.map((p, i) => (p ? null : i)).filter(i => i !== null)
        .sort((i, j) => lengthOf(pieces[i].from) - lengthOf(pieces[j].from))[0] ?? gone;
      pieces = pieces.filter((_, i) => i !== lost);
    }
    return null;
  }
  const lengthOf = p => (p.c ? p.r * p.span : dist(p.a, p.b));

  function joint({ from: p, to: pt }, { from: q, to: qt }, d) {
    const u = tangent(p, p.b), v = tangent(q, q.a), touching = dist(p.b, q.a) < JOIN;
    if (touching && dist(pt.b, qt.a) < EPS) return { at: pt.b };
    // Two lines through one corner: exact, however flat the corner is.
    const bend = dot(u, v), convex = cross(u, v) * d > 0;
    if (touching && bend > 0.999999) {
      // Smooth: keep the line where it is and let the arc end there.
      if (!pt.c && !qt.c && dist(p.b, q.a) < EPS) {
        const n = right(u), m = right(v);
        return { at: move(p.b, { x: n.x + m.x, y: n.y + m.y }, d / (1 + dot(n, m))) };
      }
      return { at: !pt.c ? pt.b : !qt.c ? qt.a : { x: (pt.b.x + qt.a.x) / 2, y: (pt.b.y + qt.a.y) / 2 } };
    }
    const n = right(u), m = right(v), k = 1 + dot(n, m);
    const guess = k > 1e-3 ? move(p.b, { x: n.x + m.x, y: n.y + m.y }, d / k) : p.b;
    const at = meets(pt, qt).sort((a, b) => dist(a, guess) - dist(b, guess))[0];
    if (convex && touching && (!at || dist(at, p.b) > MITRE * Math.abs(d))) {
      const a = pt.b, b = qt.a, ccw = d > 0;
      const round = arc(a, b, p.b, Math.abs(d), ccw, 0);
      round.span = spanOf(round);
      return { round };
    }
    return at ? { at } : null;
  }

  // No part of the outline may cross another one.
  function isSimple(points) {
    const n = points.length;
    if (n < 3) return false;
    const edges = points.map((a, i) => {
      const b = points[(i + 1) % n];
      return { a, b, i, x1: Math.min(a.x, b.x), x2: Math.max(a.x, b.x), y1: Math.min(a.y, b.y), y2: Math.max(a.y, b.y) };
    }).sort((e, f) => e.x1 - f.x1);
    const side = (a, b, c) => cross(sub(b, a), sub(c, a));
    for (let i = 0; i < n; i++) {
      const e = edges[i];
      for (let j = i + 1; j < n && edges[j].x1 <= e.x2; j++) {
        const f = edges[j], gap = Math.abs(e.i - f.i);
        if (f.y1 > e.y2 || f.y2 < e.y1 || gap === 1 || gap === n - 1) continue;
        if (side(e.a, e.b, f.a) * side(e.a, e.b, f.b) <= 0 && side(f.a, f.b, e.a) * side(f.a, f.b, e.b) <= 0) return false;
      }
    }
    return true;
  }

  // Narrow slots and tight details can split or close: the general offset of
  // the sampled ring. Answers rings of points, and whether some of the shape is
  // narrower than the beam.
  function general(points, d) {
    const jsts = jstsLibrary();
    if (!jsts) return null;
    const { geom, operation } = jsts;
    const factory = new geom.GeometryFactory(), params = new operation.buffer.BufferParameters();
    params.setJoinStyle(operation.buffer.BufferParameters.JOIN_MITRE);
    params.setMitreLimit(MITRE);
    params.setSimplifyFactor?.(1e-4);
    const buffer = (shape, by) => operation.buffer.BufferOp.bufferOp(shape, by, params);
    try {
      let shape = factory.createPolygon(factory.createLinearRing([...points, points[0]].map(p => new geom.Coordinate(p.x, p.y))));
      if (!shape.isValid()) shape = shape.buffer(0);
      const result = buffer(shape, d);
      const rings = [], ringOf = item => item.getCoordinates().map(({ x, y }) => ({ x, y })).slice(0, -1);
      for (let i = 0; i < result.getNumGeometries(); i++) {
        const part = result.getGeometryN(i);
        if (part.isEmpty()) continue;
        rings.push(ringOf(part.getExteriorRing()));
        for (let j = 0; j < part.getNumInteriorRing(); j++) rings.push(ringOf(part.getInteriorRingN(j)));
      }
      const lost = Math.abs(buffer(result, -d).getArea() - shape.getArea());
      return { rings: rings.sort((a, b) => Math.abs(areaOf(b)) - Math.abs(areaOf(a))), narrow: lost > Math.max(1e-3, d * d) };
    } catch {
      return null;
    }
  }

  // ── A nesting outline: rings of [x, y] ───────────────────────

  // A rounded corner no wider than the move becomes a sharp one. Drawn with
  // chords it leaves a speck of tiny edges instead: the two sides next to it
  // meet in one point again, where the cut lines have theirs.
  function sharpCorners(points, d, cutLines) {
    const ends = cutLines.flatMap(e => (e.vertices?.length ? e.vertices : [e.start, e.end])).filter(Boolean);
    const limit = 0.11 * Math.abs(d); // chords of up to 12 degrees
    let ring = points;
    for (let i = 0; i < ring.length; i++) {
      const n = ring.length, at = k => ring[(i + k) % n];
      // at(0)→at(1) is a side; the speck runs from at(1) to at(last).
      if (dist(at(0), at(1)) <= limit) continue;
      let last = 1;
      while (last < n - 2 && dist(at(last), at(last + 1)) <= limit && dist(at(1), at(last + 1)) <= 1.5 * limit) last++;
      if (last === 1 || dist(at(last), at(last + 1)) <= limit) continue;
      const side = line(at(0), at(1)), next = line(at(last), at(last + 1));
      if (cross(sub(side.b, side.a), sub(next.b, next.a)) * d >= 0) continue; // it grew: a real rounding
      const [corner] = meets(side, next);
      if (!corner || dist(corner, side.b) > limit || dist(corner, next.a) > limit
        || !ends.some(p => dist(p, corner) < 1e-3)) continue;
      const speck = new Set(Array.from({ length: last }, (_, k) => at(k + 1)));
      const first = side.b;
      ring = ring.flatMap(p => (p === first ? [corner] : speck.has(p) ? [] : [p]));
      i = -1;
    }
    return ring;
  }

  /**
   * The ring moved by `d`, outward when positive; null when nothing is left.
   * Curves of nesting outlines are straight tangents, which stay tangents.
   * `cutLines` are the moved lines of the drawing, for its exact corners.
   */
  function moveOutline(ring, d, cutLines = []) {
    if (!d) return ring;
    const closed = ring.length > 3 && Math.hypot(ring[0][0] - ring.at(-1)[0], ring[0][1] - ring.at(-1)[1]) < EPS;
    let points = (closed ? ring.slice(0, -1) : ring).map(([x, y]) => ({ x, y }));
    points = points.filter((p, i) => dist(p, points[(i + 1) % points.length]) > EPS);
    if (points.length < 3) return null;
    const clockwise = areaOf(points) < 0;
    if (clockwise) points.reverse();
    const pieces = moveRing(points.map((p, i) => line(p, points[(i + 1) % points.length])), d);
    let moved = pieces?.flatMap(p => {
      if (!p.join) return [p.a];
      // Tangents around a rounded corner, so the outline contains it.
      const steps = Math.max(1, Math.ceil(p.span / (Math.PI / 4))), from = angleOf(p.c, p.a), way = p.ccw ? 1 : -1;
      return [p.a, ...Array.from({ length: steps }, (_, i) => {
        const angle = from + way * p.span * (i + 0.5) / steps, r = p.r / Math.cos(p.span / steps / 2);
        return { x: p.c.x + r * Math.cos(angle), y: p.c.y + r * Math.sin(angle) };
      })];
    });
    if (moved && cutLines.length) moved = sharpCorners(moved, d, cutLines);
    if (!moved || !(areaOf(moved) > 0) || !isSimple(moved)) moved = general(points, d)?.rings[0];
    if (!moved || moved.length < 3) return null;
    if ((areaOf(moved) < 0) !== clockwise) moved.reverse();
    const result = moved.map(p => [p.x, p.y]);
    return closed ? [...result, [...result[0]]] : result;
  }

  // ── The lines of a drawing ───────────────────────────────────

  const xy = p => ({ x: p.x, y: p.y });
  const special = e => e.includesCurveFitVertices || e.includesSplineFitVertices || e.is3dPolyline || e.is3dPolygonMesh
    || e.isPolyfaceMesh || (e.vertices || []).some(v => v.curveFittingVertex || v.splineVertex);

  // Halves the steps of a sampled curve, so the moved line stays within a few microns.
  function curvePoints(entity) {
    if (entity.type === 'ELLIPSE') {
      const { rx, ry, full, startParam, span, at } = G.ellipseGeometry(entity);
      if (rx < EPS || ry < EPS) return [];
      const sweep = full ? TURN : span;
      const steps = 4 * G.arcSegmentCount(Math.max(rx, ry) ** 2 / Math.min(rx, ry), sweep, 24, Math.PI / 36);
      return Array.from({ length: steps + (full ? 0 : 1) }, (_, i) => at(startParam + sweep * i / steps));
    }
    return G.splineToPoints({ ...entity, knotValues: entity.knotValues || entity.knots });
  }

  // The pieces an entity consists of, in its own direction.
  function piecesOf(entity) {
    switch (entity.type) {
      case 'LINE': {
        const ends = G.getLineEndpoints(entity);
        return ends ? [line(xy(ends.start), xy(ends.end))] : [];
      }
      case 'ARC': {
        const ends = G.getArcEndpoints(entity);
        if (!ends || !(entity.radius > 0)) return [];
        const span = turnOf((entity.endAngle || 0) - (entity.startAngle || 0)) || TURN;
        return [arc(xy(ends.start), xy(ends.end), xy(entity.center), entity.radius, true, span)];
      }
      case 'LWPOLYLINE': case 'POLYLINE': {
        const v = entity.vertices || [], n = G.isPolylineClosed(entity) ? v.length : v.length - 1;
        if (special(entity)) return [];
        return Array.from({ length: Math.max(0, n) }, (_, i) => {
          const a = v[i], b = v[(i + 1) % v.length], info = G.bulgeToArcInfo(a, b, a.bulge);
          return info ? arc(xy(a), xy(b), info.center, info.radius, a.bulge > 0, Math.abs(info.theta)) : line(xy(a), xy(b));
        });
      }
      case 'ELLIPSE': case 'SPLINE': {
        const points = curvePoints(entity);
        const whole = entity.type === 'ELLIPSE' ? G.ellipseGeometry(entity).full : !!entity.closed;
        return Array.from({ length: Math.max(0, whole ? points.length : points.length - 1) },
          (_, i) => line(xy(points[i]), xy(points[(i + 1) % points.length])));
      }
      default: return [];
    }
  }

  const isLong = p => (p.c ? p.r > EPS && p.span > EPS : dist(p.a, p.b) > EPS);

  // Closed rings of [{ piece, source }], and the entities drawn twice.
  function ringsOf(entities, isCut) {
    const rings = [], open = [], twins = new Map(), seen = new Map();
    entities.forEach((entity, source) => {
      if (!isCut(entity)) return;
      const pieces = piecesOf(entity).filter(isLong).map(p => ({ ...p, source }));
      if (!pieces.length) return;
      // The same line twice is one line, or no ring could be followed.
      const place = q => `${Math.round(q.x * 1e3)},${Math.round(q.y * 1e3)}`;
      const sign = p => [[p.a, p.b].map(place).sort().join(' '), p.c ? [place(p.c), p.span > Math.PI, p.ccw === (p.a.x < p.b.x || (p.a.x === p.b.x && p.a.y < p.b.y))].join() : ''].join('|');
      if (pieces.length === 1) {
        const key = sign(pieces[0]);
        if (seen.has(key)) { twins.set(source, seen.get(key)); return; }
        seen.set(key, source);
      }
      const first = pieces[0].a, last = pieces.at(-1).b;
      if (pieces.length > 1 && dist(first, last) < JOIN) rings.push(pieces);
      else open.push({ pieces, ends: [first, last] });
    });

    // Follow the open ones from end to end.
    const nodes = [];
    const cells = new Map(), cell = p => [Math.floor(p.x / JOIN), Math.floor(p.y / JOIN)];
    const nodeAt = p => {
      const [x, y] = cell(p);
      let best = null;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const node of cells.get(`${x + i},${y + j}`) || []) {
        if (dist(node, p) < JOIN && (!best || dist(node, p) < dist(best, p))) best = node;
      }
      if (best) return best;
      const node = { ...xy(p), links: new Set() };
      nodes.push(node);
      const key = `${x},${y}`;
      cells.set(key, [...(cells.get(key) || []), node]);
      return node;
    };
    for (const link of open) {
      link.nodes = link.ends.map(nodeAt);
      link.nodes.forEach(node => node.links.add(link));
    }
    // Loose ends are no part of a ring.
    const loose = nodes.filter(node => node.links.size === 1);
    while (loose.length) {
      const node = loose.pop(), [link] = node.links;
      if (!link) continue;
      link.nodes.forEach(other => {
        other.links.delete(link);
        if (other.links.size === 1) loose.push(other);
      });
    }
    const used = new Set();
    for (const start of open) {
      if (used.has(start) || !start.nodes[0].links.has(start)) continue;
      const chain = [], group = [start];
      let link = start, node = start.nodes[1], clean = true;
      used.add(start);
      chain.push(...start.pieces);
      while (node !== start.nodes[0]) {
        if (node.links.size !== 2) { clean = false; break; }
        const next = [...node.links].find(other => other !== link);
        if (!next || used.has(next)) { clean = false; break; }
        used.add(next);
        group.push(next);
        const forward = next.nodes[0] === node;
        chain.push(...(forward ? next.pieces : [...next.pieces].reverse().map(reversed)));
        node = next.nodes[forward ? 1 : 0];
        link = next;
      }
      if (clean && start.nodes[0].links.size === 2 && group.length > 1) rings.push(chain);
    }
    return { rings, twins };
  }

  const vertex = (p, bulge) => ({ x: p.x, y: p.y, z: 0, ...(bulge ? { bulge } : {}) });
  const bulgeOf = p => (p.c ? (p.ccw ? 1 : -1) * Math.tan(p.span / 4) : 0);

  // The moved pieces of one entity, as the entities that replace it.
  function entitiesFor(type, pieces, closed) {
    if (type === 'LINE' || type === 'ARC') {
      return pieces.map(p => {
        if (!p.c) {
          const start = { ...p.a, z: 0 }, end = { ...p.b, z: 0 };
          return { type: 'LINE', start, end, vertices: [start, end] };
        }
        const [from, to] = p.ccw ? [p.a, p.b] : [p.b, p.a], startAngle = turnOf(angleOf(p.c, from));
        return { type: 'ARC', center: { ...p.c, z: 0 }, radius: p.r, startAngle, endAngle: turnOf(angleOf(p.c, to)) };
      });
    }
    // Runs of pieces that still follow each other.
    const runs = [];
    for (const p of pieces) {
      const run = runs.at(-1);
      if (run && dist(run.at(-1).b, p.a) < EPS * 10) run.push(p); else runs.push([p]);
    }
    if (!closed && runs.length > 1 && dist(runs.at(-1).at(-1).b, runs[0][0].a) < EPS * 10) runs[0].unshift(...runs.pop());
    return runs.map(run => ({ type: 'LWPOLYLINE', closed,
      vertices: [...run.map(p => vertex(p.a, bulgeOf(p))), ...(closed ? [] : [vertex(run.at(-1).b)])] }));
  }

  /**
   * Notes on the lines of a part what they become: entity.kerf is the list of
   * entities to cut instead, [] for one that is gone. A line without it stays.
   * `polygon` is the outline of the part, `kerf` the width of the cut, and
   * isCut tells the lines to cut from marks, which stay where they are.
   * Answers { entities, outline, narrow }: whether the outline could be moved,
   * and how many holes or slots are narrower than the cut.
   */
  function moveLines(entities, polygon, kerf, isCut = () => true) {
    const half = kerf / 2, result = entities.map(entity => ({ ...entity }));
    const part = polygon.map(([x, y]) => ({ x, y })), partArea = Math.abs(areaOf(part));
    const box = G.bboxFromPoints(part);
    const { rings, twins } = ringsOf(entities, isCut);
    entities.forEach((entity, source) => {
      if (isCut(entity) && entity.type === 'CIRCLE' && entity.center && entity.radius > 0) rings.push({ circle: entity, source });
    });
    const shapes = rings.map(ring => {
      const points = ring.circle ? G.circleToPoints(ring.circle) : sampled(ring), area = areaOf(points);
      return { ring: area < 0 && !ring.circle ? [...ring].reverse().map(reversed) : ring, points, area: Math.abs(area), box: G.bboxFromPoints(points) };
    }).filter(shape => shape.area > 1e-6).sort((a, b) => b.area - a.area);

    const slack = Math.max(0.05, 0.005 * Math.min(box.maxX - box.minX, box.maxY - box.minY));
    const isOutline = shape => ['minX', 'minY', 'maxX', 'maxY'].every(k => Math.abs(shape.box[k] - box[k]) <= slack)
      && Math.abs(shape.area - partArea) <= Math.max(0.01 * partArea, 0.05);
    const outline = shapes.find(isOutline);
    let narrow = 0;
    for (const shape of shapes) {
      // Every ring around it turns cut-out into part and back.
      const [at] = shape.points;
      const around = shapes.filter(other => other.area > shape.area * (1 + 1e-9) && G.pointInPoly(at.x, at.y, other.points)).length;
      const inPart = outline ? around : around + 1;
      const d = shape === outline || inPart % 2 === 0 ? half : -half;
      const { ring } = shape;
      if (ring.circle) {
        const radius = ring.circle.radius + d;
        if (radius > EPS) result[ring.source].kerf = [{ type: 'CIRCLE', center: ring.circle.center, radius }];
        else narrow++;
        continue;
      }
      const sources = [...new Set(ring.map(p => p.source))];
      const moved = moveRing(ring, d), points = moved && sampled(moved);
      if (moved && areaOf(points) > 0 && isSimple(points)) {
        // A piece went: a tight corner, or a slot that closed.
        if (new Set(moved.map(p => p.from)).size < ring.length && general(shape.points, d)?.narrow) narrow++;
        for (const source of sources) {
          const { type } = entities[source], own = moved.filter(p => p.source === source);
          result[source].kerf = entitiesFor(type, own, sources.length === 1 && !['LINE', 'ARC'].includes(type));
        }
        continue;
      }
      const other = general(shape.points, d);
      if (!other?.rings.length) { narrow++; continue; }
      if (other.narrow) narrow++;
      for (const source of sources) result[source].kerf = [];
      result[sources[0]].kerf = other.rings.map(points => ({ type: 'LWPOLYLINE', closed: true, vertices: points.map(p => vertex(p)) }));
    }
    for (const [source, twin] of twins) if (result[twin].kerf) result[source].kerf = result[twin].kerf;
    const moved = outline && (outline.ring.circle ? result[outline.ring.source] : result[outline.ring[0].source]).kerf;
    return { entities: result, outline: !!moved, narrow };
  }

  // Everything that says where an entity is. The rest (layer, color) stays.
  const GEOMETRY = ['vertices', 'closed', 'shape', 'center', 'radius', 'start', 'end', 'startAngle', 'endAngle', 'angleLength',
    'axisRatio', 'majorAxisEndPoint', 'startParameter', 'endParameter', 'controlPoints', 'fitPoints', 'knotValues',
    'degreeOfSplineCurve', 'startTangent', 'endTangent', 'normalVector', 'periodic', 'rational', 'planar', 'linear', 'weights'];

  // The lines to cut for an entity noted by moveLines.
  function linesToCut({ kerf, ...entity }) {
    if (!kerf) return [entity];
    const rest = { ...entity };
    for (const key of GEOMETRY) delete rest[key];
    return kerf.map(geometry => ({ ...rest, ...geometry }));
  }

  /**
   * One kerf for a run: { width, by } of the sheets' materials, or null.
   * All sheets are nested with the same outlines, so `mixed` lists the widths
   * when they differ. Undefined while there are no sheets.
   */
  function forSheets(kerfs) {
    if (!kerfs.length) return undefined;
    const widths = [...new Set(kerfs.map(kerf => kerf?.width || 0))].sort((a, b) => a - b);
    if (widths.length > 1) return { mixed: widths };
    return widths[0] > 0 ? { width: widths[0], by: kerfs[0].by } : null;
  }

  const api = { moveOutline, moveLines, linesToCut, forSheets };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.NestKerf = api;
})(typeof window !== 'undefined' ? window : globalThis);
