'use strict';

self.onmessage = ({ data }) => {
  const started = performance.now();
  try {
    const state = JSON.parse(data.raw);
    const geometry = new Map();
    const files = [...(state.files || []), ...(state.partsHistory || []).flatMap(entry => entry?.snapshot || [])];
    for (const file of files) {
      if (!file?.geometryId) continue;
      if (!geometry.has(file.geometryId)) geometry.set(file.geometryId, JSON.parse(data.geometry[file.geometryId]));
      file.shapes = geometry.get(file.geometryId).map((shape, index) => ({ ...shape, ...file.shapeEdits[index] }));
      delete file.shapeEdits;
    }
    self.postMessage({ success: true, state, parseMs: Math.round(performance.now() - started) });
  } catch (error) {
    self.postMessage({ success: false, error: error.message });
  }
};
