'use strict';

const { parentPort, workerData } = require('worker_threads');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { validate } = require('../utils/cutout-validate');
const { removeTempPath } = require('../utils/safe-file-operations');

async function run() {
  let directory;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  parentPort.on('message', cancel);
  try {
    const { request, executable } = workerData;
    if (!request || !Array.isArray(request.items) || request.items.length > 32
        || request.hole?.length > 1024 || request.parent?.length > 1024
        || !Number.isFinite(request.spacing) || request.spacing < 0
        || JSON.stringify(request).length > 1024 * 1024) throw new Error('Invalid cutout request');
    directory = workerData.directory || fs.mkdtempSync(path.join(os.tmpdir(), 'nest-cutout-'));
    const input = path.join(directory, 'input.json');
    fs.writeFileSync(input, JSON.stringify({ ...request, spacing: request.spacing + 0.02 }));
    const stdout = await new Promise((resolve, reject) => execFile(executable, ['--cutout', '-i', input], {
      cwd: directory, timeout: 4000, killSignal: 'SIGKILL', signal: controller.signal,
      windowsHide: true, maxBuffer: 1024 * 1024,
    }, (error, stdout) => error ? reject(error) : resolve(stdout)));
    const result = validate(request, JSON.parse(stdout));
    parentPort.postMessage({ success: true, ...result });
  } catch (error) {
    parentPort.postMessage({ success: false, error: String(error.message).slice(0, 500) });
  } finally {
    parentPort.off('message', cancel);
    if (directory) await removeTempPath(directory);
  }
}
run();
