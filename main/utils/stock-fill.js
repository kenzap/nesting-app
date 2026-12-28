'use strict';

// Filling stock sheets (shared/sheet-stock.js) before the automatic sheet.
// The free material of a sheet becomes the "hole" of the native cutout mode
// (--cutout, the mode that fills part holes), which takes one simple
// polygon: voids inside the material are joined to its edge by a thin slit
// first, and each separate piece of material is filled on its own. Parts go
// in one shape at a time, largest first; after each batch the material they
// take is cut away and the free regions are found again.
//
// Adapted from the remnant fill proposed in PR #38.
const Flatten = require('@flatten-js/core');
const { transform } = require('../../shared/cutout-packages');

const { point, Polygon, BooleanOperations } = Flatten;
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
    // A ring Flatten can't cut is skipped; the cutout check still keeps parts off it.
    return material;
  }
}

// The faces of each piece of material: its outer edge first, then its voids.
function islands(material) {
  return material.splitToIslands().map(island => [...island.faces].map(ringOf)
    .filter(ring => ring.length >= 3).sort((a, b) => ringArea(b) - ringArea(a)))
    .filter(faces => faces.length && ringArea(faces[0]) > 1);
}

// Slits from a void out to the material's edge, shortest first. Each starts
// on the void's outermost point on that side, so it can't miss the void
// (through the open side of a C, say).
function slitsFor(ring, box) {
  const b = bounds(ring);
  const at = pick => ring.reduce((best, p) => (pick(p) < pick(best) ? p : best));
  const s = SLIT / 2, into = 0.5;
  const [lx, ly] = at(p => p[0]), [rx, ry] = at(p => -p[0]), [dx, dy] = at(p => p[1]), [ux, uy] = at(p => -p[1]);
  return [
    [b.minY - box.minY, [[dx - s, box.minY - 1], [dx + s, box.minY - 1], [dx + s, dy + into], [dx - s, dy + into]]],
    [box.maxY - b.maxY, [[ux - s, uy - into], [ux + s, uy - into], [ux + s, box.maxY + 1], [ux - s, box.maxY + 1]]],
    [b.minX - box.minX, [[box.minX - 1, ly - s], [lx + into, ly - s], [lx + into, ly + s], [box.minX - 1, ly + s]]],
    [box.maxX - b.maxX, [[rx - into, ry - s], [box.maxX + 1, ry - s], [box.maxX + 1, ry + s], [rx - into, ry + s]]],
  ].sort((a, c) => a[0] - c[0]).map(([, slit]) => slit);
}

// The material less one ring grown by `gap` (copies shifted each way). A
// ring that comes within EDGE of the box reaches past it, so no strip too
// thin to hold a part is left along the edge.
function cutAway(material, ring, gap, box) {
  const reach = (v, min, max) => (v < min + EDGE ? min - 1 : v > max - EDGE ? max + 1 : v);
  const shifts = gap
    ? [[0, 0], [gap, 0], [-gap, 0], [0, gap], [0, -gap], [gap, gap], [gap, -gap], [-gap, gap], [-gap, -gap]]
    : [[0, 0]];
  for (const [sx, sy] of shifts) {
    material = subtract(material, ring.map(([x, y]) => [reach(x + sx, box.minX, box.maxX), reach(y + sy, box.minY, box.maxY)]));
  }
  return material;
}

// The usable outline: a rectangle inset by the sheet margin, or a DXF outline.
function outlineOf(sheet, margin = 0) {
  if (sheet.outline) return sheet.outline;
  const m = Math.max(0, Math.min(margin, sheet.width / 2 - 1, sheet.height / 2 - 1));
  return [[m, m], [sheet.width - m, m], [sheet.width - m, sheet.height - m], [m, sheet.height - m]];
}

function materialOf(outline, voids, gap) {
  const box = bounds(outline);
  return voids.reduce((material, ring) => cutAway(material, ring, gap, box), polygonOf(outline));
}

// The largest piece of free material; loose bits are left out (a sliver
// thinner than GAP between voids would make the cutout mode refuse it).
function mainPiece(sheet, margin) {
  return materialOf(outlineOf(sheet, margin), sheet.voids || [], GAP).splitToIslands()
    .sort((a, b) => b.area() - a.area())[0] || new Polygon();
}

// Simple polygons covering the material, largest first, each void joined to
// the edge by a slit.
function regionsOf(material, box) {
  const simple = [];
  let pending = islands(material);
  for (let pass = 0; pending.length && pass < 50; pass++) {
    const next = [];
    for (const [outer, ...voids] of pending) {
      if (!voids.length) { simple.push(outer); continue; }
      let shape = polygonOf(outer);
      for (const ring of voids) shape = subtract(shape, ring);
      const holes = pieces => pieces.reduce((sum, faces) => sum + faces.length - 1, 0);
      const joined = slitsFor(voids[0], box).map(slit => islands(subtract(shape, slit)))
        .find(pieces => holes(pieces) < voids.length);
      // A void no slit reaches drops its piece of material.
      if (joined) next.push(...joined);
    }
    pending = next;
  }
  return simple.filter(ring => ring.length <= MAX_POINTS).sort((a, b) => ringArea(b) - ringArea(a));
}

// Could the part fit in the box at all, either way round?
function fits(item, box) {
  const b = bounds(item.shape.data);
  const w = b.maxX - b.minX, h = b.maxY - b.minY, W = box.maxX - box.minX, H = box.maxY - box.minY;
  return (w <= W && h <= H) || (h <= W && w <= H);
}

// The same shape from another file: same outline, anywhere in its drawing.
function shapeKey(item) {
  const b = bounds(item.shape.data);
  return JSON.stringify([item.allowed_orientations,
    item.shape.data.map(([x, y]) => [Math.round((x - b.minX) * 10), Math.round((y - b.minY) * 10)])]);
}

// Fills one copy of a sheet. items: the engine's items ({ id, demand,
// allowed_orientations, shape }); runCutout(request) → { success, placements }.
// Answers the placements (item ids as given). A shape that didn't fit is
// not tried again: the material only shrinks.
async function fillSheet(sheet, items, { spacing = 0, margin = 0, runCutout, isCancelled = () => false, timeLimitMs = 20000, onProgress } = {}) {
  const started = Date.now();
  const outline = outlineOf(sheet, margin);
  const box = bounds(outline);
  const left = new Map(items.map(item => [item.id, item.demand]));
  const order = [...items].sort((a, b) => ringArea(b.shape.data) - ringArea(a.shape.data));
  const refused = new Set();
  const placements = [];
  let material = mainPiece(sheet, margin);
  let regions = regionsOf(material, box);
  const outOfTime = () => isCancelled() || Date.now() - started >= timeLimitMs;

  async function place(item) {
    for (const hole of regions) {
      if (outOfTime()) return false;
      const holeBox = bounds(hole);
      if (!fits(item, holeBox) || ringArea(item.shape.data) > ringArea(hole)) continue;
      const result = await runCutout({
        hole,
        parent: [[holeBox.minX - 1, holeBox.minY - 1], [holeBox.maxX + 1, holeBox.minY - 1],
          [holeBox.maxX + 1, holeBox.maxY + 1], [holeBox.minX - 1, holeBox.maxY + 1]],
        other_holes: [],
        spacing,
        budget_ms: 1000,
        items: [{
          id: item.id, demand: Math.min(left.get(item.id), MAX_PLACEMENTS),
          allowed_orientations: item.allowed_orientations, shape: { type: 'simple_polygon', data: item.shape.data },
        }],
      });
      if (isCancelled()) return false;
      if (!result?.success || !result.placements?.length) continue;
      placements.push(...result.placements);
      onProgress?.(placements);
      // Cut away a spacing wider, so the next parts keep their distance.
      for (const placement of result.placements) {
        material = cutAway(material, transform(item.shape.data, placement.transformation), spacing + 0.1, box);
      }
      regions = regionsOf(material, box);
      left.set(item.id, left.get(item.id) - result.placements.length);
      return true;
    }
    return false;
  }

  for (const item of order) {
    const key = shapeKey(item);
    while (left.get(item.id) > 0 && !refused.has(key) && !outOfTime()) {
      if (!await place(item)) refused.add(key);
    }
  }
  return placements;
}

const num = value => Number(Number(value).toFixed(4));
const pathOf = ring => `M${ring.map(([x, y]) => `${num(x)},${num(y)}`).join(' L')} z`;

// One filled sheet as the engine writes its sheets: placements for the
// export and editor, and an SVG in the engine's structure so the canvas
// styles it the same way (canvas-view.js styleStripSVG). Material that
// isn't there (outside a DXF outline, voids) is hatched.
function stockStrip(sheet, placements, items) {
  const { width: w, height: h } = sheet;
  const byId = new Map(items.map(item => [item.id, item]));
  const used = [...new Set(placements.map(p => p.item_id))];
  const area = placements.reduce((sum, p) => sum + ringArea(byId.get(p.item_id).shape.data), 0);
  const sheetArea = sheet.outline
    ? Math.max(1, ringArea(sheet.outline) - (sheet.voids || []).reduce((sum, ring) => sum + ringArea(ring), 0))
    : w * h;
  const margin = Math.max(w, h) * 0.06;
  const stroke = num(Math.max(w, h) / 900);
  const hatch = num(stroke * 12);
  const outside = sheet.outline ? `M0,0 L${w},0 L${w},${h} L0,${h} z ${pathOf(sheet.outline)}` : '';
  const missing = [outside, ...(sheet.voids || []).map(pathOf)].filter(Boolean);
  const svg = `<svg viewBox="${-margin} ${-margin} ${w + 2 * margin} ${h + 2 * margin}" xmlns="http://www.w3.org/2000/svg">\n<g>\n`
    + `<g id="container_stock">\n<path d="M0,0 L${w},0 L${w},${h} L0,${h} z" fill="#D3D3D3" stroke="black" stroke-width="${num(stroke * 4)}"/>\n</g>\n`
    + (missing.length
      ? `<defs><pattern id="stockHatch" width="${hatch}" height="${hatch}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">`
        + `<path d="M0,0 V${hatch}" stroke="#8a8f98" stroke-width="${num(stroke * 2)}" stroke-opacity="0.7"/></pattern></defs>\n`
        + `<g id="stock_voids">${missing.map(d => `<path d="${d}" fill="url(#stockHatch)" fill-rule="evenodd" stroke="#8a8f98" stroke-width="${stroke}"/>`).join('')}</g>\n`
      : '')
    + `<g id="items">\n<defs>\n${used.map(id => `<g id="item_${id}">\n<path d="${pathOf(byId.get(id).shape.data)}" fill="#7A7A7A" fill-opacity="0.5" fill-rule="nonzero" stroke="black" stroke-width="${stroke}"/>\n</g>`).join('\n')}\n</defs>\n`
    + placements.map(p => `<use href="#item_${p.item_id}" transform="translate(${num(p.transformation.translation[0])} ${num(p.transformation.translation[1])}), rotate(${num(p.transformation.rotation)})"/>`).join('\n')
    + '\n</g>\n</g>\n</svg>';
  return {
    json: { solution: { layout: { placed_items: placements } } },
    strip: {
      ...(sheet.automatic ? {} : {
        stock_id: sheet.id, stock_material: sheet.material || '',
        ...(sheet.materialId ? { stock_material_id: sheet.materialId } : {}),
      }), stock_kind: sheet.kind, stock_name: sheet.name || '', svg,
      sheet_width: w, strip_width: w, strip_height: h, sheet_margin: 0, sheet_width_mode: sheet.mode || 'fixed',
      item_count: placements.length, density: Math.min(1, area / sheetArea),
    },
  };
}

module.exports = { fillSheet, stockStrip, outlineOf };
