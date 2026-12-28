'use strict';

const { planSkeleton, SCRAP_LAYER } = require('./skeleton');
const { planContours } = require('./contours');
const { outerRecords } = require('./outline');
const { inside } = require('./hole-leads');

const MARK_LAYER = { name: 'CAM_MARKS', color: '#16B8A3' };

function orderParts(parts, { order, sequence = [] }) {
  const queue = parts.map(({ placedPolygon, sourceIndex }, owner) => {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const [x, y] of placedPolygon) {
      x1 = Math.min(x1, x); x2 = Math.max(x2, x);
      y1 = Math.min(y1, y); y2 = Math.max(y2, y);
    }
    return { owner, sourceIndex, x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
  });
  if (order === 'left') return queue.sort((a, b) => a.x - b.x || a.y - b.y);
  if (order === 'manual') {
    const rank = new Map(sequence.map((id, i) => [id, i]));
    return queue.sort((a, b) => (rank.get(a.sourceIndex) ?? Infinity) - (rank.get(b.sourceIndex) ?? Infinity));
  }
  if (order !== 'nearest' && order !== 'spread') return queue;
  const result = [];
  let from = { x: 0, y: 0 };
  while (queue.length) {
    let best = Infinity, next = 0;
    for (let i = 0; i < queue.length; i++) {
      const score = ((queue[i].x - from.x) ** 2 + (queue[i].y - from.y) ** 2)
        * (order === 'spread' && result.length ? -1 : 1);
      if (score < best) { best = score; next = i; }
    }
    [from] = queue.splice(next, 1);
    result.push(from);
  }
  return result;
}

// A part in another one's cut-out must be cut before anything of that part:
// once the cut-out or the outline is free, the small part can move or drop.
// Applies to every order, and moves such a part up only as far as needed.
function nestedFirst(queue, parts) {
  const shapes = parts.map(({ placedPolygon }) => {
    const xs = placedPolygon.map(p => p[0]), ys = placedPolygon.map(p => p[1]);
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    return { ring: placedPolygon.map(([x, y]) => ({ x, y })), box, area: (box[2] - box[0]) * (box[3] - box[1]) };
  });
  const within = (a, b) => a.area < b.area && a.box[0] >= b.box[0] && a.box[1] >= b.box[1]
    && a.box[2] <= b.box[2] && a.box[3] <= b.box[3] && a.ring.every(({ x, y }) => inside(b.ring, x, y));
  const result = [], done = new Set(), nested = new Set();
  const visit = part => {
    if (done.has(part)) return;
    done.add(part);
    for (const other of queue) {
      if (other === part || !within(shapes[other.owner], shapes[part.owner])) continue;
      nested.add(other);
      visit(other);
    }
    result.push(part);
  };
  queue.forEach(visit);
  return { order: result, nested: nested.size };
}

function planSheet(records, parts, frame, options, transformPoint, makeLabel) {
  const info = { leads: [], missedHoles: [], bridges: [], bridged: [], tabs: [], requestedLeads: 0, requestedTabs: 0, marks: 0,
    ...nestedFirst(orderParts(parts, options), parts) };
  const groups = parts.map(() => []);
  const marks = [];
  for (const record of records) {
    if ((record.entity.layer || '0') === record.engravingLayer) marks.push(record);
    else groups[record.owner].push(record);
  }
  // On unless switched off: a part cut free first can shift.
  if (options.holesFirst !== false) {
    groups.forEach((group, i) => {
      if (group.length < 2) return;
      const outer = outerRecords(group, transformPoint);
      // Nothing recognized as the outline: keep the drawing's own order.
      if (outer.size) groups[i] = [...group.filter(record => !outer.has(record)), ...outer];
    });
  }
  planContours(groups, parts, frame, options, transformPoint, info);

  // The leftover sheet comes last. Leads and bridges are kept clear as well.
  const { obstacles = [], ...rest } = info;
  const sample = curve => (curve.r ? [curve.start, curve.middle(), curve.end] : [curve.start, curve.end]).map(p => [p.x, p.y]);
  const skeleton = planSkeleton([...parts.map(p => p.placedPolygon), ...info.bridges.map(quad => quad.map(p => [p.x, p.y]))],
    obstacles.map(sample), frame, options);
  const scrap = skeleton.lines.map(([start, end]) => ({ rotation: 0, tx: 0, ty: 0,
    entity: { type: 'LINE', layer: SCRAP_LAYER.name, svgColor: SCRAP_LAYER.color, start, end, vertices: [start, end] } }));

  const custom = ['number', 'name'].includes(options.marks);
  if (custom) {
    const height = options.markHeight ?? 5;
    if (!Number.isFinite(height) || height < 0.1) throw new Error('Invalid mark height');
    for (const part of parts) {
      const text = options.marks === 'number' ? String(part.sourceIndex + 1) : part.label;
      const strokes = makeLabel(text, MARK_LAYER.name, part, height);
      if (strokes.length) info.marks++;
      for (const entity of strokes) marks.push({ entity: { ...entity, svgColor: MARK_LAYER.color },
        owner: parts.indexOf(part), engravingLayer: MARK_LAYER.name, rotation: 0, tx: 0, ty: 0 });
    }
  }
  return { records: marks.concat(info.order.flatMap(p => groups[p.owner]), scrap), info: { ...rest, marks: info.marks, skeleton },
    layers: [...(custom ? [MARK_LAYER] : []), ...(scrap.length ? [SCRAP_LAYER] : [])], replaceLabels: custom || options.marks === 'off' };
}

module.exports = { planSheet };
