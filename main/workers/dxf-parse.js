'use strict';

// Parses DXF text off the main process so large drawings don't freeze the app.
const { parentPort } = require('node:worker_threads');
const DxfParser = require('dxf-parser');

parentPort.on('message', raw => {
  try {
    parentPort.postMessage({ data: new DxfParser().parseSync(raw) });
  } catch (error) {
    parentPort.postMessage({ error: error.message || 'Invalid DXF' });
  }
});
