'use strict';

// Raster (image) engraving: burns follow the picture, stay on the part's
// material, turn and mirror with the part, and dither spreads grey into dots.
const assert = require('assert');
const { rasterGcode } = require('../main/utils/raster-engrave');
const { gcodeFromPaths } = require('../main/utils/gcode');

// BGRA pixels from rows of 'k' (black), 'w' (white), '.' (transparent), 'g' (50 % grey).
const picture = rows => {
  const height = rows.length, width = rows[0].length;
  const data = Buffer.alloc(width * height * 4);
  rows.join('').split('').forEach((ch, i) => {
    const value = ch === 'k' ? 0 : ch === 'g' ? 128 : 255;
    data.fill(value, i * 4, i * 4 + 3);
    data[i * 4 + 3] = ch === '.' ? 0 : 255;
  });
  return { width, height, data };
};
const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const point = (x, y) => `X${x.toFixed(3)} Y${y.toFixed(3)}`;

// Burning segments as [x1, y1, x2, y2, S].
function burns(lines) {
  let at = null;
  const out = [];
  for (const line of lines) {
    const m = line.match(/^G[01] X(-?[\d.]+) Y(-?[\d.]+)(?: S(\d+))?/);
    if (!m) continue;
    const next = [Number(m[1]), Number(m[2])];
    if (line.startsWith('G1') && Number(m[3]) > 0) out.push([...at, ...next, Number(m[3])]);
    at = next;
  }
  return out;
}
const options = { linesPerMm: 2, speed: 1500, power: 50, maxPower: 1000, point };

// Left half black, right half white: burns only on the left 10 mm, at 50 %.
let segs = burns(rasterGcode([{ pixels: picture(['kw']), polygon: rect(20, 10) }], options));
assert.ok(segs.length > 0);
assert.ok(segs.every(([x1, , x2, , s]) => Math.max(x1, x2) <= 10 + 1e-6 && s === 500), 'only the black half, at the set power');
assert.equal(new Set(segs.map(([, y]) => y)).size, 20, 'one sweep per 0.5 mm line');

// Transparent pixels burn nothing.
assert.equal(burns(rasterGcode([{ pixels: picture(['..']), polygon: rect(20, 10) }], options)).length, 0);

// A hole stays clear.
segs = burns(rasterGcode([{ pixels: picture(['k']), polygon: rect(20, 20), holes: [rect(10, 10, 5, 5)] }], options));
assert.ok(segs.every(([x1, y, x2]) => y < 5 || y > 15 || Math.max(x1, x2) <= 5 + 1e-6 || Math.min(x1, x2) >= 15 - 1e-6), 'no burn inside the hole');

// Turned 90° and moved: the black half (local x < 10) lands on sheet y 100–110.
segs = burns(rasterGcode([{ pixels: picture(['kw']), polygon: rect(20, 10), rotation: 90, tx: 50, ty: 100 }], options));
assert.ok(segs.length && segs.every(([x1, y]) => y >= 100 && y <= 110 && x1 >= 40 - 1e-6 && x1 <= 50 + 1e-6), 'picture turns with the part');

// Mirrored part (outline x → −x): the picture is mirrored too, black on the right.
segs = burns(rasterGcode([{ pixels: picture(['kw']), polygon: rect(20, 10, -20), mirrored: true }], options));
assert.ok(segs.length && segs.every(([x1, , x2]) => Math.min(x1, x2) >= -10 - 1e-6), 'mirrored picture');

// Vertical sweeps run along y.
segs = burns(rasterGcode([{ pixels: picture(['k']), polygon: rect(10, 10) }], { ...options, angles: [90] }));
assert.ok(segs.every(([x1, , x2]) => Math.abs(x1 - x2) < 1e-6), 'vertical lines');

// Two passes, horizontal then vertical: the second pass runs along y.
segs = burns(rasterGcode([{ pixels: picture(['k']), polygon: rect(10, 10) }], { ...options, angles: [0, 90], passes: 2 }));
const half = segs.length / 2;
assert.ok(segs.slice(0, half).every(([, y1, , y2]) => Math.abs(y1 - y2) < 1e-6), 'first pass horizontal');
assert.ok(segs.slice(half).every(([x1, , x2]) => Math.abs(x1 - x2) < 1e-6), 'second pass vertical');

// Placed 10 mm wide, centred 5 mm right of the part's centre: burns from x 15 to 25.
segs = burns(rasterGcode([{ pixels: picture(['k']), polygon: rect(30, 10), placement: { dx: 5, dy: 0, w: 10 } }], options));
assert.ok(segs.length && segs.every(([x1, , x2]) => Math.min(x1, x2) >= 15 - 1e-6 && Math.max(x1, x2) <= 25 + 1e-6), 'placed picture');
// Mirrored, the offset mirrors too: x −25 to −15.
segs = burns(rasterGcode([{ pixels: picture(['k']), polygon: rect(30, 10, -30), placement: { dx: 5, dy: 0, w: 10 }, mirrored: true }], options));
assert.ok(segs.length && segs.every(([x1, , x2]) => Math.min(x1, x2) >= -25 - 1e-6 && Math.max(x1, x2) <= -15 + 1e-6), 'mirrored placement');
// Free proportion: 20 × 4 mm on a 20 × 20 part burns only y 8 to 12.
segs = burns(rasterGcode([{ pixels: picture(['k']), polygon: rect(20, 20), placement: { dx: 0, dy: 0, w: 20, h: 4 } }], options));
assert.ok(segs.length && segs.every(([, y]) => y >= 8 - 1e-6 && y <= 12 + 1e-6), 'stretched picture');
// Turned 90° counter-clockwise: the black left half (x 0–10, y 5–15) ends up at x 5–15, y 0–10.
segs = burns(rasterGcode([{ pixels: picture(['kw']), polygon: rect(20, 20), placement: { dx: 0, dy: 0, w: 20, h: 10, rotation: 90 } }], options));
assert.ok(segs.length && segs.every(([x1, y, x2]) => y <= 10 + 1e-6 && Math.min(x1, x2) >= 5 - 1e-6 && Math.max(x1, x2) <= 15 + 1e-6), 'turned picture');
// Mirrored, the same picture lands mirrored: x −15 to −5, y 0–10.
segs = burns(rasterGcode([{ pixels: picture(['kw']), polygon: rect(20, 20, -20), mirrored: true, placement: { dx: 0, dy: 0, w: 20, h: 10, rotation: 90 } }], options));
assert.ok(segs.length && segs.every(([x1, y, x2]) => y <= 10 + 1e-6 && Math.min(x1, x2) >= -15 - 1e-6 && Math.max(x1, x2) <= -5 + 1e-6), 'mirrored turned picture');

// Dither: 50 % grey becomes about half the dots at full power.
const ditherSegs = burns(rasterGcode([{ pixels: picture(['g']), polygon: rect(20, 20) }], { ...options, mode: 'dither' }));
const burnt = ditherSegs.reduce((sum, [x1, y1, x2, y2]) => sum + Math.hypot(x2 - x1, y2 - y1), 0);
assert.ok(ditherSegs.every(seg => seg[4] === 500), 'dither burns at full engraving power');
assert.ok(burnt > 0.4 * 800 && burnt < 0.6 * 800, `about half burnt (${burnt.toFixed(1)} of 800 mm: 40 lines of 20 mm)`);

// In the G-code file: pictures come before cuts, and the header says how.
const gcode = gcodeFromPaths([{ kind: 'cut', closed: true, points: rect(20, 10) }], {
  bbox: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, cutSpeed: 600,
  images: { parts: [{ pixels: picture(['kw']), polygon: rect(20, 10) }], linesPerMm: 2, angles: [0, 90], mode: 'grayscale', speed: 1500, power: 50, passes: 2 },
}).split('\n');
assert.match(gcode.find(line => line.startsWith('; Images')), /1500 mm\/min.*S500.*2 lines\/mm, grayscale, 2 pass\(es\): horizontal \+ vertical/);
const firstCut = gcode.findIndex(line => / F600$/.test(line));
assert.ok(gcode.findIndex(line => /S500 F1500/.test(line)) < firstCut, 'pictures before cuts');

console.log('raster engrave tests passed');
