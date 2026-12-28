'use strict';

const { readTables } = require('../../../shared/profiles/nce');
const { adler32, HEADER, CHECKSUM } = require('./reader');

// Writes a WEIHONG-NAIKY job: the drawing, the cutting paths in the order they
// run, and the parameter tables of an imported file, byte for byte. Kenzap
// never makes up a process value here.
//
// Blobs start with their length; its high bit marks bytes that are not
// compressed. Files from NcEditor compress them, but it opens both kinds.
const LINE = 0x1200, POLYLINE = 0x1840;
// Segments of one path that fit in a blob: an arc takes three doubles.
const maxSegments = Math.floor(0x7fff / 24);

function numbers(...values) {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeUInt32LE(value, i * 4));
  return bytes;
}

function doubles(values) {
  const bytes = Buffer.alloc(values.length * 8);
  values.forEach((value, i) => {
    if (!Number.isFinite(value)) throw new Error('Invalid NCE coordinate');
    bytes.writeDoubleLE(value, i * 8);
  });
  return bytes;
}

function blob(bytes) {
  if (bytes.length > 0x7fff) throw new Error('NCE path too long');
  const size = Buffer.alloc(2);
  size.writeUInt16LE(0x8000 | bytes.length);
  return Buffer.concat([size, bytes]);
}

function text(value) {
  const bytes = Buffer.from(value, 'ascii');
  if (bytes.length > 254) throw new Error('NCE text too long');
  return Buffer.concat([Buffer.from([bytes.length]), bytes]);
}

// The shape as drawn. A point's bulge is that of the segment leading to it.
function drawing({ slot, points }, id) {
  const [start, ...rest] = points;
  const end = rest.at(-1);
  if (rest.length === 1 && !end.bulge) {
    return [numbers(LINE), blob(numbers(id, slot)), text(''), blob(doubles([start.x, start.y, end.x, end.y]))];
  }
  const closed = start.x === end.x && start.y === end.y;
  return [numbers(POLYLINE), blob(numbers(id, slot)), text(''), blob(Buffer.from(closed ? [1, 1, 1] : [1, 0, 0])),
    blob(doubles([start.x, start.y])), numbers(rest.length), blob(doubles(rest.flatMap(p => [p.x, p.y, p.bulge || 0])))];
}

// The same shape as the machine runs it: 0x11 moves in X, 0x12 in Y, 0x13 in
// both, and 0x21 along an arc.
function cutting({ slot, points }, id) {
  const moves = [], values = [];
  points.slice(1).forEach((point, i) => {
    const from = points[i];
    if (point.bulge) {
      moves.push(0x21);
      values.push(point.x, point.y, point.bulge);
      return;
    }
    const x = point.x !== from.x, y = point.y !== from.y;
    moves.push(0x10 | (x ? 1 : 0) | (y ? 2 : 0));
    if (x) values.push(point.x);
    if (y) values.push(point.y);
  });
  const { x, y } = points[0], data = doubles(values);
  return [numbers(LINE), blob(numbers(id + 1, slot)), text(`CadID=${id};CamFlag=Main;`),
    blob(Buffer.concat([doubles([x, y, 0]), numbers(moves.length, data.length)])), blob(Buffer.from(moves)), blob(data)];
}

/**
 * @param template { header, data } of an imported file, both base64
 * @param paths [{ slot, points: [{ x, y, bulge }] }] in millimetres, y up;
 *   slot is the layer's number in the tables, 0 to 7
 */
function writeJob(template, paths) {
  const header = Buffer.from(template.header, 'base64'), tables = Buffer.from(template.data, 'base64');
  if (header.length !== HEADER || readTables(tables).length !== tables.length) throw new Error('Invalid NCE template');
  for (const { slot, points } of paths) {
    if (!Number.isInteger(slot) || slot < 0 || slot > 7 || points.length < 2) throw new Error('Invalid NCE path');
  }
  const ids = [...paths.keys()].map(i => i + 1);
  const body = Buffer.concat([
    blob(numbers(1, 0)), numbers(paths.length), ...ids.flatMap(id => drawing(paths[id - 1], id)),
    blob(numbers(2, 0)), numbers(0),
    blob(numbers(1, 0)), numbers(paths.length), ...ids.flatMap(id => cutting(paths[id - 1], id)),
    tables, numbers(1, 0), // one drawing, no others after it
  ]);
  // 12 bytes of the header are not understood. NcEditor accepts those of the
  // imported file with other contents.
  header.writeUInt32LE(adler32(body), CHECKSUM);
  return Buffer.concat([header, body]);
}

module.exports = { writeJob, maxSegments };
