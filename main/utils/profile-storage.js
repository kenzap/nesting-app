'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { verifySources } = require('../formats/nce/reader');
const { validate, readLibrary } = require('../../shared/profiles/machines');
const { overwriteTextFile } = require('./safe-file-operations');

// The estimate values older versions kept in the app settings.
function readSettings(directory) {
  try {
    return JSON.parse(fs.readFileSync(path.join(directory, 'settings.json'), 'utf8')) || {};
  } catch {
    return {};
  }
}

function loadProfiles(directory) {
  let text = null;
  try {
    text = fs.readFileSync(path.join(directory, 'profiles.json'), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (text === null) return readLibrary(null, readSettings(directory));
  const data = JSON.parse(text);
  if (!data) throw new Error('Invalid profile library');
  return verifySources(readLibrary(data, readSettings(directory)));
}

function saveProfiles(directory, draft) {
  verifySources(validate(draft));
  // Compare and replace synchronously in the main process. A stale dialog
  // must not overwrite a newer revision or a damaged library.
  const current = loadProfiles(directory);
  if (draft.revision !== current.revision) return { success: false, conflict: true };
  const updated = validate({ ...draft, revision: draft.revision + 1 });
  fs.mkdirSync(directory, { recursive: true });
  overwriteTextFile(path.join(directory, 'profiles.json'), JSON.stringify(updated, null, 2) + '\n');
  return { success: true, revision: updated.revision };
}

module.exports = { loadProfiles, saveProfiles };
