'use strict';

(function definePanels(root) {
  const svgNS = 'http://www.w3.org/2000/svg';
  // Whole millimetres, or metres for a long cut, with steady decimals:
  // [unit, millimetres in it, decimals].
  function cutUnit(length, system) {
    return system === 'imperial'
      ? length < 3048 ? ['in', 25.4, 1] : ['ft', 304.8, 1]
      : length < 1000 ? ['mm', 1, 0] : ['m', 1000, 2];
  }

  // Keeps --pixel, the millimetres one screen pixel covers, on an overlay
  // while its drawing is zoomed. Returns the observer, to stop it.
  function watchScale(svg, group, onChange) {
    const observer = new ResizeObserver(() => {
      const pixel = 1 / svg.getScreenCTM()?.a;
      if (!Number.isFinite(pixel)) return;
      group.style.setProperty('--pixel', pixel);
      onChange?.(pixel);
    });
    observer.observe(svg);
    return observer;
  }

  function create({ state, editor, previewCam, getSettings, saveSetting, currentStrip, layerTool = {}, onPlayback, t }) {
    const panel = document.getElementById('camPanel');
    const canvas = document.getElementById('svgContainer');
    const units = root.NestUnits;
    const translate = (key, options) => root.NestI18n.t(key, options);
    const system = () => units.resolveMeasurementSystem(getSettings().measurementSystem);
    const format = value => units.formatLength(value, { system: system() });
    const cam = () => currentStrip()?.cam || {};
    const leadType = () => cam().leadType ?? (cam().leadLength ? 'straight' : 'none');
    // Settings go to every sheet unless the user narrows them to this one.
    // Picks on the canvas belong to the sheet they were made on.
    // The scope menu is hidden for now, so settings always go to every sheet.
    const SHOW_SCOPE = false;
    let allSheets = true;
    const severalSheets = () => state.nestResult.strips.length > 1;
    const change = patch => editor.setCam(patch, allSheets);
    const changeSheet = patch => editor.setCam(patch);
    const layers = root.NestCamLayers?.create({ state, editor, panel, canvas, currentStrip, watchScale, t, formatSize: format, ...layerTool });
    let generation = 0, animation = 0, timer = null;
    let cached = null;
    let renderedTool = null, startPlaying = false;
    let scaleObserver = null, togglePlayback = null, playbackSpeed = '1.0';

    function control(tag, name, props = {}) {
      const el = document.createElement(tag);
      Object.assign(el, props);
      el.setAttribute('aria-label', name);
      el.title = name;
      panel.append(el);
      return el;
    }
    function select(name, value, options, apply) {
      const input = control('select', name);
      // Null is a line between groups.
      for (const [id, label] of Object.entries(options)) input.append(label === null ? document.createElement('hr') : new Option(label, id));
      input.value = String(value);
      input.onchange = () => apply(input.value);
      return input;
    }
    // A tool's main menu, labelled with the tool: its button shows only an icon.
    function choice(tool, value, options, apply) {
      const name = t(`cam.${tool}`);
      const label = control('label', name, { className: 'cam-check' });
      label.append(Object.assign(document.createElement('span'), { textContent: name }), select(name, value, options, apply));
    }
    // The next result offers the last lead type and length again, and gets
    // the same marks.
    async function remember(key, value) {
      if (getSettings()[key] === value) return;
      try {
        await saveSetting(key, value);
      } catch (error) {
        console.error('[Settings] Failed to remember the choice:', error);
      }
    }
    function dimension(name, key, initial, onChange, least = 0.1, saved = cam()[key], store = mm => change({ [key]: mm })) {
      const unit = units.unitLabel(system());
      const value = Number(units.toDisplayLength(saved ?? initial, system()).toFixed(4));
      const label = control('label', name, { className: 'layout-edit-angle' });
      const field = control('input', name + ' (' + unit + ')', { type: 'number', value, step: 'any', min: '0' });
      label.append(name, field, unit);
      field.onchange = () => {
        const mm = units.fromDisplayLength(field.valueAsNumber, system());
        if (!Number.isFinite(mm) || mm < least) { field.value = value; return; }
        onChange?.(mm);
        store(mm);
      };
      return label;
    }
    function check(name, checked, apply) {
      const label = control('label', name, { className: 'cam-check' });
      const box = control('input', name, { type: 'checkbox', checked });
      label.append(box, name);
      box.onchange = () => apply(box.checked);
    }
    function button(name, onclick) {
      return control('button', name, { type: 'button', textContent: name, onclick });
    }

    const off = () => t('cam.off');
    const auto = () => translate('common.auto');
    const controls = {
      leads() {
        const { leadType: lastType, leadLength: lastLength = 3, leadHoles: lastHoles = true } = getSettings();
        choice('leads', leadType(), {
          arc: t('cam.arc'), straight: t('cam.straight'), none: t('cam.none'),
        }, value => {
          if (value !== 'none') void remember('leadType', value);
          change({ leadType: value, leadLength: cam().leadLength || lastLength, leadHoles: cam().leadHoles ?? lastHoles });
        });
        if (leadType() === 'none') {
          if (lastType) {
            const length = `${units.localNumber(units.formatInputLength(lastLength, system()))} ${units.unitLabel(system())}`;
            button(t('cam.useLast', { lead: `${t(`cam.${lastType}`)}, ${length}` }),
              () => change({ leadType: lastType, leadLength: lastLength, leadHoles: lastHoles }));
          }
          return;
        }
        dimension(translate('sheet.length'), 'leadLength', lastLength, mm => void remember('leadLength', mm));
        check(t('cam.leadHoles'), !!cam().leadHoles, leadHoles => {
          void remember('leadHoles', leadHoles);
          change({ leadHoles });
        });
      },
      tabs() {
        choice('tabs', cam().tabCount || 0, { 0: off(), 1: '1', 2: '2', 3: '3', 4: '4' },
          count => change({ tabCount: Number(count) }));
        if (cam().tabCount) dimension(translate('sheet.width'), 'tabWidth', 1);
      },
      marks() {
        // One choice for every sheet and job, so it is a setting.
        const { markText = 'name', markCount = 3, markHeight = 0, markStyle = 'simple' } = getSettings();
        const set = (key, value) => { void remember(key, value); render('marks'); };
        const characters = { first: t('cam.first'), last: t('cam.last') };
        choice('marks', markText, { off: off(), line1: null, 'part-number': t('cam.partNumber'), name: t('cam.name'),
          ...characters, line2: null, number: t('cam.number') }, value => set('markText', value));
        if (markText === 'off') return;
        if (characters[markText]) {
          const label = control('label', characters[markText], { className: 'layout-edit-angle is-count' });
          const field = control('input', characters[markText], { type: 'number', value: markCount, min: '1', max: '9', step: '1' });
          label.append(field);
          field.onchange = () => {
            const count = Math.min(9, Math.max(1, Math.round(field.valueAsNumber)));
            if (!count || count === markCount) { field.value = markCount; return; }
            // The arrow keys go on in the redrawn field.
            const typing = document.activeElement === field;
            set('markCount', count);
            if (typing) panel.querySelector('.is-count input')?.focus();
          };
        }
        choice('height', markHeight ? 'fixed' : 'auto', { auto: auto(), fixed: t('cam.fixed') },
          value => set('markHeight', value === 'fixed' ? 5 : 0));
        // The menu before it already says Height.
        if (markHeight) dimension(t('cam.height'), 'markHeight', 5, null, 0.1, markHeight, mm => set('markHeight', mm)).firstChild.remove();
        choice('letters', markStyle, { simple: t('cam.singleLine'), stroked: t('cam.outlined') }, value => set('markStyle', value));
      },
      order() {
        choice('order', cam().order || 'auto', { auto: auto(), left: t('cam.left'), nearest: t('cam.nearest'),
          spread: t('cam.spread'), manual: t('cam.manual') }, order => change({ order }));
        check(t('cam.holes'), cam().holesFirst !== false, holesFirst => change({ holesFirst }));
        if (cam().order === 'manual') button(t('cam.reset'), () => changeSheet({ sequence: [] }));
      },
      skeleton() {
        const mode = cam().skeleton || 'off';
        choice('skeleton', mode, { off: off(), offcut: t('cam.offcut'), slice: t('cam.slice'), both: t('cam.offcutSlice') },
          skeleton => change({ skeleton }));
        if (['slice', 'both'].includes(mode)) dimension(t('cam.spacing'), 'skeletonSpacing', 200, null, 10);
      },
      bridges() {
        choice('bridges', cam().bridgeGroup || 0,
          { 0: off(), ...Object.fromEntries([2, 3, 4, 6].map(number => [number, t('cam.groupsOf', { number })])) },
          size => change({ bridgeGroup: Number(size) }));
        if (cam().bridgeGroup) dimension(translate('sheet.width'), 'bridgeWidth', 5);
      },
      layers() {},
      preview() {},
    };

    // Tabs, Bridges and Order are set per part by clicking it: the part itself, its
    // number, or one of its cut-outs.
    const picking = tool => (tool === 'tabs' && !!cam().tabCount) || (tool === 'bridges' && !!cam().bridgeGroup) || (tool === 'order' && cam().order === 'manual');
    const partAt = target => {
      const index = target.closest?.('[data-placement-source-index]')?.dataset.placementSourceIndex;
      return index === undefined ? null : Number(index);
    };
    // Cut-outs are holes in the drawing. Invisible full outlines under all the
    // parts catch the pointer there; a part nested in a cut-out lies above
    // them. The largest go to the bottom, for cut-outs within cut-outs.
    function catchCutouts(svg) {
      const items = svg.querySelector('#items');
      if (!items) return;
      const layer = document.createElementNS(svgNS, 'g');
      layer.setAttribute('class', 'cam-catch');
      [...items.querySelectorAll('.manual-placement')].map(part => {
        const use = part.querySelector('use');
        const shape = use && svg.querySelector(`${use.getAttribute('href')} > path`);
        const box = use?.getBBox();
        return shape && { part, use, d: `${shape.getAttribute('d').split('Z')[0]}Z`, area: box.width * box.height };
      }).filter(Boolean).sort((a, b) => b.area - a.area).forEach(({ part, use, d }) => {
        const outline = draw(layer, 'path', { d, transform: use.getAttribute('transform') });
        outline.dataset.placementSourceIndex = part.dataset.placementSourceIndex;
      });
      items.prepend(layer);
    }
    // The part and its number light up together.
    function highlight(id) {
      canvas.querySelectorAll('.cam-hover').forEach(el => el.classList.remove('cam-hover'));
      if (id === null || !picking(editor.getTool()) || !editor.isActive()) return;
      canvas.querySelectorAll(`:is(.manual-placement, .cam-badge)[data-placement-source-index="${id}"]`)
        .forEach(el => el.classList.add('cam-hover'));
    }
    canvas.addEventListener('pointerover', event => highlight(partAt(event.target)));
    canvas.addEventListener('pointerleave', () => highlight(null));
    canvas.addEventListener('click', event => {
      if (!editor.isActive() || event.button !== 0) return;
      const id = partAt(event.target);
      if (id === null) return;
      const toggle = (ids = []) => ids.includes(id) ? ids.filter(n => n !== id) : [...ids, id];
      if (editor.getTool() === 'tabs' && cam().tabCount) changeSheet({ excludedTabs: toggle(cam().excludedTabs) });
      if (editor.getTool() === 'bridges' && cam().bridgeGroup) changeSheet({ excludedBridges: toggle(cam().excludedBridges) });
      if (editor.getTool() === 'order' && cam().order === 'manual') changeSheet({ sequence: toggle(cam().sequence) });
    });

    // The planned linework stays faint until it is cut in its machine layer color. The fresh
    // cut glows behind the head and cools down; a dashed line shows the head,
    // beam off, moving to the next cut. A part lights up once it is cut free.
    // Time follows distance, with moves between cuts faster than cutting.
    const TRAIL = 24, TRAIL_PIXELS = 110;
    function playback(svg, group, paths, { length: cutLength, cuts = [], kerf = 0 }) {
      // The material the cut takes away, to scale beside the part at its real size.
      if (kerf > 0) {
        const band = draw(group, 'g', { class: 'cam-kerf', 'stroke-width': kerf });
        for (const { el, kind } of paths) if (kind !== 'mark') band.append(el.cloneNode());
      }
      const planned = draw(group, 'g', { class: 'cam-planned' });
      const done = draw(group, 'g', { class: 'cam-done-cuts' });
      const travel = draw(draw(group, 'g', { class: 'cam-travel' }), 'line', {});
      const trail = draw(group, 'g', { class: 'cam-trail' });
      const embers = Array.from({ length: TRAIL }, (_, i) => {
        const ember = draw(trail, 'line', {});
        ember.style.setProperty('--heat', 1 - i / TRAIL);
        return ember;
      });
      const head = draw(group, 'g', { class: 'cam-head' });
      draw(head, 'circle', { r: 11 });
      draw(head, 'circle', { r: 3.5 });
      let pixel = 1;
      scaleObserver = watchScale(svg, group, value => { pixel = value; seek(progress); });

      let clock = 0, cut = 0, from = null;
      const byElement = new Map();
      const steps = paths.map(({ el, kind, index, color }) => {
        planned.append(el.cloneNode());
        if (color) el.style.stroke = color;
        done.append(el);
        el.classList.toggle('is-mark', kind === 'mark');
        const matrix = el.transform.baseVal.consolidate()?.matrix;
        const length = el.getTotalLength();
        const at = distance => {
          const point = el.getPointAtLength(distance);
          return matrix ? point.matrixTransform(matrix) : point;
        };
        const start = at(0);
        const step = { el, at, length, start, from: from || start, cut, cuts: kind !== 'mark' };
        clock += Math.hypot(start.x - step.from.x, start.y - step.from.y) / 4;
        step.begins = clock;
        step.ends = clock += length;
        if (step.cuts) cut += length;
        from = at(length);
        byElement.set(index, step);
        return step;
      });
      const parts = cuts.filter(part => part.elements.length).map(({ sourceIndex, elements }) => ({
        el: svg.querySelector(`.manual-placement[data-placement-source-index="${sourceIndex}"]`),
        free: Math.max(...elements.map(index => byElement.get(index)?.ends ?? 0)),
      })).filter(part => part.el);
      // Follow the last stretch back in time. Moves leave no trace, so the
      // trail dies out where the previous cut ended.
      function glow(time, current) {
        const span = TRAIL_PIXELS * pixel / TRAIL;
        for (let i = 0, index = Math.min(current, steps.length - 1); i < TRAIL; i++) {
          const to = time - i * span, middle = to - span / 2;
          while (index > 0 && middle < steps[index].begins && middle <= steps[index - 1].ends) index--;
          const step = steps[index];
          const visible = progress < 1 && step && middle >= step.begins && middle <= step.ends;
          embers[i].style.display = visible ? '' : 'none';
          if (!visible) continue;
          const a = step.at(Math.min(step.length, to - step.begins)), b = step.at(Math.max(0, to - span - step.begins));
          for (const [name, value] of Object.entries({ x1: a.x, y1: a.y, x2: b.x, y2: b.y })) embers[i].setAttribute(name, value);
        }
      }

      const slider = control('input', t('cam.preview'), { type: 'range', min: 0, max: 1000, value: 0 });
      const readout = control('span', translate('report.cutLength'), { className: 'cam-readout' });
      const speed = select(t('cam.speed'), playbackSpeed,
        Object.fromEntries(['0.25', '0.5', '1.0', '2.0', '4.0', '8.0'].map(n => [n, `${units.localNumber(Number(n))}x`])), value => { playbackSpeed = value; });
      const [unit, perUnit, decimals] = cutUnit(cutLength, system());
      const amount = mm => units.localNumber((mm / perUnit).toFixed(decimals));
      const duration = Math.min(60000, Math.max(6000, steps.length * 120));
      let previous = steps.length, progress = 0, last;
      function seek(value) {
        progress = value;
        slider.value = Math.round(progress * 1000);
        slider.style.setProperty('--progress', progress * 100 + '%');
        const time = progress * clock;
        let current = 0;
        for (let end = progress === 1 ? current = steps.length : steps.length; current < end;) {
          const middle = (current + end) >> 1;
          if (steps[middle].ends <= time) current = middle + 1; else end = middle;
        }
        // Only touch entities the playhead has actually crossed.
        for (let i = Math.min(previous, current); i <= Math.max(previous, current) && i < steps.length; i++) {
          steps[i].el.style.visibility = i < current ? '' : 'hidden';
          steps[i].el.setAttribute('stroke-dasharray', 'none');
          steps[i].el.classList.remove('is-cutting');
        }
        previous = current;
        const step = steps[current];
        head.style.display = step ? '' : 'none';
        travel.style.display = 'none';
        let length = cut;
        if (step) {
          const distance = Math.max(0, time - step.begins);
          let point = step.at(distance);
          if (distance > 0) {
            step.el.style.visibility = '';
            step.el.classList.add('is-cutting'); // dashes need a scaling stroke
            step.el.setAttribute('stroke-dasharray', distance / step.length + ' 1');
          } else if (current > 0 && time < step.begins) {
            const way = step.begins - steps[current - 1].ends, part = (time - steps[current - 1].ends) / way;
            point = { x: step.from.x + (step.start.x - step.from.x) * part, y: step.from.y + (step.start.y - step.from.y) * part };
            travel.style.display = '';
            for (const [name, position] of Object.entries({ x1: step.from.x, y1: step.from.y, x2: step.start.x, y2: step.start.y })) {
              travel.setAttribute(name, position);
            }
          }
          head.classList.toggle('is-moving', time < step.begins);
          head.setAttribute('transform', `translate(${point.x} ${point.y})`);
          length = step.cut + (step.cuts ? distance : 0);
        }
        glow(time, current);
        for (const part of parts) part.el.classList.toggle('cam-cut-free', time >= part.free - 1e-6);
        const text = `${amount(cut ? cutLength * length / cut : 0)} / ${amount(cutLength)} ${unit}`;
        readout.textContent = text;
        slider.setAttribute('aria-valuetext', text);
      }
      function tick(now) {
        // The first frame's timestamp can precede the click that started it.
        seek(Math.min(1, progress + Math.max(0, now - last) * Number(speed.value) / duration));
        last = now;
        if (progress === 1) toggle();
        else animation = requestAnimationFrame(tick);
      }
      function toggle() {
        if (animation) { cancelAnimationFrame(animation); animation = 0; }
        else {
          if (progress === 1) seek(0);
          last = performance.now();
          animation = requestAnimationFrame(tick);
        }
        onPlayback(animation ? 'pause' : 'play');
      }
      slider.oninput = () => seek(Number(slider.value) / 1000);
      togglePlayback = steps.length ? toggle : null;
      slider.disabled = !steps.length;
      if (togglePlayback) onPlayback('play');
      // Reserve the widest text, so the row stays still while it counts.
      seek(1);
      readout.style.minWidth = `${readout.textContent.length}ch`;
      seek(0);
      if (startPlaying && steps.length && !matchMedia('(prefers-reduced-motion: reduce)').matches) toggle();
      startPlaying = false;
    }

    function draw(parent, tag, attributes) {
      const el = document.createElementNS(svgNS, tag);
      for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
      return parent.appendChild(el);
    }

    // Leads are drawn to scale: a dot where the beam pierces, the lead itself,
    // and an arrowhead where it joins the outline, pointing the way of the cut.
    // Dot and arrowhead keep their size on screen, but stay in proportion to
    // the lead and to the part. Zoomed out until a lead is only a few pixels
    // long, one dot marks its place. Parts left without a lead are tinted, and
    // holes left without one get a ring.
    function drawLeads(svg, group, { leads = [], missedHoles = [], bridged = [], order = [] }, height) {
      let shortest = Infinity;
      for (const [a, b, arc, { dx, dy, size }] of leads) {
        const length = arc ? arc.radius * Math.PI / 2 : Math.hypot(b.x - a.x, b.y - a.y);
        shortest = Math.min(shortest, length);
        const command = arc ? `A${arc.radius},${arc.radius} 0 0 ${arc.sweep}` : 'L';
        const d = `M${a.x},${height - a.y} ${command} ${b.x},${height - b.y}`;
        const lead = draw(group, 'g', { class: 'cam-lead' });
        // The most millimetres one screen pixel of a marker may cover.
        lead.style.setProperty('--near', Math.min(length * .1, size * .03));
        lead.style.setProperty('--far', size * .075);
        draw(lead, 'path', { d, class: 'cam-lead-halo' });
        draw(lead, 'path', { d, class: 'cam-leads' });
        const marker = (p, angle, name, tag, attributes) => draw(
          draw(lead, 'g', { transform: `translate(${p.x} ${height - p.y}) rotate(${angle})`, class: name }), tag, attributes);
        marker(b, Math.atan2(-dy, dx) * 180 / Math.PI, 'cam-lead-entry', 'path', { d: 'M9,0 L0,-4 L0,4 Z' });
        marker(a, 0, 'cam-lead-pierce', 'circle', { r: 3 });
        marker(b, 0, 'cam-lead-far', 'circle', { r: 3 });
      }
      for (const { x, y, radius } of missedHoles) draw(group, 'circle', { cx: x, cy: height - y, r: radius, class: 'cam-hole-missed' });
      const placed = new Set(leads.filter(([, , , { hole }]) => !hole).map(([, , , { sourceIndex }]) => sourceIndex));
      // One lead serves all the parts of a bridged group.
      const ids = new Map(order.map(({ owner, sourceIndex }) => [owner, sourceIndex]));
      for (const members of bridged) {
        const group = members.map(owner => ids.get(owner));
        if (group.some(id => placed.has(id))) group.forEach(id => placed.add(id));
      }
      const skipped = [];
      svg.querySelectorAll('.manual-placement').forEach(el => {
        const id = Number(el.dataset.placementSourceIndex);
        if (!placed.has(id)) skipped.push(id);
        el.classList.toggle('cam-skipped', !placed.has(id));
      });
      scaleObserver = watchScale(svg, group, pixel => group.classList.toggle('is-far', shortest / pixel < 10));
      return [...skipped, ...missedHoles.map(({ sourceIndex }) => sourceIndex)];
    }

    // The route from part to part, with a numbered badge on each. Badges keep
    // their size on screen but stay inside their part; too small to read, they
    // turn into dots. In Manual, the route joins the parts picked so far.
    function drawOrder(svg, group, order, height) {
      const manual = cam().order === 'manual';
      const picked = ({ sourceIndex }) => !!cam().sequence?.includes(sourceIndex);
      const stops = (manual ? order.filter(picked) : order).map(({ spot }) => ({ x: spot.x, y: height - spot.y }));
      const d = stops.map(({ x, y }, i) => `${i ? 'L' : 'M'}${x},${y}`).join(' ');
      if (stops.length > 1) {
        draw(group, 'path', { d, class: 'cam-route-halo' });
        draw(group, 'path', { d, class: 'cam-route' });
      }
      stops.slice(1).forEach((to, i) => {
        const from = stops[i];
        const angle = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
        const arrow = draw(draw(group, 'g', { class: 'cam-route-arrow',
          transform: `translate(${(from.x + to.x) / 2} ${(from.y + to.y) / 2}) rotate(${angle})` }),
        'path', { d: 'M5,0 L-4,-4 L-4,4 Z' });
        arrow.style.setProperty('--cap', Math.hypot(to.x - from.x, to.y - from.y) * .02);
      });
      const badges = order.map((part, index) => {
        const { x, y, radius } = part.spot;
        const badge = draw(group, 'g', { class: 'cam-badge', transform: `translate(${x} ${height - y})` });
        badge.dataset.placementSourceIndex = part.sourceIndex;
        badge.classList.toggle('is-first', index === 0 && stops.length > 0);
        badge.classList.toggle('is-last', index > 0 && index === order.length - 1 && stops.length === order.length);
        badge.classList.toggle('is-waiting', manual && !picked(part));
        badge.classList.toggle('is-picked', manual && picked(part));
        const face = draw(badge, 'g', {});
        const cap = radius * .85 / 11; // millimetres per badge pixel
        face.style.setProperty('--cap', cap);
        draw(face, 'circle', { r: 11 });
        draw(face, 'text', { 'font-size': index > 98 ? 9 : 11.5 }).textContent = index + 1;
        return { badge, cap };
      });
      scaleObserver = watchScale(svg, group, pixel =>
        badges.forEach(({ badge, cap }) => badge.classList.toggle('is-dot', cap / pixel < .55)));
    }

    function display(tool, svg, plan) {
      svg.querySelectorAll('.cam-overlay').forEach(el => el.remove());
      const height = Number(svg.dataset.sheetHeight);
      const group = document.createElementNS(svgNS, 'g');
      group.setAttribute('class', 'cam-overlay');
      group.setAttribute('pointer-events', 'none');
      svg.appendChild(group);
      // Nothing is said when all went well: the sheet shows it.
      const warn = (when, text, parts, title) => when && { text, tone: 'warning', parts, title };
      const skipped = (number, parts, title) => warn(number > 0, t('cam.skipped', { tool: t(`cam.${tool}`), number }), parts, title);
      if (tool === 'leads') {
        const missed = drawLeads(svg, group, plan, height);
        editor.report([cam().leadLength && skipped(plan.requestedLeads - plan.leads.length, missed, t('cam.closed'))]);
      } else if (tool === 'tabs') {
        const spans = plan.tabs || [];
        for (const [a, b] of spans) {
          const d = `M${a.x},${height - a.y} L ${b.x},${height - b.y}`;
          draw(group, 'path', { d, class: 'cam-tabs-halo' });
          draw(group, 'path', { d, class: 'cam-tabs' });
        }
        editor.report([cam().tabCount && skipped(plan.requestedTabs - spans.length, plan.missedTabs)]);
      } else if (tool === 'skeleton') {
        const { lines = [], offcut = null } = plan.skeleton || {};
        if (offcut) draw(group, 'rect', { x: offcut.x, y: height - offcut.y - offcut.height, width: offcut.width, height: offcut.height, class: 'cam-offcut' });
        for (const [a, b] of lines) draw(group, 'path', { d: `M${a.x},${height - a.y} L ${b.x},${height - b.y}`, class: 'cam-scrap' });
        const mode = cam().skeleton;
        editor.report([
          warn(mode !== 'slice' && !offcut, t('cam.offcutNone')),
          warn(mode !== 'offcut' && !lines.length, t('cam.cutCount', { number: 0 })),
          offcut && { text: t('cam.offcutSize', { size: `${units.localNumber(units.formatInputLength(offcut.width, system()))} × ${format(offcut.height)}` }) },
        ]);
      } else if (tool === 'bridges') {
        const bridges = plan.bridges || [];
        for (const quad of bridges) draw(group, 'polygon', { points: quad.map(p => `${p.x},${height - p.y}`).join(' '), class: 'cam-bridge' });
        editor.report([warn(!bridges.length, t('cam.bridgeNone'))]);
      } else if (tool === 'order') {
        drawOrder(svg, group, plan.order || [], height);
        editor.announce(plan.nested ? t('cam.nestedFirst') : '');
      } else {
        const doc = new DOMParser().parseFromString(plan.svg, 'image/svg+xml');
        const paths = [];
        const sources = doc.querySelectorAll('path,line,circle,ellipse');
        for (const [index, source] of sources.entries()) {
          const kind = plan.kinds?.[index] || 'cut';
          if (kind === 'outline') continue;
          const el = document.createElementNS(svgNS, source.localName);
          for (const attr of ['x1','y1','x2','y2','cx','cy','r','rx','ry','d','transform']) {
            if (source.hasAttribute(attr)) el.setAttribute(attr, source.getAttribute(attr));
          }
          el.setAttribute('pathLength', '1');
          paths.push({ el, kind, index, color: plan.colors?.[index] });
        }
        if (tool === 'preview') {
          svg.classList.add('cam-playing');
          playback(svg, group, paths, plan);
          editor.report([
            warn(plan.narrowCount > 0, t('cam.kerfNarrow', { number: plan.narrowCount })),
            warn(plan.uncorrectedCount > 0, t('cam.kerfUncorrected', { number: plan.uncorrectedCount })),
          ]);
        } else {
          for (const { el, color } of paths.filter(({ kind }) => kind === 'mark')) {
            el.classList.add('cam-mark');
            if (color) el.style.stroke = color; // of the machine's layer
            group.append(el);
          }
          const { unmarked = [], unwritable = [], repeats = [], shortened = [] } = plan;
          const small = unmarked.filter(id => !unwritable.includes(id));
          svg.querySelectorAll('.manual-placement').forEach(el =>
            el.classList.toggle('cam-skipped', unmarked.includes(Number(el.dataset.placementSourceIndex))));
          editor.report([
            warn(small.length, translate('export.tooSmallToEngrave', { count: small.length }), small),
            warn(unwritable.length, t('cam.unwritable', { number: unwritable.length }), unwritable),
            warn(repeats.length, t('cam.repeats', { number: repeats.length }), repeats),
            shortened.length && { text: t('cam.shortened', { number: shortened.length }), parts: shortened },
          ]);
        }
      }
    }

    function render(tool) {
      const request = ++generation;
      // Opening Preview starts it; a redraw while it is open does not.
      if (tool !== renderedTool) startPlaying = tool === 'preview';
      // The numbers stay while the next pick is worked out, so none blink away
      // under the pointer.
      const keepNumbers = tool === 'order' && renderedTool === 'order';
      renderedTool = tool;
      clearTimeout(timer);
      cancelAnimationFrame(animation);
      togglePlayback = null;
      onPlayback(null);
      animation = 0;
      scaleObserver?.disconnect();
      canvas.querySelectorAll(keepNumbers ? '.cam-catch' : '.cam-overlay, .cam-catch').forEach(el => el.remove());
      canvas.querySelectorAll('.cam-skipped').forEach(el => el.classList.remove('cam-skipped'));
      canvas.querySelectorAll('.cam-cut-free').forEach(el => el.classList.remove('cam-cut-free'));
      canvas.querySelectorAll('.cam-playing').forEach(el => el.classList.remove('cam-playing'));
      if (tool !== 'layers') layers?.hide();
      panel.replaceChildren();
      panel.hidden = !controls[tool];
      panel.classList.toggle('is-layers', tool === 'layers');
      canvas.classList.toggle('cam-pick', picking(tool));
      if (!picking(tool)) highlight(null);
      if (panel.hidden) return;
      if (tool === 'layers') { layers.show(); return; }
      editor.toolHint(tool === 'tabs' && cam().tabCount ? t('cam.toggleTabs')
        : tool === 'bridges' && cam().bridgeGroup ? t('cam.toggleBridges')
        : tool === 'order' && cam().order === 'manual' ? t('cam.clickOrder')
        : ['order', 'preview'].includes(tool) ? t('cam.advisory') : '');
      if (SHOW_SCOPE && tool !== 'preview' && severalSheets()) {
        select(t('cam.applyTo'), allSheets ? 'all' : 'one', { all: t('cam.allSheets'), one: t('cam.sheetOnly') },
          value => { allSheets = value === 'all'; render(tool); }).id = 'camScope';
      }
      controls[tool]();
      const svg = canvas.querySelector('svg');
      if (!svg) return;
      if (picking(tool)) catchCutouts(svg);
      if ((tool === 'leads' && leadType() === 'none') || (tool === 'tabs' && !cam().tabCount)
          || (tool === 'skeleton' && (cam().skeleton || 'off') === 'off') || (tool === 'bridges' && !cam().bridgeGroup) || (tool === 'marks' && getSettings().markText === 'off')) {
        editor.announce('');
        return;
      }
      editor.announce(translate('common.loading'));
      const strip = currentStrip();
      const { removeSharedEdges, joinConnectedLinework, exportFormat, includeSheetOutline, matchIdentical, markText, markCount, markHeight, markStyle } = getSettings();
      const key = JSON.stringify([removeSharedEdges, joinConnectedLinework, exportFormat, includeSheetOutline, matchIdentical, markText, markCount, markHeight, markStyle]);
      timer = setTimeout(async () => {
        try {
          if (cached?.strip !== strip || cached.key !== key || cached.edits !== strip.manual_edits || cached.cam !== strip.cam) {
            cached = { strip, key, edits: strip.manual_edits, cam: strip.cam, pending: previewCam(state.activeStripIndex || 0) };
          }
          const plan = await cached.pending;
          if (request === generation && svg.isConnected) display(tool, svg, plan);
        } catch (error) {
          if (request !== generation) return;
          cached = null;
          canvas.querySelectorAll('.cam-overlay').forEach(el => el.remove());
          console.warn('[CAM]', error.message);
          editor.announce(t('cam.failed'), 'warning');
        }
      }, 45);
    }
    // Space plays and pauses, unless it belongs to the focused control.
    root.addEventListener('keydown', event => {
      if (event.key !== ' ' || event.repeat || !togglePlayback || !editor.isActive()
          || document.querySelector('.modal-overlay.open, .modal.open')
          || event.target !== document.body
            && !event.target.closest?.('[data-cam-tool="preview"], #viewport, #camPanel input[type="range"]')) return;
      event.preventDefault();
      togglePlayback();
    });
    // What was worked out no longer holds: the machine or its layers changed.
    return { render, forget() { cached = null; },
      // False while there is nothing to play yet.
      togglePlayback() { togglePlayback?.(); return !!togglePlayback; } };
  }
  root.NestCamPanels = { create, watchScale, cutUnit };
})(window);
