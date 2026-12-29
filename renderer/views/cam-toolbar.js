'use strict';

// The cut toolbar. While a layout is edited the top bar turns over: Run / Stop
// gives way to the cut tools, and the edit row under the canvas toolbar shows
// the active tool's options. The layout editor (placement-editor.js) owns the
// editing session, undo and the Move tool; this file owns the other tools.
//
// Shared cut shows the straight edges that touching parts have in common, as
// the exporter finds them (main/utils/dxf-shared-edges.js), and switches the
// "Deduplicate shared edges" export setting that cuts them once.
//
(function defineCamToolbar(root) {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  // Tools that draw on the parts; the preview fades them itself.
  const FOCUS_TOOLS = new Set(['shared', 'layers', 'leads', 'tabs', 'marks', 'order', 'preview', 'skeleton', 'bridges']);
  // The tools in the More menu, with their icons.
  const MORE_TOOLS = {
    skeleton: '<path d="M2.500 2.500h13v13h-13zM12 2.500v13"/><path d="M2.500 9H12" stroke-dasharray="2 2.200"/>',
    bridges: '<path d="M7 7.200V4H2v10h5v-3.200M11 7.200V4h5v10h-5v-3.200M7 7.200h4M7 10.800h4"/>',
  };

  function createCamToolbar({ state, editor, findSharedEdges, getSettings, saveSetting, previewCam, viewLayers, hasMachine, manageLayers, linkLayer }) {
    const byId = id => document.getElementById(id);
    const t = (key, options) => root.NestI18n.t(key, options);
    const topbar = byId('topbar');
    const front = byId('runControls');
    const back = byId('camTools');
    const once = byId('sharedCutOnce');
    const nearButton = byId('sharedNear');
    const tools = [...back.querySelectorAll('[data-cam-tool]')];
    const more = tools.find(button => button.dataset.camTool === 'more');
    let menu = null;
    const optionGroups = [...document.querySelectorAll('[data-cam-options]')];
    // strip → { edits, promise, value }. Every edit gives the strip a new
    // manual_edits array, which makes the entry stale.
    const sharedCache = new WeakMap();
    let revision = 0;
    let scaleObserver = null;
    let nearShown = null; // the sharedEntry whose near misses are lit

    const currentStrip = () => state.nestResult?.strips?.[state.activeStripIndex || 0];
    const toolActive = name => editor.isActive() && editor.getTool() === name;
    const panels = root.NestCamPanels.create({ state, editor, previewCam, getSettings, saveSetting, currentStrip, t,
      layerTool: { viewLayers, hasMachine, manageLayers, linkLayer }, onPlayback: showPlayback });

    function clearOverlay() {
      scaleObserver?.disconnect();
      nearButton.hidden = true;
      document.querySelectorAll('#svgContainer .shared-cut-overlay').forEach(node => node.remove());
    }

    // One solid line where an edge is cut once, two parallel ones where it is
    // cut twice. The width follows the zoom and the length of the edge, so
    // small parts are not buried under it. `near`: edges that almost touch
    // take over, with the shared ones faded.
    function drawOverlay(segments, on, near) {
      clearOverlay();
      const svg = document.querySelector('#svgContainer svg');
      const height = Number(svg?.dataset.sheetHeight);
      if (!svg || !Number.isFinite(height) || !(segments.length || near)) return;
      const group = document.createElementNS(SVG_NS, 'g');
      group.setAttribute('class', `shared-cut-overlay${on ? '' : ' is-off'}${near ? ' has-near' : ''}`);
      group.setAttribute('pointer-events', 'none');
      // Layer by layer, so that lines join cleanly where they meet.
      const layers = on ? ['halo', 'line'] : ['halo', 'line', 'gap'];
      const draw = (list, layer) => list.forEach(([x1, y1, x2, y2]) => {
        const line = document.createElementNS(SVG_NS, 'line');
        // Sheet coordinates run up from the bottom edge, the drawing down.
        Object.entries({ x1, y1: height - y1, x2, y2: height - y2 }).forEach(([key, value]) => line.setAttribute(key, value));
        line.setAttribute('class', `shared-cut-${layer}`);
        line.style.setProperty('--length', Math.hypot(x2 - x1, y2 - y1));
        group.appendChild(line);
      });
      layers.forEach(layer => draw(segments, layer));
      if (near) ['near-halo', 'near'].forEach(layer => draw(near, layer));
      svg.appendChild(group);
      scaleObserver = root.NestCamPanels.watchScale(svg, group);
    }

    function sharedEntry(strip) {
      const cached = sharedCache.get(strip);
      const { joinConnectedLinework, exportFormat } = getSettings();
      const key = JSON.stringify([joinConnectedLinework || !!strip.cam?.bridgeGroup || (strip.cam?.leadType !== 'none' && strip.cam?.leadLength > 0), exportFormat]);
      if (cached && cached.edits === strip.manual_edits && cached.key === key) return cached;
      const entry = { edits: strip.manual_edits, key, value: null };
      entry.promise = findSharedEdges(state.activeStripIndex || 0).then(value => { entry.value = value; });
      sharedCache.set(strip, entry);
      return entry;
    }

    async function refreshShared() {
      const request = ++revision;
      const strip = currentStrip();
      if (!toolActive('shared') || !strip) { nearShown = null; clearOverlay(); return; }
      once.checked = !!getSettings().removeSharedEdges;
      const { formatLength, resolveMeasurementSystem } = root.NestUnits;
      const length = value => formatLength(value, { system: resolveMeasurementSystem(getSettings().measurementSystem) });
      const spacing = Number(state.nestRunPartSpacing) || 0;
      if (spacing > 0) {
        clearOverlay();
        editor.announce(t('cam.sharedSpacing', { value: length(spacing) }));
        return;
      }
      // Each part needs its own outline when the machine's program moves the lines.
      if (Object.values(state.lastPlacementExportItems || {}).some(item => item?.kerf?.by === 'software')) {
        clearOverlay();
        nearButton.hidden = true;
        editor.announce(t('cam.sharedByMachine'));
        return;
      }
      const entry = sharedEntry(strip);
      if (!entry.value) {
        clearOverlay();
        editor.announce(t('cam.sharedChecking'));
        try {
          await entry.promise;
        } catch (error) {
          console.warn('[Shared cut]', error.message);
          if (sharedCache.get(strip) === entry) sharedCache.delete(strip); // try again next time
          if (request === revision) editor.announce(t('cam.sharedFailed'), 'warning');
          return;
        }
        // Another edit, sheet or tool came first.
        if (request !== revision) return;
      }
      const { segments, lengthMm, near } = entry.value;
      if (!entry.recorded) {
        entry.recorded = true;
        editor.recordSharedLength(strip, lengthMm);
      }
      const on = once.checked;
      if (nearShown !== entry || !near.length) nearShown = null;
      drawOverlay(segments, on, nearShown && near.map(item => item.segment));
      // The saving on this sheet, then on all of them once that is measured.
      const cutText = mm => {
        if (mm < 10) return length(mm);
        const [unit, perUnit, decimals] = root.NestCamPanels.cutUnit(mm, resolveMeasurementSystem(getSettings().measurementSystem));
        return `${root.NestUnits.localNumber((mm / perUnit).toFixed(decimals))} ${unit}`;
      };
      const { strips, total_shared_edge_length_mm: total, sharedEdgesPending } = state.nestResult;
      const text = [segments.length ? t(on ? 'cam.sharedOn' : 'cam.sharedOff', { length: cutText(lengthMm) }) : t('cam.sharedNone')];
      if (strips.length > 1 && total > 0 && !sharedEdgesPending) text.push(t('cam.sharedTotal', { length: cutText(total) }));
      editor.report([{ text: text.join(' · '), tone: segments.length && on ? 'success' : '',
        title: segments.length ? t('cam.sharedCount', { count: segments.length }) : '' }]);
      nearButton.hidden = !near.length;
      if (!near.length) return;
      nearButton.textContent = t('cam.sharedNear', { count: near.length });
      nearButton.title = nearHelp(near);
      nearButton.setAttribute('aria-pressed', String(!!nearShown));
    }

    function nearHelp(near) {
      const { formatLength, resolveMeasurementSystem } = root.NestUnits;
      const widest = Math.max(...near.map(item => item.gap));
      return t('cam.gap', { value: formatLength(widest, { system: resolveMeasurementSystem(getSettings().measurementSystem),
        metricPrecision: 3, imperialPrecision: 4 }) });
    }

    // The More menu: further tools with a line on what each does, and Reset.
    function closeMenu(returnFocus = false) {
      if (!menu) return;
      menu.remove();
      menu = null;
      more.setAttribute('aria-expanded', 'false');
      if (returnFocus) more.focus();
    }
    function openMenu() {
      const cam = currentStrip()?.cam || {};
      const inUse = { skeleton: (cam.skeleton || 'off') !== 'off', bridges: !!cam.bridgeGroup };
      const make = (tag, props, ...children) => {
        const el = Object.assign(document.createElement(tag), props);
        el.append(...children);
        return el;
      };
      const item = (act, ...children) => {
        const el = make('button', { type: 'button', className: 'cam-menu-item', onclick: () => { closeMenu(true); act(); } }, ...children);
        el.setAttribute('role', 'menuitem');
        return el;
      };
      menu = make('div', { className: 'cam-menu', id: 'camMenu' });
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-label', t('cam.more'));
      for (const [name, icon] of Object.entries(MORE_TOOLS)) {
        const picture = make('span', { className: 'cam-menu-icon',
          innerHTML: `<svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>` });
        const el = item(() => choose(name), picture, make('span', { className: 'cam-menu-text' },
          make('strong', { textContent: t(`cam.${name}`) }), make('small', { textContent: t(`cam.${name}Help`) })));
        el.dataset.camMore = name;
        el.classList.toggle('is-current', toolActive(name));
        el.classList.toggle('is-used', inUse[name]);
        menu.append(el);
      }
      const { strips } = state.nestResult;
      const reset = item(() => editor.setCam(null, true), t(strips.length > 1 ? 'cam.resetAll' : 'cam.resetSheet'));
      reset.classList.add('cam-menu-reset');
      reset.disabled = !strips.some(strip => strip.cam);
      menu.append(reset);
      menu.addEventListener('keydown', event => {
        const items = [...menu.querySelectorAll('button:enabled')], at = items.indexOf(document.activeElement);
        const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        items.at(next % items.length).focus();
      });
      document.body.append(menu);
      const box = more.getBoundingClientRect(), width = menu.offsetWidth;
      menu.style.top = `${box.bottom + 8}px`;
      menu.style.left = `${Math.max(8, Math.min(box.left + box.width / 2 - width / 2, innerWidth - width - 8))}px`;
      more.setAttribute('aria-expanded', 'true');
      menu.querySelector('.is-current, button')?.focus();
    }
    const toggleMenu = () => { if (menu) closeMenu(true); else if (editor.isActive()) openMenu(); };

    function render() {
      closeMenu();
      const active = editor.isActive();
      const current = editor.getTool();
      topbar.classList.toggle('is-cutting', active);
      front.inert = active;
      back.inert = !active;
      tools.forEach(button => {
        const name = t(`cam.${button.dataset.camTool}`);
        const shortcut = button.getAttribute('aria-keyshortcuts');
        // The label doubles as the tooltip (styles.css), so no native one.
        button.setAttribute('aria-label', shortcut ? name : t('cam.soon', { tool: name }));
        if (shortcut) button.querySelector('span').dataset.key = shortcut;
        if (shortcut) button.setAttribute('aria-pressed', String(active
          && (button.dataset.camTool === current || (button === more && current in MORE_TOOLS))));
      });
      optionGroups.forEach(group => { group.hidden = group.dataset.camOptions !== current; });
      // Undo arrows only in Move: the other tools are set by their own controls
      // (the undo shortcut still works in all of them).
      byId('layoutEditTools').classList.toggle('hide-history', active && current !== 'move');
      // Source colours help arrange parts, but compete with the cuts.
      byId('svgContainer').classList.toggle('cam-focus', active && FOCUS_TOOLS.has(current));
      void refreshShared();
      panels.render(active ? current : null);
    }

    // The Preview button plays and pauses while Preview is open. `next`: what
    // a click does then, null while there is nothing to play.
    function showPlayback(next) {
      const button = tools.find(tool => tool.dataset.camTool === 'preview');
      const name = t(`cam.${next || 'preview'}`);
      button.querySelector('path').setAttribute('d', next === 'pause' ? 'M6 3.500v11M12 3.500v11' : 'M5 3l10 6-10 6z');
      button.querySelector('span').textContent = name;
      button.setAttribute('aria-label', name);
    }

    function choose(name) {
      if (!editor.isActive()) return;
      if (name === 'preview' && toolActive(name) && panels.togglePlayback()) return;
      editor.setTool(name);
      render();
    }

    function bind() {
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      root.addEventListener('pointerdown', event => {
        if (menu && !menu.contains(event.target) && !more.contains(event.target)) closeMenu();
      }, true);
      root.addEventListener('resize', () => closeMenu());
      root.addEventListener('blur', () => closeMenu());
      // Before the editor's own Escape, which would end editing.
      root.addEventListener('keydown', event => {
        if (!menu) return;
        if (event.key === 'Tab') closeMenu(true);
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        closeMenu(true);
      }, true);
      tools.forEach(button => {
        button.addEventListener('click', () => (button === more ? toggleMenu() : choose(button.dataset.camTool)));
        button.addEventListener('pointerenter', () => { if (toolActive(button.dataset.camTool)) editor.showToolHint(); });
      });
      nearButton.addEventListener('click', () => {
        const strip = currentStrip(), entry = strip && sharedCache.get(strip);
        if (!entry?.value) return;
        nearShown = nearShown ? null : entry;
        editor.hint(nearShown ? nearHelp(entry.value.near) : '');
        void refreshShared();
      });
      once.addEventListener('change', async () => {
        try {
          const saved = saveSetting('removeSharedEdges', once.checked);
          void refreshShared();
          await saved;
        } catch (error) {
          console.error('[Settings] Failed to save the shared cut option:', error);
        }
      });
      // Run turns into Stop in place: a double-click must not stop the run it
      // has just started.
      let startedAt = -Infinity;
      byId('startBtn')?.addEventListener('click', () => { startedAt = performance.now(); }, true);
      byId('stopBtn')?.addEventListener('click', event => {
        if (performance.now() - startedAt < 500) event.stopImmediatePropagation();
      }, true);
      root.addEventListener('keydown', event => {
        if (!editor.isActive() || event.ctrlKey || event.metaKey || event.altKey || event.repeat
            || event.target.closest?.('input:not([type="checkbox"]),textarea,select,[contenteditable]:not([contenteditable="false"])')
            || document.querySelector('.modal-overlay.open, .modal.open')) return;
        const button = tools.find(tool => tool.getAttribute('aria-keyshortcuts')?.toLowerCase() === event.key.toLowerCase());
        if (!button) return;
        event.preventDefault();
        if (button === more) toggleMenu(); else choose(button.dataset.camTool);
      });
      ['nest-layout-edit-changed', 'nest-canvas-rendered', 'nest-language-changed', 'nest-units-changed']
        .forEach(type => root.addEventListener(type, render));
      root.addEventListener('nest-shared-measured', () => { void refreshShared(); });
      root.addEventListener('nest-machine-changed', () => {
        panels.forget();
        if (editor.isActive()) render();
      });
      render();
    }

    return { bind, render, choose };
  }

  root.NestCamToolbar = { createCamToolbar };
})(window);
