'use strict';

/**
 * Settings → Machines and Materials. Both edit one draft of the profile
 * library (shared/profiles/machines.js); Apply saves it, Cancel drops it.
 *
 * Materials is one list for every machine. A machine opens from the Machines
 * list as a short overview; its details, layers and presets are pages of their
 * own behind it, and so is each layer. A layer says which lines it applies to;
 * its speed, power and gas belong to a layer and a material together (stored
 * as "recipes"), so its page shows them for one material at a time.
 *
 * A preset is an NCE file from NcEditor that holds those values for a material
 * (shared/profiles/nce.js); layers set up from one show them read-only.
 *
 * The pages are drawn again after every change of structure. Typing only
 * updates the draft, so the caret stays where it is.
 */
(function defineSettingsProfiles(root) {
  const icon = (path, className = 'profile-icon') => {
    const node = document.createElement('span');
    node.className = className;
    node.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
    return node;
  };
  const CHEVRON = 'M6 3.5 10.5 8 6 12.5';
  const BACK = 'M10 3.5 5.5 8 10 12.5';
  const DOTS = 'M3.5 8h.01M8 8h.01M12.5 8h.01';
  const GRIP = 'M6 3.5h.01M10 3.5h.01M6 8h.01M10 8h.01M6 12.5h.01M10 12.5h.01';
  const MATERIAL = 'M1.5 5 8 2l6.5 3L8 8zM1.5 8 8 11l6.5-3M1.5 11 8 14l6.5-3';
  const MACHINE = 'M4.5 2h7v3.6L9 9H7L4.5 5.6zM4.5 5.6h7M8 11.4v2.8M4.9 11.8l-1.3 1.5M11.1 11.8l1.3 1.5';

  function createEditor({ system, currency, kerf = () => 0, refreshSearch, reveal, error, enhanceSelects, contactSupport, machinesChanged }) {
    const { COLORS, el, button, input, hint, display, fieldLabel, unitOf, choiceLabel, materialLabel, newMaterialForm } = root.NestProfileFields;
    const t = root.NestI18n.t;
    const byId = id => document.getElementById(id);
    const uuid = () => root.crypto.randomUUID();
    let model, draft, original, failed = false, generation = 0;
    // What is open: a machine, its `sub` page ("details", "layers", "presets"),
    // a layer, the preset of a material or a layer's values in it, or a
    // material of the list.
    let view = {};
    let undoTo = null;

    // ── Reading the draft ──────────────────────────────────────

    const machine = () => draft?.machines.find(item => item.id === view.machineId);
    const material = id => draft.materials.find(item => item.id === id);
    const layersOf = item => draft.layers.filter(layer => layer.machineId === item.id);
    const recipe = (materialId, layerId) => draft.recipes.find(r => r.materialId === materialId && r.layerId === layerId);
    const nameOf = item => item.name.trim() || t('profiles.unnamed');
    const layerName = layer => layer.name.trim() || t(`profiles.${layer.operation}`);
    const label = item => root.NestUnits.localMaterial(materialLabel(item, system()));

    function uniqueName(base, taken) {
      const used = new Set(taken.map(item => item.name.trim().toLowerCase()));
      const stem = base.trim().slice(0, 90);
      let name = stem;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${stem} ${n}`;
      return name;
    }

    // ── Changing it ────────────────────────────────────────────

    function note(text, snapshot = null) {
      undoTo = snapshot;
      byId('settingsNote').textContent = text;
      byId('settingsUndo').hidden = !snapshot;
    }

    // A change of structure. `lost` says what it removed or replaced, with Undo
    // beside it; other changes show on the page and Cancel drops them.
    // It can be a function, called after the change.
    function change(act, lost) {
      const snapshot = JSON.stringify({ draft, view });
      act();
      error('');
      const text = typeof lost === 'function' ? lost() : lost;
      note(text || '', text ? snapshot : null);
      render();
    }

    function undo() {
      if (!undoTo) return;
      const before = JSON.parse(undoTo);
      note('');
      reveal(before.view.page || 'machine');
      ({ draft, view } = before);
      render();
    }

    function typed() {
      error('');
      note('');
    }

    function newLayer(owner, operation) {
      const siblings = layersOf(owner);
      const item = model.syncFields('layer', {
        id: uuid(), name: uniqueName(t(`profiles.${operation}`), siblings), machineId: owner.id, operation,
        rule: model.defaultRule(operation),
        color: COLORS.find(color => !siblings.some(layer => layer.color === color)) || COLORS[0],
      }, owner);
      draft.layers.push(item);
      return item;
    }

    function removeLayers(gone) {
      const ids = new Set(gone.map(layer => layer.id));
      draft.layers = draft.layers.filter(layer => !ids.has(layer.id));
      draft.recipes = draft.recipes.filter(r => !ids.has(r.layerId));
    }

    // Clears what is open, then opens `next`.
    function show(next) { view = { page: next.machineId ? 'machine' : view.page, ...next }; }

    // Opens a page from its top, with the focus on `selector`.
    function go({ focus: _, ...next }, selector = '.profile-back') {
      show(next);
      render();
      const content = byId('settingsContent');
      if (content) content.scrollTop = 0;
      focus(selector);
    }

    function openMachine(item, sub) {
      reveal('machine');
      go({ machineId: item.id, sub });
    }

    function openMaterial(id) {
      reveal('material');
      go({ page: 'material', materialId: id });
    }

    function addMachine() {
      change(() => {
        const item = model.newMachine(uuid(), uniqueName(t('profiles.fiber'), draft.machines));
        if (!draft.machines.length) Object.assign(item, draft.starter);
        draft.starter = null;
        draft.machines.push(item);
        draft.selectedMachineId ??= item.id;
        newLayer(item, 'cut');
        show({ machineId: item.id, sub: 'details' });
      });
      focus('[data-profile-field="machine.name"]', true);
    }

    function copyMachine(source) {
      change(() => {
        const item = { ...source, id: uuid(), name: uniqueName(nameOf(source), draft.machines), materialIds: [...source.materialIds], ...(source.kerfs ? { kerfs: { ...source.kerfs } } : {}) };
        draft.machines.push(item);
        for (const layer of layersOf(source)) {
          const id = uuid();
          draft.layers.push({ ...layer, id, machineId: item.id });
          for (const r of draft.recipes.filter(entry => entry.layerId === layer.id)) {
            draft.recipes.push({ ...r, layerId: id, parameters: { ...r.parameters } });
          }
        }
        show({ machineId: item.id, sub: 'details' });
      });
      focus('[data-profile-field="machine.name"]', true);
    }

    function removeMachine(item) {
      change(() => {
        removeLayers(layersOf(item));
        draft.machines = draft.machines.filter(entry => entry !== item);
        if (draft.selectedMachineId === item.id) draft.selectedMachineId = draft.machines[0]?.id ?? null;
        show({ page: 'machine' });
      }, t('profiles.deleted', { name: nameOf(item) }));
    }

    // A new type or controller can lack operations and parameters the machine
    // had. They go, and the note names the operations so Undo is an option.
    function changeEquipment(item, key, value) {
      if (item[key] === value) return;
      const next = { ...item };
      if (key === 'type') model.changeType(next, value);
      else {
        Object.assign(next, { controller: value, version: '' });
        model.syncFields('machine', next, next);
      }
      const allowed = model.choices('operation', model.fields.layer.operation, next);
      const gone = layersOf(item).filter(layer => !allowed.includes(layer.operation));
      const pauseNce = item.nceSources?.length && next.controller !== 'weihong';
      const notice = gone.length ? t('profiles.operationsRemoved', { names: gone.map(layerName).join(', ') }) : '';
      change(() => {
        for (const field of Object.keys(item)) delete item[field];
        Object.assign(item, next);
        removeLayers(gone);
        if (!layersOf(item).length) newLayer(item, 'cut');
        model.pruneRecipes(draft, item);
      }, pauseNce ? t('nce.detached') : notice);
      focus(`[data-profile-field="machine.${key}"]`);
    }

    function addMaterial() {
      change(() => {
        const item = model.syncFields('material', { id: uuid(), name: '' });
        draft.materials.push(item);
        view = { page: 'material', materialId: item.id };
      });
      focus('[data-profile-field="material.name"]');
    }

    // The same material again, to give it another thickness.
    function copyMaterial(source) {
      change(() => {
        const item = { ...source, id: uuid(), thicknessMm: null };
        draft.materials.splice(draft.materials.indexOf(source) + 1, 0, item);
        view = { page: 'material', materialId: item.id };
      });
      focus('[data-profile-field="material.thicknessMm"]');
    }

    function removeMaterial(item) {
      change(() => {
        draft.materials = draft.materials.filter(entry => entry !== item);
        draft.recipes = draft.recipes.filter(r => r.materialId !== item.id);
        for (const owner of draft.machines) {
          owner.materialIds = owner.materialIds.filter(id => id !== item.id);
          model.setKerf(owner, item.id, null);
        }
        view = { page: 'material' };
      }, t('profiles.deleted', { name: label(item) }));
    }

    // A preset for a material on a machine; `created` is new to the library.
    function addPreset(owner, id, created) {
      change(() => {
        if (created) draft.materials.push(created);
        owner.materialIds.push(id);
        show({ machineId: owner.id, sub: 'presets', materialId: id });
      });
      focus('.settings-card :is([data-import], .profile-open)');
    }

    function removePreset(owner, id) {
      change(() => {
        const own = new Set(layersOf(owner).map(layer => layer.id));
        root.NestNce.removePreset(draft, owner, id);
        owner.materialIds = owner.materialIds.filter(entry => entry !== id);
        model.setKerf(owner, id, null);
        draft.recipes = draft.recipes.filter(r => r.materialId !== id || !own.has(r.layerId));
        show({ machineId: owner.id, sub: 'presets' });
      }, t('profiles.rowRemoved', { name: label(material(id)), machine: nameOf(owner) }));
    }

    // What a cutting layer uses where it has no value of its own.
    const defaults = item => ({ speed: item.cutSpeed, pierceTime: item.pierceTime });

    function setParameter(materialId, layerId, key, value) {
      let entry = recipe(materialId, layerId);
      if (!entry) draft.recipes.push(entry = { materialId, layerId, parameters: {} });
      if (value === null || value === '') delete entry.parameters[key];
      else entry.parameters[key] = value;
      if (!entry.native && !Object.keys(entry.parameters).length) draft.recipes.splice(draft.recipes.indexOf(entry), 1);
    }

    // ── Drawing ────────────────────────────────────────────────

    function focus(selector, select = false) {
      const node = byId('settingsContent')?.querySelector(`.settings-page:not([hidden]) ${selector}`);
      if (!node) return null;
      const details = node.closest('details');
      if (details) details.open = true;
      node.focus();
      node.scrollIntoView({ block: 'nearest' });
      if (select) node.select();
      return node;
    }

    // A button with a menu of [text, action, className] entries.
    // It shows an icon, or its title as a link when there is no `path`.
    function menu(name, path, title, entries, atStart = false) {
      const open = view.menu === name;
      const close = () => { view.menu = null; render(); focus(`[data-menu="${name}"]`); };
      const trigger = button(path ? 'profile-dots' : 'profile-link', path ? null : '+ ' + title, () => {
        if (open) return close();
        view.menu = name;
        render();
        focus('.profile-menu button');
      }, { 'data-menu': name, 'aria-haspopup': 'menu', 'aria-expanded': open, 'aria-label': title, title: path ? title : null }, path && icon(path));
      return el('div', 'profile-menu-wrap', {
        onkeydown: event => {
          if (!open) return;
          if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); close(); }
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (!step) return;
          event.preventDefault();
          const items = [...event.currentTarget.querySelectorAll('.profile-menu button')];
          items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus();
        },
      }, trigger, open && el('div', 'profile-menu' + (atStart ? ' at-start' : ''), { role: 'menu' },
        entries.map(([text, act, className = '']) => button(className, text, () => { view.menu = null; act(); }, { role: 'menuitem' }))));
    }

    // The inputs of a scope that apply here, a row for each: the everyday ones,
    // then the rest behind a disclosure.
    function fieldsFor(scope, item, { owner, operation, more, group, skip = [], fallback = {}, placeholders = {}, units = {}, set }) {
      const inputs = advanced => Object.entries(model.fields[scope])
        .filter(([key, field]) => !!field.advanced === advanced && field.group === group && !skip.includes(key) && model.active(field, owner, operation))
        .map(([key]) => input({ model, scope, key, line: true, value: item[key], fallback: fallback[key], placeholder: placeholders[key], unit: units[key], machine: owner, system: system(), set: value => set(key, value) }));
      const extra = inputs(true);
      return [inputs(false), extra.length > 0 && el('details', 'profile-lines', {},
        el('summary', 'setting-row', {}, el('span', 'setting-label', { text: more }), icon(CHEVRON)), extra)];
    }

    const heading = (title, text) => el('header', 'settings-page-header', {},
      el('h2', 'settings-page-title', { text: title }), el('p', 'settings-page-desc', { text }));

    // A machine or material in its list: icon, name, what it is.
    const listRow = (path, name, text, search, act, badge) => button('profile-machine profile-hit', null, act, { 'data-search': search.join(' ') }, icon(path, 'profile-machine-icon'),
      el('span', 'profile-grow', {}, el('strong', '', {}, el('bdi', '', { text: name })), text && el('small', '', { text })), badge, icon(CHEVRON));

    function machineList() {
      const search = ['cutSpeed', 'pierceTime', 'rate'].map(key => fieldLabel(key, model.fields.machine[key]));
      const rows = draft.machines.map(item => {
        const text = [choiceLabel(model, 'type', item.type), display(model.fields.machine.powerW, item.powerW, system()), sizeOf(item),
          `${t('profiles.presets')}: ${item.materialIds.length}`].filter(Boolean).join(' · ');
        return listRow(MACHINE, nameOf(item), text, search, () => openMachine(item),
          item.id === draft.selectedMachineId && el('span', 'profile-badge', { text: t('profiles.inUse') }));
      });
      return [heading(t('settings.pageMachine'), t('profiles.machinesHint')), group('', card(rows, !rows.length && el('p', 'profile-empty', { text: t('profiles.noMachines') }),
        button('profile-add', '+ ' + t('profiles.add'), addMachine)))];
    }

    function sizeOf(item) {
      return item.widthMm > 0 && item.heightMm > 0
        ? root.NestUnits.formatDimensions(item.widthMm, item.heightMm, { system: system() }).replaceAll(' ', '\u00a0') : '';
    }

    function machineView(item) {
      const layer = layersOf(item).find(entry => entry.id === view.layerId);
      const entry = view.sub === 'presets' && item.materialIds.includes(view.materialId) && material(view.materialId);
      if (entry) {
        const source = root.NestNce.presetOf(draft, item, entry.id);
        if (view.parameters && source) return parametersPage(item, entry, source);
        return layer ? valuesPage(item, entry, layer, source) : presetPage(item, entry, source);
      }
      if (layer) return layerPage(item, layer);
      return { details: detailsPage, layers: layersPage, presets: presetsPage }[view.sub]?.(item) || overview(item);
    }

    // The way back, the title and what can be done with the whole page.
    const pageHead = (parent, target, title, text, ...actions) => [
      button('profile-back', null, () => go(target, target.focus), {}, icon(BACK), el('bdi', '', { text: parent })),
      el('header', 'profile-head', {}, title, actions, text && el('p', 'settings-page-desc', { text })),
    ];
    const pageTitle = text => el('h2', 'settings-page-title', {}, el('bdi', '', { text }));
    const spacer = () => el('span', 'profile-grow');

    // File names and numbers with units keep their order in a right-to-left page.
    const summary = text => el('span', 'profile-summary', {}, el('bdi', '', { text }));
    // A line that opens a page: its name, what is set there, an arrow.
    const linkRow = (key, title, text, act) => button('setting-row profile-open', null, act, { 'data-open': key },
      el('span', 'setting-label', { text: title }), summary(text), icon(CHEVRON));
    // A label with a gray line below it, and a layer's dot before it.
    const twoLines = (title, text, dot) => el('span', 'setting-label profile-dot-label', {}, dot, el('span', '', {}, el('bdi', '', { text: title }), text && el('small', '', {}, el('bdi', '', { text }))));
    const textRow = (title, text) => el('div', 'setting-row', {}, el('span', 'setting-label', { text: title }), summary(text));

    const group = (title, card, action, hint) => el('section', 'settings-group profile-group', {},
      (title || action) && el('header', 'profile-group-head', {}, el('h3', 'settings-group-title', { text: title, title: hint }), action), card);
    const card = (...children) => el('div', 'settings-card', {}, ...children);

    function overview(item) {
      const inUse = item.id === draft.selectedMachineId;
      const open = sub => () => go({ machineId: item.id, sub });
      const about = [choiceLabel(model, 'type', item.type), item.controller !== 'generic' && choiceLabel(model, 'controller', item.controller),
        display(model.fields.machine.powerW, item.powerW, system()), sizeOf(item)].filter(Boolean).join(' · ');
      return [
        pageHead(t('settings.pageMachine'), { page: 'machine', focus: '.profile-hit' }, pageTitle(nameOf(item)), null,
          inUse && el('span', 'profile-badge', { text: t('profiles.inUse') }), spacer(),
          !inUse && button('btn-secondary profile-small', t('profiles.useMachine'), () => change(() => { draft.selectedMachineId = item.id; })),
          menu('machine', DOTS, t('profiles.moreActions'), [[t('profiles.duplicate'), () => copyMachine(item)], [t('layoutEditor.delete'), () => removeMachine(item), 'is-danger']])),
        group('', card(
          linkRow('details', t('profiles.details'), about, open('details')),
          linkRow('layers', t('profiles.layers'), layersOf(item).map(layerName).join(', '), open('layers')),
          linkRow('presets', t('profiles.presets'), item.materialIds.map(id => label(material(id))).join(' · ') || t('cam.none'), open('presets')),
        )),
        // Explained where it is missed: a tooltip, and a line without a speed.
        group(t('profiles.estimates'), estimates(item), null, t('profiles.estimatesHint')),
      ];
    }

    function detailsPage(item) {
      return [pageHead(nameOf(item), { machineId: item.id, focus: '[data-open="details"]' }, pageTitle(t('profiles.details'))),
        group('', card(fieldsFor('machine', item, { owner: item, more: t('profiles.moreDetails'), set: (key, value) => {
          if (key === 'type' || key === 'controller') return changeEquipment(item, key, value);
          typed();
          item[key] = value;
        } }))),
        el('p', 'setting-hint profile-note', {}, t('profiles.supportNote') + ' ', button('setting-hint-action', t('profiles.contactSupport'), () => contactSupport?.()))];
    }

    // ── Presets ────────────────────────────────────────────────

    // One line for each material: the file its values are from, or its main ones.
    function presetsPage(item) {
      const layers = layersOf(item).sort((a, b) => model.cuts(b) - model.cuts(a));
      const about = id => root.NestNce.presetOf(draft, item, id)?.name
        || layers.map(layer => valuesText(item, layer, id)).find(({ text, general }) => text && !general)?.text || t('profiles.notSet');
      const rows = item.materialIds.map(id => linkRow(id, label(material(id)), about(id), () => go({ machineId: item.id, sub: 'presets', materialId: id })));
      const add = () => {
        show({ machineId: item.id, sub: 'presets', picking: 'list' });
        render();
        focus('.profile-picker :is(select, input)');
      };
      return [pageHead(nameOf(item), { machineId: item.id, focus: '[data-open="presets"]' }, pageTitle(t('profiles.presets')), t('profiles.presetsHint')),
        group('', card(rows, !rows.length && !view.picking && el('p', 'profile-empty', { text: t('profiles.noPresets') }),
          view.picking ? materialPicker(item) : button('profile-add', '+ ' + t('profiles.addPreset'), add)))];
    }

    async function importPreset(item, entry, trigger) {
      const token = generation;
      if (trigger) trigger.disabled = true;
      try {
        const { source, canceled } = await root.electronAPI.importNcePreset();
        const gone = token !== generation || machine() !== item || item.controller !== 'weihong' || !item.materialIds.includes(entry.id);
        if (canceled || gone) return;
        if (!source) return error(t('nce.failed'));
        let set = [];
        const act = () => {
          // Marking runs first, so its layer goes on top.
          set = root.NestNce.applyPreset(draft, model, item, entry.id, source, operation => {
            const layer = newLayer(item, operation);
            if (operation === 'mark') {
              draft.layers.splice(draft.layers.indexOf(layer), 1);
              draft.layers.splice(draft.layers.findIndex(other => other.machineId === item.id), 0, layer);
            }
            return layer;
          });
          show({ machineId: item.id, sub: 'presets', materialId: entry.id });
        };
        change(act, () => t('nce.imported', { name: source.name, layers: set.map(layerName).join(', ') }));
        focus('.profile-back');
      } catch {
        if (token === generation) error(t('nce.failed'));
      } finally {
        if (trigger) trigger.disabled = false;
      }
    }

    // The kerf from Nesting counts for every material. Switched on, this one has
    // its own, 0 included.
    function kerfCard(item, entry) {
      const own = Object.hasOwn(item.kerfs || {}, entry.id);
      const toggle = el('input', '', { type: 'checkbox', checked: own, 'aria-label': t('profiles.kerfOverride'), onchange: () => {
        typed();
        model.setKerf(item, entry.id, toggle.checked ? kerf() : null);
        render();
        focus(`[data-profile-field="preset.${toggle.checked ? 'kerf' : 'kerfOverride'}"]`);
      } });
      toggle.dataset.profileField = 'preset.kerfOverride';
      const general = root.NestUnits.formatLength(kerf(), { system: system(), metricPrecision: 3, imperialPrecision: 4 });
      return group('', card(
        el('div', 'setting-row', {}, el('span', 'setting-label', { text: t('profiles.kerfOverride') }), el('label', 'toggle', {}, toggle, el('span', 'toggle-track'))),
        own && input({ model, scope: 'preset', key: 'kerf', line: true, value: item.kerfs[entry.id], system: system(), fallback: kerf(), set: value => {
          typed();
          model.setKerf(item, entry.id, value);
          toggle.checked = value !== null; // an emptied field is the general kerf again
        } }),
        el('p', 'setting-hint', { text: own ? t(item.kerfBy === 'software' ? 'profiles.kerfSoftwareHint' : 'profiles.kerfHint') : t('profiles.kerfGeneral', { value: general }) })));
    }

    // The values of one material: the file they are from, if any, then a line
    // for each layer.
    function presetPage(item, entry, source) {
      const replace = () => { render(); void importPreset(item, entry); };
      const removeFile = () => change(() => root.NestNce.removePreset(draft, item, entry.id), t('profiles.deleted', { name: source.name }));
      return [pageHead(t('profiles.presets'), { machineId: item.id, sub: 'presets', focus: `[data-open="${entry.id}"]` }, pageTitle(label(entry)), null, spacer(),
        menu('preset', DOTS, t('profiles.moreActions'), [[t('profiles.editMaterial'), () => openMaterial(entry.id)],
          ...(source ? [[t('nce.replace'), replace], [t('nce.unlink'), removeFile]] : []),
          [t('profiles.removePreset'), () => removePreset(item, entry.id), 'is-danger']])),
      item.controller === 'weihong' && group('', source
        ? card(textRow(t('nce.file'), source.name), linkRow('parameters', t('nce.parameters'), String(root.NestNcePresets.count(source)),
          () => go({ machineId: item.id, sub: 'presets', materialId: entry.id, parameters: true })))
        : card(el('div', 'setting-row', {}, twoLines(t('nce.file'), t('nce.fileHint')),
          button('btn-secondary profile-small', t('nce.import'), event => importPreset(item, entry, event.currentTarget), { 'data-import': entry.id })))),
      kerfCard(item, entry),
      group(t('profiles.layers'), card(layersOf(item).map(layer => {
        const link = source && recipe(entry.id, layer.id)?.native, { text, general } = valuesText(item, layer, entry.id);
        return button('setting-row profile-open' + (layer.enabled === 'no' ? ' is-off' : ''), null,
          () => go({ machineId: item.id, sub: 'presets', materialId: entry.id, layerId: layer.id }),
          { 'data-open': layer.id, title: general ? t('profiles.generalSpeed') : null },
          twoLines(layerName(layer), link && root.NestNcePresets.layerName(source, link.index % 8), swatch(layer.color)),
          summary(text || t('profiles.notSet')), icon(CHEVRON));
      })))];
    }

    // What one layer cuts the material with. Values from a file are read-only:
    // an export writes the file's own.
    function valuesPage(item, entry, layer, source) {
      const saved = recipe(entry.id, layer.id), values = saved?.parameters || {}, fields = model.fields.recipe;
      const linked = source && saved?.native;
      const inputs = skip => fieldsFor('recipe', values, { owner: item, operation: layer.operation, skip,
        fallback: model.cuts(layer) ? defaults(item) : {}, more: t('profiles.fineTuning'), set: (key, value) => {
          typed();
          setParameter(entry.id, layer.id, key, value);
        } });
      const shown = ['speed', 'power', 'frequency', 'duty', 'focus'].filter(key => display(fields[key], values[key], system()));
      const pick = index => {
        change(() => {
          if (index !== null) root.NestNce.linkLayer(draft, model, layer.id, entry.id, { sourceId: source.id, table: 'A', index });
          // Without any link left, the material no longer uses the file.
          else root.NestNce.unlinkLayer(draft, item, layer.id, entry.id);
        }, () => !item.nceSources?.some(other => other.id === source.id) && t('profiles.deleted', { name: source.name }));
        focus(`[data-nce="${layer.id}"]`);
      };
      return [pageHead(label(entry), { machineId: item.id, sub: 'presets', materialId: entry.id, focus: `[data-open="${layer.id}"]` }, pageTitle(layerName(layer))),
        source && group('', card(root.NestNcePresets.layerChoice({ source, index: linked ? linked.index % 8 : null, key: layer.id, pick }))),
        group('', card(...(linked ? [
          shown.map(key => textRow(fieldLabel(key, fields[key]), display(fields[key], values[key], system()) + (key === 'speed' ? ' ' + unitOf(fields[key], system()) : ''))),
          // Only estimates use it, so it is still Kenzap's to know.
          ...inputs(Object.keys(fields).filter(key => key !== 'pierceTime')), el('p', 'setting-hint', { text: t('nce.readOnly') }),
        ] : inputs([]))))];
    }

    // All that is in the file, for those who want to look.
    const parametersPage = (item, entry, source) => [
      pageHead(source.name, { machineId: item.id, sub: 'presets', materialId: entry.id, focus: '[data-open="parameters"]' }, pageTitle(t('nce.parameters'))),
      root.NestNcePresets.parameters(source),
    ];

    function estimates(item) {
      const code = currency();
      const noSpeed = el('p', 'setting-hint', { text: t('profiles.noSpeedHint'), hidden: item.cutSpeed > 0 });
      return card(fieldsFor('machine', item, { owner: item, group: 'estimates', set: (key, value) => {
        typed();
        item[key] = value;
        noSpeed.hidden = item.cutSpeed > 0;
      }, units: { rate: code ? `${root.NestUnits.currencySymbol(code)}/h` : '/h' } }), noSpeed);
    }

    // ── Layers ─────────────────────────────────────────────────

    const swatch = color => {
      const node = el('i');
      node.style.background = color;
      return node;
    };

    // Which lines a layer applies to, in words.
    function ruleText(layer) {
      if (layer.rule === 'holes') return t('profiles.holesUpTo', { size: display(model.fields.layer.maxSize, layer.maxSize, system()) || '—' });
      if (layer.rule !== 'auto') return t(`profiles.${layer.rule}`);
      const { cuts, marks } = model.fallbacks(draft.layers.filter(entry => entry.machineId === layer.machineId));
      const rule = layer === cuts ? t('profiles.rest') : layer === marks ? t('profiles.marks')
        : t('cam.dxfLayerNamed', { name: [layerName(layer), ...model.linksOf(layer)].join(', ') });
      return layer.sourceColors.trim() ? rule + ' · ' + layer.sourceColors.trim() : rule;
    }

    // Moves a layer within its machine; the other machines' layers stay put.
    function moveLayer(item, from, to) {
      const own = layersOf(item);
      if (from === to || !own[from] || !own[to]) return;
      change(() => {
        own.splice(to, 0, ...own.splice(from, 1));
        let next = 0;
        draft.layers = draft.layers.map(layer => (layer.machineId === item.id ? own[next++] : layer));
      });
    }

    // Speed and power of a layer for a material; `general` for the machine's speed.
    function valuesText(item, layer, materialId) {
      const values = recipe(materialId, layer.id)?.parameters || {}, { speed, power } = model.fields.recipe;
      const own = display(speed, values.speed, system());
      const general = !own && model.cuts(layer) && hint(speed, item.cutSpeed, system());
      const shown = own || general;
      return { text: [shown && `${shown} ${unitOf(speed, system())}`, display(power, values.power, system())].filter(Boolean).join(' · '), general: !!general };
    }

    let dragged = null;
    function layerRow(item, layer, index, layers) {
      const on = layer.enabled !== 'no';
      const open = () => go({ machineId: item.id, sub: 'layers', layerId: layer.id });
      const node = el('div', 'profile-layer' + (on ? '' : ' is-off'), { 'data-layer': layer.id, draggable: layers.length > 1,
        onclick: event => { if (!event.target.closest('button')) open(); },
        ondragstart: event => { dragged = index; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', layer.id); },
        ondragend: () => { dragged = null; node.classList.remove('is-before', 'is-after'); },
        ondragover: event => {
          if (dragged === null) return;
          event.preventDefault();
          const { top, height } = node.getBoundingClientRect(), after = event.clientY > top + height / 2;
          node.classList.toggle('is-before', !after);
          node.classList.toggle('is-after', after);
        },
        ondragleave: () => node.classList.remove('is-before', 'is-after'),
        ondrop: event => {
          if (dragged === null) return;
          event.preventDefault();
          const from = dragged, before = index + (node.classList.contains('is-after') ? 1 : 0);
          dragged = null;
          node.classList.remove('is-before', 'is-after');
          moveLayer(item, from, before > from ? before - 1 : before);
        } });
      const grip = button('profile-grip', null, () => {}, { title: t('profiles.dragHint'), 'aria-label': t('profiles.moveLayer', { name: layerName(layer) }), disabled: layers.length < 2,
        onkeydown: event => {
          const to = index + ({ ArrowUp: -1, ArrowDown: 1 }[event.key] || 0);
          if (to === index) return;
          event.preventDefault();
          moveLayer(item, index, to);
          focus(`[data-layer="${layer.id}"] .profile-grip`);
        } }, icon(GRIP));
      const use = button('profile-switch', null, () => {
        typed();
        layer.enabled = on ? 'no' : 'yes';
        render();
        focus(`[data-layer="${layer.id}"] .profile-switch`);
      }, { role: 'switch', 'aria-checked': on, 'aria-label': t('profiles.useLayer', { name: layerName(layer) }) });
      const applies = ruleText(layer);
      node.append(grip, button('profile-layer-name', null, open, {}, swatch(layer.color), el('span', '', { text: layerName(layer) })),
        el('span', 'profile-layer-rule', { text: applies, title: applies }), use, icon(CHEVRON));
      return node;
    }

    // The layers from top to bottom as they run.
    function layersPage(item) {
      const layers = layersOf(item), covered = !!model.fallbacks(layers).cuts;
      return [pageHead(nameOf(item), { machineId: item.id, focus: '[data-open="layers"]' }, pageTitle(t('profiles.layers')), t('profiles.layersHint')),
        group('', el('div', 'settings-card profile-table', {},
          layers.map((layer, index) => layerRow(item, layer, index, layers)),
          !covered && el('p', 'profile-warning', { text: t('profiles.noRest') }),
          el('div', 'profile-add-layer', {}, menu('layers', null, t('profiles.addLayer'),
            model.choices('operation', model.fields.layer.operation, item).map(operation => [t(`profiles.${operation}`), () => {
              change(() => {
                show({ machineId: item.id, sub: 'layers', layerId: newLayer(item, operation).id });
              });
              focus('[data-profile-field="layer.name"]', true);
            }]), true))))];
    }

    // One layer: what it is and applies to. Its values are in the presets.
    function layerPage(item, layer) {
      const layers = layersOf(item), title = pageTitle(layerName(layer));
      const skip = ['enabled', layer.rule !== 'holes' && 'maxSize', layer.rule !== 'auto' && 'sourceLayer',
        layer.rule !== 'auto' && model.validSourceColors(layer.sourceColors) && 'sourceColors'];
      const fields = fieldsFor('layer', layer, { owner: item, operation: layer.operation, more: t('profiles.moreDetails'), skip,
        placeholders: { dxfLayer: layer.rule === 'auto' ? t('profiles.asDrawn') : layerName(layer), sourceLayer: t('profiles.sourceExample'), sourceColors: '3, 5, #12AB34' }, set: (key, value) => {
          if (key === 'operation') {
            change(() => {
              // A name the app gave follows the type; a typed one stays.
              const named = layer.name.trim().replace(/ \d+$/, '') !== t(`profiles.${layer.operation}`);
              layer.operation = value;
              if (!named) layer.name = uniqueName(t(`profiles.${value}`), layers.filter(entry => entry !== layer));
              model.syncFields('layer', layer, item);
              model.pruneRecipes(draft, item);
            });
            return focus('[data-profile-field="layer.operation"]');
          }
          typed();
          layer[key] = value;
          if (key === 'rule') {
            render();
            return focus('[data-profile-field="layer.rule"]');
          }
          if (key !== 'name') return;
          title.replaceChildren(el('bdi', '', { text: layerName(layer) }));
          if (layer.rule !== 'auto') byId('machinesView').querySelector('[data-profile-field="layer.dxfLayer"]').placeholder = layerName(layer);
        } });
      return [pageHead(t('profiles.layers'), { machineId: item.id, sub: 'layers', focus: `[data-layer="${layer.id}"] .profile-layer-name` }, title, null, spacer(),
        layers.length > 1 && menu('layer', DOTS, t('profiles.moreActions'), [[t('profiles.removeLayer'), () => {
          change(() => { removeLayers([layer]); show({ machineId: item.id, sub: 'layers' }); }, t('profiles.deleted', { name: layerName(layer) }));
        }, 'is-danger']])),
      group('', card(fields))];
    }

    function keepMaterial(entry) {
      const trial = { ...draft, materials: [...draft.materials, entry] };
      const issue = model.problem(trial);
      return issue?.item === entry ? t(`profiles.${issue.message}`) : '';
    }

    function materialPicker(item) {
      const left = draft.materials.filter(entry => !item.materialIds.includes(entry.id));
      const making = view.picking === 'new' || !left.length;
      const cancel = button('profile-link', t('common.cancel'), () => { view.picking = null; render(); focus('.profile-add'); });
      if (making) {
        const form = newMaterialForm({ model, system: system(), actions: [cancel], submit: entry => {
          const problem = keepMaterial(entry);
          if (!problem) addPreset(item, entry.id, entry);
          return problem;
        } });
        return el('div', 'profile-edit profile-picker', {}, form);
      }
      const select = el('select', '', { onchange: () => { if (select.value) addPreset(item, select.value); } });
      select.append(new Option('—', ''), ...left.map(entry => new Option(label(entry), entry.id)));
      return el('div', 'profile-edit profile-picker', {},
        el('div', 'profile-grid', {}, el('label', 'profile-field is-wide', {}, el('span', '', { text: t('profiles.choose') }), el('span', 'profile-box', {}, select))),
        el('div', 'profile-foot', {}, button('profile-link', t('profiles.newMaterial'), () => { view.picking = 'new'; render(); focus('.profile-picker input'); }), cancel));
    }

    function materialList() {
      const search = ['thicknessMm', 'grade', 'category'].map(key => fieldLabel(key, model.fields.material[key]));
      const rows = draft.materials.map(item => {
        const machines = draft.machines.filter(owner => owner.materialIds.includes(item.id)).map(nameOf).join(', ');
        const text = [item.category && choiceLabel(model, 'category', item.category), machines && `${t('profiles.setUpOn')}: ${machines}`].filter(Boolean).join(' · ');
        return listRow(MATERIAL, label(item), text, search, () => openMaterial(item.id));
      });
      return [heading(t('profiles.materials'), t('profiles.materialsHint')), group('', card(rows, !rows.length && el('p', 'profile-empty', { text: t('profiles.noMaterials') }),
        button('profile-add', '+ ' + t('profiles.addMaterial'), addMaterial)))];
    }

    function materialPage(item) {
      const title = pageTitle(label(item));
      return [pageHead(t('profiles.materials'), { page: 'material', focus: '.profile-hit' }, title, null, spacer(),
        menu('material', DOTS, t('profiles.moreActions'), [[t('profiles.duplicate'), () => copyMaterial(item)], [t('layoutEditor.delete'), () => removeMaterial(item), 'is-danger']])),
      group('', card(fieldsFor('material', item, { more: t('profiles.moreDetails'), set: (key, value) => {
        typed();
        item[key] = value;
        title.replaceChildren(el('bdi', '', { text: label(item) }));
      } })))];
    }

    function render() {
      const content = byId('settingsContent'), top = content?.scrollTop;
      byId('machineLoadError').hidden = !failed;
      const open = machine();
      byId('machinesView').replaceChildren(...(draft ? open ? machineView(open) : machineList() : [heading(t('settings.pageMachine'), t('profiles.machinesHint'))]).flat().filter(Boolean));
      const entry = draft && view.page === 'material' && material(view.materialId);
      byId('materialsView').replaceChildren(...(draft ? entry ? materialPage(entry) : materialList() : [heading(t('profiles.materials'), t(failed ? 'profiles.loadError' : 'profiles.materialsHint'))]).flat().filter(Boolean));
      if (content) content.scrollTop = top;
      if (draft) {
        machinesChanged?.(draft.machines, model.layerPlan(draft).some(layer => layer.takes === 'marks'));
        enhanceSelects?.();
      }
      refreshSearch();
    }

    // ── Opening and saving ─────────────────────────────────────

    async function open() {
      const token = ++generation;
      draft = null;
      failed = false;
      view = {};
      note('');
      render();
      try {
        const { library, catalog } = await root.electronAPI.loadMachineProfiles();
        if (token !== generation) return;
        model ??= root.NestProfileModel(catalog);
        draft = model.validate(library);
        // A machine has at least one layer; those saved without get "Cut".
        for (const item of draft.machines) if (!layersOf(item).length) newLayer(item, 'cut');
        original = JSON.stringify(draft);
      } catch (err) {
        if (token !== generation) return;
        draft = null;
        failed = true;
        console.error('[Profiles] Load failed', err);
      }
      render();
    }

    // Opens the place a value has to be corrected.
    function showProblem({ scope, item, materialId, field, message }) {
      if (!scope || !model.fields[scope][field]) return error(t('profiles.invalidValue'));
      if (scope === 'material') {
        reveal('material');
        view = { page: 'material', materialId: item.id };
      } else {
        const layer = scope === 'recipe' ? draft.layers.find(entry => entry.id === item.layerId) : scope === 'layer' ? item : null;
        reveal('machine');
        show({ machineId: layer ? layer.machineId : item.id, layerId: layer?.id, materialId: materialId ?? item.materialId,
          sub: ['recipe', 'preset'].includes(scope) ? 'presets' : layer ? 'layers' : model.fields.machine[field].group ? undefined : 'details' });
      }
      render();
      focus(`[data-profile-field="${scope}.${field}"]`)?.setAttribute('aria-invalid', 'true');
      error(t(`profiles.${message}`) + (field === 'sourceColors' ? ' ACI 1–255, #RRGGBB' : ''));
    }

    // Answers false when something has to be corrected first.
    async function save() {
      if (!draft) return true;
      const issue = model.problem(draft);
      note('');
      if (issue) {
        showProblem(issue);
        return false;
      }
      for (const item of [...draft.machines, ...draft.materials, ...draft.layers]) item.name = item.name.trim();
      if (JSON.stringify(draft) === original) return true;
      const result = await root.electronAPI.saveMachineProfiles(draft);
      if (!result.success) {
        error(t(result.conflict ? 'profiles.conflict' : 'settings.saveFailed'));
        return false;
      }
      draft.revision = result.revision;
      original = JSON.stringify(draft);
      return true;
    }

    function close() {
      generation++;
      draft = null;
      original = null;
      undoTo = null;
    }

    // Back to both lists: a page was picked on the left, or a search started.
    function home(page) {
      const open = view.machineId || view.materialId || view.menu;
      view = { page };
      if (open) render();
    }

    byId('settingsUndo').addEventListener('click', undo);
    document.addEventListener?.('pointerdown', event => {
      if (!view.menu || event.target.closest?.('.profile-menu-wrap')) return;
      view.menu = null;
      render();
    });

    // The layers of the machine in use: from the Layers tool on the canvas.
    function showLayers() {
      const item = draft?.machines.find(entry => entry.id === draft.selectedMachineId);
      if (!item) return reveal('machine');
      openMachine(item, 'layers');
      focus('.profile-layer .profile-layer-name');
    }

    return { open, close, save, render, home, showLayers };
  }

  root.NestSettingsProfiles = { createEditor };
})(window);
