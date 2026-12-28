'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { variant, readerVersion, readTables } = require('../../../shared/profiles/nce');

const maxFileSize = 64 * 1024 * 1024;
const signature = Buffer.from('NCEBIN WEIHONG-NAIKY');
const marker = Buffer.from([8, 0, 0, 0, 0xff]);
// A header of 64 bytes, with the Adler-32 checksum of all that follows it.
const HEADER = 64;
const CHECKSUM = 30;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function adler32(bytes) {
  let a = 1, b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return (b << 16 | a) >>> 0;
}

function extractSource(bytes, name) {
  if (bytes.length > maxFileSize || !bytes.subarray(0, signature.length).equals(signature)) {
    throw new Error('Unsupported NCE file');
  }
  // Geometry can appear on either side. Require a single complete pair of
  // consecutive length-prefixed tables, never scrape scattered key strings.
  let start = -1;
  for (let i = bytes.indexOf(marker, signature.length); i >= 0; i = bytes.indexOf(marker, i + 1)) {
    if (bytes.toString('ascii', i + 7, i + 15) !== 'Index=0;') continue;
    if (start !== -1) throw new Error('Ambiguous NCE tables');
    start = i;
  }
  if (start === -1) throw new Error('Missing NCE tables');
  const { length } = readTables(bytes.subarray(start));
  const data = bytes.subarray(start, start + length);
  // Exports need the header (writer.js). A file that does not match its own
  // checksum can be read, but is no template for a new one.
  const header = bytes.subarray(0, HEADER);
  const intact = start >= HEADER && header.readUInt32LE(CHECKSUM) === adler32(bytes.subarray(HEADER));
  return { id: digest(data), name, variant, readerVersion, data: data.toString('base64'),
    ...(intact ? { header: header.toString('base64') } : {}) };
}

async function readFile(filePath) {
  if (path.extname(filePath).toLowerCase() !== '.nce') throw new Error('Expected .nce');
  const file = await fs.open(filePath, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > maxFileSize) throw new Error('Invalid NCE size');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) throw new Error('Incomplete NCE file');
      offset += bytesRead;
    }
    return extractSource(bytes, path.basename(filePath));
  } finally {
    await file.close();
  }
}

function verifySources(library) {
  for (const machine of library.machines) {
    for (const source of machine.nceSources || []) {
      if (source.id !== digest(Buffer.from(source.data, 'base64'))) throw new Error('NCE preset data changed');
    }
  }
  return library;
}

module.exports = { extractSource, readFile, verifySources, adler32, HEADER, CHECKSUM };
