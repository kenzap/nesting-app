'use strict';

const { outerRecords, connectedPieces, pointsOf, bounds, JOIN } = require('./outline');
const { openEndpoints, sheetCutLength, sheetPierceCount } = require('../cut-length');
const { sourceOf } = require('../../../renderer/utils/dxf-color');
const { SCRAP_LAYER } = require('./skeleton');

// The machine's layers on a sheet: which lines each one runs over, under what
// name they go into the file, and how much there is to run per layer.
//
// `layers` is layerPlan() of shared/profiles/machines.js: the layers in use,
// in the order they run. `choices` are the layers set by hand, from
// strip.cam.lineLayers: { parts: { copyKey: { line: [id] } }, copies:
// { sourceIndex: { line: [id] | null } } }. A copy's own choice comes before
// that of its part; null puts it back to automatic, [] leaves the line out.
//
// A line is what a click selects: pieces of one color on a drawing layer that meet end to
// end. Its number is that of its first piece in the drawing, so it stays the
// same for every copy, sheet and export.

const ACI = { '#4285F4': 5, '#E0762F': 30, '#16B8A3': 122, '#B05CD6': 200, '#D6A21B': 42, '#E0567A': 240, '#6BAB3F': 72 };
// Characters DXF does not allow in a layer name.
const safeName = name => name.replace(/[<>/\\":;?*|=,`]/g, '_');
const layerOf = entity => entity.layer || '0';
// As the names of a layer are compared (namesOf in shared/profiles/machines.js).
const nameKey = name => name.trim().replace(/,/g, '_').toLowerCase();

// An outline or hole has no loose ends.
function isClosed(entities) {
  const cells = entities.flatMap(entity => openEndpoints(entity) || []).map(p => [Math.round(p.x / JOIN), Math.round(p.y / JOIN)]);
  const count = new Map();
  for (const cell of cells) count.set(cell.join(), (count.get(cell.join()) || 0) + 1);
  return cells.every(([x, y]) => {
    let near = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) near += count.get(`${x + dx},${y + dy}`) || 0;
    return near > 1;
  });
}

// The lines of a drawing: [{ line, entities (numbers), source, mark, outer, closed, size }].
function findLines(entities, record, transformPoint, layers = []) {
  // Only original DXF metadata can drive matching. Missing layers and display
  // fallback swatches must never select a machine operation.
  const inherited = new Map(layers.map(layer => [layer.name,
    layer.sourceColor != null || layer.aci != null || layer.trueColor != null ? sourceOf(layer) : null]));
  const records = entities.map((entity, index) => ({ ...record, entity, index }));
  const bySource = new Map();
  for (const item of records) {
    const source = layerOf(item.entity);
    if (!bySource.has(source)) bySource.set(source, []);
    bySource.get(source).push(item);
  }
  const outerIndices = new Set();
  const isMark = source => (record.engravingNames ? record.engravingNames.includes(source) : source === record.engravingLayer);
  const cut = records.filter(({ entity }) => !isMark(layerOf(entity)));
  if (cut.length) outerRecords(cut, transformPoint).forEach(item => outerIndices.add(item.index));
  return [...bySource].flatMap(([source, group]) => connectedPieces(group).flatMap(piece => {
    // Measure a complete inner contour before splitting its color runs.
    const own = piece.map(({ entity }) => entity);
    const [x1, y1, x2, y2] = bounds(own.flatMap(pointsOf).map(p => [p.x, p.y]));
    const round = own.length === 1 && own[0].type === 'CIRCLE';
    const size = round ? 2 * Math.abs(own[0].radius) : Math.max(x2 - x1, y2 - y1, 0) || 0;
    const outer = piece.some(({ index }) => outerIndices.has(index)), closed = isClosed(own);
    const byColor = new Map();
    for (const item of piece) {
      const color = sourceOf(item.entity) || inherited.get(source);
      const key = color?.aci ?? color?.hex;
      if (!byColor.has(key)) byColor.set(key, { color, items: [] });
      byColor.get(key).items.push(item);
    }
    return [...byColor.values()].flatMap(({ color, items }) => {
      const runs = byColor.size === 1 ? [items] : connectedPieces(items);
      return runs.map(run => ({
        line: run[0].index, entities: run.map(({ index }) => index), source, color,
        mark: isMark(source), outer, closed, size, round,
      }));
    });
  }));
}

function createLayerPlan(layers, choices, transformPoint) {
  const inUse = Array.isArray(layers) ? layers : [];
  const enabled = inUse.length > 0 || !!choices;
  const byId = new Map(inUse.map(layer => [layer.id, layer]));
  const drawings = new Map(); // a drawing's entities → its lines
  const assigned = new Map(); // owner → Map(line → { layers, ... })
  const all = [], order = [];
  const spelling = new Map(); // name in lower case → as the drawings write it

  const matches = (colors, color) => color && (colors?.includes(color.aci) || colors?.includes(color.hex));

  // Automatic rules run in a fixed order. Only ties depend on machine order.
  function automatic(line) {
    const name = nameKey(line.source);
    const named = inUse.find(layer => layer.names.includes(name));
    const colored = !named && inUse.find(layer => matches(layer.colors, line.color));
    const small = !line.mark && line.closed && !line.outer && (!named || named.cuts)
      && inUse.find(layer => layer.rule === 'holes' && line.size <= layer.maxSize + JOIN);
    const main = small || named || colored || inUse.find(layer => layer.takes === (line.mark ? 'marks' : 'cuts')
      && !layer.spared.includes(name) && !matches(layer.sparedColors, line.color));
    const layers = main ? inUse.filter(layer => layer === main || (main.cuts && layer.rule === 'every')) : [];
    // An explicit color mapping, like a linked name, exports under its machine layer.
    const keeps = main?.rule === 'auto' && main !== colored && (!named || nameKey(main.name) === name) ? main.id : null;
    return { layers, keeps, matched: !!(named || colored) };
  }
  function chosen({ copyKey, sourceIndex }, line) {
    const copy = choices?.copies?.[sourceIndex];
    const ids = copy && Object.hasOwn(copy, line) ? copy[line] : choices?.parts?.[copyKey]?.[line];
    if (!Array.isArray(ids)) return null;
    const known = inUse.filter(layer => ids.includes(layer.id));
    // Its layers were deleted, turned off, or belong to another machine.
    return ids.length && !known.length ? null : known;
  }

  /**
   * Numbers the lines of a part, notes their layers, and answers the entities
   * to cut: all but the lines set to "Don't cut".
   */
  function tag(entities, key, part, record, layers) {
    if (!enabled) return entities;
    let lines = key && drawings.get(key);
    if (!lines) {
      lines = findLines(entities, record, transformPoint, layers);
      if (key) drawings.set(key, lines);
    }
    const own = new Map(), tagged = Array(entities.length);
    assigned.set(record.owner, own);
    for (const line of lines) {
      if (!spelling.has(line.source.toLowerCase())) spelling.set(line.source.toLowerCase(), line.source);
      const hand = chosen(part, line.line), { layers: auto, keeps, matched } = automatic(line), use = hand || auto;
      const entry = { ...line, layers: use, auto, hand: !!hand, skipped: !!hand && !use.length, keeps, matched, part };
      own.set(line.line, entry);
      order.push(entry);
      const layerKey = entry.layers.map(layer => layer.id).join();
      for (const index of line.entities) {
        const entity = { ...entities[index], line: line.line, layerKey };
        all.push({ ...record, entity });
        if (!entry.skipped) tagged[index] = entity;
      }
    }
    return tagged.filter(Boolean);
  }

  // What does not cut is left out of leads, tabs, shared edges and the cut
  // length, as engraving is.
  function assign(record) {
    if (!enabled) return record;
    const { layers: use, mark, keeps: keptBy } = assigned.get(record.owner).get(record.entity.line);
    const cutting = use.length ? use.some(layer => layer.cuts) : !mark;
    return { ...record, layers: use, keptBy, engravingLayer: cutting ? null : layerOf(record.entity) };
  }

  const marks = inUse.find(layer => layer.takes === 'marks');

  // Once per layer that runs over a line, in the order the layers run. Lines
  // without a layer keep their place: engraving first, cuts last.
  function expand(records) {
    if (!enabled) return records;
    const output = [];
    for (const record of records) {
      const isMark = layerOf(record.entity) === record.engravingLayer;
      const use = record.layers || (isMark && marks ? [marks] : []);
      if (!use.length) {
        const rank = record.entity.layer === SCRAP_LAYER.name ? Infinity : isMark ? -1 : inUse.length;
        output.push({ rank, record });
      }
      for (const layer of use) {
        // The drawing's name, or the layer's in the drawing's spelling: a file
        // must not have both "MARK" and "Mark".
        const own = safeName(layer.dxfLayer || (record.keptBy === layer.id ? '' : layer.name));
        const name = own && (spelling.get(own.toLowerCase()) || own);
        let { entity } = record;
        if (name) {
          const { colorNumber, colorIndex, aci, color, trueColor, ...bare } = entity;
          entity = { ...bare, layer: name, ...(entity.svgColor ? { svgColor: layer.color } : {}) };
        }
        output.push({ rank: inUse.indexOf(layer),
          record: { ...record, entity, layerId: layer.id, named: !!name, engravingLayer: layer.cuts ? null : layerOf(entity) } });
      }
    }
    return output.sort((a, b) => (a.rank === b.rank ? 0 : a.rank - b.rank)).map(({ record }) => record);
  }

  // The names the file needs beyond the drawing's own.
  function defs(records) {
    const names = new Map();
    for (const { layerId, named, entity } of records) {
      const layer = byId.get(layerId), name = layerOf(entity);
      if (named && !names.has(name)) names.set(name, { name, color: layer.color, aci: ACI[layer.color.toUpperCase()] });
    }
    return [...names.values()];
  }

  // [{ layer (id, or null for lines without one), length, pierces }]
  function runs(records) {
    if (!enabled) return null;
    const groups = new Map();
    for (const record of records) {
      const id = record.layerId ?? null;
      if (id === null && layerOf(record.entity) === record.engravingLayer) continue;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push({ ...record, engravingLayer: null });
    }
    return [...groups].map(([layer, own]) => ({ layer, length: sheetCutLength(own), pierces: sheetPierceCount(own) }));
  }

  // For the canvas: every line of the sheet with the drawn elements it has.
  function lines(drawn) {
    const elements = new Map();
    drawn.forEach(({ owner, entity }, index) => {
      const entry = assigned.get(owner).get(entity.line);
      if (!elements.has(entry)) elements.set(entry, []);
      elements.get(entry).push(index);
    });
    return order.map(entry => {
      const { line, source, mark, outer, closed, size, round, hand, skipped, part } = entry;
      // "0" is the layer of drawings without layers: nothing to link.
      const unknown = source !== '0' && !entry.matched;
      return { line, source, color: entry.color, unknown, mark, outer, closed, size, round, hand, skipped, sourceIndex: part.sourceIndex, copyKey: String(part.copyKey),
        layers: entry.layers.map(layer => layer.id), auto: entry.auto.map(layer => layer.id), elements: elements.get(entry) || [] };
    });
  }

  return { tag, assign, expand, defs, runs, lines, marks, allRecords: () => all };
}

module.exports = { createLayerPlan, findLines };
