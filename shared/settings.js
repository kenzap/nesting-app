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

  const ENGRAVING_STYLES = [
    'simple',
    'stroked',
    'last-char',
    'last-two-chars',
    'last-three-chars',
    'first-char',
    'first-two-chars',
    'first-three-chars',
    'none',
  ];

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
    // Cut time and cost estimates; 0 hides them.
    cutSpeed: 0,
    pierceTime: 0.5,
    machineRate: 0,
    costCurrency: '',
    exportFormat: 'dxf',
    svgStyle: 'laser',
    svgStartCorner: 'top-left',
    // Laser output (SVG laser style and G-code): kerf compensation and
    // holding tabs, both off at 0; G-code power, engraving and passes.
    kerfWidth: 0,
    tabCount: 0,
    tabWidth: 1,
    cutPower: 100,
    engraveSpeed: 3000,
    engravePower: 20,
    laserPasses: 1,
    laserMaxPower: 1000,
    laserMode: 'M4',
    imageSpeed: 3000,
    imagePower: 50,
    imageLinesPerMm: 10,
    imageAngle: '0',
    imageMode: 'grayscale',
    imagePasses: 1,
    exportDebug: false,
    joinConnectedLinework: false,
    removeSharedEdges: false,
    includeSheetOutline: false,
    engravingLayer: '2',
    engravingStyle: 'simple',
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
  // The engraving layer setting is 'off', a layer position ('1'–'5') or
  // 'name:<layer>' for a layer named in the DXF (any case). The name form
  // suits files whose layers are not in the same order.
  function engravingLayerName(raw) {
    const text = String(raw ?? '');
    return text.startsWith('name:') ? text.slice(5) : null;
  }

  // 1-based position of the engraving layer within a file's layers, or null
  // when engraving is off. A named layer the file lacks is placed one past
  // its last layer, where the part labels get a new layer of that name.
  function engravingLayerPosition(raw, layers = []) {
    if (raw === 'off' || raw === false || raw == null || raw === '') return null;
    const name = engravingLayerName(raw);
    if (name !== null) {
      const wanted = name.toLowerCase();
      const at = layers.findIndex(layer => String(layer?.name || '').toLowerCase() === wanted);
      return at >= 0 ? at + 1 : layers.length + 1;
    }
    const parsed = Number.parseInt(String(raw), 10);
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : 2;
  }

  function normalizeSettings(input = {}) {
    const normalized = { ...SETTINGS_DEFAULTS };
    const raw = { ...(input || {}) };

    if (!('engravingLayer' in raw) && 'showPartLabels' in raw) {
      raw.engravingLayer = raw.showPartLabels ? '2' : 'off';
    }
    delete raw.showPartLabels;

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

    for (const key of ['kerfWidth', 'tabWidth', 'engraveSpeed']) normalized[key] = Math.max(0, Number(normalized[key]) || 0);
    normalized.tabCount = Math.min(8, Math.max(0, Math.trunc(Number(normalized.tabCount) || 0)));
    for (const key of ['cutPower', 'engravePower']) normalized[key] = Math.min(100, Math.max(0, Number(normalized[key]) || 0));
    normalized.laserPasses = Math.min(20, Math.max(1, Math.trunc(Number(normalized.laserPasses) || 1)));
    normalized.laserMaxPower = Math.max(1, Math.trunc(Number(normalized.laserMaxPower) || SETTINGS_DEFAULTS.laserMaxPower));
    if (!['M3', 'M4'].includes(normalized.laserMode)) normalized.laserMode = SETTINGS_DEFAULTS.laserMode;
    normalized.imageSpeed = Math.max(0, Number(normalized.imageSpeed) || 0);
    normalized.imagePower = Math.min(100, Math.max(0, Number(normalized.imagePower) || 0));
    normalized.imageLinesPerMm = Math.min(20, Math.max(1, Math.round(Number(normalized.imageLinesPerMm) || SETTINGS_DEFAULTS.imageLinesPerMm)));
    // One sweep direction per image pass, e.g. '0,90' (horizontal, then vertical).
    const imageAngles = String(normalized.imageAngle ?? '').split(',').map(angle => angle.trim())
      .filter(angle => ['0', '90', '45', '135'].includes(angle)).slice(0, 10);
    normalized.imageAngle = imageAngles.length ? imageAngles.join(',') : SETTINGS_DEFAULTS.imageAngle;
    if (!['grayscale', 'dither'].includes(normalized.imageMode)) normalized.imageMode = SETTINGS_DEFAULTS.imageMode;
    normalized.imagePasses = Math.min(10, Math.max(1, Math.trunc(Number(normalized.imagePasses) || 1)));
    if (!['svg', 'dxf', 'pdf', 'gcode'].includes(normalized.exportFormat)) {
      normalized.exportFormat = SETTINGS_DEFAULTS.exportFormat;
    }
    if (!['laser', 'layers'].includes(normalized.svgStyle)) normalized.svgStyle = SETTINGS_DEFAULTS.svgStyle;
    if (!['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(normalized.svgStartCorner)) {
      normalized.svgStartCorner = SETTINGS_DEFAULTS.svgStartCorner;
    }

    if (normalized.engravingStyle === 'last-digit') {
      normalized.engravingStyle = 'last-char';
    } else if (normalized.engravingStyle === 'last-two-digits') {
      normalized.engravingStyle = 'last-two-chars';
    }

    if (!ENGRAVING_STYLES.includes(normalized.engravingStyle)) {
      normalized.engravingStyle = SETTINGS_DEFAULTS.engravingStyle;
    }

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

    const engravingLayerRaw = normalized.engravingLayer;
    const engravingName = engravingLayerName(engravingLayerRaw);
    if (engravingName !== null) {
      normalized.engravingLayer = engravingName.trim()
        ? `name:${engravingName.trim().slice(0, 100)}` : SETTINGS_DEFAULTS.engravingLayer;
    } else if (engravingLayerRaw !== 'off') {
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
    normalized.sheetMargin = Math.max(0, Number(normalized.sheetMargin) || 0);
    for (const key of ['cutSpeed', 'machineRate']) {
      const value = Number(normalized[key]);
      normalized[key] = Number.isFinite(value) ? Math.max(0, value) : 0;
    }
    if (!COST_CURRENCIES.includes(normalized.costCurrency)) normalized.costCurrency = '';
    const pierceTime = Number(normalized.pierceTime);
    normalized.pierceTime = Number.isFinite(pierceTime) && pierceTime >= 0
      ? pierceTime : SETTINGS_DEFAULTS.pierceTime;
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
    ENGRAVING_STYLES,
    LANGUAGE_PREFERENCES,
    MATERIALS_PRIMARY,
    MATERIALS_OTHER,
    MATERIALS_ALL,
    normalizeSettings,
    engravingLayerName,
    engravingLayerPosition,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = settingsApi;
  }

  globalScope.NestSettings = settingsApi;
})(typeof window !== 'undefined' ? window : globalThis);
