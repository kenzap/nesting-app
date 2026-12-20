'use strict';

// Reads LaserGRBL's material database (StandardMaterials.psh, an XML
// DataSet) from the user's own LaserGRBL install, so its machine and
// material presets can be searched in the Laser settings. Nothing from it
// ships with this app.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 10 * 1024 * 1024;

const decode = text => text
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&amp;/g, '&');

function parseMaterialDb(xml) {
  const blocks = String(xml).match(/<Materials>[\s\S]*?<\/Materials>/g) || [];
  return blocks.map(block => {
    const tag = name => decode((block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`)) || [])[1] || '').trim();
    const number = name => {
      const value = Number(tag(name));
      return Number.isFinite(value) && value >= 0 ? value : null;
    };
    const action = tag('Action').toLowerCase();
    return {
      visible: tag('Visible') !== 'false',
      model: tag('Model').slice(0, 120),
      material: tag('Material').slice(0, 120),
      thickness: tag('Thickness').slice(0, 40),
      action: action === 'cut' ? 'cut' : action === 'engrave' ? 'engrave' : action.slice(0, 40),
      power: number('Power'),
      speed: number('Speed'),
      cycles: number('Cycles'),
      remarks: tag('Remarks').slice(0, 300),
    };
  }).filter(preset => preset.visible && preset.model && preset.material && preset.power !== null && preset.speed !== null)
    .map(({ visible, ...preset }) => preset);
}

// LaserGRBL keeps the file in %APPDATA%\LaserGRBL (Windows only).
async function readLaserGrblPresets(appDataDir) {
  const file = path.join(appDataDir, 'LaserGRBL', 'StandardMaterials.psh');
  try {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) return { found: false, presets: [] };
    return { found: true, presets: parseMaterialDb(await fs.promises.readFile(file, 'utf8')) };
  } catch {
    return { found: false, presets: [] };
  }
}

module.exports = { parseMaterialDb, readLaserGrblPresets };
