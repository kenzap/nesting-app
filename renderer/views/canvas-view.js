'use strict';

(function defineCanvasView(globalScope) {
  function createCanvasView({
    state,
    dom,
    getCurrentNestingSettings,
    setNestStatsTone,
    syncViewportEmptyState,
  }) {
    const { resolveMeasurementSystem, formatDimensions, formatLength } = globalScope.NestUnits;
    const FIT_INSET_X = 40;
    const FIT_INSET_Y = 28;
    const SVG_PREVIEW_MARGIN_X = 80;
    const SVG_PREVIEW_MARGIN_Y = 44;
    const MIN_ZOOM = 0.2;
    // Zoom is relative to "fit", so a fixed cap gave far less detail on large
    // sheets. The cap is at least 400% and always high enough to reach
    // MAX_PX_PER_MM screen pixels per millimetre (~0.1 mm per pixel).
    const MIN_MAX_ZOOM = 4;
    const MAX_PX_PER_MM = 12;
    const ZOOM_CAP = 200;
    // Multiplicative steps so the larger range stays a few clicks away.
    const ZOOM_FACTOR = 1.25;
    let fitPxPerUnit = 1;
    let displayedExactSvg = null;

    function isLightTheme() {
      return typeof document !== 'undefined'
        && document.documentElement.getAttribute('data-theme') === 'light';
    }

    // Maps each placed item_id to its source file's color. Colors belong to
    // the file (see utils/part-colors.js), so a file looks the same on every
    // sheet and matches its tile in the Parts sidebar. Returns null when the
    // Appearance → "Color parts by source" toggle is off so callers fall back
    // to the theme default (single color for all parts). Items whose file is
    // no longer in the job also get the default.
    function buildItemColorMap() {
      const settings = getCurrentNestingSettings();
      if (settings?.colorPartsBySource === false) return null;
      const items = globalScope.layoutEditorApi?.exportItemsForStrip?.(state.nestResult?.strips?.[state.activeStripIndex || 0])
        || state.lastPlacementExportItems;
      if (!items || typeof items !== 'object') return null;

      const { assignFileColors, colorForFile, fileForItem } = globalScope.NestPartColors;
      assignFileColors(state.files);
      const theme = isLightTheme() ? 'light' : 'dark';
      const itemColor = new Map();
      Object.keys(items).forEach(key => {
        const id = Number(key);
        if (!Number.isFinite(id)) return;
        const color = colorForFile(fileForItem(state.files, items[key]), theme);
        if (color) itemColor.set(id, color);
      });
      return itemColor.size ? itemColor : null;
    }

    // Sparrow nests outer contours only, so its SVG part definitions have no
    // holes or internal cutouts. The source holes kept for export are in the
    // same coordinates as the outline Sparrow received, so add them as extra
    // even-odd subpaths (the layout editor draws parts the same way). A part
    // is only touched when its stored outline matches the SVG path's bounds,
    // so stale metadata can never draw holes in the wrong place.
    function addPartHoles(svg) {
      const items = state.lastPlacementExportItems;
      if (!items || typeof items !== 'object') return svg;
      const bounds = values => {
        const xs = [], ys = [];
        for (let i = 0; i + 1 < values.length; i += 2) { xs.push(values[i]); ys.push(values[i + 1]); }
        return xs.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : null;
      };
      return svg.replace(/<g id="item_(\d+)">(\s*)<path([^>]*?)\bd="([^"]*)"([^>]*)\/>/g, (match, id, gap, before, d, after) => {
        const item = items[id];
        const holes = (item?.material_holes || item?.holes || []).filter(hole => Array.isArray(hole) && hole.length >= 3);
        const details = globalScope.NestCutoutPackages.detailRings(null, item);
        const real = item?.part_polygon;
        if ((!holes.length && !details.length && !real) || !Array.isArray(item?.polygon)) return match;
        const pathBox = bounds((d.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || []).map(Number));
        const outlineBox = bounds(item.polygon.flat().map(Number));
        if (!pathBox || !outlineBox || pathBox.some((value, i) => !(Math.abs(value - outlineBox[i]) < 1e-3))) return match;
        const interiorRings = item.cutout_children?.length
          ? globalScope.NestCutoutPackages.rings(null, item).slice(1) : holes;
        const holePath = interiorRings.map(hole => `M${hole.map(([x, y]) => `${x},${y}`).join(' L')} z`).join(' ');
        const withoutRule = attrs => attrs.replace(/\s*fill-rule="[^"]*"/, '');
        const lineAttrs = attrs => withoutRule(attrs).replace(/\s*fill="[^"]*"/g, '');
        const detailPath = details.length
          ? `<path${lineAttrs(before)} d="${globalScope.NestCutoutPackages.path(details)}"${lineAttrs(after)} fill="none" data-part-details="true"/>` : '';
        // The part itself, not the wider outline it was nested with.
        const outer = real ? globalScope.NestCutoutPackages.path([real]) : d;
        return `<g id="item_${id}">${gap}<path${withoutRule(before)} d="${outer} ${holePath}" fill-rule="evenodd"${withoutRule(after)}/>${detailPath}`;
      });
    }

    function previewThemeColors() {
      if (isLightTheme()) {
        // Light-theme palette follows the "paper on desk" convention used by
        // Fusion 360, Illustrator, and Rhino: the sheet is pure white, sitting
        // above the light-gray .canvas-viewport workspace. Parts use a tinted
        // blue-200 fill so they read as clean shapes against the white sheet
        // (ΔL* ~13, well within the 5–35 clear-separation band). The accent
        // stroke matches the app --accent token exactly. No glow filter in
        // light theme — the Gaussian blur softens edges on a light background
        // instead of adding depth.
        return {
          background: '#ffffff',
          gridStroke: '#e2e4ec',
          sheetStroke: '#bcc2d0',
          partFill: '#bfdbfe',
          partStroke: '#3b7de8',
          partFillOpacity: '1',
          partFilter: '',
          dashStroke: '#bcc2d0',
          dashOpacity: '0.55',
          metaText: '#4a5070',
        };
      }

      return {
        background: '#0d0f18',
        gridStroke: '#1b1f2b',
        sheetStroke: '#2e3550',
        partFill: '#1a2744',
        partStroke: '#4f8ef7',
        partFillOpacity: '1',
        partFilter: ' filter="url(#partGlow)"',
        dashStroke: '#3a5080',
        dashOpacity: '0.35',
        metaText: '#3a4566',
      };
    }

    // Convenience accessor — only one sheet config is supported at a time,
    // so always pull from index 0 rather than scattering that assumption everywhere.
    function currentSheetConfig() {
      return state.sheets[0] || {};
    }

    function measurementSystem() {
      return resolveMeasurementSystem(getCurrentNestingSettings()?.measurementSystem);
    }

    function stripSheetConfig(strip, fallbackSheet = currentSheetConfig()) {
      const runMode = String(strip?.sheet_width_mode || '').trim();
      const fallbackMode = String(fallbackSheet?.widthMode || 'fixed');
      const runWidth = Number(strip?.sheet_width);
      const fallbackWidth = Number(fallbackSheet?.width);
      const runHeight = Number(strip?.strip_height);
      const fallbackHeight = Number(fallbackSheet?.height);
      const runMargin = Number(strip?.sheet_margin);
      const currentMargin = Number(getCurrentNestingSettings()?.sheetMargin);

      return {
        widthMode: runMode || fallbackMode,
        width: Number.isFinite(runWidth) && runWidth > 0 ? runWidth : fallbackWidth,
        height: Number.isFinite(runHeight) && runHeight > 0 ? runHeight : fallbackHeight,
        margin: Math.max(0, Number.isFinite(runMargin) ? runMargin : (currentMargin || 0)),
      };
    }

    // Sparrow reports the usable strip width. Auto-sized sheets need the left
    // and right sheet margins added back; fixed sheets use their configured
    // outer width.
    function displayStripWidth(strip, sheet = currentSheetConfig()) {
      const config = stripSheetConfig(strip, sheet);
      if (config.widthMode === 'fixed') {
        const configuredWidth = Number(config.width);
        if (Number.isFinite(configuredWidth) && configuredWidth > 0) return configuredWidth;
      }
      const stripWidth = Number(strip?.strip_width) || 0;
      return stripWidth > 0 ? stripWidth + (config.margin * 2) : 0;
    }

    // Re-derive utilisation against the visible outer sheet whenever fixed
    // dimensions or sheet margins make it larger than Sparrow's usable area.
    function displayStripDensity(strip, sheet = currentSheetConfig()) {
      if (strip?.density == null) return null; // unknown, not 0%
      const rawDensity = Number(strip?.density);
      if (!Number.isFinite(rawDensity)) return null;

      const config = stripSheetConfig(strip, sheet);
      const rawWidth = Number(strip?.strip_width);
      const outerHeight = Number(config.height);
      const rawHeight = outerHeight - (config.margin * 2);
      const targetWidth = displayStripWidth(strip, sheet);

      if (!Number.isFinite(rawWidth) || rawWidth <= 0 || !Number.isFinite(rawHeight) || rawHeight <= 0 ||
          !Number.isFinite(outerHeight) || outerHeight <= 0) {
        return rawDensity;
      }
      if (config.widthMode !== 'fixed' && config.margin === 0) return rawDensity;

      const usedArea = rawDensity * rawWidth * rawHeight;
      const outerArea = targetWidth * outerHeight;
      if (!Number.isFinite(outerArea) || outerArea <= 0) return rawDensity;
      return usedArea / outerArea;
    }

    // Share of all sheets' area the parts take up, or null while unknown.
    function materialUse() {
      let used = 0;
      let total = 0;
      for (const strip of state.nestResult?.strips || []) {
        const area = displayStripWidth(strip) * Number(stripSheetConfig(strip).height);
        const density = displayStripDensity(strip);
        if (!(area > 0) || !Number.isFinite(density)) return null;
        used += density * area;
        total += area;
      }
      return total > 0 ? used / total : null;
    }

    // The Sparrow solver encodes sheet container frames as a strict 4-point path string.
    // This parser lets us read those coordinates back so we can rewrite the frame dimensions.
    function parseRectPathData(pathData) {
      const match = /^M([-\d.]+),([-\d.]+) L([-\d.]+),([-\d.]+) L([-\d.]+),([-\d.]+) L([-\d.]+),([-\d.]+) z$/i.exec((pathData || '').trim());
      if (!match) return null;
      return {
        x0: Number(match[1]),
        y0: Number(match[2]),
        x1: Number(match[3]),
        y1: Number(match[4]),
        x2: Number(match[5]),
        y2: Number(match[6]),
        x3: Number(match[7]),
        y3: Number(match[8]),
      };
    }

    // Inverse of parseRectPathData — builds the 4-point closed path string
    // from an origin and dimensions, ready to write back into the SVG DOM.
    function formatRectPathData(x, y, width, height) {
      return `M${x},${y} L${x + width},${y} L${x + width},${y + height} L${x},${y + height} z`;
    }

    function parseSolverPolygonPoints(pathData) {
      const points = [];
      const coordinatePair = /[ML]\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)[,\s]+([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/gi;
      let match;
      while ((match = coordinatePair.exec(pathData || ''))) {
        const x = Number(match[1]);
        const y = Number(match[2]);
        if (Number.isFinite(x) && Number.isFinite(y)) points.push({ x, y });
      }
      return points;
    }

    function parseSolverPlacementTransform(value) {
      const transform = String(value || '');
      const translate = transform.match(/translate\(\s*([-\d.eE+]+)[,\s]+([-\d.eE+]+)\s*\)/i);
      const rotate = transform.match(/rotate\(\s*([-\d.eE+]+)/i);
      const angle = (Number(rotate?.[1]) || 0) * Math.PI / 180;
      return {
        tx: Number(translate?.[1]) || 0,
        ty: Number(translate?.[2]) || 0,
        cos: Math.cos(angle),
        sin: Math.sin(angle),
      };
    }

    function placedItemBounds(root) {
      const pointsByItemId = new Map();
      root.querySelectorAll('g[id^="item_"]').forEach(itemGroup => {
        const points = [];
        itemGroup.querySelectorAll('path[d]').forEach(path => {
          points.push(...parseSolverPolygonPoints(path.getAttribute('d')));
        });
        if (points.length) pointsByItemId.set(itemGroup.id, points);
      });

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let pointCount = 0;
      root.querySelectorAll('#items use').forEach(use => {
        const href = use.getAttribute('href')
          || use.getAttribute('xlink:href')
          || use.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href')
          || '';
        const points = pointsByItemId.get(String(href).replace(/^#/, ''));
        if (!points?.length) return;

        const transform = parseSolverPlacementTransform(use.getAttribute('transform'));
        points.forEach(point => {
          const x = point.x * transform.cos - point.y * transform.sin + transform.tx;
          const y = point.x * transform.sin + point.y * transform.cos + transform.ty;
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
          pointCount += 1;
        });
      });

      return pointCount ? { minX, minY, maxX, maxY } : null;
    }

    function ensureTranslatedChildWrapper(group, childSelector, tx, ty, markerName) {
      if (!group || (!tx && !ty)) return false;

      let wrapper = Array.from(group.children)
        .find(node => node.getAttribute?.(markerName) === '1');
      if (!wrapper) {
        const children = Array.from(group.children)
          .filter(node => node.matches?.(childSelector));
        if (!children.length) return false;
        wrapper = group.ownerDocument.createElementNS(rootSvgNamespace(group), 'g');
        wrapper.setAttribute(markerName, '1');
        wrapper.setAttribute('transform', `translate(${Number(tx.toFixed(6))} ${Number(ty.toFixed(6))})`);
        group.insertBefore(wrapper, children[0]);
        children.forEach(node => wrapper.appendChild(node));
      } else {
        wrapper.setAttribute('transform', `translate(${Number(tx.toFixed(6))} ${Number(ty.toFixed(6))})`);
      }
      return true;
    }

    function rootSvgNamespace(node) {
      return node?.ownerSVGElement?.namespaceURI || node?.namespaceURI || 'http://www.w3.org/2000/svg';
    }

    // Per-sheet SVGs contain only Sparrow's usable nesting area. Rebuild the
    // visible outer sheet and restore the margin removed by --strip-margin.
    function adjustSvgForSheet(svg, strip) {
      if (!svg) return svg;

      const parser = new DOMParser();
      // Sparrow's generated markup is browser-renderable but some multi-strip
      // files are rejected by Chromium's strict XML parser. Parse it through
      // the browser's SVG-aware HTML path so frame normalization is not skipped.
      const doc = parser.parseFromString(svg, 'text/html');
      const root = doc.querySelector('svg');
      if (!root) return svg;

      const viewBoxParts = (root.getAttribute('viewBox') || '').trim().split(/\s+/).map(Number);
      const vb = {
        x: viewBoxParts[0] || 0,
        y: viewBoxParts[1] || 0,
        w: viewBoxParts[2] || 0,
        h: viewBoxParts[3] || 0,
      };
      if (!Number.isFinite(vb.w) || vb.w <= 0) return svg;

      const config = stripSheetConfig(strip);
      const configuredHeight = Number(config.height);
      const configuredWidth = Number(config.width);
      const sheetMargin = config.margin;
      const firstFramePath = root.querySelector('g[id^="container_"] path');
      const firstFrameRect = parseRectPathData(firstFramePath?.getAttribute('d'));
      const rawFrameWidth = firstFrameRect ? firstFrameRect.x1 - firstFrameRect.x0 : Number(strip?.strip_width);
      const rawFrameHeight = firstFrameRect ? firstFrameRect.y2 - firstFrameRect.y1 : vb.h;
      // Preview mirrors the DXF export's shift rule: with a non-zero sheet
      // margin, Sparrow usually returns placements relative to the usable-only
      // frame, and both the export and this preview add the margin back so the
      // parts render inside a visible border.
      //
      // During finalization Sparrow can hand back a usable-area frame while
      // its parts have already been translated into outer-sheet coordinates.
      // Applying our own margin shift on top moves the whole layout toward the
      // top-right for one visible frame. Raw <use> translations cannot detect
      // this reliably because item-local origins can sit far outside an
      // outline. Instead, measure the transformed outlines: pre-shifted parts
      // extend beyond the still-usable frame by approximately one margin.
      const isFixedSheet = config.widthMode === 'fixed'
        && Number.isFinite(configuredWidth) && configuredWidth > 0;
      let shouldShiftForMargin = sheetMargin > 0;
      if (shouldShiftForMargin) {
        const itemBounds = placedItemBounds(root);
        const frameMinX = firstFrameRect?.x0 || 0;
        const frameMinY = firstFrameRect?.y0 || 0;
        const frameMaxX = frameMinX + rawFrameWidth;
        const frameMaxY = frameMinY + rawFrameHeight;
        const overflowTolerance = 0.5;
        const startsInsideOuterMargin = itemBounds
          && itemBounds.minX >= frameMinX + sheetMargin - overflowTolerance
          && itemBounds.minY >= frameMinY + sheetMargin - overflowTolerance;
        const exceedsUsableFrame = itemBounds
          && (itemBounds.maxX > frameMaxX + overflowTolerance
            || itemBounds.maxY > frameMaxY + overflowTolerance);
        if (startsInsideOuterMargin && exceedsUsableFrame) {
          shouldShiftForMargin = false;
        }
      }
      const targetWidth = isFixedSheet
        ? configuredWidth
        : rawFrameWidth + (sheetMargin * 2);
      const targetHeight = Number.isFinite(configuredHeight) && configuredHeight > 0
        ? configuredHeight
        : rawFrameHeight;
      if (!Number.isFinite(targetWidth) || targetWidth <= 0 || !Number.isFinite(targetHeight) || targetHeight <= 0) {
        return svg;
      }
      const previewMinX = -SVG_PREVIEW_MARGIN_X;
      const previewMinY = -SVG_PREVIEW_MARGIN_Y;
      const previewWidth = targetWidth + (SVG_PREVIEW_MARGIN_X * 2);
      const previewHeight = targetHeight + (SVG_PREVIEW_MARGIN_Y * 2);

      root.setAttribute('viewBox', `${previewMinX} ${previewMinY} ${previewWidth} ${previewHeight}`);
      root.setAttribute('width', `${previewWidth}`);
      root.setAttribute('height', `${previewHeight}`);
      root.setAttribute('data-sheet-width', `${targetWidth}`);
      root.setAttribute('data-sheet-height', `${targetHeight}`);

      const frameOriginX = 0;
      const frameOriginY = 0;
      const frameGroups = Array.from(root.querySelectorAll('g[id^="container_"]'));
      let normalizedAnyFrame = false;
      frameGroups.forEach(group => {
        const framePath = group.querySelector('path');
        if (!framePath) return;
        const rect = parseRectPathData(framePath.getAttribute('d'));
        if (!rect) return;
        const width = rect.x1 - rect.x0;
        const height = rect.y2 - rect.y1;
        if (!Number.isFinite(width) || !Number.isFinite(height)) return;
        const nextFrameHeight = targetHeight;
        const nextFrameY = frameOriginY;
        framePath.setAttribute('d', formatRectPathData(frameOriginX, nextFrameY, targetWidth, targetHeight));
        normalizedAnyFrame = true;

        const title = group.querySelector('title');
        if (title) {
          title.textContent = title.textContent.replace(
            /bbox:\s*\[x_min:\s*[-\d.]+,\s*y_min:\s*[-\d.]+,\s*x_max:\s*[-\d.]+,\s*y_max:\s*[-\d.]+\]/i,
            `bbox: [x_min: ${frameOriginX.toFixed(3)}, y_min: ${nextFrameY.toFixed(3)}, x_max: ${(frameOriginX + targetWidth).toFixed(3)}, y_max: ${(nextFrameY + nextFrameHeight).toFixed(3)}]`
          );
        }
      });

      const dashedOutline = root.querySelector('#highlight_cd_shapes > path:last-of-type');
      if (dashedOutline) {
        const rect = parseRectPathData(dashedOutline.getAttribute('d'));
        if (rect) {
          const width = rect.x1 - rect.x0;
          const height = rect.y2 - rect.y1;
          if (Number.isFinite(width) && Number.isFinite(height) && normalizedAnyFrame) {
            dashedOutline.setAttribute('d', formatRectPathData(0, frameOriginY, targetWidth, targetHeight));
          }
        }
      }

      if (shouldShiftForMargin) {
        ensureTranslatedChildWrapper(root.querySelector('#items'), 'use', sheetMargin, sheetMargin, 'data-preview-sheet-margin');
        ensureTranslatedChildWrapper(root.querySelector('#highlight_cd_shapes'), 'use', sheetMargin, sheetMargin, 'data-preview-sheet-margin');
      }

      const serializer = new XMLSerializer();
      return serializer.serializeToString(root);
    }

    // Sparrow works in the same Y-up math convention as DXF (why the DXF export
    // path is correct without any Y-flip). When it renders layouts to SVG for
    // the live/final previews it dumps Y-up coordinates straight into the SVG
    // without a compensating transform — and SVG's default rendering is Y-down,
    // so every shape appears vertically flipped. That's what reads as "mirrored"
    // or "as if looking from behind" in the preview.
    //
    // We wrap all inner SVG markup in a <g> whose matrix reflects Y around the
    // viewBox horizontal midline. The matrix (1 0 0 -1 0 D) maps (x, y) →
    // (x, D - y); choosing D = 2*vbY + vbH lands the reflected content inside
    // the same viewBox.
    //
    // This is done as a pure string replacement (rather than DOMParser round-trip)
    // for two reasons: (1) so it survives whatever attribute-order or whitespace
    // changes downstream style regexes rely on, and (2) so it can't be defeated
    // by nested <defs>/namespace/namespace-URI edge cases in Chromium's parser.
    // The <!--pf--> HTML comment marker at the wrapper start makes the flip
    // idempotent — a second call on already-flipped output is a no-op.
    function flipSolverSvgVertically(svg) {
      if (!svg) return '';
      if (svg.includes('<!--pf-->')) return svg;

      const svgOpenMatch = svg.match(/<svg\b[^>]*>/i);
      if (!svgOpenMatch) return svg;

      const svgOpen = svgOpenMatch[0];
      const viewBoxMatch = svgOpen.match(/viewBox="([-\d.eE]+)\s+([-\d.eE]+)\s+([-\d.eE]+)\s+([-\d.eE]+)"/i);
      if (!viewBoxMatch) return svg;
      const vbY = Number(viewBoxMatch[2]);
      const vbH = Number(viewBoxMatch[4]);
      if (!Number.isFinite(vbY) || !Number.isFinite(vbH) || vbH <= 0) return svg;
      const flipTy = 2 * vbY + vbH;

      const svgOpenEnd = svgOpenMatch.index + svgOpen.length;
      const svgCloseIdx = svg.lastIndexOf('</svg>');
      if (svgCloseIdx < svgOpenEnd) return svg;

      const inner = svg.slice(svgOpenEnd, svgCloseIdx);
      const wrapper = `<!--pf--><g transform="matrix(1 0 0 -1 0 ${Number(flipTy.toFixed(6))})" data-preview-flip="1">${inner}</g>`;
      return svg.slice(0, svgOpenEnd) + wrapper + svg.slice(svgCloseIdx);
    }

    // Cheap stable signature for an SVG string used to detect "same content"
    // across polls. djb2 over ~32 byte-strided samples — enough collision
    // resistance for our usage (same-poll equality check, not security) and
    // O(1) regardless of SVG length.
    function quickSvgHash(text) {
      if (!text) return '0';
      const len = text.length;
      const step = Math.max(1, Math.floor(len / 32));
      let hash = 5381;
      for (let i = 0; i < len; i += step) {
        hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
      }
      return String(hash);
    }

    // Main SVG post-processor for the raw solver output.
    // Injects the preview grid, applies the active theme palette, strips solver
    // stat labels, and normalises the frame when the sheet is in fixed-width mode.
    function styleStripSVG(svg, strip = null) {
      const manualSvg = globalScope.layoutEditorApi?.svgForStrip(strip, {
        colors: previewThemeColors(), itemColors: buildItemColorMap(),
      });
      if (manualSvg) return manualSvg;
      if (!svg) return '';

      let styled = svg;
      // Solver debug overlays such as collision guides are useful for
      // diagnostics, but they clutter the end-user preview and can flash
      // prominently during live updates. Remove them from the in-app SVG only.
      styled = styled.replace(/<g\b[^>]*id="collision_lines"[^>]*>[\s\S]*?<\/g>/gi, '');
      // Sparrow tags every placed part with a <title> of engine debug text
      // ("item, id: 0, transf: …"). Browsers show it as a native tooltip, which
      // would double up with the part-name tooltip and says nothing useful.
      styled = styled.replace(/<use\b([^>]*)>\s*<title>[\s\S]*?<\/title>\s*<\/use>/g, '<use$1/>');
      // Sparrow also draws each part's simplified collision shape as a dashed
      // outline on top of the part (#highlight_cd_shapes). Over real contours
      // it reads as dashed part edges, and the layout editor and exports never
      // show it. Drop the per-part copies; the group's strip frame path stays.
      styled = styled.replace(/<use\b[^>]*\bhref="#cd_shape_\d+"[^>]*\/>/g, '');
      if (strip) {
        styled = adjustSvgForSheet(styled, strip);
      }
      const viewBoxMatch = styled.match(/viewBox="([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)"/i);
      const vb = viewBoxMatch
        ? { x: Number(viewBoxMatch[1]), y: Number(viewBoxMatch[2]), w: Number(viewBoxMatch[3]), h: Number(viewBoxMatch[4]) }
        : { x: 0, y: 0, w: 3000, h: 1250 };
      const colors = previewThemeColors();

      const bgMarkup = `
<defs>
<pattern id="nestGrid" width="40" height="40" patternUnits="userSpaceOnUse">
<path d="M40 0 L0 0 0 40" fill="none" stroke="${colors.gridStroke}" stroke-width="0.8"/>
</pattern>
<filter id="partGlow" x="-4%" y="-4%" width="108%" height="108%">
<feGaussianBlur stdDeviation="${vb.w * 0.0015}" result="blur"/>
<feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
</filter>
</defs>`;

      styled = styled.replace(/<svg([^>]*)>/i, `<svg$1>\n${bgMarkup}`);
      styled = styled.replace(
        /fill="#D3D3D3"\s+stroke="black"\s+stroke-width="([\d.]+)"/gi,
        (_, sw) => `fill="url(#nestGrid)" stroke="${colors.sheetStroke}" stroke-width="${sw}"`
      );
      styled = styled.replace(
        /fill="#7A7A7A"\s+fill-opacity="0\.5"\s+fill-rule="nonzero"\s+stroke="black"\s+stroke-width="([\d.]+)"/gi,
        // Same outline as the layout editor: 1 screen pixel at every zoom level
        // (Sparrow's width is in millimetres and grew or shrank with zoom).
        () => `fill="${colors.partFill}" fill-opacity="${colors.partFillOpacity}" fill-rule="nonzero" stroke="${colors.partStroke}" stroke-width="1" vector-effect="non-scaling-stroke"${colors.partFilter}`
      );
      styled = styled.replace(
        /fill="none"\s+stroke="black"\s+stroke-dasharray="([^"]+)"\s+stroke-linecap="([^"]+)"\s+stroke-linejoin="([^"]+)"\s+stroke-opacity="0\.3"\s+stroke-width="([\d.]+)"/gi,
        (_, da, lc, lj, sw) => `fill="none" stroke="${colors.dashStroke}" stroke-dasharray="${da}" stroke-linecap="${lc}" stroke-linejoin="${lj}" stroke-opacity="${colors.dashOpacity}" stroke-width="${(sw * 0.6).toFixed(4)}"`
      );
      styled = styled.replace(/stroke="black"/gi, `stroke="${colors.sheetStroke}"`);
      styled = styled.replace(/<text[^>]*>[\s\S]*?h:[\s\S]*?<\/text>/gi, '');
      // Per-source coloring: each item_id maps to a source DXF; items sharing
      // a source share a color. This runs after the general color pass so any
      // item without a mapping falls back to the theme default set above.
      const itemColorMap = buildItemColorMap();
      if (itemColorMap && itemColorMap.size > 0) {
        styled = styled.replace(
          /<g id="item_(\d+)">\s*<path([^>]*)\/>/g,
          (match, idStr, attrs) => {
            const color = itemColorMap.get(Number(idStr));
            if (!color) return match;
            const newAttrs = attrs
              .replace(/fill="[^"]*"/, `fill="${color.fill}"`)
              .replace(/stroke="[^"]*"/, `stroke="${color.stroke}"`);
            return `<g id="item_${idStr}"><path${newAttrs}/>`;
          }
        );
      }
      styled = addPartHoles(styled);
      // Apply the vertical flip last so it is guaranteed to survive every
      // preceding regex pass and cannot be defeated by any DOM round-trip.
      styled = flipSolverSvgVertically(styled);
      return styled;
    }

    function sheetDimensionLabel(svg = null) {
      const sheet = currentSheetConfig();
      const strip = state.nestResult?.strips?.[state.activeStripIndex || 0] || null;
      const config = stripSheetConfig(strip, sheet);
      if (config.widthMode !== 'fixed' && config.widthMode !== 'max') return null;

      const renderedWidth = Number(svg?.getAttribute('data-sheet-width'));
      const renderedHeight = Number(svg?.getAttribute('data-sheet-height'));
      const sheetW = Number.isFinite(renderedWidth) && renderedWidth > 0
        ? renderedWidth
        : (strip ? displayStripWidth(strip, sheet) : Number(config.width));
      const sheetH = Number.isFinite(renderedHeight) && renderedHeight > 0
        ? renderedHeight
        : Number(config.height);
      if (!Number.isFinite(sheetW) || !Number.isFinite(sheetH) || sheetW <= 0 || sheetH <= 0) return null;
      return {
        text: formatDimensions(sheetH, sheetW, {
          system: measurementSystem(),
          metricPrecision: 0,
          imperialPrecision: 2,
        }),
        width: sheetW,
        height: sheetH,
      };
    }

    let sheetBadgeFrame = null;

    function hideSheetDimensionBadge() {
      if (sheetBadgeFrame !== null) {
        cancelAnimationFrame(sheetBadgeFrame);
        sheetBadgeFrame = null;
      }
      if (dom.sheetDimensionBadge) dom.sheetDimensionBadge.hidden = true;
    }

    // Positions a fixed-pixel HTML badge at the rendered sheet's top-right
    // corner. SVG coordinates are used only for anchoring, so fit-to-view and
    // zoom never change the badge's font size or padding.
    function syncSheetDimensionBadge() {
      sheetBadgeFrame = null;
      const badge = dom.sheetDimensionBadge;
      const svg = dom.svgContainer.querySelector('svg');
      const dimension = sheetDimensionLabel(svg);
      if (!badge || !svg || !dimension || dom.svgContainer.style.display === 'none') {
        hideSheetDimensionBadge();
        return;
      }

      const viewBox = (svg.getAttribute('viewBox') || '').trim().split(/\s+/).map(Number);
      const [viewX, viewY, viewWidth, viewHeight] = viewBox;
      const svgRect = svg.getBoundingClientRect();
      const areaRect = dom.canvasArea?.getBoundingClientRect();
      const viewportRect = dom.viewport?.getBoundingClientRect();
      if (![viewX, viewY, viewWidth, viewHeight].every(Number.isFinite)
          || viewWidth <= 0 || viewHeight <= 0 || !svgRect.width || !areaRect || !viewportRect) {
        hideSheetDimensionBadge();
        return;
      }

      badge.textContent = dimension.text;
      badge.hidden = false;
      badge.classList.remove('is-fallback');

      const sheetLeft = svgRect.left + (((0 - viewX) / viewWidth) * svgRect.width);
      const sheetRight = svgRect.left + (((dimension.width - viewX) / viewWidth) * svgRect.width);
      const sheetTop = svgRect.top + (((0 - viewY) / viewHeight) * svgRect.height);
      const badgeWidth = badge.offsetWidth;
      const badgeHeight = badge.offsetHeight;
      const renderedSheetWidth = Math.max(0, sheetRight - sheetLeft);
      const viewportLeft = viewportRect.left - areaRect.left;
      const viewportTop = viewportRect.top - areaRect.top;

      let left;
      let top;
      if (renderedSheetWidth < badgeWidth + 16) {
        badge.classList.add('is-fallback');
        left = viewportRect.right - areaRect.left - badgeWidth - 12;
        top = viewportTop + 10;
        left = Math.max(viewportLeft + 8, left);
      } else {
        left = sheetRight - areaRect.left - badgeWidth;
        top = sheetTop - areaRect.top - badgeHeight - 6;
        left = Math.max(viewportLeft + 8, Math.min(left, viewportRect.right - areaRect.left - badgeWidth - 8));
        top = Math.max(viewportTop + 8, top);
      }

      badge.style.left = `${Math.round(left)}px`;
      badge.style.top = `${Math.round(top)}px`;
    }

    function scheduleSheetDimensionBadgeSync() {
      if (sheetBadgeFrame !== null) return;
      sheetBadgeFrame = requestAnimationFrame(syncSheetDimensionBadge);
    }

    let arrowTimer;
    function revealSheetArrows() {
      if (!dom.canvasArea || !(state.nestResult?.strips?.length > 1)) return;
      dom.canvasArea.classList.add('sheet-arrows-visible');
      clearTimeout(arrowTimer);
      arrowTimer = setTimeout(() => dom.canvasArea.classList.remove('sheet-arrows-visible'), 1800);
    }

    function syncSheetArrows(index, count) {
      if (dom.previousSheet) dom.previousSheet.hidden = index <= 0 || count < 2;
      if (dom.nextSheet) dom.nextSheet.hidden = index >= count - 1;
    }

    function selectSheet(index) {
      if (!state.nestResult?.strips?.[index]) return;
      state.activeStripIndex = index;
      renderTabs();
      dom.canvasTabs.querySelectorAll('.canvas-tab')[index]?.scrollIntoView({
        behavior: 'smooth', inline: 'center', block: 'nearest',
      });
      showNestResult(index);
      // Measurements belong to the previous sheet's coordinate system.
      globalScope.measureToolApi?.resetMeasurement?.();
      revealSheetArrows();
    }

    // Reconciles the sheet tab row with the current solver result.
    //
    // Key invariant: we DO NOT recreate tab buttons unless the strip count
    // actually changed. In barrier mode the poll handler may fire several
    // times per second with the same `strip_count`, and a naive
    // `innerHTML = ''` + rebuild would (a) destroy in-flight clicks, and
    // (b) snap the scroll position back to the active tab on every poll —
    // making manual navigation between sheets impossible.
    function renderTabs() {
      const t = globalScope.NestI18n.t;
      if (!state.nestResult?.strips?.length) {
        dom.canvasTabs.innerHTML = '';
        syncSheetArrows(0, 0);
        return;
      }

      const stripCount = state.nestResult.strips.length;
      const activeIndex = Math.min(state.activeStripIndex || 0, Math.max(0, stripCount - 1));
      state.activeStripIndex = activeIndex;
      syncSheetArrows(activeIndex, stripCount);

      // Walk the existing buttons in-place. Add missing tail buttons, remove
      // extras if compress collapsed sheets, update the active class. The
      // smooth scroll only fires on the very first render or when the strip
      // count grew — never on a same-count re-poll.
      const existing = Array.from(dom.canvasTabs.querySelectorAll('.canvas-tab'));
      const initialCount = existing.length;
      if (initialCount < 2 && stripCount > 1) revealSheetArrows();

      for (let i = initialCount; i < stripCount; i++) {
        const btn = document.createElement('button');
        btn.className = 'canvas-tab';
        btn.textContent = t('canvas.sheetNumber', { number: i + 1 });
        btn.addEventListener('click', () => selectSheet(i));
        dom.canvasTabs.appendChild(btn);
        existing.push(btn);
      }
      while (existing.length > stripCount) {
        const btn = existing.pop();
        btn.remove();
      }

      existing.forEach((btn, i) => {
        btn.classList.toggle('active', i === activeIndex);
      });

      const countGrew = stripCount > initialCount;
      if (countGrew) {
        requestAnimationFrame(() => {
          existing[activeIndex]?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        });
      }
      globalScope.sheetStripApi?.sync(); // draws the previews in the buttons
    }

    // withPosition: false leaves out "Sheet 3 of 4", which the sheet strip shows.
    function stripPlacementLabel(strip, sheetIndex, { withPosition = true } = {}) {
      const t = globalScope.NestI18n.t;
      const sheetLabel = [
        withPosition ? t('canvas.sheetOf', { number: sheetIndex + 1, total: state.nestResult.strips.length }) : '',
        // A sheet on hand from a DXF is named, to find the right piece.
        strip.stock_kind === 'dxf' ? strip.stock_name : '',
      ].filter(Boolean).join(' · ');
      if (strip.is_retained_preview) return [t('canvas.lastCompleteLayout'), sheetLabel].filter(Boolean).join(' · ');
      if (strip.preview_stage === 'single_sheet_probe') return t('canvas.testingSingleSheet');
      if (strip.preview_stage === 'sheet_count_probe') {
        return t('canvas.testingSheetCount', { count: strip.preview_target_sheet_count });
      }
      return sheetLabel;
    }

    // Background measurements must not replace the SVG or cancel a live drag.
    function refreshStats() {
      const sheetIndex = state.activeStripIndex;
      const strip = state.nestResult?.strips?.[sheetIndex];
      if (!strip?.svg) return;
      const t = globalScope.NestI18n.t;
      const sheet = currentSheetConfig();
      const placed = Number(strip.item_count) || 0;
      const densityValue = displayStripDensity(strip, sheet);
      const density = Number.isFinite(densityValue) ? `${globalScope.NestUnits.localNumber((densityValue * 100).toFixed(1))}%` : null;
      const isPreview = !!(strip.is_preview || state.nestResult.is_preview);
      setNestStatsTone('');
      const partsText = placed > 0 || strip.manual_edits !== undefined ? t('canvas.partsPlaced', { count: placed }) : '';
      const utilText = density ? t('canvas.utilization', { value: density }) : '';
      dom.nestStats.textContent = [isPreview ? t('canvas.preview') : '',
        stripPlacementLabel(strip, sheetIndex, { withPosition: false }), partsText, isPreview ? utilText : ''].filter(Boolean).join(' · ');
      dom.nestStats.title = dom.nestStats.textContent;
      const { width, height } = sheetInfo(sheetIndex);
      const rows = [
        ...(density ? [[t('export.utilization'), density]] : []),
        // Height first, like the size next to the sheet.
        [t('export.sheetSizeLabel'), formatDimensions(height, width, { system: measurementSystem(), metricPrecision: 0, imperialPrecision: 2 })],
        [t('export.totalParts'), String(state.nestResult.strips.reduce((sum, { item_count }) => sum + (Number(item_count) || 0), 0))],
      ];
      // Parts can only share an edge when they may touch. With part spacing
      // the total is always a meaningless 0, so leave it out.
      if (!isPreview && !(Number(state.nestRunPartSpacing) > 0)) {
        const sharedLength = state.nestResult.total_shared_edge_length_mm;
        rows.push([t('canvas.sharedEdgesTotal'), state.nestResult.sharedEdgesPending ? '…'
          : Number.isFinite(sharedLength) && sharedLength >= 0 ? formatLength(sharedLength, { system: measurementSystem() })
            : t('canvas.sharedEdgesUnavailable')]);
      }
      globalScope.statusInfoApi?.show(stripPlacementLabel(strip, sheetIndex), rows,
        density && !isPreview ? { value: densityValue, text: utilText } : null);
    }

    // Central display function for a given sheet index.
    // Displays real solver geometry only. Missing results show a run/wait prompt,
    // never fabricated placements or statistics.
    //
    // Skips the heavy DOM swap when (a) the same sheet is already displayed
    // and (b) its SVG content hasn't changed. Without this guard, polling
    // re-runs `innerHTML = ...` + `applyZoom(true)` several times per second
    // during barrier-mode optimization, which re-centers the viewport and
    // makes pan/zoom feel jittery.
    function showNestResult(sheetIndex, { preserveView = false } = {}) {
      const t = globalScope.NestI18n.t;
      if (state.nestResult?.strips?.length && !state.nestResult.strips[sheetIndex]) sheetIndex = 0;
      const strip = state.nestResult?.strips?.[sheetIndex] || null;
      if (strip?.svg) {
        state.activeStripIndex = sheetIndex;
        const styled = styleStripSVG(strip.svg, strip);
        const previousIndex = dom.svgContainer.dataset.activeIndex;
        const sameStrip = previousIndex === String(sheetIndex);
        const sourcePath = String(strip.svg_path || '');
        const sourcePreviewState = String(!!(strip.is_preview || state.nestResult.is_preview));
        // Compare the actual SVG, not just the sampled hash: small placement
        // edits and recolors (theme, "Color parts by source", one hex color
        // swapped for another of the same length) fall between the sampled
        // hash positions and would otherwise leave the old drawing up.
        const sameSvg = sameStrip && displayedExactSvg === styled;
        const sameSource = sameStrip
          && dom.svgContainer.dataset.svgSource === sourcePath
          && dom.svgContainer.dataset.svgPreview === sourcePreviewState;
        const didSwap = !(sameSvg && sameSource);
        // A freshly inserted SVG has no inline size until applyZoom sets it, and
        // applyZoom's layout read happens first: the browser clamps the scroll
        // position to that smaller, intermediate content size. Keep the view
        // exactly where it was when it is meant to be preserved.
        // Re-centre only when a different sheet is shown (or on its first
        // render). Live nesting updates and other refreshes of the same sheet
        // keep the user's zoom and scroll, so panning around while nesting runs
        // is not reset on every update.
        const recenter = !preserveView && !sameStrip;
        const keptScroll = didSwap && !recenter && dom.viewport
          ? [dom.viewport.scrollLeft, dom.viewport.scrollTop] : null;
        if (didSwap) {
          dom.svgContainer.innerHTML = styled;
          dom.svgContainer.dataset.activeIndex = String(sheetIndex);
          dom.svgContainer.dataset.svgLen = String(styled.length);
          dom.svgContainer.dataset.svgHash = quickSvgHash(styled);
          dom.svgContainer.dataset.svgSource = sourcePath;
          dom.svgContainer.dataset.svgPreview = sourcePreviewState;
          displayedExactSvg = styled;
        }
        dom.svgContainer.style.display = 'grid';
        dom.emptyState.style.display = 'none';
        syncViewportEmptyState(false);
        refreshStats();
        // Only touch the view when the SVG actually got swapped; see `recenter`.
        if (didSwap) applyZoom(recenter);
        else scheduleSheetDimensionBadgeSync();
        if (keptScroll) [dom.viewport.scrollLeft, dom.viewport.scrollTop] = keptScroll;
        window.dispatchEvent(new CustomEvent('nest-canvas-rendered'));
        return;
      }

      // Clear the last sheet and its overlays when there is no geometry to display.
      if (strip) state.activeStripIndex = sheetIndex;
      hideSheetDimensionBadge();
      dom.svgContainer.innerHTML = '';
      displayedExactSvg = null;
      dom.svgContainer.style.display = 'none';
      for (const key of ['activeIndex', 'svgLen', 'svgHash', 'svgSource', 'svgPreview']) {
        delete dom.svgContainer.dataset[key];
      }
      syncViewportEmptyState(true);
      globalScope.measureToolApi?.resetMeasurement?.();
      window.dispatchEvent(new CustomEvent('nest-canvas-rendered'));

      if (strip) {
        dom.emptyState.style.display = 'none';
        const waitingPrefix = strip.is_preview || state.nestResult?.is_preview ? `${t('canvas.preview')} · ` : '';
        setNestStatsTone('');
        dom.nestStats.textContent = `${waitingPrefix}${t('canvas.waitingGeometry')}`;
        dom.nestStats.title = '';
        return;
      }

      renderTabs();
      const running = state.status === 'running';
      const titleKey = running ? 'canvas.waitingGeometry' : 'canvas.emptyTitle';
      const hintKey = running ? 'nesting.waitingPreview'
        : state.files?.length && (state.sheets.length || state.stockSheets?.length) ? 'canvas.runToView' : 'canvas.emptyBeforeRun';
      for (const [selector, key] of [['.empty-title', titleKey], ['.empty-sub', hintKey]]) {
        const node = dom.emptyState.querySelector?.(selector);
        if (node) {
          node.dataset.i18n = key;
          node.textContent = t(key);
        }
      }
      dom.emptyState.style.display = '';
      // A theme refresh must not erase an actual solver error.
      if (state.status !== 'error') {
        setNestStatsTone('');
        dom.nestStats.textContent = t(hintKey);
        dom.nestStats.title = '';
      }
    }

    // After a zoom change the SVG may be larger or smaller than the viewport.
    // This scrolls to the midpoint of the overflow so the content stays centred.
    function centerViewportOnContent() {
      if (!dom.viewport) return;
      // Measure the content, not scrollWidth/scrollHeight: the measure overlay
      // is pinned to the visible frame with a scroll-offset transform, which
      // keeps the previous (larger) zoom's scroll range alive until it is
      // re-pinned. Centering inside that stale range left the sheet off-centre
      // and then drifting as the range collapsed, so re-pin right away.
      const contentWidth = dom.svgContainer?.offsetWidth || dom.viewport.scrollWidth;
      const contentHeight = dom.svgContainer?.offsetHeight || dom.viewport.scrollHeight;
      dom.viewport.scrollLeft = Math.max(0, contentWidth - dom.viewport.clientWidth) / 2;
      dom.viewport.scrollTop = Math.max(0, contentHeight - dom.viewport.clientHeight) / 2;
      globalScope.measureToolApi?.onCanvasUpdated?.();
    }

    // Resizes the SVG element to reflect state.zoom relative to the SVG's natural dimensions.
    // On the first call it reads and caches those natural dimensions from the viewBox so that
    // all subsequent zoom levels are calculated consistently from the same baseline.
    function applyZoom(recenter = false) {
      const el = dom.svgContainer.querySelector('svg');
      if (el) {
        const viewBox = (el.getAttribute('viewBox') || '').trim().split(/\s+/).map(Number);
        const baseWidth = Number(el.dataset.baseWidth) || viewBox[2] || el.viewBox?.baseVal?.width || el.clientWidth || 1;
        const baseHeight = Number(el.dataset.baseHeight) || viewBox[3] || el.viewBox?.baseVal?.height || el.clientHeight || 1;
        const fitWidth = Math.max(1, (dom.viewport?.clientWidth || baseWidth) - (FIT_INSET_X * 2));
        const fitHeight = Math.max(1, (dom.viewport?.clientHeight || baseHeight) - (FIT_INSET_Y * 2));
        const fitScale = Math.min(fitWidth / baseWidth, fitHeight / baseHeight, 1);
        fitPxPerUnit = fitScale;
        state.zoom = clampZoom(state.zoom);
        el.dataset.baseWidth = String(baseWidth);
        el.dataset.baseHeight = String(baseHeight);
        el.style.width = `${baseWidth * fitScale * state.zoom}px`;
        el.style.height = `${baseHeight * fitScale * state.zoom}px`;
        el.style.transform = '';
      }
      dom.zoomLabel.textContent = Math.round(state.zoom * 100) + '%';
      scheduleSheetDimensionBadgeSync();
      // The outer SVG container keeps its viewport-sized minimum below the
      // fit scale, so its ResizeObserver does not fire while the SVG shrinks.
      // Reproject measurements directly after every zoom change instead.
      globalScope.measureToolApi?.onCanvasUpdated?.();
      if (recenter) {
        requestAnimationFrame(() => centerViewportOnContent());
      }
    }

    // SVG user units are millimetres, so fitPxPerUnit is the fit scale in px/mm.
    function maxZoom() {
      const needed = fitPxPerUnit > 0 ? MAX_PX_PER_MM / fitPxPerUnit : MIN_MAX_ZOOM;
      return Math.min(ZOOM_CAP, Math.max(MIN_MAX_ZOOM, needed));
    }

    function clampZoom(value) {
      return Math.min(maxZoom(), Math.max(MIN_ZOOM, value));
    }

    function setZoom(nextZoom, { recenter = false, anchorEvent = null } = {}) {
      const svg = dom.svgContainer.querySelector('svg');
      const beforeRect = anchorEvent && svg ? svg.getBoundingClientRect() : null;
      const anchorX = beforeRect?.width
        ? (anchorEvent.clientX - beforeRect.left) / beforeRect.width
        : null;
      const anchorY = beforeRect?.height
        ? (anchorEvent.clientY - beforeRect.top) / beforeRect.height
        : null;

      state.zoom = clampZoom(nextZoom);
      applyZoom(recenter);

      if (!beforeRect || anchorX === null || anchorY === null || !dom.viewport) return;
      const afterRect = svg.getBoundingClientRect();
      dom.viewport.scrollLeft += afterRect.left + (anchorX * afterRect.width) - anchorEvent.clientX;
      dom.viewport.scrollTop += afterRect.top + (anchorY * afterRect.height) - anchorEvent.clientY;
    }

    // Buttons zoom around the centre of the visible area, so the part being
    // inspected stays in view (zooming from the top-left corner lost it).
    function viewportCenterAnchor() {
      const rect = dom.viewport?.getBoundingClientRect();
      return rect ? { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 } : null;
    }

    function zoomIn() {
      setZoom(state.zoom * ZOOM_FACTOR, { anchorEvent: viewportCenterAnchor() });
    }

    function zoomOut() {
      setZoom(state.zoom / ZOOM_FACTOR, { anchorEvent: viewportCenterAnchor() });
    }

    function fitView() {
      setZoom(1, { recenter: true });
    }

    // Plain wheel / two-finger scroll always scrolls the canvas. Zoom is a
    // trackpad pinch (reported with ctrlKey) or Cmd/Ctrl + wheel, matching the
    // part preview modal. Guessing "mouse wheel" from large deltas misfired on
    // fast trackpad swipes and momentum scrolling, zooming instead of scrolling.
    function handleViewportWheel(event) {
      if (!event.ctrlKey && !event.metaKey) return;

      event.preventDefault();
      // Proportional to the gesture: a trackpad pinch sends many small deltas,
      // a mouse wheel notch one large one (capped at about ×1.28 per notch).
      const delta = Math.max(-50, Math.min(50, event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY));
      setZoom(state.zoom * Math.exp(-delta * 0.005), { anchorEvent: event });
    }

    // Wires up all canvas interaction: zoom-in/out/fit buttons update state.zoom and call
    // applyZoom, while mousedown/mousemove/mouseup on the viewport implement click-drag panning.
    // Also re-applies zoom on window resize so the fit scale stays accurate.
    function bind() {
      dom.previousSheet.addEventListener('click', () => selectSheet(state.activeStripIndex - 1));
      dom.nextSheet.addEventListener('click', () => selectSheet(state.activeStripIndex + 1));
      dom.canvasArea.addEventListener('pointermove', revealSheetArrows);
      dom.zoomIn.addEventListener('click', zoomIn);
      dom.zoomOut.addEventListener('click', zoomOut);
      dom.fitView.addEventListener('click', fitView);
      dom.viewport?.addEventListener('wheel', handleViewportWheel, { passive: false });
      dom.viewport?.addEventListener('scroll', scheduleSheetDimensionBadgeSync, { passive: true });

      let viewportDrag = null;
      dom.viewport?.addEventListener('mousedown', e => {
        if (e.button !== 0) return;
        viewportDrag = {
          startX: e.clientX,
          startY: e.clientY,
          scrollLeft: dom.viewport.scrollLeft,
          scrollTop: dom.viewport.scrollTop,
        };
        dom.viewport.classList.add('dragging');
      });

      window.addEventListener('mousemove', e => {
        if (!viewportDrag || !dom.viewport) return;
        dom.viewport.scrollLeft = viewportDrag.scrollLeft - (e.clientX - viewportDrag.startX);
        dom.viewport.scrollTop = viewportDrag.scrollTop - (e.clientY - viewportDrag.startY);
      });

      window.addEventListener('mouseup', () => {
        if (!viewportDrag || !dom.viewport) return;
        viewportDrag = null;
        dom.viewport.classList.remove('dragging');
      });

      window.addEventListener('resize', () => {
        applyZoom(true);
      });
    }

    // The sheet exactly as the canvas draws it (manual edits, part colors,
    // holes, theme), as a standalone SVG document for thumbnails.
    function stripPreviewSvg(sheetIndex) {
      const strip = state.nestResult?.strips?.[sheetIndex];
      if (!strip?.svg && strip?.manual_edits === undefined) return '';
      return styleStripSVG(strip.svg, strip);
    }

    // Outer size, part count and material use, as the status line shows them.
    function sheetInfo(sheetIndex) {
      const strip = state.nestResult?.strips?.[sheetIndex];
      return {
        width: displayStripWidth(strip),
        height: Number(stripSheetConfig(strip).height) || 0,
        count: Number(strip?.item_count) || 0,
        density: displayStripDensity(strip) ?? NaN,
      };
    }

    return {
      renderTabs,
      showNestResult,
      refreshStats,
      materialUse,
      stripPreviewSvg,
      sheetInfo,
      applyZoom,
      zoomIn,
      zoomOut,
      fitView,
      bind,
    };
  }

  globalScope.NestCanvasView = { createCanvasView };
})(window);
