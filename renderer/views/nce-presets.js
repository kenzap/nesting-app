'use strict';

// The NCE file from NcEditor a preset in Settings → Machines can come from.
(function defineNcePresets(root) {
  const { el } = root.NestProfileFields;
  const nce = root.NestNce;
  const t = (...args) => root.NestI18n.t(...args);
  const code = row => row.table + row.index;
  const shortName = row => [code(row), nce.valueOf(row, 'Name'), nce.valueOf(row, 'Remarks')].filter(Boolean).join(' · ');

  // Imported sources are immutable. Reuse decoded fields while editing.
  const cache = new WeakMap();
  function recordsOf(source) {
    if (!cache.has(source)) cache.set(source, nce.readSource(source));
    return cache.get(source);
  }

  function select(key, title, list, selected, pick) {
    const node = el('select', '', { 'data-nce': key, 'aria-label': title, onchange: () => pick(node.value) },
      list.map(([value, name]) => new Option(name, value)));
    node.value = selected;
    return el('span', 'profile-box', {}, node);
  }
  const line = (title, control) => el('div', 'setting-row profile-line', {}, el('span', 'setting-label', { text: title }), control);

  // Table B repeats the eight layers of table A, once per piercing stage.
  const layersIn = source => recordsOf(source).filter(row => row.table === 'A');
  const layerName = (source, index) => {
    const row = layersIn(source)[index];
    return [index + 1, nce.valueOf(row, 'Name'), nce.valueOf(row, 'Remarks')].filter(Boolean).join(' · ');
  };

  // Which of the file's eight layers a layer of the machine uses.
  const layerChoice = ({ source, index, key, pick }) => line(t('nce.fileLayer'),
    select(key, t('nce.fileLayer'), [['', t('cam.none')], ...layersIn(source).map(row => [String(row.index), layerName(source, row.index)])],
      index === null ? '' : String(index), value => pick(value === '' ? null : Number(value))));

  // A value as it reads: without the quotes, and with the file's own
  // separators as line breaks. Text only, even when it is a native action.
  function shown(value) {
    if (value == null || value === '') return '—';
    // The file has 15.000000000000002 for 15. It keeps that; people need not see it.
    if (/^-?\d+\.\d{13,}$/.test(value)) value = String(Number(Number(value).toPrecision(12)));
    if (/^-?\d+\.\d+$/.test(value)) return root.NestUnits.localNumber(value);
    const text = value.length > 1 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1).replaceAll('""', '"') : value;
    return text.replace(/[\x07\x1d]/g, c => (c === '\x07' ? '\n' : ' = ')).trim() || '—';
  }

  // Everything in the file, one record at a time, read-only. Duplicate
  // parameters stay distinct when two records are compared.
  function parameters(source) {
    const rows = recordsOf(source), find = id => rows.find(row => code(row) === id);
    const names = rows.map(row => [code(row), shortName(row)]);
    let row = rows[0], other;
    const list = el('div', 'settings-card nce-values', {});
    const search = el('input', '', { type: 'search', 'aria-label': t('nce.filter') });
    function draw() {
      const pairs = new Map();
      for (const [side, entry] of [row, other].entries()) {
        const counts = new Map();
        for (const [name, value] of entry?.fields || []) {
          const index = counts.get(name) || 0;
          counts.set(name, index + 1);
          const id = name + ':' + index;
          if (!pairs.has(id)) pairs.set(id, [name, null, null]);
          pairs.get(id)[side + 1] = value;
        }
      }
      const query = search.value.trim().toLowerCase();
      const found = [...pairs.values()].filter(pair => [...pair, shown(pair[1]), shown(pair[2])].join(' ').toLowerCase().includes(query));
      const values = (a, b) => (other ? [a, b] : [a]).map(text => el('span', 'nce-value', { text, dir: 'auto' }));
      list.className = 'settings-card nce-values' + (other ? ' is-compared' : '');
      list.replaceChildren(...[
        other && found.length && el('div', 'setting-row nce-head', {}, el('span', 'setting-label'), values(code(row), code(other))),
        ...found.map(([name, a, b]) => {
          const texts = [shown(a), shown(b)].slice(0, other ? 2 : 1);
          // Long texts and tables get the full width, below their name.
          const long = texts.some(text => text.length > (other ? 18 : 36) || text.includes('\n'));
          return el('div', 'setting-row' + (long ? ' is-long' : '') + (other && texts[0] !== texts[1] ? ' is-different' : ''), {},
            el('span', 'setting-label', {}, el('bdi', '', { text: name })), values(...texts));
        }),
        !found.length && el('p', 'profile-empty', { text: t('settings.noResults', { query: search.value.trim() }) }),
      ].filter(Boolean));
    }
    search.addEventListener('input', draw);
    draw();
    return [
      el('section', 'settings-group profile-group', {}, el('div', 'settings-card', {},
        line(t('nce.record'), select('record', t('nce.record'), names, code(row), id => { row = find(id); draw(); })),
        line(t('nce.compare'), select('compare', t('nce.compare'), [['', t('cam.none')], ...names], '', id => { other = find(id); draw(); })),
        line(t('nce.filter'), el('span', 'profile-box', {}, search)))),
      el('section', 'settings-group profile-group', {}, list),
    ];
  }

  const count = source => recordsOf(source)[0].fields.length;

  root.NestNcePresets = { layerChoice, layerName, parameters, count };
})(window);
