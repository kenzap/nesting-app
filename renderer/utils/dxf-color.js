(function attachNestDxfColor(global) {
  'use strict';

  function trueColorToHex(value) {
    return Number.isInteger(value) && value >= 0 && value <= 0xffffff
      ? '#' + value.toString(16).padStart(6, '0') : null;
  }

  function normalizeHexColor(value) {
    if (typeof value !== 'string' || !/^#?[0-9a-f]{6}$/i.test(value.trim())) return null;
    return '#' + value.trim().replace(/^#/, '').toLowerCase();
  }

  // dxf-parser already supplies the full 255-entry ACI palette as packed RGB.
  // Keep the index too: two indices can have the same RGB. A true color
  // overrides its compatibility index, even for black or BYLAYER.
  function sourceOf(item) {
    const direct = item.rawTrueColor ?? item.trueColor ?? item.color24 ?? item.rgb24;
    const exact = trueColorToHex(direct) || normalizeHexColor(direct);
    if (exact) return { hex: exact, aci: null };
    const index = Math.abs(item.rawAciColor ?? item.colorIndex ?? item.colorNumber ?? item.aci ?? item.aciColor);
    if (index === 256) return null;
    // At model-space level there is no enclosing INSERT to supply BYBLOCK.
    if (index === 0 || index === 7) return { hex: '#ffffff', aci: 7 };
    const aci = Number.isInteger(index) && index >= 1 && index <= 255 ? index : null;
    const rgb = item.sourceColor ?? item.color ?? item.rgb;
    const hex = trueColorToHex(rgb) || normalizeHexColor(rgb);
    return hex || aci ? { hex, aci } : null;
  }

  // Theme contrast is applied only when drawing, never to the source used by CAM.
  function adjustHexColorForTheme(hex) {
    if (!hex) return hex;
    const light = typeof document !== 'undefined'
      && document.documentElement.getAttribute('data-theme') === 'light';
    const color = normalizeHexColor(hex);
    if (!color) return hex;
    const [r, g, b] = color.slice(1).match(/../g).map(pair => parseInt(pair, 16));
    if (!light) return Math.max(r, g, b) < 48 ? '#cccccc' : hex;
    if ((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 <= 0.7) return hex;
    if (Math.max(r, g, b) - Math.min(r, g, b) < 30) return '#1a1d28';
    return '#' + [r, g, b].map(part => Math.round(part * 0.55).toString(16).padStart(2, '0')).join('');
  }

  function adjustSvgTextForTheme(svgText) {
    return svgText?.replace(/#[0-9a-fA-F]{6}/g, adjustHexColorForTheme);
  }

  const api = { sourceOf, normalizeHexColor, trueColorToHex, adjustHexColorForTheme, adjustSvgTextForTheme };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.NestDxfColor = api;
})(typeof window !== 'undefined' ? window : globalThis);
