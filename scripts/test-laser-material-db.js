'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseMaterialDb, readLaserGrblPresets } = require('../main/utils/laser-material-db');

const xml = `<?xml version="1.0" standalone="yes"?>
<PSHelper>
  <Materials><id>1</id><Visible>true</Visible><Model>Ortur LM2 &amp; Pro</Model><Material>Plywood</Material>
    <Thickness>3</Thickness><Action>Cut</Action><Power>100</Power><Speed>300</Speed><Cycles>2</Cycles><Remarks>Air assist</Remarks></Materials>
  <Materials><id>2</id><Visible>true</Visible><Model>Ortur LM2</Model><Material>Leather</Material>
    <Thickness>-</Thickness><Action>Engrave</Action><Power>20</Power><Speed>3000</Speed><Cycles>1</Cycles></Materials>
  <Materials><id>3</id><Visible>false</Visible><Model>Hidden</Model><Material>Paper</Material>
    <Thickness>1</Thickness><Action>Cut</Action><Power>10</Power><Speed>1000</Speed><Cycles>1</Cycles></Materials>
  <Materials><id>4</id><Visible>true</Visible><Model>Broken</Model><Material>MDF</Material>
    <Thickness>3</Thickness><Action>Cut</Action><Power>abc</Power><Speed>500</Speed></Materials>
</PSHelper>`;

const presets = parseMaterialDb(xml);
assert.deepEqual(presets, [
  { model: 'Ortur LM2 & Pro', material: 'Plywood', thickness: '3', action: 'cut', power: 100, speed: 300, cycles: 2, remarks: 'Air assist' },
  { model: 'Ortur LM2', material: 'Leather', thickness: '-', action: 'engrave', power: 20, speed: 3000, cycles: 1, remarks: '' },
]);
assert.deepEqual(parseMaterialDb('not xml'), []);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'laser-db-'));
  assert.deepEqual(await readLaserGrblPresets(dir), { found: false, presets: [] });
  fs.mkdirSync(path.join(dir, 'LaserGRBL'));
  fs.writeFileSync(path.join(dir, 'LaserGRBL', 'StandardMaterials.psh'), xml);
  const result = await readLaserGrblPresets(dir);
  assert.equal(result.found, true);
  assert.equal(result.presets.length, 2);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('laser material db tests passed');
})().catch(error => { console.error(error); process.exit(1); });
