'use strict';

// Check both the sampled drawing and the conservative solver contour.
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

// Every edge of the enclosing polygon must be tangent, including the
// closing edge. A vertex-only distance check would miss inscribed chords.
function checkTangents(points, radius) {
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i];
    const distance = Math.abs(a.x*b.y - a.y*b.x) / Math.hypot(b.x-a.x,b.y-a.y);
    assert.ok(Math.abs(distance - radius) < 1e-8, `edge ${i} is at ${distance}, expected ${radius}`);
  }
}
for (const radius of [1,10,20,100,1000,2500,5000]) {
  const center = { x: 113.125, y: -92.625 };
  const entity = { type:'CIRCLE', center, radius, layer:'CUT' };
  const ring = geometry.closePointRing(geometry.circleToPoints(entity));
  const contour = geometry.createNestingContour([entity]);
  const local = p => ({x:p.x-center.x, y:p.y-center.y});
  for (const order of [ring,[...ring].reverse()]) {
    const outer = contour(order).map(local);
    const inner = contour(order,true).map(local);
    checkTangents(outer, radius);
    assert.equal(Math.sign(geometry.polygonSignedArea(outer)), Math.sign(geometry.polygonSignedArea(order)));
    for (const points of [outer,inner,order.map(local)]) {
      for (const limit of Object.values(geometry.bboxFromPoints(points))) {
        assert.ok(Math.abs(Math.abs(limit)-radius) < 1e-8, 'axial extrema stay exact');
      }
    }
    assert.ok(inner.every(p => Math.hypot(p.x,p.y) <= radius+1e-8),'never enlarge a circular hole');
  }
}

const start = {x:-100,y:0,bulge:1}, end = {x:100,y:0};
const half = [start,...geometry.bulgeToPoints(start,end,1),start];
const bulged = {type:'LWPOLYLINE',closed:true,vertices:[start,end]};
const arc = {type:'ARC',center:{x:0,y:0},radius:100,startAngle:Math.PI,endAngle:0};
for (const entity of [bulged,arc]) {
  const contour = geometry.createNestingContour([entity]);
  const outside = contour(half);
  checkTangents(outside.slice(0,-1),100);
  assert.deepEqual(outside.at(-2),end,'preserve the join to the diameter');
  assert.deepEqual(outside.at(-1),start);
  assert.equal(contour(half,true),half,'convex opening keeps inscribed chords');
  assert.equal(geometry.createNestingContour([{...entity,layer:'MARK'}],'MARK')(half),half);
}
const clockwise = {type:'LWPOLYLINE',closed:true,vertices:[{...end,bulge:-1},{x:-100,y:0}]};
checkTangents(geometry.createNestingContour([clockwise])([...half].reverse()).slice(1),100);
const notch = [...half.slice(0,-1),{x:100,y:-200},{x:-100,y:-200},start];
const notchContour = geometry.createNestingContour([arc]);
assert.equal(notchContour(notch),notch,'concave material already reserves the curved boundary');
checkTangents(notchContour(notch,true).slice(0,-3),100);
const oval = {type:'ELLIPSE',center:{x:0,y:0},majorAxisEndPoint:{x:60,y:80},axisRatio:0.5};
const outline = geometry.createNestingContour([oval])(geometry.closePointRing(geometry.ellipseToPoints(oval)));
checkTangents(outline.map(p=>({x:(.6*p.x+.8*p.y)/100,y:(-.8*p.x+.6*p.y)/50})),1);
console.log('Arc tessellation: sampling tolerance, cap, tangencies, extrema, winding and openings passed.');
