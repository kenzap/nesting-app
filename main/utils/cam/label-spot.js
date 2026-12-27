'use strict';

// Where a number fits best on a part: the centre of the largest circle inside
// its outline. A bounding box's centre can lie outside an L-shaped part, or on
// the part nested in its corner.

function signedDistance(x, y, rings) {
  let inside = false, nearest = Infinity;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[j];
      if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
      const dx = bx - ax, dy = by - ay;
      const along = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      nearest = Math.min(nearest, Math.hypot(x - ax - along * dx, y - ay - along * dy));
    }
  }
  return inside ? nearest : -nearest;
}

// Quadrants that cannot beat the best circle so far are skipped.
function largestCircle(outline, holes = []) {
  const rings = [outline, ...holes];
  const xs = outline.map(p => p[0]), ys = outline.map(p => p[1]);
  const x1 = Math.min(...xs), x2 = Math.max(...xs), y1 = Math.min(...ys), y2 = Math.max(...ys);
  const side = Math.min(x2 - x1, y2 - y1);
  const cell = (x, y, half) => {
    const radius = signedDistance(x, y, rings);
    return { x, y, half, radius, most: radius + half * Math.SQRT2 };
  };
  let best = cell((x1 + x2) / 2, (y1 + y2) / 2, 0);
  if (!(side > 0)) return { x: best.x, y: best.y, radius: 0 };
  const queue = [];
  for (let x = x1; x < x2; x += side) {
    for (let y = y1; y < y2; y += side) queue.push(cell(x + side / 2, y + side / 2, side / 2));
  }
  while (queue.length) {
    let next = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].most > queue[next].most) next = i;
    const [current] = queue.splice(next, 1);
    if (current.radius > best.radius) best = current;
    if (current.most - best.radius <= side * .01) break;
    const half = current.half / 2;
    for (const sx of [-half, half]) for (const sy of [-half, half]) {
      queue.push(cell(current.x + sx, current.y + sy, half));
    }
  }
  return { x: best.x, y: best.y, radius: Math.max(0, best.radius) };
}

// Holes matter only where another part is nested in them; a number may cover
// an empty one.
function labelSpots(parts) {
  const centre = ring => {
    const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
    return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  };
  const centres = parts.map(part => centre(part.placedPolygon));
  return parts.map((part, owner) => {
    const angle = part.rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    const holes = (part.sourceHoles || []).filter(ring => Array.isArray(ring) && ring.length > 2)
      .map(ring => ring.map(([x, y]) => [x * c - y * s + part.tx, x * s + y * c + part.ty]))
      .filter(ring => centres.some(([x, y], other) => other !== owner && signedDistance(x, y, [ring]) > 0));
    return largestCircle(part.placedPolygon, holes);
  });
}

module.exports = { largestCircle, labelSpots };
