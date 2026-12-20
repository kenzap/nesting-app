'use strict';

(function defineFilesPane(globalScope) {
  function createFilesPane({ state, dom, schedulePersistJobState, hydrateFileShapesForList, showMessage = () => {}, onEngraveImagesChanged = () => {} }) {
    const t = globalScope.NestI18n.t;
    const { uid, formatBytes, effectiveFileQty, totalPartCount, escapeHtml, quantityFromFileName } = globalScope.NestHelpers;
    state.partFitWarnings = Array.isArray(state.partFitWarnings) ? state.partFitWarnings : [];

    function fitWarningForFile(fileId) {
      const matches = state.partFitWarnings.filter(warning => warning?.fileId === fileId);
      if (!matches.length) return null;
      return {
        count: matches.length,
        message: matches.map(warning => warning.message).filter(Boolean).join('\n'),
      };
    }

    // Nesting outline of the file's largest visible shape, drawn in the tile's
    // own color (currentColor), or the plain "DXF" label while still parsing.
    function fileThumbnail(file) {
      const shapes = (file.shapes || []).filter(shape => shape.visible !== false && shape.pathData
        && shape.bbox?.w > 0 && shape.bbox?.h > 0);
      if (!shapes.length) return 'DXF';
      const shape = shapes.reduce((a, b) => (b.bbox.w * b.bbox.h > a.bbox.w * a.bbox.h ? b : a));
      const pad = Math.max(shape.bbox.w, shape.bbox.h) * 0.06;
      return `<svg class="file-thumb" viewBox="${-pad} ${-pad} ${shape.bbox.w + pad * 2} ${shape.bbox.h + pad * 2}" aria-hidden="true">`
        + `<path d="${shape.pathData}" fill="currentColor" fill-opacity="0.18" fill-rule="${shape.fillRule || 'evenodd'}"`
        + ` stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
    }

    // Tints each file's DXF tile with the color its parts get on the canvas.
    // Cheap enough to rerun on every theme or settings change without
    // rebuilding the list. With "Color parts by source" off, tiles go back to
    // the neutral accent style, matching the single-color canvas.
    function syncFileColors() {
      const { assignFileColors, colorForFile } = globalScope.NestPartColors;
      assignFileColors(state.files);
      const enabled = state.settings?.colorPartsBySource !== false;
      const theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      dom.fileList.querySelectorAll('.file-item[data-file-id]').forEach(li => {
        const icon = li.querySelector('.file-icon');
        if (!icon) return;
        const file = state.files.find(entry => entry.id === li.dataset.fileId);
        const color = enabled ? colorForFile(file, theme) : null;
        icon.classList.toggle('part-tinted', !!color);
        icon.style.setProperty('--part-fill', color ? color.fill : '');
        icon.style.setProperty('--part-stroke', color ? color.stroke : '');
      });
    }

    // The one visible shape whose quantity the sidebar stepper edits. Files
    // with several shapes keep a read-only total (their quantities are per
    // shape, edited in the preview); files still parsing have no shapes yet,
    // and a quantity set then would be dropped once the shapes load.
    function steppableShape(file) {
      if (!Array.isArray(file?.shapes)) return null;
      const visible = file.shapes.filter(shape => shape.visible !== false);
      return visible.length === 1 ? visible[0] : null;
    }

    // Quantity edits fire often (holding + repeats every 70 ms), so the
    // cutout preparation they invalidate is told once things settle. The
    // parts-changed event is cheap and goes out at once, so the out-of-date
    // banner and the totals row keep up with every step.
    let cutoutNotifyTimer = null;
    function notifyQtyChanged() {
      updateTotals();
      window.dispatchEvent(new CustomEvent('nest-parts-changed'));
      clearTimeout(cutoutNotifyTimer);
      cutoutNotifyTimer = setTimeout(() => window.dispatchEvent(new CustomEvent('nest-cutout-input-changed')), 250);
    }

    // "7 files · 612 parts" under the list, the count right-aligned with the
    // quantity column so it reads as the column's sum.
    function updateTotals() {
      const totals = dom.partsTotals;
      if (!totals) return;
      totals.hidden = state.files.length === 0;
      if (totals.hidden) return;
      totals.querySelector('.parts-totals-files').textContent = t('history.fileCount', { count: state.files.length });
      totals.querySelector('.parts-totals-count').textContent = t('history.partCount', { count: totalPartCount(state.files) });
    }

    // Wires one row's quantity control (see qty-stepper.js). Edits update the
    // row in place rather than rebuilding the list.
    function bindQtyStepper(li, file) {
      return window.NestQtyStepper.bind(li, {
        get: () => steppableShape(file)?.qty || 1,
        set: qty => {
          const shape = steppableShape(file);
          if (!shape) return;
          shape.qty = qty;
          file.qty = effectiveFileQty(file);
          schedulePersistJobState();
          notifyQtyChanged();
        },
        label: t('preview.quantityFor', { name: file.name }),
        onLeave: () => li.focus(),
      });
    }

    // Keyboard: the list is one Tab stop (the last-used row); arrows move
    // between rows, Enter or Space opens the preview, and typing a digit
    // starts editing that row's quantity. Tab from a row walks through the
    // quantity fields.
    let activeRowId = null;
    function setActiveRow(li, { focus = false } = {}) {
      dom.fileList.querySelectorAll('.file-item').forEach(row => { row.tabIndex = row === li ? 0 : -1; });
      activeRowId = li?.dataset.fileId || null;
      if (focus) li?.focus();
    }

    function bindRowKeys(li, file) {
      li.addEventListener('focus', () => setActiveRow(li));
      li.addEventListener('keydown', event => {
        if (event.target !== li || event.altKey || event.ctrlKey || event.metaKey) return;
        const rows = [...dom.fileList.querySelectorAll('.file-item')];
        const index = rows.indexOf(li);
        const target = { ArrowDown: rows[index + 1], ArrowUp: rows[index - 1], Home: rows[0], End: rows[rows.length - 1] }[event.key];
        if (target !== undefined) {
          event.preventDefault();
          event.stopPropagation();
          if (target) setActiveRow(target, { focus: true });
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          window.openDXFPreview?.(file.id, file.name);
        } else if (/^[0-9]$/.test(event.key)) {
          const stepper = li.qtyStepper;
          if (!stepper) return;
          event.preventDefault();
          stepper.typeDigit(event.key);
        }
      });
    }

    // Picture engraved on this part in G-code exports (shared/engrave-image.js).
    // The button shows the picture once there is one.
    const PREVIEW_URL = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;
    function engraveImageButton(file) {
      const image = file.engraveImage;
      const title = image ? t('images.partHas', { name: image.name }) : t('images.add');
      const inner = image && PREVIEW_URL.test(image.preview || '')
        ? `<img src="${image.preview}" alt="">`
        : `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <rect x="1.5" y="2.5" width="11" height="9" rx="1.5" stroke="currentColor" stroke-width="1.2"/>
              <circle cx="5" cy="5.8" r="1.1" fill="currentColor"/>
              <path d="M2 10.5l3.2-3 2.3 2 2-1.6 2.5 2.4" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
            </svg>`;
      return `<button type="button" class="file-image${image ? ' has-image' : ''}" title="${escapeHtml(title)}" aria-label="${escapeHtml(`${title}: ${file.name}`)}">${inner}</button>`;
    }

    async function chooseEngraveImage(file, button) {
      if (!window.electronAPI?.chooseEngraveImage) return;
      const rect = button.getBoundingClientRect();
      const result = await window.electronAPI.chooseEngraveImage({ hasImage: !!file.engraveImage, x: rect.left, y: rect.bottom + 4 });
      if (!result) return;
      if (result.error) {
        showMessage('warning', result.error);
        return;
      }
      let image = result.remove ? null : result.place ? { ...file.engraveImage } : result.image;
      // A new picture, or Place…, opens the placement screen on the part's
      // largest shape; cancelling it keeps the part as it was.
      const shape = (file.shapes || []).filter(entry => entry.visible !== false && entry.polygonPoints?.length >= 3)
        .reduce((a, b) => (!a || b.bbox?.w * b.bbox?.h > a.bbox?.w * a.bbox?.h ? b : a), null);
      if (image && shape && globalScope.NestImagePlacement) {
        const placement = await globalScope.NestImagePlacement.open({ shape, image });
        if (!placement) return;
        image = { ...image, placement };
      }
      file.engraveImage = image;
      // The layout on screen and its export use the parts as last nested:
      // they get the picture too, so no new run is needed.
      const exports = Object.values(state.lastPlacementExportItems || {});
      // Parts nested in another part's holes travel inside that part.
      for (const item of [...exports, ...exports.flatMap(host => (host?.cutout_children || []).map(child => child?.export))]) {
        if (item?.source_file_id !== file.id) continue;
        if (file.engraveImage) item.engrave_image = { ...file.engraveImage };
        else delete item.engrave_image;
      }
      renderFiles();
      schedulePersistJobState();
      onEngraveImagesChanged();
    }

    // Rebuilds the DXF files sidebar so it matches current state.
    // Shows each file's shape count, size, and total qty, wires up the ✕ remove buttons,
    // and disables the Clear button when the list is empty.
    function renderFiles() {
      // Keep keyboard focus on the same row (or its quantity) across rebuilds,
      // e.g. after applying the preview or a language change.
      const focused = dom.fileList.contains(document.activeElement) ? document.activeElement : null;
      const focusedRowId = focused?.closest('.file-item')?.dataset.fileId || null;
      const focusedQty = !!focused?.classList.contains('qty-stepper-input');
      dom.fileList.innerHTML = '';
      if (dom.clearFilesBtn) dom.clearFilesBtn.disabled = state.files.length === 0;
      state.files.forEach(f => {
        const fitWarning = fitWarningForFile(f.id);
        const shapeCount = Array.isArray(f.shapes)
          ? f.shapes.filter(shape => shape.visible !== false).length
          : 0;
        const shapeLabel = t('parts.shapeCount', { count: shapeCount });
        const li = document.createElement('li');
        li.className = `file-item${fitWarning ? ' part-fit-error' : ''}`;
        li.dataset.fileId = f.id;
        li.tabIndex = -1;
        if (fitWarning) {
          li.setAttribute('aria-invalid', 'true');
          li.setAttribute('aria-label', `${f.name}. ${fitWarning.message}`);
        }
        // Several visible shapes: the total opens the preview, where each
        // shape's quantity is set. Still parsing: a plain number.
        // The number always sits flush right and never moves: the controls
        // that appear on hover or focus (− | + for one shape, an "edit per
        // shape" chip for several) open to its left, over the end of the name.
        const qtyChars = String(effectiveFileQty(f)).length;
        const qtyMarkup = steppableShape(f) ? window.NestQtyStepper.markup(effectiveFileQty(f)) : shapeCount > 1 ? `
          <button type="button" class="file-qty-open" style="--qty-chars:${qtyChars}">
            <span class="file-qty-edit" aria-hidden="true">
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                <path d="M4.5 3h6M4.5 6h6M4.5 9h6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
                <circle cx="1.8" cy="3" r=".9" fill="currentColor"/>
                <circle cx="1.8" cy="6" r=".9" fill="currentColor"/>
                <circle cx="1.8" cy="9" r=".9" fill="currentColor"/>
              </svg>
            </span>
            ${effectiveFileQty(f)}
          </button>` : `
          <div class="file-qty-total" style="--qty-chars:${qtyChars}">${effectiveFileQty(f)}</div>`;
        li.innerHTML = `
          <div class="file-icon">${fileThumbnail(f)}</div>
          <div class="file-info">
            <div class="file-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}${fitWarning ? `
              <span class="fit-pill" role="status">${t('parts.tooLarge')}</span>` : ''}</div>
            <div class="file-size">${shapeLabel} · ${formatBytes(f.size)}</div>
          </div>
          ${qtyMarkup}
          ${engraveImageButton(f)}
          <button class="file-remove" data-id="${f.id}" title="${t('common.remove')}">
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <path d="M9 1L1 9M1 1l8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
            </svg>
          </button>`;
        const fitPill = li.querySelector('.fit-pill');
        if (fitPill) fitPill.title = fitWarning.message;
        const openButton = li.querySelector('.file-qty-open');
        if (openButton) {
          const hint = t('parts.editShapeQuantities');
          openButton.title = hint;
          openButton.setAttribute('aria-label', `${hint}: ${f.name}`);
        }
        li.qtyStepper = bindQtyStepper(li, f);
        li.querySelector('.file-image')?.addEventListener('click', event => {
          event.stopPropagation();
          chooseEngraveImage(f, event.currentTarget);
        });
        bindRowKeys(li, f);
        li.addEventListener('click', e => {
          if (!e.target.closest('.file-remove, .file-image')) {
            if (window.openDXFPreview) window.openDXFPreview(f.id, f.name);
          }
        });

        dom.fileList.appendChild(li);
      });

      dom.fileList.querySelectorAll('.file-remove').forEach(btn => {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          state.files = state.files.filter(x => x.id !== btn.dataset.id);
          renderFiles();
          schedulePersistJobState();
        });
      });

      const rows = [...dom.fileList.querySelectorAll('.file-item')];
      const activeRow = rows.find(row => row.dataset.fileId === (focusedRowId || activeRowId)) || rows[0] || null;
      setActiveRow(activeRow);
      if (focusedRowId && activeRow) (focusedQty && activeRow.querySelector('.qty-stepper-input') || activeRow).focus();

      syncFileColors();
      updateTotals();
      dom.dropZone.style.display = 'flex';
      window.dispatchEvent(new CustomEvent('nest-parts-changed'));
      window.dispatchEvent(new CustomEvent('nest-cutout-input-changed'));
    }

    function setFitWarnings(warnings = []) {
      state.partFitWarnings = Array.isArray(warnings) ? warnings.filter(warning => warning?.fileId) : [];
      renderFiles();
      if (!state.partFitWarnings.length) return;
      requestAnimationFrame(() => {
        dom.fileList.querySelector('.part-fit-error')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    }

    // Accepts an array of file objects and adds them to state, skipping duplicates by name.
    // Kicks off background DXF parsing for each new file so shapes are ready before the user runs nesting.
    function addFiles(fileObjs) {
      const newlyAdded = [];
      fileObjs.forEach(f => {
        if (!state.files.find(x => x.name === f.name)) {
          const file = {
            id: uid(),
            name: f.name,
            size: f.size || 0,
            path: f.path || null,
            bookmark: f.bookmark || null,
            // "…-qty4.dxf" starts at 4. Parsing copies the file quantity to
            // each sketch, so a multi-sketch file means four of every sketch.
            qty: quantityFromFileName(f.name) || 1,
          };
          state.files.push(file);
          newlyAdded.push(file);
        }
      });
      if (newlyAdded.length === 0) return;
      renderFiles();
      schedulePersistJobState();
      newlyAdded.forEach(file => {
        void hydrateFileShapesForList(file, () => {
          renderFiles();
          schedulePersistJobState({ whenIdle: true });
        });
      });
    }

    // Removes a single file from state by its ID and refreshes the list.
    // Returns true when a file was actually found and removed, so callers can decide whether to persist.
    function removeJobFileById(fileId) {
      if (!fileId) return false;
      const before = state.files.length;
      state.files = state.files.filter(file => file.id !== fileId);
      if (state.files.length !== before) {
        renderFiles();
        return true;
      }
      return false;
    }

    // Wires the Clear-all button and the Add-file button to their respective actions.
    // In Electron the Add-file button opens the native file picker; in the browser it loads three demo files.
    function bind() {
      dom.clearFilesBtn?.addEventListener('click', () => {
        if (!state.files.length) return;
        state.files = [];
        renderFiles();
        schedulePersistJobState();
      });

      dom.addFileBtn.addEventListener('click', async () => {
        if (window.electronAPI) {
          const files = await window.electronAPI.openFileDialog();
          addFiles(files);
        } else {
          addFiles([
            { name: 'bracket_L.dxf', size: 14200 },
            { name: 'panel_A.dxf', size: 28400 },
            { name: 'gusset_01.dxf', size: 9100 },
          ]);
        }
      });
    }

    return {
      renderFiles,
      syncFileColors,
      addFiles,
      removeJobFileById,
      setFitWarnings,
      bind,
    };
  }

  globalScope.NestFilesPane = { createFilesPane };
})(window);
