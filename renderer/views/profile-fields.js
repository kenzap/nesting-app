'use strict';

// Inputs for the fields the profile catalog declares
// (shared/profiles/definitions), used by the Machines and Materials pages and
// by the "New material" form of the sheet dialogs. Lengths and speeds are
// stored in mm and shown in the user's unit.
(function defineProfileFields(root) {
  const t = (...args) => root.NestI18n.t(...args);
  const LENGTHS = new Set(['length', 'speed']);
  const precision = { imperialPrecision: 5, metricPrecision: 4 };

  // el('div', 'class', { attribute or property }, child, …); null children are skipped.
  function el(tag, className = '', props = {}, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null) continue;
      if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key.includes('-') || key === 'role') node.setAttribute(key, String(value));
      else node[key] = value;
    }
    node.append(...children.flat(2).filter(Boolean));
    return node;
  }

  const button = (className, text, onclick, props = {}, ...children) => el('button', className, { type: 'button', text, onclick, ...props }, ...children);

  function choiceLabel(model, key, value) {
    if (!value) return '—';
    if (key === 'controller' && model.controllers[value].name) return model.controllers[value].name;
    if (key === 'format') return value.toUpperCase();
    if (key === 'category') return t(`onboarding.materials.${value}Name`);
    if (value === 'none') return t('cam.none');
    return t(`${key === 'origin' ? 'settings' : 'profiles'}.${value}`);
  }

  const fieldLabel = (key, field) => t(field.label || `profiles.${key}`);

  function unitOf(field, system) {
    if (!LENGTHS.has(field.kind)) return field.unit || '';
    return root.NestUnits.unitLabel(system) + (field.kind === 'speed' ? '/min' : '');
  }

  const local = value => root.NestUnits.localNumber(value);

  // A value as a table shows it; '' when it isn't set.
  function display(field, value, system) {
    if (value === undefined || value === null || value === '') return '';
    if (!LENGTHS.has(field.kind)) return field.unit === '%' ? local(value) + '%' : [local(value), field.unit].filter(Boolean).join(' ');
    const text = local(root.NestUnits.formatInputLength(value, system, precision));
    return field.kind === 'speed' ? text : `${text} ${unitOf(field, system)}`;
  }

  // Tell layers apart on a dark and a light background.
  const COLORS = ['#4285f4', '#e0762f', '#16b8a3', '#b05cd6', '#d6a21b', '#e0567a', '#6bab3f'];

  // One of the colors above. A color saved before there was a set stays as
  // a choice of its own.
  function colorChoice({ field, scope, key, value, line, set }) {
    const name = `${scope}-${key}`;
    const colors = COLORS.includes(value) || !value ? COLORS : [value, ...COLORS];
    return el('div', line ? 'setting-row' : 'profile-field', {}, el('span', line ? 'setting-label' : '', { text: fieldLabel(key, field) }),
      el('div', 'profile-colors', { role: 'radiogroup', 'aria-label': fieldLabel(key, field) }, colors.map((color, i) => {
        const node = el('input', '', { type: 'radio', name, value: color, checked: color === value,
          'aria-label': `${fieldLabel(key, field)} ${i + 1}`, onchange: () => set(color) });
        node.dataset.profileField = `${scope}.${key}`;
        node.style.setProperty('--swatch', color);
        return node;
      })));
  }

  // The numbered buttons toggle the common DXF indices. Keep the text
  // editable for any of the other indices and exact six-digit RGB values.
  function sourceColors(node, label, line) {
    node.dir = 'ltr';
    node.spellcheck = false;
    node.setAttribute('aria-label', label);
    const tokens = () => node.value.split(',').map(value => value.trim()).filter(Boolean);
    const palette = ['#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ffffff'];
    const buttons = palette.map((color, i) => {
      const index = String(i + 1);
      const toggle = () => {
        const values = tokens();
        node.value = (values.includes(index) ? values.filter(v => v !== index) : [...values, index]).join(', ');
        node.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const title = 'ACI ' + index + ' · ' + color.toUpperCase();
      const swatch = button('profile-aci', index, toggle, { title, 'aria-label': title });
      swatch.style.setProperty('--swatch', color);
      return swatch;
    });
    const sync = () => {
      const active = tokens();
      buttons.forEach((swatch, i) => swatch.setAttribute('aria-pressed', String(active.includes(String(i + 1)))));
    };
    node.addEventListener('input', sync);
    sync();
    return el('div', line ? 'setting-row profile-line is-colors' : 'profile-field profile-source-colors', {}, el('span', line ? 'setting-label' : '', { text: label }),
      el('div', 'profile-color-row', {}, el('span', 'profile-box', {}, node),
        el('div', 'profile-colors', { role: 'group', 'aria-label': label, dir: 'ltr' }, buttons)));
  }

  // The gray value in an empty field: what an estimate uses instead.
  function hint(field, value, system) {
    if (!(value > 0)) return '';
    return LENGTHS.has(field.kind) ? local(root.NestUnits.formatInputLength(value, system, precision)) : local(value);
  }

  // One labelled input. `set` gets the new value: null for an empty number,
  // NaN for one that can't be read (the model then rejects it on Apply).
  // `line` puts the label and the field on one line, like the other settings.
  function input({ model, scope, key, value, unit, line, fallback, placeholder, machine, system, set }) {
    const field = model.fields[scope][key];
    if (field.kind === 'color') return colorChoice({ field, scope, key, value, line, set });
    const numeric = LENGTHS.has(field.kind) || field.kind === 'number';
    const select = field.kind === 'select';
    const node = el(select ? 'select' : 'input');
    node.dataset.profileField = `${scope}.${key}`;
    if (select) {
      node.append(...model.choices(key, field, machine).map(choice => new Option(choiceLabel(model, key, choice), choice)));
      node.value = value ?? '';
    } else {
      node.type = numeric ? 'number' : field.kind;
      node.autocomplete = 'off';
      if (field.kind === 'text') {
        node.maxLength = field.maxLength || 100;
        node.required = key === 'name';
      }
      if (numeric) {
        node.step = 'any';
        if (!field.signed) node.min = '0';
        if (field.max !== undefined) node.max = String(field.max);
      }
      node.value = LENGTHS.has(field.kind) && Number.isFinite(value)
        ? root.NestUnits.formatInputLength(value, system, precision) : value ?? '';
      node.placeholder = placeholder ?? hint(field, fallback, system);
    }
    node.addEventListener(select ? 'change' : 'input', () => {
      let next = node.value;
      if (numeric) {
        next = next === '' && !node.validity.badInput ? null : node.valueAsNumber;
        if (LENGTHS.has(field.kind) && next !== null) next = root.NestUnits.fromDisplayLength(next, system);
      }
      node.removeAttribute('aria-invalid');
      set(next);
    });
    unit ??= numeric && unitOf(field, system);
    const name = el('span', '', { text: fieldLabel(key, field) });
    if (key === 'sourceColors') return sourceColors(node, name.textContent, line);
    const box = el('span', 'profile-box', {}, node, unit && el('span', 'unit', { text: unit }));
    if (line) {
      name.className = 'setting-label';
      return el('label', 'setting-row profile-line', {}, name, box);
    }
    return el('label', 'profile-field', {}, name, box);
  }

  // "Mild steel S235, 2 mm": how a material reads outside its table.
  function materialName(material) {
    return [material.name.trim() || t('profiles.newMaterial'), material.grade.trim()].filter(Boolean).join(' ');
  }
  // Sheets keep this text, so it has a dot; localMaterial() is for showing it.
  function materialLabel(material, system) {
    const thickness = Number.isFinite(material.thicknessMm)
      && `${root.NestUnits.formatInputLength(material.thicknessMm, system, precision)} ${root.NestUnits.unitLabel(system)}`;
    return [materialName(material), thickness].filter(Boolean).join(', ');
  }

  // Name, grade and thickness for a material made on the spot. `submit` gets
  // the finished entry and answers an error text, or '' when it was kept.
  // `actions` are more buttons, after the one that adds it.
  function newMaterialForm({ model, system, submit, actions = [] }) {
    const material = model.syncFields('material', { id: root.crypto.randomUUID(), name: '' });
    const error = el('span', 'profile-error', { role: 'alert' });
    const send = async () => {
      error.textContent = material.name.trim()
        ? await submit({ ...material, name: material.name.trim() }) : t('profiles.uniqueEntry');
      if (error.textContent) node.querySelector('input').focus();
    };
    const node = el('div', 'profile-new', {},
      el('div', 'profile-grid', {}, ['name', 'grade', 'thicknessMm'].map(key => input({
        model, scope: 'material', key, value: material[key], system,
        set: value => { material[key] = value; error.textContent = ''; },
      }))),
      el('div', 'profile-foot', {}, button('btn-secondary', t('profiles.addMaterial'), send), actions, error));
    node.querySelector('[data-profile-field="material.name"]').placeholder = t('profiles.nameExample');
    node.querySelector('[data-profile-field="material.grade"]').placeholder = t('profiles.gradeExample');
    // Enter adds the material, not the sheet or setting around it.
    node.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.target.tagName !== 'INPUT') return;
      event.preventDefault();
      event.stopPropagation();
      void send();
    });
    return node;
  }

  root.NestProfileFields = { COLORS, el, button, input, hint, display, fieldLabel, unitOf, choiceLabel, materialName, materialLabel, newMaterialForm };
})(window);
