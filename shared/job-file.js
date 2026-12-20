'use strict';

// Saved nesting jobs (.knest): the parts with their processed geometry and
// quantities, the sheet, and the settings that shape the layout. Opening one
// replaces the current job; app preferences (theme, language, units,
// privacy) are never part of it. Files may come from someone else, so
// reading checks the structure and keeps only known fields.
(function defineJobFile(globalScope) {
  const FORMAT = { app: 'kenzap-nesting', type: 'job', version: 1 };
  const EXTENSION = 'knest';
  const MAX_BYTES = 64 * 1024 * 1024;
  const JOB_SETTING_KEYS = [
    'partSpacing', 'sheetMargin', 'rotationStep', 'mirrorMode', 'mirrorParts', 'preferredAlignment',
    'favorSharedEdges', 'exactFitAssist', 'allowCutoutNesting', 'timeLimit', 'rngSeed', 'multiSheetStrategy',
    'sketchContourMethod', 'multiSketchDetection', 'cutSpeed', 'pierceTime', 'machineRate', 'costCurrency',
    'exportFormat', 'svgStyle', 'svgStartCorner', 'joinConnectedLinework', 'removeSharedEdges',
    'includeSheetOutline', 'engravingLayer', 'engravingStyle',
    'kerfWidth', 'tabCount', 'tabWidth', 'cutPower', 'engraveSpeed', 'engravePower', 'laserPasses', 'laserMaxPower', 'laserMode',
    'imageSpeed', 'imagePower', 'imageLinesPerMm', 'imageAngle', 'imageMode', 'imagePasses',
  ];
  const WIDTH_MODES = ['fixed', 'max', 'unlimited'];

  function pickSettings(settings = {}) {
    return Object.fromEntries(JOB_SETTING_KEYS
      .filter(key => settings[key] !== undefined)
      .map(key => [key, settings[key]]));
  }

  // cutouts: prepared hole fills as [request key, result] pairs, so an
  // opened job doesn't prepare its holes again.
  function createJobDocument({ files = [], sheets = [] }, settings, cutouts = []) {
    return {
      ...FORMAT,
      savedAt: new Date().toISOString(),
      job: {
        // Bookmarks are macOS sandbox grants for this machine only.
        files: files.map(({ bookmark, ...file }) => file),
        sheets,
      },
      settings: pickSettings(settings),
      cutouts,
    };
  }

  const text = (value, max = 1024) => (typeof value === 'string' ? value.slice(0, max) : '');
  const positive = value => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null);

  // Throws on anything that isn't a job file; returns { files, sheets, settings }.
  // ponytail: shapes are checked to be arrays of objects, not field by field;
  // the renderer already treats part names and DXF text as untrusted.
  // A part's engraving picture: where it is and a small PNG preview.
  function engraveImageOf(image) {
    if (!image || typeof image !== 'object') return null;
    const file = text(image.path, 4096);
    const preview = text(image.preview, 2 * 1024 * 1024);
    const width = Math.trunc(Number(image.width));
    const height = Math.trunc(Number(image.height));
    if (!file || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(preview)
        || !(width > 0 && width <= 100000 && height > 0 && height <= 100000)) return null;
    const engraveImage = globalScope.NestEngraveImage
      || (typeof require === 'function' ? require('./engrave-image') : null);
    const placement = engraveImage?.validPlacement(image.placement) || null;
    return { path: file, name: text(image.name, 255) || 'image.png', width, height, preview, ...(placement ? { placement } : {}) };
  }

  function readJobDocument(doc) {
    if (!doc || doc.app !== FORMAT.app || doc.type !== FORMAT.type) throw new Error('Not a nesting job file');
    if (doc.version !== FORMAT.version) throw new Error('Unsupported job file version');
    const files = Array.isArray(doc.job?.files) ? doc.job.files : [];
    const sheets = Array.isArray(doc.job?.sheets) ? doc.job.sheets : [];
    if (files.length > 1000 || sheets.length > 100) throw new Error('Job file is too large');
    return {
      files: files.filter(file => file && typeof file === 'object').map(file => ({
        id: text(file.id, 128) || null,
        name: text(file.name, 255) || 'part.dxf',
        size: Math.max(0, Number(file.size) || 0),
        path: text(file.path, 4096) || null,
        bookmark: null,
        qty: Math.min(100000, Math.max(0, Math.trunc(Number(file.qty)) || 0)),
        colorIndex: Number.isInteger(file.colorIndex) ? file.colorIndex : null,
        shapes: Array.isArray(file.shapes) && file.shapes.every(shape => shape && typeof shape === 'object') ? file.shapes : null,
        layers: Array.isArray(file.layers) ? file.layers.filter(layer => layer && typeof layer === 'object') : null,
        _multiSketchDetection: typeof file._multiSketchDetection === 'boolean' ? file._multiSketchDetection : null,
        _sketchContourMethod: text(file._sketchContourMethod, 64) || null,
        _shapeCacheVersion: Number.isFinite(file._shapeCacheVersion) ? file._shapeCacheVersion : null,
        dxfUnits: file.dxfUnits && typeof file.dxfUnits === 'object' ? { ...file.dxfUnits } : null,
        engraveImage: engraveImageOf(file.engraveImage),
      })),
      sheets: sheets.filter(sheet => sheet && typeof sheet === 'object').map(sheet => ({
        id: text(sheet.id, 128) || null,
        width: positive(sheet.width),
        height: positive(sheet.height),
        widthMode: WIDTH_MODES.includes(sheet.widthMode) ? sheet.widthMode : 'fixed',
        material: text(sheet.material, 255),
      })),
      settings: pickSettings(doc.settings && typeof doc.settings === 'object' ? doc.settings : {}),
      // Shape only; each fill is checked geometrically before use (main/ipc/job-files.js).
      cutouts: (Array.isArray(doc.cutouts) ? doc.cutouts : []).slice(0, 64).filter(entry => Array.isArray(entry)
        && typeof entry[0] === 'string' && entry[0].length <= 1024 * 1024
        && Array.isArray(entry[1]?.placements))
        .map(([key, result]) => [key, { placements: result.placements }]),
    };
  }

  const api = { FORMAT, EXTENSION, MAX_BYTES, JOB_SETTING_KEYS, createJobDocument, readJobDocument };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  globalScope.NestJobFile = api;
})(typeof window !== 'undefined' ? window : globalThis);
