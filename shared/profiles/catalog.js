'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Read only the two bundled directories. User profile values never select
// files, and the renderer receives plain data through the Settings IPC.
function loadDirectory(folder) {
  const dir = path.join(__dirname, folder);
  const items = {};
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith('.json')) continue;
    const value = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    if (!/^[a-z][a-z0-9-]*$/.test(value.id || '') || Object.hasOwn(items, value.id)) {
      throw new Error('Invalid or duplicate profile ID in ' + file);
    }
    items[value.id] = value;
  }
  return items;
}

module.exports = {
  types: loadDirectory('machines'),
  controllers: loadDirectory('controllers'),
  fields: {
    machine: require('./definitions/machines.json'),
    material: require('./definitions/materials.json'),
    // What a machine has for a material as a whole, not per layer.
    preset: require('./definitions/presets.json'),
    layer: require('./definitions/layers.json'),
    recipe: require('./definitions/recipes.json'),
  },
};
