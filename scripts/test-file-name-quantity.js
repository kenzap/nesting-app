'use strict';
// A "-qtyN" tag at the end of a DXF file name sets the part's starting
// quantity, and is left out of engraved labels and job names.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/helpers.js'), 'utf8'), { window });
const { quantityFromFileName, partLabelFromName } = window.NestHelpers;

const cases = [
  ['4-Cepure_Nochka_Uglovaja-qty4.dxf', 4, '4-Cepure_Nochka_Uglovaja'],
  ['3-Cepure_Osnovanie_long-qty2.dxf', 2, '3-Cepure_Osnovanie_long'],
  ['Bracket_QTY_12.DXF', 12, 'Bracket'],
  ['plate-qty-3.dxf', 3, 'plate'],
  ['plate qty 7.dxf', 7, 'plate'],
  ['plate.qty5.dxf', 5, 'plate'],
  ['qty3.dxf', 3, 'qty3'],                 // the whole name: keep it as the label
  ['plain.dxf', null, 'plain'],
  ['partqty4.dxf', null, 'partqty4'],      // not a separate tag
  ['part-qty4-v2.dxf', null, 'part-qty4-v2'], // not at the end
  ['part-qty0.dxf', null, 'part-qty0'],
  ['part-qty.dxf', null, 'part-qty'],
  ['part-qty123456.dxf', null, 'part-qty123456'], // beyond the 5-digit quantity field
];
for (const [name, qty, label] of cases) {
  assert.equal(quantityFromFileName(name), qty, `quantity of ${name}`);
  assert.equal(partLabelFromName(name), label, `label of ${name}`);
}
assert.equal(quantityFromFileName('/jobs/a/x-qty9.dxf'), 9, 'paths are fine');
assert.equal(quantityFromFileName(''), null);
assert.equal(quantityFromFileName(undefined), null);

// The files pane starts a new file at the tagged quantity.
const pane = fs.readFileSync(path.join(__dirname, '../renderer/views/files-pane.js'), 'utf8');
assert.match(pane, /qty: quantityFromFileName\(f\.name\) \|\| 1/);

console.log('File-name quantity tags set the starting quantity and are left out of part labels.');
