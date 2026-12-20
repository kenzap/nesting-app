'use strict';

const assert = require('node:assert/strict');
const { laserPaths } = require('../main/utils/laser-paths');
const { orderForLaser, svgFromPaths } = require('../main/utils/dxf-to-svg');
const { gcodeFromPaths } = require('../main/utils/gcode');

// A frame (outer 100, hole 50) with a 20 mm part inside the hole, and a
// square drawn as four loose LINEs. Minimal DXF, one entity per block.
const square = (x, y, s) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const polyline = (points, layer = '0') => ['0', 'LWPOLYLINE', '8', layer, '90', String(points.length), '70', '1',
  ...points.flatMap(([x, y]) => ['10', String(x), '20', String(y)])];
const line = ([x1, y1], [x2, y2]) => ['0', 'LINE', '8', '0', '10', String(x1), '20', String(y1), '11', String(x2), '21', String(y2)];
const loose = square(150, 0, 30);
const dxf = ['0', 'SECTION', '2', 'ENTITIES',
  ...polyline(square(0, 0, 100)), ...polyline(square(25, 25, 50)), ...polyline(square(40, 40, 20)),
  ...loose.flatMap((point, i) => line(point, loose[(i + 1) % 4])),
  ...polyline(square(0, 0, 300), 'SHEET'),
  '0', 'ENDSEC', '0', 'EOF'].join('\n');
const bbox = { minX: 0, minY: 0, maxX: 300, maxY: 300 };
const options = { sheetLayer: 'SHEET', startCorner: 'bottom-left', bbox, orderForLaser };
const extent = path => Math.max(...path.points.map(p => p[0])) - Math.min(...path.points.map(p => p[0]));
const near = (a, b) => Math.abs(a - b) < 1e-6;

// Loose lines chain into one closed contour; nothing compensated without kerf.
const plain = laserPaths(dxf, options).filter(path => path.kind === 'cut');
assert.equal(plain.length, 4);
assert.ok(plain.every(path => path.closed));
// Laser order: the part inside the hole, then the hole, then the frame.
const sizes = plain.map(extent);
assert.ok(sizes.indexOf(20) < sizes.indexOf(50) && sizes.indexOf(50) < sizes.indexOf(100));

// Kerf 0.2: outer contours grow by 0.1 a side, the hole shrinks; the part in
// the hole is an outer contour again.
const kerfed = laserPaths(dxf, { ...options, kerf: 0.2 }).filter(path => path.kind === 'cut').map(extent).sort((a, b) => a - b);
[20.2, 30.2, 49.8, 100.2].forEach((size, i) => assert.ok(near(kerfed[i], size), `${kerfed[i]} ≠ ${size}`));

// Two 2 mm tabs on every outer contour, none in the hole.
const tabbed = laserPaths(dxf, { ...options, tabCount: 2, tabWidth: 2 }).filter(path => path.kind === 'cut');
const perimeter = points => points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - points[i][0], p[1] - points[i][1]), 0);
assert.equal(tabbed.filter(path => path.closed).length, 1);
assert.equal(tabbed.filter(path => !path.closed).length, 9);
const cutOuter = tabbed.filter(path => !path.closed && path.points.every(p => p[0] <= 100 && p[1] <= 100 && (p[0] <= 0.01 || p[0] >= 99.99 || p[1] <= 0.01 || p[1] >= 99.99)));
assert.ok(near(cutOuter.reduce((sum, path) => sum + perimeter(path.points), 0), 400 - 4));

// G-code: power as a share of GRBL's max S, laser off for every rapid move,
// the sheet outline never cut.
const gcode = gcodeFromPaths(laserPaths(dxf, options), { bbox, cutSpeed: 600, cutPower: 80, engraveSpeed: 3000, passes: 2 });
const lines = gcode.split('\n');
assert.equal(lines[5], 'G21');
assert.equal(lines[4], '; Laser mode: M4 (dynamic power)');
assert.equal(lines[2], '; Cut: 600 mm/min (F), power 80% = S800 of 1000, 2 pass(es)');
assert.equal(lines[3], '; Engrave: 3000 mm/min (F), power 20% = S200 of 1000');
assert.ok(gcode.includes('M4 S800') && gcode.includes(' F600'));
lines.forEach((line, i) => { if (line.startsWith('G0') && i > 5) assert.equal(lines[i - 1], 'M5', `laser on before ${line}`); });
assert.equal(lines.filter(line => line.startsWith('M4')).length, 8);
assert.ok(!gcode.includes('X300'));
const constant = gcodeFromPaths(laserPaths(dxf, options), { bbox, cutSpeed: 600, mode: 'M3' });
assert.ok(constant.includes('M3 S1000') && !/^M4/m.test(constant), 'M3 keeps power constant');

const svg = svgFromPaths(laserPaths(dxf, { ...options, kerf: 0.2 }), bbox);
assert.ok(svg.includes('stroke="#FF0000"') && svg.includes('viewBox="0 0 300 300"'));

console.log('laser output tests passed');
