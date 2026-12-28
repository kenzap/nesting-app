'use strict';

const F = require('@flatten-js/core');
const { outerRecords } = require('./outline');
const { isClosed, readHole, fitLead, enterHole, inside } = require('./hole-leads');
const { bridgeParts } = require('./bridges');
const { recordEdges, pointAt, sourcePoint, splitRecord, CONTACT_TOLERANCE } = require('../dxf-shared-edges');

const point = p => F.point(p.x, p.y);
const polygon = ring => new F.Polygon(ring.map(([x, y]) => F.point(x, y)));
const touches = (shape, segment) => !shape.box.not_intersect(segment.box)
  && (shape.contains(segment.start) || shape.contains(segment.end) || segment.intersect(shape).length > 0);

// Conservative: a neighbour's envelope (even an interior pocket) blocks
// modifications. Tabs must not interrupt a common cut retained by either part.
function clearance(parts, frame) {
  const outlines = parts.map(p => polygon(p.placedPolygon));
  // Solver outlines can be rounded by a few microns relative to the DXF.
  const guard = CONTACT_TOLERANCE + 0.005;
  const stock = frame?.stock && polygon(frame.stock.outline);
  const voids = (frame?.stock?.voids || []).map(polygon);
  // Leads and bridge sides so far. An arc works out its box on every access.
  const leads = [], boxes = [];
  const reserve = curve => { leads.push(curve); boxes.push(curve.box); };
  const crosses = (curve, box = curve.box) => boxes.some((other, i) => box.xmin <= other.xmax && box.xmax >= other.xmin
    && box.ymin <= other.ymax && box.ymax >= other.ymin && curve.intersect(leads[i]).length);
  function clear(segment, owner) {
    const b = segment.box;
    const nearby = new F.Box(b.xmin - guard, b.ymin - guard, b.xmax + guard, b.ymax + guard);
    return !outlines.some((p, i) => i !== owner && !p.box.not_intersect(nearby)
      && (touches(p, segment) || segment.distanceTo(p)[0] <= guard))
      && !crosses(segment, b);
  }
  function lead(owner, edge, distance, length, arc) {
    if (!frame) return null;
    const at = pointAt(edge, distance);
    const radius = arc ? 2 * length / Math.PI : 0;
    const reach = radius || length;
    for (const sign of [-1, 1]) {
      // The final tangent follows the contour, regardless of winding.
      const offset = F.point(at.x - sign * edge.uy * reach, at.y + sign * edge.ux * reach);
      const angle = Math.atan2(-edge.uy, -edge.ux);
      const curve = arc ? F.arc(offset, radius, angle, angle + sign * Math.PI / 2, sign > 0)
        : F.segment(offset, point(at));
      const { start, box } = curve;
      const inset = frame.margin || 0;
      if (box.xmin < frame.minX + inset || box.xmax > frame.maxX - inset
        || box.ymin < frame.minY + inset || box.ymax > frame.maxY - inset) continue;
      const own = outlines[owner];
      if (own.contains(start) || own.contains(curve.middle())
        || curve.intersect(own).some(p => Math.hypot(p.x - at.x, p.y - at.y) > guard)) continue;
      if (stock && (!stock.contains(curve) || voids.some(v => touches(v, curve)))) continue;
      if (!clear(curve, owner)) continue;
      return { curve, at, distance, edge, sign, radius, reach };
    }
    return null;
  }
  // A bridge must lie on free material between its two parts.
  function bridge(quad, ...owners) {
    const [a, b, c, d] = quad.map(point);
    const shape = polygon(quad.map(p => [p.x, p.y]));
    const mid = (p, q) => F.point((p.x + q.x) / 2, (p.y + q.y) / 2);
    const sides = [F.segment(a, d), F.segment(b, c), F.segment(mid(a, b), mid(c, d))];
    if (stock && !sides.every(side => stock.contains(side))) return false;
    if (voids.some(v => sides.some(side => touches(v, side)) || v.vertices.some(p => shape.contains(p)))) return false;
    if (outlines.some((p, i) => !owners.includes(i) && !p.box.not_intersect(shape.box)
      && (sides.some(side => touches(p, side) || side.distanceTo(p)[0] <= guard) || p.vertices.some(v => shape.contains(v))))) return false;
    // Its ends rest on its own parts; the rest must not run through them.
    const inner = sides.map(({ start, end }) => {
      const trim = 2 * guard / Math.hypot(end.x - start.x, end.y - start.y);
      const at = t => F.point(start.x + (end.x - start.x) * t, start.y + (end.y - start.y) * t);
      return F.segment(at(trim), at(1 - trim));
    });
    if (owners.some(owner => inner.some(side => touches(outlines[owner], side)))) return false;
    if (sides.some(side => crosses(side))) return false;
    sides.forEach(reserve);
    return true;
  }
  // A lead in a hole meets nothing of the parts around it, only what is nested
  // in the hole itself.
  function hole(owner, { box, ...shape }, entry, length, arc, transformPoint) {
    if (!frame) return null;
    const nested = outlines.filter((p, i) => i !== owner && p.box.xmin >= box.xmin - guard && p.box.xmax <= box.xmax + guard
      && p.box.ymin >= box.ymin - guard && p.box.ymax <= box.ymax + guard);
    const near = voids.filter(v => v.box.xmin < box.xmax && v.box.xmax > box.xmin && v.box.ymin < box.ymax && v.box.ymax > box.ymin);
    let curve, at;
    const found = fitLead(shape, entry, length, arc, (lead, { rotation, tx, ty }) => {
      const from = transformPoint(lead.from, rotation, tx, ty);
      at = transformPoint(entry, rotation, tx, ty);
      if (lead.radius) {
        const nx = -entry.uy * lead.sign * lead.radius, ny = entry.ux * lead.sign * lead.radius;
        // Turns from the pierce point to the entry around the middle of the arc.
        const c = transformPoint({ x: entry.x + nx, y: entry.y + ny }, rotation, tx, ty);
        const angle = Math.atan2(at.y - c.y, at.x - c.x);
        curve = F.arc(point(c), lead.radius, angle - lead.sign * Math.PI / 2, angle, lead.sign > 0);
      } else curve = F.segment(point(from), point(at));
      return !nested.some(p => touches(p, curve) || curve.distanceTo(p)[0] <= guard)
        && !near.some(v => touches(v, curve))
        && !crosses(curve);
    });
    if (!found) return null;
    const { rotation } = shape.record, c = Math.cos(rotation * Math.PI / 180), s = Math.sin(rotation * Math.PI / 180);
    return { ...found, curve, at, edge: { ux: c * entry.ux - s * entry.uy, uy: s * entry.ux + c * entry.uy } };
  }
  return { clear, lead, hole, bridge, reserve, reserved: leads };
}

function addLead(record, runs, lead, tabbed) {
  const { edge, distance, sign, radius, reach } = lead;
  const entry = sourcePoint(edge, distance);
  const dx = (edge.sourceB.x - edge.sourceA.x) / edge.length;
  const dy = (edge.sourceB.y - edge.sourceA.y) / edge.length;
  const from = { x: entry.x - sign * reach * dy - radius * dx,
    y: entry.y + sign * reach * dx - radius * dy };
  if (radius) from.bulge = sign * Math.tan(Math.PI / 8);
  // Start at the end of a gap, or rotate a closed contour to the chosen entry.
  if (tabbed) {
    const run = runs.find(r => {
      const p = r.entity.vertices[0];
      return Math.hypot(p.x - entry.x, p.y - entry.y) < 1e-7;
    });
    if (!run) throw new Error('Missing lead entry');
    run.entity = { ...run.entity, type: 'LWPOLYLINE', vertices: [from, ...run.entity.vertices] };
    return [run, ...runs.filter(r => r !== run)];
  }
  const vertices = record.entity.vertices;
  const i = vertices.indexOf(edge.sourceA);
  return [{ ...record, entity: { ...record.entity, type: 'LWPOLYLINE', closed: false, shape: false,
    vertices: [from, entry, ...vertices.slice(i + 1), ...vertices.slice(0, i + 1), entry] } }];
}

// Compare entry positions in the original part's coordinates, including
// polygon-only exports whose records already contain sheet coordinates.
function entryKey(part, edge, distance) {
  return pointKey(part, pointAt(edge, distance), edge);
}

function pointKey(part, p, edge) {
  const angle = part.rotation * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const x = p.x - part.tx, y = p.y - part.ty;
  return [c * x + s * y, c * y - s * x, c * edge.ux + s * edge.uy, c * edge.uy - s * edge.ux]
    .map(value => Math.round(value * 1e6)).join(':');
}

function chooseLeads(copies, parts, space, info) {
  let best = [];
  // Prefer one shared entry for every copy. If none fits all, keep the
  // largest compatible subset and report the remaining copies as skipped.
  for (const candidates of copies.values()) {
    if (candidates.length <= best.length) continue;
    const trial = [];
    for (const { owner, path, fit } of candidates) {
      const lead = fit();
      if (!lead || trial.some(other => !lead.curve.box.not_intersect(other.lead.curve.box)
        && lead.curve.intersect(other.lead.curve).length)) continue;
      trial.push({ owner, path, lead });
    }
    if (trial.length > best.length) best = trial;
  }
  for (const { owner, path, lead } of best) {
    space.reserve(lead.curve);
    path.lead = lead;
    const box = path.hole?.box || polygon(parts[owner].placedPolygon).box;
    // Where it pierces, where it joins the outline, the arc between them, and
    // what the canvas needs to draw it: cut direction and the part's narrow side.
    info.leads.push([lead.curve.start, lead.at,
      lead.radius ? { radius: lead.radius, sweep: lead.sign < 0 ? 1 : 0 } : null,
      { sourceIndex: parts[owner].sourceIndex, dx: lead.edge.ux, dy: lead.edge.uy,
        size: Math.min(box.xmax - box.xmin, box.ymax - box.ymin), ...(path.hole ? { hole: true } : {}) }]);
  }
}

// Which edges are free outer edges, and of which part. The sides of a bridge
// are not: a lead or tab there would weaken it.
function outlineEdges(record, owner, parts, transformPoint) {
  const edges = recordEdges(record, transformPoint);
  edges?.forEach(edge => { edge.owner = owner; });
  if (record.bridged) {
    for (const member of record.bridged) {
      recordEdges({ ...record, outerContour: parts[member].placedPolygon }, transformPoint).forEach((edge, i) => {
        if (edge.outer) Object.assign(edges[i], { outer: true, owner: member });
      });
    }
  }
  return edges;
}

function planContours(groups, parts, frame, options, transformPoint, info) {
  const length = options.leadType === 'none' ? 0 : options.leadLength ?? 0;
  if (!['straight', 'arc', 'none'].includes(options.leadType ?? 'straight')) throw new Error('Invalid lead type');
  const count = options.tabCount || 0;
  const width = options.tabWidth ?? 1;
  if (!Number.isInteger(count) || count < 0 || count > 4 || !Number.isFinite(width) || width < 0.1
    || !Number.isFinite(length) || length < 0) throw new Error('Invalid CAM dimensions');
  if (!length && !count && !options.bridgeGroup) return;
  const arc = options.leadType === 'arc';
  const space = clearance(parts, frame);
  bridgeParts(groups, parts, options, transformPoint, space, info);
  const bridgedInto = new Map(info.bridged.flatMap(members => members.map(owner => [owner, members.at(-1)])));
  const families = new Map();
  const prepared = groups.map((group, owner) => {
    // Bridged parts share one outline, with the last of them.
    const joined = bridgedInto.has(owner), carries = !joined || bridgedInto.get(owner) === owner;
    const members = joined ? info.bridged.find(list => list.includes(owner)) : [owner];
    const wanted = !carries || members.some(id => options.excludedTabs?.includes(parts[id].sourceIndex)) ? 0 : count;
    info.requestedTabs += wanted;
    if (length && carries) info.requestedLeads++;
    const paths = group.map(record => ({ record, edges: outlineEdges(record, owner, parts, transformPoint), tabs: [] }));
    const candidates = !carries ? [] : paths.flatMap(path => (path.edges || []).filter(edge => edge.outer)
      .map(edge => ({ path, edge }))).sort((a, b) => b.edge.length - a.edge.length);
    let placed = 0;
    for (const { path, edge } of candidates) {
      if (placed >= wanted) break;
      if (edge.length < width + 1) continue;
      const lo = (edge.length - width) / 2, hi = lo + width;
      const a = pointAt(edge, lo), b = pointAt(edge, hi);
      if (!space.clear(F.segment(point(a), point(b)), edge.owner)) continue;
      edge.remaining = [[0, lo], [hi, edge.length]];
      path.tabs.push({ edge, distance: hi });
      info.tabs.push([a, b]);
      placed++;
    }
    if (placed < wanted) info.missedTabs.push(...members.map(id => parts[id].sourceIndex));
    if (length) {
      const family = joined ? `bridged:${owner}` : options.matchIdentical ? parts[owner].copyKey ?? owner : owner;
      if (!families.has(family)) families.set(family, new Map());
      const entries = families.get(family);
      for (const { path, edge } of candidates) {
        const { entity } = path.record;
        if (!(entity.closed || entity.shape) || edge.length < 1) continue;
        const entry = path.tabs.find(tab => tab.edge === edge);
        if (path.tabs.length && !entry) continue;
        const distance = entry?.distance ?? edge.length / 2;
        const key = entryKey(parts[owner], edge, distance);
        if (!entries.has(key)) entries.set(key, []);
        const copies = entries.get(key);
        if (copies.at(-1)?.owner !== owner) copies.push({ owner, path,
          fit: () => space.lead(edge.owner, edge, distance, length, arc) });
      }
    }
    if (length && options.leadHoles) holeEntries(paths, owner);
    return paths;
  });
  for (const entries of families.values()) chooseLeads(entries, parts, space, info);
  for (const path of prepared.flat()) {
    if (!path.missable || path.lead) continue;
    const { xmin, xmax, ymin, ymax } = path.hole.box;
    info.missedHoles.push({ x: (xmin + xmax) / 2, y: (ymin + ymax) / 2, radius: path.hole.size / 2,
      sourceIndex: parts[path.record.owner].sourceIndex });
  }
  function holeEntries(paths, owner) {
    const outer = outerRecords(paths.map(({ record }) => record), transformPoint);
    const closed = paths.filter(({ record }) => isClosed(record.entity) && !outer.has(record));
    const holes = closed.map(path => ({ path, hole: readHole(path.record, transformPoint) }));
    for (const { path, hole } of holes) {
      // Material inside a cut-out (an island) is no scrap to pierce.
      const [p] = hole?.ring || [];
      if (p && holes.some(other => other.hole && other.hole !== hole && inside(other.hole.ring, p.x, p.y))) continue;
      info.requestedLeads++;
      if (!hole) continue;
      Object.assign(path, { hole, missable: true });
      const { rotation, tx, ty } = path.record;
      const cos = Math.cos(rotation * Math.PI / 180), sin = Math.sin(rotation * Math.PI / 180);
      const keyed = hole.entries.map(entry => ({ entry, key: pointKey(parts[owner], transformPoint(entry, rotation, tx, ty),
        { ux: cos * entry.ux - sin * entry.uy, uy: sin * entry.ux + cos * entry.uy }) }));
      // The same hole of every copy has the same entries.
      const family = `hole:${options.matchIdentical ? parts[owner].copyKey ?? owner : owner}:${keyed.map(({ key }) => key).sort()[0]}`;
      if (!families.has(family)) families.set(family, new Map());
      const entries = families.get(family);
      for (const { entry, key } of keyed) {
        if (!entries.has(key)) entries.set(key, []);
        const copies = entries.get(key);
        if (copies.at(-1)?.owner !== owner) copies.push({ owner, path, fit: () => space.hole(owner, hole, entry, length, arc, transformPoint) });
      }
    }
  }
  info.obstacles = space.reserved;
  prepared.forEach((paths, owner) => {
    groups[owner] = paths.flatMap(path => {
      if (path.hole) return path.lead ? enterHole(path.record, path.lead) : path.record;
      const runs = path.tabs.length ? splitRecord(path.record, path.edges) : [path.record];
      return path.lead ? addLead(path.record, runs, path.lead, path.tabs.length > 0) : runs;
    });
  });
}

module.exports = { planContours };
