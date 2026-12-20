'use strict';

const { mirrorItem, exportsForLayout } = require('../../shared/part-mirroring');

// Keep original IDs stable. Only a split demand needs an additional solver
// ID; the source map lets the renderer resolve that ID back to its DXF.
function makeTrial(payload, counts) {
  const mirrorSources = {};
  const items = payload.items.map(({ allow_mirror, ...item }) => item);
  for (const [id, count] of counts) {
    if (!count) continue;
    const item = items[id];
    const target = count === item.demand ? id : items.length;
    if (target !== id) item.demand -= count;
    items[target] = { ...mirrorItem(item), id: target, demand: count };
    mirrorSources[target] = id;
  }
  const input = { ...payload, items };
  if (payload.cutout_exports) {
    input.cutout_exports = exportsForLayout(payload.cutout_exports, mirrorSources);
  }
  return { input, mirrorSources };
}

function scoreLayout(summary, demand, favorSharedEdges) {
  const strips = summary?.strips;
  if (!strips?.length || summary.is_preview
      || strips.some(s => s.is_preview || !Number.isFinite(s.strip_width) || s.strip_width <= 0)
      || strips.reduce((n, s) => n + s.item_count, 0) !== demand) return null;
  return [
    strips.length,
    Math.round(1000 * strips.reduce((sum, s) => sum + s.strip_width, 0)),
    Math.round(1000 * strips.at(-1).strip_width),
    favorSharedEdges ? -(summary.total_shared_edge_length_mm || 0) : 0,
  ];
}

function better(score, best) {
  if (!best) return true;
  const index = score.findIndex((v, i) => v !== best[i]);
  return index !== -1 && score[index] < best[index];
}

function createMirrorSearch(payload, options) {
  const flexible = payload.items.filter(item => item.allow_mirror);
  const demand = payload.items.reduce((n, item) => n + item.demand, 0);
  const seconds = Math.max(2, Math.floor(options.globalTime || 60));
  // Sample a bounded set rather than enumerating the product of all quantities.
  // Stagger choices across parts, including jobs with only single copies.
  const plans = new Map();
  const limit = Math.min(7, Math.max(2, Math.floor(seconds / 3)));
  function addPlan(split) {
    if (plans.size >= limit) return;
    const counts = flexible.map(({ id, demand }, i) => [id, split(demand, i)]);
    plans.set(JSON.stringify(counts), counts);
  }
  addPlan(() => 0);
  addPlan((n, i) => Math.floor((n + i % 2) / 2));
  addPlan(n => n);
  addPlan((n, i) => Math.round(n * (i % 2 ? 0.7 : 0.3)));
  addPlan((n, i) => Math.round(n * (i % 2 ? 0.3 : 0.7)));
  // Alternate groups of 1, 2, 4, ... so two parts of the same parity
  // can still take opposite sides when both have a quantity of one.
  for (let size = 1; size < flexible.length && plans.size < limit; size *= 2) {
    addPlan((n, i) => Math.floor(i / size) % 2 ? n : 0);
    addPlan((n, i) => Math.floor(i / size) % 2 ? 0 : n);
  }
  // Keep the full budget for short runs to avoid one-second ranking trials.
  // From 30 seconds onward, reserve half the time to rerun the best plan.
  const queue = [...plans.values()];
  const exploreSeconds = seconds < 30 ? seconds : Math.floor(seconds / 2);
  let refineSeconds = seconds - exploreSeconds;
  let best = null;
  let current = null;
  return {
    next() {
      if (queue.length) {
        const time = Math.floor(exploreSeconds / plans.size)
          + (queue.length <= exploreSeconds % plans.size ? 1 : 0);
        current = queue.shift();
        return { ...makeTrial(payload, current), time };
      }
      if (refineSeconds <= 0) return null;
      const time = refineSeconds;
      refineSeconds = 0;
      current = best?.counts || plans.values().next().value;
      return { ...makeTrial(payload, current), time };
    },
    consider(summary, run) {
      const score = scoreLayout(summary, demand, options.favorSharedEdges);
      if (score && better(score, best?.score)) {
        const { runDir, inputPath, mirrorSources } = run;
        best = { score, counts: current, layout: { runDir, inputPath, mirrorSources } };
      }
    },
    winner() { return best?.layout; },
  };
}

module.exports = { createMirrorSearch };
