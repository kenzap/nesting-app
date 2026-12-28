(function attachNestRunSummary(globalScope) {
  'use strict';

  // The figures on the right of the status display beside Run:
  //
  //   while nesting   "0:18 elapsed"
  //   when complete   "4 sheets · 82% · 1:12"   sheets, material use, duration
  //   otherwise       nothing
  //
  // run-countdown.js owns the left side: what the run is doing, and how much
  // of its time limit is left.

  const TICK_MS = 250;

  function createRunSummary({ state, dom, materialUse, now = () => Date.now() }) {
    const t = (...args) => globalScope.NestI18n.t(...args);
    const { formatDuration } = globalScope.NestRunCountdown;
    let startedAt = null;
    let durationMs = null;
    let timer = null;

    // Whole seconds passed; formatDuration() rounds up, for time left.
    const clock = ms => formatDuration(Math.floor(ms / 1000));

    function show(text, title) {
      const detail = dom.statusDetail;
      if (detail.textContent !== text) detail.textContent = text;
      if (title) dom.statusChip.title = title;
    }

    function render() {
      if (state.status === 'running') {
        show(t('app.status.elapsed', { time: clock(now() - startedAt) }));
        return;
      }
      const strips = state.nestResult?.strips;
      if (state.status !== 'done' || !strips?.length || state.nestResult.is_preview) {
        show('');
        dom.statusChip.removeAttribute('title');
        return;
      }
      const use = materialUse();
      const sheets = t('app.status.sheets', { count: strips.length });
      const time = durationMs == null ? null : clock(durationMs);
      const known = Number.isFinite(use);
      show([sheets, known && `${Math.round(use * 100)}%`, time].filter(Boolean).join(' · '),
        [sheets, known && t('canvas.utilization', { value: `${globalScope.NestUnits.localNumber((use * 100).toFixed(1))}%` }),
          time && t('app.status.elapsed', { time })].filter(Boolean).join(' · '));
    }

    // setStatus() repeats 'running' during a run; only the first one starts it.
    function onStatus() {
      if (state.status === 'running') {
        if (startedAt == null) {
          startedAt = now();
          durationMs = null;
          timer = setInterval(render, TICK_MS);
        }
      } else if (startedAt != null) {
        durationMs = now() - startedAt;
        startedAt = null;
        clearInterval(timer);
      }
      render();
    }

    // Bind after the countdown, which clears the tooltip when a run ends.
    function bind() {
      globalScope.addEventListener('nest-status-changed', onStatus);
      // Results arriving, layout edits, another sheet setup.
      globalScope.addEventListener('nest-canvas-rendered', () => { if (state.status !== 'running') render(); });
    }

    return { bind, render };
  }

  globalScope.NestRunSummary = { createRunSummary };
})(window);
