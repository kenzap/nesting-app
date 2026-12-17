'use strict';

// Notes after a run, in the canvas status bar:
// - "Some parts fit inside holes · Turn on" when nesting inside cutouts is
//   off but some part could fit inside another part's opening. Turning it on
//   starts preparing those fits; the next run uses them;
// - "Minimum 3 sheets: 2 of the 5 parts of 120 × 189 mm fit per sheet" when
//   the layout already uses as few sheets as the largest parts allow, with
//   the sheet size that would take one sheet less.
// The free offcut of each sheet is part of the stats line (canvas-view.js).
(function defineNestInsights(globalScope) {
  const area = ring => Math.abs(ring.reduce((sum, p, i) => {
    const q = ring[(i + 1) % ring.length];
    return sum + p[0] * q[1] - q[0] * p[1];
  }, 0)) / 2;
  const box = ring => {
    const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
    return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  };

  // Most copies of a w × h rectangle in a W × H area, s apart: a grid in one
  // orientation, plus the leftover band filled in either orientation.
  function rectCapacity(W, H, w, h, s = 0) {
    const fit = (L, l) => (l <= L ? Math.floor((L + s) / (l + s)) : 0);
    const grid = (A, B, a, b) => fit(A, a) * fit(B, b);
    let best = 0;
    for (const [a, b] of [[w, h], [h, w]]) {
      for (let cols = 0; cols <= fit(W, a); cols++) {
        const rest = W - cols * (a + s);
        best = Math.max(best, cols * fit(H, b) + Math.max(grid(rest, H, a, b), grid(rest, H, b, a)));
      }
      for (let rows = 0; rows <= fit(H, b); rows++) {
        const rest = H - rows * (b + s);
        best = Math.max(best, rows * fit(W, a) + Math.max(grid(W, rest, a, b), grid(W, rest, b, a)));
      }
    }
    return best;
  }

  // Fewest sheets the largest near-rectangular parts allow, judged by their
  // outer size. Irregular parts (under 85 % of their box) may interlock, so
  // they never set the limit. Returns null when no such limit applies.
  function sheetLimit(items, { width, height, spacing = 0 }) {
    const groups = new Map();
    for (const item of items) {
      const ring = item.shape?.data;
      if (!ring?.length || !(item.demand > 0)) continue;
      const [w, h] = box(ring);
      if (!(w > 0 && h > 0) || area(ring) < 0.85 * w * h) continue;
      // Rounding down only makes the limit more permissive.
      const size = [Math.floor(Math.min(w, h)), Math.floor(Math.max(w, h))];
      const key = size.join('x');
      const group = groups.get(key) || { size, count: 0 };
      group.count += item.demand;
      groups.set(key, group);
    }
    let best = null;
    for (const { size: [w, h], count } of groups.values()) {
      const perSheet = rectCapacity(width, height, w, h, spacing);
      if (!perSheet || perSheet >= count) continue;
      const sheets = Math.ceil(count / perSheet);
      if (best && sheets <= best.sheets) continue;
      // The smallest longer sheet that takes one sheet less, if any is close.
      let longer = null;
      for (let L = Math.ceil(width) + 1; L <= width * 2 && !longer; L++) {
        if (Math.ceil(count / rectCapacity(L, height, w, h, spacing)) < sheets) longer = L;
      }
      best = { sheets, perSheet, count, size: [w, h], longer };
    }
    return best;
  }

  // Free length left on a fixed-size sheet after its parts, in mm.
  function offcutLength({ sheetWidth, usedWidth, margin = 0 }) {
    const free = sheetWidth - margin - usedWidth;
    return Number.isFinite(free) && free >= 10 ? free : 0;
  }

  function createNestInsights({ state, getPayload, enableCutouts }) {
    const { t } = globalScope.NestI18n;
    const cutoutHint = document.getElementById('cutoutHint');
    const sheetLimitHint = document.getElementById('sheetLimitHint');
    let generation = 0;

    async function sync() {
      const current = ++generation;
      const done = state.status === 'done' && state.nestResult?.strips?.length;
      const sheet = state.sheets?.[0];
      let showCutouts = false, limit = null;
      if (done) {
        try {
          const { items, exportItems, settings } = await getPayload();
          if (current !== generation) return;
          showCutouts = !settings.allowCutoutNesting && state.supportsCutoutNesting !== false
            && globalScope.NestCutoutPackages.candidateJobs(items, exportItems, settings.partSpacing).length > 0;
          if ((sheet?.widthMode || 'fixed') === 'fixed') {
            const margin = Math.max(0, Number(settings.sheetMargin) || 0);
            limit = sheetLimit(items, {
              width: sheet.width - 2 * margin, height: sheet.height - 2 * margin, spacing: settings.partSpacing,
            });
            // Only explain a layout that already reached the limit.
            if (limit && limit.sheets !== state.nestResult.strips.length) limit = null;
            if (limit?.longer) limit.longer += 2 * margin;
          }
        } catch {
          if (current !== generation) return;
        }
      }
      cutoutHint.hidden = !showCutouts;
      sheetLimitHint.hidden = !limit;
      if (!limit) return;
      const system = state.settings?.measurementSystem;
      const { formatDimensions } = globalScope.NestUnits;
      sheetLimitHint.textContent = t('insights.sheetLimit', {
        count: limit.sheets, perSheet: limit.perSheet, total: limit.count,
        size: formatDimensions(limit.size[0], limit.size[1], { system, metricPrecision: 0 }),
      }) + (limit.longer ? ` · ${t('insights.longerSheet', {
        count: limit.sheets - 1,
        size: formatDimensions(limit.longer, sheet.height, { system, metricPrecision: 0 }),
      })}` : '');
    }

    function bind() {
      document.getElementById('cutoutHintEnable').addEventListener('click', () => {
        cutoutHint.hidden = true;
        enableCutouts();
      });
      ['nest-status-changed', 'nest-canvas-rendered', 'nest-language-changed'].forEach(type =>
        globalScope.addEventListener(type, sync));
    }

    return { bind, sync };
  }

  globalScope.NestInsights = { createNestInsights, rectCapacity, sheetLimit, offcutLength };
})(typeof window !== 'undefined' ? window : globalThis);
