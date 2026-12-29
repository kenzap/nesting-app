'use strict';

(function defineNestSettings(globalScope) {
  const COST_CURRENCIES = [
    'EUR', 'USD', 'GBP', 'CAD', 'AUD', 'NZD', 'SGD', 'CHF', 'CNY', 'JPY', 'INR',
    'BRL', 'MXN', 'PLN', 'TRY', 'IDR', 'RUB', 'UAH', 'SEK', 'NOK', 'DKK', 'ZAR', 'AED', 'SAR',
  ];
  const SKETCH_CONTOUR_METHODS = [
    'auto',
    'arrangement',
  ];

  const SHEET_WIDTH_PRIORITY_WEIGHTS = {
    'by-width': 0.0,
    'by-height': 1.0,
  };

  // Single source of truth for the consolidated multi-sheet strategy.
  // Each value maps to a (multiStripMode, bucketFillWeight) pair that the
  // renderer hands to Sparrow's IPC layer.
  //
  // `bucketFillWeight: null` means "omit from sparrow CLI" — for barriers
  // mode the flag is irrelevant; for `by-height-or-length` it triggers
  // Sparrow's built-in auto-pick over [0.0, 1.0, 2.0].
  const MULTI_SHEET_STRATEGIES = [
    'auto',
    'by-height',
    'by-length',
    'by-height-or-length',
  ];
  const MULTI_SHEET_STRATEGY_OPTIONS = {
    'auto': { multiStripMode: 'barriers', bucketFillWeight: null },
    'by-height': { multiStripMode: 'prebucket', bucketFillWeight: 1.0 },
    'by-length': { multiStripMode: 'prebucket', bucketFillWeight: 0.0 },
    'by-height-or-length': { multiStripMode: 'prebucket', bucketFillWeight: null },
  };

  const PREFERRED_ALIGNMENTS = [
    'none',
    'top',
    'top-left',
    'top-right',
    'bottom',
    'bottom-left',
    'bottom-right',
  ];

  const MARK_TEXTS = [
    'off',
    'name',
    'part-number',
    'first',
    'last',
    'number',
  ];
  // The count was once part of the choice: `last-two-chars`.
  const OLD_MARK_COUNTS = { char: 1, 'two-chars': 2, 'three-chars': 3, digit: 1, 'two-digits': 2 };

  const LANGUAGE_PREFERENCES = [
    'auto',
    'en',
    'es',
    'zh',
    'hi',
    'ar',
    'pt',
    'ru',
    'ja',
    'de',
    'fr',
    'id',
    'pl',
    'tr',
    'it',
  ];

  const SETTINGS_DEFAULTS = {
    partSpacing: 0,
    kerf: 0, // unless the machine's preset for the material has its own
    sheetMargin: 0,
    rotationStep: '90',
    mirrorMode: 'original',
    mirrorParts: false,
    earlyStopping: false,
    preferredAlignment: 'bottom-left',
    favorSharedEdges: false,
    exactFitAssist: true,
    allowCutoutNesting: false,
    timeLimit: 60,
    rngSeed: 42,
    workers: 3,
    // Estimate values of older versions, kept until each machine has its own
    // (starterFrom in profiles/machines.js). Nothing else reads them.
    cutSpeed: 0,
    pierceTime: 0.5,
    machineRate: 0,
    // For cost estimates.
    costCurrency: '',
    // Leads start as None on every result; the last type and length used are
    // offered again. Matching gives every copy of a part the same lead spot.
    leadType: '',
    leadLength: 3,
    leadHoles: true,
    matchIdentical: false,
    exportFormat: 'dxf',
    exportDebug: false,
    joinConnectedLinework: false,
    removeSharedEdges: false,
    includeSheetOutline: false,
    // Where drawings have their engraving, by position, unless the layers of
    // the machine say so by name.
    engravingLayer: '2',
    // Labels on the parts, set in the Marks tool. Height 0: as large as fits.
    markText: 'name',
    markCount: 3, // of the first or last characters
    markHeight: 0,
    markStyle: 'simple',
    sketchContourMethod: 'arrangement',
    multiSketchDetection: true,
    // Combined multi-sheet strategy. Replaces the older `useBarrierMode`
    // (boolean) + `sheetWidthPriority` (dropdown) pair. Migration of stored
    // legacy values is handled in `normalizeSettings`.
    multiSheetStrategy: 'auto',
    theme: 'system',
    language: 'auto',
    measurementSystem: 'auto',
    colorPartsBySource: true,
    // Beside Run: 'detailed' adds the run's figures, 'compact' joins Run and
    // its status in one capsule.
    runStatusStyle: 'detailed',
    showCursorCoords: true,
    automaticCrashReporting: false,
    // Onboarding state. `onboardingCompleted` gates the first-launch modal
    // so it never re-pesters a user who already picked (or skipped). The
    // remaining fields capture their choices, including the opt-in
    // flags and email that drive the Netlify form submission in
    // `main/ipc/feedback.js`. All default to the privacy-safe "no data
    // leaves the machine" state.
    onboardingCompleted: false,
    material: '',
    // Wizard defaults for new sheets; zero dimensions retain the unit-specific presets.
    defaultSheetWidthMode: 'fixed',
    defaultSheetLength: 0,
    defaultSheetHeight: 0,
    optInFeedback: false,
    optInUpdates: false,
    email: '',
  };

  // Materials the onboarding dialog surfaces as top-level cards. Each
  // one carries a preset consumed by `material-presets.js` to seed the
  // first sheet + part spacing. `MATERIALS_OTHER` lists the "Other"
  // expansion row — same preset shape, just not promoted to a card.
  const MATERIALS_PRIMARY = ['metal', 'wood', 'plastics', 'leather', 'foam'];
  const MATERIALS_OTHER = ['cardboard', 'composites', 'rubber', 'textile', 'paper'];
  const MATERIALS_ALL = [...MATERIALS_PRIMARY, ...MATERIALS_OTHER];

  function coerceByDefault(value, fallback) {
    if (typeof fallback === 'boolean') return !!value;
    if (typeof fallback === 'number') {
      const num = Number(value);
      return Number.isFinite(num) ? num : fallback;
    }
    return value == null ? fallback : String(value);
  }

  /**
   * Normalize persisted or imported settings into the shape the app expects.
   *
   * This keeps migration and fallback rules in one place so renderer and main
   * process logic do not drift apart over time.
   */
  function normalizeSettings(input = {}) {
    const normalized = { ...SETTINGS_DEFAULTS };
    const raw = { ...(input || {}) };

    if (!('engravingLayer' in raw) && 'showPartLabels' in raw) {
      raw.engravingLayer = raw.showPartLabels ? '2' : 'off';
    }
    delete raw.showPartLabels;

    // "Label format" held both what a label says and how it is drawn, and
    // turning the engraving layer off turned the labels off.
    if (!('markText' in raw)) {
      if (raw.engravingLayer === 'off') raw.markText = 'off';
      else if (raw.engravingStyle) raw.markText = raw.engravingStyle;
      if (raw.engravingStyle === 'stroked' && !('markStyle' in raw)) raw.markStyle = 'stroked';
    }
    delete raw.engravingStyle;
    const [, side, chars] = /^(first|last)-(.+)$/.exec(raw.markText) || [];
    if (OLD_MARK_COUNTS[chars]) Object.assign(raw, { markText: side, markCount: OLD_MARK_COUNTS[chars] });

    // Legacy migration: collapse `useBarrierMode` + `sheetWidthPriority` into
    // the unified `multiSheetStrategy`. Only fires when the new field isn't
    // already present, so re-saving doesn't clobber an explicit user choice.
    if (!('multiSheetStrategy' in raw)) {
      const legacyBarrier = raw.useBarrierMode === true
        || raw.useBarrierMode === 'true'
        || raw.useBarrierMode === 1;
      if (legacyBarrier) {
        raw.multiSheetStrategy = 'auto';
      } else if ('sheetWidthPriority' in raw) {
        const swp = String(raw.sheetWidthPriority || '').toLowerCase();
        if (['by-width', 'width'].includes(swp)) {
          raw.multiSheetStrategy = 'by-length';
        } else if (['by-height', 'height'].includes(swp)) {
          raw.multiSheetStrategy = 'by-height';
        } else if (['default', 'auto', ''].includes(swp)) {
          raw.multiSheetStrategy = 'by-height-or-length';
        }
        // Unknown legacy values fall through to the default ('auto').
      }
    }
    delete raw.useBarrierMode;
    delete raw.sheetWidthPriority;

    Object.keys(SETTINGS_DEFAULTS).forEach(key => {
      if (!(key in raw)) return;
      normalized[key] = coerceByDefault(raw[key], SETTINGS_DEFAULTS[key]);
    });

    // Early stopping is no longer user-configurable (the control is gone) and
    // defaults to off. A saved `true` was only ever the old default, never a
    // choice the user can still see or change, so it must not keep applying.
    normalized.earlyStopping = false;

    // Deprecated contour methods ('makerjs-outline', 'makerjs-chains',
    // 'intersection') migrate to 'auto'. The validation pass below will
    // collapse any other unknown value to the default too.
    if (['makerjs-outline', 'makerjs-chains', 'intersection'].includes(normalized.sketchContourMethod)) {
      normalized.sketchContourMethod = 'auto';
    }

    // Auto direction search now belongs to Favor shared edges. Legacy Auto
    // selections use the standard final placement anchor.
    if (!PREFERRED_ALIGNMENTS.includes(normalized.preferredAlignment)) {
      normalized.preferredAlignment = SETTINGS_DEFAULTS.preferredAlignment;
    }

    if (!['svg', 'dxf', 'pdf', 'nce'].includes(normalized.exportFormat)) {
      normalized.exportFormat = SETTINGS_DEFAULTS.exportFormat;
    }

    if (!MARK_TEXTS.includes(normalized.markText)) normalized.markText = SETTINGS_DEFAULTS.markText;
    normalized.markCount = Math.min(9, Math.max(1, Math.round(normalized.markCount)));
    normalized.markHeight = normalized.markHeight > 0 ? Math.max(0.1, normalized.markHeight) : 0;
    if (!['simple', 'stroked'].includes(normalized.markStyle)) normalized.markStyle = SETTINGS_DEFAULTS.markStyle;

    if (!SKETCH_CONTOUR_METHODS.includes(normalized.sketchContourMethod)) {
      normalized.sketchContourMethod = SETTINGS_DEFAULTS.sketchContourMethod;
    }

    if (!MULTI_SHEET_STRATEGIES.includes(normalized.multiSheetStrategy)) {
      normalized.multiSheetStrategy = SETTINGS_DEFAULTS.multiSheetStrategy;
    }

    if (!['system', 'dark', 'light'].includes(normalized.theme)) {
      normalized.theme = SETTINGS_DEFAULTS.theme;
    }

    if (!LANGUAGE_PREFERENCES.includes(normalized.language)) {
      normalized.language = SETTINGS_DEFAULTS.language;
    }

    if (!['auto', 'metric', 'imperial'].includes(normalized.measurementSystem)) {
      normalized.measurementSystem = SETTINGS_DEFAULTS.measurementSystem;
    }

    if (!['detailed', 'compact'].includes(normalized.runStatusStyle)) {
      normalized.runStatusStyle = SETTINGS_DEFAULTS.runStatusStyle;
    }

    const engravingLayerRaw = normalized.engravingLayer;
    if (engravingLayerRaw !== 'off') {
      const parsed = Number.parseInt(String(engravingLayerRaw), 10);
      normalized.engravingLayer = Number.isFinite(parsed) && parsed >= 1 ? String(parsed) : SETTINGS_DEFAULTS.engravingLayer;
    }

    if (normalized.rotationStep !== 'none') {
      normalized.rotationStep = String(normalized.rotationStep);
    }
    if (!['original', 'mirrored', 'both'].includes(normalized.mirrorMode)) {
      normalized.mirrorMode = SETTINGS_DEFAULTS.mirrorMode;
    }

    normalized.timeLimit = Math.max(10, Number(normalized.timeLimit) || SETTINGS_DEFAULTS.timeLimit);
    normalized.rngSeed = Math.max(0, Math.trunc(Number(normalized.rngSeed) || SETTINGS_DEFAULTS.rngSeed));
    normalized.workers = Math.max(1, Math.trunc(Number(normalized.workers) || SETTINGS_DEFAULTS.workers));
    normalized.partSpacing = Math.max(0, Number(normalized.partSpacing) || 0);
    normalized.kerf = Math.min(20, Math.max(0, Number(normalized.kerf) || 0));
    normalized.sheetMargin = Math.max(0, Number(normalized.sheetMargin) || 0);
    if (!COST_CURRENCIES.includes(normalized.costCurrency)) normalized.costCurrency = '';
    if (!['straight', 'arc'].includes(normalized.leadType)) normalized.leadType = SETTINGS_DEFAULTS.leadType;
    normalized.leadHoles = normalized.leadHoles !== false;
    normalized.leadLength = Number(normalized.leadLength);
    if (!(normalized.leadLength >= 0.1 && normalized.leadLength < Infinity)) normalized.leadLength = SETTINGS_DEFAULTS.leadLength;
    if (!['fixed', 'max', 'unlimited'].includes(normalized.defaultSheetWidthMode)) {
      normalized.defaultSheetWidthMode = SETTINGS_DEFAULTS.defaultSheetWidthMode;
    }
    for (const key of ['defaultSheetLength', 'defaultSheetHeight']) {
      normalized[key] = normalized[key] > 0 ? Math.max(1, normalized[key]) : 0;
    }

    // Material: accept known values, otherwise clear (empty string = user
    // skipped onboarding or picked "Other" without selecting a sub-option).
    if (normalized.material && !MATERIALS_ALL.includes(normalized.material)) {
      normalized.material = SETTINGS_DEFAULTS.material;
    }
    // Email: trim and basic sanity check. We don't reject invalid-looking
    // emails here (the dialog does that) — this is just belt-and-braces
    // normalization in case bad data lands via import.
    normalized.email = String(normalized.email || '').trim();

    return normalized;
  }

  const settingsApi = {
    COST_CURRENCIES,
    SETTINGS_DEFAULTS,
    SKETCH_CONTOUR_METHODS,
    SHEET_WIDTH_PRIORITY_WEIGHTS,
    MULTI_SHEET_STRATEGIES,
    MULTI_SHEET_STRATEGY_OPTIONS,
    PREFERRED_ALIGNMENTS,
    MARK_TEXTS,
    LANGUAGE_PREFERENCES,
    MATERIALS_PRIMARY,
    MATERIALS_OTHER,
    MATERIALS_ALL,
    normalizeSettings,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = settingsApi;
  }

  globalScope.NestSettings = settingsApi;
})(typeof window !== 'undefined' ? window : globalThis);
