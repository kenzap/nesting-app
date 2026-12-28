'use strict';

// Draws the sheet buttons in the footer as small previews of the sheets, with
// a larger one and the sheet's figures on hover or keyboard focus.
//
// canvas-view.js owns the buttons, their clicks and the selection. This module
// only fills them. A preview is the canvas's own SVG without grid, glow and
// margins, painted into a <canvas> so a long job adds no extra SVG elements
// to the page. Sheets are painted one at a time, only while they are in view,
// and only when something that changes their look has changed.
(function defineSheetStrip(globalScope) {
  const THUMB = { width: 60, height: 22 };
  const LARGE = { width: 240, height: 150 };
  const REPAINT_MS = 400; // live nesting updates arrive several times a second
  const HOVER_MS = 250;

  // The largest size with the sheet's proportions that fits the box.
  function fitSize({ width, height }, box) {
    const ratio = width > 0 && height > 0 ? width / height : 2;
    const w = Math.min(box.width, box.height * ratio);
    return { width: Math.max(8, Math.round(w)), height: Math.max(4, Math.round(w / ratio)) };
  }

  // Outlines alone get lost at this size, so parts are filled with their
  // outline color; the sheet itself is the canvas element's background.
  function thumbnailSvg(svg, size) {
    if (!svg) return '';
    return svg
      .replace(/<svg\b[^>]*>/, tag => {
        const read = name => Number(tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1]);
        const width = read('data-sheet-width'), height = read('data-sheet-height');
        const viewBox = width > 0 && height > 0 ? `0 0 ${width} ${height}` : tag.match(/viewBox="([^"]*)"/i)?.[1];
        if (!viewBox) return tag;
        const rest = tag.slice(4, -1).replace(/\s(?:viewBox|width|height)="[^"]*"/gi, '');
        return `<svg${rest} viewBox="${viewBox}" width="${size.width}" height="${size.height}">`
          + '<style>*{stroke-width:.5px!important;vector-effect:non-scaling-stroke;filter:none!important}'
          + 'g[id^="item_"] path,use{fill-opacity:.55!important}</style>';
      })
      .replace(/fill="url\(#nestGrid\)"/g, 'fill="none"')
      .replace(/<(path|use)\b[^>]*>/g, tag => {
        const stroke = tag.match(/\bstroke="(#[0-9a-f]{3,8})"/i)?.[1];
        return stroke ? tag.replace(/\bfill="#[0-9a-f]{3,8}"/i, `fill="${stroke}"`) : tag;
      });
  }

  function createSheetStrip({ state, dom, canvasView, getSettings = () => ({}) }) {
    const strip = dom.canvasTabs;
    const views = new WeakMap(); // button → { index, number, canvas, painted }
    const inView = new Set();
    let observer = null, timer = null, painting = false, again = false, lastPaint = 0;
    let card = null, hoverTimer = null, hovered = null;

    const t = (key, options) => globalScope.NestI18n.t(key, options);
    const theme = () => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
    const buttons = () => [...strip.querySelectorAll('.canvas-tab')];

    // Everything a preview's look depends on. Compared by value.
    function lookOf(index) {
      const sheet = state.nestResult?.strips?.[index];
      if (!sheet) return null;
      const settings = getSettings() || {};
      const info = canvasView.sheetInfo(index);
      return [sheet.svg, sheet.manual_edits, theme(), settings.colorPartsBySource,
        (state.files || []).map(file => file?.colorIndex).join(), info.width, info.height,
        sheet.strip_width, sheet.sheet_margin];
    }
    const sameLook = (a, b) => !!a && !!b && a.every((value, i) => value === b[i]);

    async function paint(canvas, index, size) {
      const svg = thumbnailSvg(canvasView.stripPreviewSvg(index), size);
      const scale = Math.max(2, globalScope.devicePixelRatio || 1);
      let image = null;
      if (svg) {
        image = new Image();
        image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        try { await image.decode(); } catch { image = null; }
      }
      canvas.width = size.width * scale;
      canvas.height = size.height * scale;
      if (image) canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    }

    function copy(from, to) {
      to.width = from.width;
      to.height = from.height;
      if (from.width && from.height) to.getContext('2d').drawImage(from, 0, 0);
    }

    async function repaint() {
      timer = null;
      if (painting) { again = true; return; }
      painting = true;
      try {
        for (const button of buttons()) {
          const view = views.get(button);
          if (!view || !inView.has(button)) continue;
          const look = lookOf(view.index);
          if (!look || sameLook(look, view.painted)) continue;
          // Sheets that repeat one layout share the drawing.
          const twin = buttons().map(other => views.get(other))
            .find(other => other && other !== view && sameLook(look, other.painted));
          if (twin) copy(twin.canvas, view.canvas);
          else await paint(view.canvas, view.index, fitSize(canvasView.sheetInfo(view.index), THUMB));
          view.painted = look;
          if (!twin) await new Promise(resolve => setTimeout(resolve)); // let input through
        }
      } catch (error) {
        console.warn('[Sheet previews]', error.message);
      } finally {
        painting = false;
        lastPaint = Date.now();
        if (again) { again = false; schedule(); }
      }
    }

    function schedule() {
      if (timer === null) timer = setTimeout(repaint, Math.max(0, lastPaint + REPAINT_MS - Date.now()));
    }

    function describe(index) {
      const { count, density } = canvasView.sheetInfo(index);
      return {
        name: t('canvas.sheetNumber', { number: index + 1 }),
        figures: [
          count > 0 ? t('canvas.partsPlaced', { count }) : '',
          Number.isFinite(density) ? t('canvas.utilization', { value: `${globalScope.NestUnits.localNumber((density * 100).toFixed(1))}%` }) : '',
        ].filter(Boolean),
      };
    }

    // Matches the buttons with the current result.
    function sync() {
      const list = buttons();
      for (const button of inView) if (!button.isConnected) { inView.delete(button); observer.unobserve(button); }
      list.forEach((button, index) => {
        let view = views.get(button);
        if (!view) {
          view = { number: document.createElement('span'), canvas: document.createElement('canvas'), painted: null };
          view.canvas.width = view.canvas.height = 0;
          view.canvas.setAttribute('aria-hidden', 'true');
          button.type = 'button';
          button.replaceChildren(view.number, view.canvas);
          views.set(button, view);
          observer.observe(button);
        }
        view.index = index;
        view.number.textContent = String(index + 1);
        const size = fitSize(canvasView.sheetInfo(index), THUMB);
        view.canvas.style.width = `${size.width}px`;
        view.canvas.style.height = `${size.height}px`;
        const { name, figures } = describe(index);
        button.setAttribute('aria-label', [name, ...figures].join(', '));
        if (index === state.activeStripIndex) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
      });
      if (hovered && !hovered.isConnected) hideCard();
      else if (card?.classList.contains('visible')) showCard(hovered);
      if (list.length) schedule();
    }

    function buildCard() {
      card = document.createElement('div');
      card.className = 'part-tooltip sheet-card';
      card.setAttribute('aria-hidden', 'true'); // the button's label says the same
      card.append(document.createElement('canvas'), document.createElement('div'), document.createElement('div'));
      card.children[1].className = 'part-tooltip-name';
      card.children[2].className = 'part-tooltip-sub';
      document.body.append(card);
    }

    async function showCard(button) {
      const view = views.get(button);
      if (!view) return;
      if (!card) buildCard();
      const [canvas, name, sub] = card.children;
      const { index } = view;
      const look = lookOf(index);
      const size = fitSize(canvasView.sheetInfo(index), LARGE);
      if (!sameLook(look, card.painted)) {
        // Painted aside first: the card never shows another sheet's drawing.
        const drawing = document.createElement('canvas');
        await paint(drawing, index, size);
        if (hovered !== button) return;
        copy(drawing, canvas);
        card.painted = look;
      }
      canvas.style.width = `${size.width}px`;
      canvas.style.height = `${size.height}px`;
      const text = describe(index);
      name.textContent = text.name;
      sub.textContent = text.figures.join(' · ');
      const at = button.getBoundingClientRect();
      const left = Math.min(at.left + at.width / 2 - card.offsetWidth / 2, globalScope.innerWidth - card.offsetWidth - 8);
      card.style.transform = `translate(${Math.round(Math.max(8, left))}px, ${Math.round(at.top - card.offsetHeight - 10)}px)`;
      card.classList.add('visible');
    }

    function hover(button) {
      if (button === hovered) return;
      hovered = button;
      clearTimeout(hoverTimer);
      // Once open, the card follows the pointer from sheet to sheet at once.
      hoverTimer = setTimeout(() => showCard(button), card?.classList.contains('visible') ? 0 : HOVER_MS);
    }

    function hideCard() {
      clearTimeout(hoverTimer);
      hovered = null;
      card?.classList.remove('visible');
    }

    function bind() {
      observer = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
          if (isIntersecting) inView.add(target);
          else inView.delete(target);
        }
        schedule();
      }, { root: strip, rootMargin: '0px 200px' });
      strip.addEventListener('pointerover', event => {
        const button = event.target.closest('.canvas-tab');
        if (button) hover(button);
      });
      strip.addEventListener('pointerleave', hideCard);
      strip.addEventListener('focusin', event => {
        if (event.target.matches('.canvas-tab:focus-visible')) hover(event.target);
      });
      strip.addEventListener('focusout', hideCard);
      strip.addEventListener('scroll', hideCard, { passive: true });
      // An ordinary mouse wheel scrolls the strip; it has no scroll bar.
      strip.addEventListener('wheel', event => {
        if (Math.abs(event.deltaX) >= Math.abs(event.deltaY) || strip.scrollWidth <= strip.clientWidth) return;
        event.preventDefault();
        strip.scrollLeft += event.deltaY * (getComputedStyle(strip).direction === 'rtl' ? -1 : 1);
      }, { passive: false });
      ['nest-canvas-rendered', 'nest-theme-changed', 'nest-language-changed']
        .forEach(type => globalScope.addEventListener(type, sync));
      sync();
    }

    return { bind, sync };
  }

  globalScope.NestSheetStrip = { createSheetStrip, fitSize, thumbnailSvg };
})(window);
