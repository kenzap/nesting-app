'use strict';

const { Worker } = require('node:worker_threads');
const path = require('node:path');

// A slot owns both the file read and the parse. Queued jobs hold paths, not DXF text.
function createDxfParsePool(readFile, {
  idleMs = 30_000,
  createWorker = () => new Worker(path.join(__dirname, '../workers/dxf-parse.js')),
} = {}) {
  const slots = [{}, {}];
  const queue = [];
  const pending = new Map();
  let closed = false;

  function stop(slot) {
    clearTimeout(slot.timer);
    const worker = slot.worker;
    slot.worker = null;
    if (worker) void worker.terminate();
  }

  function getWorker(slot) {
    if (slot.worker) return slot.worker;
    const worker = createWorker();
    slot.worker = worker;
    function failed(error) {
      // An idle worker may finish exiting after its replacement has started.
      if (slot.worker !== worker) return;
      slot.worker = null;
      slot.rejectParse?.(error);
    }
    worker.once('error', failed);
    worker.once('exit', code => failed(new Error(`DXF parser exited (${code})`)));
    return worker;
  }

  async function drain(slot) {
    clearTimeout(slot.timer);
    while (queue.length) {
      const task = queue.shift();
      slot.task = task;
      try {
        const raw = await readFile(task.filePath, task.bookmark);
        if (closed) throw new Error('DXF parser closed');
        const worker = getWorker(slot);
        worker.ref();
        const data = await new Promise((resolve, reject) => {
          slot.rejectParse = reject;
          worker.postMessage(raw);
          worker.once('message', result => {
            if (result.error) reject(new Error(result.error));
            else resolve(result.data);
          });
        });
        task.resolve({ success: true, data, raw });
      } catch (error) {
        task.reject(error);
      } finally {
        slot.task = null;
        slot.rejectParse = null;
        pending.delete(task.key);
      }
    }
    if (slot.worker) {
      slot.worker.unref();
      slot.timer = setTimeout(() => stop(slot), idleMs);
      slot.timer.unref();
    }
  }

  function parse(filePath, bookmark) {
    if (closed) return Promise.reject(new Error('DXF parser closed'));
    const key = JSON.stringify([filePath, bookmark]);
    if (pending.has(key)) return pending.get(key);
    const result = new Promise((resolve, reject) => {
      queue.push({ key, filePath, bookmark, resolve, reject });
    });
    pending.set(key, result);
    const slot = slots.find(candidate => !candidate.task);
    if (slot) void drain(slot);
    return result;
  }

  function close() {
    closed = true;
    const error = new Error('DXF parser closed');
    for (const task of queue.splice(0)) task.reject(error);
    pending.clear();
    for (const slot of slots) {
      if (slot.rejectParse) slot.rejectParse(error);
      else slot.task?.reject(error);
      stop(slot);
    }
  }

  return { parse, close };
}

module.exports = { createDxfParsePool };
