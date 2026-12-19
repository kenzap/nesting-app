'use strict';

(function defineSheetsPane(globalScope) {
  function createSheetsPane({ state, dom, schedulePersistJobState, getOpenSheetEditor, renderTabs }) {
    const t = globalScope.NestI18n.t;
    const { resolveMeasurementSystem, unitLabel, formatLength, formatDimensions } = globalScope.NestUnits;

    // Rebuilds the sheets sidebar so it reflects current state.
    // Hides the Add Sheet button once a sheet exists (only one is supported), renders each sheet row
    // with its dimensions, material, and mode label, and calls renderTabs to keep the canvas tab row in sync.
    function renderSheets() {
      dom.sheetList.innerHTML = '';
      if (dom.addSheetBtn) {
        const allowAnotherSheet = state.sheets.length === 0;
        dom.addSheetBtn.style.visibility = allowAnotherSheet ? 'visible' : 'hidden';
        dom.addSheetBtn.disabled = !allowAnotherSheet;
      }
      const measurementSystem = resolveMeasurementSystem(state.settings?.measurementSystem);
      state.sheets.forEach(s => {
        const widthLabel = s.widthMode === 'unlimited'
          ? `${formatLength(s.height, { system: measurementSystem, includeUnit: false })} × ${t('sheet.unlimited')} ${unitLabel(measurementSystem)}`
          : formatDimensions(s.height, s.width, { system: measurementSystem });
        const modeLabel = s.widthMode === 'unlimited'
          ? t('sheet.continuousStrip')
          : s.widthMode === 'max'
            ? t('sheet.lengthCapped')
            : t('sheet.fixedMode');
        const li = document.createElement('li');
        li.className = 'sheet-item';
        li.innerHTML = `
          <div class="sheet-icon">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
              <rect x="1" y="2" width="12" height="10" rx="1.5" stroke="#4fcf8e" stroke-width="1.5"/>
            </svg>
          </div>
          <div class="sheet-info">
            <div class="sheet-dims">${widthLabel}</div>
            <div class="sheet-material">${globalScope.NestHelpers.escapeHtml(s.material || t('sheet.noMaterial'))} · ${modeLabel}</div>
          </div>
          <button class="file-remove" data-id="${s.id}" title="${t('common.remove')}">
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <path d="M9 1L1 9M1 1l8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
            </svg>
          </button>`;
        li.addEventListener('click', e => {
          if (e.target.closest('.file-remove')) return;
          const openSheetEditor = getOpenSheetEditor();
          if (openSheetEditor) openSheetEditor(s.id);
        });
        dom.sheetList.appendChild(li);
      });
      dom.sheetList.querySelectorAll('.file-remove').forEach(btn => {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          state.sheets = state.sheets.filter(x => x.id !== btn.dataset.id);
          renderSheets();
          renderTabs();
          schedulePersistJobState();
        });
      });
      renderTabs();
    }

    return { renderSheets };
  }

  globalScope.NestSheetsPane = { createSheetsPane };
})(window);
