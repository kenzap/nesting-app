'use strict';

(function defineNestEngravingLayout(globalScope) {
  const DEFAULT_LAYOUT = {
    minCharHeight: 3,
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

  // Single-line letters besides A-Z, 0-9, "-" and "_", which the export and
  // the DXF preview have themselves. Lines joined end to end, in a unit box
  // with y down; ";" starts a new one.
  const EXTRA_STROKES = Object.fromEntries(Object.entries({
    '.': '.44,.9 .56,.9',
    'Б': '.85,.1 .1,.1 .1,.9 .75,.9 .9,.78 .9,.6 .75,.48 .1,.48',
    'Г': '.1,.9 .1,.1 .9,.1',
    'Ґ': '.1,.9 .1,.25 .9,.25 .9,.1',
    'Д': '.1,.9 .1,.75 .9,.75 .9,.9; .22,.75 .35,.1 .78,.1 .78,.75',
    'Ж': '.1,.1 .5,.5 .1,.9; .9,.1 .5,.5 .9,.9; .5,.1 .5,.9',
    'З': '.1,.2 .25,.1 .75,.1 .9,.22 .9,.38 .75,.48 .4,.48; .75,.48 .9,.6 .9,.78 .75,.9 .25,.9 .1,.8',
    'И': '.1,.1 .1,.9 .9,.1 .9,.9',
    'Й': '.1,.3 .1,.9 .9,.3 .9,.9; .35,.1 .5,.18 .65,.1',
    'Ё': '.9,.3 .1,.3 .1,.9 .9,.9; .1,.6 .7,.6; .28,.1 .36,.1; .64,.1 .72,.1',
    'Л': '.1,.9 .2,.8 .4,.1 .9,.1 .9,.9',
    'П': '.1,.9 .1,.1 .9,.1 .9,.9',
    'У': '.1,.1 .58,.55; .9,.1 .4,.8 .25,.9 .1,.9',
    'Ф': '.5,.1 .5,.9; .25,.22 .75,.22 .9,.35 .9,.58 .75,.7 .25,.7 .1,.58 .1,.35 .25,.22',
    'Ц': '.1,.1 .1,.78 .9,.78 .9,.9; .75,.1 .75,.78',
    'Ч': '.1,.1 .1,.45 .2,.55 .9,.55; .9,.1 .9,.9',
    'Ш': '.1,.1 .1,.9 .9,.9 .9,.1; .5,.1 .5,.9',
    'Щ': '.1,.1 .1,.78 .9,.78 .9,.9; .44,.1 .44,.78; .78,.1 .78,.78',
    'Ъ': '.1,.1 .3,.1 .3,.9 .75,.9 .9,.78 .9,.6 .75,.48 .3,.48',
    'Ы': '.1,.1 .1,.9 .5,.9 .62,.78 .62,.6 .5,.48 .1,.48; .9,.1 .9,.9',
    'Ь': '.1,.1 .1,.9 .75,.9 .9,.78 .9,.6 .75,.48 .1,.48',
    'Э': '.1,.2 .25,.1 .75,.1 .9,.25 .9,.75 .75,.9 .25,.9 .1,.8; .9,.5 .4,.5',
    'Є': '.9,.2 .75,.1 .25,.1 .1,.25 .1,.75 .25,.9 .75,.9 .9,.8; .1,.5 .6,.5',
    'Ю': '.1,.1 .1,.9; .1,.5 .35,.5; .5,.1 .75,.1 .9,.25 .9,.75 .75,.9 .5,.9 .35,.75 .35,.25 .5,.1',
    'Я': '.9,.9 .9,.1 .25,.1 .1,.22 .1,.4 .25,.5 .9,.5; .5,.5 .1,.9',
    'Љ': '.1,.9 .2,.1 .5,.1 .5,.9 .8,.9 .9,.8 .9,.6 .8,.5 .5,.5',
    'Њ': '.1,.1 .1,.9; .1,.5 .8,.5 .9,.6 .9,.8 .8,.9 .5,.9 .5,.1',
    'Џ': '.1,.1 .1,.78 .9,.78 .9,.1; .5,.78 .5,.9',
    'Ћ': '.1,.1 .7,.1; .3,.1 .3,.9; .3,.5 .75,.45 .9,.6 .9,.9',
    'Ђ': '.1,.1 .7,.1; .3,.1 .3,.9; .3,.5 .75,.45 .9,.6 .9,.78 .7,.9',
  }).map(([letter, lines]) => [letter, lines.split('; ').flatMap(line => {
    const points = line.split(' ').map(point => point.split(',').map(Number));
    return points.slice(1).map((point, i) => [points[i], point]);
  })]));
  // Drawn as the Latin letters they look like, or are closest to.
  const SAME_SHAPE = {
    А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', І: 'I', Ј: 'J', Ѕ: 'S',
    Ł: 'L', Ø: 'O', Đ: 'D', Æ: 'AE', Œ: 'OE',
  };

  // The text as it can be drawn, a space for what can't. `lossy` when that
  // was a letter or digit, not just punctuation. Accents are left off.
  function drawable(text) {
    let lossy = false;
    const draw = letter => SAME_SHAPE[letter] || (/[A-Z0-9 _-]/.test(letter) || EXTRA_STROKES[letter] ? letter : null);
    const drawn = [...String(text || '').normalize('NFC').toUpperCase()].map(letter => {
      const shape = draw(letter) || draw([...letter.normalize('NFD')][0]);
      if (!shape && /[\p{L}\p{N}]/u.test(letter)) lossy = true;
      return shape || ' ';
    }).join('').trim();
    return { text: drawn, lossy };
  }
  const sanitizeLabelText = text => drawable(text).text;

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

  const isCharacter = letter => /[\p{L}\p{N}]/u.test(letter);

  // The first or last letters and digits of a name. What separates them stays
  // but doesn't count: the first 3 of `КБ.01` are `КБ.0`, the last 1 of
  // `44924_1` is `1`.
  function shortName(name, side, count) {
    const letters = [...String(name || '').normalize('NFC')];
    const at = letters.flatMap((letter, i) => (isCharacter(letter) ? [i] : []));
    const picked = side === 'first' ? at.slice(0, count) : at.slice(-count);
    return picked.length ? letters.slice(picked[0], picked.at(-1) + 1).join('') : letters.join('');
  }

  // The words of a name that have a number, such as `КБ.01` in
  // `КБ.01 - Пластина` or `A12` in `Bracket_A12`.
  const numberWords = name => String(name || '').normalize('NFC').split(/[\s_]+/).filter(word => /\p{N}/u.test(word))
    .map(word => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''));

  // What stands for a name that is too long: those words, or else the end of
  // its last one.
  function shorterNames(name) {
    const text = String(name || '').normalize('NFC');
    const end = [...text.match(/([\p{L}\p{N}]+)[^\p{L}\p{N}]*$/u)?.[1] || ''];
    return [...numberWords(text), end.slice(-3).join(''), end.slice(-2).join('')].filter(Boolean);
  }

  // The texts to try on a part, best first. `mode` is the setting markText,
  // `names` all part names of the job. First or last characters and the part
  // number (the first word with one, or a name without any) are engraved as
  // chosen, `count` (the setting markCount) of the characters; `repeats` tells that another part gets the same. A name that is
  // shortened to fit must not stand for another part as well. Names are
  // compared as they look when drawn, and letters that can't be drawn are not
  // left out, unless a full name is still the only one of its kind.
  function labelTexts(mode, name, number, names = [], count = 3) {
    if (mode === 'off') return [];
    if (mode === 'number') return [{ text: String(number) }];
    const same = text => String(text || '').normalize('NFC').trim().toUpperCase();
    const others = names.filter(other => same(other) !== same(name));
    const choose = mode === 'first' || mode === 'last' ? text => shortName(text, mode, count)
      : mode === 'part-number' ? text => numberWords(text)[0] || text : null;
    if (choose) {
      const text = choose(name), { text: drawn, lossy } = drawable(text);
      if (!drawn || lossy) return [];
      return [{ text, ...(others.some(other => sanitizeLabelText(choose(other)) === drawn) ? { repeats: true } : {}) }];
    }
    const taken = new Set(others.flatMap(other => [other, ...shorterNames(other)]).map(sanitizeLabelText));
    const unique = text => { const { text: drawn } = drawable(text); return !!drawn && !taken.has(drawn); };
    const texts = !drawable(name).lossy || unique(name) ? [{ text: name }] : [];
    const seen = new Set([sanitizeLabelText(name)]);
    for (const text of shorterNames(name)) {
      if (drawable(text).lossy || !unique(text) || seen.has(sanitizeLabelText(text))) continue;
      seen.add(sanitizeLabelText(text));
      texts.push({ text, shortened: true });
    }
    return texts;
  }

  // The label of one part: the layout of the first text that fits, with
  // `repeats` or `shortened` from there. Null when nothing fits. A height of 0 is as large as fits.
  function layoutPartLabel({ mode, count, name, number, names, height = 0, ...part }) {
    for (const { text, ...kind } of labelTexts(mode, name, number, names, count)) {
      const layout = layoutEngravingLabel({ ...part, text, ...(height ? { minCharHeight: height, maxCharHeight: height } : {}) });
      if (layout) return { ...layout, ...kind };
    }
    return null;
  }

  // The layers of a drawing that hold engraving, by name. Where the machine
  // has a layer for marks, its layers' names decide; the layer at `setting`
  // (its place in the drawing, or 'off') then counts only if none of them is
  // named after it, and something is left to cut.
  function engravingLayerNames(layers, setting, machineLayers = []) {
    const names = (layers || []).map(layer => layer?.name).filter(Boolean);
    const placed = setting === 'off' ? null : layers?.[Number.parseInt(String(setting), 10) - 1]?.name;
    if (!machineLayers.some(layer => layer.takes === 'marks')) return placed ? [placed] : [];
    const known = name => machineLayers.find(layer => layer.names.includes(name.trim().replace(/,/g, '_').toLowerCase()));
    const marks = names.filter(name => known(name)?.cuts === false);
    if (placed && !known(placed) && names.some(name => name !== placed && !marks.includes(name))) marks.push(placed);
    return marks;
  }

  const api = {
    DEFAULT_LAYOUT,
    EXTRA_STROKES,
    longAxisAngle,
    sanitizeLabelText,
    layoutEngravingLabel,
    labelTexts,
    layoutPartLabel,
    engravingLayerNames,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  globalScope.NestEngravingLayout = api;
})(typeof window !== 'undefined' ? window : globalThis);
