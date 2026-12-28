'use strict';

const { recordEdges, plain2d } = require('../dxf-shared-edges');
const { isClosed } = require('./hole-leads');

// Bridges join neighbouring parts with a strip of material, so that a group is
// cut as one outline with one pierce. They run between straight outer edges
// that face each other; the outlines are opened there and joined in a tree.
const MAX_GAP = 30; // mm
const MIN_GAP = 0.1;
const KEEP = 0.5; // mm left between a bridge and the end of its edge
const FACING = -Math.cos(Math.PI / 6);
const PER_PAIR = 8;

const along = (edge, distance) => ({ x: edge.a.x + edge.ux * distance, y: edge.a.y + edge.uy * distance });

// A part's outline as edges in sheet coordinates, counterclockwise.
function readOutline(group, transformPoint) {
  const outlines = group.filter(record => isClosed(record.entity) && plain2d(record.entity)
    && recordEdges(record, transformPoint)?.some(edge => edge.outer));
  if (outlines.length !== 1) return null;
  const [record] = outlines;
  let edges = recordEdges(record, transformPoint).filter(edge => edge.length > 1e-6)
    .map(({ a, b, ux, uy, length, outer, sourceA }) => ({ a, b, ux, uy, length, outer, bulge: Number(sourceA.bulge) || 0, gaps: [] }));
  if (edges.reduce((sum, { a, b }) => sum + a.x * b.y - b.x * a.y, 0) < 0) {
    edges = edges.reverse().map(edge => ({ ...edge, a: edge.b, b: edge.a, ux: -edge.ux, uy: -edge.uy, bulge: -edge.bulge }));
  }
  return { record, edges };
}

// Places between two parts where a bridge could go, the shortest first.
function candidates(first, second, width) {
  const found = [];
  for (const from of first.edges) {
    if (!from.outer || from.length < width + 2 * KEEP) continue;
    for (const to of second.edges) {
      if (!to.outer || from.ux * to.ux + from.uy * to.uy > FACING) continue;
      const place = p => ({ s: (p.x - from.a.x) * from.ux + (p.y - from.a.y) * from.uy,
        d: (p.x - from.a.x) * from.uy - (p.y - from.a.y) * from.ux });
      const near = place(to.b), far = place(to.a); // it runs the other way
      const share = s => (far.s - s) / (far.s - near.s);
      const keep = KEEP * (far.s - near.s) / to.length;
      const lo = Math.max(KEEP, near.s + keep), hi = Math.min(from.length - KEEP, far.s - keep);
      if (hi - lo < width) continue;
      for (const s of new Set([(lo + hi - width) / 2, lo, hi - width])) {
        const ends = [s, s + width].map(at => far.d + (near.d - far.d) * share(at));
        if (Math.min(...ends) < MIN_GAP || Math.max(...ends) > MAX_GAP) continue;
        const here = [s, s + width], there = [share(s + width) * to.length, share(s) * to.length];
        found.push({ first, second, from, to, here, there, gap: Math.max(...ends), room: hi - lo,
          quad: [along(from, here[0]), along(from, here[1]), along(to, there[0]), along(to, there[1])] });
      }
    }
  }
  return found.sort((a, b) => Math.round((a.gap - b.gap) * 100) || b.room - a.room).slice(0, PER_PAIR);
}

// Around a part, and at each bridge around the part behind it.
function trace(part, entry = null) {
  const steps = part.edges.flatMap(edge => [{ edge },
    ...edge.gaps.sort((a, b) => a.span[0] - b.span[0]).map(gap => ({ edge, gap }))]);
  const start = entry ? steps.findIndex(step => step.gap === entry) : 0;
  const order = entry ? [...steps.slice(start + 1), ...steps.slice(0, start)] : steps;
  const points = order.flatMap(({ edge, gap }) => {
    if (!gap) return [{ x: edge.a.x, y: edge.a.y, z: 0, ...(edge.bulge ? { bulge: edge.bulge } : {}) }];
    return [{ ...along(edge, gap.span[0]), z: 0 }, ...trace(gap.part, gap.mate), { ...along(edge, gap.span[1]), z: 0 }];
  });
  if (!entry) return points;
  const { edge } = steps[start];
  return [{ ...along(edge, entry.span[1]), z: 0 }, ...points, { ...along(edge, entry.span[0]), z: 0 }];
}

function bridgeParts(groups, parts, options, transformPoint, space, info) {
  const size = options.bridgeGroup || 0, width = options.bridgeWidth ?? 5;
  if (!Number.isInteger(size) || size < 0 || !Number.isFinite(width) || width < 0.1) throw new Error('Invalid bridges');
  if (size < 2) return;
  const outlines = groups.map((group, owner) => {
    if (options.excludedBridges?.includes(parts[owner].sourceIndex)) return null;
    const outline = readOutline(group, transformPoint);
    if (!outline) return null;
    const ring = parts[owner].placedPolygon, xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
    return { ...outline, owner, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
  }).filter(Boolean);
  const spots = [];
  outlines.forEach((first, i) => {
    for (const second of outlines.slice(i + 1)) {
      const [a, b, c, d] = first.box, [e, f, g, h] = second.box;
      if (e > c + MAX_GAP || g < a - MAX_GAP || f > d + MAX_GAP || h < b - MAX_GAP) continue;
      if ((first.record.entity.layer || '0') !== (second.record.entity.layer || '0')
        || first.record.entity.layerKey !== second.record.entity.layerKey) continue;
      spots.push(...candidates(first, second, width));
    }
  });
  spots.sort((a, b) => Math.round((a.gap - b.gap) * 100) || b.room - a.room);
  const clusters = new Map(outlines.map(outline => [outline, new Set([outline])]));
  const blocked = (edge, [lo, hi]) => edge.gaps.some(({ span }) => lo < span[1] + KEEP && hi > span[0] - KEEP);
  for (const { first, second, from, to, here, there, quad } of spots) {
    const one = clusters.get(first), two = clusters.get(second);
    if (one === two || one.size + two.size > size) continue;
    if (blocked(from, here) || blocked(to, there) || !space.bridge(quad, first.owner, second.owner)) continue;
    const gap = { span: here, part: second }, mate = { span: there, part: first };
    gap.mate = mate; mate.mate = gap;
    from.gaps.push(gap); to.gaps.push(mate);
    for (const outline of two) { one.add(outline); clusters.set(outline, one); }
    info.bridges.push(quad);
  }
  const turn = new Map(info.order.map(({ owner }, i) => [owner, i]));
  for (const cluster of new Set(clusters.values())) {
    if (cluster.size < 2) continue;
    // The joint outline frees all of its parts: cut it after the last one's holes.
    const members = [...cluster].map(({ owner }) => owner).sort((a, b) => turn.get(a) - turn.get(b));
    const [root] = cluster, last = members.at(-1);
    for (const { owner, record } of cluster) groups[owner] = groups[owner].filter(other => other !== record);
    const { start, end, ...entity } = root.record.entity;
    groups[last].push({ ...root.record, owner: last, rotation: 0, tx: 0, ty: 0, bridged: members,
      entity: { ...entity, type: 'LWPOLYLINE', closed: true, shape: true, vertices: trace(root) } });
    info.bridged.push(members);
  }
}

module.exports = { bridgeParts };
