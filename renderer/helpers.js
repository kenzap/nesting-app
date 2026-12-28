'use strict';

/**
 * Pure utility functions shared across renderer modules.
 *
 * Nothing here touches the DOM, calls Electron, or reads global state —
 * it's just data-in / data-out logic.  Keeping it that way means any of
 * these can be unit-tested in isolation and safely reused wherever needed
 * without worrying about side effects.
 */
(function attachNestHelpers(globalScope) {
  /**
   * Makes a short random ID for temporary UI list items.
   *
   * Not cryptographically strong — that's fine, we just need something
   * unique enough to key DOM elements within a single session.
   */
  function uid() {
    return Math.random().toString(36).slice(2, 9);
  }

  /**
   * Turns a raw byte number into a readable string like "1.4 MB".
   *
   * Shown next to each file in the sidebar so users can quickly tell if they
   * accidentally loaded a huge file — precision beyond one decimal isn't useful.
   */
  function formatBytes(bytes) {
    const localNumber = globalScope.NestUnits?.localNumber || String;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${localNumber((bytes / 1024).toFixed(1))} KB`;
    return `${localNumber((bytes / (1024 * 1024)).toFixed(1))} MB`;
  }

  /**
   * Converts a millimetre width to a "X.XX m" string for the status bar.
   *
   * Gracefully returns "n/a" for missing or zero values — the solver sometimes
   * reports dimensions incrementally while a run is still starting up.
   */
  function formatWidthMeters(mm) {
    if (!Number.isFinite(mm) || mm <= 0) return 'n/a';
    return `${(mm / 1000).toFixed(2)} m`;
  }

  /**
   * Rounds a coordinate to 4 decimal places before any comparison or export.
   *
   * Four decimals is the sweet spot: tight enough to deduplicate near-identical
   * points from parser floating-point noise, loose enough not to bloat JSON
   * with meaningless trailing digits.
   */
  function roundCoord(value) {
    return Math.round((Number(value) + Number.EPSILON) * 1e4) / 1e4;
  }

  /**
   * Strips the ".dxf" extension so the filename can be used as a part label.
   *
   * Example: "bracket_v2.dxf" → "bracket_v2"
   */
  // A trailing quantity tag ("…-qty4") is an instruction for the app, not
  // part of the part's name: when it sets the quantity (see
  // quantityFromFileName) it is left out of engraved labels and job names.
  const QUANTITY_TAG = /[-_.\s]qty[-_\s]?\d{1,5}$/i;

  function partLabelFromName(name) {
    const base = String(name || '').replace(/\.dxf$/i, '').trim();
    if (quantityFromFileName(name) === null) return base;
    return base.replace(QUANTITY_TAG, '').trim() || base;
  }

  /**
   * Parses the "rotation step" dropdown value into a usable number.
   *
   * Returns null for "none" (no rotation allowed) so callers can treat null
   * as a clear off-switch without having to compare strings themselves.
   */
  function normalizeRotationStep(value) {
    if (value === 'none') return null;
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? num : null;
  }

  /**
   * Builds the full list of allowed angles from a single step value.
   *
   * The solver needs an explicit array, not just a step size.
   * Example: step 90 → [0, 90, 180, 270]
   */
  function buildAllowedOrientations(rotationStepValue) {
    const step = normalizeRotationStep(rotationStepValue);
    if (!step) return [0];

    const orientations = [];
    for (let angle = 0; angle < 360; angle += step) {
      orientations.push(angle);
    }

    if (!orientations.length) return [0];
    return [...new Set(orientations.map(angle => roundCoord(angle)))];
  }

  /**
   * Finds placement items that cannot fit inside the usable sheet area at any
   * of their allowed rotations. Returns the closest rotation for explaining
   * the problem in the UI; invalid polygons are left to geometry validation.
   */
  function findUnfitPlacementItems(items, { usableWidth = Infinity, usableHeight } = {}) {
    const finiteWidth = Number.isFinite(Number(usableWidth));
    const widthLimit = finiteWidth ? Number(usableWidth) : Infinity;
    const heightLimit = Number(usableHeight);
    if ((finiteWidth && widthLimit <= 0) || !Number.isFinite(heightLimit) || heightLimit <= 0) return [];

    const boundsAtAngle = (points, angle) => {
      const radians = (Number(angle) || 0) * Math.PI / 180;
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      points.forEach(point => {
        const x = Array.isArray(point) ? Number(point[0]) : Number(point?.x);
        const y = Array.isArray(point) ? Number(point[1]) : Number(point?.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        const rotatedX = (x * cos) - (y * sin);
        const rotatedY = (x * sin) + (y * cos);
        minX = Math.min(minX, rotatedX);
        minY = Math.min(minY, rotatedY);
        maxX = Math.max(maxX, rotatedX);
        maxY = Math.max(maxY, rotatedY);
      });

      if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
      return {
        angle: Number(angle) || 0,
        width: Math.max(0, maxX - minX),
        height: Math.max(0, maxY - minY),
      };
    };

    return (Array.isArray(items) ? items : []).flatMap(item => {
      const points = item?.shape?.data;
      if (!Array.isArray(points) || points.length < 3) return [];
      const orientations = Array.isArray(item.allowed_orientations) && item.allowed_orientations.length
        ? item.allowed_orientations
        : [0];
      const candidates = orientations.map(angle => boundsAtAngle(points, angle)).filter(Boolean);
      if (!candidates.length) return [];

      const epsilon = 1e-6;
      const fits = candidates.some(candidate => (
        candidate.height <= heightLimit + epsilon
        && (!finiteWidth || candidate.width <= widthLimit + epsilon)
      ));
      if (fits) return [];

      const overflowScore = candidate => Math.max(
        finiteWidth ? candidate.width / widthLimit : 0,
        candidate.height / heightLimit,
      );
      const closest = [...candidates].sort((a, b) => overflowScore(a) - overflowScore(b))[0];
      return [{
        id: item.id,
        demand: item.demand,
        angle: closest.angle,
        width: closest.width,
        height: closest.height,
      }];
    });
  }

  /**
   * Checks whether two polygon points are the same after rounding.
   *
   * Used during polygon cleanup to detect consecutive duplicates that arose
   * from floating-point drift in the DXF parser or coordinate transforms.
   */
  function sameExportPoint(a, b) {
    return !!a && !!b && roundCoord(a.x) === roundCoord(b.x) && roundCoord(a.y) === roundCoord(b.y);
  }

  /**
   * Cleans up a raw polygon ring before it goes to the solver or export.
   *
   * Does four lightweight repairs in order:
   *  1. Drops any points with non-finite coordinates.
   *  2. Collapses consecutive duplicate points.
   *  3. Removes any point that appears more than once in the ring interior.
   *  4. Re-closes the ring with a clean copy of the first vertex.
   *
   * Intentionally conservative — aggressive "healing" can silently change
   * the shape, which is worse than letting a slightly noisy polygon through.
   */
  function sanitizePolygonPoints(points) {
    if (!Array.isArray(points) || !points.length) return [];

    const normalized = points
      .filter(point => point && Number.isFinite(point.x) && Number.isFinite(point.y))
      .map(point => ({ x: roundCoord(point.x), y: roundCoord(point.y) }));

    const dedupedConsecutive = [];
    normalized.forEach(point => {
      if (!dedupedConsecutive.length || !sameExportPoint(dedupedConsecutive[dedupedConsecutive.length - 1], point)) {
        dedupedConsecutive.push(point);
      }
    });

    if (dedupedConsecutive.length < 3) return [];

    const isClosed = sameExportPoint(dedupedConsecutive[0], dedupedConsecutive[dedupedConsecutive.length - 1]);
    const openRing = isClosed ? dedupedConsecutive.slice(0, -1) : [...dedupedConsecutive];

    const seen = new Set();
    const uniqueRing = [];
    openRing.forEach(point => {
      const key = `${point.x},${point.y}`;
      if (seen.has(key)) return;
      seen.add(key);
      uniqueRing.push(point);
    });

    if (uniqueRing.length < 3) return [];

    uniqueRing.push({ ...uniqueRing[0] });
    return uniqueRing;
  }

  /**
   * Deep-clones any plain JSON-serialisable value.
   *
   * Good enough for state snapshots and export payloads.  Not suitable for
   * objects containing Dates, Maps, Sets or class instances — those lose their
   * type through JSON round-trip.
   */
  function clonePlain(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  /**
   * Figures out how many copies of a part the solver should actually cut.
   *
   * Once a DXF is split into individual shapes, each shape has its own qty
   * and visibility toggle.  The file-level qty becomes stale at that point,
   * so we sum the visible shape quantities instead.
   */
  function effectiveFileQty(file) {
    if (Array.isArray(file?.shapes) && file.shapes.length) {
      // Once shapes are parsed we report the honest sum of visible-shape
      // quantities. If the user has hidden every shape, this is 0 — no clamp,
      // because the file legitimately contributes zero parts to the nest and
      // the sidebar count should reflect that.
      return file.shapes
        .filter(shape => shape.visible !== false)
        .reduce((sum, shape) => sum + Math.max(1, parseInt(shape.qty || 1, 10)), 0);
    }
    // Pre-parse fallback: no shapes array yet, so show the file-level qty and
    // clamp to 1 so a freshly-added file doesn't briefly display "0" while
    // the async DXF parse is still in flight.
    return Math.max(1, parseInt(file?.qty || 1, 10));
  }

  /**
   * Reads a quantity encoded at the end of a file name, e.g.
   * "4-Cepure_Nochka_Uglovaja-qty4.dxf" → 4. The tag must be the last part
   * of the name (before the extension), separated by "-", "_", "." or a
   * space; "qty-4", "qty_4" and "QTY 4" work too. Returns null when there is
   * no tag, so callers keep their default quantity.
   */
  function quantityFromFileName(name) {
    const base = String(name || '').replace(/\.[^./\\]+$/, '');
    const match = base.match(/(?:^|[-_.\s])qty[-_\s]?(\d{1,5})$/i);
    const qty = match ? Number.parseInt(match[1], 10) : NaN;
    return qty >= 1 ? qty : null;
  }

  /**
   * Creates a human-readable name for a nesting job.
   *
   * Single-file jobs use the filename (e.g. "bracket_v2") so the resulting
   * solver folder is immediately recognisable.  Multi-file jobs get a
   * timestamp-based name that sorts chronologically in the filesystem.
   */
  function buildJobName(files, now = new Date()) {
    if (Array.isArray(files) && files.length === 1 && files[0]?.name) {
      return partLabelFromName(files[0].name);
    }

    const stamp = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
      String(now.getHours()).padStart(2, '0'),
      String(now.getMinutes()).padStart(2, '0'),
      String(now.getSeconds()).padStart(2, '0'),
    ].join('');

    return `nesting-job-${stamp}`;
  }

  /**
   * A fingerprint of what a nesting run would place: each file and, once
   * parsed, its visible shapes and their quantities. Two lists with the same
   * signature nest the same parts, so comparing the one taken when a run
   * started with the current one tells whether the shown layout is out of date.
   */
  function partsSignature(files, mirrorMode = 'original') {
    const parts = (Array.isArray(files) ? files : []).map(file => [
      file?.id || file?.name || '',
      Array.isArray(file?.shapes) && file.shapes.length
        ? file.shapes.map(shape => (shape?.visible === false ? 0 : Math.max(1, parseInt(shape?.qty || 1, 10))))
        : effectiveFileQty(file),
    ]);
    return JSON.stringify([mirrorMode, parts]);
  }

  // Total parts across the job, as the sidebar quantities add up.
  function totalPartCount(files) {
    return (Array.isArray(files) ? files : []).reduce((sum, file) => sum + effectiveFileQty(file), 0);
  }

  // Text from DXF files (layer, block and file names) and user input must be
  // escaped before it is interpolated into innerHTML or SVG markup.
  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Calls `close` on a click on a dialog's backdrop (`overlay` itself), but
  // only when the press also started there. A press inside the dialog that
  // ends on the backdrop (selecting a field's text and letting go outside)
  // is a click on the backdrop too, and closed the dialog by surprise.
  function onBackdropClick(overlay, close) {
    if (!overlay) return;
    let pressedOnBackdrop = false;
    overlay.addEventListener('pointerdown', event => { pressedOnBackdrop = event.target === overlay; });
    overlay.addEventListener('click', event => {
      const fromBackdrop = pressedOnBackdrop;
      pressedOnBackdrop = false;
      if (event.target === overlay && fromBackdrop) close(event);
    });
  }

  globalScope.NestHelpers = {
    onBackdropClick,
    escapeHtml,
    uid,
    formatBytes,
    formatWidthMeters,
    roundCoord,
    partLabelFromName,
    normalizeRotationStep,
    buildAllowedOrientations,
    findUnfitPlacementItems,
    sameExportPoint,
    sanitizePolygonPoints,
    clonePlain,
    effectiveFileQty,
    quantityFromFileName,
    partsSignature,
    totalPartCount,
    buildJobName,
  };
})(window);
