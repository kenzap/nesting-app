'use strict';

const { recordEdges, plain2d } = require('../dxf-shared-edges');

// Lead-ins inside holes and cut-outs. The beam pierces in the scrap of the
// hole and joins its edge along the cut. A hole can be smaller than the lead:
// the lead is then shortened until it fits, down to MIN_REACH.
const MIN_REACH = 0.3; // mm
const SHORTEN = [1, .8, .6, .45, .33, .25, .18, .12, .08, .05];
const ARC_STEP = Math.PI / 48;

const isClosed = ({ type, closed, shape, startAngle, endAngle }) => type === 'CIRCLE' || !!closed || !!shape
  || (type === 'ELLIPSE' && Math.abs(Math.abs((endAngle ?? 2 * Math.PI) - (startAngle ?? 0)) - 2 * Math.PI) < 1e-6);

// The middle of a segment, straight or curved, where the cut runs parallel to
// the segment's chord.
function middle({ sourceA: a, sourceB: b }) {
  const bulge = Number(a.bulge) || 0;
  const dx = b.x - a.x, dy = b.y - a.y, chord = Math.hypot(dx, dy);
  return { x: (a.x + b.x) / 2 + dy * bulge / 2, y: (a.y + b.y) / 2 - dx * bulge / 2, ux: dx / chord, uy: dy / chord };
}

// Points along a segment in source coordinates, without its end.
function flatten({ sourceA: a, sourceB: b }) {
  const bulge = Number(a.bulge) || 0;
  if (!bulge) return [a];
  const sweep = 4 * Math.atan(bulge), steps = Math.max(2, Math.ceil(Math.abs(sweep) / ARC_STEP));
  const k = (1 - bulge * bulge) / (4 * bulge); // center from the chord's middle, in chord lengths
  const cx = (a.x + b.x) / 2 - (b.y - a.y) * k, cy = (a.y + b.y) / 2 + (b.x - a.x) * k;
  return Array.from({ length: steps }, (_, i) => {
    const angle = sweep * i / steps, c = Math.cos(angle), s = Math.sin(angle);
    return { x: cx + c * (a.x - cx) - s * (a.y - cy), y: cy + s * (a.x - cx) + c * (a.y - cy) };
  });
}

function inside(ring, x, y) {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) within = !within;
  }
  return within;
}

function distance(ring, x, y) {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j], dx = ring[i].x - a.x, dy = ring[i].y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(a.x + t * dx - x, a.y + t * dy - y));
  }
  return best;
}

// A closed cut that is not the part's outline: its shape, and where a lead may
// join it, best first. null when its shape cannot be entered (splines, …).
function readHole(record, transformPoint) {
  const { entity, rotation, tx, ty } = record;
  if (!plain2d(entity)) return null;
  let ring, entries;
  if (entity.type === 'CIRCLE') {
    const { center, radius } = entity;
    if (!(radius > 0)) return null;
    const at = angle => ({ x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) });
    ring = Array.from({ length: 96 }, (_, i) => at(i * ARC_STEP));
    entries = Array.from({ length: 8 }, (_, i) => {
      const angle = i * Math.PI / 4;
      return { ...at(angle), ux: -Math.sin(angle), uy: Math.cos(angle), opposite: at(angle + Math.PI) };
    });
  } else {
    const edges = recordEdges(record, transformPoint)?.filter(edge => edge.length > 1e-6);
    if (!edges || edges.length < 2) return null;
    ring = edges.flatMap(flatten);
    entries = edges.map((edge, index) => ({ ...middle(edge), index, edges, straight: !Number(edge.sourceA.bulge), length: edge.length }))
      .sort((a, b) => b.straight - a.straight || b.length - a.length).slice(0, 12);
  }
  const placed = ring.map(p => transformPoint(p, rotation, tx, ty));
  const xs = placed.map(p => p.x), ys = placed.map(p => p.y);
  const box = { xmin: Math.min(...xs), xmax: Math.max(...xs), ymin: Math.min(...ys), ymax: Math.max(...ys) };
  return { record, ring, entries, box, size: Math.min(box.xmax - box.xmin, box.ymax - box.ymin) };
}

// The longest lead up to `length` that fits at an entry, in source coordinates.
// It must stay in the hole and clear of its other walls; `free` checks
// what lies in the hole on the sheet.
function fitLead(hole, entry, length, arc, free) {
  const { ring, record: { rotation, tx, ty } } = hole;
  const full = arc ? 2 * length / Math.PI : length;
  // Longer leads than the hole is wide are pointless to try.
  const longest = Math.min(full, hole.size);
  const sign = inside(ring, entry.x - entry.uy * 1e-3, entry.y + entry.ux * 1e-3) ? 1 : -1;
  const nx = -entry.uy * sign, ny = entry.ux * sign; // into the hole
  for (const share of SHORTEN) {
    const reach = longest * share;
    if (reach < MIN_REACH && share < 1) break;
    const radius = arc ? reach : 0;
    let fits = true;
    for (let i = 0; i < 12 && fits; i++) {
      const left = 1 - i / 12; // 1 where it pierces, 0 at the edge
      const turn = left * Math.PI / 2;
      const back = arc ? radius * Math.sin(turn) : 0;
      const off = arc ? radius * (1 - Math.cos(turn)) : reach * left;
      const x = entry.x + nx * off - entry.ux * back, y = entry.y + ny * off - entry.uy * back;
      fits = inside(ring, x, y) && distance(ring, x, y) >= off * (arc ? .3 : .5);
    }
    if (!fits) continue;
    const lead = { entry, sign, radius, reach,
      from: { x: entry.x + nx * reach - entry.ux * radius, y: entry.y + ny * reach - entry.uy * radius } };
    if (free(lead, { rotation, tx, ty })) return lead;
  }
  return null;
}

// The hole as one open path: the lead, once around, and back to the entry.
function enterHole({ entity, ...record }, { entry, sign, radius, from }) {
  const start = { x: from.x, y: from.y, z: 0 }, at = { x: entry.x, y: entry.y, z: 0 };
  if (radius) start.bulge = sign * Math.tan(Math.PI / 8);
  let around;
  if (entry.opposite) around = [{ ...at, bulge: 1 }, { ...entry.opposite, z: 0, bulge: 1 }, at];
  else {
    const { edges, index } = entry, cut = edges[index].sourceA;
    const half = Math.tan(Math.atan(Number(cut.bulge) || 0) / 2); // of the split segment
    const bend = vertex => (half ? { ...vertex, bulge: half } : vertex);
    around = [bend(at), ...edges.slice(index + 1).map(e => e.sourceA), ...edges.slice(0, index).map(e => e.sourceA),
      bend({ ...cut }), at];
  }
  return { ...record, entity: { ...entity, type: 'LWPOLYLINE', closed: false, shape: false, vertices: [start, ...around] } };
}

module.exports = { isClosed, readHole, fitLead, enterHole, inside };
