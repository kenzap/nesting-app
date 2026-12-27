'use strict';

// Cuts in the leftover sheet, made after all parts: one straight cut that
// saves the largest unused strip, and slices through the scrap between parts.
const SCRAP_LAYER = { name: 'CAM_SCRAP', color: '#E0762F' };
const MIN_OFFCUT = 20; // mm: a narrower strip is not worth keeping
const MIN_SLICE = 5; // mm
const MODES = ['off', 'offcut', 'slice', 'both'];

const subtract = (spans, [lo, hi]) => spans.flatMap(([a, b]) => (hi <= a || lo >= b ? [[a, b]]
  : [[a, Math.min(b, lo)], [Math.max(a, hi), b]].filter(([p, q]) => q > p)));

// Where an axis-aligned line runs inside a ring. `across` and `along` are the
// coordinates (0 or 1) perpendicular to and along the line.
function insideSpans(ring, at, across, along) {
  const hits = [];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    if ((a[across] > at) !== (b[across] > at)) {
      hits.push(a[along] + (b[along] - a[along]) * (at - a[across]) / (b[across] - a[across]));
    }
  });
  hits.sort((a, b) => a - b);
  return hits.flatMap((hit, i) => (i % 2 ? [] : [[hit, hits[i + 1]]])).filter(([, end]) => end !== undefined);
}

// Where the line comes closer than `gap` to a segment: a rectangle around it
// with a disc at each end, which is convex, so the result is one span.
function nearSpan(a, b, at, across, along, gap) {
  let lo = Infinity, hi = -Infinity;
  for (const p of [a, b]) {
    const off = Math.abs(at - p[across]);
    if (off >= gap) continue;
    const reach = Math.sqrt(gap * gap - off * off);
    lo = Math.min(lo, p[along] - reach); hi = Math.max(hi, p[along] + reach);
  }
  const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
  if (length) {
    const nx = -dy / length * gap, ny = dx / length * gap;
    const box = [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]];
    for (const [p, q] of insideSpans(box, at, across, along)) { lo = Math.min(lo, p); hi = Math.max(hi, q); }
  }
  return hi > lo ? [lo, hi] : null;
}

/**
 * parts: rings the cuts must stay clear of; paths: open point lists likewise.
 * Returns the cuts in cutting order, and the strip that is saved.
 */
function planSkeleton(parts, paths, frame, { skeleton = 'off', skeletonSpacing = 200, skeletonGap = 2 }) {
  if (!MODES.includes(skeleton) || !Number.isFinite(skeletonSpacing) || skeletonSpacing < 10
    || !Number.isFinite(skeletonGap) || skeletonGap < 0.1) throw new Error('Invalid skeleton cuts');
  const result = { lines: [], offcut: null };
  if (skeleton === 'off' || !parts.length) return result;
  const sheet = [[frame.minX, frame.minY], [frame.maxX, frame.maxY]];
  const obstacles = [...parts.map(ring => ({ ring, closed: true })), ...paths.map(ring => ({ ring, closed: false }))]
    .map(({ ring, closed }) => ({ ring, closed, box: [0, 1].map(axis => {
      const values = ring.map(p => p[axis]);
      return [Math.min(...values), Math.max(...values)];
    }) }));
  // The parts of a line, from edge to edge, that lie on the material and clear
  // of everything that is kept.
  function open(at, across, [from, to], gap) {
    const along = 1 - across;
    let spans = [[from, to]];
    if (frame.stock) {
      const material = insideSpans(frame.stock.outline, at, across, along);
      spans = material.map(([a, b]) => [Math.max(a, from), Math.min(b, to)]).filter(([a, b]) => b > a);
      for (const hole of frame.stock.voids || []) {
        for (const span of insideSpans(hole, at, across, along)) spans = subtract(spans, span);
      }
    }
    for (const { ring, closed, box } of obstacles) {
      if (at <= box[across][0] - gap || at >= box[across][1] + gap) continue;
      if (closed) for (const span of insideSpans(ring, at, across, along)) spans = subtract(spans, span);
      for (let i = closed ? 0 : 1; i < ring.length; i++) {
        const span = nearSpan(ring[(i || ring.length) - 1], ring[i], at, across, along, gap);
        if (span) spans = subtract(spans, span);
      }
    }
    return spans;
  }
  const line = (at, across, [a, b]) => (across ? [{ x: a, y: at }, { x: b, y: at }] : [{ x: at, y: a }, { x: at, y: b }]);

  const work = [0, 1].map(axis => [sheet[0][axis], sheet[1][axis]]);
  let last = [];
  if (skeleton !== 'slice') {
    let best = 0, choice = null;
    for (const axis of [0, 1]) {
      const [from, to] = work[axis], width = work[1 - axis][1] - work[1 - axis][0];
      const lo = Math.min(...obstacles.map(({ box }) => box[axis][0])) - skeletonGap;
      const hi = Math.max(...obstacles.map(({ box }) => box[axis][1])) + skeletonGap;
      for (const [size, at, side] of [[to - hi, hi, 1], [lo - from, lo, 0]]) {
        if (size >= MIN_OFFCUT && size * width > best) { best = size * width; choice = { axis, at, side, size }; }
      }
    }
    if (choice) {
      const { axis, at, side } = choice;
      last = open(at, axis, work[1 - axis], 0).map(span => line(at, axis, span));
      if (last.length) {
        const kept = work.map(range => [...range]);
        kept[axis][1 - side] = at;
        work[axis][side] = at;
        result.offcut = { x: kept[0][0], y: kept[1][0], width: kept[0][1] - kept[0][0], height: kept[1][1] - kept[1][0] };
      }
    }
  }
  if (skeleton !== 'offcut') {
    for (const axis of [0, 1]) {
      const [from, to] = work[axis], count = Math.ceil((to - from) / skeletonSpacing - 1e-9);
      for (let i = 1; i < count; i++) {
        const at = from + (to - from) * i / count;
        const cuts = open(at, axis, work[1 - axis], skeletonGap).filter(([a, b]) => b - a >= MIN_SLICE)
          .map(span => line(at, axis, span));
        // Back and forth, so the head does not return after every line.
        result.lines.push(...(i % 2 ? cuts : cuts.reverse().map(([a, b]) => [b, a])));
      }
    }
  }
  result.lines.push(...last);
  return result;
}

module.exports = { planSkeleton, SCRAP_LAYER };
