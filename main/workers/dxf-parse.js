'use strict';

// Parses DXF text off the main process so large drawings don't freeze the app.
const { parentPort, workerData } = require('node:worker_threads');
const DxfParser = require('dxf-parser');

parentPort.postMessage(new DxfParser().parseSync(workerData));
