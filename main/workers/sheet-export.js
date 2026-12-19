'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { processSheets } = require('../ipc/export-dxf');
parentPort.postMessage(processSheets(workerData.payload, workerData.estimateOnly));
