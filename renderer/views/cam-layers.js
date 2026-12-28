'use strict';

/**
 * The Layers tool: every line of the sheet in the color of the machine's layer
 * that runs over it. Lines find their layer by drawing name or color
 * (main/utils/cam/layers.js). A click on a line chooses its layers by hand; a
 * name the machine doesn't know gets a chip that links it to a layer for good.
 *
 * Choices go into strip.cam.lineLayers. With "Same line in identical parts"
 * they belong to the drawing, and so to its copies on every sheet; without it
 * to the one copy.
 */
(function defineCamLayers(root) {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const LAYER_ICON = '<path d="M5 9.5l3 3 6-7"/>';
  const icon = path => `<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;

  function create({ state, editor, panel, canvas, currentStrip, viewLayers, hasMachine, manageLayers, linkLayer, formatSize, watchScale, t }) {
    let data = null, generation = 0, timer = null;
    let selected = new Set(), similar = true, isolated = null, playing = null;
    let popover = null, observer = null, pressed = null;

    const make = (tag, className, props = {}, ...children) => {
      const node = Object.assign(document.createElement(tag), props);
      node.className = className;
      node.append(...children.flat().filter(Boolean));
      return node;
    };
    const button = (className, onclick, props, ...children) => make('button', className, { type: 'button', onclick, ...props }, ...children);
    const dot = color => {
      const node = make('i', 'cam-dot');
      node.style.background = color;
      return node;
    };
    const active = () => editor.isActive() && editor.getTool() === 'layers';
    const keyOf = line => `${line.sourceIndex}:${line.line}`;
    const lines = () => data?.lines || [];
    const layersOf = line => data.layers.filter(layer => line.layers.includes(layer.id));
    const picked = () => lines().filter(line => selected.has(keyOf(line)));
    const copiesOf = line => lines().filter(other => other.copyKey === line.copyKey && other.line === line.line);
    const targets = () => (similar ? [...new Set(picked().flatMap(copiesOf))] : picked());
    const groupOf = line => (line.skipped ? 'skipped' : 'none');
    const nameId = line => `name:${line.source.toLowerCase()}`;
    const shownFor = (line, id) => (id.startsWith('name:') ? nameId(line) === id : id === 'hand' ? line.hand : line.layers.length ? line.layers.includes(id) : groupOf(line) === id);

    // ── The canvas ──────────────────────────────────────────

    function draw() {
      const svg = canvas.querySelector('svg');
      stopOrder();
      observer?.disconnect();
      svg?.querySelectorAll('.cam-overlay').forEach(node => node.remove());
      if (!svg || !data) return;
      const doc = new DOMParser().parseFromString(data.svg, 'image/svg+xml');
      const drawn = doc.querySelectorAll('path,line,circle,ellipse');
      const group = document.createElementNS(SVG_NS, 'g');
      group.setAttribute('class', 'cam-overlay cam-lines');
      const small = [];
      // The largest at the bottom, so that a small line stays within reach.
      for (const line of [...lines()].sort((a, b) => b.size - a.size)) {
        const node = document.createElementNS(SVG_NS, 'g');
        node.dataset.line = keyOf(line);
        const add = (className, color, id) => {
          for (const index of line.elements) {
            const el = document.createElementNS(SVG_NS, drawn[index].localName);
            for (const name of ['x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'd', 'transform']) {
              if (drawn[index].hasAttribute(name)) el.setAttribute(name, drawn[index].getAttribute(name));
            }
            el.setAttribute('class', className);
            if (color) el.style.stroke = color;
            if (id) el.dataset.layer = id;
            node.append(el);
          }
        };
        const own = layersOf(line), top = own.at(-1);
        add('cam-line-halo');
        own.slice(0, -1).forEach(layer => add('cam-line-under', layer.color, layer.id));
        add('cam-line-main', top?.color, top?.id);
        add('cam-line-hit');
        if (line.closed && !line.outer) small.push([node, line.size]);
        group.append(node);
      }
      svg.append(group);
      observer = watchScale(svg, group, pixel => small.forEach(([node, size]) => node.classList.toggle('is-small', size / pixel < 24)));
      refresh();
    }

    // Selection, isolation and the panel, without drawing the lines again.
    function refresh() {
      const marked = new Set(targets().map(keyOf));
      if (isolated && !lines().some(line => shownFor(line, isolated))) isolated = null;
      const byKey = new Map(lines().map(line => [keyOf(line), line]));
      const group = canvas.querySelector('.cam-lines');
      group?.classList.toggle('is-isolated', !!isolated);
      group?.querySelectorAll('[data-line]').forEach(node => {
        const line = byKey.get(node.dataset.line);
        const own = line.layers.length > 0;
        node.setAttribute('class', ['cam-line', marked.has(keyOf(line)) && 'is-selected', !own && 'is-plain', line.skipped && 'is-skipped',
          isolated && shownFor(line, isolated) && 'is-lit', node.classList.contains('is-small') && 'is-small'].filter(Boolean).join(' '));
      });
      drawPanel();
    }

    // ── Layer names, order and what is set by hand ──────────

    function drawPanel() {
      const at = document.activeElement?.dataset?.chip;
      panel.replaceChildren();
      if (!hasMachine()) {
        panel.append(make('span', 'cam-panel-note', { textContent: t('cam.noMachineLayers') }), button('cam-link', manageLayers, { textContent: t('profiles.add') }));
        return;
      }
      if (!data) return;
      const chip = (id, name, color) => {
        const count = lines().filter(line => shownFor(line, id)).length;
        const node = button('cam-chip', () => { isolated = isolated === id ? null : id; closePopover(); refresh(); },
          { title: isolated === id ? t('cam.showAllLines') : t('cam.showOnlyLines') }, color ? dot(color) : make('i', 'cam-dot is-dashed'), name, make('em', '', { textContent: count }));
        node.setAttribute('aria-pressed', String(isolated === id));
        node.dataset.chip = id;
        return node;
      };
      const has = group => lines().some(line => !line.layers.length && groupOf(line) === group);
      panel.append(...data.layers.map(layer => chip(layer.id, layer.name, layer.color)));
      if (has('none')) panel.append(chip('none', t('cam.noLayer')));
      if (has('skipped')) panel.append(chip('skipped', t('cam.notCut')));
      const unknown = new Map(lines().filter(line => line.unknown).map(line => [nameId(line), line.source]));
      for (const [id, name] of unknown) {
        const node = button('cam-chip is-unknown', () => {
          const open = isolated === id;
          closePopover();
          isolated = open ? null : id;
          refresh();
          if (!open) openLinkMenu(id, name);
        }, { title: t('cam.linkName', { name }) }, name, make('em', '', { textContent: lines().filter(line => nameId(line) === id).length }));
        node.setAttribute('aria-haspopup', 'menu');
        node.setAttribute('aria-expanded', String(isolated === id));
        node.dataset.chip = id;
        panel.append(node);
      }
      const play = button('cam-order-play', () => (playing ? stopOrder() : void showOrder()), {}, make('span', '', { textContent: t(playing ? 'app.stop' : 'cam.showOrder') }));
      play.insertAdjacentHTML('afterbegin', playing
        ? '<svg width="12" height="12" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true"><path d="M3 3h8v8H3z"/></svg>'
        : '<svg width="12" height="12" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true"><path d="M3.5 1.800v10.400L12 7z"/></svg>');
      play.disabled = !lines().some(line => line.layers.length);
      panel.append(play);
      const hand = lines().filter(line => line.hand).length;
      if (hand) {
        const show = button('cam-link', () => { isolated = isolated === 'hand' ? null : 'hand'; refresh(); }, { textContent: t('cam.setByHand', { number: hand }), title: t('cam.showOnlyLines') });
        show.setAttribute('aria-pressed', String(isolated === 'hand'));
        panel.append(show);
      }
      if (hand || state.nestResult.strips.some(strip => strip.cam?.lineLayers)) {
        panel.append(button('cam-link', () => {
          closePopover();
          editor.setCam(cam => withChoices(cam, null), true);
        }, { textContent: t('cam.reset') }));
      }
      panel.append(button('cam-link is-main', () => { closePopover(); manageLayers(); }, { textContent: t('cam.editLayers') }));
      if (at) panel.querySelector(`[data-chip="${CSS.escape(at)}"]`)?.focus();
    }

    // One layer after another, part by part within a layer.
    async function showOrder() {
      closePopover();
      isolated = null;
      const run = playing = {};
      refresh();
      const group = canvas.querySelector('.cam-lines');
      group.classList.add('is-playing');
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      for (const layer of data.layers) {
        const cuts = lines().filter(line => line.layers.includes(layer.id));
        if (!cuts.length) continue;
        editor.announce(`${layer.name} · ${t('cam.lineCount', { number: cuts.length })}`);
        const pause = Math.min(70, 1300 / cuts.length);
        let owed = 0;
        for (const line of cuts) {
          group.querySelectorAll(`[data-line="${keyOf(line)}"] > [data-layer="${CSS.escape(layer.id)}"]`).forEach(node => node.classList.add('is-done'));
          owed += still ? 0 : pause;
          if (owed < 16) continue;
          await wait(owed);
          owed = 0;
          if (playing !== run) return;
        }
        await wait(650);
        if (playing !== run) return;
      }
      stopOrder();
    }
    function stopOrder() {
      if (!playing) return;
      playing = null;
      canvas.querySelectorAll('.cam-lines .is-done').forEach(node => node.classList.remove('is-done'));
      canvas.querySelector('.cam-lines')?.classList.remove('is-playing');
      if (!active()) return;
      editor.announce('');
      refresh();
    }

    // ── Choosing layers ─────────────────────────────────────

    // The sheet's settings with other choices; null when nothing is left.
    function withChoices(cam, choices) {
      const { lineLayers, ...rest } = cam;
      const kept = {};
      for (const kind of ['parts', 'copies']) {
        const entries = Object.entries(choices?.[kind] || {}).filter(([, own]) => Object.keys(own).length);
        if (entries.length) kept[kind] = Object.fromEntries(entries);
      }
      const next = Object.keys(kept).length ? { ...rest, lineLayers: kept } : rest;
      return Object.keys(next).length ? next : null;
    }

    // `pick` answers a line's layer ids, or null for automatic.
    function choose(pick) {
      const picks = targets().map(line => [line, pick(line)]);
      const sheet = currentStrip();
      // On the canvas at once; the worker's answer follows.
      for (const [line, ids] of picks) {
        const own = data.layers.map(layer => layer.id).filter(id => (ids || line.auto).includes(id));
        Object.assign(line, { layers: own, hand: !!ids, skipped: !!ids && !own.length });
      }
      const ordered = ids => ids && data.layers.map(layer => layer.id).filter(id => ids.includes(id));
      const all = similar;
      editor.setCam((cam, strip) => {
        const next = { parts: structuredClone(cam.lineLayers?.parts || {}), copies: structuredClone(cam.lineLayers?.copies || {}) };
        for (const [{ copyKey, sourceIndex, line }, ids] of picks) {
          if (all) {
            next.parts[copyKey] ||= {};
            if (ids) next.parts[copyKey][line] = ordered(ids); else delete next.parts[copyKey][line];
            if (strip === sheet) delete next.copies[sourceIndex]?.[line];
          } else {
            next.copies[sourceIndex] ||= {};
            if (ids) next.copies[sourceIndex][line] = ordered(ids);
            else if (next.parts[copyKey]?.[line]) next.copies[sourceIndex][line] = null;
            else delete next.copies[sourceIndex][line];
          }
        }
        return withChoices(cam, next);
      }, all);
      refresh();
      drawPopover();
    }

    function describe(line) {
      const kind = line.outer ? 'outline' : line.mark ? 'engraving' : line.closed ? line.round ? 'hole' : 'cutout' : 'openLine';
      const size = line.closed && !line.outer ? `${line.round ? 'Ø ' : ''}${formatSize(line.size)}` : '';
      return [t(`cam.${kind}`), size].filter(Boolean).join(' · ');
    }

    // Which layer a name of the drawing belongs to, from now on.
    function openLinkMenu(id, name) {
      const chip = panel.querySelector(`[data-chip="${CSS.escape(id)}"]`), at = chip.getBoundingClientRect();
      const pick = async layer => {
        closePopover();
        refresh();
        const problem = await linkLayer(name, layer.id);
        editor.toolHint(problem || t('cam.linked', { name, layer: layer.name }));
      };
      openMenu(at.left - 14, at.bottom - 4, () => popover.replaceChildren(
        make('header', '', {}, make('strong', '', { textContent: t('cam.linkName', { name }) }), make('small', '', { textContent: t('cam.linkNote') })),
        ...data.layers.filter(layer => layer.rule === 'auto').map(layer => {
          const node = button('cam-option', () => void pick(layer), {}, dot(layer.color), make('span', 'cam-option-name', { textContent: layer.name }));
          node.setAttribute('role', 'menuitem');
          return node;
        }),
        make('hr', ''),
        make('footer', '', {}, button('cam-link is-main', () => { closePopover(); refresh(); manageLayers(); }, { textContent: t('cam.editLayers') }))));
    }

    const openPopover = (x, y) => openMenu(x, y, drawPopover);

    function openMenu(x, y, fill) {
      popover?.remove();
      popover = make('div', 'cam-menu cam-line-menu', { id: 'camLineMenu' });
      popover.setAttribute('role', 'menu');
      popover.addEventListener('keydown', event => {
        const items = [...popover.querySelectorAll('button')], at = items.indexOf(document.activeElement);
        const next = { ArrowDown: at + 1, ArrowUp: at - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        items.at(next % items.length).focus();
      });
      document.body.append(popover);
      fill();
      popover.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - popover.offsetWidth - 8))}px`;
      popover.style.top = `${Math.max(8, Math.min(y + 10, innerHeight - popover.offsetHeight - 8))}px`;
      popover.querySelector('button')?.focus();
    }

    function drawPopover() {
      if (!popover || isolated?.startsWith('name:')) return;
      const own = picked();
      if (!own.length) return closePopover();
      const at = document.activeElement?.dataset?.option;
      const [first] = own, automatic = own.every(line => !line.hand);
      const copies = new Set(own.flatMap(copiesOf)).size;
      const names = [...new Set(own.flatMap(line => (line.layers.length ? layersOf(line).map(layer => layer.name)
        : [t(line.skipped ? 'cam.notCut' : 'cam.noLayer')])))].join(' + ');
      const sources = [...new Set(own.map(line => line.source))];
      const color = own.length === 1 && first.color;
      const sourceColor = color && [color.aci && 'ACI ' + color.aci, color.hex?.toUpperCase()].filter(Boolean).join(' ');
      const option = (id, checked, act, ...children) => {
        const node = button('cam-option', act, {}, make('span', 'cam-tick', { innerHTML: icon(LAYER_ICON) }), ...children);
        node.setAttribute('role', 'menuitemcheckbox');
        node.setAttribute('aria-checked', checked);
        node.dataset.option = id;
        return node;
      };
      const separator = () => make('hr', '');
      popover.replaceChildren(
        make('header', '', {}, make('strong', '', { textContent: own.length > 1 ? t('cam.lineCount', { number: own.length }) : describe(first) }),
          make('small', '', { textContent: [sources.length === 1 && t('cam.dxfLayerNamed', { name: sources[0] }), sourceColor,
            automatic ? t('cam.autoLayers', { names }) : t('cam.byHand')].filter(Boolean).join(' · ') })),
        ...data.layers.map((layer, index) => {
          const having = own.filter(line => line.layers.includes(layer.id)).length;
          const checked = having === own.length ? 'true' : having ? 'mixed' : 'false';
          return option(layer.id, checked, () => choose(line => (checked === 'true'
            ? line.layers.filter(id => id !== layer.id) : [...new Set([...line.layers, layer.id])])),
          dot(layer.color), make('span', 'cam-option-name', { textContent: layer.name }), make('small', '', { textContent: index + 1, title: t('cam.order') }));
        }),
        separator(),
        ...(copies > own.length || copies > 1 || state.nestResult.strips.length > 1 ? [option('similar', String(similar), () => {
          similar = !similar;
          refresh();
          drawPopover();
        }, make('span', 'cam-option-name', { textContent: t('cam.similarLines') }), make('small', '', { textContent: copies }))] : []),
        make('footer', '', {}, button('cam-link', () => choose(() => []), { textContent: t('cam.dontCut') }),
          !automatic && button('cam-link is-main', () => choose(() => null), { textContent: t('cam.backToAuto') })));
      if (at) popover.querySelector(`[data-option="${CSS.escape(at)}"]`)?.focus();
      else if (!popover.contains(document.activeElement)) popover.querySelector('button').focus();
    }

    function closePopover() {
      popover?.remove();
      popover = null;
      selected.clear();
      if (isolated?.startsWith('name:')) isolated = null;
    }

    canvas.addEventListener('pointerdown', event => { pressed = [event.clientX, event.clientY]; }, true);
    canvas.addEventListener('click', event => {
      if (!active() || event.button !== 0 || playing || !data || !data.layers.length) return;
      // The end of a pan is not a click.
      if (pressed && Math.hypot(event.clientX - pressed[0], event.clientY - pressed[1]) > 4) return;
      const key = event.target.closest?.('.cam-line')?.dataset.line;
      if (!key) return;
      if (!event.shiftKey) selected.clear();
      if (!selected.delete(key)) selected.add(key);
      refresh();
      if (selected.size) openPopover(event.clientX, event.clientY); else closePopover();
    });
    root.addEventListener('pointerdown', event => {
      if (!popover || popover.contains(event.target) || (event.shiftKey && event.target.closest?.('.cam-line'))) return;
      // The buttons of the panel close it themselves; drawn again now, they
      // would miss the click.
      if (panel.contains(event.target) && event.target.closest('button')) return;
      closePopover();
      refresh();
    }, true);
    root.addEventListener('wheel', event => { if (popover && !popover.contains(event.target)) { closePopover(); refresh(); } }, { capture: true, passive: true });
    root.addEventListener('resize', () => { if (popover) { closePopover(); refresh(); } });
    // Before the editor's own Escape, which would end editing.
    root.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !active() || !(popover || isolated || playing) || document.querySelector('.modal-overlay.open, .modal.open')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (popover) closePopover();
      else if (playing) return stopOrder();
      else isolated = null;
      refresh();
    }, true);

    // ── Showing and leaving the tool ────────────────────────

    function show() {
      const strip = currentStrip(), request = ++generation;
      clearTimeout(timer);
      editor.toolHint(hasMachine() ? t('cam.layersHint') : '');
      if (!strip || !hasMachine()) {
        data = null;
        closePopover();
        draw();
        drawPanel();
        editor.announce('');
        return;
      }
      // What was worked out before stays on the canvas until the new answer.
      if (data && (data.strip !== strip || data.edits !== strip.manual_edits)) {
        data = null;
        closePopover();
        isolated = null;
      }
      draw();
      if (!data) { drawPanel(); editor.announce(t('common.loading')); }
      const edits = strip.manual_edits;
      timer = setTimeout(async () => {
        try {
          const view = await viewLayers(state.activeStripIndex || 0);
          if (request !== generation || !active()) return;
          data = { ...view, strip, edits };
          draw();
          editor.announce('');
          drawPopover();
        } catch (error) {
          if (request !== generation) return;
          console.warn('[CAM]', error.message);
          editor.announce(t('cam.failed'), 'warning');
        }
      }, 45);
    }

    function hide() {
      generation++;
      clearTimeout(timer);
      playing = null;
      closePopover();
      observer?.disconnect();
      isolated = null;
      data = null;
    }

    return { show, hide };
  }

  root.NestCamLayers = { create };
})(window);
