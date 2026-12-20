'use strict';

(function defineNestEngravingLayout(globalScope) {
  const DEFAULT_LAYOUT = {
    minCharHeight: 6,
    maxCharHeight: 20,
    charWidthRatio: 0.7,
    charAdvance: 1.25,
    minClearance: 1.5,
    clearanceScale: 0.22,
    // Letters are at most this share of the part's extent across the text.
    maxHeightShare: 0.4,
    // Cells along the part's longer side when searching for room.
    gridResolution: 160,
    // Turned text must be this much taller than horizontal text to win.
    preferHorizontalGain: 1.25,
    // Grid positions checked exactly (nearest the middle first) per size.
    maxCandidateChecks: 200,
    // Sizes are searched to this precision (mm).
    sizePrecision: 0.1,
  };

  function asPoint(point) {
    if (Array.isArray(point) && point.length >= 2) {
      const x = Number(point[0]);
      const y = Number(point[1]);
      return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    }
    const x = Number(point?.x);
    const y = Number(point?.y);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  function samePoint(a, b, eps = 1e-6) {
    return !!a && !!b && Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;
  }

  function normalizePolygon(points) {
    if (!Array.isArray(points)) return [];
    const normalized = points
      .map(asPoint)
      .filter(Boolean);
    if (normalized.length > 2 && samePoint(normalized[0], normalized[normalized.length - 1])) {
      normalized.pop();
    }
    return normalized;
  }

  function sanitizeLabelText(text) {
    return String(text || '').toUpperCase().replace(/[^A-Z0-9 _-]/g, ' ').trim();
  }

  function bboxFromPoints(points) {
    if (!Array.isArray(points) || !points.length) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    points.forEach(point => {
      if (!point) return;
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
    });
    return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
  }

  function polygonSignedArea(points) {
    if (!Array.isArray(points) || points.length < 3) return 0;
    let area = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      area += a.x * b.y - b.x * a.y;
    }
    return area / 2;
  }

  function pointOnSegment(point, a, b, eps = 1e-6) {
    const cross = (point.y - a.y) * (b.x - a.x) - (point.x - a.x) * (b.y - a.y);
    if (Math.abs(cross) > eps) return false;
    const dot = (point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y);
    if (dot < -eps) return false;
    const lenSq = ((b.x - a.x) ** 2) + ((b.y - a.y) ** 2);
    return dot <= lenSq + eps;
  }

  function pointInPolygon(point, polygon) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const a = polygon[i];
      const b = polygon[j];
      if (pointOnSegment(point, a, b)) return true;
      const intersects = ((a.y > point.y) !== (b.y > point.y)) &&
        (point.x < ((b.x - a.x) * (point.y - a.y)) / ((b.y - a.y) || 1e-12) + a.x);
      if (intersects) inside = !inside;
    }
    return inside;
  }

  function rectContainsPoint(rect, point, eps = 1e-6) {
    return point.x >= rect.x - eps &&
      point.x <= rect.x + rect.w + eps &&
      point.y >= rect.y - eps &&
      point.y <= rect.y + rect.h + eps;
  }

  function rectPoints(rect) {
    const left = rect.x;
    const right = rect.x + rect.w;
    const top = rect.y;
    const bottom = rect.y + rect.h;
    const midX = (left + right) / 2;
    const midY = (top + bottom) / 2;
    return [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom },
      { x: midX, y: top },
      { x: right, y: midY },
      { x: midX, y: bottom },
      { x: left, y: midY },
      { x: midX, y: midY },
      { x: (left + midX) / 2, y: (top + midY) / 2 },
      { x: (midX + right) / 2, y: (top + midY) / 2 },
      { x: (left + midX) / 2, y: (midY + bottom) / 2 },
      { x: (midX + right) / 2, y: (midY + bottom) / 2 },
    ];
  }

  function polygonEdges(points) {
    const edges = [];
    for (let i = 0; i < points.length; i++) {
      edges.push([points[i], points[(i + 1) % points.length]]);
    }
    return edges;
  }

  function orientation(a, b, c, eps = 1e-6) {
    const cross = ((b.x - a.x) * (c.y - a.y)) - ((b.y - a.y) * (c.x - a.x));
    if (Math.abs(cross) <= eps) return 0;
    return cross > 0 ? 1 : -1;
  }

  function segmentsIntersect(a, b, c, d) {
    const o1 = orientation(a, b, c);
    const o2 = orientation(a, b, d);
    const o3 = orientation(c, d, a);
    const o4 = orientation(c, d, b);

    if (o1 !== o2 && o3 !== o4) return true;
    if (o1 === 0 && pointOnSegment(c, a, b)) return true;
    if (o2 === 0 && pointOnSegment(d, a, b)) return true;
    if (o3 === 0 && pointOnSegment(a, c, d)) return true;
    if (o4 === 0 && pointOnSegment(b, c, d)) return true;
    return false;
  }

  function rectEdges(rect) {
    const points = [
      { x: rect.x, y: rect.y },
      { x: rect.x + rect.w, y: rect.y },
      { x: rect.x + rect.w, y: rect.y + rect.h },
      { x: rect.x, y: rect.y + rect.h },
    ];
    return polygonEdges(points);
  }

  function rectFitsRegion(rect, outerPolygon, holePolygons) {
    if (!rect || rect.w <= 0 || rect.h <= 0) return false;
    const samples = rectPoints(rect);
    if (samples.some(point => !pointInPolygon(point, outerPolygon))) return false;
    if (holePolygons.some(hole => samples.some(point => pointInPolygon(point, hole)))) return false;

    const safeEdges = rectEdges(rect);
    const outerEdges = polygonEdges(outerPolygon);
    if (outerEdges.some(([a, b]) => safeEdges.some(([c, d]) => segmentsIntersect(a, b, c, d)))) return false;
    if (holePolygons.some(hole => polygonEdges(hole).some(([a, b]) => safeEdges.some(([c, d]) => segmentsIntersect(a, b, c, d))))) return false;

    if (outerPolygon.some(point => rectContainsPoint(rect, point))) return false;
    if (holePolygons.some(hole => hole.some(point => rectContainsPoint(rect, point)))) return false;
    return true;
  }

  // Turns points by -angle (radians), so text at `angle` lies along +x.
  function rotateInto(points, cos, sin) {
    return points.map(point => ({ x: point.x * cos + point.y * sin, y: -point.x * sin + point.y * cos }));
  }

  // Andrew's monotone chain.
  function convexHull(points) {
    const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
    if (sorted.length < 3) return sorted;
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lower = [];
    for (const point of sorted) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
      lower.push(point);
    }
    const upper = [];
    for (let i = sorted.length - 1; i >= 0; i--) {
      const point = sorted[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
      upper.push(point);
    }
    upper.pop();
    lower.pop();
    return lower.concat(upper);
  }

  // Keeps text readable: angles in (-90°, 90°], so it never reads upside down
  // and turned text reads bottom to top.
  function readableAngle(degrees) {
    let angle = degrees % 180;
    if (angle > 90) angle -= 180;
    if (angle <= -90) angle += 180;
    return angle;
  }

  // The direction of the part's long axis: the long side of its smallest
  // enclosing rectangle (rotating calipers over the hull's edges).
  function longAxisAngle(points) {
    const hull = convexHull(points);
    if (hull.length < 3) return 0;
    let best = null;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i];
      const b = hull[(i + 1) % hull.length];
      const phi = Math.atan2(b.y - a.y, b.x - a.x);
      const box = bboxFromPoints(rotateInto(hull, Math.cos(phi), Math.sin(phi)));
      const w = box.maxX - box.minX;
      const h = box.maxY - box.minY;
      const area = w * h;
      if (!best || area < best.area - 1e-9) best = { area, angle: (phi * 180) / Math.PI + (w >= h ? 0 : 90) };
    }
    return readableAngle(best.angle);
  }

  // x-ranges inside one closed ring along a horizontal line.
  function spansAt(y, edges) {
    const xs = [];
    for (const [a, b] of edges) {
      if ((a.y > y) !== (b.y > y)) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
    }
    xs.sort((p, q) => p - q);
    const spans = [];
    for (let i = 0; i + 1 < xs.length; i += 2) spans.push([xs[i], xs[i + 1]]);
    return spans;
  }

  function withinSpans(spans, x0, x1) {
    return spans.some(([a, b]) => x0 >= a && x1 <= b);
  }

  function touchesSpans(spans, x0, x1) {
    return spans.some(([a, b]) => x1 > a && x0 < b);
  }

  // Largest letter height for text running along +x of an outline that has
  // already been turned into the text's frame. Lays a grid over the part,
  // keeps the cells that are wholly material, then binary-searches the size:
  // a size fits when some window of solid cells holds the text box (letters
  // plus clearance) and that box passes the exact geometric check.
  function fitAlongX(outer, holes, glyphCount, config) {
    const bbox = bboxFromPoints(outer);
    const spanW = bbox.maxX - bbox.minX;
    const spanH = bbox.maxY - bbox.minY;
    if (!(spanW > 0 && spanH > 0)) return null;
    const textUnitsWide = Math.max(1, glyphCount * config.charAdvance - 0.25);
    const cap = Math.min(config.maxCharHeight, spanH * config.maxHeightShare, spanW / textUnitsWide);
    if (!Number.isFinite(cap) || cap < config.minCharHeight) return null;

    const cell = Math.max(spanW, spanH) / config.gridResolution;
    const cols = Math.max(1, Math.ceil(spanW / cell));
    const rows = Math.max(1, Math.ceil(spanH / cell));
    const outerEdges = polygonEdges(outer);
    const holeEdges = holes.map(polygonEdges);
    // Summed-area table of solid cells. A cell is solid when its bottom,
    // middle and top lines lie inside the outline across its full width and
    // touch no hole. Holes are checked one by one, not by counting crossings:
    // drawings often report overlapping holes (a bevelled cutout comes as its
    // outer rectangle, its bevel strips and its inner rectangle), and with
    // crossing counts two overlapping holes would cancel into "material".
    const stride = cols + 1;
    const sums = new Int32Array((rows + 1) * stride);
    for (let r = 0; r < rows; r++) {
      const y0 = bbox.minY + r * cell;
      const ys = [y0 + 1e-9, y0 + cell / 2, y0 + cell - 1e-9];
      const outerLines = ys.map(y => spansAt(y, outerEdges));
      const holeLines = ys.map(y => holeEdges.flatMap(edges => spansAt(y, edges)));
      let rowSum = 0;
      for (let c = 0; c < cols; c++) {
        const x0 = bbox.minX + c * cell;
        const x1 = x0 + cell;
        const solid = outerLines.every(spans => withinSpans(spans, x0, x1))
          && !holeLines.some(spans => touchesSpans(spans, x0, x1)) ? 1 : 0;
        rowSum += solid;
        sums[(r + 1) * stride + c + 1] = sums[r * stride + c + 1] + rowSum;
      }
    }
    const target = { x: (bbox.minX + bbox.maxX) / 2, y: (bbox.minY + bbox.maxY) / 2 };

    function placeAt(charH) {
      const charW = charH * config.charWidthRatio;
      const totalW = glyphCount * charW * config.charAdvance - charW * 0.25;
      const clearance = Math.max(config.minClearance, charH * config.clearanceScale);
      const boxW = totalW + clearance * 2;
      const boxH = charH + clearance * 2;
      const wCells = Math.ceil(boxW / cell);
      const hCells = Math.ceil(boxH / cell);
      if (wCells > cols || hCells > rows) return null;
      const solidWindow = (r, c, h, w) => r >= 0 && c >= 0 && r + h <= rows && c + w <= cols
        && sums[(r + h) * stride + c + w] - sums[r * stride + c + w]
          - sums[(r + h) * stride + c] + sums[r * stride + c] === h * w;
      // Spare room around the text, in cells, counted up to two text-heights:
      // a label pressed against a cutout looks cramped, while one pushed far
      // from the middle for extra room looks lost.
      const roomCap = hCells * 2;
      const roomAround = (r, c) => {
        let k = 0;
        while (k < roomCap && solidWindow(r - k - 1, c - k - 1, hCells + 2 * (k + 1), wCells + 2 * (k + 1))) k++;
        return k;
      };
      const candidates = [];
      for (let r = 0; r + hCells <= rows; r++) {
        for (let c = 0; c + wCells <= cols; c++) {
          if (!solidWindow(r, c, hCells, wCells)) continue;
          const x = bbox.minX + (c + wCells / 2) * cell;
          const y = bbox.minY + (r + hCells / 2) * cell;
          candidates.push({ x, y, room: roomAround(r, c), d: (x - target.x) ** 2 + (y - target.y) ** 2 });
        }
      }
      if (!candidates.length) return null;
      // Most room first (up to the cap), then nearest the middle.
      candidates.sort((a, b) => b.room - a.room || a.d - b.d);
      // Room around an exact position, from the grid window it falls in.
      const roomAt = point => {
        const c = Math.round((point.x - bbox.minX) / cell - wCells / 2);
        const r = Math.round((point.y - bbox.minY) / cell - hCells / 2);
        return solidWindow(r, c, hCells, wCells) ? roomAround(r, c) : -1;
      };
      // Grid positions are a cell apart, so each is first snapped onto the
      // part's middle, then onto either centre line, as long as that keeps
      // as much room.
      const tries = [];
      candidates.slice(0, config.maxCandidateChecks).forEach(center => {
        [target, { x: target.x, y: center.y }, { x: center.x, y: target.y }].forEach(snapped => {
          if (roomAt(snapped) >= center.room) tries.push(snapped);
        });
        tries.push(center);
      });
      for (const center of tries) {
        const rect = { x: center.x - boxW / 2, y: center.y - boxH / 2, w: boxW, h: boxH };
        if (rectFitsRegion(rect, outer, holes)) {
          return { charH, charW, totalW, totalH: charH, clearance, center: { x: center.x, y: center.y } };
        }
      }
      return null;
    }

    const atCap = placeAt(cap);
    if (atCap) return atCap;
    let best = placeAt(config.minCharHeight);
    if (!best) return null;
    let lo = config.minCharHeight;
    let hi = cap;
    while (hi - lo > config.sizePrecision) {
      const mid = (lo + hi) / 2;
      const placed = placeAt(mid);
      if (placed) { best = placed; lo = mid; } else { hi = mid; }
    }
    return best;
  }

  // Finds the largest engraving label that fits inside a part, trying the
  // text horizontal, turned 90° (reading bottom to top) and along the part's
  // long axis, and searching every position, not only the middle. Horizontal
  // wins unless turning makes the letters clearly taller (preferHorizontalGain).
  //
  // Coordinates are the caller's: pass `yDown: true` for SVG-style space so
  // "horizontal" and "reads bottom to top" mean the same on screen as in a
  // Y-up DXF. The result's point(along, up) maps a position in the text box
  // (`along` from the start of the text, `up` from its baseline) to the
  // caller's coordinates. Returns null when even minCharHeight doesn't fit.
  // Exports place many copies of a part at the same rotation; they differ
  // only by position, so the search runs once per outline and label.
  const LAYOUT_CACHE_LIMIT = 2000;
  const layoutCache = new Map();

  function layoutEngravingLabel(options = {}) {
    const outer = normalizePolygon(options.outerPolygon);
    if (outer.length < 3) return null;
    const holes = (options.holes || []).map(normalizePolygon);
    const origin = bboxFromPoints(outer);
    const shift = points => points.map(point => ({ x: point.x - origin.minX, y: point.y - origin.minY }));
    const { outerPolygon, holes: _holes, ...rest } = options;
    const key = JSON.stringify([
      rest,
      shift(outer).map(point => [point.x.toFixed(3), point.y.toFixed(3)]),
      holes.map(hole => shift(hole).map(point => [point.x.toFixed(3), point.y.toFixed(3)])),
    ]);
    let local = layoutCache.get(key);
    if (local === undefined) {
      local = computeEngravingLabel({ ...rest, outerPolygon: shift(outer), holes: holes.map(shift) });
      if (layoutCache.size >= LAYOUT_CACHE_LIMIT) layoutCache.delete(layoutCache.keys().next().value);
      layoutCache.set(key, local);
    }
    if (!local) return null;
    const move = point => ({ x: point.x + origin.minX, y: point.y + origin.minY });
    return {
      ...local,
      chars: [...local.chars],
      center: move(local.center),
      point: (along, up) => move(local.point(along, up)),
      bbox: bboxFromPoints(outer),
    };
  }

  function computeEngravingLabel(options) {
    const config = { ...DEFAULT_LAYOUT, ...(options || {}) };
    const text = sanitizeLabelText(options.text);
    if (!text) return null;

    const flip = options.yDown ? -1 : 1;
    const toVisual = points => normalizePolygon(points).map(point => ({ x: point.x, y: point.y * flip }));
    const outerPolygon = toVisual(options.outerPolygon);
    if (outerPolygon.length < 3) return null;
    const holePolygons = (options.holes || [])
      .map(toVisual)
      .filter(points => points.length >= 3);
    const glyphCount = text.length;

    const angles = [0, 90];
    const axis = longAxisAngle(outerPolygon);
    if (Math.abs(axis) > 2 && Math.abs(Math.abs(axis) - 90) > 2) angles.push(axis);

    const fits = angles.map(angle => {
      const radians = (angle * Math.PI) / 180;
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      const fit = fitAlongX(rotateInto(outerPolygon, cos, sin), holePolygons.map(hole => rotateInto(hole, cos, sin)), glyphCount, config);
      return fit && { ...fit, angle, cos, sin };
    });
    const [horizontal, ...turned] = fits;
    const bestTurned = turned.filter(Boolean).sort((a, b) => b.charH - a.charH)[0] || null;
    const chosen = horizontal && (!bestTurned || bestTurned.charH < horizontal.charH * config.preferHorizontalGain)
      ? horizontal
      : bestTurned;
    if (!chosen) return null;

    const { cos, sin, totalW, totalH } = chosen;
    // Back from the text's frame to the caller's coordinates.
    const fromText = (x, y) => ({ x: x * cos - y * sin, y: (x * sin + y * cos) * flip });
    const startX = chosen.center.x - totalW / 2;
    const baseY = chosen.center.y - totalH / 2;
    const point = (along, up) => fromText(startX + along, baseY + up);
    const bbox = bboxFromPoints(normalizePolygon(options.outerPolygon));

    return {
      text,
      chars: [...text],
      charH: chosen.charH,
      charW: chosen.charW,
      totalW,
      totalH,
      angle: chosen.angle,
      center: fromText(chosen.center.x, chosen.center.y),
      clearance: chosen.clearance,
      point,
      bbox,
      outerArea: Math.abs(polygonSignedArea(outerPolygon)),
    };
  }

  // Content-only engraving styles. These truncate the label to the first or
  // last N alphanumeric characters of the corresponding contiguous run,
  // ignoring separators at the outer edge.
  const CONTENT_SLICE_STYLES = {
    'last-char': { side: 'last', count: 1 },
    'last-two-chars': { side: 'last', count: 2 },
    'last-three-chars': { side: 'last', count: 3 },
    'first-char': { side: 'first', count: 1 },
    'first-two-chars': { side: 'first', count: 2 },
    'first-three-chars': { side: 'first', count: 3 },
  };

  /**
   * Resolves the actual text that should be engraved for a given part label,
   * based on the user-selected engraving style.
   *
   * - `'simple'` and `'stroked'` keep the full label text and only differ in
   *   visual style (single-line strokes vs outlined glyphs).
   * - The `last-*` variants truncate to the last 1/2/3 characters of the
   *   trailing alphanumeric run. `44924_1` engraves as `1`, `part_23` as `23`
   *   or `3`, and `frame-bc` as `bc` or `c`.
   * - The `first-*` variants truncate to the first 1/2/3 characters of the
   *   leading alphanumeric run. `AB-123` engraves as `A`, `AB`, or `AB`/`AB-`
   *   is never possible because separators are skipped and not included.
   * - Separators (`_`, `-`, `.`, etc.) at either outer edge are skipped —
   *   they are not counted toward the N characters and never appear in the engraving.
   * - Labels without any trailing alphanumeric character fall through to
   *   the full text so the engraving is never blank.
   */
  function engravingLabelText(text, style) {
    // 'none': the engraving layer keeps only what is drawn on it.
    if (style === 'none') return '';
    const str = String(text || '');
    const sliceStyle = CONTENT_SLICE_STYLES[style];
    if (!sliceStyle) return str;
    const match = sliceStyle.side === 'first'
      ? str.match(/^[^a-z0-9]*([a-z0-9]+)/i)
      : str.match(/([a-z0-9]+)[^a-z0-9]*$/i);
    if (!match) return str;
    return sliceStyle.side === 'first'
      ? match[1].slice(0, sliceStyle.count)
      : match[1].slice(-sliceStyle.count);
  }

  /**
   * Maps an engraving style to the visual style key used by the renderer
   * (`'simple'` or `'stroked'`). All content-truncating variants render as
   * simple single-line strokes because very short labels do not benefit from
   * outlined glyphs.
   */
  function engravingVisualStyle(style) {
    return style === 'stroked' ? 'stroked' : 'simple';
  }

  const api = {
    DEFAULT_LAYOUT,
    longAxisAngle,
    sanitizeLabelText,
    layoutEngravingLabel,
    engravingLabelText,
    engravingVisualStyle,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  globalScope.NestEngravingLayout = api;
})(typeof window !== 'undefined' ? window : globalThis);
