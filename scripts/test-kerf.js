'use strict';

// The geometry of kerf correction (shared/kerf.js): what is cut lies half a
// kerf outside the part and inside its holes, as the same kind of lines.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const jsts = {};
new Function('exports', 'module', fs.readFileSync(path.join(__dirname, '../node_modules/jsts/dist/jsts.min.js'), 'utf8'))(jsts, { exports: jsts });
const G = require('../renderer/utils/dxf-geometry');
const { moveOutline, moveLines, linesToCut, forSheets } = require('../shared/kerf');

const near = (a, b, tolerance = 1e-9, text = '') => assert.ok(Math.abs(a - b) <= tolerance, `${text} ${a} ≠ ${b}`);
const poly = (points, extra = {}) => ({ type: 'LWPOLYLINE', layer: 'CUT', closed: true, vertices: points.map(([x, y, bulge]) => ({ x, y, z: 0, ...(bulge ? { bulge } : {}) })), ...extra });
const seg = (a, b, extra = {}) => ({ type: 'LINE', layer: 'CUT', start: { x: a[0], y: a[1], z: 0 }, end: { x: b[0], y: b[1], z: 0 }, ...extra });
const square = (x, y, s) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const points = entity => (entity.type === 'CIRCLE' ? G.circleToPoints(entity) : G.polylineVerticesToPoints(entity.vertices, true));
const box = entity => { const b = G.bboxFromPoints(points(entity)); return [b.minX, b.minY, b.maxX, b.maxY]; };
const sameBox = (entity, expected, tolerance) => box(entity).forEach((value, i) => near(value, expected[i], tolerance, `side ${i}`));
const ringArea = ring => Math.abs(G.polygonSignedArea(ring.map(([x, y]) => ({ x, y }))));

// A plate with a round and a square hole, and an island in the square one.
{
  const { entities, outline, narrow } = moveLines([
    poly(square(0, 0, 100)), { type: 'CIRCLE', layer: 'CUT', handle: 'A1', center: { x: 20, y: 20, z: 0 }, radius: 5 },
    poly(square(40, 40, 40)), poly([...square(50, 50, 10)].reverse()),
    seg([5, 90], [30, 90]),
  ], square(0, 0, 100), 0.2);
  assert.equal(outline, true);
  assert.equal(narrow, 0);
  sameBox(entities[0].kerf[0], [-0.1, -0.1, 100.1, 100.1]);
  near(entities[1].kerf[0].radius, 4.9);
  sameBox(entities[2].kerf[0], [40.1, 40.1, 79.9, 79.9]);
  sameBox(entities[3].kerf[0], [49.9, 49.9, 60.1, 60.1]);
  assert.equal(entities[4].kerf, undefined, 'an open cut stays where it is drawn');
  assert.equal(entities[0].vertices[0].x, 0, 'the drawing itself is untouched');
  // The replacement keeps what is not geometry.
  const [circle] = linesToCut(entities[1]);
  assert.deepEqual([circle.type, circle.layer, circle.handle, circle.kerf], ['CIRCLE', 'CUT', 'A1', undefined]);
  assert.deepEqual(linesToCut(entities[4]), [entities[4]]);
}

// Marks stay, and one around a hole doesn't turn the hole into a part.
{
  const { entities } = moveLines([poly(square(0, 0, 100)), poly(square(10, 10, 30), { layer: 'MARK' }), poly(square(20, 20, 10))],
    square(0, 0, 100), 0.2, entity => entity.layer !== 'MARK');
  assert.equal(entities[1].kerf, undefined);
  sameBox(entities[2].kerf[0], [20.1, 20.1, 29.9, 29.9]);
}

// Loose lines and arcs in any order and direction stay lines and arcs: a slot
// with round ends, 30 long and 10 wide.
{
  const arcOf = (x, from, to) => ({ type: 'ARC', layer: 'CUT', center: { x, y: 5, z: 0 }, radius: 5, startAngle: from, endAngle: to });
  const drawing = [seg([25, 10], [5, 10]), arcOf(25, -Math.PI / 2, Math.PI / 2), seg([25, 0], [5, 0]), arcOf(5, Math.PI / 2, 3 * Math.PI / 2)];
  const polygon = [...Array.from({ length: 41 }, (_, i) => [25 + 5 * Math.sin(i * Math.PI / 40), 5 - 5 * Math.cos(i * Math.PI / 40)]),
    ...Array.from({ length: 41 }, (_, i) => [5 - 5 * Math.sin(i * Math.PI / 40), 5 + 5 * Math.cos(i * Math.PI / 40)])];
  const { entities, outline } = moveLines(drawing, polygon, 0.3);
  assert.equal(outline, true);
  assert.deepEqual(entities.map(e => e.kerf.map(k => k.type).join()), ['LINE', 'ARC', 'LINE', 'ARC']);
  near(entities[0].kerf[0].start.y, 10.15);
  near(entities[2].kerf[0].start.y, -0.15);
  near(entities[1].kerf[0].radius, 5.15);
  const ends = G.getArcEndpoints(entities[3].kerf[0]);
  near(ends.start.y, 10.15, 1e-6);
  near(ends.end.y, -0.15, 1e-6);
  // The same line drawn twice doesn't get in the way.
  const twice = moveLines([...drawing, seg([5, 0], [25, 0])], polygon, 0.3);
  assert.equal(twice.outline, true);
  assert.deepEqual(twice.entities[4].kerf, twice.entities[2].kerf);
  // A gap in the outline can't be followed, and is reported.
  assert.equal(moveLines(drawing.slice(1), polygon, 0.3).outline, false);
}

// Bulges: rounded corners grow outside, and shrink where they are hollow. A
// hollow one smaller than half the kerf goes, and its neighbours meet.
{
  const b = Math.tan(Math.PI / 8);
  const rounded = poly([[2, 0], [98, 0, b], [100, 2], [100, 98, b], [98, 100], [2, 100, b], [0, 98], [0, 2, b]]);
  const { entities } = moveLines([rounded], square(0, 0, 100), 0.4);
  const [moved] = entities[0].kerf;
  assert.equal(moved.vertices.length, 8);
  sameBox(moved, [-0.2, -0.2, 100.2, 100.2], 1e-6);
  const info = G.bulgeToArcInfo(moved.vertices[1], moved.vertices[2], moved.vertices[1].bulge);
  near(info.radius, 2.2, 1e-9);
  near(info.center.x, 98, 1e-9);

  const notch = poly([[0, 0], [100, 0], [100, 50], [50.1, 50, -b], [50, 50.1], [50, 100], [0, 100]]);
  const outline = [[0, 0], [100, 0], [100, 50], [50, 50], [50, 100], [0, 100]];
  const [swallowed] = moveLines([notch], outline, 0.4).entities[0].kerf;
  assert.equal(swallowed.vertices.length, 6);
  assert.ok(swallowed.vertices.some(p => Math.hypot(p.x - 50.2, p.y - 50.2) < 1e-9));
}

// The nesting outline has chords there. As wide as the rounding or wider, the
// cut leaves one sharp corner and no specks; a wider rounding stays round.
{
  const hollow = Array.from({ length: 9 }, (_, i) => [51 - Math.sin(Math.PI / 2 * i / 8), 51 - Math.cos(Math.PI / 2 * i / 8)].map(v => Math.round(v * 1e6) / 1e6));
  const angle = [[0, 0], [100, 0], [100, 50], ...hollow, [50, 100], [0, 100]];
  const drawing = poly([[0, 0], [100, 0], [100, 50], [51, 50, -Math.tan(Math.PI / 8)], [50, 51], [50, 100], [0, 100]]);
  const cut = d => moveLines([drawing], angle, 2 * d).entities.flatMap(linesToCut);
  for (const d of [1, 1.01, 1.5]) {
    for (const ring of [angle, [...angle].reverse()]) {
      const moved = moveOutline(ring, d, cut(d));
      assert.equal(moved.length, 6, `moved by ${d}`);
      assert.ok(moved.some(([x, y]) => Math.hypot(x - 50 - d, y - 50 - d) < 1e-3));
    }
  }
  for (const d of [0.5, 0.95]) {
    const moved = moveOutline(angle, d, cut(d));
    assert.ok(moved.length > 6 && !moved.some(([x, y]) => Math.hypot(x - 50 - d, y - 50 - d) < 1e-3), `moved by ${d}`);
  }
}

// A needle: its tip is rounded instead of growing a long spike.
{
  const needle = [[0, 0], [100, -2], [100, 2]];
  const [moved] = moveLines([poly(needle)], needle, 0.2).entities[0].kerf;
  assert.ok(box(moved)[0] > -0.11 && box(moved)[0] < -0.099, `tip at ${box(moved)[0]}`);
  const ring = moveOutline(needle, 0.1);
  assert.ok(Math.min(...ring.map(p => p[0])) < box(moved)[0] + 1e-9 && Math.min(...ring.map(p => p[0])) > -0.12, 'the outline contains it');
}

// Holes narrower than the cut are left as drawn and counted.
{
  const { entities, narrow } = moveLines([poly(square(0, 0, 50)), poly([[10, 10], [30, 10], [30, 10.15], [10, 10.15]]),
    { type: 'CIRCLE', layer: 'CUT', center: { x: 40, y: 40, z: 0 }, radius: 0.08 }], square(0, 0, 50), 0.2);
  assert.equal(narrow, 2);
  assert.equal(entities[1].kerf, undefined);
  assert.equal(entities[2].kerf, undefined);
}

// A slot from the edge, narrower than the cut, closes.
{
  const slotted = [[0, 0], [100, 0], [100, 100], [50.05, 100], [50.05, 50], [49.95, 50], [49.95, 100], [0, 100]];
  const { entities, narrow, outline } = moveLines([poly(slotted)], slotted, 0.2);
  assert.equal(outline, true);
  assert.equal(narrow, 1);
  sameBox(entities[0].kerf[0], [-0.1, -0.1, 100.1, 100.1], 1e-6);
  near(ringArea(moveOutline(slotted, 0.1)), 100.2 ** 2, 1e-3);
}

// Ellipses and closed splines become fine polylines at the right distance.
{
  const ellipse = { type: 'ELLIPSE', layer: 'CUT', center: { x: 0, y: 0, z: 0 }, majorAxisEndPoint: { x: 40, y: 0, z: 0 }, axisRatio: 0.5, startParameter: 0, endParameter: 2 * Math.PI };
  const polygon = G.ellipseToPoints(ellipse).map(p => [p.x, p.y]);
  const [moved] = moveLines([ellipse], polygon, 0.2).entities[0].kerf;
  assert.equal(moved.type, 'LWPOLYLINE');
  assert.equal(moved.closed, true);
  sameBox(moved, [-40.1, -20.1, 40.1, 20.1], 2e-3);
  const fine = Array.from({ length: 20000 }, (_, i) => [40 * Math.cos(i * Math.PI / 10000), 20 * Math.sin(i * Math.PI / 10000)]);
  for (const p of moved.vertices.filter((_, i) => i % 7 === 0)) {
    near(Math.min(...fine.map(([x, y]) => Math.hypot(p.x - x, p.y - y))), 0.1, 3e-3, 'distance from the ellipse');
  }
}

// Two parts exactly one kerf apart cut along the same line, turned or not.
{
  const width = 0.17, left = moveOutline(square(0, 0, 100), width / 2);
  const right = moveOutline(square(100 + width, 0, 100).reverse(), width / 2);
  near(Math.max(...left.map(p => p[0])), Math.min(...right.map(p => p[0])), 1e-9);
}

// Random outlines, checked against the general offset of another library.
{
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const { geom, operation } = jsts, factory = new geom.GeometryFactory();
  const params = new operation.buffer.BufferParameters();
  params.setJoinStyle(operation.buffer.BufferParameters.JOIN_MITRE);
  params.setMitreLimit(50);
  const polygon = ring => factory.createPolygon(factory.createLinearRing([...ring, ring[0]].map(([x, y]) => new geom.Coordinate(x, y))));
  let checked = 0;
  for (let run = 0; run < 400; run++) {
    const n = 3 + Math.floor(random() * 14);
    const ring = Array.from({ length: n }, (_, i) => {
      const angle = (i + random() * 0.8) * 2 * Math.PI / n, r = 5 + random() * 60;
      return [r * Math.cos(angle), r * Math.sin(angle)];
    });
    const d = (random() - 0.3) * 1.5, source = polygon(ring);
    if (!source.isValid()) continue;
    const moved = moveOutline(run % 2 ? [...ring].reverse() : ring, d);
    if (!moved) { assert.ok(d < 0); continue; }
    checked++;
    const own = polygon(moved);
    assert.ok(own.isValid(), `run ${run} crosses itself`);
    // Between the offset with all corners sharp and the one with all round.
    const sharp = operation.buffer.BufferOp.bufferOp(source, d, params);
    const round = source.buffer(d, 32);
    const area = own.getArea(), [least, most] = [round.getArea(), sharp.getArea()].sort((a, b) => a - b);
    if (sharp.getGeometryType() !== 'Polygon' || sharp.getNumInteriorRing?.()) continue;
    assert.ok(area <= most + 0.01 && area >= least - 0.01, `run ${run}: ${area} not in ${least}…${most}`);
    const { entities } = moveLines([poly(ring)], ring, 2 * Math.abs(d));
    if (d > 0) {
      const line = entities[0].kerf[0], lined = Math.abs(G.polygonSignedArea(points(line)));
      assert.ok(lined <= area + 0.01 && lined >= round.getArea() - 0.05, `run ${run}: cut line ${lined}, outline ${area}`);
    }
  }
  assert.ok(checked > 200, `only ${checked} outlines`);
}

assert.equal(forSheets([]), undefined);
assert.equal(forSheets([null, { width: 0, by: 'kenzap' }]), null);
assert.deepEqual(forSheets([{ width: 0.2, by: 'machine' }, { width: 0.2, by: 'machine' }]), { width: 0.2, by: 'machine' });
assert.deepEqual(forSheets([{ width: 0.3, by: 'kenzap' }, null]), { mixed: [0, 0.3] });

console.log('Kerf: outlines, holes, islands, arcs, slots, sharp corners, ellipses, drawing gaps and random shapes passed.');
