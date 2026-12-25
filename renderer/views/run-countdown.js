(function attachNestRunCountdown(globalScope) {
  'use strict';

  // What a nesting run is doing, and how much of its time limit is left,
  // shown in the top-bar status chip:
  //
  //   "Preparing holes…"   only while Run waits for unfinished cutouts
  //   "Preparing…"   until the solver starts optimizing: the app
  //                  exports the parts, then the engine sets up (big jobs can
  //                  spend many seconds choosing the sheet count and laying
  //                  out a first placement before nesting really begins)
  //   "Running…"     while filling stock sequentially, without a solver clock
  //   "◔ 0:42 left"  while it optimizes; the pie fills as the limit is used
  //   "Finishing…"   once the limit is spent and the result is being written
  //   "Stopping…"    after Stop
  //   then setStatus()'s usual "Complete" / "Error" / "Idle".
  //
  // The time limit is the engine's whole budget and its clock starts with the
  // engine process, setup included. So the count shows what is really left:
  // after a 10 s setup with a 60 s limit it starts at 0:50, and a setup longer
  // than the limit goes straight from "Preparing…" to "Finishing…". With early
  // stopping on, the engine may end before the count does.
  //
  // nesting-service.js announces the run with window events:
  //   nest-run-started  { seconds, earlyStop }   the engine process started
  //   nest-run-optimizing                         setup done, now optimizing
  //   nest-run-stopping                           Stop was pressed

  const TICK_MS = 250;

  // 42 → "0:42", 3725 → "1:02:05".
  function formatDuration(totalSeconds) {
    const s = Math.max(0, Math.ceil(totalSeconds));
    const hours = Math.floor(s / 3600);
    const minutes = Math.floor((s % 3600) / 60);
    const seconds = String(s % 60).padStart(2, '0');
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
  }

  function createRunCountdown({ state, dom, now = () => Date.now() }) {
    const t = (...args) => globalScope.NestI18n.t(...args);
    // The current run: { startedAt, seconds, earlyStop } once the engine has
    // started, plus the phase flags. Null between runs.
    let run = null;
    let timer = null;

    const chip = () => dom.statusChip;
    const dot = () => chip()?.querySelector('.status-dot');
    const label = () => chip()?.querySelector('.status-label');

    function stopTicking() {
      clearInterval(timer);
      timer = null;
    }

    // Leaves the chip as setStatus() drew it.
    function release() {
      stopTicking();
      run = null;
      const el = chip();
      if (!el) return;
      el.classList.remove('counting');
      el.removeAttribute('title');
      dot()?.classList.remove('timed');
      dot()?.style.removeProperty('--run-progress');
    }

    function render() {
      const el = chip();
      if (!el) return;
      if (state.status !== 'running') { if (run) release(); return; }
      // A run that the app is still preparing has no entry yet.
      run ||= { optimizing: false, stopping: false };

      const timed = Number.isFinite(run.seconds) && run.seconds > 0;
      const elapsed = timed ? (now() - run.startedAt) / 1000 : 0;
      const left = timed ? run.seconds - elapsed : 0;
      const counting = timed && run.optimizing && !run.stopping && left > 0;

      el.classList.toggle('counting', counting);
      dot()?.classList.toggle('timed', counting);
      if (counting) {
        dot()?.style.setProperty('--run-progress', `${Math.min(1, elapsed / run.seconds).toFixed(3)}turn`);
        label().textContent = t('app.status.timeLeft', { time: formatDuration(left) });
      } else if (run.opening && !run.stopping) {
        label().textContent = t('app.preparingCutouts') + ' ' + run.opening;
      } else {
        dot()?.style.removeProperty('--run-progress');
        label().textContent = t(run.stopping ? 'app.status.stopping'
          : !run.optimizing ? 'app.status.preparing'
            : timed ? 'app.status.finishing' : 'app.status.running');
      }
      if (!counting) stopTicking();

      if (timed) {
        el.title = t(run.earlyStop ? 'app.status.timeLimitEarly' : 'app.status.timeLimit', {
          time: formatDuration(run.seconds),
        });
      } else {
        el.removeAttribute('title');
      }
    }

    function tick() {
      stopTicking();
      render();
      if (run?.optimizing && run.seconds > 0 && !run.stopping && state.status === 'running') timer = setInterval(render, TICK_MS);
    }

    // The engine process started: its time limit is running from now.
    function start({ seconds, earlyStop } = {}) {
      if (state.status !== 'running') return;
      const budget = Number(seconds);
      run = {
        ...(run || {}),
        opening: null,
        startedAt: now(),
        seconds: Number.isFinite(budget) && budget > 0 ? budget : 0,
        earlyStop: !!earlyStop,
        optimizing: false,
        stopping: !!run?.stopping,
      };
      tick();
    }

    function optimizing() {
      if (state.status !== 'running' || !run || run.optimizing) return;
      run.optimizing = true;
      tick();
    }

    function stopping() {
      if (state.status !== 'running') return;
      run ||= { optimizing: false };
      run.stopping = true;
      tick();
    }

    function bind() {
      globalScope.addEventListener('nest-run-cutouts', event => {
        if (state.status !== 'running' || !run || run.stopping || run.startedAt != null) return;
        run.opening = event.detail.opening;
        render();
      });
      globalScope.addEventListener('nest-run-started', event => start(event.detail || {}));
      globalScope.addEventListener('nest-run-optimizing', optimizing);
      globalScope.addEventListener('nest-run-stopping', stopping);
      // setStatus() rewrites the label (also on language change), so the chip
      // is drawn over again; a new run starts from "Preparing…", and an ended
      // one lets go.
      globalScope.addEventListener('nest-status-changed', render);
    }

    return { bind, start, optimizing, stopping, render, release };
  }

  globalScope.NestRunCountdown = { createRunCountdown, formatDuration };
})(window);
