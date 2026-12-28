'use strict';

/**
 * Sheets on hand (shared/sheet-stock.js): an offcut, a sheet left from
 * another job or a smaller size bought in, added by size or from a DXF
 * outline with a quantity. They are saved between jobs and every nest
 * fills those in the job's material first, before the
 * automatic sheet (state.sheets[0]); without one, they are the only stock.
 *
 * This file keeps the list (state.stockSheets), the Add / Edit dialog
 * (#stockSheetModal), the fill before a run (nesting-service.js) and the
 * count-down after an export (export-service.js).
 */
(function defineSheetStockView(globalScope) {
  function createSheetStockView({ state, dom, materials: library, getSettings, schedulePersistJobState, renderSheets, showMessage }) {
    const t = globalScope.NestI18n.t;
    const stock = globalScope.NestSheetStock;
    const { resolveMeasurementSystem, unitLabel, fromDisplayLength, formatInputLength, formatDimensions } = globalScope.NestUnits;
    const api = () => window.electronAPI?.sheetStock;
    const byId = id => document.getElementById(id);
    const modal = byId('stockSheetModal');
    // The title tile's outlines, as the Sheets "+" menu draws them.
    const SIZE_ICON = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><rect x="1" y="2" width="12" height="10" rx="1.5" stroke="currentColor" stroke-width="1.5"/></svg>';
    const DXF_ICON = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M2.5 2h9A1.5 1.5 0 0 1 13 3.5V7H7v5H2.5A1.5 1.5 0 0 1 1 10.5v-7A1.5 1.5 0 0 1 2.5 2Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    const fields = {
      title: byId('stockSheetTitle'),
      kindIcon: byId('stockSheetKindIcon'),
      preview: byId('stockSheetPreview'),
      meta: byId('stockSheetMeta'),
      dims: byId('stockSheetDims'),
      width: byId('stockSheetWidth'),
      length: byId('stockSheetLength'),
      quantity: byId('stockSheetQuantity'),
      material: byId('stockSheetMaterial'),
      remove: byId('removeStockSheet'),
      confirm: byId('confirmStockSheet'),
    };
    // What the dialog is editing: { mode: 'add' | 'edit', sheet } where
    // sheet is a draft (a DXF one already has its outline).
    let draft = null;
    let returnFocus = null;
    const materialPicker = library.picker(fields.material, byId('stockSheetMaterialLink'));

    state.stockSheets = Array.isArray(state.stockSheets) ? state.stockSheets : [];

    function measurementSystem() {
      return resolveMeasurementSystem(state.settings?.measurementSystem);
    }

    // The job's material: the automatic sheet's when there is one, else the
    // one picked in the sheets header.
    function currentMaterial() {
      const sheet = state.sheets?.[0];
      if (sheet) return sheet.material || '';
      return state.stockMaterial ?? state.settings?.material ?? '';
    }

    // Filtering sheets on hand by the job's material is switched off for
    // now: every sheet is listed and used, whatever its material, and the
    // sidebar has no material picker. Set to true to bring both back (and
    // the dialog's material lock next to an automatic sheet).
    const FILTER_BY_MATERIAL = false;

    // The sheets on hand a nest in this job uses, in order.
    function sheetsInUse() {
      return FILTER_BY_MATERIAL ? stock.sheetsFor(state.stockSheets, currentMaterial()) : state.stockSheets || [];
    }

    const copiesInUse = () => sheetsInUse().reduce((sum, sheet) => sum + sheet.quantity, 0);

    // Materials the header menu offers when there is no automatic sheet.
    function materials() {
      const seen = new Map();
      [currentMaterial(), ...state.stockSheets.map(sheet => sheet.material)].forEach(material => {
        const key = stock.normalizeMaterial(material).toLowerCase();
        if (!seen.has(key)) seen.set(key, stock.normalizeMaterial(material));
      });
      return [...seen.values()];
    }

    function setMaterial(material) {
      state.stockMaterial = stock.normalizeMaterial(material);
      schedulePersistJobState?.();
      renderSheets();
    }

    async function load() {
      const result = await api()?.list?.().catch(() => null);
      if (result?.success) {
        state.stockSheets = result.sheets || [];
        renderSheets();
      }
    }

    // `quiet`: the sidebar already shows the change (the count stepper), so
    // the list is rebuilt only if the save fails, keeping the stepper focused.
    async function save(sheets, { previous = state.stockSheets, quiet = false } = {}) {
      state.stockSheets = stock.normalizeList(sheets);
      if (!quiet) renderSheets();
      if (!api()?.save) return true;
      const result = await api().save(state.stockSheets).catch(error => ({ success: false, error: error.message }));
      if (!result?.success) {
        state.stockSheets = previous;
        renderSheets();
        showMessage?.('warning', t('stock.failed', { message: result?.error || '' }));
        return false;
      }
      state.stockSheets = result.sheets || state.stockSheets;
      if (!quiet) renderSheets();
      return true;
    }

    // ── Dialog ─────────────────────────────────────────────────

    function sheetLabel(sheet) {
      return formatDimensions(sheet.height, sheet.width, { system: measurementSystem() });
    }

    function renderPreview() {
      const sheet = draft?.sheet;
      if (!sheet) return;
      const isDxf = sheet.kind === 'dxf';
      if (!isDxf) {
        const width = fromDisplayLength(fields.length.value, measurementSystem());
        const height = fromDisplayLength(fields.width.value, measurementSystem());
        if (width > 0 && height > 0) Object.assign(sheet, { width, height });
      }
      fields.preview.innerHTML = stock.thumbnailSvg(sheet, 96);
      const parts = [sheetLabel(sheet)];
      if (isDxf && sheet.name) parts.unshift(sheet.name);
      fields.meta.textContent = parts.join(' · ');
    }

    function showDialog(mode, sheet) {
      draft = { mode, sheet: { ...sheet } };
      const isDxf = sheet.kind === 'dxf';
      const system = measurementSystem();
      fields.title.textContent = mode === 'edit' ? t('stock.editTitle')
        : isDxf ? t('stock.fromDxf') : t('stock.bySize');
      if (fields.kindIcon) fields.kindIcon.innerHTML = isDxf ? DXF_ICON : SIZE_ICON;
      fields.confirm.textContent = mode === 'edit' ? t('sheet.save') : t('stock.add');
      fields.remove.hidden = mode !== 'edit';
      fields.dims.hidden = isDxf;
      modal.querySelectorAll('[data-stock-unit]').forEach(node => { node.textContent = unitLabel(system); });
      const step = system === 'imperial' ? '0.001' : '1';
      [fields.width, fields.length].forEach(input => { input.step = step; input.min = step; });
      fields.width.value = formatInputLength(sheet.height, system, { imperialPrecision: 2 });
      fields.length.value = formatInputLength(sheet.width, system, { imperialPrecision: 2 });
      fields.quantity.value = String(sheet.quantity || 1);
      // Next to an automatic sheet the job has one material, the main
      // sheet's: a different one here would only hide the new sheet.
      const locked = FILTER_BY_MATERIAL && !!state.sheets?.length;
      fields.material.disabled = locked;
      fields.material.closest('.ob-num')?.classList.toggle('is-locked', locked);
      fields.material.title = locked ? t('stock.materialFromMainHint') : '';
      materialPicker.set(locked ? state.sheets[0] : sheet);
      renderPreview();
      returnFocus = document.activeElement;
      modal.classList.add('open');
      (isDxf ? fields.quantity : fields.width).focus();
      (isDxf ? fields.quantity : fields.width).select?.();
    }

    function closeDialog() {
      modal.classList.remove('open');
      draft = null;
      if (returnFocus?.isConnected) returnFocus.focus();
      returnFocus = null;
    }

    function openBySize() {
      const automatic = state.sheets?.[0];
      const imperial = measurementSystem() === 'imperial';
      showDialog('add', {
        kind: 'size',
        width: automatic?.width > 0 ? Math.round(automatic.width / 2) : (imperial ? 48 * 25.4 : 1500),
        height: automatic?.height > 0 ? automatic.height : (imperial ? 48 * 25.4 : 1250),
        quantity: 1,
        material: currentMaterial(),
        materialId: automatic?.materialId,
      });
    }

    // Sheets by size open in the "Sheet by size" dialog (sheet-modal.js),
    // which sets their quantity; DXF sheets in this one.
    let sizeEditor = null;
    const setSizeEditor = open => { sizeEditor = open; };

    function openEditor(id) {
      const sheet = state.stockSheets.find(entry => entry.id === id);
      if (!sheet) return;
      if (sheet.kind === 'size' && sizeEditor) sizeEditor(id);
      else showDialog('edit', sheet);
    }

    // From the "Sheet by size" dialog: adds a sheet by size, or updates the
    // one with `id`.
    async function putBySize({ id = null, width, height, quantity = 1, material = '', materialId }) {
      const existing = id && state.stockSheets.find(entry => entry.id === id);
      let next;
      if (existing) {
        next = state.stockSheets.map(entry => (entry.id === id
          ? { ...entry, width, height, quantity, material: stock.normalizeMaterial(material), materialId } : entry));
      } else {
        const created = stock.sheetBySize({ width, height, quantity, material, materialId });
        if (!created) return false;
        next = [...state.stockSheets, created];
        setExpanded(true);
      }
      const saved = await save(next);
      if (saved) schedulePersistJobState?.();
      return saved;
    }

    // The largest closed contour of a drawing is the sheet; its holes and
    // the contours inside it are material already gone. `dropped` is a file
    // dropped on the Sheets section ({ name, path }); without it the file
    // picker opens.
    async function importDxf(dropped) {
      const file = dropped?.path ? dropped : (await window.electronAPI?.openFileDialog?.())?.[0];
      if (!file) return;
      try {
        const parsed = await window.electronAPI.parseDXF(file.path, file.bookmark || null);
        if (!parsed?.success) throw new Error(parsed?.error || file.name);
        const shapes = window.parseDXFToShapes(parsed.data, parsed.raw, getSettings())?.shapes || [];
        const ring = points => (points || []).map(point => [Number(point.x), Number(point.y)]);
        const contours = shapes.map(shape => ({
          outline: ring(shape.polygonPoints),
          holes: (shape.holes || []).map(hole => ring(hole.points)),
        }));
        const name = file.name.replace(/\.dxf$/i, '');
        if (!contours.length) throw new Error(t('stock.noContour', { name: file.name }));
        if (contours.some(c => c.holes.length > stock.MAX_VOIDS ||
            [c.outline, ...c.holes].some(r => r.length > stock.MAX_RING_POINTS + 1))) {
          throw new Error(t('stock.tooDetailed', { name: file.name }));
        }
        const sheet = stock.sheetFromContours({ name, contours, quantity: 1, material: currentMaterial() });
        if (!sheet) throw new Error(t('nesting.invalidGeometry'));
        showDialog('add', { ...sheet, materialId: state.sheets?.[0]?.materialId });
      } catch (error) {
        showMessage?.('warning', t('stock.failed', { message: error.message }));
      }
    }

    async function confirm() {
      if (!draft) return;
      const system = measurementSystem();
      const sheet = { ...draft.sheet };
      if (sheet.kind !== 'dxf') {
        const width = fromDisplayLength(fields.length.value, system);
        const height = fromDisplayLength(fields.width.value, system);
        const invalid = [[fields.width, height], [fields.length, width]].filter(([, value]) => !(value > 0));
        modal.querySelectorAll('.ob-num.invalid').forEach(node => node.classList.remove('invalid'));
        if (invalid.length) {
          invalid.forEach(([input]) => input.closest('.ob-num')?.classList.add('invalid'));
          invalid[0][0].focus();
          return;
        }
        Object.assign(sheet, { width, height });
      }
      sheet.quantity = Math.max(1, Math.min(stock.MAX_QUANTITY, Math.trunc(Number(fields.quantity.value)) || 1));
      Object.assign(sheet, materialPicker.get());
      let next;
      if (draft.mode === 'edit') {
        next = state.stockSheets.map(entry => (entry.id === sheet.id ? sheet : entry));
      } else {
        const created = sheet.kind === 'dxf'
          ? { ...sheet }
          : stock.sheetBySize({ width: sheet.width, height: sheet.height, quantity: sheet.quantity, material: sheet.material, materialId: sheet.materialId });
        if (!created) return;
        next = [...state.stockSheets, created];
        // Show the group the new sheet went into.
        setExpanded(true);
      }
      // Without an automatic sheet, the list shows the material picked in
      // the header: follow the sheet just added or edited.
      if (!state.sheets?.length) state.stockMaterial = sheet.material;
      closeDialog();
      if (await save(next)) schedulePersistJobState?.();
    }

    async function removeCurrent() {
      if (draft?.mode !== 'edit') return;
      const id = draft.sheet.id;
      closeDialog();
      await save(state.stockSheets.filter(entry => entry.id !== id));
    }

    // Settings changed a material's name: sheets linked to it show the new one.
    async function renameMaterials() {
      const next = library.rename(state.stockSheets);
      if (next) await save(next);
    }

    // The sidebar's "remove all sheets": the listed sheets on hand go.
    async function removeSheets(ids) {
      const gone = new Set(ids);
      if (!gone.size) return true;
      return save(state.stockSheets.filter(entry => !gone.has(entry.id)));
    }

    // ── Sidebar quantity stepper ───────────────────────────────

    const quantityOf = id => state.stockSheets.find(entry => entry.id === id)?.quantity || 1;

    // Steps change the list at once (the heading and the next nest see them)
    // and are saved together shortly after the last one; a failed save puts
    // back the list as it was before the first step.
    let quantityTimer = null;
    let beforeSteps = null;
    function setQuantity(id, quantity) {
      const next = Math.max(1, Math.min(stock.MAX_QUANTITY, Math.trunc(quantity) || 1));
      if (!state.stockSheets.some(entry => entry.id === id)) return;
      beforeSteps ??= state.stockSheets;
      state.stockSheets = state.stockSheets.map(entry => (entry.id === id ? { ...entry, quantity: next } : entry));
      clearTimeout(quantityTimer);
      quantityTimer = setTimeout(async () => {
        const previous = beforeSteps;
        beforeSteps = null;
        if (await save(state.stockSheets, { previous, quiet: true })) schedulePersistJobState?.();
      }, 600);
    }

    // ── Sidebar group state ────────────────────────────────────

    const EXPANDED_KEY = 'nest.stockExpanded';
    function isExpanded() {
      try { return globalScope.localStorage?.getItem(EXPANDED_KEY) !== '0'; } catch { return true; }
    }
    function setExpanded(open) {
      try { globalScope.localStorage?.setItem(EXPANDED_KEY, open ? '1' : '0'); } catch { /* private mode */ }
    }

    // ── Nesting and export ─────────────────────────────────────

    // Before a run (nesting-service.js): fills the sheets in use with the
    // engine's parts. Answers null at once when there are none, so a run
    // without sheets on hand waits on nothing.
    function fill(payload, { spacing = 0, margin = 0, timeLimitSeconds = 60, onProgress } = {}) {
      const sheets = sheetsInUse();
      if (!sheets.length || !api()?.fill) return null;
      return api().fill({ sheets, payload, spacing, margin, timeLimitSeconds }, onProgress).then(result => {
        if (!result?.success) {
          const error = new Error(result?.errorCode === 'CUTOUT_UNSUPPORTED'
            ? t('stock.engineMissing') : t('stock.fillFailed', { message: result?.error || '' }));
          throw error;
        }
        return result;
      });
    }

    function cancelFill() {
      api()?.cancel?.();
    }

    // After an export: every exported strip cut from a sheet on hand takes
    // one off its quantity; a sheet used up leaves the list.
    async function afterExport(geometry) {
      const used = {};
      (geometry?.strips || []).forEach(strip => {
        if (strip.stock_id) used[strip.stock_id] = (used[strip.stock_id] || 0) + 1;
      });
      const count = Object.values(used).reduce((sum, n) => sum + n, 0);
      if (!count) return '';
      const saved = await save(stock.consume(state.stockSheets, used));
      return saved ? t('stock.usedUp', { count }) : '';
    }

    function bind() {
      byId('closeStockSheet')?.addEventListener('click', closeDialog);
      byId('cancelStockSheet')?.addEventListener('click', closeDialog);
      fields.confirm?.addEventListener('click', confirm);
      fields.remove?.addEventListener('click', removeCurrent);
      [fields.width, fields.length].forEach(input => input?.addEventListener('input', () => {
        input.closest('.ob-num')?.classList.remove('invalid');
        renderPreview();
      }));
      modal?.addEventListener('keydown', event => {
        if (event.key === 'Escape') { event.preventDefault(); closeDialog(); }
        else if (event.key === 'Enter' && event.target.tagName === 'INPUT') { event.preventDefault(); confirm(); }
      });
      globalScope.NestHelpers.onBackdropClick(modal, closeDialog);
      globalScope.addEventListener('nest-language-changed', () => {
        if (draft) {
          fields.title.textContent = draft.mode === 'edit' ? t('stock.editTitle')
            : draft.sheet.kind === 'dxf' ? t('stock.fromDxf') : t('stock.bySize');
          fields.confirm.textContent = draft.mode === 'edit' ? t('sheet.save') : t('stock.add');
        }
      });
      load();
    }

    return {
      FILTER_BY_MATERIAL, bind, load, currentMaterial, sheetsInUse, copiesInUse, quantityOf, setQuantity, removeSheets, renameMaterials, putBySize, setSizeEditor, materials, setMaterial, sheetLabel,
      openBySize, openEditor, importDxf, closeDialog, isExpanded, setExpanded, fill, cancelFill, afterExport,
    };
  }

  globalScope.NestSheetStockView = { createSheetStockView };
})(window);
