'use strict';

// A picture engraved on a part (files-pane image button, G-code raster in
// main/utils/raster-engrave.js), in the part's own coordinates (y up), so it
// moves and turns with every placed copy. Without a placement it fits the
// outline's bounding box, centred; a placement (image-placement.js) gives its
// width, height (else the picture's own proportion), turn (degrees,
// counter-clockwise) and its centre's offset from the box centre, in
// millimetres, as the part is drawn; dims only remember which part lines the
// editor dimensions the picture to ({ ring, seg }: 0 = outline, then holes).
// A mirrored part (x -> -x) mirrors the offset and
// the turn too.
(function defineEngraveImage(globalScope) {
  function validPlacement(placement) {
    const dx = Number(placement?.dx);
    const dy = Number(placement?.dy);
    const w = Number(placement?.w);
    if (!(Number.isFinite(dx) && Math.abs(dx) <= 1e5 && Number.isFinite(dy) && Math.abs(dy) <= 1e5
      && w > 0 && w <= 1e5)) return null;
    const valid = { dx, dy, w };
    const h = Number(placement.h);
    if (h > 0 && h <= 1e5) valid.h = h;
    const rotation = Number(placement.rotation);
    if (Number.isFinite(rotation) && rotation % 360 !== 0) valid.rotation = ((rotation % 360) + 540) % 360 - 180;
    const dims = (Array.isArray(placement.dims) ? placement.dims : []).slice(0, 2)
      .filter(dim => [dim?.ring, dim?.seg].every(n => Number.isInteger(n) && n >= 0 && n < 1e6))
      .map(({ ring, seg }) => ({ ring, seg }));
    if (dims.length) valid.dims = dims;
    return valid;
  }

  // { x, y, w, h } of the unturned picture, its centre cx, cy and its turn
  // (degrees, counter-clockwise about the centre).

  function imageRect(polygon, width, height, placement = null, mirrored = false) {
    if (!Array.isArray(polygon) || polygon.length < 3 || !(width > 0) || !(height > 0)) return null;
    const xs = polygon.map(point => Number(point[0]));
    const ys = polygon.map(point => Number(point[1]));
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const boxW = Math.max(...xs) - minX;
    const boxH = Math.max(...ys) - minY;
    if (!(boxW > 0) || !(boxH > 0)) return null;
    const place = validPlacement(placement);
    if (place) {
      const h = place.h || place.w * height / width;
      const cx = minX + boxW / 2 + (mirrored ? -place.dx : place.dx);
      const cy = minY + boxH / 2 + place.dy;
      const rotation = (mirrored ? -1 : 1) * (place.rotation || 0);
      return { x: cx - place.w / 2, y: cy - h / 2, w: place.w, h, cx, cy, rotation };
    }
    const scale = Math.min(boxW / width, boxH / height);
    const w = width * scale;
    const h = height * scale;
    return { x: minX + (boxW - w) / 2, y: minY + (boxH - h) / 2, w, h, cx: minX + boxW / 2, cy: minY + boxH / 2, rotation: 0 };
  }

  // Preview markup for a part definition drawn y up (the sheet views flip the
  // whole sheet), so the picture is flipped back to read the right way.
  // A mirrored part shows its picture mirrored, as it will be engraved.
  // clipPath: the part's own path data, so the picture stops at its edges.
  function svgImage(exportItem, id, clipPath) {
    const image = exportItem?.engrave_image;
    const preview = String(image?.preview || '');
    if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(preview)) return '';
    const rect = imageRect(exportItem.polygon, Number(image.width), Number(image.height), image.placement, exportItem.mirrored);
    if (!rect) return '';
    const clipId = `engrave_clip_${String(id).replace(/[^\w-]/g, '')}`;
    const x = exportItem.mirrored ? -(rect.x + rect.w) : rect.x;
    const transform = exportItem.mirrored ? 'scale(-1 -1)' : 'scale(1 -1)';
    const clip = clipPath ? `<clipPath id="${clipId}"><path d="${clipPath}" clip-rule="evenodd"/></clipPath>` : '';
    // The clip sits on a wrapper: on the image it would be flipped with it.
    const turn = rect.rotation ? ` transform="rotate(${rect.rotation} ${rect.cx} ${rect.cy})"` : '';
    return `${clip}<g${clip ? ` clip-path="url(#${clipId})"` : ''} data-engrave-image="true" pointer-events="none"><g${turn}>`
      + `<image href="${preview}" x="${x}" y="${-(rect.y + rect.h)}" width="${rect.w}" height="${rect.h}"`
      + ` transform="${transform}" preserveAspectRatio="none" opacity="0.85"/></g></g>`;
  }

  // The part's own picture plus those of the parts nested in its holes
  // (cutout_children), each placed and turned where that part sits.
  function svgImages(exportItem, id, clipPath) {
    const ring = points => `M${points.map(([x, y]) => `${x},${y}`).join(' L')} Z`;
    const children = (exportItem?.cutout_children || []).map((child, k) => {
      const picture = Array.isArray(child?.export?.polygon)
        ? svgImage(child.export, `${Number(id)}_${k}`, ring(child.export.polygon)) : '';
      if (!picture) return '';
      const [tx = 0, ty = 0] = child.transformation?.translation || [];
      return `<g transform="translate(${Number(tx)} ${Number(ty)}) rotate(${Number(child.transformation?.rotation) || 0})">${picture}</g>`;
    });
    return svgImage(exportItem, id, clipPath) + children.join('');
  }

  const api = { imageRect, validPlacement, svgImage, svgImages };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  globalScope.NestEngraveImage = api;
})(typeof window !== 'undefined' ? window : globalThis);
