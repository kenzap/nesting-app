  'use strict';

  (function defineNestingService(globalScope) {
    function createNestingService({
      state,
      dom,
      getCurrentNestingSettings,
      exportPlacementJSON,
      setStatus,
      setNestStatsTone,
      showNestResult,
      renderTabs,
      syncExportButton,
      partsHistory = null,
      setPartFitWarnings = null,
      // Sheets on hand (views/sheet-stock.js), filled before the automatic sheet.
      sheetStock = null,
      // The width of the cut for the sheets of this job (shared/kerf.js).
      getKerf = () => null,
    }) {
      const t = globalScope.NestI18n.t;
      const {
        MULTI_SHEET_STRATEGY_OPTIONS = {
          'auto': { multiStripMode: 'barriers', bucketFillWeight: null },
          'by-height': { multiStripMode: 'prebucket', bucketFillWeight: 1.0 },
          'by-length': { multiStripMode: 'prebucket', bucketFillWeight: 0.0 },
          'by-height-or-length': { multiStripMode: 'prebucket', bucketFillWeight: null },
        },
      } = globalScope.NestSettings || {};
      const { findUnfitPlacementItems } = globalScope.NestHelpers || {};
      let nestInterval = null;
      let sparrowRunAborted = false;
      let activeSparrowRunId = null;
      let originalExports = null;
      let displayedTrial = null;
      let completedFinalizationPolls = 0;
      // Whether this run's "now optimizing" signal has been sent (run-countdown.js).
      let optimizingAnnounced = false;
      // This run's sheets on hand, shown before the engine's sheets.
      let stockStrips = [];
      // Those sheets as a result of their own, should Stop end the run after them.
      let stockPlan = null;
      const MAX_COMPLETED_FINALIZATION_POLLS = 8;
      const STOP_FINALIZATION_POLL_MS = 250;
      const MAX_STOP_FINALIZATION_POLLS = 300;

    const SOLVER_ERROR_RULES = [
      {
        pattern: /barrier-mode k-discovery did not converge|tried up to k\s*=\s*\d+ sheets,? items still don'?t fit/i,
        messageKey: 'nesting.cannotFit',
      },
      {
        pattern: /strip[-\s]?width is running away.*does not seem to fit|item \d+ has minimum bbox dimension .*cannot fit in any sheet/is,
        messageKey: 'nesting.partLarger',
      },
      {
        pattern: /requires strip length .* exceeding the configured maximum/i,
        messageKey: 'nesting.exceedsMaxLength',
      },
      {
        pattern: /sheet margin must be less than half the sheet length/i,
        messageKey: 'nesting.marginTooLarge',
      },
      {
        pattern: /strip margin .* leaves no usable strip height/i,
        messageKey: 'nesting.noUsableArea',
      },
      {
        pattern: /could not construct (?:any strip candidate|a valid strip bucket) under the configured constraints/i,
        messageKey: 'nesting.constraintsFailed',
      },
      {
        pattern: /no (?:items|parts).*placed|zero sheets|no sheets|cannot exact-fit an empty/i,
        messageKey: 'nesting.nothingPlaced',
      },
      {
        pattern: /invalid (?:polygon|geometry)|self[-\s]?intersect|non[-\s]?finite coordinate/i,
        messageKey: 'nesting.invalidGeometry',
      },
      {
        pattern: /executable not found|enoent/i,
        messageKey: 'nesting.engineMissing',
      },
      {
        pattern: /eacces|permission denied/i,
        messageKey: 'nesting.accessDenied',
      },
    ];

    function errorChunkText(chunk) {
      if (!chunk) return '';
      if (typeof chunk === 'string') return chunk;
      if (chunk instanceof Error) {
        return [chunk.message, chunk.sparrowDetails, chunk.cause]
          .map(errorChunkText)
          .filter(Boolean)
          .join('\n');
      }
      if (typeof chunk === 'object') {
        return [chunk.message, chunk.error, chunk.stderr, chunk.stdout, chunk.details]
          .map(errorChunkText)
          .filter(Boolean)
          .join('\n');
      }
      return String(chunk);
    }

    function cleanErrorText(raw) {
      return String(raw || '')
        .replace(/\u001b\[[0-9;]*m/g, '')
        .replace(/\r/g, '')
        .trim();
    }

    // Translates raw solver/Rust errors into plain-language sentences. Unknown
    // messages remain available as technical details and use their cleanest
    // meaningful line as the visible summary.
    function translateSparrowError(raw) {
      const text = cleanErrorText(raw);
      if (!text) return t('nesting.failed');
      const matchedRule = SOLVER_ERROR_RULES.find(rule => rule.pattern.test(text));
      return matchedRule ? t(matchedRule.messageKey) : text;
    }

    // Parses raw stdout/stderr into a clean one-line message. Known failures
    // win first, followed by Rust panic reasons and the last meaningful line.
    function extractSparrowErrorMessage(...chunks) {
      const text = cleanErrorText(chunks.map(errorChunkText).filter(Boolean).join('\n'));
      if (!text) return t('nesting.failed');

      const knownFailure = SOLVER_ERROR_RULES.find(rule => rule.pattern.test(text));
      if (knownFailure) return t(knownFailure.messageKey);

      const lines = [...new Set(text.split(/\n/)
        .map(line => line.trim().replace(/^(?:uncaught\s+)?error:\s*/i, ''))
        .filter(Boolean))];

      // Rust panic: the reason is on the line immediately after
      // "thread '…' panicked at path/to/file.rs:N:N:".
      const panicIdx = lines.findIndex(line => /^thread\s+'[^']*'.*panicked at/i.test(line));
      if (panicIdx >= 0 && panicIdx + 1 < lines.length) {
        return translateSparrowError(lines[panicIdx + 1]);
      }

      const explicitError = [...lines].reverse().find(line => /^(?:fatal|failed|failure):/i.test(line));
      if (explicitError) return translateSparrowError(explicitError.replace(/^[^:]+:\s*/i, '').trim());

      const stripLength = [...lines].reverse().find(line => /requires strip length .* exceeding the configured maximum/i.test(line));
      if (stripLength) return translateSparrowError(stripLength);

      // Skip both info and warn tag lines — neither is an error signal on its own.
      const lastMeaningful = [...lines].reverse().find(line => (
        !/^\[(info|warn|debug|trace)\]/i.test(line)
        && !/^at\s+\S+/i.test(line)
      ));
      const summary = translateSparrowError(
        lastMeaningful || lines[lines.length - 1] || t('nesting.failed'),
      );
      return summary.length > 220 ? `${summary.slice(0, 217)}…` : summary;
    }

    function normalizeRunError(...chunks) {
      const detailLines = [...new Set(
        cleanErrorText(chunks.map(errorChunkText).filter(Boolean).join('\n'))
          .split(/\n/)
          .map(line => line.trim())
          .filter(Boolean),
      )];
      const message = extractSparrowErrorMessage(detailLines.join('\n'));
      if (detailLines.length > 1 && detailLines[0] === message) detailLines.shift();
      return {
        message,
        details: detailLines.join('\n'),
      };
    }

    function formatFitDimension(value) {
      if (!Number.isFinite(Number(value))) return t('nesting.unlimited');
      return globalScope.NestUnits.formatLength(Number(value), {
        system: getCurrentNestingSettings()?.measurementSystem,
        metricPrecision: 1,
        imperialPrecision: 3,
        includeUnit: false,
      });
    }

    function exportMetadataForItem(itemId) {
      return state.lastPlacementExportItems?.[itemId]
        || state.lastPlacementExportItems?.[String(itemId)]
        || null;
    }

    function sourceFileIdForMetadata(metadata) {
      if (metadata?.source_file_id && state.files.some(file => file.id === metadata.source_file_id)) {
        return metadata.source_file_id;
      }
      const source = String(metadata?.source_file || '');
      const sourceName = String(metadata?.source_name || '');
      return state.files.find(file => (
        (source && (file.path === source || file.name === source))
        || (sourceName && file.name === sourceName)
      ))?.id || null;
    }

    function warningsForUnfitItems(unfitItems, { usableWidth, usableHeight }) {
      const unit = globalScope.NestUnits.unitLabel(
        globalScope.NestUnits.resolveMeasurementSystem(getCurrentNestingSettings()?.measurementSystem)
      );
      return (unfitItems || []).map(item => {
        const metadata = exportMetadataForItem(item.id);
        const fileId = sourceFileIdForMetadata(metadata);
        if (!fileId) return null;
        const required = `${formatFitDimension(item.width)} × ${formatFitDimension(item.height)} ${unit}`;
        const available = Number.isFinite(usableWidth)
          ? `${formatFitDimension(usableWidth)} × ${formatFitDimension(usableHeight)} ${unit}`
          : t('nesting.usableHeight', { height: formatFitDimension(usableHeight), unit });
        return {
          fileId,
          itemId: item.id,
          shapeId: metadata?.source_shape_id || null,
          message: t('nesting.fitDetail', { required, available }),
        };
      }).filter(Boolean);
    }

    // Some engine failures identify the exact input item even when the local
    // dimensional preflight could not reproduce the engine-side constraint.
    function warningsFromSolverError(...chunks) {
      const text = cleanErrorText(chunks.map(errorChunkText).filter(Boolean).join('\n'));
      const itemIds = new Set();
      const itemPattern = /\bitem\s+(?:id\s*)?[#:]?\s*(\d+)\b[^\n]*(?:cannot fit|does not (?:seem to )?fit|doesn't fit|too large|larger than)/gi;
      let match;
      while ((match = itemPattern.exec(text))) itemIds.add(Number(match[1]));

      return [...itemIds].map(itemId => {
        const metadata = exportMetadataForItem(itemId);
        const fileId = sourceFileIdForMetadata(metadata);
        if (!fileId) return null;
        return {
          fileId,
          itemId,
          shapeId: metadata?.source_shape_id || null,
          message: t('nesting.engineFitWarning'),
        };
      }).filter(Boolean);
    }

    // Sets the status chip to error, tints the status bar red, and writes the error
    // message with a tooltip containing the full solver details for debugging.
    function showRunError(message, details = '') {
      setStatus('error');
      discardStockPreview();
      setNestStatsTone('error');
      const summary = message || t('nesting.failed');
      dom.nestStats.textContent = summary;
      dom.nestStats.title = details || summary;
    }

    function presentRunError(stage, ...chunks) {
      const failure = normalizeRunError(...chunks);
      const reportedWarnings = warningsFromSolverError(...chunks);
      if (reportedWarnings.length) {
        setPartFitWarnings?.(reportedWarnings);
        const warningMessage = reportedWarnings.length === 1 ? t('nesting.affectedOne') : t('nesting.affectedMany');
        failure.message = `${failure.message} ${warningMessage}`;
      }
      console.error(`[Nesting] ${failure.message}`);
      if (failure.details && failure.details !== failure.message) {
        console.groupCollapsed(`[Nesting details] ${stage}`);
        console.debug(failure.details);
        console.groupEnd();
      }
      showRunError(failure.message, failure.details);
    }

    // Shows a gentle preflight hint when Run is pressed before the user has
    // added the required DXF parts and/or sheets.
    function showStartRequirementsWarning(message) {
      setStatus('idle');
      setNestStatsTone('warning');
      dom.nestStats.textContent = message;
      dom.nestStats.title = '';
    }

    function stripSvgBasename(strip) {
      return String(strip?.svg_path || '').split(/[\\/]/).pop() || '';
    }

    function stripJsonBasename(strip) {
      return String(strip?.json_path || '').split(/[\\/]/).pop() || '';
    }

    function isCanonicalFinalSummary(summary) {
      if (!summary?.strips?.length || summary.is_preview) return false;
      return summary.strips.every(strip => {
        if (strip?.is_preview) return false;

        const svgName = stripSvgBasename(strip);
        const jsonName = stripJsonBasename(strip);
        const isMultiSheetFinal = /^strip_\d+\.svg$/i.test(svgName)
          && /^strip_\d+\.json$/i.test(jsonName);
        const isUnlimitedFinal = summary.strips.length === 1
          && /^final_.+\.svg$/i.test(svgName)
          && /^final_.+\.json$/i.test(jsonName);
        return isMultiSheetFinal || isUnlimitedFinal;
      });
    }

    // Called every 500ms while the solver is running to fetch the latest result.
    // Updates state and re-renders the canvas whenever new strips arrive, and cleans up
    // the interval on completion, error, or stop.
    async function pollSparrowRun(runId) {
      if (!window.electronAPI?.pollSparrow) return;

      const result = await window.electronAPI.pollSparrow(runId);
      if (activeSparrowRunId !== runId) return result;
      if (!result?.success) {
        const failure = normalizeRunError(result?.error || t('nesting.checkingFailed'));
        const err = new Error(failure.message);
        err.sparrowDetails = failure.details;
        throw err;
      }
      // The engine has finished setting up and is optimizing (or, with an
      // engine that doesn't log that, has drawn its first preview): the status
      // chip switches from "Preparing…" to counting down.
      if (!optimizingAnnounced && (result.optimizing || result.summary?.strips?.length)) {
        optimizingAnnounced = true;
        globalScope.dispatchEvent(new CustomEvent('nest-run-optimizing'));
      }
      if (sparrowRunAborted && ['running', 'stopping'].includes(result.status)) return result;

      if (result.status !== 'completed') {
        completedFinalizationPolls = 0;
      }

      // Between "solver reports done" and "canonical strip files exist on
      // disk", one or more polls can return a transitional summary where a
      // strip's SVG has parts already translated into outer-sheet coords
      // while the metadata still reads like a preview — applying our margin
      // shift on top double-translates every part into the top-right corner
      // for that frame. Skip rendering (and mutating state) until the
      // summary settles into its canonical shape; the last good preview
      // frame stays on screen in the meantime.
      const isFinalizationLimbo = result.status === 'completed'
        && !isCanonicalFinalSummary(result.summary);

      if (result.summary?.strips?.length && !isFinalizationLimbo) {
        // A trial can reuse the same item IDs for different sides. Always
        // reflect the untouched source, never the previous preview's data.
        if (result.mirrorSources && displayedTrial !== result.inputPath) {
          state.lastPlacementExportItems = globalScope.NestPartMirroring
            .exportsForLayout(originalExports, result.mirrorSources);
          displayedTrial = result.inputPath;
        }
        const previousCount = state.nestResult?.strips?.length || 0;
        const previousIndex = state.activeStripIndex || 0;
        const summary = stockStrips.length
          ? { ...result.summary, strips: [...stockStrips, ...result.summary.strips] } : result.summary;
        state.nestResult = globalScope.NestCutoutPackages?.decorateSummary(summary, state.lastPlacementExportItems)
          || summary;
        if (result.inputPath) state.nestInputPath = result.inputPath;

        if (previousCount === 0) {
          // First time strips become available this run. Default to sheet 1
          // so the user lands on the natural starting point. (Barrier mode
          // loads every sheet on the first poll, so without this guard the
          // newest-strip auto-follow below would jump straight to the last
          // tab.)
          state.activeStripIndex = 0;
        } else if (state.nestResult.strips.length > previousCount) {
          // Pre-bucket mode: Sparrow finishes one sheet at a time. Follow
          // the newest one so the user sees the sheet currently being
          // populated instead of staying pinned to an older tab.
          state.activeStripIndex = state.nestResult.strips.length - 1;
        } else if (!state.nestResult.strips[previousIndex]) {
          state.activeStripIndex = 0;
        }
        syncExportButton();
        renderTabs();
        showNestResult(state.activeStripIndex || 0);
      } else if (result.status === 'running') {
        setNestStatsTone('');
        dom.nestStats.textContent = t('nesting.waitingPreview');
      }

      if (result.status === 'completed') {
        const finalSummaryReady = isCanonicalFinalSummary(result.summary);
        if (!finalSummaryReady && completedFinalizationPolls < MAX_COMPLETED_FINALIZATION_POLLS) {
          completedFinalizationPolls += 1;
          setStatus('running');
          setNestStatsTone('');
          dom.nestStats.title = '';
          return;
        }

        completedFinalizationPolls = 0;
        clearInterval(nestInterval);
        nestInterval = null;
        activeSparrowRunId = null;
        setStatus('done');
        setNestStatsTone('');
        dom.nestStats.title = dom.nestStats.textContent;
        dom.startBtn.classList.remove('running');
        dom.startBtn.disabled = false;
        dom.stopBtn.disabled = true;
        dom.stopBtn.classList.remove('active');
        return result;
      }

      if (result.status === 'error') {
        clearInterval(nestInterval);
        nestInterval = null;
        activeSparrowRunId = null;
        const failure = normalizeRunError(result.error, result.stderr, result.stdout);
        const err = new Error(failure.message);
        err.sparrowDetails = failure.details;
        throw err;
      }

      if (result.status === 'stopped') {
        const finalSummaryReady = isCanonicalFinalSummary(result.summary);
        clearInterval(nestInterval);
        nestInterval = null;
        activeSparrowRunId = null;
        if (!finalSummaryReady && stockPlan) {
          finishStockPlan(stockPlan.filled, stockPlan.notPlaced);
          return result;
        }
        setStatus(finalSummaryReady ? 'done' : 'idle');
        if (!finalSummaryReady) discardStockPreview();
        setNestStatsTone(finalSummaryReady ? '' : 'warning');
        if (!finalSummaryReady) dom.nestStats.textContent = t('nesting.stoppedEarly');
        dom.nestStats.title = finalSummaryReady
          ? `${t('nesting.stoppedReady')}\n${dom.nestStats.textContent}` : '';
        dom.startBtn.classList.remove('running');
        dom.startBtn.disabled = false;
        dom.stopBtn.disabled = true;
        dom.stopBtn.classList.remove('active');
        syncExportButton();
        return result;
      }

      return result;
    }

    function showStockPreview(strip, source) {
      const strips = state.nestResult?.strips.slice() || [];
      if (!strips.length) {
        // Stock uses offset IDs even in previews. Keep the source IDs too
        // until we know which parts need renumbering for the automatic sheet.
        state.lastPlacementExportItems = { ...originalExports };
        for (const item of source) {
          state.lastPlacementExportItems[source.length + item.id] = originalExports?.[item.id];
        }
      }
      if (strip.strips) {
        // A global barrier trial may move items between sheets or retire a tab.
        state.nestResult = globalScope.NestCutoutPackages?.decorateSummary(strip, state.lastPlacementExportItems) || strip;
        state.activeStripIndex = Math.min(state.activeStripIndex, strip.strips.length - 1);
      } else {
        if (strip.index === strips.length && state.activeStripIndex >= strips.length - 1) {
          state.activeStripIndex = strip.index;
        }
        const summary = { is_preview: true, strips: [strip] };
        const decorated = globalScope.NestCutoutPackages?.decorateSummary(summary, state.lastPlacementExportItems);
        strips[strip.index] = decorated?.strips[0] || strip;
        state.nestResult = { is_preview: true, strips };
      }
      renderTabs();
      showNestResult(state.activeStripIndex);
    }

    function discardStockPreview() {
      const first = state.nestResult?.strips?.[0];
      if (!first?.is_preview || !(first.stock_id || first.stock_kind)) return;
      state.nestResult = null;
      state.lastPlacementExportItems = originalExports;
      state.activeStripIndex = 0;
      renderTabs();
      showNestResult(0);
      syncExportButton();
    }

    // Stock and combined barrier plans need no separate automatic run.
    function finishStockPlan(filled, notPlaced) {
      activeSparrowRunId = null;
      state.nestInputPath = filled.inputPath;
      state.nestRunId = null;
      state.nestResult = globalScope.NestCutoutPackages?.decorateSummary({ strips: stockStrips }, state.lastPlacementExportItems)
        || { strips: stockStrips };
      state.activeStripIndex = 0;
      setStatus('done');
      dom.startBtn.classList.remove('running');
      dom.startBtn.disabled = false;
      dom.stopBtn.disabled = true;
      dom.stopBtn.classList.remove('active');
      syncExportButton();
      renderTabs();
      setNestStatsTone('');
      showNestResult(0);
      if (notPlaced > 0) {
        setNestStatsTone('warning');
        dom.nestStats.textContent = sparrowRunAborted ? t('nesting.stoppedPartial', { value: notPlaced })
          : t('stock.notPlaced', { count: notPlaced });
        dom.nestStats.title = '';
      } else if (sparrowRunAborted) {
        dom.nestStats.title = `${t('nesting.stoppedReady')}\n${dom.nestStats.textContent}`;
      }
    }

    function finishStartupCancellation() {
      if (stockPlan) { finishStockPlan(stockPlan.filled, stockPlan.notPlaced); return; }
      activeSparrowRunId = null;
      setStatus('idle');
      discardStockPreview();
      setNestStatsTone('warning');
      dom.nestStats.textContent = t('nesting.stoppedEarly');
      dom.nestStats.title = '';
      dom.startBtn.classList.remove('running');
      dom.startBtn.disabled = false;
      dom.stopBtn.disabled = true;
      dom.stopBtn.classList.remove('active');
      syncExportButton();
    }

    // Polls every 500ms, waiting for each answer before scheduling the next so
    // slow polls (large sheets) never pile up. clearInterval(nestInterval) or a
    // new beginPolling() ends the chain.
    function beginPolling(runId) {
      if (nestInterval) clearInterval(nestInterval);
      let timer = null;
      const tick = async () => {
        if (activeSparrowRunId === runId && !sparrowRunAborted) {
          try {
            await pollSparrowRun(runId);
          } catch (pollError) {
            if (sparrowRunAborted) return;
            clearInterval(nestInterval);
            nestInterval = null;
            activeSparrowRunId = null;
            presentRunError('Live preview', pollError);
            dom.startBtn.classList.remove('running');
            dom.startBtn.disabled = false;
            dom.stopBtn.disabled = true;
            dom.stopBtn.classList.remove('active');
            return;
          }
        }
        if (nestInterval === timer) timer = nestInterval = window.setTimeout(tick, 500);
      };
      timer = nestInterval = window.setTimeout(tick, 500);
    }

    async function stopActiveRun(runId) {
      try {
        if (!window.electronAPI?.stopSparrow) throw new Error(t('nesting.stopUnavailable'));
        const stopResult = await window.electronAPI.stopSparrow(runId);
        if (!stopResult?.success) throw new Error(stopResult?.error || t('nesting.stopFailed'));
        for (let attempt = 0; attempt < MAX_STOP_FINALIZATION_POLLS; attempt += 1) {
          await new Promise(resolve => window.setTimeout(resolve, STOP_FINALIZATION_POLL_MS));
          const result = await pollSparrowRun(runId);
          if (result?.status === 'stopped' || result?.status === 'completed') return;
        }
        throw new Error(t('nesting.stopFinalizationFailed'));
      } catch (err) {
        // Keep ownership of the still-running helper and allow Stop to retry.
        presentRunError('Stop', err);
        sparrowRunAborted = false;
        if (activeSparrowRunId === runId) {
          setStatus('running');
          dom.startBtn.disabled = true;
          dom.stopBtn.disabled = false;
          beginPolling(runId);
        } else {
          dom.startBtn.classList.remove('running');
          dom.startBtn.disabled = false;
          dom.stopBtn.disabled = true;
          dom.stopBtn.classList.remove('active');
        }
      }
    }

    // Wires the Start and Stop buttons.
    // Start: exports the placement JSON, launches Sparrow via IPC, and begins a 500ms
    // polling interval. Stop: sets the abort flag, calls stopSparrow, and resets the UI.
    function bind() {
      // Start button — exports placement JSON, runs Sparrow, and starts polling for results.
      dom.startBtn.addEventListener('click', async () => {
        if (state.status === 'running') return;

        const hasFiles = state.files.length > 0;
        const hasSheets = state.sheets.length > 0 || !!sheetStock?.sheetsInUse().length;
        if (!hasFiles && !hasSheets) {
          showStartRequirementsWarning(t('nesting.addPartsAndSheet'));
          return;
        }
        if (!hasFiles) {
          showStartRequirementsWarning(t('nesting.addParts'));
          return;
        }
        if (!hasSheets) {
          showStartRequirementsWarning(t('nesting.addSheet'));
          return;
        }

        // Snapshot the parts list into the run-history stack before starting.
        // No-op if the list hasn't changed since the previous run, so back-to-back
        // runs on the same configuration don't add duplicate entries.
        partsHistory?.recordRunStart();
        // What this run nests, so the canvas can flag the layout as out of
        // date once the parts list changes (stale-result-banner.js).
        state.nestPartsSignature = globalScope.NestHelpers.partsSignature(state.files, getCurrentNestingSettings().mirrorMode);
        state.nestPartCount = globalScope.NestHelpers.totalPartCount(state.files);
        state.nestKerf = JSON.stringify(getKerf());

        setStatus('running');
        // Clearing warnings redraws the parts list. Do this after Run takes
        // over any in-flight cutout search so the redraw doesn't cancel it.
        setPartFitWarnings?.([]);
        sparrowRunAborted = false;
        activeSparrowRunId = null;
        optimizingAnnounced = false;
        dom.startBtn.classList.add('running');
        dom.startBtn.disabled = true;
        dom.stopBtn.disabled = false;
        dom.stopBtn.classList.add('active');
        state.nestResult = null;
        state.nestStockItems = null;
        state.activeStripIndex = 0;
        stockStrips = [];
        stockPlan = null;
        completedFinalizationPolls = 0;
        syncExportButton();

        let exported;
        try {
          exported = await exportPlacementJSON(opening => {
            globalScope.dispatchEvent(new CustomEvent('nest-run-cutouts', { detail: { opening } }));
          });
          originalExports = state.lastPlacementExportItems;
          displayedTrial = null;
          if (sparrowRunAborted) { finishStartupCancellation(); return; }
          setNestStatsTone('');
          dom.nestStats.textContent = t('nesting.placementPrepared');
          dom.nestStats.title = exported.path || '';
        } catch (err) {
          if (sparrowRunAborted) { finishStartupCancellation(); return; }
          console.error('[Placement JSON] Export failed:', err);
          setStatus('error');
          setNestStatsTone('error');
          dom.nestStats.textContent = err.code === 'MIXED_KERF' ? err.message : t('nesting.placementExportFailed', { message: err.message });
          dom.startBtn.classList.remove('running');
          dom.startBtn.disabled = false;
          dom.stopBtn.disabled = true;
          dom.stopBtn.classList.remove('active');
          return;
        }

        setStatus('running');
        setNestStatsTone('');
        dom.nestStats.title = '';
        if (dom.svgContainer) {
          delete dom.svgContainer.dataset.activeIndex;
          delete dom.svgContainer.dataset.svgLen;
          delete dom.svgContainer.dataset.svgHash;
          delete dom.svgContainer.dataset.svgSource;
          delete dom.svgContainer.dataset.svgPreview;
        }
        syncExportButton();

        try {
          // Use the sheet and spacing that the prepared cutouts were built for.
          const sheet = exported.payload?.sheets?.[0];
          const primarySheet = sheet ? { ...sheet, widthMode: sheet.width_mode } : state.sheets[0] || {};
          const settings = exported.payload?.settings || getCurrentNestingSettings();
          const partSpacing = Number(settings.partSpacing) || 0;
          state.nestRunPartSpacing = partSpacing;

          // Compatible bounded automatic sheets join the stock barrier plan.
          // Only overflow or unsupported configurations need a second run.
          if (sheetStock?.sheetsInUse().length && String(settings.mirrorMode) === 'both') {
            throw new Error(t('stock.noMirrorTrials'));
          }
          const filling = sheetStock?.fill(exported.payload, {
            spacing: partSpacing,
            margin: Math.max(0, Number(settings.sheetMargin) || 0),
            timeLimitSeconds: Number(settings.timeLimit) || 60,
            onProgress: progress => {
              if (sparrowRunAborted || state.status !== 'running') return;
              if (progress.phase === 'stock-started') {
                globalScope.dispatchEvent(new CustomEvent('nest-run-started', { detail: progress.budget }));
                globalScope.dispatchEvent(new CustomEvent('nest-run-optimizing'));
                return;
              }
              showStockPreview(progress, exported.payload.items);
            },
          });
          if (filling) {
            // Sequential fills stay untimed. Barrier runs announce their actual
            // budget once the native process has launched.
            globalScope.dispatchEvent(new CustomEvent('nest-run-started'));
            globalScope.dispatchEvent(new CustomEvent('nest-run-optimizing'));
            setNestStatsTone('');
            dom.nestStats.textContent = t('stock.filling');
          }
          const filled = filling ? await filling : null;
          // After Stop this is the best layout so far, if there is one.
          if (sparrowRunAborted && !filled?.strips?.length) { finishStartupCancellation(); return; }
          if (filled) {
            const hasAutomatic = !!exported.payload?.sheets?.length;
            const source = exported.payload.items;
            const rest = source.map(item => ({ item, demand: item.demand - (filled.used?.[item.id] || 0) }))
              .filter(entry => entry.demand > 0);
            const notPlaced = rest.reduce((sum, entry) => sum + entry.demand, 0);
            if (!filled.strips?.length && !hasAutomatic) throw new Error(t('stock.noneFit'));
            stockStrips = filled.strips || [];
            if (stockStrips.length) {
              // What is left, numbered again from 0 for the engine; the stock
              // sheets name part n as offset + n (main/ipc/sheet-stock.js).
              const offset = source.length;
              state.nestStockItems = source.map(item => ({ ...item, id: offset + item.id }));
              const exportsById = originalExports || {};
              state.lastPlacementExportItems = Object.fromEntries([
                ...rest.map(({ item }, id) => [id, exportsById[item.id]]),
                ...source.map(item => [offset + item.id, exportsById[item.id]]),
              ]);
              originalExports = state.lastPlacementExportItems;
            }
            if (!rest.length || !hasAutomatic || sparrowRunAborted) {
              finishStockPlan(filled, notPlaced);
              return;
            }
            if (stockStrips.length) stockPlan = { filled, notPlaced };
            if (stockStrips.length) {
              exported = { ...exported, payload: { ...exported.payload,
                items: rest.map(({ item, demand }, id) => ({ ...item, id, demand })),
                stock_items: state.nestStockItems,
                ...(exported.payload.cutout_exports ? { cutout_exports: state.lastPlacementExportItems } : {}) } };
            }
          }
          // Single multi-sheet strategy drives both the placement algorithm
          // (`multiStripMode`) and, for the legacy bucketed paths, the
          // bucket fill weight. `bucketFillWeight: null` means "omit from
          // the CLI" — handled by the spread below.
          const strategyKey = String(settings.multiSheetStrategy || 'auto').toLowerCase();
          const strategy = MULTI_SHEET_STRATEGY_OPTIONS[strategyKey]
            || MULTI_SHEET_STRATEGY_OPTIONS['auto'];
          const { multiStripMode, bucketFillWeight } = strategy;
          const sheetMargin = Math.max(0, Number(settings.sheetMargin) || 0);
          const configuredSheetLength = Number(primarySheet.width);
          const usableSheetLength = configuredSheetLength - (sheetMargin * 2);
          if (primarySheet.widthMode !== 'unlimited' &&
              (!Number.isFinite(usableSheetLength) || usableSheetLength <= 0)) {
            throw new Error(t('nesting.marginTooLarge'));
          }
          const sparrowOptions = {
            globalTime: Number(settings.timeLimit) || 60,
            rngSeed: Number.isFinite(Number(settings.rngSeed)) ? Math.trunc(Number(settings.rngSeed)) : 42,
            workers: Number.isFinite(Number(settings.workers)) ? Math.max(1, Math.trunc(Number(settings.workers))) : 3,
            earlyTermination: !!settings.earlyStopping,
            maxStripLength: primarySheet.widthMode === 'unlimited'
              ? null
              : usableSheetLength,
            stripMargin: sheetMargin,
            minItemSeparation: partSpacing,
            exactCoedge: partSpacing === 0,
            align: String(settings.preferredAlignment || 'bottom-left'),
            // Lines the machine's program still has to move can't be cut once for two parts.
            favorSharedEdges: !!settings.favorSharedEdges && partSpacing === 0 && getKerf()?.by !== 'software',
            exactFitAssist: !!settings.exactFitAssist && state.supportsExactFitAssist !== false && partSpacing === 0
              && primarySheet.widthMode !== 'unlimited' && multiStripMode === 'barriers',
            multiStripMode,
            ...(Number.isFinite(bucketFillWeight) ? { bucketFillWeight } : {}),
          };

          const usableSheetHeight = Number(primarySheet.height) - (sheetMargin * 2);
          const usableWidth = Number.isFinite(sparrowOptions.maxStripLength)
            ? sparrowOptions.maxStripLength
            : Infinity;
          const unfitItems = typeof findUnfitPlacementItems === 'function'
            ? findUnfitPlacementItems(exported.payload?.items, {
                usableWidth,
                usableHeight: usableSheetHeight,
              })
            : [];
          if (unfitItems.length) {
            const warnings = warningsForUnfitItems(unfitItems, {
              usableWidth,
              usableHeight: usableSheetHeight,
            });
            setPartFitWarnings?.(warnings);
            const firstMetadata = exportMetadataForItem(unfitItems[0].id);
            const firstName = firstMetadata?.source_name;
            const message = unfitItems.length === 1
              ? t('nesting.onePartTooLarge', { name: firstName ? `“${firstName}”` : t('parts.pieceCount', { count: 1 }) })
              : t('nesting.manyPartsTooLarge', { count: unfitItems.length });
            throw new Error(message);
          }
          const result = await window.electronAPI.runSparrow(exported.payload, sparrowOptions);

          if (!result?.success || !result.runId) {
            const failure = normalizeRunError(result?.error || t('nesting.engineMissing'));
            const err = new Error(failure.message);
            err.sparrowDetails = failure.details;
            throw err;
          }
          activeSparrowRunId = result.runId;
          state.nestRunId = result.runId;
          if (sparrowRunAborted) { await stopActiveRun(result.runId); return; }
          // The engine is running: the status chip counts down its time
          // budget from here (run-countdown.js).
          globalScope.dispatchEvent(new CustomEvent('nest-run-started', {
            detail: { seconds: sparrowOptions.globalTime, earlyStop: sparrowOptions.earlyTermination },
          }));
          setNestStatsTone('');
          dom.nestStats.textContent = t('nesting.placementRunning');
          dom.nestStats.title = result.inputPath || '';

          if (nestInterval) clearInterval(nestInterval);
          await pollSparrowRun(result.runId);
          if (activeSparrowRunId !== result.runId || sparrowRunAborted) return;
          beginPolling(result.runId);
        } catch (err) {
          if (sparrowRunAborted) { finishStartupCancellation(); return; }
          activeSparrowRunId = null;
          if (nestInterval) {
            clearInterval(nestInterval);
            nestInterval = null;
          }
          presentRunError('Run', err);
          dom.startBtn.classList.remove('running');
          dom.startBtn.disabled = false;
          dom.stopBtn.disabled = true;
          dom.stopBtn.classList.remove('active');
        }
      });

      // Stop button — requests graceful native finalization, then keeps polling
      // until the best complete placement has exportable per-sheet JSON files.
      dom.stopBtn.addEventListener('click', async () => {
        if (state.status !== 'running' || sparrowRunAborted) return;
        const runId = activeSparrowRunId;

        sparrowRunAborted = true;
        globalScope.dispatchEvent(new CustomEvent('nest-run-stopping'));
        clearInterval(nestInterval);
        nestInterval = null;
        setNestStatsTone('');
        dom.nestStats.textContent = t('nesting.stopping');
        dom.nestStats.title = '';
        dom.stopBtn.disabled = true;

        // Sheets on hand may still be filling.
        sheetStock?.cancelFill?.();
        // Startup may still be exporting geometry or waiting for the IPC run ID.
        // The Start continuation consumes this latched request before proceeding.
        if (runId) await stopActiveRun(runId);
      });
    }

    return { bind };
  }

  globalScope.NestNestingService = { createNestingService };
})(window);
