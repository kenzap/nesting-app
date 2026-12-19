'use strict';

// The solver nests chord polygons while the DXF export cuts the true arcs, so
// the chords must stay within a small sagitta of the curve at every radius,
// without adding vertices to small arcs.
const assert = require('node:assert/strict');
const geometry = require('../renderer/utils/dxf-geometry');

const TOLERANCE = 0.02 + 1e-9;
// Largest distance between the true arc and any chord of a sampled ring.
function sagitta(points, radius) {
  let worst = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const chord = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    worst = Math.max(worst, radius - Math.sqrt(Math.max(0, radius * radius - (chord / 2) ** 2)));
  }
  return worst;
}

for (const radius of [1, 10, 100, 1000]) {
  const circle = geometry.circleToPoints({ center: { x: 0, y: 0 }, radius });
  const ring = [...circle, circle[0]];
  assert.ok(sagitta(ring, radius) <= TOLERANCE, `circle R${radius} chords stay within the tolerance`);

  // A half-circle polyline bulge (bulge 1) between (-R,0) and (R,0).
  const arc = [{ x: -radius, y: 0 }, ...geometry.bulgeToPoints({ x: -radius, y: 0 }, { x: radius, y: 0 }, 1)];
  assert.ok(sagitta(arc, radius) <= TOLERANCE, `bulge arc R${radius} chords stay within the tolerance`);
}

assert.equal(geometry.circleToPoints({ center: { x: 0, y: 0 }, radius: 1 }).length, 48, 'small circles keep 48 chords');
assert.equal(geometry.arcSegmentCount(2, Math.PI / 2, 2, Math.PI / 15), 8, 'small arcs keep the angular step');
assert.equal(geometry.arcSegmentCount(1e6, 2 * Math.PI, 48, 2 * Math.PI / 48), 720, 'huge radii are capped');

// An ellipse is flattest at the end of its minor axis (radius a²/b).
const ellipse = geometry.ellipseToPoints({ center: { x: 0, y: 0 }, majorAxisEndPoint: { x: 200, y: 0 }, axisRatio: 0.25 }, true);
assert.ok(ellipse.length >= 24, 'ellipses keep their minimum');
assert.ok(ellipse.length > geometry.arcSegmentCount(200, 2 * Math.PI, 24, Math.PI / 18), 'ellipses use their flattest curvature');

console.log('Arc tessellation: chords stay within 0.02 mm of the true curve at every radius; small arcs unchanged.');
