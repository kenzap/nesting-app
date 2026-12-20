'use strict';

// Save job / Open job buttons in the top bar, also on Ctrl/Cmd+S and Ctrl/Cmd+O.
// The file format lives in shared/job-file.js; applying an opened job to the
// app is the caller's (renderer.js), since it touches every pane.
(function defineJobFiles(globalScope) {
  function createJobFiles({ state, snapshotJobState, getSettings, getCutouts = () => [], applyJob, showMessage }) {
    const t = (...args) => globalScope.NestI18n.t(...args);
    let jobName = null;

    async function save() {
      if (!state.files.length) {
        showMessage('warning', t('jobs.nothingToSave'));
        return;
      }
      const { createJobDocument } = globalScope.NestJobFile;
      const result = await window.electronAPI.saveJobFile({
        document: createJobDocument(snapshotJobState(true), getSettings(), getCutouts()),
        defaultName: jobName || String(state.files[0].name || '').replace(/\.dxf$/i, ''),
      });
      if (result?.success) {
        jobName = result.name.replace(/\.[^.]+$/, '');
        showMessage('', t('jobs.saved', { name: result.name }));
      } else if (!result?.canceled) {
        showMessage('error', t('jobs.saveFailed', { error: result?.error || '' }));
      }
    }

    // From the button: a menu of recent jobs first. Ctrl/Cmd+O goes
    // straight to the open dialog.
    async function open({ fromButton = false } = {}) {
      if (state.status === 'running') {
        showMessage('warning', t('jobs.busy'));
        return;
      }
      let choice = 'browse';
      if (fromButton && window.electronAPI.pickRecentJob) {
        const rect = document.getElementById('openJob').getBoundingClientRect();
        choice = await window.electronAPI.pickRecentJob({ x: rect.left, y: rect.bottom + 4 });
        if (!choice) return;
      }
      const result = await window.electronAPI.openJobFile(choice === 'browse' ? {} : { path: choice });
      if (result?.canceled) return;
      if (!result?.success) {
        showMessage('error', t('jobs.openFailed', { error: result?.error || '' }));
        return;
      }
      await applyJob(result.job);
      jobName = result.name;
      showMessage('', t('jobs.opened', { name: result.name }));
    }

    function bind() {
      document.getElementById('saveJob')?.addEventListener('click', save);
      document.getElementById('openJob')?.addEventListener('click', () => open({ fromButton: true }));
      document.addEventListener('keydown', event => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
        const action = { s: save, o: () => open() }[event.key.toLowerCase()];
        if (!action || document.querySelector('.modal-overlay.open')) return;
        event.preventDefault();
        action();
      });
    }

    return { bind, save, open };
  }

  globalScope.NestJobFiles = { createJobFiles };
})(window);
