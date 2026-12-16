'use strict';

/**
 * Per-file part colors, shared by the nest canvas and the Parts sidebar.
 *
 * Each job file owns a stable `colorIndex` into the palette below, so a file
 * keeps the same color on every sheet, after re-nesting, and across restarts,
 * and the sidebar tile can show the same color its parts get on the canvas.
 * Pure data-in / data-out: callers pass the theme and the file list.
 */
(function attachPartColors(globalScope) {
  // Ordering alternates warm/cool so neighbouring files stay perceptually
  // distinct. Blue (index 0) matches the app accent so single-file jobs look
  // identical to the uncolored theme default.
  const PALETTE_LIGHT = Object.freeze([
    { fill: '#bfdbfe', stroke: '#3b7de8' },
    { fill: '#fde68a', stroke: '#f59e0b' },
    { fill: '#a7f3d0', stroke: '#10b981' },
    { fill: '#fecdd3', stroke: '#f43f5e' },
    { fill: '#ddd6fe', stroke: '#8b5cf6' },
    { fill: '#fed7aa', stroke: '#f97316' },
    { fill: '#bae6fd', stroke: '#0ea5e9' },
    { fill: '#cbd5e1', stroke: '#64748b' },
  ]);
  const PALETTE_DARK = Object.freeze([
    { fill: '#1a2744', stroke: '#4f8ef7' },
    { fill: '#3a2c0d', stroke: '#fbbf24' },
    { fill: '#12332a', stroke: '#34d399' },
    { fill: '#3a1e26', stroke: '#fb7185' },
    { fill: '#241f3a', stroke: '#a78bfa' },
    { fill: '#3a2617', stroke: '#fb923c' },
    { fill: '#0f2b3a', stroke: '#38bdf8' },
    { fill: '#252c37', stroke: '#94a3b8' },
  ]);
  const PALETTE_SIZE = PALETTE_LIGHT.length;

  function isColorIndex(value) {
    return Number.isInteger(value) && value >= 0 && value < PALETTE_SIZE;
  }

  /**
   * Gives every file that has no color yet the least-used palette slot
   * (lowest index on ties). Files that already have a color keep it, so
   * removing a file never recolors the others, and the next file added takes
   * the freed slot. Older saved jobs get colors in list order. Mutates the
   * files; returns true when any file was given a color.
   */
  function assignFileColors(files) {
    const list = (Array.isArray(files) ? files : []).filter(file => file && typeof file === 'object');
    const uses = new Array(PALETTE_SIZE).fill(0);
    list.forEach(file => { if (isColorIndex(file.colorIndex)) uses[file.colorIndex] += 1; });
    let changed = false;
    list.forEach(file => {
      if (isColorIndex(file.colorIndex)) return;
      let slot = 0;
      for (let i = 1; i < PALETTE_SIZE; i += 1) if (uses[i] < uses[slot]) slot = i;
      file.colorIndex = slot;
      uses[slot] += 1;
      changed = true;
    });
    return changed;
  }

  function paletteFor(theme) {
    return theme === 'light' ? PALETTE_LIGHT : PALETTE_DARK;
  }

  // The { fill, stroke } pair for a file, or null if it has no color yet.
  function colorForFile(file, theme) {
    return isColorIndex(file?.colorIndex) ? paletteFor(theme)[file.colorIndex] : null;
  }

  // Finds the job file a placed item came from. Prefers the file id stamped
  // into the export metadata, then falls back to path / name for items nested
  // before ids were recorded.
  function fileForItem(files, metadata) {
    const list = Array.isArray(files) ? files : [];
    if (!metadata) return null;
    if (metadata.source_file_id) {
      const byId = list.find(file => file?.id === metadata.source_file_id);
      if (byId) return byId;
    }
    const source = String(metadata.source_file || '');
    const sourceName = String(metadata.source_name || '');
    return list.find(file => (
      (source && (file?.path === source || file?.name === source))
      || (sourceName && file?.name === sourceName)
    )) || null;
  }

  const api = {
    PALETTE_LIGHT,
    PALETTE_DARK,
    PALETTE_SIZE,
    assignFileColors,
    colorForFile,
    fileForItem,
    paletteFor,
  };
  globalScope.NestPartColors = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
