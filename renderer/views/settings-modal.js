'use strict';

(function defineSettingsModal(globalScope) {
  function createSettingsModal({ state, dom, onSettingsApplied }) {
    const { SETTINGS_DEFAULTS, normalizeSettings } = globalScope.NestSettings;
    const {
      resolveMeasurementSystem,
      unitLabel,
      fromDisplayLength,
      formatInputLength,
    } = globalScope.NestUnits;
    const settingsFields = dom.settingsFields;
    // cutSpeed is mm/min, so it converts like a length (in/min in imperial).
    const lengthSettingKeys = new Set(['partSpacing', 'sheetMargin', 'cutSpeed']);
    const measurementSystemField = settingsFields.find(field => field.dataset.settingKey === 'measurementSystem');
    let displayedSpeed = null;
    const currencyField = settingsFields.find(field => field.dataset.settingKey === 'costCurrency');
    if (currencyField) {
      for (const code of globalScope.NestSettings.COST_CURRENCIES) {
        const symbol = globalScope.NestUnits.currencySymbol(code);
        currencyField.add(new Option(symbol === code ? code : `${code} (${symbol})`, code));
      }
    }
    const pierceTimeField = settingsFields.find(field => field.dataset.settingKey === 'pierceTime');
    const pierceTimePreset = document.getElementById('pierceTimePreset');

    // The pierce time is stored in its number field; the select picks a
    // per-material preset for it, or "Custom" to type one.
    function showPierceTimePreset() {
      if (!pierceTimeField || !pierceTimePreset) return;
      const value = Number(pierceTimeField.value);
      const preset = [...pierceTimePreset.options].find(option => option.value !== 'custom' && Number(option.value) === value);
      pierceTimePreset.value = preset ? preset.value : 'custom';
      pierceTimePreset._syncCustomSelect?.();
      document.getElementById('pierceTimeCustom').hidden = !!preset;
    }
    const sharedEdgesField = settingsFields.find(field => field.dataset.settingKey === 'favorSharedEdges');
    const exactFitField = settingsFields.find(field => field.dataset.settingKey === 'exactFitAssist');
    const strategyField = settingsFields.find(field => field.dataset.settingKey === 'multiSheetStrategy');
    const cutoutField = settingsFields.find(field => field.dataset.settingKey === 'allowCutoutNesting');
    const partSpacingField = settingsFields.find(field => field.dataset.settingKey === 'partSpacing');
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
        // An unchanged imperial field is only a rounded view of the stored mm/min.
        if (field.dataset.settingKey === 'cutSpeed' && displayedSpeed?.system === unitSystem
            && displayedSpeed.text === field.value) return displayedSpeed.mm;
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
        ? formatInputLength(value, unitSystem)
        : `${value}`;
      if (field.dataset.settingKey === 'cutSpeed') {
        displayedSpeed = { system: unitSystem, text: field.value, mm: value };
      }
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

    function updatePierceLabels() {
      if (!pierceTimePreset) return;
      const limits = {
        thin: formatInputLength(3, dialogUnitSystem),
        thick: formatInputLength(6, dialogUnitSystem),
        unit: unitLabel(dialogUnitSystem),
      };
      for (const option of pierceTimePreset.options) {
        if (option.dataset.presetLabel) option.textContent = t(option.dataset.presetLabel, limits);
      }
      pierceTimePreset._syncCustomSelect?.();
    }

    function updateLengthFieldPresentation() {
      updatePierceLabels();
      const label = unitLabel(dialogUnitSystem);
      document.querySelectorAll('#settingsModal [data-length-unit]').forEach(node => {
        node.textContent = label;
      });
      settingsFields.forEach(field => {
        if (field.dataset.settingKey === 'cutSpeed') {
          field.dataset.stepperStep = dialogUnitSystem === 'imperial' ? '1' : '100';
          return;
        }
        if (!lengthSettingKeys.has(field.dataset.settingKey)) return;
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
      showPierceTimePreset();
      if (cutoutField) cutoutField.disabled = state.supportsCutoutNesting === false;
      const cutoutHint = document.getElementById('cutoutUnavailableHint');
      if (cutoutHint) cutoutHint.hidden = state.supportsCutoutNesting !== false;
    }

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
          value: `${partSpacingField.value} ${unitLabel(dialogUnitSystem)}`,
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

    // Each settings section becomes a tab in a side menu, so the dialog shows
    // one section at a time instead of one long scroll.
    function buildSettingsTabs() {
      const body = dom.settingsModal?.querySelector?.('.modal-body');
      const sections = Array.from(body?.querySelectorAll(':scope > .settings-section') || []);
      if (!sections.length) return;
      const nav = document.createElement('nav');
      nav.className = 'settings-nav';
      nav.setAttribute('role', 'tablist');
      nav.setAttribute('aria-orientation', 'vertical');
      const tabs = sections.map((section, index) => {
        const title = section.querySelector('.settings-section-title');
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = 'settings-tab';
        tab.id = `settingsTab${index}`;
        tab.setAttribute('role', 'tab');
        if (title?.dataset.i18n) tab.dataset.i18n = title.dataset.i18n;
        tab.textContent = title?.textContent || '';
        section.setAttribute('role', 'tabpanel');
        section.setAttribute('aria-labelledby', tab.id);
        tab.addEventListener('click', () => select(index));
        nav.append(tab);
        return tab;
      });
      function select(index) {
        sections.forEach((section, i) => {
          section.hidden = i !== index;
          tabs[i].setAttribute('aria-selected', String(i === index));
          tabs[i].tabIndex = i === index ? 0 : -1;
        });
        body.scrollTop = 0;
      }
      nav.addEventListener('keydown', event => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const next = (tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length;
        select(next);
        tabs[next].focus();
      });
      body.prepend(nav);
      body.classList.add('settings-tabs');
      select(0);
    }

    function openSettingsDialog() {
      applySettingsToDialog(currentNestingSettings());
      dom.settingsModal.classList.add('open');
    }

    function closeSettingsDialog() {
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
      globalScope.dispatchEvent(new CustomEvent('nest-units-changed', {
        detail: { measurementSystem },
      }));
      if (globalScope.NestI18n?.changeLanguage) {
        await globalScope.NestI18n.changeLanguage(state.settings?.language || 'auto');
      }
    }

    // Reads the form, normalises the values, saves them to state, and writes through to disk via Electron IPC.
    // Throws if the IPC bridge reports a failure so the caller can surface the error.
    async function persistCurrentSettings() {
      state.settings = normalizeDialogSettings({ ...state.settings, ...collectSettingsFromDialog() });
      applySettingsToDialog(state.settings);
      window.dispatchEvent(new CustomEvent('nest-cutout-input-changed'));
      if (!window.electronAPI?.saveAppSettings) return;
      const result = await window.electronAPI.saveAppSettings(state.settings);
      if (!result?.success) {
        throw new Error(result?.error || globalScope.NestI18n.t('settings.saveFailed'));
      }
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
      buildSettingsTabs();
      // Number fields get the same − | + stepper as part quantities.
      settingsFields
        .filter(field => field.type === 'number' && field.parentElement?.classList.contains('input-with-unit'))
        .forEach(field => globalScope.NestQtyStepper?.enhanceNumberField(field));
      partSpacingField?.addEventListener('input', () => {
        updateSharedEdgesAvailability();
        updateExactFitAvailability();
      });
      strategyField?.addEventListener('change', updateExactFitAvailability);
      pierceTimePreset?.addEventListener('change', () => {
        const custom = pierceTimePreset.value === 'custom';
        document.getElementById('pierceTimeCustom').hidden = !custom;
        if (custom) {
          pierceTimeField.focus();
        } else {
          pierceTimeField.value = pierceTimePreset.value;
          pierceTimeField.nestStepper?.refresh();
        }
      });
      document.getElementById('sharedEdgesHintAction')?.addEventListener('click', setSpacingToZeroForSharedEdges);
      // Refresh dynamic text alongside the static data-i18n nodes.
      globalScope.addEventListener('nest-language-changed', () => {
        updateSharedEdgesAvailability();
        updatePierceLabels();
      });
      dom.openSettings.addEventListener('click', openSettingsDialog);
      dom.closeSettings.addEventListener('click', closeSettingsDialog);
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
        updateSharedEdgesAvailability();
      });
      dom.applySettings.addEventListener('click', async () => {
        try {
          await persistCurrentSettings();
          await applyAppearanceSettings();
          closeSettingsDialog();
          if (typeof onSettingsApplied === 'function') onSettingsApplied();
        } catch (err) {
          console.error('[Settings] Failed to persist settings:', err);
        }
      });
      dom.resetSettings.addEventListener('click', async () => {
        state.settings = normalizeDialogSettings(dialogDefaults());
        applySettingsToDialog(state.settings);
        try {
          await persistCurrentSettings();
          await applyAppearanceSettings();
          if (typeof onSettingsApplied === 'function') onSettingsApplied();
        } catch (err) {
          console.error('[Settings] Failed to reset settings:', err);
        }
      });
    }

    return {
      dialogDefaults,
      currentNestingSettings,
      loadPersistedSettings,
      persistCurrentSettings,
      applySettingsToDialog,
      open: openSettingsDialog,
      close: closeSettingsDialog,
      bind,
    };
  }

  globalScope.NestSettingsModal = { createSettingsModal };
})(window);
