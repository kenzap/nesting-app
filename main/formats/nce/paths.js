'use strict';

const G = require('../../../renderer/utils/dxf-geometry');
const { SCRAP_LAYER } = require('../../utils/cam/skeleton');
const { maxSegments } = require('./writer');

// Turns the lines of a sheet into the cutting paths of an NCE job. NcEditor
// pierces once per path and runs them in the order of the file.

const JOIN = 0.01; // mm, as main/utils/cam/outline.js
const TURN = 2 * Math.PI;
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

class NceError extends Error {
  constructor(code, details) {
    super(`${code} ${Object.values(details || {}).join(' ')}`);
    Object.assign(this, { code, details });
  }
}

// The points of an entity as drawn. A point's bulge is that of the segment
// leading to it, as NCE has it; DXF keeps it at the segment's start.
function entityPoints(entity) {
  const plain = (points, closed) => (closed && points.length ? [...points, points[0]] : points).map(({ x, y }) => ({ x, y }));
  switch (entity.type) {
    case 'LINE': {
      const ends = G.getLineEndpoints(entity);
      return ends ? plain([ends.start, ends.end]) : [];
    }
    case 'ARC': case 'CIRCLE': {
      const { center, radius } = entity, start = entity.type === 'ARC' ? entity.startAngle || 0 : 0;
      const sweep = (((entity.type === 'ARC' ? entity.endAngle || 0 : 0) - start) % TURN + TURN) % TURN || TURN;
      const steps = sweep > Math.PI ? 2 : 1;
      const points = Array.from({ length: steps + 1 }, (_, i) => ({
        x: center.x + radius * Math.cos(start + sweep * i / steps),
        y: center.y + radius * Math.sin(start + sweep * i / steps),
        ...(i ? { bulge: Math.tan(sweep / steps / 4) } : {}),
      }));
      if (sweep === TURN) Object.assign(points[2], { x: points[0].x, y: points[0].y });
      return points;
    }
    case 'POLYLINE': case 'LWPOLYLINE': {
      const vertices = entity.vertices || [], [first] = vertices, last = vertices.at(-1);
      if (vertices.length < 2) return [];
      const points = vertices.map(({ x, y }, i) => ({ x, y, bulge: vertices[i - 1]?.bulge || 0 }));
      if (entity.closed || entity.shape || entity.is3dPolygonMeshClosed) points.push({ x: first.x, y: first.y, bulge: last.bulge || 0 });
      return points;
    }
    case 'ELLIPSE': return plain(G.ellipseToPoints(entity), entity.center && entity.majorAxisEndPoint && G.ellipseGeometry(entity).full);
    case 'SPLINE': return plain(G.splineToPoints({ ...entity, knotValues: entity.knotValues || entity.knots }), entity.closed);
    default: throw new Error(`Unsupported entity in NCE export: ${entity.type}`);
  }
}

// Without steps of no length. Ends that all but meet are closed exactly.
function clean(points) {
  const out = [];
  for (const point of points) {
    if (out.length && distance(out.at(-1), point) < 1e-6) continue;
    out.push(point);
  }
  if (out.length > 2 && distance(out[0], out.at(-1)) < JOIN) Object.assign(out.at(-1), { x: out[0].x, y: out[0].y });
  return out;
}

const isClosed = ({ points }) => points.length > 2 && points[0].x === points.at(-1).x && points[0].y === points.at(-1).y;

function reversed(points) {
  return points.map((_, i) => {
    const { x, y } = points[points.length - 1 - i];
    return { x, y, bulge: i ? -(points[points.length - i].bulge || 0) : 0 };
  });
}

// Open paths of one part and layer that meet end to end become one path, in
// the place of the first. Where three or more meet, all of them end.
function chain(paths) {
  const groups = new Map();
  for (const path of paths) {
    if (isClosed(path) || path.owner === undefined) continue;
    const key = `${path.owner}/${path.layerId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(path);
  }
  const merged = new Set();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const nodes = [], cells = new Map();
    const nodeAt = point => {
      const cx = Math.round(point.x / JOIN), cy = Math.round(point.y / JOIN);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const near = cells.get(`${cx + dx},${cy + dy}`)?.find(node => distance(node.point, point) <= JOIN);
        if (near) return near;
      }
      const node = { point, paths: [] };
      nodes.push(node);
      if (!cells.has(`${cx},${cy}`)) cells.set(`${cx},${cy}`, []);
      cells.get(`${cx},${cy}`).push(node);
      return node;
    };
    for (const path of group) {
      path.ends = [nodeAt(path.points[0]), nodeAt(path.points.at(-1))];
      path.ends.forEach(node => node.paths.push(path));
    }
    for (const path of group) {
      if (merged.has(path)) continue;
      // Forward from its end, then the same from its start.
      for (let side = 0; side < 2; side++) {
        for (;;) {
          const node = path.ends[1];
          const next = node.paths.length === 2 && node.paths.find(other => other !== path && !merged.has(other));
          if (!next) break;
          const forward = next.ends[0] === node;
          const [, ...rest] = forward ? next.points : reversed(next.points);
          path.points = [...path.points, ...rest];
          path.ends = [path.ends[0], next.ends[forward ? 1 : 0]];
          path.ends[1].paths = path.ends[1].paths.map(other => (other === next ? path : other));
          merged.add(next);
        }
        path.points = reversed(path.points);
        path.ends.reverse();
      }
      path.points = clean(path.points);
    }
  }
  return paths.filter(path => !merged.has(path));
}

// Marking lines one after the other, part by part in the order the parts are
// cut. Open lines may run either way. Cuts stay exactly as planned.
function orderMarks(paths, partOrder) {
  const rank = new Map(partOrder.map((owner, i) => [owner, i]));
  const byPart = new Map();
  for (const path of paths) {
    const key = rank.get(path.owner) ?? Infinity;
    if (!byPart.has(key)) byPart.set(key, []);
    byPart.get(key).push(path);
  }
  const result = [];
  let from = { x: 0, y: 0 };
  for (const key of [...byPart.keys()].sort((a, b) => (a === b ? 0 : a - b))) {
    const left = byPart.get(key);
    while (left.length) {
      let best = Infinity, next = 0, turn = false;
      left.forEach(({ points }, i) => {
        const toStart = distance(from, points[0]), toEnd = distance(from, points.at(-1));
        if (Math.min(toStart, toEnd) < best) { best = Math.min(toStart, toEnd); next = i; turn = toEnd < toStart; }
      });
      const [path] = left.splice(next, 1);
      if (turn) path.points = reversed(path.points);
      from = path.points.at(-1);
      result.push(path);
    }
  }
  return result;
}

// A path longer than the format can hold continues as a second one.
function split(path) {
  const { points } = path;
  if (points.length - 1 <= maxSegments) return [path];
  const pieces = [];
  for (let i = 0; i < points.length - 1; i += maxSegments) pieces.push({ ...path, points: points.slice(i, i + maxSegments + 1) });
  return pieces;
}

/**
 * @param records the sheet's lines in the order they run (layers.js expand())
 * @param layers the machine's layers
 * @param presets exportPresets() of shared/profiles/nce.js
 * @param partOrder owners in the order the parts are cut
 */
function sheetPaths(records, { layers, presets, partOrder, material, transformPoint }) {
  if (!presets) throw new NceError('NCE_MACHINE');
  if (presets.mixed) throw new NceError('NCE_MIXED', { material });
  const byId = new Map((layers || []).map(layer => [layer.id, layer]));
  const main = layers?.find(layer => layer.takes === 'cuts');
  const noLayer = new Set(), noPreset = new Set(), paths = [];
  for (const record of records) {
    const { entity, owner, rotation = 0, tx = 0, ty = 0 } = record;
    // Cuts through the leftover sheet run like the parts' own.
    const layer = byId.get(record.layerId) || (entity.layer === SCRAP_LAYER.name ? main : null);
    if (!layer) { noLayer.add(entity.layer || '0'); continue; }
    const slot = presets.slots[layer.id];
    if (slot === undefined) { noPreset.add(layer.name); continue; }
    const points = clean(entityPoints(entity).map(point => ({ ...transformPoint(point, rotation, tx, ty), bulge: point.bulge || 0 })));
    if (points.length > 1) paths.push({ slot, layerId: layer.id, cuts: layer.cuts, owner, points });
  }
  if (noLayer.size) throw new NceError('NCE_LAYER', { layers: [...noLayer].join(', ') });
  if (noPreset.size) throw new NceError('NCE_PRESET', { layers: [...noPreset].join(', '), material });
  if (!presets.template) throw new NceError('NCE_PRESET', { layers: [...byId.values()].map(l => l.name).join(', '), material });
  if (!presets.template.header) throw new NceError('NCE_TEMPLATE', { name: presets.template.name });
  // Records come layer by layer, in the order the layers run.
  const runs = [];
  for (const path of chain(paths)) {
    if (runs.at(-1)?.layerId !== path.layerId) runs.push({ layerId: path.layerId, cuts: path.cuts, paths: [] });
    runs.at(-1).paths.push(path);
  }
  return runs.flatMap(run => (run.cuts ? run.paths : orderMarks(run.paths, partOrder))).flatMap(split);
}

module.exports = { sheetPaths, entityPoints };
