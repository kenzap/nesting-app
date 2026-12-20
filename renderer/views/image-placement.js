'use strict';

// Where a part's engraving picture goes (files-pane image button): the part
// as drawn, with its holes, and the picture on it. Drag the picture to move
// it, a corner to resize it (keeping its proportion or freely), the dot above
// it to turn it. Like a CAD sketch, clicking a line of the part adds a
// dimension from that line to the nearest edge of the picture; typing its
// value moves the picture there, and two dimensions to non-parallel lines fix
// it. The wheel zooms, dragging the background pans.
// open() resolves to a placement (shared/engrave-image.js), or null when
// cancelled.
(function defineImagePlacement(globalScope) {
  const RAD = Math.PI / 180;
  const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const RESIZE_CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];
  const MAX_DIMS = 2;
  let modal = null;

  function build() {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.id = 'imagePlacementModal';
    const field = (name, unit, extra = '') => `<input type="number" step="any" data-field="${name}" ${extra}><span class="unit">${unit}</span>`;
    overlay.innerHTML = `
      <div class="modal image-placement-modal" role="dialog" aria-modal="true" aria-labelledby="imagePlacementTitle">
        <div class="modal-header">
          <span class="modal-title" id="imagePlacementTitle" data-text="images.placeTitle"></span>
          <button class="modal-close" type="button" data-action="cancel" data-aria="common.close">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M12 4L4 12M4 4l8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
          </button>
        </div>
        <div class="modal-body image-placement-body">
          <div class="image-placement-stage-wrap">
            <svg class="image-placement-stage">
              <path class="image-placement-part" fill-rule="evenodd"/>
              <g class="image-placement-item">
                <image class="image-placement-picture" preserveAspectRatio="none"/>
                <rect class="image-placement-frame" vector-effect="non-scaling-stroke"/>
                <line class="image-placement-stem" vector-effect="non-scaling-stroke"/>
                <circle class="image-placement-rotate" data-handle="rotate"/>
                ${CORNERS.map((_, k) => `<rect class="image-placement-handle" data-handle="${k}" vector-effect="non-scaling-stroke"/>`).join('')}
              </g>
              <path class="image-placement-outline" fill="none" fill-rule="evenodd" vector-effect="non-scaling-stroke"/>
              <path class="image-placement-hover" fill="none" vector-effect="non-scaling-stroke"/>
              <g class="image-placement-dims"></g>
            </svg>
            <div class="image-placement-zoom">
              <button type="button" data-action="zoomOut" data-title="images.zoomOut" data-aria="images.zoomOut">−</button>
              <button type="button" data-action="zoomIn" data-title="images.zoomIn" data-aria="images.zoomIn">+</button>
              <button type="button" data-action="zoomFit" data-title="images.zoomFit" data-aria="images.zoomFit">
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M1 4V1h3M8 1h3v3M11 8v3H8M4 11H1V8"/></svg>
              </button>
            </div>
          </div>
          <p class="image-placement-hint" data-text="images.placeHint"></p>
          <div class="image-placement-grid">
            <span class="image-placement-label" data-text="images.size"></span>
            <div class="image-placement-row">
              <label><span data-text="images.width"></span>${field('w', 'mm', 'min="1"')}</label>
              <label><span data-text="images.height"></span>${field('h', 'mm', 'min="1"')}</label>
              <label class="image-placement-check"><input type="checkbox" data-field="keepRatio"><span data-text="images.keepRatio"></span></label>
            </div>
            <span class="image-placement-label" data-text="images.rotation"></span>
            <div class="image-placement-row">
              <label>${field('rotation', '°')}</label>
              <button type="button" class="btn-secondary btn-sm" data-action="turnLeft" data-title="images.turnLeft">↺ 90°</button>
              <button type="button" class="btn-secondary btn-sm" data-action="turnRight" data-title="images.turnRight">↻ 90°</button>
              <span class="image-placement-spacer"></span>
              <button type="button" class="btn-secondary btn-sm" data-action="fit" data-text="images.fit"></button>
            </div>
            <span class="image-placement-label" data-text="images.dimensions"></span>
            <div class="image-placement-row image-placement-dim-list"></div>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn-secondary" data-action="cancel" data-text="common.cancel"></button>
          <button type="button" class="btn-primary" data-action="accept" data-text="images.accept"></button>
        </div>
      </div>`;
    document.body.append(overlay);
    const get = selector => overlay.querySelector(selector);
    const texts = () => {
      const t = globalScope.NestI18n.t;
      overlay.querySelectorAll('[data-text]').forEach(node => { node.textContent = t(node.dataset.text); });
      overlay.querySelectorAll('[data-title]').forEach(node => { node.title = t(node.dataset.title); });
      overlay.querySelectorAll('[data-aria]').forEach(node => node.setAttribute('aria-label', t(node.dataset.aria)));
    };
    return { overlay, get, texts };
  }

  const turnOf = degrees => ((degrees % 360) + 540) % 360 - 180;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  const round = value => Math.round(value * 10) / 10;

  // shape: the file's shape as parsed (polygonPoints, holes[].points), y up.
  // image: the part's engraveImage ({ preview, width, height, placement }).
  function open({ shape, image }) {
    modal = modal || build();
    const { overlay, get, texts } = modal;
    const t = globalScope.NestI18n.t;
    texts();
    const ring = points => (points || []).map(point => [Number(point.x), Number(point.y)])
      .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
    const outer = ring(shape.polygonPoints);
    const holes = (shape.holes || []).map(hole => ring(hole.points)).filter(points => points.length >= 3);
    const xs = outer.map(([x]) => x);
    const ys = outer.map(([, y]) => y);
    const box = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
    const centre = [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2];
    const natural = image.height / image.width;
    const { imageRect, validPlacement } = globalScope.NestEngraveImage;
    // Every straight piece of the outline and holes, for dimensions.
    const segments = [outer, ...holes].flatMap((points, ringIndex) => points.map((a, seg) => {
      const b = points[(seg + 1) % points.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return length > 1e-9 ? { ring: ringIndex, seg, a, b, dir: [(b[0] - a[0]) / length, (b[1] - a[1]) / length] } : null;
    })).filter(Boolean);

    const fitted = () => {
      const rect = imageRect(outer, image.width, image.height);
      return { dx: 0, dy: 0, w: rect.w, h: rect.h, rotation: 0 };
    };
    const saved = validPlacement(image.placement);
    const place = saved ? { rotation: 0, ...saved, h: saved.h || saved.w * natural } : fitted();
    delete place.dims;
    const fields = Object.fromEntries([...overlay.querySelectorAll('[data-field]')].map(node => [node.dataset.field, node]));
    fields.keepRatio.checked = Math.abs(place.h / place.w - natural) < 1e-3;
    const dimList = get('.image-placement-dim-list');

    // ---- Dimensions: from a part line to the picture's nearest point. ----
    const pictureCentre = () => [centre[0] + place.dx, centre[1] + place.dy];
    const cornerOffsets = () => {
      const cos = Math.cos(place.rotation * RAD);
      const sin = Math.sin(place.rotation * RAD);
      return CORNERS.map(([sx, sy]) => {
        const ox = sx * place.w / 2;
        const oy = sy * place.h / 2;
        return [cos * ox - sin * oy, sin * ox + cos * oy];
      });
    };
    // How far the picture reaches towards the line (along -n) from its centre.
    const support = n => Math.min(...cornerOffsets().map(offset => dot(n, offset)));
    const measure = dim => dot(dim.n, pictureCentre()) + support(dim.n) - dot(dim.n, dim.segment.a);
    let dims = [];
    function makeDim(segment) {
      let n = [-segment.dir[1], segment.dir[0]];
      // Normal towards the picture, so a gap reads positive.
      if (dot(n, pictureCentre()) < dot(n, segment.a)) n = [-n[0], -n[1]];
      const dim = { segment, n };
      dim.value = measure(dim);
      return dim;
    }
    function addDim(segment) {
      if (dims.some(dim => dim.segment === segment)) return;
      const dim = makeDim(segment);
      // A line parallel to one already dimensioned replaces it.
      dims = dims.filter(other => Math.abs(other.n[0] * dim.n[1] - other.n[1] * dim.n[0]) > 1e-3);
      dims.push(dim);
      if (dims.length > MAX_DIMS) dims.shift();
      renderDimList();
    }
    // Moves the picture so every dimension has its value again.
    function solve() {
      const r = dims.map(dim => dim.value + dot(dim.n, dim.segment.a) - support(dim.n));
      let c = pictureCentre();
      if (dims.length === 1) {
        const k = r[0] - dot(dims[0].n, c);
        c = [c[0] + k * dims[0].n[0], c[1] + k * dims[0].n[1]];
      } else if (dims.length === 2) {
        const [n1, n2] = [dims[0].n, dims[1].n];
        const det = n1[0] * n2[1] - n1[1] * n2[0];
        if (Math.abs(det) > 1e-9) c = [(r[0] * n2[1] - r[1] * n1[1]) / det, (n1[0] * r[1] - n2[0] * r[0]) / det];
      }
      place.dx = c[0] - centre[0];
      place.dy = c[1] - centre[1];
    }
    const remeasure = () => dims.forEach(dim => { dim.value = measure(dim); });
    for (const ref of saved?.dims || []) {
      const segment = segments.find(entry => entry.ring === ref.ring && entry.seg === ref.seg);
      if (segment) addDim(segment);
    }

    function renderDimList() {
      if (!dims.length) {
        dimList.innerHTML = `<span class="image-placement-dim-empty">${t('images.dimensionHint')}</span>`;
        return;
      }
      dimList.innerHTML = dims.map((_, i) => `<span class="image-placement-pair">
          <label><span>${t('images.dimension', { n: i + 1 })}</span><input type="number" step="any" data-dim="${i}"><span class="unit">mm</span></label>
          <button type="button" class="image-placement-dim-remove" data-action="removeDim" data-dim="${i}" title="${t('images.removeDimension')}" aria-label="${t('images.removeDimension')}">✕</button>
        </span>`).join('');
    }
    renderDimList();

    // ---- View: drawn with y negated, so the part reads as on the sheet. ----
    const svg = get('.image-placement-stage');
    const pad = Math.max(box.maxX - box.minX, box.maxY - box.minY) * 0.25;
    const partSize = Math.max(box.maxX - box.minX, box.maxY - box.minY);
    let view = null;
    function fitView() {
      const stage = svg.getBoundingClientRect();
      const aspect = (stage.height || 400) / (stage.width || 600);
      let w = box.maxX - box.minX + pad * 2;
      let h = box.maxY - box.minY + pad * 2;
      if (h / w < aspect) h = w * aspect; else w = h / aspect;
      view = { x: centre[0] - w / 2, y: -centre[1] - h / 2, w, h };
    }
    function zoom(factor, at = [view.x + view.w / 2, view.y + view.h / 2]) {
      const next = Math.min(partSize * 10 / view.w, Math.max(partSize / 100 / view.w, factor));
      view = { x: at[0] - (at[0] - view.x) * next, y: at[1] - (at[1] - view.y) * next, w: view.w * next, h: view.h * next };
      draw();
    }
    const pathData = [outer, ...holes].map(points => `M${points.map(([x, y]) => `${x},${-y}`).join(' L')} Z`).join(' ');
    get('.image-placement-part').setAttribute('d', pathData);
    get('.image-placement-outline').setAttribute('d', pathData);
    get('.image-placement-picture').setAttribute('href', image.preview);

    let hover = null;
    const P = ([x, y]) => `${x},${-y}`;
    function drawDims(px) {
      const group = get('.image-placement-dims');
      const arrow = (tip, towards) => {
        const len = Math.hypot(towards[0] - tip[0], towards[1] - tip[1]) || 1;
        const u = [(towards[0] - tip[0]) / len, (towards[1] - tip[1]) / len];
        const s = 7 * px;
        const base = [tip[0] + u[0] * s, tip[1] + u[1] * s];
        return `M${P(tip)} L${P([base[0] - u[1] * s * 0.35, base[1] + u[0] * s * 0.35])} L${P([base[0] + u[1] * s * 0.35, base[1] - u[0] * s * 0.35])} Z`;
      };
      group.innerHTML = dims.map((dim, i) => {
        const offsets = cornerOffsets().map(offset => dot(dim.n, offset));
        const low = Math.min(...offsets);
        const touching = cornerOffsets().filter((_, k) => offsets[k] - low < 1e-6 * partSize);
        const c = pictureCentre();
        const S = [c[0] + touching.reduce((sum, o) => sum + o[0], 0) / touching.length,
          c[1] + touching.reduce((sum, o) => sum + o[1], 0) / touching.length];
        const gap = dot(dim.n, S) - dot(dim.n, dim.segment.a);
        const F = [S[0] - gap * dim.n[0], S[1] - gap * dim.n[1]];
        // Extension from the line's nearest end when the foot falls beyond it.
        const along = dot(dim.segment.dir, [F[0] - dim.segment.a[0], F[1] - dim.segment.a[1]]);
        const length = Math.hypot(dim.segment.b[0] - dim.segment.a[0], dim.segment.b[1] - dim.segment.a[1]);
        const end = along < 0 ? dim.segment.a : along > length ? dim.segment.b : null;
        const mid = [(S[0] + F[0]) / 2, (S[1] + F[1]) / 2];
        const text = `${round(dim.value)}`;
        const fontSize = 11 * px;
        const labelW = (text.length * 0.62 + 0.9) * fontSize;
        const labelH = fontSize * 1.6;
        return `<g class="image-placement-dim">
          <path class="image-placement-dim-line" d="M${P(dim.segment.a)} L${P(dim.segment.b)}" vector-effect="non-scaling-stroke"/>
          ${end ? `<path class="image-placement-dim-ext" d="M${P(end)} L${P(F)}" vector-effect="non-scaling-stroke"/>` : ''}
          <path class="image-placement-dim-measure" d="M${P(F)} L${P(S)}" vector-effect="non-scaling-stroke"/>
          ${Math.abs(gap) > 16 * px ? `<path class="image-placement-dim-arrow" d="${arrow(F, S)} ${arrow(S, F)}"/>` : ''}
          <g class="image-placement-dim-label" data-action="editDim" data-dim="${i}">
            <rect x="${mid[0] - labelW / 2}" y="${-mid[1] - labelH / 2}" width="${labelW}" height="${labelH}" rx="${3 * px}"/>
            <text x="${mid[0]}" y="${-mid[1]}" font-size="${fontSize}" text-anchor="middle" dominant-baseline="central">${text}</text>
          </g>
        </g>`;
      }).join('');
      get('.image-placement-hover').setAttribute('d', hover ? `M${P(hover.a)} L${P(hover.b)}` : '');
    }

    function draw(typing = null) {
      svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
      // Millimetres per screen pixel, so handles keep their size on screen.
      const stage = svg.getBoundingClientRect();
      const px = view.w / (stage.width || 600);
      const { w, h } = place;
      get('.image-placement-item').setAttribute('transform',
        `translate(${centre[0] + place.dx} ${-(centre[1] + place.dy)}) rotate(${-place.rotation})`);
      for (const node of [get('.image-placement-picture'), get('.image-placement-frame')]) {
        node.setAttribute('x', -w / 2);
        node.setAttribute('y', -h / 2);
        node.setAttribute('width', w);
        node.setAttribute('height', h);
      }
      const size = 9 * px;
      overlay.querySelectorAll('.image-placement-handle').forEach(node => {
        const [sx, sy] = CORNERS[node.dataset.handle];
        node.setAttribute('x', sx * w / 2 - size / 2);
        node.setAttribute('y', sy * h / 2 - size / 2);
        node.setAttribute('width', size);
        node.setAttribute('height', size);
        // The resize arrow that matches the corner's direction on screen.
        const angle = Math.atan2(sy, sx) / RAD - place.rotation;
        node.style.cursor = RESIZE_CURSORS[Math.round((((angle % 180) + 180) % 180) / 45) % 4];
      });
      const stem = get('.image-placement-stem');
      stem.setAttribute('x1', 0);
      stem.setAttribute('y1', -h / 2);
      stem.setAttribute('x2', 0);
      stem.setAttribute('y2', -h / 2 - 22 * px);
      const knob = get('.image-placement-rotate');
      knob.setAttribute('cx', 0);
      knob.setAttribute('cy', -h / 2 - 22 * px);
      knob.setAttribute('r', 5.5 * px);
      knob.style.strokeWidth = 1.5 * px;
      drawDims(px);
      for (const [key, value] of Object.entries({ w, h, rotation: place.rotation })) {
        if (key !== typing) fields[key].value = round(value);
      }
      dimList.querySelectorAll('input[data-dim]').forEach(input => {
        if (`dim${input.dataset.dim}` !== typing) input.value = round(dims[input.dataset.dim].value);
      });
    }

    // Pointer position in the part's millimetres (y up).
    function partPoint(event) {
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse());
      return [point.x, -point.y];
    }
    // The part line under the pointer, within a few pixels.
    function lineAt(event) {
      const [x, y] = partPoint(event);
      const reach = 7 * view.w / (svg.getBoundingClientRect().width || 600);
      let best = null;
      let bestDistance = reach;
      for (const segment of segments) {
        const length = Math.hypot(segment.b[0] - segment.a[0], segment.b[1] - segment.a[1]);
        const along = Math.max(0, Math.min(length, dot(segment.dir, [x - segment.a[0], y - segment.a[1]])));
        const distance = Math.hypot(x - segment.a[0] - segment.dir[0] * along, y - segment.a[1] - segment.dir[1] * along);
        if (distance < bestDistance) { best = segment; bestDistance = distance; }
      }
      return best;
    }

    let drag = null;
    const onDown = event => {
      if (event.target.closest?.('.image-placement-dim-label')) return;
      event.preventDefault();
      try { svg.setPointerCapture(event.pointerId); } catch { /* not a live pointer */ }
      const onPicture = event.button === 0 && event.target.closest?.('.image-placement-item');
      const handle = event.target.dataset?.handle;
      drag = onPicture
        ? { kind: handle === 'rotate' ? 'rotate' : handle !== undefined ? 'resize' : 'move', start: partPoint(event), from: { ...place }, ratio: place.h / place.w }
        : { kind: 'pan', client: [event.clientX, event.clientY], view: { ...view }, moved: false, line: event.button === 0 ? lineAt(event) : null };
      svg.classList.add(drag.kind === 'pan' ? 'is-panning' : 'is-dragging');
    };
    const onMove = event => {
      if (!drag) {
        const line = event.target.closest?.('.image-placement-item') ? null : lineAt(event);
        if (line !== hover) {
          hover = line;
          svg.classList.toggle('is-over-line', !!line);
          draw();
        }
        return;
      }
      if (drag.kind === 'pan') {
        const scale = view.w / (svg.getBoundingClientRect().width || 600);
        const moveX = event.clientX - drag.client[0];
        const moveY = event.clientY - drag.client[1];
        if (Math.hypot(moveX, moveY) > 3) drag.moved = true;
        if (!drag.moved) return;
        view = { ...drag.view, x: drag.view.x - moveX * scale, y: drag.view.y - moveY * scale };
        draw();
        return;
      }
      const [x, y] = partPoint(event);
      const qx = x - (centre[0] + place.dx);
      const qy = y - (centre[1] + place.dy);
      if (drag.kind === 'resize') {
        // Pointer in the picture's own (turned) frame; the centre stays put.
        const cos = Math.cos(place.rotation * RAD);
        const sin = Math.sin(place.rotation * RAD);
        const lx = Math.abs(cos * qx + sin * qy) * 2;
        const ly = Math.abs(-sin * qx + cos * qy) * 2;
        if (fields.keepRatio.checked) {
          place.w = Math.max(1, lx, ly / drag.ratio);
          place.h = place.w * drag.ratio;
        } else {
          place.w = Math.max(1, lx);
          place.h = Math.max(1, ly);
        }
      } else if (drag.kind === 'rotate') {
        // Whole degrees; Shift snaps to 15°.
        const snap = event.shiftKey ? 15 : 1;
        place.rotation = turnOf(Math.round((Math.atan2(qy, qx) / RAD - 90) / snap) * snap);
      } else {
        place.dx = drag.from.dx + x - drag.start[0];
        place.dy = drag.from.dy + y - drag.start[1];
      }
      // Dragging changes the dimensions' values, not the other way round.
      remeasure();
      draw();
    };
    const onUp = () => {
      // A click (no drag) on a part line dimensions the picture to it.
      if (drag?.kind === 'pan' && !drag.moved && drag.line) {
        addDim(drag.line);
        draw();
        dimList.querySelector(`input[data-dim="${dims.indexOf(dims.find(dim => dim.segment === drag.line))}"]`)?.focus();
      }
      drag = null;
      svg.classList.remove('is-dragging', 'is-panning');
    };
    const onLeave = () => {
      if (hover && !drag) { hover = null; svg.classList.remove('is-over-line'); draw(); }
    };
    const onWheel = event => {
      event.preventDefault();
      const [x, y] = partPoint(event);
      zoom(event.deltaY < 0 ? 1 / 1.15 : 1.15, [x, -y]);
    };
    // Typed sizes and turns keep the dimensions; the picture moves to fit.
    const keepingDims = change => { change(); solve(); };
    const onInput = event => {
      const key = event.target.dataset.field;
      if (event.target.dataset.dim !== undefined) {
        const value = Number(event.target.value);
        if (event.target.value === '' || !Number.isFinite(value)) return;
        dims[event.target.dataset.dim].value = value;
        solve();
        draw(`dim${event.target.dataset.dim}`);
        return;
      }
      if (key === 'keepRatio') {
        // Back to the picture's own proportion.
        if (event.target.checked) keepingDims(() => { place.h = place.w * natural; });
        draw();
        return;
      }
      const value = Number(event.target.value);
      if (!key || event.target.value === '' || !Number.isFinite(value)) return;
      if ((key === 'w' || key === 'h') && value < 1) return;
      if (key === 'rotation') keepingDims(() => { place.rotation = turnOf(value); });
      else {
        keepingDims(() => {
          const other = key === 'w' ? 'h' : 'w';
          if (fields.keepRatio.checked) place[other] = place[other] / place[key] * value;
          place[key] = value;
        });
      }
      draw(key);
    };

    return new Promise(resolve => {
      const result = () => validPlacement({ ...place, dims: dims.map(({ segment }) => ({ ring: segment.ring, seg: segment.seg })) });
      const listeners = [
        [svg, 'pointerdown', event => onDown(event)],
        [svg, 'pointermove', event => onMove(event)],
        [svg, 'pointerup', () => onUp()],
        [svg, 'pointerleave', () => onLeave()],
        [svg, 'wheel', event => onWheel(event), { passive: false }],
        [overlay, 'input', event => onInput(event)],
        [overlay, 'click', event => onClick(event)],
        [overlay, 'keydown', event => onKey(event)],
      ];
      const finish = value => {
        overlay.classList.remove('open');
        listeners.forEach(([target, type, listener]) => target.removeEventListener(type, listener));
        resolve(value);
      };
      const onClick = event => {
        const target = event.target.closest('[data-action]');
        const action = target?.dataset.action;
        if (action === 'cancel') finish(null);
        else if (action === 'accept') finish(result());
        else if (action === 'turnLeft' || action === 'turnRight') {
          keepingDims(() => { place.rotation = turnOf(place.rotation + (action === 'turnLeft' ? 90 : -90)); });
          draw();
        } else if (action === 'fit') {
          Object.assign(place, fitted());
          fields.keepRatio.checked = true;
          remeasure();
          draw();
        } else if (action === 'removeDim') {
          dims.splice(Number(target.dataset.dim), 1);
          renderDimList();
          draw();
        } else if (action === 'editDim') {
          dimList.querySelector(`input[data-dim="${target.dataset.dim}"]`)?.select();
        } else if (action === 'zoomIn') zoom(1 / 1.4);
        else if (action === 'zoomOut') zoom(1.4);
        else if (action === 'zoomFit') { fitView(); draw(); }
      };
      const onKey = event => {
        if (event.key === 'Escape') finish(null);
        else if (event.key === 'Enter' && event.target.tagName === 'INPUT') finish(result());
      };
      listeners.forEach(([target, type, listener, options]) => target.addEventListener(type, listener, options));
      overlay.classList.add('open');
      fitView();
      draw();
      get('[data-action="accept"]').focus();
    });
  }

  globalScope.NestImagePlacement = { open };
})(window);
