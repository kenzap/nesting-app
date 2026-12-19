const { app, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');
const { cleanupTempArtifacts } = require('../utils/temp-retention');
const { logDiagnostic, stderrTail } = require('../utils/diagnostics');
const { EventEmitter } = require('events');

const activeSparrowProcesses = new Map();
const sparrowRuns = new Map();
const engineHelpCache = new Map();

async function supportsEngineFlag(executable, cwd, flag) {
  const key = `${executable}:${fs.statSync(executable).mtimeMs}`;
  if (!engineHelpCache.has(key)) {
    const help = await new Promise((resolve, reject) => {
      execFile(executable, ['--help'], { cwd, timeout: 5000, windowsHide: true }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      });
    });
    engineHelpCache.set(key, help);
  }
  return engineHelpCache.get(key).includes(flag);
}

async function supportsSharedEdges(executable, cwd) {
  return supportsEngineFlag(executable, cwd, '--favor-shared-edges');
}

function isDevMode() {
  return !app.isPackaged || process.argv.includes('--dev');
}

function nativePlatformDir() {
  switch (process.platform) {
    case 'win32':
      return 'windows';
    case 'darwin':
      return 'macos';
    default:
      return process.platform;
  }
}

function nativeExecutableName(baseName) {
  return process.platform === 'win32' ? `${baseName}.exe` : baseName;
}

function nativeBaseDir() {
  if (app.isPackaged && process.platform === 'darwin') {
    const helperDir = path.join(process.resourcesPath, '..', 'Helpers');
    if (fs.existsSync(helperDir)) return helperDir;
  }
  const relativeParts = ['native', nativePlatformDir(), 'bin'];
  const packagedDir = path.join(process.resourcesPath, ...relativeParts);
  if (app.isPackaged && fs.existsSync(packagedDir)) return packagedDir;
  return path.join(__dirname, '..', '..', ...relativeParts);
}

// The engine logs this once setup is done and the solver starts optimizing
// (the time limit has been running since the process started).
const OPTIMIZING_MARKER = '[EXPL] starting optimization';

function resolveNativeExecutable(baseName) {
  return path.join(nativeBaseDir(), nativeExecutableName(baseName));
}

function shellQuote(value) {
  const text = String(value ?? '');
  if (process.platform === 'win32') return `"${text.replace(/"/g, '\\"')}"`;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function resolvePackingCargoManifestPath() {
  const repoRoot = path.join(__dirname, '..', '..');
  const candidates = [
    process.env.PACKING_CARGO_MANIFEST_PATH,
    process.env.SPARROW_CARGO_MANIFEST_PATH,
    process.env.NESTING_CARGO_MANIFEST_PATH,
    path.join(repoRoot, '..', 'nesting', 'Cargo.toml'),
  ].filter(Boolean);

  return candidates.find(candidate => {
    try {
      return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  }) || null;
}

function buildCargoRunCommand(args) {
  const manifestPath = resolvePackingCargoManifestPath();
  if (!manifestPath) return null;

  return [
    'cargo',
    'run',
    '--manifest-path',
    manifestPath,
    '--release',
    '--bin',
    'packing',
    '--',
    ...args,
  ].map(shellQuote).join(' ');
}

function buildSpawnCommand(executablePath, args) {
  return [executablePath, ...args].map(shellQuote).join(' ');
}

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

function readLiveManifestIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf-8');
  const match = raw.match(/window\.__SPARROW_LIVE_MANIFEST\s*=\s*(\{[\s\S]*\})\s*;/);
  if (!match) return null;
  return JSON.parse(match[1]);
}

function countPlacedItemsInSvg(svgText) {
  const text = String(svgText || '');
  const matches = text.match(/<use\b[^>]*href="#item_[^"]+"/g);
  return matches ? matches.length : 0;
}

function collectStripSvgsFromDir(baseDir, { isPreview }) {
  if (!baseDir || !fs.existsSync(baseDir)) return [];

  const stripDirs = fs.readdirSync(baseDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^strip_\d+$/i.test(entry.name))
    .map(entry => entry.name)
    .sort();

  if (stripDirs.length) {
    return stripDirs.map(dirName => {
      const stripDir = path.join(baseDir, dirName);
      const svgFiles = fs.readdirSync(stripDir)
        .filter(name => name.toLowerCase().endsWith('.svg'))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const latest = svgFiles[svgFiles.length - 1];
      if (!latest) return null;
      const svgPath = path.join(stripDir, latest);
      const svgText = fs.readFileSync(svgPath, 'utf-8');
      return {
        index: Number(dirName.match(/\d+/)?.[0] || 0),
        svg_path: svgPath,
        json_path: null,
        svg: svgText,
        item_count: countPlacedItemsInSvg(svgText),
        is_preview: isPreview,
      };
    }).filter(Boolean);
  }

  const flatSvgFiles = fs.readdirSync(baseDir)
    .filter(name => name.toLowerCase().endsWith('.svg'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const latestFlat = flatSvgFiles[flatSvgFiles.length - 1];
  if (!latestFlat) return [];

  const svgPath = path.join(baseDir, latestFlat);
  const stripWidthMatch = latestFlat.match(/^\d+_([-\d.]+)_/);
  const stripWidth = stripWidthMatch ? Number(stripWidthMatch[1]) : null;
  const svgText = fs.readFileSync(svgPath, 'utf-8');

  return [{
    index: 1,
    svg_path: svgPath,
    json_path: null,
    svg: svgText,
    strip_width: Number.isFinite(stripWidth) ? stripWidth : null,
    item_count: countPlacedItemsInSvg(svgText),
    is_preview: isPreview,
  }];
}

function collectContinuousFinalArtifacts(outputDir, safeName) {
  if (!outputDir || !fs.existsSync(outputDir)) return null;

  const finalJsonPath = path.join(outputDir, `final_${safeName}.json`);
  const finalSvgPath = path.join(outputDir, `final_${safeName}.svg`);
  if (!fs.existsSync(finalJsonPath) || !fs.existsSync(finalSvgPath)) return null;

  const finalJson = readJsonIfExists(finalJsonPath);
  const solution = finalJson?.solution;
  if (!solution) return null;

  const svgText = fs.readFileSync(finalSvgPath, 'utf-8');
  const stripWidth = Number(solution.strip_width);
  const density = Number(solution.density ?? finalJson?.density);
  const sharedLength = finalJson?.shared_edge_length_mm;
  const sharedEdgeLength = Number.isFinite(sharedLength) && sharedLength >= 0 ? sharedLength : null;
  const itemCount = Array.isArray(solution.placed_items)
    ? solution.placed_items.length
    : countPlacedItemsInSvg(svgText);

  return {
    summaryPath: finalJsonPath,
    summary: {
      name: finalJson?.name || safeName,
      total_shared_edge_length_mm: sharedEdgeLength,
      strip_count: 1,
      density: Number.isFinite(density) ? density : null,
      is_preview: false,
      strips: [{
        index: 1,
        svg_path: finalSvgPath,
        json_path: finalJsonPath,
        svg: svgText,
        strip_width: Number.isFinite(stripWidth) ? stripWidth : null,
        density: Number.isFinite(density) ? density : null,
        item_count: Number.isFinite(itemCount) ? itemCount : 0,
        shared_edge_length_mm: sharedEdgeLength,
        is_preview: false,
      }],
    },
  };
}

function collectLiveArtifacts(runDir, safeName) {
  const liveDir = path.join(runDir, 'data', 'live');
  if (!fs.existsSync(liveDir)) return null;

  const manifestPath = path.join(liveDir, '.live_manifest.js');
  const manifest = readLiveManifestIfExists(manifestPath);
  const isSheetCountProbe = manifest?.mode === 'single_sheet_probe' || manifest?.mode === 'sheet_count_probe';
  const declaredCount = Number(manifest?.strip_count);
  const liveSheetCount = Number.isSafeInteger(declaredCount) && declaredCount > 0
    ? declaredCount : Math.max(1, manifest?.strips?.length || 1);
  const declaredProbeCount = Number(manifest?.probe_sheet_count);
  const probeSheetCount = Number.isSafeInteger(declaredProbeCount) && declaredProbeCount > 0
    ? declaredProbeCount : liveSheetCount;
  if ((manifest?.mode === 'multi_strip' || isSheetCountProbe)
      && Array.isArray(manifest.strips) && manifest.strips.length) {
    const stripsByIndex = new Map(manifest.strips.map(strip => [Number(strip.index), strip]));
    // Keep every trial sheet selectable, including queued batches and sparse
    // manifests from older helpers. Only identical batches share an SVG.
    const liveStrips = isSheetCountProbe
      ? Array.from({ length: liveSheetCount }, (_, index) => stripsByIndex.get(index + 1)
        || { index: index + 1, state: 'queued' })
      : manifest.strips;
    const svgByPath = new Map();
    const strips = liveStrips
      .map(strip => {
        const relativeSvgPath = String(strip.svg_path || '').trim();
        const svgPath = relativeSvgPath ? path.resolve(liveDir, relativeSvgPath) : null;
        const hasSvg = svgPath && fs.existsSync(svgPath);
        if (!hasSvg && !isSheetCountProbe) return null;
        if (hasSvg && !svgByPath.has(svgPath)) {
          const svg = fs.readFileSync(svgPath, 'utf-8');
          svgByPath.set(svgPath, { svg, item_count: countPlacedItemsInSvg(svg) });
        }
        const svgArtifact = svgByPath.get(svgPath) || { svg: '', item_count: 0 };
        return {
          index: Number(strip.index) || 0,
          svg_path: svgPath,
          json_path: null,
          svg: svgArtifact.svg,
          strip_width: Number.isFinite(Number(strip.strip_width)) ? Number(strip.strip_width) : null,
          density: Number.isFinite(Number(strip.density)) ? Number(strip.density) : null,
          item_count: svgArtifact.item_count,
          state: strip.state || null,
          is_preview: true,
          ...(strip.state === 'retained' ? { is_retained_preview: true } : {}),
          ...(strip.state === 'remainder_active' ? { is_remainder_preview: true } : {}),
          // Full-sheet count trials may exceed the cap. Remainders already
          // have a bounded profile and keep their physical frame and margins.
          ...(isSheetCountProbe && strip.state !== 'retained' && strip.state !== 'remainder_active' ? {
            preview_stage: manifest.mode,
            preview_target_sheet_count: probeSheetCount,
            sheet_width_mode: 'unlimited',
          } : {}),
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.index - b.index);

    if (!strips.length) return null;
    return {
      summaryPath: manifestPath,
      summary: {
        name: manifest.name || safeName,
        strip_count: Number(manifest.strip_count) || strips.length,
        current_strip: Number.isFinite(Number(manifest.current_strip)) ? Number(manifest.current_strip) : null,
        strips,
        is_preview: true,
        ...(isSheetCountProbe ? {
          preview_stage: manifest.mode,
          preview_target_sheet_count: probeSheetCount,
        } : {}),
      },
    };
  }

  const singleLiveSvgPath = path.join(liveDir, '.live_solution.svg');
  if (fs.existsSync(singleLiveSvgPath)) {
    const svgText = fs.readFileSync(singleLiveSvgPath, 'utf-8');
    return {
      summaryPath: singleLiveSvgPath,
      summary: {
        name: safeName,
        strip_count: 1,
        strips: [{
          index: 1,
          svg_path: singleLiveSvgPath,
          json_path: null,
          svg: svgText,
          item_count: countPlacedItemsInSvg(svgText),
          is_preview: true,
        }],
        is_preview: true,
      },
    };
  }

  return null;
}

function resolveOutputSubdir(runDir, preferredName, prefix) {
  const preferredPath = path.join(runDir, 'output', preferredName);
  if (fs.existsSync(preferredPath)) return preferredPath;

  const outputDir = path.join(runDir, 'output');
  if (!fs.existsSync(outputDir)) return null;

  const matches = fs.readdirSync(outputDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix))
    .map(entry => path.join(outputDir, entry.name))
    .sort((a, b) => {
      try {
        return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs;
      } catch {
        return 0;
      }
    });

  return matches[0] || null;
}

function latestSvgPerStrip(runDir, safeName) {
  const solsDir = resolveOutputSubdir(runDir, `sols_${safeName}`, 'sols_');
  return collectStripSvgsFromDir(solsDir, { isPreview: true });
}

function collectSparrowArtifacts(runDir, safeName) {
  const outputDir = path.join(runDir, 'output');
  const finalDir = resolveOutputSubdir(runDir, `final_${safeName}`, 'final_');
  if (finalDir) {
    const summaryPath = path.join(finalDir, 'summary.json');
    const summary = readJsonIfExists(summaryPath);

    if (summary?.strips?.length) {
      return {
        summaryPath,
        summary: {
          ...summary,
          strips: summary.strips.map(strip => {
            const svgPath = path.resolve(runDir, strip.svg_path);
            const jsonPath = path.resolve(runDir, strip.json_path);
            return {
              ...strip,
              svg_path: svgPath,
              json_path: jsonPath,
              svg: fs.existsSync(svgPath) ? fs.readFileSync(svgPath, 'utf-8') : '',
              is_preview: false,
            };
          })
            // Fixed-size sheets are interchangeable, but the engine may leave
            // the nearly empty one first. Show and export the fullest first.
            .sort((a, b) => (summary.max_strip_length ? (b.strip_width || 0) - (a.strip_width || 0) : 0)),
        },
      };
    }

    const strips = collectStripSvgsFromDir(finalDir, { isPreview: false });
    if (strips.length) {
      return {
        summaryPath,
        summary: {
          name: safeName,
          strip_count: strips.length,
          strips,
          is_preview: false,
        },
      };
    }
  }

  const continuousFinal = collectContinuousFinalArtifacts(outputDir, safeName);
  if (continuousFinal) return continuousFinal;

  const strips = latestSvgPerStrip(runDir, safeName);
  return {
    summaryPath: null,
    summary: strips.length ? {
      name: safeName,
      strip_count: strips.length,
      strips,
      is_preview: true,
    } : null,
  };
}

function markArtifactsAsPreview(artifacts) {
  if (!artifacts?.summary) return artifacts;
  return {
    ...artifacts,
    summary: {
      ...artifacts.summary,
      is_preview: true,
      strips: Array.isArray(artifacts.summary.strips)
        ? artifacts.summary.strips.map(strip => ({ ...strip, is_preview: true }))
        : [],
    },
  };
}

function attachRunSheetMetadata(artifacts, runDir, safeName) {
  if (!artifacts?.summary) return artifacts;

  const input = readJsonIfExists(path.join(runDir, `${safeName}.json`));
  const sheet = Array.isArray(input?.sheets) ? input.sheets[0] : null;
  const sheetMargin = Math.max(0, Number(input?.settings?.sheetMargin) || 0);
  const sheetWidth = Number(sheet?.width);
  const sheetHeight = Number(sheet?.height ?? input?.strip_height);
  const sheetWidthMode = String(sheet?.width_mode || 'fixed');
  const metadata = {
    sheet_width_mode: sheetWidthMode,
    sheet_width: Number.isFinite(sheetWidth) && sheetWidth > 0 ? sheetWidth : null,
    strip_height: Number.isFinite(sheetHeight) && sheetHeight > 0 ? sheetHeight : null,
    sheet_margin: sheetMargin,
  };

  return {
    ...artifacts,
    summary: {
      ...metadata,
      ...artifacts.summary,
      strips: Array.isArray(artifacts.summary.strips)
        ? artifacts.summary.strips.map(strip => ({ ...metadata, ...strip }))
        : [],
    },
  };
}

function collectRunningSparrowArtifacts(runDir, safeName) {
  try {
    const liveArtifacts = collectLiveArtifacts(runDir, safeName);
    if (liveArtifacts?.summary?.strips?.length) return liveArtifacts;
  } catch {
    // Ignore transient live-preview read failures while Sparrow is still writing files.
  }

  try {
    // Barrier-mode builds on some platforms emit only intermediate strip SVGs
    // under output/sols_* while the run is active, even though the final_*
    // directory already exists. Probe those first so the UI can stream
    // per-strip progress instead of waiting for the completed summary.
    const strips = latestSvgPerStrip(runDir, safeName);
    if (strips.length) {
      return {
        summaryPath: null,
        summary: {
          name: safeName,
          strip_count: strips.length,
          strips,
          is_preview: true,
        },
      };
    }
  } catch {
    // Ignore transient intermediate-preview read failures while Sparrow is
    // still writing files.
  }

  try {
    const artifacts = collectSparrowArtifacts(runDir, safeName);
    if (artifacts?.summary?.strips?.length) {
      return markArtifactsAsPreview(artifacts);
    }
  } catch {
    // Ignore transient parse/read failures while Sparrow is still writing files.
  }

  return {
    summaryPath: null,
    summary: null,
  };
}

// Runs the same job once per argument list, all at once, as one process-like
// object: output comes from the first attempt, kill() reaches every attempt,
// and 'close' fires after the last one exits with the code of the attempt
// pickWinner(codes) returns.
function spawnAttempts(command, argsList, cwds, pickWinner) {
  const group = new EventEmitter();
  // Only the first attempt's output is read; the others' would fill their
  // pipes and stall them. Each engine also writes output/log.txt.
  const children = argsList.map((args, i) => spawn(command, args, { cwd: cwds[i], stdio: i ? 'ignore' : 'pipe' }));
  const [primary] = children;
  Object.assign(group, { pid: primary.pid, stdout: primary.stdout, stderr: primary.stderr });
  group.kill = signal => children.map(child => {
    try { return child.kill(signal); } catch { return false; }
  }).some(Boolean);
  primary.on('error', error => group.emit('error', error));
  const codes = [];
  let open = children.length;
  children.forEach((child, i) => {
    child.on('error', () => {});
    child.on('close', (code, signal) => {
      codes[i] = code;
      if (--open) return;
      const winner = pickWinner(codes);
      group.emit('close', codes[winner], winner ? null : signal);
    });
  });
  return group;
}

function terminateSparrowRun(runId, {
  markStopped = true,
  graceful = true,
  forceAfterMs = 60000,
} = {}) {
  const child = activeSparrowProcesses.get(runId);
  if (!child) return false;

  const run = sparrowRuns.get(runId);
  if (run && markStopped && run.status === 'running') {
    run.status = 'stopping';
    run.stopRequested = true;
  }

  let stopRequested = false;
  if (graceful && run?.stopFilePath) {
    try {
      // Persist Stop across native startup on every supported platform. A
      // one-shot signal can arrive before the helper installs its handler.
      fs.writeFileSync(run.stopFilePath, 'stop\n', 'utf-8');
      stopRequested = true;
    } catch {
      // Fall back to process termination if the marker cannot be written.
    }
  }

  try {
    if (!stopRequested) {
      const signal = graceful && process.platform !== 'win32' ? 'SIGINT' : 'SIGTERM';
      child.kill(signal);
    }
  } catch {
    try {
      child.kill();
    } catch {
      return false;
    }
  }

  if (Number.isFinite(forceAfterMs) && forceAfterMs > 0) {
    const timer = setTimeout(() => {
      if (activeSparrowProcesses.get(runId) !== child) return;
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore force-kill failures during shutdown.
      }
    }, forceAfterMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  return true;
}

function terminateAllSparrowRuns(options = {}) {
  let stopped = 0;
  [...activeSparrowProcesses.keys()].forEach(runId => {
    if (terminateSparrowRun(runId, options)) stopped += 1;
  });
  return stopped;
}

function registerSparrowIpc() {
  require('./cutouts').registerCutoutIpc(ipcMain, resolveNativeExecutable, app);
  ipcMain.handle('load-placement-editor', async (_event, runId) => {
    try {
      const run = sparrowRuns.get(runId);
      if (!run || !['completed', 'stopped'].includes(run.status)) throw new Error('Wait for nesting to finish.');
      const artifacts = attachRunSheetMetadata(collectSparrowArtifacts(run.runDir, run.safeName), run.runDir, run.safeName);
      const strips = artifacts.summary?.strips;
      if (!strips?.length || artifacts.summary.is_preview || strips.some(s => s.is_preview)) {
        throw new Error('Final placement data is unavailable.');
      }
      const input = readJsonIfExists(run.inputPath);
      const editor = require('../../shared/placement-editor');
      return {
        success: true,
        items: Object.fromEntries((input?.items || []).map(item => [item.id, item])),
        exportItems: input?.cutout_exports || {},
        strips: strips.map(strip => ({
          json_path: strip.json_path,
          placements: editor.readPlacements(readJsonIfExists(strip.json_path)),
        })),
      };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });
  app.on('before-quit', () => {
    terminateAllSparrowRuns({ markStopped: true, graceful: false, forceAfterMs: 1000 });
  });

  ipcMain.handle('get-native-engine-info', async () => {
    try {
      const baseDir = nativeBaseDir();
      const packingPath = resolveNativeExecutable('packing');

      return {
        success: true,
        platform: process.platform,
        packaged: app.isPackaged,
        baseDir,
        packingPath,
        sparrowPath: packingPath, // Compatibility for existing renderer integrations.
        supportsCutouts: await require('./cutouts').supportsCutouts(packingPath),
        supportsExactFitAssist: fs.existsSync(packingPath)
          && await supportsEngineFlag(packingPath, baseDir, '--exact-fit-assist').catch(() => false),
        exists: {
          packing: fs.existsSync(packingPath),
          sparrow: fs.existsSync(packingPath),
        },
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('run-sparrow', async (event, payload, options = {}) => {
    try {
      const packingPath = resolveNativeExecutable('packing');
      if (!fs.existsSync(packingPath)) {
        return { success: false, error: `Packing executable not found at ${packingPath}` };
      }

      const safeName = String(payload?.name || 'nesting-job')
        .replace(/[^a-z0-9-_]+/gi, '-')
        .replace(/^-+|-+$/g, '') || 'nesting-job';
      const runsRootDir = path.join(app.getPath('temp'), 'nestkit-runs');
      await cleanupTempArtifacts(runsRootDir);
      const runDir = path.join(runsRootDir, `${safeName}-${Date.now()}`);
      fs.mkdirSync(runDir, { recursive: true });
      const stopFilePath = await supportsEngineFlag(packingPath, runDir, '--stop-file')
        ? path.join(runDir, '.stop-requested') : null;

      const args = [];
      if (stopFilePath) {
        args.push('--stop-file', stopFilePath);
      }
      if (Number.isFinite(options.rngSeed)) {
        args.push('--rng-seed', String(options.rngSeed));
      }
      if (Number.isFinite(options.workers) && options.workers >= 1) {
        args.push('--workers', String(Math.trunc(options.workers)));
      }
      if (options.earlyTermination) {
        args.push('--early-termination');
      }
      if (options.favorSharedEdges && options.minItemSeparation === 0) {
        if (!await supportsSharedEdges(packingPath, runDir)) {
          throw new Error('Favor shared edges requires an updated nesting engine. Update the app or turn this setting off.');
        }
        args.push('--favor-shared-edges');
      }
      const exactFitRequested = !!options.exactFitAssist && options.minItemSeparation === 0
        && Number.isFinite(options.maxStripLength) && options.maxStripLength > 0
        && (!options.multiStripMode || options.multiStripMode === 'barriers');
      const exactFitAssist = exactFitRequested
        && await supportsEngineFlag(packingPath, runDir, '--exact-fit-assist');
      if (exactFitRequested && !exactFitAssist) {
        console.warn('[Packing] Allow exact fits is unavailable with this nesting engine; continuing normal nesting.');
      }
      if (exactFitAssist) args.push('--exact-fit-assist');
      if (Number.isFinite(options.maxStripLength) && options.maxStripLength > 0) {
        args.push('--max-strip-length', String(options.maxStripLength));
      }
      if (Number.isFinite(options.stripMargin) && options.stripMargin >= 0) {
        args.push('--strip-margin', String(options.stripMargin));
      }
      if (Number.isFinite(options.minItemSeparation) && options.minItemSeparation >= 0) {
        args.push('--min-item-separation', String(options.minItemSeparation));
      }
      if (Number.isFinite(options.bucketFillWeight) && options.bucketFillWeight >= 0) {
        args.push('--bucket-fill-weight', String(options.bucketFillWeight));
      }
      // Multi-strip strategy: 'barriers' (new mode, single canvas with virtual
      // separators) or 'prebucket' (legacy bucket planner). Only emitted when
      // explicitly set so older sparrow binaries that don't recognize the flag
      // can still be driven from this app.
      if (options.multiStripMode === 'barriers' || options.multiStripMode === 'prebucket') {
        args.push('--multi-strip-mode', options.multiStripMode);
      }
      // Sparrow uses its native Y-up coordinates, while the app presents the
      // normalized Y-down sheet orientation. Swap the vertical preference at
      // the engine boundary so the setting label matches what users see.
      const sparrowAlignment = {
        none: null,
        auto: 'top-left', // Legacy Auto uses the default Bottom Left anchor.
        top: 'bottom',
        'top-left': 'bottom-left',
        'top-right': 'bottom-right',
        bottom: 'top',
        'bottom-left': 'top-left',
        'bottom-right': 'top-right',
      }[options.align];
      if (sparrowAlignment) args.push(`--align-${sparrowAlignment}`);

      const runId = `${safeName}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const search = payload.items?.some(item => item.allow_mirror)
        ? require('../utils/mirror-search').createMirrorSearch(payload, options) : null;
      const rootDir = runDir;
      let attempt = 0;
      function launch(trial) {
        attempt++;
        const runDir = attempt === 1 ? rootDir : path.join(rootDir, 'trial-' + attempt);
        if (attempt > 1) fs.mkdirSync(runDir, { recursive: true });
        const inputPath = path.join(runDir, `${safeName}.json`);
        fs.writeFileSync(inputPath, JSON.stringify(trial?.input ?? payload, null, 2), 'utf-8');
        const trialArgs = ['--input', inputPath, ...args];
        const time = trial?.time ?? options.globalTime;
        if (Number.isFinite(time) && time > 0) trialArgs.push('--global-time', String(time));
        if (isDevMode()) {
          const cargoCommand = buildCargoRunCommand(trialArgs);
          console.info('[Packing][dev] Working directory:', runDir);
          if (cargoCommand) {
            console.info('[Packing][dev] Cargo command:\n' + cargoCommand);
          } else {
            console.info('[Packing][dev] Cargo manifest not found. Set PACKING_CARGO_MANIFEST_PATH to enable cargo command logging.');
          }
          console.info('[Packing][dev] Spawn command:\n' + buildSpawnCommand(packingPath, trialArgs));
        }

        // Extra attempts run the same input with other seeds in sibling
        // folders; the engine is stochastic, so the best of several runs is
        // usually better than one, at no extra wait.
        const attemptDirs = [runDir];
        const attemptArgs = [trialArgs];
        const baseSeed = Number.isFinite(options.rngSeed) ? options.rngSeed : Math.floor(Math.random() * 1e9);
        for (let k = 1; k < Math.max(1, Math.trunc(options.parallelAttempts) || 1); k++) {
          const dir = path.join(runDir, `attempt-${k + 1}`);
          fs.mkdirSync(dir, { recursive: true });
          const attemptInput = path.join(dir, `${safeName}.json`);
          fs.copyFileSync(inputPath, attemptInput);
          const seedless = [];
          for (let i = 0; i < trialArgs.length; i++) {
            if (trialArgs[i] === '--rng-seed') i++;
            else seedless.push(trialArgs[i] === inputPath ? attemptInput : trialArgs[i]);
          }
          attemptDirs.push(dir);
          attemptArgs.push([...seedless, '--rng-seed', String(baseSeed + k)]);
        }
        const pickAttempt = codes => {
          const run = sparrowRuns.get(runId);
          let winner = 0;
          let bestScore = null;
          const demand = ((trial?.input ?? payload).items || []).reduce((n, item) => n + item.demand, 0);
          const { scoreLayout, better } = require('../utils/mirror-search');
          if (attemptDirs.length > 1) codes.forEach((code, k) => {
            if (code !== 0 && !run?.stopRequested) return;
            let score = null;
            try {
              score = scoreLayout(collectSparrowArtifacts(attemptDirs[k], safeName).summary, demand, options.favorSharedEdges);
            } catch {
              // An attempt without a readable final layout can't win.
            }
            if (score && better(score, bestScore)) {
              winner = k;
              bestScore = score;
            }
          });
          if (run && winner) {
            run.runDir = attemptDirs[winner];
            run.inputPath = path.join(attemptDirs[winner], `${safeName}.json`);
          }
          return winner;
        };

        const diagnosticId = Math.random().toString(36).slice(2, 10);
        const child = spawnAttempts(packingPath, attemptArgs, attemptDirs, pickAttempt);
        sparrowRuns.set(runId, {
          id: runId,
          safeName,
          runDir,
          inputPath,
          mirrorSources: trial?.mirrorSources,
          stopFilePath,
          stdout: '',
          stderr: '',
          status: 'running',
          stopRequested: false,
          exitCode: null,
          error: null,
          diagnosticId,
          startedAt: Date.now(),
        });
        activeSparrowProcesses.set(runId, child);
        logDiagnostic('nesting-helper-started', {
          diagnosticId,
          pid: child.pid,
          options: {
            globalTime: time,
            workers: options.workers,
            parallelAttempts: attemptDirs.length,
            earlyTermination: Boolean(options.earlyTermination),
            favorSharedEdges: !!options.favorSharedEdges && options.minItemSeparation === 0,
            exactFitAssist,
            maxStripLength: options.maxStripLength,
            stripMargin: options.stripMargin,
            minItemSeparation: options.minItemSeparation,
            multiStripMode: options.multiStripMode,
            align: options.align,
          },
        });

        child.stdout.on('data', chunk => {
          const run = sparrowRuns.get(runId);
          if (!run) return;
          const text = chunk.toString();
          run.stdout += text;
          // Big jobs spend a while setting up (choosing the sheet count, laying
          // out a first placement) before the solver starts optimizing; the app
          // shows "Preparing…" until then. Searches only the new text plus a
          // marker's length before it, in case the line was split across chunks.
          if (!run.optimizing) {
            const from = Math.max(0, run.stdout.length - text.length - OPTIMIZING_MARKER.length);
            run.optimizing = run.stdout.indexOf(OPTIMIZING_MARKER, from) !== -1;
          }
        });
        child.stderr.on('data', chunk => {
          const run = sparrowRuns.get(runId);
          if (run) run.stderr += chunk.toString();
        });

        child.on('error', error => {
          const run = sparrowRuns.get(runId);
          if (run) {
            if (!search) run.status = 'error';
            run.error = error.message;
            logDiagnostic('nesting-helper-spawn-error', {
              diagnosticId: run.diagnosticId,
              durationMs: Date.now() - run.startedAt,
              error,
            });
          }
          activeSparrowProcesses.delete(runId);
        });

        child.on('close', (code, signal) => {
          const run = sparrowRuns.get(runId);
          if (run) {
            run.exitCode = code;
            run.status = run.stopRequested
              ? 'stopped'
              : (code === 0 ? 'completed' : 'error');
            if (code !== 0 && !run.error && run.status !== 'stopped') {
              run.error = `Packing exited with code ${code}`;
            }
            logDiagnostic('nesting-helper-finished', {
              diagnosticId: run.diagnosticId,
              durationMs: Date.now() - run.startedAt,
              status: run.status,
              exitCode: code,
              signal,
              stopRequested: run.stopRequested,
              stderrTail: code === 0 ? '' : stderrTail(run.stderr),
            });
          }
          activeSparrowProcesses.delete(runId);
          if (search && run) {
            try {
              if (code === 0 || run.stopRequested) {
                search.consider(collectSparrowArtifacts(run.runDir, safeName).summary, run);
              }
              const next = !run.stopRequested && !run.error && search.next();
              if (next) {
                launch(next);
                return;
              }
            } catch (error) {
              run.error = error.message;
            }
            const winner = search.winner();
            if (winner) {
              Object.assign(run, winner, { status: run.stopRequested ? 'stopped' : 'completed', error: null, exitCode: 0 });
            } else if (!run.stopRequested) {
              run.status = 'error';
              run.error ||= 'No complete layout was produced for the requested quantities.';
            }
          }
        });
      }
      launch(search?.next());

      return {
        success: true,
        runId,
        runDir,
        inputPath: sparrowRuns.get(runId).inputPath,
        stdout: '',
        stderr: '',
      };
    } catch (err) {
      logDiagnostic('nesting-helper-run-setup-failed', { error: err });
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('stop-sparrow', async (event, runId = null) => {
    try {
      if (runId) {
        const run = sparrowRuns.get(runId);
        if (run) {
          logDiagnostic('nesting-helper-stop-requested', {
            diagnosticId: run.diagnosticId,
            durationMs: Date.now() - run.startedAt,
          });
        }
        return {
          success: true,
          stopped: terminateSparrowRun(runId, {
            markStopped: true,
            graceful: true,
            forceAfterMs: 60000,
          }),
        };
      }
      return {
        success: true,
        stopped: terminateAllSparrowRuns({
          markStopped: true,
          graceful: true,
          forceAfterMs: 60000,
        }) > 0,
      };
    } catch (err) {
      logDiagnostic('nesting-helper-stop-failed', { error: err });
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('poll-sparrow', async (event, runId) => {
    const run = sparrowRuns.get(runId);
    if (!run) {
      return { success: false, error: 'Run not found' };
    }

    const status = run.status;
    const rawArtifacts = status === 'running' || status === 'stopping'
      ? collectRunningSparrowArtifacts(run.runDir, run.safeName)
      : collectSparrowArtifacts(run.runDir, run.safeName);
    const artifacts = attachRunSheetMetadata(rawArtifacts, run.runDir, run.safeName);
    const error = status === 'error'
      ? (run.stderr.trim() || run.stdout.trim() || run.error || 'Packing failed')
      : null;

    return {
      success: true,
      runId,
      status,
      runDir: run.runDir,
      inputPath: run.inputPath,
      mirrorSources: run.mirrorSources,
      stdout: run.stdout,
      stderr: run.stderr,
      optimizing: !!run.optimizing,
      exitCode: run.exitCode,
      summaryPath: artifacts.summaryPath,
      summary: artifacts.summary,
      error,
    };
  });
}

module.exports = {
  registerSparrowIpc,
};
