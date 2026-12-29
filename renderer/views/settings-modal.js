'use strict';

(function defineSettingsModal(globalScope) {
  function createSettingsModal({ state, dom, onSettingsApplied, onProfilesSaved, enhanceSelects, contactSupport }) {
    const { SETTINGS_DEFAULTS, normalizeSettings } = globalScope.NestSettings;
    const {
      resolveMeasurementSystem,
      unitLabel,
      fromDisplayLength,
      formatInputLength,
    } = globalScope.NestUnits;
    const settingsFields = dom.settingsFields;
    const lengthSettingKeys = new Set(['partSpacing', 'kerf', 'sheetMargin']);
    const measurementSystemField = settingsFields.find(field => field.dataset.settingKey === 'measurementSystem');
    const currencyField = settingsFields.find(field => field.dataset.settingKey === 'costCurrency');
    if (currencyField) {
      for (const code of globalScope.NestSettings.COST_CURRENCIES) {
        const symbol = globalScope.NestUnits.currencySymbol(code);
        currencyField.add(new Option(symbol === code ? code : `${code} (${symbol})`, code));
      }
    }
    const sharedEdgesField = settingsFields.find(field => field.dataset.settingKey === 'favorSharedEdges');
    const exactFitField = settingsFields.find(field => field.dataset.settingKey === 'exactFitAssist');
    const strategyField = settingsFields.find(field => field.dataset.settingKey === 'multiSheetStrategy');
    const cutoutField = settingsFields.find(field => field.dataset.settingKey === 'allowCutoutNesting');
    const partSpacingField = settingsFields.find(field => field.dataset.settingKey === 'partSpacing');
    const kerfField = settingsFields.find(field => field.dataset.settingKey === 'kerf');
    const t = globalScope.NestI18n.t;
    const devOnlyRows = Array.from(document.querySelectorAll('[data-dev-only-setting]'));
    let isDevBuild = false;
    let dialogUnitSystem = resolveMeasurementSystem(SETTINGS_DEFAULTS.measurementSystem);

    // Reads the current value of a single settings field, normalising checkboxes to
    // booleans and number inputs to JS numbers so callers always get the right type.
    function settingFieldValue(field, unitSystem = dialogUnitSystem) {
      if (field.type === 'checkbox') return field.checked;
      if (field.type === 'number') {
        if (field.value === '') return '';
        const displayNumeric = Number(field.value);
        const numeric = lengthSettingKeys.has(field.dataset.settingKey)
          ? fromDisplayLength(displayNumeric, unitSystem)
          : displayNumeric;
        if (!Number.isFinite(numeric)) return '';
        if (lengthSettingKeys.has(field.dataset.settingKey)) return Math.max(0, numeric);
        const min = field.min === '' ? -Infinity : Number(field.min);
        const max = field.max === '' ? Infinity : Number(field.max);
        return Math.min(max, Math.max(min, numeric));
      }
      return field.value;
    }

    // Writes a value back to a settings form field, handling the checkbox/text distinction.
    // Silently skips fields whose key is not present in the provided settings object.
    function applySettingFieldValue(field, value, unitSystem = dialogUnitSystem) {
      if (value === undefined) return;
      if (field.type === 'checkbox') {
        field.checked = !!value;
        return;
      }
      field.value = lengthSettingKeys.has(field.dataset.settingKey)
        ? formatInputLength(value, unitSystem, field === kerfField ? { imperialPrecision: 5 } : {})
        : `${value}`;
      if (typeof field._syncCustomSelect === 'function') field._syncCustomSelect();
    }

    // Reads every [data-setting-key] field in the modal at once and returns them as a plain object.
    // Used before persisting so the saved data always reflects what the user currently sees in the form.
    function collectSettingsFromDialog() {
      const unitSystem = resolveMeasurementSystem(measurementSystemField?.value || 'auto');
      return settingsFields.reduce((acc, field) => {
        acc[field.dataset.settingKey] = settingFieldValue(field, unitSystem);
        return acc;
      }, {});
    }

    // Returns a fresh shallow copy of the built-in settings defaults.
    // Always returns a new object so callers cannot accidentally mutate the originals.
    function dialogDefaults() {
      return { ...SETTINGS_DEFAULTS };
    }

    function applyDevOnlyVisibility() {
      devOnlyRows.forEach(row => {
        row.hidden = !isDevBuild;
      });
    }

    function normalizeDialogSettings(settings) {
      const normalized = normalizeSettings(settings);
      if (!isDevBuild) {
        normalized.sketchContourMethod = SETTINGS_DEFAULTS.sketchContourMethod;
      }
      return normalized;
    }

    function updateLengthFieldPresentation() {
      const label = unitLabel(dialogUnitSystem);
      document.querySelectorAll('#settingsModal [data-length-unit]').forEach(node => {
        node.textContent = label;
      });
      settingsFields.forEach(field => {
        if (!lengthSettingKeys.has(field.dataset.settingKey)) return;
        if (field === kerfField) {
          field.step = dialogUnitSystem === 'imperial' ? '0.001' : '0.05';
          field.max = dialogUnitSystem === 'imperial' ? '0.787' : '20';
          return;
        }
        field.step = dialogUnitSystem === 'imperial' ? '0.001' : '0.5';
        // Inches are typed to 0.001 but stepped by 0.01 with − / +.
        field.dataset.stepperStep = dialogUnitSystem === 'imperial' ? '0.01' : '';
      });
    }

    // Populate the form on open and reset.
    function applySettingsToDialog(settings) {
      const preference = settings.measurementSystem || SETTINGS_DEFAULTS.measurementSystem;
      if (measurementSystemField) applySettingFieldValue(measurementSystemField, preference);
      dialogUnitSystem = resolveMeasurementSystem(preference);
      updateLengthFieldPresentation();
      settingsFields.forEach(field => {
        if (field === measurementSystemField) return;
        applySettingFieldValue(field, settings[field.dataset.settingKey], dialogUnitSystem);
        field.nestStepper?.refresh();
      });
      updateSharedEdgesAvailability();
      updateExactFitAvailability();
      if (cutoutField) cutoutField.disabled = state.supportsCutoutNesting === false;
      const cutoutHint = document.getElementById('cutoutUnavailableHint');
      if (cutoutHint) cutoutHint.hidden = state.supportsCutoutNesting !== false;
    }

    const generalKerf = () => Number(kerfField && settingFieldValue(kerfField)) || 0;

    // Shared edges only exist where parts can touch, so any positive spacing
    // makes the option inert. Instead of greying it out with the reason buried
    // in a tooltip, say so right under the control and offer the one-click fix.
    // A blank spacing field counts as 0, which is what normalizeSettings stores
    // for it, so clearing the field to retype doesn't flash the hint.
    function updateSharedEdgesAvailability() {
      if (!sharedEdgesField || !partSpacingField) return;
      const spacing = settingFieldValue(partSpacingField);
      const inactive = typeof spacing === 'number' && spacing > 0;
      sharedEdgesField.disabled = inactive;
      const hint = document.getElementById('sharedEdgesHint');
      const hintText = document.getElementById('sharedEdgesHintText');
      if (!hint) return;
      hint.hidden = !inactive;
      if (inactive && hintText) {
        hintText.textContent = t('settings.favorSharedEdgesInactive', {
          value: `${globalScope.NestUnits.localNumber(partSpacingField.value)} ${unitLabel(dialogUnitSystem)}`,
        });
      }
    }

    function setSpacingToZeroForSharedEdges() {
      if (!partSpacingField) return;
      partSpacingField.value = '0';
      updateSharedEdgesAvailability();
      updateExactFitAvailability();
    }

    function updateExactFitAvailability() {
      if (!exactFitField) return;
      const unsupported = state.supportsExactFitAssist === false;
      const inactive = Number(partSpacingField && settingFieldValue(partSpacingField)) > 0
        || (strategyField && strategyField.value !== 'auto');
      exactFitField.disabled = unsupported || !!inactive;
      const hint = document.getElementById('exactFitAssistHint');
      if (hint) hint.hidden = unsupported || !inactive;
      const unavailableHint = document.getElementById('exactFitAssistUnavailableHint');
      if (unavailableHint) unavailableHint.hidden = !unsupported;
    }

    // ── Pages and search ───────────────────────────────────────────────────
    // The sidebar shows one page at a time; typing in the search box shows
    // the matching rows of every page instead.
    const modalRoot = dom.settingsModal;
    const navItems = () => Array.from(modalRoot?.querySelectorAll?.('[data-settings-target]') || []);
    const pages = () => Array.from(modalRoot?.querySelectorAll?.('[data-settings-page]') || []);
    const searchField = () => document.getElementById('settingsSearch');
    let currentPage = 'general';
    let initialForm;
    function showError(message) {
      const node = document.getElementById('settingsError');
      if (!node) return;
      node.textContent = message;
      node.hidden = !message;
    }

    const profiles = globalScope.NestSettingsProfiles?.createEditor({
      system: () => dialogUnitSystem,
      currency: () => currencyField?.value || '',
      kerf: generalKerf,
      error: showError,
      enhanceSelects,
      contactSupport,
      machinesChanged(machines, marks) {
        offerNce(machines.some(item => item.controller === 'weihong'));
        askEngravingLayer(!marks);
      },
      reveal(page) { clearSearch(); if (page !== currentPage) showPage(page); },
      refreshSearch() {
        const query = searchField()?.value;
        if (query) applySearch(query);
      },
    });

    function showPage(name, { focus = false } = {}) {
      if (!pages().some(page => page.dataset.settingsPage === name)) return;
      currentPage = name;
      navItems().forEach(item => {
        const on = item.dataset.settingsTarget === name;
        item.setAttribute('aria-selected', String(on));
        item.tabIndex = on ? 0 : -1;
        if (on && focus) item.focus();
      });
      pages().forEach(page => { page.hidden = page.dataset.settingsPage !== name; });
      const content = document.getElementById('settingsContent');
      if (content) content.scrollTop = 0;
      profiles?.home(name);
    }

    const searchText = node => `${node?.textContent || ''} ${node?.dataset?.search || ''}`.toLocaleLowerCase();

    function applySearch(rawQuery) {
      const query = String(rawQuery || '').trim().toLocaleLowerCase();
      const layout = modalRoot?.querySelector?.('.settings-layout');
      // Results come from the machine and material lists, not one that is open.
      if (query) profiles?.home(currentPage);
      layout?.classList.toggle('is-searching', !!query);
      let matches = 0;
      pages().forEach(page => {
        const pageHit = !!query && searchText(page.querySelector('.settings-page-title')).includes(query);
        let pageMatches = 0;
        page.querySelectorAll('.settings-group').forEach(group => {
          const groupHit = pageHit || (!!query && searchText(group.querySelector('.settings-group-title')).includes(query));
          let groupMatches = 0;
          group.querySelectorAll('.setting-row, .profile-hit').forEach(row => {
            const label = row.classList.contains('profile-hit') ? row : row.querySelector('label, .setting-label') || row.querySelector('button');
            const hit = !query || groupHit || searchText(label).includes(query);
            row.classList.toggle('is-search-miss', !hit);
            if (hit && !row.hidden && !row.style?.display) groupMatches += 1;
          });
          group.classList.toggle('is-search-miss', !!query && !groupMatches);
          if (query && groupMatches && group.tagName === 'DETAILS') group.open = true;
          if (!group.hidden) pageMatches += groupMatches;
        });
        page.classList.toggle('is-search-miss', !!query && !pageMatches);
        matches += pageMatches;
      });
      const empty = document.getElementById('settingsNoResults');
      if (empty) {
        empty.hidden = !query || matches > 0;
        if (!empty.hidden) empty.textContent = t('settings.noResults', { query: String(rawQuery).trim() });
      }
      if (!query) showPage(currentPage);
    }

    function resetPage(page) {
      if (!page) return;
      const defaults = normalizeDialogSettings(dialogDefaults());
      const values = collectSettingsFromDialog();
      page.querySelectorAll('[data-setting-key]').forEach(field => {
        const key = field.dataset.settingKey;
        values[key] = defaults[key];
      });
      applySettingsToDialog(values);
      profiles?.render();
    }

    function clearSearch() {
      const field = searchField();
      if (field) field.value = '';
      applySearch('');
    }

    function bindPages() {
      navItems().forEach(item => {
        item.addEventListener('click', () => {
          clearSearch();
          showPage(item.dataset.settingsTarget);
        });
        item.addEventListener('keydown', event => {
          const items = navItems();
          const at = items.indexOf(item);
          const next = {
            ArrowDown: items[(at + 1) % items.length],
            ArrowUp: items[(at - 1 + items.length) % items.length],
            Home: items[0],
            End: items[items.length - 1],
          }[event.key];
          if (!next) return;
          event.preventDefault();
          clearSearch();
          showPage(next.dataset.settingsTarget, { focus: true });
        });
      });
      const field = searchField();
      field?.addEventListener('input', () => applySearch(field.value));
      field?.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !field.value) return;
        // Escape clears the search and shows the current page again.
        event.preventDefault();
        event.stopPropagation();
        clearSearch();
      });
    }

    // NCE files are only for Weihong machines. Without one the choice is gone
    // and DXF takes its place; Undo of the removal brings both back.
    const formatField = settingsFields.find(field => field.dataset.settingKey === 'exportFormat');
    const nceOption = formatField?.querySelector?.('[value="nce"]');
    let nceDropped = false;
    formatField?.addEventListener?.('change', () => { nceDropped = false; });
    function offerNce(offered) {
      if (!nceOption || offered === nceOption.isConnected) return;
      let format = formatField.value;
      if (offered) {
        formatField.append(nceOption); // selects itself if it was before
        if (nceDropped) format = 'nce';
      } else {
        nceDropped = format === 'nce';
        nceOption.remove();
        if (nceDropped) format = 'dxf';
      }
      applySettingFieldValue(formatField, format);
    }

    // The layers of the machine in use tell engraving by name, if one takes it.
    function askEngravingLayer(asked) {
      const group = document.getElementById('engravingSettings');
      if (group) group.hidden = !asked;
    }

    function openSettingsDialog() {
      nceDropped = false;
      askEngravingLayer(true);
      offerNce(true); // until the machines are read
      applySettingsToDialog(currentNestingSettings());
      initialForm = JSON.stringify(collectSettingsFromDialog());
      showError('');
      const ready = profiles?.open();
      clearSearch();
      dom.settingsModal.classList.add('open');
      return ready;
    }

    async function openLayers() {
      const ready = openSettingsDialog();
      showPage('machine');
      await ready;
      profiles?.showLayers();
    }

    function closeSettingsDialog() {
      profiles?.close();
      dom.settingsModal.classList.remove('open');
    }

    // Returns the active nesting settings: built-in defaults merged with anything saved to state.
    // Other modules call this instead of reading state.settings directly, so defaults always fill any gaps.
    function currentNestingSettings() {
      return { ...dialogDefaults(), ...state.settings };
    }

    async function applyAppearanceSettings() {
      if (globalScope.NestThemeManager?.applyTheme) {
        globalScope.NestThemeManager.applyTheme(state.settings?.theme);
      }
      const measurementSystem = resolveMeasurementSystem(state.settings?.measurementSystem);
      document.documentElement.dataset.measurementSystem = measurementSystem;
      document.documentElement.dataset.runStatus = state.settings?.runStatusStyle || SETTINGS_DEFAULTS.runStatusStyle;
      globalScope.dispatchEvent(new CustomEvent('nest-units-changed', {
        detail: { measurementSystem },
      }));
      if (globalScope.NestI18n?.changeLanguage) {
        await globalScope.NestI18n.changeLanguage(state.settings?.language || 'auto');
      }
    }

    // Commit the normalized form to state only after persistence succeeds.
    // Throws if the IPC bridge reports a failure so the caller can surface the error.
    async function persistCurrentSettings() {
      const next = normalizeDialogSettings({ ...state.settings, ...collectSettingsFromDialog() });
      if (window.electronAPI?.saveAppSettings) {
        const result = await window.electronAPI.saveAppSettings(next);
        if (!result?.success) throw new Error(result?.error || t('settings.saveFailed'));
      }
      state.settings = next;
      applySettingsToDialog(state.settings);
      window.dispatchEvent(new CustomEvent('nest-cutout-input-changed'));
    }

    // Loads saved settings from disk on startup and populates the form.
    // Falls back silently to defaults when no data is saved or the Electron bridge is unavailable.
    async function loadPersistedSettings(timings = {}) {
      const defaults = dialogDefaults();
      if (window.electronAPI?.getSystemLocale) {
        try {
          const localeInfo = await window.electronAPI.getSystemLocale();
          const locale = String(localeInfo?.locale || '');
          const countryCode = String(localeInfo?.countryCode || '').toUpperCase();
          const language = locale.replace(/_/g, '-').split('-')[0];
          globalScope.NestUnits.setSystemLocales([
            language && countryCode ? `${language}-${countryCode}` : '',
            locale,
          ]);
        } catch {
          // navigator.languages remains the cross-platform fallback.
        }
      }
      if (window.electronAPI?.getNativeEngineInfo) {
        const started = performance.now();
        try {
          const engineInfo = await window.electronAPI.getNativeEngineInfo();
          isDevBuild = !!(engineInfo?.success && !engineInfo?.packaged);
          state.supportsCutoutNesting = !!engineInfo?.supportsCutouts;
          state.supportsExactFitAssist = engineInfo?.supportsExactFitAssist;
        } catch {
          isDevBuild = false;
        } finally {
          timings.engineProbeMs = performance.now() - started;
        }
      }
      applyDevOnlyVisibility();

      state.settings = normalizeDialogSettings(defaults);
      applySettingsToDialog(state.settings);
      if (!window.electronAPI?.loadAppSettings) {
        await applyAppearanceSettings();
        return;
      }
      const result = await window.electronAPI.loadAppSettings();
      if (!result?.success) {
        console.warn('[Settings] Failed to load persisted settings:', result?.error);
        await applyAppearanceSettings();
        return;
      }

      state.settings = normalizeDialogSettings(result.settings || {});
      applySettingsToDialog(state.settings);
      await applyAppearanceSettings();
    }

    // Wires open, close, apply, and reset buttons for the settings modal.
    // Apply persists the form values and fires onSettingsApplied so previews refresh immediately.
    function bind() {
      // Number fields get the same − | + stepper as part quantities.
      settingsFields
        .filter(field => field.type === 'number' && field.parentElement?.classList.contains('input-with-unit'))
        .forEach(field => globalScope.NestQtyStepper?.enhanceNumberField(field));
      partSpacingField?.addEventListener('input', () => {
        updateSharedEdgesAvailability();
        updateExactFitAvailability();
      });
      strategyField?.addEventListener('change', updateExactFitAvailability);
      document.getElementById('sharedEdgesHintAction')?.addEventListener('click', setSpacingToZeroForSharedEdges);
      bindPages();
      // Refresh dynamic text alongside the static data-i18n nodes.
      globalScope.addEventListener('nest-language-changed', () => {
        updateSharedEdgesAvailability();
        profiles?.render();
        applySearch(searchField()?.value);
      });
      dom.openSettings.addEventListener('click', openSettingsDialog);
      dom.closeSettings.addEventListener('click', closeSettingsDialog);
      dom.cancelSettings?.addEventListener('click', closeSettingsDialog);
      measurementSystemField?.addEventListener('change', () => {
        const valuesMm = new Map(settingsFields
          .filter(field => lengthSettingKeys.has(field.dataset.settingKey))
          .map(field => [field, settingFieldValue(field, dialogUnitSystem)]));
        dialogUnitSystem = resolveMeasurementSystem(measurementSystemField.value);
        updateLengthFieldPresentation();
        valuesMm.forEach((value, field) => {
          applySettingFieldValue(field, value, dialogUnitSystem);
          field.nestStepper?.refresh();
        });
        profiles?.render();
        updateSharedEdgesAvailability();
      });
      dom.applySettings.addEventListener('click', async () => {
        if (dom.applySettings.disabled) return;
        dom.applySettings.disabled = true;
        dom.settingsModal.inert = true;
        showError('');
        try {
          if (profiles && !await profiles.save()) return;
          await onProfilesSaved?.();
          // Editing the library alone must not rewrite rounded settings, refresh
          // a finished layout or change the current CAM plan.
          if (profiles && initialForm === JSON.stringify(collectSettingsFromDialog())) {
            closeSettingsDialog();
            return;
          }
          await persistCurrentSettings();
          await applyAppearanceSettings();
          closeSettingsDialog();
          if (typeof onSettingsApplied === 'function') onSettingsApplied();
        } catch (err) {
          console.error('[Settings] Failed to persist settings:', err);
          showError(t('settings.saveFailed'));
        } finally {
          dom.settingsModal.inert = false;
          dom.applySettings.disabled = false;
          modalRoot?.querySelector?.('[aria-invalid="true"]')?.focus();
        }
      });
      // Each page's reset puts that page's defaults in the form; nothing is
      // saved until Apply, so Cancel still undoes it.
      modalRoot?.querySelectorAll?.('[data-settings-reset]').forEach(button => {
        button.addEventListener('click', () => resetPage(button.closest('[data-settings-page]')));
      });
    }

    return {
      dialogDefaults,
      currentNestingSettings,
      loadPersistedSettings,
      persistCurrentSettings,
      applySettingsToDialog,
      open: openSettingsDialog,
      openLayers,
      showPage,
      close: closeSettingsDialog,
      bind,
    };
  }

  globalScope.NestSettingsModal = { createSettingsModal };
})(window);
