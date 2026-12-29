'use strict';

/**
 * The material choice in the sheet dialogs: the entries of Settings →
 * Materials, and a link in the field that opens the list in Settings.
 *
 * A sheet keeps the entry's id (materialId) and its name as text (material),
 * which is what lists, exports and reports show. Sheets saved before the list
 * existed only have the text; it stays as a choice of its own.
 */
(function defineMaterialPicker(root) {
  const TEXT = '+text';

  function createMaterialLibrary({ getSystem, manage, getKerf = () => 0 }) {
    const { materialLabel } = root.NestProfileFields;
    const { localMaterial } = root.NestUnits;
    const t = root.NestI18n.t;
    let model = null, library = null;
    const pickers = [];

    async function load() {
      try {
        const loaded = await root.electronAPI.loadMachineProfiles();
        model ??= root.NestProfileModel(loaded.catalog);
        library = model.validate(loaded.library);
      } catch (error) {
        // Settings names the problem; sheets can go without a material.
        console.error('[Profiles] Load failed', error);
        library = null;
      }
      return library;
    }

    const list = () => library?.materials || [];
    const label = item => materialLabel(item, getSystem());

    // Saves a change to the library as it is on disk now. `change` gets it and
    // answers the new one. Answers an error text, or ''.
    async function update(change) {
      if (!await load()) return t('profiles.loadError');
      const next = change(library);
      const issue = model.problem(next);
      if (issue) return t(`profiles.${issue.message || 'invalidValue'}`);
      const result = await root.electronAPI.saveMachineProfiles(next).catch(() => null);
      if (!result?.success) return t(result?.conflict ? 'profiles.conflict' : 'settings.saveFailed');
      library = { ...next, revision: result.revision };
      return '';
    }

    const machines = () => library?.machines || [];
    const machineInUse = () => machines().find(item => item.id === library.selectedMachineId);
    const useMachine = id => update(saved => ({ ...saved, selectedMachineId: id }));

    // The sheets with the current names of their materials; null when none changed.
    function rename(sheets) {
      let changed = false;
      const next = (sheets || []).map(sheet => {
        const entry = sheet.materialId && list().find(item => item.id === sheet.materialId);
        if (!entry || label(entry) === sheet.material) return sheet;
        changed = true;
        return { ...sheet, material: label(entry) };
      });
      return changed ? next : null;
    }

    // The cutting values the machine in use has for a sheet's material.
    const cutRates = materialId => (library ? model.cutRates(library, materialId) : {});

    // How wide it cuts it, and who corrects that: { width, by }. Works without
    // a machine or material too, from the nesting settings.
    const kerf = materialId => (library ? model.kerfOf(library, materialId, getKerf()) : { width: getKerf(), by: 'kenzap' });

    // The machine's layers for it, as the export needs them.
    const layerPlan = materialId => (library ? model.layerPlan(library, materialId) : []);

    // What an NCE export needs for it; null unless the machine takes NCE files.
    const ncePresets = materialId => (library ? root.NestNce.exportPresets(library, materialId) : null);

    // Sends a drawing's layer name to one of the machine's layers from now on.
    const linkLayer = (name, layerId) => update(saved => model.linkName(saved, layerId, name));

    // Shows the pickers the list as Settings saved it.
    const refresh = () => pickers.forEach(item => item.refresh());

    // Drives one <select> and the `link` to Settings in its field.
    function picker(select, link) {
      let current = { material: '', materialId: undefined };
      let version = 0;
      let known = null; // the entries there were when the link opened Settings
      // Under the field: how wide the machine in use cuts the material.
      const note = Object.assign(document.createElement('p'), { className: 'ob-num-note' });
      note.setAttribute('aria-live', 'polite');
      link.closest('.ob-num').after(note);

      function drawNote() {
        const { width } = kerf(current.materialId);
        note.hidden = !width;
        note.textContent = width ? t('sheet.kerf', { value: root.NestUnits.formatLength(width, { system: getSystem(), metricPrecision: 3, imperialPrecision: 4 }) }) : '';
      }

      function draw() {
        select.setAttribute('aria-label', t('sheet.materialOptional'));
        const linked = list().find(item => item.id === current.materialId);
        const options = [new Option(t('sheet.noMaterial'), '')];
        if (!linked && current.material) options.push(new Option(localMaterial(current.material), TEXT));
        options.push(...list().map(item => new Option(localMaterial(label(item)), item.id)));
        select.replaceChildren(...options);
        select.value = linked ? linked.id : current.material ? TEXT : '';
        select._syncCustomSelect?.();
        drawNote();
      }

      // Shows a sheet's material. The list is read again each time, as
      // Settings may have changed it.
      function set({ material = '', materialId } = {}) {
        current = { material, materialId };
        known = null;
        draw();
        const token = ++version;
        load().then(() => { if (token === version) draw(); });
      }

      function get() {
        const entry = list().find(item => item.id === current.materialId);
        return entry ? { material: label(entry), materialId: entry.id } : { material: current.material, materialId: undefined };
      }

      select.addEventListener('change', () => {
        version++;
        if (select.value === TEXT) current = { material: current.material, materialId: undefined };
        else {
          const entry = list().find(item => item.id === select.value);
          current = entry ? { material: label(entry), materialId: entry.id } : { material: '', materialId: undefined };
        }
        drawNote();
      });

      link.addEventListener('click', () => {
        known = new Set(list().map(item => item.id));
        manage();
      });

      root.addEventListener('nest-language-changed', draw);

      // A material just added through the link is the one wanted here.
      pickers.push({ refresh() {
        const added = known && list().findLast(item => !known.has(item.id));
        if (added) current = { material: label(added), materialId: added.id };
        known = null;
        draw();
      } });

      return { set, get };
    }

    return { load, rename, refresh, cutRates, kerf, layerPlan, ncePresets, linkLayer, picker, machines, machineInUse, useMachine };
  }

  root.NestMaterialPicker = { createMaterialLibrary };
})(window);
