'use strict';

// Line-by-line (raster) engraving of part pictures for GRBL lasers, like
// LaserGRBL's image mode, written into the same G-code as the cuts. The
// laser sweeps parallel lines across the sheet at the chosen line density,
// each pass at its own angle (e.g. horizontal then vertical); each line only burns where the picture lies on the part's
// material (holes stay clear). Grey levels are either power per dot
// (grayscale) or full power dots spread by Floyd–Steinberg (dither).
const { imageRect } = require('../../shared/engrave-image');

const RAD = Math.PI / 180;
const MAX_DOTS = 40e6;

// 0 (white or transparent) to 1 (black) for one BGRA pixel.
function darknessAt(pixels, px, py) {
  const i = (py * pixels.width + px) * 4;
  const data = pixels.data;
  const luminance = (0.114 * data[i] + 0.587 * data[i + 1] + 0.299 * data[i + 2]) / 255;
  return (1 - luminance) * (data[i + 3] / 255);
}

// Where one sweep line crosses the part's rings, as distances along it.
function crossings(edges, offset) {
  const hits = [];
  for (const [a1, t1, a2, t2] of edges) {
    if ((a1 > offset) !== (a2 > offset)) hits.push(t1 + (offset - a1) / (a2 - a1) * (t2 - t1));
  }
  return hits.sort((a, b) => a - b);
}

// One part's dots: a grid of sweep lines (rows) by dots along them (cols),
// darkness per dot, or -1 where nothing is burnt.
function partGrid(part, dir, nor, step) {
  const { pixels, polygon, rotation = 0, tx = 0, ty = 0 } = part;
  const rect = imageRect(polygon, pixels.width, pixels.height, part.placement, part.mirrored);
  if (!rect) return null;
  const cos = Math.cos(rotation * RAD);
  const sin = Math.sin(rotation * RAD);
  const toSheet = ([x, y]) => [cos * x - sin * y + tx, sin * x + cos * y + ty];
  const along = ([x, y]) => x * dir[0] + y * dir[1];
  const across = ([x, y]) => x * nor[0] + y * nor[1];
  // The picture's own frame: turned by rect.rotation about its centre.
  const turnCos = Math.cos(rect.rotation * RAD);
  const turnSin = Math.sin(rect.rotation * RAD);
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
    const ox = sx * rect.w / 2;
    const oy = sy * rect.h / 2;
    return toSheet([rect.cx + turnCos * ox - turnSin * oy, rect.cy + turnSin * ox + turnCos * oy]);
  });
  const aMin = Math.min(...corners.map(along));
  const nMin = Math.min(...corners.map(across));
  const cols = Math.ceil((Math.max(...corners.map(along)) - aMin) / step);
  const rows = Math.ceil((Math.max(...corners.map(across)) - nMin) / step);
  if (rows * cols > MAX_DOTS) throw Object.assign(new Error('Picture too large to engrave'), { code: 'IMAGE_TOO_LARGE' });
  const edges = [];
  for (const ring of [polygon, ...(part.holes || [])]) {
    if (!Array.isArray(ring) || ring.length < 3) continue;
    const placed = ring.map(toSheet);
    placed.forEach((point, i) => {
      const next = placed[(i + 1) % placed.length];
      edges.push([across(point), along(point), across(next), along(next)]);
    });
  }
  const grid = new Float32Array(rows * cols).fill(-1);
  const { width, height } = pixels;
  for (let r = 0; r < rows; r++) {
    const offset = nMin + (r + 0.5) * step;
    const hits = crossings(edges, offset);
    let hit = 0;
    for (let c = 0; c < cols; c++) {
      const t = aMin + (c + 0.5) * step;
      while (hit < hits.length && hits[hit] <= t) hit++;
      if (hit % 2 === 0) continue;
      // Back to the part's own coordinates, then into the picture.
      const dx = dir[0] * t + nor[0] * offset - tx;
      const dy = dir[1] * t + nor[1] * offset - ty;
      const qx = cos * dx + sin * dy - rect.cx;
      const qy = -sin * dx + cos * dy - rect.cy;
      const u = (turnCos * qx + turnSin * qy) / rect.w + 0.5;
      const v = (-turnSin * qx + turnCos * qy) / rect.h + 0.5;
      if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
      const px = Math.min(width - 1, Math.floor((part.mirrored ? 1 - u : u) * width));
      const py = Math.min(height - 1, Math.floor((1 - v) * height));
      grid[r * cols + c] = darknessAt(pixels, px, py);
    }
  }
  return { grid, rows, cols, aMin, nMin };
}

// Floyd–Steinberg on the burnable dots, sweeping like the laser.
function dither(grid, rows, cols) {
  for (let r = 0; r < rows; r++) {
    const forward = r % 2 === 0;
    for (let k = 0; k < cols; k++) {
      const c = forward ? k : cols - 1 - k;
      const i = r * cols + c;
      if (grid[i] < 0) continue;
      const value = grid[i] >= 0.5 ? 1 : 0;
      const error = grid[i] - value;
      grid[i] = value;
      const side = forward ? 1 : -1;
      const spread = (dr, dc, share) => {
        const rr = r + dr, cc = c + dc * side;
        if (rr >= rows || cc < 0 || cc >= cols) return;
        const j = rr * cols + cc;
        if (grid[j] >= 0) grid[j] = Math.min(1, Math.max(0, grid[j] + error * share));
      };
      spread(0, 1, 7 / 16);
      spread(1, -1, 3 / 16);
      spread(1, 0, 5 / 16);
      spread(1, 1, 1 / 16);
    }
  }
}

/**
 * G-code lines engraving every part picture.
 * parts: [{ pixels: { width, height, data (BGRA) }, polygon, holes, placement, mirrored, rotation, tx, ty }]
 * angles: one sweep angle per pass, repeated when there are more passes.
 * point(x, y): sheet millimetres to the G-code's "X… Y…" words.
 */
function rasterGcode(parts, {
  angles = [0], linesPerMm = 10, mode = 'grayscale', speed = 3000, power = 50, maxPower = 1000,
  passes = 1, laserOn = 'M4', point,
}) {
  const step = 1 / Math.min(20, Math.max(1, Number(linesPerMm) || 10));
  const sweeps = (Array.isArray(angles) && angles.length ? angles : [0]).map(angle => Number(angle) || 0);
  const top = Math.round(Math.min(100, Math.max(0, power)) / 100 * maxPower);
  const lines = [];
  for (const part of parts) {
    const grids = new Map();
    for (let pass = 0; pass < Math.max(1, passes); pass++) {
      const angle = sweeps[pass % sweeps.length];
      const dir = [Math.cos(angle * RAD), Math.sin(angle * RAD)];
      const nor = [-dir[1], dir[0]];
      if (!grids.has(angle)) {
        const made = partGrid(part, dir, nor, step);
        if (made && mode === 'dither') dither(made.grid, made.rows, made.cols);
        grids.set(angle, made);
      }
      const dots = grids.get(angle);
      if (!dots) continue;
      const { grid, rows, cols, aMin, nMin } = dots;
      // Power steps of 1 % keep neighbouring dots of near-equal grey together.
      const strength = i => (grid[i] <= 0 ? 0 : Math.round(Math.round(grid[i] * 100) / 100 * top));
      const at = (t, offset) => point(dir[0] * t + nor[0] * offset, dir[1] * t + nor[1] * offset);
      for (let r = 0; r < rows; r++) {
        let first = -1, last = -1;
        for (let c = 0; c < cols; c++) {
          if (strength(r * cols + c) > 0) { if (first < 0) first = c; last = c; }
        }
        if (first < 0) continue;
        const offset = nMin + (r + 0.5) * step;
        const forward = r % 2 === 0;
        const order = [];
        for (let c = first; c <= last; c++) order.push(c);
        if (!forward) order.reverse();
        // A dot spans [c, c + 1) steps along the line; going back it is
        // entered from its far edge.
        const edge = c => aMin + (forward ? c : c + 1) * step;
        lines.push(`G0 ${at(edge(order[0]), offset)}`, `${laserOn} S0`);
        let feed = ` F${Math.round(speed)}`;
        for (let k = 0; k < order.length; k++) {
          const s = strength(r * cols + order[k]);
          if (k + 1 < order.length && strength(r * cols + order[k + 1]) === s) continue;
          lines.push(`G1 ${at(edge(order[k] + (forward ? 1 : -1)), offset)} S${s}${feed}`);
          feed = '';
        }
        lines.push('M5');
      }
    }
  }
  return lines;
}

module.exports = { rasterGcode };
