'use strict';

// The remnant library (shared/remnants.js, main/ipc/remnants.js): what is
// left of sheets already cut, saved on export when the toggle in the
// sheets header is on, or drawn in a DXF. Every remnant is listed under the
// sheets; the ticked ones are filled first by the next nest (fill), and
// once exported they leave the library (afterExport).
(function defineRemnantsView(globalScope) {
  function createRemnantsView({ state, showMessage, getSettings }) {
    const SAVE_ON_EXPORT_KEY = 'nest.saveRemnantsOnExport';
    const t = globalScope.NestI18n.t;
    const { escapeHtml } = globalScope.NestHelpers;
    const { thumbnailSvg, freeArea, ringArea, inside } = globalScope.NestRemnants;
    const api = () => window.electronAPI?.remnants;
    let overlay = null;
    let remnants = [];
    let highlight = new Set();

    function build() {
      overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      overlay.id = 'remnantsModal';
      overlay.innerHTML = `
        <div class="modal remnants-modal" role="dialog" aria-modal="true" aria-labelledby="remnantsTitle">
          <div class="modal-header">
            <span class="modal-title" id="remnantsTitle"></span>
            <button class="modal-close" type="button" data-action="close">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M12 4L4 12M4 4l8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
            </button>
          </div>
          <div class="modal-body remnants-body">
            <button type="button" class="btn-secondary btn-sm remnants-import" data-action="import"></button>
            <ul class="remnants-list"></ul>
          </div>
        </div>`;
      document.body.append(overlay);
      overlay.addEventListener('click', event => {
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (action === 'close' || event.target === overlay) close();
        else if (action === 'remove') remove(event.target.closest('[data-id]').dataset.id);
        else if (action === 'preview') preview(event.target.closest('[data-id]').dataset.id);
        else if (action === 'import') importDxf();
      });
      overlay.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
      overlay.addEventListener('change', event => {
        const id = event.target.closest('[data-id]')?.dataset.id;
        if (event.target.name === 'remnant-name') rename(id, event.target.value);
        else if (event.target.name === 'remnant-use') select(id, event.target.checked);
      });
    }

    function texts() {
      overlay.querySelector('#remnantsTitle').textContent = t('remnants.library');
      overlay.querySelector('[data-action="close"]').setAttribute('aria-label', t('common.close'));
      overlay.querySelector('.remnants-import').textContent = t('remnants.importDxf');
    }

    function render() {
      const list = overlay.querySelector('.remnants-list');
      if (!remnants.length) {
        list.innerHTML = `<li class="remnants-empty">${escapeHtml(t('remnants.empty'))}</li>`;
        return;
      }
      const date = value => (value ? new Date(value).toLocaleDateString() : '');
      list.innerHTML = remnants.map(remnant => {
        const { share } = freeArea(remnant);
        const meta = [
          `${Math.round(remnant.width)} × ${Math.round(remnant.height)} mm`,
          t('remnants.free', { percent: Math.round(share * 100) }),
          remnant.material, date(remnant.createdAt),
        ].filter(Boolean).map(escapeHtml).join(' · ');
        return `<li class="remnant-item${highlight.has(remnant.id) ? ' is-new' : ''}" data-id="${escapeHtml(remnant.id)}">
            <button type="button" class="remnant-open" data-action="preview" title="${escapeHtml(t('remnants.preview'))}">${thumbnailSvg(remnant, 56)}</button>
            <div class="remnant-info">
              <input type="text" name="remnant-name" maxlength="80" value="${escapeHtml(remnant.name)}" aria-label="${escapeHtml(t('remnants.name'))}">
              <span class="remnant-meta">${meta}</span>
            </div>
            <label class="remnant-use" title="${escapeHtml(t('remnants.useHint'))}"><input type="checkbox" name="remnant-use"${remnant.use ? ' checked' : ''}>${escapeHtml(t('remnants.useShort'))}</label>
            <button type="button" class="remnant-remove" data-action="remove" title="${escapeHtml(t('remnants.remove'))}" aria-label="${escapeHtml(t('remnants.remove'))}">
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M9 3L3 9M3 3l6 6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
            </button>
          </li>`;
      }).join('');
    }

    // Every change answers with the library as stored.
    async function apply(request) {
      const result = await request;
      if (!result?.success) {
        showMessage('warning', t('remnants.failed', { message: result?.error || '' }));
        return null;
      }
      remnants = result.remnants || remnants;
      if (overlay) render();
      renderSheetList();
      return result;
    }

    async function open(newIds = []) {
      if (!api()) return;
      if (!overlay) build();
      texts();
      highlight = new Set(newIds);
      overlay.classList.add('open');
      await apply(api().list());
      const fresh = overlay.querySelector('.remnant-item.is-new');
      if (fresh) fresh.scrollIntoView({ block: 'nearest' });
      overlay.querySelector('.remnants-import').focus();
    }

    function close() {
      overlay?.classList.remove('open');
    }

    const material = () => String(state.sheets?.[0]?.material || '');
    const select = (id, use) => apply(api().select(id, use));

    // One remnant, large, to see what is left of it: from the library (by
    // id, with its use box) or an offcut not saved yet.
    let previewOverlay = null;
    function preview(idOrOffcut) {
      const remnant = typeof idOrOffcut === 'string' ? remnants.find(entry => entry.id === idOrOffcut) : idOrOffcut;
      if (!remnant) return;
      if (!previewOverlay) {
        previewOverlay = document.createElement('div');
        previewOverlay.className = 'modal-overlay';
        previewOverlay.id = 'remnantPreview';
        previewOverlay.innerHTML = `
          <div class="modal remnant-preview-modal" role="dialog" aria-modal="true" aria-labelledby="remnantPreviewTitle">
            <div class="modal-header">
              <span class="modal-title" id="remnantPreviewTitle"></span>
              <button class="modal-close" type="button" data-action="close">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M12 4L4 12M4 4l8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
              </button>
            </div>
            <div class="modal-body remnant-preview-body">
              <div class="remnant-preview-figure"></div>
              <div class="remnant-preview-footer">
                <span class="remnant-meta"></span>
                <label class="remnant-use"><input type="checkbox" name="remnant-use"><span></span></label>
              </div>
            </div>
          </div>`;
        document.body.append(previewOverlay);
        const closePreview = () => previewOverlay.classList.remove('open');
        previewOverlay.addEventListener('click', event => {
          if (event.target === previewOverlay || event.target.closest('[data-action="close"]')) closePreview();
        });
        previewOverlay.addEventListener('keydown', event => {
          if (event.key === 'Escape') { event.stopPropagation(); closePreview(); }
        });
        previewOverlay.addEventListener('change', event => select(previewOverlay.dataset.id, event.target.checked));
      }
      previewOverlay.dataset.id = remnant.id;
      previewOverlay.querySelector('#remnantPreviewTitle').textContent = remnant.name;
      previewOverlay.querySelector('[data-action="close"]').setAttribute('aria-label', t('common.close'));
      previewOverlay.querySelector('.remnant-preview-figure').innerHTML = thumbnailSvg(remnant, 520);
      previewOverlay.querySelector('.remnant-meta').textContent = [`${Math.round(remnant.width)} × ${Math.round(remnant.height)} mm`,
        t('remnants.free', { percent: Math.round(freeArea(remnant).share * 100) }), remnant.material].filter(Boolean).join(' · ');
      previewOverlay.querySelector('[name="remnant-use"]').checked = remnant.use;
      previewOverlay.querySelector('.remnant-use span').textContent = t('remnants.useNext');
      previewOverlay.querySelector('.remnant-use').hidden = typeof idOrOffcut !== 'string';
      // Last in the page, so it shows over the offcuts question too.
      document.body.append(previewOverlay);
      previewOverlay.classList.add('open');
      previewOverlay.querySelector('.modal-close').focus();
    }

    // The largest contour of the drawing is the remnant; its holes, and any
    // other contour inside it, are voids.
    async function importDxf() {
      const files = await window.electronAPI.openFileDialog();
      const added = [];
      for (const file of files || []) {
        try {
          const parsed = await window.electronAPI.parseDXF(file.path, file.bookmark || null);
          if (!parsed?.success) throw new Error(parsed?.error || file.name);
          const shapes = window.parseDXFToShapes(parsed.data, parsed.raw, getSettings())?.shapes || [];
          const ring = points => (points || []).map(point => [Number(point.x), Number(point.y)]);
          const contours = shapes.map(shape => ({ outline: ring(shape.polygonPoints), holes: (shape.holes || []).map(hole => ring(hole.points)) }))
            .filter(shape => shape.outline.length >= 3).sort((a, b) => ringArea(b.outline) - ringArea(a.outline));
          if (!contours.length) throw new Error(t('remnants.noContour', { name: file.name }));
          const [main, ...rest] = contours;
          const result = await apply(api().add({
            name: file.name.replace(/\.dxf$/i, ''), material: material(), outline: main.outline,
            holes: [...main.holes, ...rest.map(shape => shape.outline).filter(ring => inside(ring[0], main.outline))],
          }));
          if (result) added.push(...result.added);
        } catch (error) {
          showMessage('warning', t('remnants.failed', { message: error.message }));
        }
      }
      highlight = new Set(added);
      render();
    }

    const rename = (id, name) => apply(api().rename(id, name));
    async function remove(id) {
      const remnant = remnants.find(entry => entry.id === id);
      if (remnant && window.confirm(t('remnants.confirmRemove', { name: remnant.name }))) await apply(api().remove(id));
    }

    const saveOnExport = () => window.localStorage?.getItem(SAVE_ON_EXPORT_KEY) === '1';

    // Under the sheets: every remnant, ticked to be used by the next nest.
    function renderSheetList() {
      const list = document.getElementById('remnantSheetList');
      if (!list) return;
      list.innerHTML = remnants.map(remnant => {
        const meta = [`${Math.round(remnant.width)} × ${Math.round(remnant.height)} mm`,
          t('remnants.free', { percent: Math.round(freeArea(remnant).share * 100) })].join(' · ');
        return `<li class="sheet-item remnant-sheet${remnant.use ? ' is-used' : ''}" data-id="${escapeHtml(remnant.id)}">
            <button type="button" class="remnant-open" data-action="preview" title="${escapeHtml(t('remnants.preview'))}" aria-label="${escapeHtml(t('remnants.preview'))}">${thumbnailSvg(remnant, 28)}</button>
            <label class="remnant-pick" title="${escapeHtml(t('remnants.useHint'))}">
              <span class="sheet-info"><span class="sheet-dims">${escapeHtml(remnant.name)}</span>
                <span class="sheet-material">${escapeHtml(meta)}</span></span>
              <input type="checkbox" name="remnant-use"${remnant.use ? ' checked' : ''} aria-label="${escapeHtml(t('remnants.use', { name: remnant.name }))}">
            </label>
          </li>`;
      }).join('');
    }

    // Before a nest (nesting-service.js): the ticked remnants filled with
    // payload's parts, as a promise; null at once when none is ticked.
    function fill(payload, spacing) {
      const ids = remnants.filter(remnant => remnant.use).map(remnant => remnant.id);
      if (!ids.length || !api()) return null;
      return (async () => {
        if (getSettings().mirrorMode === 'both') throw new Error(t('remnants.noMirrorTrials'));
        const result = await api().fill({ ids, payload, spacing });
        if (!result?.success) throw new Error(t('remnants.failed', { message: result?.error || '' }));
        return result;
      })();
    }

    // Which offcuts to keep: a list of them, ticked as preselected.
    // Answers the chosen ones ([] when closed).
    function askOffcuts(offcuts, preselect) {
      return new Promise(resolve => {
        const ask = document.createElement('div');
        ask.className = 'modal-overlay open';
        ask.innerHTML = `
          <div class="modal remnants-modal" role="dialog" aria-modal="true" aria-labelledby="offcutsTitle">
            <div class="modal-header"><span class="modal-title" id="offcutsTitle">${escapeHtml(t('remnants.askTitle'))}</span></div>
            <div class="modal-body remnants-body">
              <ul class="remnants-list">${offcuts.map((offcut, index) => `<li class="remnant-item">
                  <button type="button" class="remnant-open" data-preview="${index}" title="${escapeHtml(t('remnants.preview'))}" aria-label="${escapeHtml(t('remnants.preview'))}">${thumbnailSvg(offcut, 56)}</button>
                  <div class="remnant-info"><strong class="remnant-title">${escapeHtml(offcut.name)}</strong>
                    <span class="remnant-meta">${escapeHtml(`${Math.round(offcut.width)} × ${Math.round(offcut.height)} mm · ${t('remnants.free', { percent: Math.round(freeArea(offcut).share * 100) })}`)}</span></div>
                  <label class="remnant-use"><input type="checkbox" data-index="${index}"${preselect(offcut, index) ? ' checked' : ''}>${escapeHtml(t('remnants.keep'))}</label>
                </li>`).join('')}</ul>
              <div class="remnants-ask-actions">
                <button type="button" class="btn-secondary btn-sm" data-answer="none">${escapeHtml(t('remnants.keepNone'))}</button>
                <button type="button" class="btn-primary btn-sm" data-answer="keep">${escapeHtml(t('remnants.keepChosen'))}</button>
              </div>
            </div>
          </div>`;
        document.body.append(ask);
        const done = keep => {
          ask.remove();
          resolve(keep ? offcuts.filter((_, index) => ask.querySelector(`[data-index="${index}"]`).checked) : []);
        };
        ask.addEventListener('click', event => {
          const shown = event.target.closest('[data-preview]')?.dataset.preview;
          if (shown !== undefined) preview(offcuts[Number(shown)]);
          const answer = event.target.closest('[data-answer]')?.dataset.answer;
          if (answer) done(answer === 'keep');
        });
        ask.addEventListener('keydown', event => { if (event.key === 'Escape') done(false); });
        ask.querySelector('[data-answer="keep"]').focus();
      });
    }

    // After the sheets are exported (export-service.js): the remnants they
    // used leave the library, and what is left of the sheets may be kept,
    // asked in a list (all ticked with the toggle on, else only what is left
    // of the remnants used). Answers a note for the status.
    async function afterExport(geometry) {
      const strips = state.nestResult?.strips || [];
      const usedRemnants = geometry?.strips?.some(strip => strip.remnant_id);
      if (!api() || !geometry?.strips?.length || (!saveOnExport() && !usedRemnants)) return '';
      // With the time, so the sheets of two jobs on one day differ.
      const date = new Date().toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
      let sheet = 0;
      const names = strips.map(strip => (strip.remnant_id ? '' : t('remnants.defaultName', { sheet: ++sheet, date })));
      const found = await api().offcuts({ geometry, names, material: material() });
      if (!found?.success) throw new Error(t('remnants.failed', { message: found?.error || '' }));
      const fromRemnant = new Set(geometry.strips.filter(strip => strip.remnant_id).map(strip => strip.sheet_number));
      const offcuts = found.offcuts || [];
      const keep = offcuts.length
        ? await askOffcuts(offcuts.map(offcut => offcut.remnant), (_, index) => saveOnExport() || fromRemnant.has(offcuts[index].sheetNumber))
        : [];
      const result = await apply(api().afterExport({ geometry, keep }));
      if (!result) return '';
      return [result.added.length && t('remnants.saved', { count: result.added.length }),
        result.removed.length && t('remnants.usedUp', { count: result.removed.length })].filter(Boolean).join(' · ');
    }

    function bind() {
      document.getElementById('openRemnants')?.addEventListener('click', () => open());
      const sheetList = document.getElementById('remnantSheetList');
      sheetList?.addEventListener('change', event => {
        const id = event.target.closest('[data-id]')?.dataset.id;
        if (id && event.target.name === 'remnant-use') select(id, event.target.checked);
      });
      sheetList?.addEventListener('click', event => {
        if (event.target.closest('[data-action="preview"]')) preview(event.target.closest('[data-id]').dataset.id);
      });
      api()?.list().then(result => { if (result?.success) { remnants = result.remnants; renderSheetList(); } });
      const toggle = document.getElementById('saveRemnantsToggle');
      if (!toggle) return;
      toggle.setAttribute('aria-pressed', String(saveOnExport()));
      toggle.addEventListener('click', () => {
        const on = !saveOnExport();
        window.localStorage?.setItem(SAVE_ON_EXPORT_KEY, on ? '1' : '0');
        toggle.setAttribute('aria-pressed', String(on));
      });
    }

    return { bind, open, fill, afterExport };
  }

  globalScope.NestRemnantsView = { createRemnantsView };
})(window);
