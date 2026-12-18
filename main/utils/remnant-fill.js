'use strict';

// Nesting into remnants (shared/remnants.js): the material left on a
// remnant becomes the "hole" of the native cutout mode (--cutout, the one
// that fills part holes), which takes one simple polygon. The voids that sit
// inside the material are joined to its edge by a thin slit first, and each
// separate piece of material is filled on its own.
const Flatten = require('@flatten-js/core');

const { point, Polygon, BooleanOperations } = Flatten;
const { transform } = require('../../shared/cutout-packages');
const SLIT = 0.2;
const EDGE = 2;
const GAP = 1;
const MAX_POINTS = 1024;
const MAX_PLACEMENTS = 64;

const ringOf = face => face.edges.map(edge => [edge.start.x, edge.start.y]);
const signedArea = ring => ring.reduce((sum, [x1, y1], i) => {
  const [x2, y2] = ring[(i + 1) % ring.length];
  return sum + x1 * y2 - x2 * y1;
}, 0) / 2;
const ringArea = ring => Math.abs(signedArea(ring));
// Counter-clockwise, or Flatten reads the ring as a hole.
const polygonOf = ring => new Polygon((signedArea(ring) < 0 ? [...ring].reverse() : ring).map(([x, y]) => point(x, y)));

function bounds(ring) {
  const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function subtract(material, ring) {
  try {
    return BooleanOperations.subtract(material, polygonOf(ring));
  } catch {
    return material; // ponytail: a ring Flatten cannot cut is skipped; the cutout check still keeps parts off it
  }
}

// The faces of one piece of material: its outer edge first, then the voids
// inside it.
function islands(material) {
  return material.splitToIslands().map(island => {
    const faces = [...island.faces].map(ringOf).filter(ring => ring.length >= 3)
      .sort((a, b) => ringArea(b) - ringArea(a));
    return faces;
  }).filter(faces => faces.length && ringArea(faces[0]) > 1);
}

// Slits, nearest edge first, from the void's outermost point on its side nearest the edge,
// straight out to the edge of the material (starting on the void itself:
// from its middle it could miss it, e.g. through the open side of a C).
function slitsFor(ring, box) {
  const b = bounds(ring);
  const at = pick => ring.reduce((best, p) => (pick(p) < pick(best) ? p : best));
  const s = SLIT / 2, into = 0.5;
  const [lx, ly] = at(p => p[0]), [rx, ry] = at(p => -p[0]), [dx, dy] = at(p => p[1]), [ux, uy] = at(p => -p[1]);
  const options = [
    [b.minY - box.minY, [[dx - s, box.minY - 1], [dx + s, box.minY - 1], [dx + s, dy + into], [dx - s, dy + into]]],
    [box.maxY - b.maxY, [[ux - s, uy - into], [ux + s, uy - into], [ux + s, box.maxY + 1], [ux - s, box.maxY + 1]]],
    [b.minX - box.minX, [[box.minX - 1, ly - s], [lx + into, ly - s], [lx + into, ly + s], [box.minX - 1, ly + s]]],
    [box.maxX - b.maxX, [[rx - into, ry - s], [box.maxX + 1, ry - s], [box.maxX + 1, ry + s], [rx - into, ry + s]]],
  ];
  return options.sort((a, c) => a[0] - c[0]).map(([, slit]) => slit);
}

// The material less one ring made `gap` wider (a copy shifted each way).
// A part cut right by the edge leaves a strip too thin to hold anything (it
// breaks off, and the cutout mode cannot work around it): the ring reaches
// past the edge.
function cutAway(material, ring, gap, box) {
  const reach = (v, min, max) => (v < min + EDGE ? min - 1 : v > max - EDGE ? max + 1 : v);
  const shifts = gap ? [[0, 0], [gap, 0], [-gap, 0], [0, gap], [0, -gap], [gap, gap], [gap, -gap], [-gap, gap], [-gap, -gap]] : [[0, 0]];
  for (const [sx, sy] of shifts) {
    material = subtract(material, ring.map(([x, y]) => [reach(x + sx, box.minX, box.maxX), reach(y + sy, box.minY, box.maxY)]));
  }
  return material;
}

const outlineOf = remnant => remnant.outline || [[0, 0], [remnant.width, 0], [remnant.width, remnant.height], [0, remnant.height]];

function materialOf(outline, voids, gap) {
  const box = bounds(outline);
  return voids.reduce((material, ring) => cutAway(material, ring, gap, box), polygonOf(outline));
}

// The free material of a remnant: its main piece only, anything cut off from
// it falls out (withoutLooseBits). A sliver thinner than GAP between two
// voids makes the cutout mode refuse the whole hole.
function mainPiece(remnant) {
  const islandsBySize = materialOf(outlineOf(remnant), remnant.voids, GAP).splitToIslands()
    .sort((a, b) => b.area() - a.area());
  return islandsBySize[0] || new Polygon();
}

// Simple polygons covering the material, largest first: the voids inside
// it are joined to its edge by a thin slit.
function regionsOf(material, box) {
  const simple = [];
  let pending = islands(material);
  for (let pass = 0; pending.length && pass < 50; pass++) {
    const next = [];
    for (const [outer, ...voids] of pending) {
      if (!voids.length) { simple.push(outer); continue; }
      let shape = polygonOf(outer);
      for (const ring of voids) shape = subtract(shape, ring);
      // The first slit that joins a void to the edge (fewer voids after it).
      const holes = pieces => pieces.reduce((sum, faces) => sum + faces.length - 1, 0);
      const joined = slitsFor(voids[0], box).map(slit => islands(subtract(shape, slit)))
        .find(pieces => holes(pieces) < voids.length);
      // ponytail: a void no slit reaches drops its piece of material; join it through a neighbouring void if that happens
      if (joined) next.push(...joined);
    }
    pending = next;
  }
  return simple.filter(ring => ring.length <= MAX_POINTS).sort((a, b) => ringArea(b) - ringArea(a));
}

const freeRegions = remnant => regionsOf(mainPiece(remnant), bounds(outlineOf(remnant)));

// Material cut off from the rest of the remnant, or held by a neck under
// 1 mm, falls out when cut or cannot be put back in place: it becomes a
// void, leaving one piece.
function withoutLooseBits(remnant) {
  const pieces = islands(materialOf(outlineOf(remnant), remnant.voids, 0.5)).sort((a, b) => ringArea(b[0]) - ringArea(a[0]));
  return pieces.length < 2 ? remnant : { ...remnant, voids: [...remnant.voids, ...pieces.slice(1).map(([outer]) => outer)] };
}

// Runs one cutout request: (request) => Promise<{ success, placements }>.
// Parts go in one part at a time, largest first: every copy of it the
// cutout mode can fit into one of the free regions, then the material they
// take is cut away and the regions found again, so each request is small
// (a few tens of ms when it fits). A shape that did not fit is not tried
// again: the material only shrinks.
async function fillRemnant(remnant, items, spacing, runCutout, { timeLimitMs = 20000 } = {}) {
  const started = Date.now();
  const box = bounds(outlineOf(remnant));
  const left = new Map(items.map(item => [item.id, item.demand]));
  const order = [...items].sort((a, b) => ringArea(b.shape.data) - ringArea(a.shape.data));
  // The same part from another file: same shape, anywhere in its drawing.
  const shapeKey = item => {
    const b = bounds(item.shape.data);
    return JSON.stringify([item.allowed_orientations, item.shape.data.map(([x, y]) => [Math.round((x - b.minX) * 10), Math.round((y - b.minY) * 10)])]);
  };
  const refused = new Set();
  const placements = [];
  let material = mainPiece(remnant);
  let regions = regionsOf(material, box);
  const place = async item => {
    for (const hole of regions) {
      if (!fits(item, bounds(hole)) || ringArea(item.shape.data) > ringArea(hole)) continue;
      const b = bounds(hole);
      const result = await runCutout({
        hole, parent: [[b.minX - 1, b.minY - 1], [b.maxX + 1, b.minY - 1], [b.maxX + 1, b.maxY + 1], [b.minX - 1, b.maxY + 1]],
        other_holes: [], spacing, budget_ms: 1000,
        items: [{ id: item.id, demand: Math.min(left.get(item.id), MAX_PLACEMENTS), allowed_orientations: item.allowed_orientations, shape: { type: 'simple_polygon', data: item.shape.data } }],
      });
      if (!result?.success || !result.placements?.length) continue;
      // ponytail: the part is cut away a spacing wider, so the next ones keep two spacings from it (a thinner sliver would make the cutout mode refuse the region)
      for (const placement of result.placements) material = cutAway(material, transform(item.shape.data, placement.transformation), spacing + 0.1, box);
      regions = regionsOf(material, box);
      placements.push(...result.placements);
      left.set(item.id, left.get(item.id) - result.placements.length);
      return true;
    }
    return false;
  };
  for (const item of order) {
    const key = shapeKey(item);
    while (left.get(item.id) > 0 && !refused.has(key) && Date.now() - started < timeLimitMs) {
      if (!await place(item)) refused.add(key);
    }
  }
  return placements;
}

// Could the part fit in the box at all (either way round)?
function fits(item, box) {
  const b = bounds(item.shape.data);
  const w = b.maxX - b.minX, h = b.maxY - b.minY, W = box.maxX - box.minX, H = box.maxY - box.minY;
  return (w <= W && h <= H) || (h <= W && w <= H);
}

const num = value => Number(Number(value).toFixed(4));
const pathOf = ring => `M${ring.map(([x, y]) => `${num(x)},${num(y)}`).join(' L')} z`;

// The sheet of one filled remnant, as the engine writes its sheets: a JSON
// with the placements (export, editor) and an SVG the canvas styles, plus
// the remnant's voids, hatched, so it shows which piece to put on the laser.
function remnantStrip(remnant, placements, items) {
  const { width: w, height: h } = remnant;
  const used = [...new Set(placements.map(p => p.item_id))];
  const byId = new Map(items.map(item => [item.id, item]));
  const area = placements.reduce((sum, p) => sum + ringArea(byId.get(p.item_id).shape.data), 0);
  const margin = Math.max(w, h) * 0.06;
  const stroke = num(Math.max(w, h) / 900);
  const hatch = num(stroke * 12);
  const outside = remnant.outline ? `M0,0 L${w},0 L${w},${h} L0,${h} z ${pathOf(remnant.outline)}` : '';
  // The sheet and part attributes are the engine's, so the canvas styles
  // them the same way (canvas-view.js styleStripSVG).
  const svg = `<svg viewBox="${-margin} ${-margin} ${w + 2 * margin} ${h + 2 * margin}" xmlns="http://www.w3.org/2000/svg">\n<g>\n`
    + `<g id="container_remnant">\n<path d="M0,0 L${w},0 L${w},${h} L0,${h} z" fill="#D3D3D3" stroke="black" stroke-width="${num(stroke * 4)}"/>\n</g>\n`
    + `<defs><pattern id="remnantHatch" width="${hatch}" height="${hatch}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">`
    + `<path d="M0,0 V${hatch}" stroke="#8a8f98" stroke-width="${num(stroke * 2)}" stroke-opacity="0.7"/></pattern></defs>\n`
    + `<g id="remnant_voids">${[outside, ...remnant.voids.map(pathOf)].filter(Boolean)
      .map(d => `<path d="${d}" fill="url(#remnantHatch)" fill-rule="evenodd" stroke="#8a8f98" stroke-width="${stroke}"/>`).join('')}</g>\n`
    + `<g id="items">\n<defs>\n${used.map(id => `<g id="item_${id}">\n<path d="${pathOf(byId.get(id).shape.data)}" fill="#7A7A7A" fill-opacity="0.5" fill-rule="nonzero" stroke="black" stroke-width="${stroke}"/>\n</g>`).join('\n')}\n</defs>\n`
    + placements.map(p => `<use href="#item_${p.item_id}" transform="translate(${num(p.transformation.translation[0])} ${num(p.transformation.translation[1])}), rotate(${num(p.transformation.rotation)})"/>`).join('\n')
    + '\n</g>\n</g>\n</svg>';
  return {
    json: { solution: { layout: { placed_items: placements } } },
    strip: {
      remnant_id: remnant.id, remnant_name: remnant.name, svg,
      sheet_width: w, strip_width: w, strip_height: h, sheet_margin: 0, sheet_width_mode: 'fixed',
      item_count: placements.length, density: w * h > 0 ? area / (w * h) : 0,
    },
  };
}

module.exports = { freeRegions, withoutLooseBits, fillRemnant, remnantStrip, ringArea };
