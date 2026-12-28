(function attachNestDxfLayerService(global) {
  'use strict';

  const { sourceOf } = global.NestDxfColor;
  const FALLBACK_PALETTE = ['#4f8ef7', '#f75f5f', '#4fcf8e', '#f7c34f', '#cf4ff7', '#4ff7e8', '#f77f4f'];

  function createLayerResolver(layerTable, trueColors = new Map()) {
    const key = name => name.trim().toLowerCase();
    const definitions = new Map(Object.entries(layerTable).map(([name, def]) => [key(name), def]));
    const cache = new Map();
    let paletteIndex = 0;

    function layerInfo(name) {
      if (cache.has(name)) return cache.get(name);
      const def = definitions.get(key(name)) || {};
      const trueColor = trueColors.get(def.name || name) ?? def.trueColor;
      const source = sourceOf({ ...def, trueColor });
      const info = { name, color: source?.hex || FALLBACK_PALETTE[paletteIndex++ % FALLBACK_PALETTE.length] };
      // Fallback swatches are for display only. Never match them to an operation.
      if (source?.hex) info.sourceColor = parseInt(source.hex.slice(1), 16);
      if (source?.aci) info.aci = source.aci;
      if (Number.isInteger(trueColor)) {
        info.trueColor = trueColor;
        if (def.colorIndex > 0 && def.colorIndex <= 255) info.aci = def.colorIndex;
      }
      cache.set(name, info);
      return info;
    }

    const layerColor = name => layerInfo(name).color;
    function resolveEntityColor(entity, fallbackLayer = '0') {
      return (entity && sourceOf(entity)?.hex) || layerColor(entity?.layer || fallbackLayer);
    }
    return { layerColor, resolveEntityColor, layerInfo };
  }

  global.NestDxfLayerService = { FALLBACK_PALETTE, createLayerResolver };
})(window);
