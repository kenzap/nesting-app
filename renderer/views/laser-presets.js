'use strict';

// Machine and material presets in Settings › Laser, read from the user's
// LaserGRBL material database (main/utils/laser-material-db.js). Search the
// machine, then pick the material; each matching preset is a button. A "cut"
// preset fills cutting speed, power and passes; an "engrave" preset fills
// engraving speed and power. Values land in the dialog fields and are saved
// with Apply, like any other edit. The last machine is remembered.
// Own presets: the current cutting or engraving values saved under the
// machine and material typed in, kept in this app (localStorage) and listed
// with LaserGRBL's, marked as own and removable.
(function defineLaserPresets(globalScope) {
  const MACHINE_KEY = 'nest.laserMachine';
  const OWN_KEY = 'nest.laserPresets.own';
  const OWN_LIMIT = 500;

  function readOwn() {
    try {
      const list = JSON.parse(localStorage.getItem(OWN_KEY) || '[]');
      return Array.isArray(list) ? list.filter(p => p && typeof p.model === 'string' && typeof p.material === 'string'
        && ['cut', 'engrave'].includes(p.action) && Number.isFinite(p.power) && Number.isFinite(p.speed))
        .map(p => ({ ...p, own: true })) : [];
    } catch {
      return [];
    }
  }
  const writeOwn = list => localStorage.setItem(OWN_KEY,
    JSON.stringify(list.slice(-OWN_LIMIT).map(({ own, ...preset }) => preset)));
  const byText = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

  function createLaserPresets({ apply, read }) {
    const t = (...args) => globalScope.NestI18n.t(...args);
    const machineSelect = document.getElementById('laserPresetMachine');
    const materialSelect = document.getElementById('laserPresetMaterial');
    const list = document.getElementById('laserPresetList');
    const ownMaterial = document.getElementById('laserOwnMaterial');
    let grblPresets = [];
    let presets = [];
    let machines = [];
    let machine = '';
    // The preset picked last; only that one is marked.
    let selected = null;

    const actionLabel = preset => (preset.action === 'cut' ? t('settings.presetCut')
      : preset.action === 'engrave' ? t('settings.presetEngrave') : preset.action);
    const thickness = preset => (preset.thickness && preset.thickness !== '-' ? preset.thickness : '');

    function setHint(text, applied = false) {
      const hint = document.getElementById('laserPresetHint');
      if (!hint) return;
      hint.textContent = text;
      hint.classList.toggle('applied', applied);
    }

    function fillSelect(select, values, placeholder) {
      const first = new Option(placeholder, '');
      first.disabled = true;
      select.replaceChildren(first, ...values.map(value => new Option(value, value)));
      select.value = '';
      select.disabled = !values.length;
    }

    function showMaterials() {
      const materials = [...new Set(presets.filter(p => p.model === machine).map(p => p.material))].sort(byText);
      fillSelect(materialSelect, materials, t('settings.laserChooseMaterial'));
      list.replaceChildren();
    }

    function refreshMachines() {
      presets = [...readOwn(), ...grblPresets];
      machines = [...new Set(presets.map(p => p.model))].sort(byText);
      document.getElementById('laserPresetMachines')?.replaceChildren(...machines.map(name => new Option(name)));
    }

    function showPresets() {
      const matches = presets
        .filter(p => p.model === machine && p.material === materialSelect.value)
        .sort((a, b) => Number(!!b.own) - Number(!!a.own) || byText(a.action, b.action) || byText(thickness(a), thickness(b)));
      list.replaceChildren(...matches.map(preset => {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'laser-preset';
        button.classList.toggle('is-selected', selected === preset);
        button.setAttribute('aria-pressed', String(selected === preset));
        if (preset.remarks) button.title = preset.remarks;
        const title = document.createElement('span');
        title.textContent = [actionLabel(preset), thickness(preset), preset.own ? t('settings.laserOwnTag') : ''].filter(Boolean).join(' · ');
        const detail = document.createElement('small');
        detail.textContent = t('settings.laserPresetValues', { power: preset.power, speed: preset.speed, passes: preset.cycles || 1 });
        button.append(title, detail);
        button.addEventListener('click', () => choose(preset));
        item.append(button);
        if (preset.own) {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'laser-preset-delete';
          remove.textContent = '×';
          remove.title = t('settings.laserOwnDelete');
          remove.setAttribute('aria-label', t('settings.laserOwnDelete'));
          remove.addEventListener('click', () => removeOwn(preset));
          item.append(remove);
        }
        return item;
      }));
    }

    function choose(preset) {
      if (preset.action === 'cut') {
        apply({ cutSpeed: preset.speed, cutPower: preset.power, laserPasses: preset.cycles || 1 });
      } else if (preset.action === 'engrave') {
        // LaserGRBL's engrave presets are meant for pictures, so they set both.
        apply({ engraveSpeed: preset.speed, engravePower: preset.power, imageSpeed: preset.speed, imagePower: preset.power });
      } else {
        return;
      }
      selected = preset;
      showPresets();
      setHint(t(preset.action === 'cut' ? 'settings.laserPresetAppliedCut' : 'settings.laserPresetAppliedEngrave', {
        speed: preset.speed, power: preset.power, passes: preset.cycles || 1,
      }), true);
    }

    const sameSlot = (a, b) => a.model === b.model && a.material === b.material && a.action === b.action;

    // Saves the dialog's current cutting or engraving values as an own preset,
    // replacing an own preset of the same machine, material and kind.
    function saveOwn(action) {
      const model = machineSelect.value.trim().slice(0, 120);
      const material = (ownMaterial?.value || '').trim().slice(0, 120);
      if (!model || !material) {
        setHint(t('settings.laserOwnNeedNames'));
        (model ? ownMaterial : machineSelect)?.focus();
        return;
      }
      const number = key => Math.max(0, Number(read(key)) || 0);
      const preset = action === 'cut'
        ? { model, material, thickness: '', action, speed: number('cutSpeed'), power: number('cutPower'), cycles: Math.max(1, Math.round(number('laserPasses'))) }
        : { model, material, thickness: '', action, speed: number('engraveSpeed'), power: number('engravePower'), cycles: 1 };
      writeOwn([...readOwn().filter(p => !sameSlot(p, preset)), preset]);
      refreshMachines();
      machine = model;
      localStorage.setItem(MACHINE_KEY, model);
      showMaterials();
      materialSelect.value = material;
      selected = presets.find(p => p.own && sameSlot(p, preset)) || null;
      showPresets();
      setHint(t('settings.laserOwnSaved', { material, speed: preset.speed, power: preset.power, passes: preset.cycles }), true);
    }

    function removeOwn(preset) {
      writeOwn(readOwn().filter(p => !sameSlot(p, preset)));
      const material = materialSelect.value;
      refreshMachines();
      if (selected && sameSlot(selected, preset)) selected = null;
      showMaterials();
      if ([...materialSelect.options].some(option => option.value === material)) {
        materialSelect.value = material;
        showPresets();
      }
    }

    async function bind() {
      if (!machineSelect || !materialSelect || !list) return;
      // Free text with a datalist: the materials follow once the text names a machine.
      machineSelect.addEventListener('input', () => {
        const typed = machineSelect.value.trim().toLowerCase();
        const match = machines.find(name => name.toLowerCase() === typed) || '';
        if (match === machine) return;
        machine = match;
        if (match) localStorage.setItem(MACHINE_KEY, match);
        showMaterials();
      });
      machineSelect.addEventListener('focus', () => machineSelect.select());
      materialSelect.addEventListener('change', () => {
        if (ownMaterial) ownMaterial.value = materialSelect.value;
        showPresets();
      });
      document.getElementById('laserSaveCut')?.addEventListener('click', () => saveOwn('cut'));
      document.getElementById('laserSaveEngrave')?.addEventListener('click', () => saveOwn('engrave'));
      const result = await window.electronAPI?.laserPresets?.().catch(() => null);
      grblPresets = result?.presets || [];
      refreshMachines();
      fillSelect(materialSelect, [], t('settings.laserChooseMaterial'));
      setHint(grblPresets.length ? t('settings.laserPresetSource', { count: grblPresets.length }) : t('settings.laserPresetMissing'));
      const saved = localStorage.getItem(MACHINE_KEY);
      if (saved && machines.includes(saved)) {
        machineSelect.value = saved;
        machine = saved;
        showMaterials();
      }
    }

    return { bind };
  }

  globalScope.NestLaserPresets = { createLaserPresets };
})(window);
