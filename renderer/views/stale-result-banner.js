'use strict';

// "● Layout out of date · 56 → 55 parts · Re-nest", shown in the canvas
// status bar (whose layout stats then dim) and at the top of the export
// dialog, where exporting would otherwise send the old quantities.
// A run records a signature of the parts it nests (nesting-service.js); while
// a finished layout is on screen, any later change to the parts list —
// quantities, shapes hidden in the preview, files added or removed — that
// makes the current list differ from it shows the notice. Changing a value
// back hides it again. Re-nest starts a run just like the Run button (closing
// the export dialog first when used from there).
(function defineStaleResultBanner(globalScope) {
  function createStaleResultBanner({ state, dom, getKerf = () => null }) {
    const notices = [...(dom.staleResultNotices || [])];
    const { partsSignature, totalPartCount } = globalScope.NestHelpers;

    // Without sheets there is nothing to compare: an export can use up the last.
    function kerfChanged() {
      const kerf = getKerf();
      return typeof state.nestKerf === 'string' && kerf !== undefined && JSON.stringify(kerf) !== state.nestKerf;
    }

    function isStale() {
      return !!state.nestResult
        && state.status !== 'running'
        && typeof state.nestPartsSignature === 'string'
        && (partsSignature(state.files, state.settings?.mirrorMode) !== state.nestPartsSignature
          // The outlines were nested with another kerf.
          || kerfChanged());
    }

    function sync() {
      const stale = isStale();
      dom.canvasStatusbar?.classList.toggle('stale', stale);
      const before = state.nestPartCount;
      const after = totalPartCount(state.files);
      // Same total with different parts (one file up, another down): the
      // counts would say nothing, so only the label shows.
      const showCounts = stale && Number.isFinite(before) && before !== after;
      const { t } = globalScope.NestI18n;
      notices.forEach(notice => {
        notice.hidden = !stale;
        if (!stale) return;
        notice.querySelector('.stale-result-rerun').disabled = after === 0;
        const counts = notice.querySelector('.stale-result-counts');
        counts.hidden = !showCounts;
        if (!showCounts) return;
        counts.querySelector('.stale-result-before').textContent = String(before);
        counts.querySelector('.stale-result-after').textContent = t('history.partCount', { count: after });
      });
    }

    function bind() {
      notices.forEach(notice => notice.querySelector('.stale-result-rerun').addEventListener('click', () => {
        if (dom.startBtn?.disabled) return;
        notice.closest('.modal-overlay')?.classList.remove('open');
        dom.startBtn?.click();
      }));
      ['nest-parts-changed', 'nest-status-changed', 'nest-canvas-rendered', 'nest-language-changed',
        'nest-sheets-changed', 'nest-machine-changed'].forEach(type =>
        globalScope.addEventListener(type, sync));
      sync();
    }

    return { bind, sync, isStale };
  }

  globalScope.NestStaleResultBanner = { createStaleResultBanner };
})(window);
