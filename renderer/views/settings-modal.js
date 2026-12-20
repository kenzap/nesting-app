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
    const lengthSettingKeys = new Set(['partSpacing', 'sheetMargin', 'cutSpeed', 'kerfWidth', 'tabWidth', 'engraveSpeed', 'imageSpeed']);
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
    const exportFormatField = settingsFields.find(field => field.dataset.settingKey === 'exportFormat');
    const svgStyleField = settingsFields.find(field => field.dataset.settingKey === 'svgStyle');
    const joinLineworkField = settingsFields.find(field => field.dataset.settingKey === 'joinConnectedLinework');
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
        // Only the spacing fields share this step; the others keep their own.
        if (!['partSpacing', 'sheetMargin'].includes(field.dataset.settingKey)) return;
        field.step = dialogUnitSystem === 'imperial' ? '0.001' : '0.5';
        // Inches are typed to 0.001 but stepped by 0.01 with − / +.
        field.dataset.stepperStep = dialogUnitSystem === 'imperial' ? '0.01' : '';
      });
    }

    // The layer names found in the loaded DXFs, offered after the layer
    // positions; a saved name stays listed even when no file has it.
    function fillEngravingLayerNames(current) {
      const field = settingsFields.find(entry => entry.dataset.settingKey === 'engravingLayer');
      if (!field) return;
      field.querySelector('optgroup[data-layer-names]')?.remove();
      const byName = new Map();
      for (const file of state.files || []) {
        for (const layer of file.layers || []) {
          const name = String(layer?.name || '').trim();
          // "Layer 2" and the like are made up for labels, not in the file.
          if (!name || /^Layer \d+$/.test(name)) continue;
          if (!byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), name);
        }
      }
      const currentName = globalScope.NestSettings.engravingLayerName(current);
      if (currentName) byName.set(currentName.toLowerCase(), currentName);
      if (!byName.size) return;
      const group = document.createElement('optgroup');
      group.dataset.layerNames = '';
      group.label = t('settings.layerByName');
      group.append(...[...byName.values()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .map(name => new Option(name, `name:${name}`)));
      field.append(group);
    }

    // One sweep direction per image pass: as many selects as passes, kept in
    // the hidden imageAngle field as e.g. '0,90'. A new pass repeats the last
    // direction.
    const imageAngleField = settingsFields.find(field => field.dataset.settingKey === 'imageAngle');
    const imagePassesField = settingsFields.find(field => field.dataset.settingKey === 'imagePasses');
    const imagePassDirections = document.getElementById('imagePassDirections');
    const IMAGE_DIRECTIONS = [
      ['0', 'settings.imageAngleHorizontal'], ['90', 'settings.imageAngleVertical'],
      ['45', 'settings.imageAngleDiagonalUp'], ['135', 'settings.imageAngleDiagonalDown'],
    ];
    function renderImageDirections() {
      if (!imageAngleField || !imagePassDirections) return;
      const passes = Math.min(10, Math.max(1, Math.trunc(Number(imagePassesField?.value)) || 1));
      const angles = imageAngleField.value.split(',').filter(angle => IMAGE_DIRECTIONS.some(([value]) => value === angle));
      imagePassDirections.replaceChildren(...Array.from({ length: passes }, (_, pass) => {
        const select = document.createElement('select');
        select.append(...IMAGE_DIRECTIONS.map(([value, key]) => new Option(passes > 1 ? `${pass + 1}. ${t(key)}` : t(key), value)));
        select.value = angles[pass] || angles[angles.length - 1] || '0';
        select.setAttribute('aria-label', t('settings.imagePassDirection', { pass: pass + 1 }));
        select.disabled = imageAngleField.disabled;
        select.addEventListener('change', writeImageDirections);
        return select;
      }));
      writeImageDirections();
    }
    function writeImageDirections() {
      imageAngleField.value = [...imagePassDirections.querySelectorAll('select')].map(select => select.value).join(',');
    }

    // Populate the form on open and reset.
    function applySettingsToDialog(settings) {
      fillEngravingLayerNames(settings?.engravingLayer);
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
      updateSvgRows();
      renderImageDirections();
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

    // SVG-only options stay out of the way while exporting DXF. Laser SVGs
    // always join paths (export-dxf.js), so that switch is shown as inert
    // without changing its saved value, which still applies to DXF.
    function updateSvgRows() {
      const svg = exportFormatField?.value === 'svg';
      const gcode = exportFormatField?.value === 'gcode';
      const show = (selector, visible) => document.querySelectorAll(selector).forEach(row => { row.style.display = visible ? '' : 'none'; });
      show('[data-svg-only]', svg);
      // G-code options stay in view, greyed out until G-code is the export format.
      document.querySelectorAll('[data-gcode-only]').forEach(row => {
        row.classList.toggle('is-disabled', !gcode);
        row.querySelectorAll('input, select, button').forEach(control => { control.disabled = !gcode; });
        row.querySelectorAll('input').forEach(input => input.nestStepper?.refresh());
      });
      const gcodeHint = document.getElementById('gcodeOnlyHint');
      if (gcodeHint) gcodeHint.hidden = gcode;
      show('[data-laser-order]', svg || gcode);
      const laser = (svg && svgStyleField?.value === 'laser') || gcode;
      if (joinLineworkField) joinLineworkField.disabled = laser;
      const hint = document.getElementById('joinLineworkLaserHint');
      if (hint) hint.hidden = !laser;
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
    }

    const searchText = node => (node?.textContent || '').toLocaleLowerCase();

    function applySearch(rawQuery) {
      const query = String(rawQuery || '').trim().toLocaleLowerCase();
      const layout = modalRoot?.querySelector?.('.settings-layout');
      layout?.classList.toggle('is-searching', !!query);
      let matches = 0;
      pages().forEach(page => {
        const pageHit = !!query && searchText(page.querySelector('.settings-page-title')).includes(query);
        let pageMatches = 0;
        page.querySelectorAll('.settings-group').forEach(group => {
          const groupHit = pageHit || (!!query && searchText(group.querySelector('.settings-group-title')).includes(query));
          let groupMatches = 0;
          group.querySelectorAll('.setting-row').forEach(row => {
            const label = row.querySelector('label, .setting-label');
            const hit = !query || groupHit || searchText(label).includes(query);
            row.classList.toggle('is-search-miss', !hit);
            if (hit && !row.hidden && !row.style?.display) groupMatches += 1;
          });
          group.classList.toggle('is-search-miss', !!query && !groupMatches);
          pageMatches += groupMatches;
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

    function openSettingsDialog() {
      applySettingsToDialog(currentNestingSettings());
      clearSearch();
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
    // Fills dialog fields from a laser preset (laser-presets.js); saved on Apply.
    function applyPresetValues(values) {
      for (const [key, value] of Object.entries(values)) {
        const field = settingsFields.find(entry => entry.dataset.settingKey === key);
        if (!field) continue;
        applySettingFieldValue(field, value, dialogUnitSystem);
        field.nestStepper?.refresh();
        // Flash the row so a change on this or another page is noticed.
        const row = field.closest('.setting-row');
        row?.classList.remove('preset-flash');
        void row?.offsetWidth;
        row?.classList.add('preset-flash');
        // Dropped once played, or it would replay each time the page is shown.
        row?.addEventListener('animationend', () => row.classList.remove('preset-flash'), { once: true });
      }
    }

    function bind() {
      globalScope.NestLaserPresets?.createLaserPresets({
        apply: applyPresetValues,
        read: key => {
          const field = settingsFields.find(entry => entry.dataset.settingKey === key);
          return field ? settingFieldValue(field) : undefined;
        },
      }).bind();
      // Number fields get the same − | + stepper as part quantities.
      settingsFields
        .filter(field => field.type === 'number' && field.parentElement?.classList.contains('input-with-unit'))
        .forEach(field => globalScope.NestQtyStepper?.enhanceNumberField(field));
      imagePassesField?.addEventListener('input', renderImageDirections);
      partSpacingField?.addEventListener('input', () => {
        updateSharedEdgesAvailability();
        updateExactFitAvailability();
      });
      strategyField?.addEventListener('change', updateExactFitAvailability);
      exportFormatField?.addEventListener('change', updateSvgRows);
      svgStyleField?.addEventListener('change', updateSvgRows);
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
      bindPages();
      // Refresh dynamic text alongside the static data-i18n nodes.
      globalScope.addEventListener('nest-language-changed', () => {
        updateSharedEdgesAvailability();
        updatePierceLabels();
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
      showPage,
      close: closeSettingsDialog,
      bind,
    };
  }

  globalScope.NestSettingsModal = { createSettingsModal };
})(window);
