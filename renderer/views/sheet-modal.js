'use strict';

/**
 * Add / Edit Sheet dialog for the automatic sheet. Same model and building
 * blocks as setup assistant step 3: a live preview (onboarding-stage.js),
 * Width × Length fields and a length-optimization toggle. The Predefined /
 * Unlimited switch is hidden here: the Sheets "+" menu offers each mode as
 * its own entry ("Sheet by size", "Unlimited sheet") and opens the dialog in
 * that mode (openSheetEditor's `mode`).
 *
 * By size, the dialog also sets how many sheets: a quantity (the default
 * from the "+" menu) or "Add sheets as needed" (the automatic sheet, count
 * calculated). A sheet with a quantity is saved as a sheet on hand by size
 * (sheet-stock.js): used first, counted down on export, and without length
 * optimization. Only one sheet can be added as needed: next to one, turning
 * the switch on says that Save replaces it. Sheets on hand by size are edited
 * here too (openStockSheet).
 *
 * The hidden #sheetWidthMode select remains the source of truth:
 *   predefined, toggle off → "fixed"
 *   predefined, toggle on  → "max"
 *   unlimited              → "unlimited"
 *
 * Naming follows the sheet model: `sheet.width` / #sheetWidth is the length
 * along the strip (null when unlimited), `sheet.height` / #sheetHeight is the
 * material width across it.
 */
(function defineSheetModal(globalScope) {
  const DEFAULT_WIDTH_MM = 1250;
  const DEFAULT_LENGTH_MM = 3000;
  // Standard 4 × 8 ft stock, so imperial users don't get 49.21 × 118.11 in.
  const IMPERIAL_DEFAULT_WIDTH_MM = 48 * 25.4;
  const IMPERIAL_DEFAULT_LENGTH_MM = 96 * 25.4;

  function createSheetModal({ state, dom, schedulePersistJobState, renderSheets, materialPicker, getStock = () => null }) {
    const i18n = globalScope.NestI18n;
    const t = i18n.t;
    const tf = (key, fallback, vars) => {
      const translated = t(key, vars || {});
      return translated && translated !== key ? translated : fallback;
    };
    const {
      resolveMeasurementSystem,
      unitLabel,
      fromDisplayLength,
      formatInputLength,
      formatLength,
      formatDimensions,
    } = globalScope.NestUnits;

    const setupEl = document.getElementById('sheetSetup');
    const modeSeg = document.getElementById('sheetModeSeg');
    const modeBtns = Array.from(modeSeg.querySelectorAll('.ob-seg-btn[data-mode]'));
    const optCheck = document.getElementById('sheetAllowLengthOpt');
    const titleEl = document.getElementById('sheetModalTitle');
    const removeBtn = document.getElementById('removeSheet');
    const asNeeded = document.getElementById('sheetAsNeeded');
    const asNeededHint = document.getElementById('sheetAsNeededHint');
    const quantityInput = document.getElementById('sheetQuantity');
    const kindIcon = document.getElementById('sheetKindIcon');
    // The sheet on hand being edited (by size), else null.
    let editingStockId = null;
    // The automatic sheet was opened by a "+" menu entry, not its list row.
    let fromMenu = false;
    const stage = globalScope.NestOnboardingStage.create({
      scene: document.getElementById('sheetStageScene'),
      badge: document.getElementById('sheetStageBadge'),
      badgeText: document.getElementById('sheetStageBadgeText'),
      t: tf,
    });

    // Last valid values in mm, so an empty or half-typed field never
    // collapses the preview.
    const dims = { width: DEFAULT_WIDTH_MM, length: DEFAULT_LENGTH_MM };

    function measurementSystem() {
      return resolveMeasurementSystem(state.settings?.measurementSystem);
    }

    function setLengthInput(input, mm) {
      input.value = formatInputLength(mm, measurementSystem(), { imperialPrecision: 2 });
    }

    function readLengthInput(input) {
      return fromDisplayLength(input.value, measurementSystem());
    }

    function formatForStage(mm, { approx = false } = {}) {
      const system = measurementSystem();
      if (approx) {
        const v = system === 'imperial' ? Math.round((mm / 25.4) * 2) / 2 : Math.round(mm / 10) * 10;
        return `≈ ${globalScope.NestUnits.localNumber(v)} ${unitLabel(system)}`;
      }
      return `${globalScope.NestUnits.localNumber(formatInputLength(mm, system, { imperialPrecision: 2 }))} ${unitLabel(system)}`;
    }

    function setDimensions(widthMm, lengthMm) {
      dims.width = widthMm;
      dims.length = lengthMm;
      setLengthInput(dom.sheetHeight, widthMm);
      setLengthInput(dom.sheetWidth, lengthMm);
    }

    function setWidthMode(mode) {
      dom.sheetWidthMode.value = mode;
      if (typeof dom.sheetWidthMode._syncCustomSelect === 'function') dom.sheetWidthMode._syncCustomSelect();
      updateSheetModeControls();
    }

    function pushStage() {
      const mode = dom.sheetWidthMode.value;
      stage.update({
        mode: mode === 'unlimited' ? 'unlimited' : 'predefined',
        opt: mode === 'max' && !isLimited(),
        width: dims.width,
        length: dims.length,
        spacing: Number(state.settings?.partSpacing) || 0,
      });
    }

    // Resets the form to workspace defaults and clears the editing ID, so a
    // subsequent confirm creates a new sheet instead of overwriting one.
    function resetSheetForm() {
      state.editingSheetId = null;
      editingStockId = null;
      asNeeded.checked = true;
      quantityInput.value = '1';
      setWidthMode(state.settings?.defaultSheetWidthMode || 'fixed');
      const imperial = measurementSystem() === 'imperial';
      setDimensions(
        state.settings?.defaultSheetHeight || (imperial ? IMPERIAL_DEFAULT_WIDTH_MM : DEFAULT_WIDTH_MM),
        state.settings?.defaultSheetLength || (imperial ? IMPERIAL_DEFAULT_LENGTH_MM : DEFAULT_LENGTH_MM),
      );
      materialPicker.set({ material: state.settings?.material || '' });
      dom.confirmSheet.textContent = t('sheet.add');
      if (removeBtn) removeBtn.hidden = true;
      pushStage();
    }

    // Puts the dialog in the mode a "+" menu entry asked for. Predefined
    // keeps the length optimization the sheet already had.
    function applyMode(mode) {
      if (mode === 'unlimited') setWidthMode('unlimited');
      else if (mode === 'predefined' && dom.sheetWidthMode.value === 'unlimited') setWidthMode(optCheck.checked ? 'max' : 'fixed');
    }

    function isLimited() {
      return dom.sheetWidthMode.value !== 'unlimited' && !asNeeded.checked;
    }

    // The other sheet already added as needed, if any. Only one is
    // supported: switching this one to "as needed" replaces it on Save, as
    // "Unlimited sheet" in the "+" menu does.
    function otherAutomatic() {
      return state.sheets.find(sheet => sheet.id !== state.editingSheetId) || null;
    }

    function sheetSizeLabel(sheet) {
      const system = measurementSystem();
      return sheet.widthMode === 'unlimited'
        ? `${formatLength(sheet.height, { system, includeUnit: false })} × ${t('sheet.unlimited')} ${unitLabel(system)}`
        : formatDimensions(sheet.height, sheet.width, { system });
    }

    // Reflects the count switch: the quantity field, the optimization switch
    // (gone with a limit), the hint (which says when Save will replace the
    // other automatic sheet), the help line and the preview.
    function syncCount() {
      const other = otherAutomatic();
      const replacing = !!other && asNeeded.checked;
      asNeededHint.textContent = replacing
        ? t('sheet.asNeededReplaces', { size: sheetSizeLabel(other) })
        : t('sheet.asNeededHint');
      asNeededHint.classList.toggle('is-warning', replacing);
      renderLimited();
      renderHelp();
      pushStage();
    }

    // Limited or not, on the form and on the title's icon (as the row it
    // makes will look in the Sheets list).
    function renderLimited() {
      const limited = isLimited();
      setupEl.dataset.limited = limited ? 'on' : 'off';
      if (kindIcon) kindIcon.dataset.kind = limited ? 'count' : 'auto';
    }

    function renderHelp() {
      const mode = dom.sheetWidthMode.value;
      if (mode === 'unlimited') dom.sheetModeHelp.textContent = t('sheet.unlimitedHelp');
      else if (isLimited()) dom.sheetModeHelp.textContent = t('sheet.limitedHelp');
      else if (mode === 'max') dom.sheetModeHelp.textContent = t('sheet.maxHelp');
      else dom.sheetModeHelp.textContent = t('sheet.fixedHelp');
    }

    // Adding is named by the sheet's kind, as the stock sheet dialogs are,
    // and so is a "+" menu entry that turns the automatic sheet into its
    // kind (fromMenu); editing from the Sheets list says so.
    function renderTitle() {
      if (!titleEl) return;
      if ((state.editingSheetId && !fromMenu) || editingStockId) titleEl.textContent = tf('sheet.editTitle', 'Edit Sheet');
      else titleEl.textContent = dom.sheetWidthMode.value === 'unlimited' ? t('stock.unlimited') : t('stock.bySize');
    }

    // The form is filled with its transitions off (switch knobs, the rows
    // that fold away), so it opens already in its state instead of sliding
    // there from the last time the dialog was open.
    function prepareForm() {
      dom.sheetModal.classList.add('sheet-preparing');
    }

    function showDialog() {
      void dom.sheetModal.offsetWidth; // settle the form's styles untransitioned
      dom.sheetModal.classList.remove('sheet-preparing');
      dom.sheetModal.classList.add('open');
      stage.snap();
      stage.start();
      stage.replay();
    }

    // Opens in add mode (defaults, or `size` {width, height} in mm when
    // given) or edit mode (pre-filled from a sheet), in `mode` ('predefined'
    // or 'unlimited') when given. Only one automatic
    // sheet is supported: next to one, "Unlimited sheet" edits it into a
    // strip, and "Sheet by size" adds sheets with a quantity.
    function openSheetEditor(sheetId = null, { mode, size } = {}) {
      prepareForm();
      fromMenu = false;
      if (!sheetId && state.sheets.length >= 1) {
        if (mode === 'unlimited') {
          sheetId = state.sheets[0].id;
          fromMenu = true;
        } else if (mode !== 'predefined') return;
      }
      if (!sheetId) {
        resetSheetForm();
        if (size?.width > 0 && size?.height > 0) setDimensions(size.height, size.width);
        applyMode(mode);
        // "Sheet by size" starts with a quantity; the list's "Automatic
        // sheet" (no mode) is added as needed.
        if (mode === 'predefined') asNeeded.checked = false;
        syncCount();
        renderTitle();
        showDialog();
        return;
      }

      const sheet = state.sheets.find(entry => entry.id === sheetId);
      if (!sheet) return;

      state.editingSheetId = sheet.id;
      editingStockId = null;
      asNeeded.checked = true;
      quantityInput.value = '1';
      setWidthMode(sheet.widthMode || 'fixed');
      setDimensions(sheet.height ?? DEFAULT_WIDTH_MM, sheet.width ?? (state.settings?.defaultSheetLength || DEFAULT_LENGTH_MM));
      materialPicker.set(sheet);
      // From the "+" menu it reads as adding that kind of sheet, which takes
      // the automatic sheet's place (one is supported).
      dom.confirmSheet.textContent = fromMenu ? t('sheet.add') : t('sheet.save');
      if (removeBtn) removeBtn.hidden = fromMenu;
      applyMode(mode);
      syncCount();
      renderTitle();
      pushStage();
      showDialog();
    }

    // A sheet on hand by size, in this dialog with its quantity.
    function openStockSheet(id) {
      const sheet = state.stockSheets?.find(entry => entry.id === id && entry.kind === 'size');
      if (!sheet) return;
      prepareForm();
      state.editingSheetId = null;
      editingStockId = sheet.id;
      fromMenu = false;
      asNeeded.checked = false;
      quantityInput.value = String(sheet.quantity || 1);
      optCheck.checked = false;
      setWidthMode('fixed');
      setDimensions(sheet.height, sheet.width);
      materialPicker.set(sheet);
      dom.confirmSheet.textContent = t('sheet.save');
      if (removeBtn) removeBtn.hidden = false;
      syncCount();
      renderTitle();
      showDialog();
    }

    // Leaves the form as it is: resetting it here flipped the controls (e.g.
    // the length-optimization switch) back to defaults during the fade-out.
    // Every open fills the form again (add resets it, edit loads the sheet).
    function closeSheetDialog() {
      stage.stop();
      dom.sheetModal.classList.remove('open');
      state.editingSheetId = null;
      editingStockId = null;
    }

    // Removes the automatic sheet: the sheets on hand (if any) become the
    // whole stock, in the material this sheet had.
    function removeSheet() {
      if (editingStockId) {
        const id = editingStockId;
        closeSheetDialog();
        getStock()?.removeSheets([id]);
        return;
      }
      const sheet = state.sheets.find(entry => entry.id === state.editingSheetId);
      if (!sheet) return;
      state.stockMaterial = sheet.material || '';
      state.sheets = state.sheets.filter(entry => entry.id !== sheet.id);
      closeSheetDialog();
      renderSheets();
      schedulePersistJobState();
    }

    // Reflects the select's mode on the switch, the optimization toggle,
    // the length field (∞ in unlimited), the help line and the preview.
    function updateSheetModeControls() {
      const mode = dom.sheetWidthMode.value;
      const uiMode = mode === 'unlimited' ? 'unlimited' : 'predefined';

      modeSeg.dataset.active = uiMode;
      modeBtns.forEach(btn => {
        btn.setAttribute('aria-selected', btn.dataset.mode === uiMode ? 'true' : 'false');
      });
      setupEl.dataset.mode = uiMode;
      setupEl.dataset.opt = mode === 'max' ? 'on' : 'off';
      // Unlimited hides the toggle; leave it as-is so switching back to
      // Predefined restores the user's choice.
      if (mode !== 'unlimited') optCheck.checked = mode === 'max';
      dom.sheetWidth.disabled = uiMode === 'unlimited';
      renderLimited();
      renderHelp();

      pushStage();
    }

    function syncUnits() {
      const system = measurementSystem();
      const label = unitLabel(system);
      document.querySelectorAll('#sheetModal [data-sheet-length-unit]').forEach(node => {
        node.textContent = label;
      });
      const step = system === 'imperial' ? '0.001' : '1';
      [dom.sheetWidth, dom.sheetHeight].forEach(input => {
        input.step = step;
        input.min = step;
      });
      stage.setFormatter(formatForStage);
      setLengthInput(dom.sheetHeight, dims.width);
      setLengthInput(dom.sheetWidth, dims.length);
    }

    function onDimInput(key, input) {
      const mm = readLengthInput(input);
      if (!Number.isFinite(mm) || mm <= 0) return;
      dims[key] = mm;
      pushStage();
    }

    function bind() {
      // The sidebar's "+" (sheets-pane.js) opens this dialog or the menu of
      // sheets on hand.
      removeBtn?.addEventListener('click', removeSheet);
      dom.closeSheet.addEventListener('click', closeSheetDialog);
      dom.cancelSheet.addEventListener('click', closeSheetDialog);

      dom.sheetWidthMode.addEventListener('change', updateSheetModeControls);
      modeBtns.forEach(btn => {
        btn.addEventListener('click', () => {
          if (btn.dataset.mode === 'unlimited') setWidthMode('unlimited');
          else setWidthMode(optCheck.checked ? 'max' : 'fixed');
        });
      });
      optCheck.addEventListener('change', () => setWidthMode(optCheck.checked ? 'max' : 'fixed'));
      asNeeded.addEventListener('change', syncCount);
      quantityInput.addEventListener('blur', () => { quantityInput.value = String(readQuantity()); });

      dom.sheetHeight.addEventListener('input', () => onDimInput('width', dom.sheetHeight));
      dom.sheetWidth.addEventListener('input', () => onDimInput('length', dom.sheetWidth));
      [dom.sheetHeight, dom.sheetWidth].forEach(input => {
        input.addEventListener('blur', () => {
          setLengthInput(dom.sheetHeight, dims.width);
          setLengthInput(dom.sheetWidth, dims.length);
        });
      });

      globalScope.addEventListener('nest-language-changed', () => {
        renderTitle();
        syncCount();
        stage.refreshTranslations();
      });

      dom.confirmSheet.addEventListener('click', async () => {
        const mode = dom.sheetWidthMode.value;
        const w = mode === 'unlimited' ? null : readLengthInput(dom.sheetWidth);
        const h = readLengthInput(dom.sheetHeight);
        const material = materialPicker.get();
        if (!h || (mode !== 'unlimited' && !w)) return;

        // With a quantity: a sheet on hand by size. An automatic sheet
        // given a limit becomes one.
        if (isLimited()) {
          const stockApi = getStock();
          if (!stockApi) return;
          const automaticId = state.editingSheetId;
          const id = editingStockId;
          const quantity = readQuantity();
          closeSheetDialog();
          if (automaticId) {
            state.sheets = state.sheets.filter(sheet => sheet.id !== automaticId);
            schedulePersistJobState();
          }
          await stockApi.putBySize({ id, width: w, height: h, quantity, ...material });
          renderSheets();
          return;
        }

        const sheetData = { width: w, height: h, widthMode: mode, ...material };

        // A sheet on hand switched to "as needed" becomes the automatic
        // sheet, in place of the one there was (the hint said so).
        if (editingStockId) {
          const id = editingStockId;
          closeSheetDialog();
          state.sheets = [{ id: globalScope.NestHelpers.uid(), ...sheetData }];
          schedulePersistJobState();
          await getStock()?.removeSheets([id]);
          renderSheets();
          return;
        }

        if (state.editingSheetId) {
          state.sheets = state.sheets.map(sheet =>
            sheet.id === state.editingSheetId ? { ...sheet, ...sheetData } : sheet
          );
        } else {
          // Replaces the automatic sheet there was, as the hint said.
          state.sheets = [{ id: globalScope.NestHelpers.uid(), ...sheetData }];
        }
        renderSheets();
        closeSheetDialog();
        schedulePersistJobState();
      });
    }

    function readQuantity() {
      const value = Math.trunc(Number(quantityInput.value));
      return Number.isFinite(value) ? Math.max(1, Math.min(999, value)) : 1;
    }

    return {
      openSheetEditor,
      openStockSheet,
      closeSheetDialog,
      updateSheetModeControls,
      syncUnits,
      bind,
    };
  }

  globalScope.NestSheetModal = { createSheetModal };
})(window);
