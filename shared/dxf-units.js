'use strict';

(function defineDxfUnits(root) {
  // DXF $INSUNITS codes. $MEASUREMENT and $LUNITS describe conventions or
  // formatting, not a reliable physical scale, so they are not fallbacks.
  const scales = { 1: 25.4, 2: 304.8, 3: 1609344, 4: 1, 5: 10, 6: 1000,
    7: 1000000, 8: 0.0000254, 9: 0.0254, 10: 914.4, 11: 1e-7, 12: 1e-6,
    13: 0.001, 14: 100, 15: 10000, 16: 100000, 17: 1e12,
    18: 149597870700000, 19: 9.4607304725808e18, 20: 3.0856775814913673e19,
    21: 1200000 / 3937, 22: 100000 / 3937, 23: 3600000 / 3937, 24: 6336000000 / 3937 };
  const displayUnits = typeof module !== 'undefined' && module.exports ? require('./units') : root.NestUnits;
  function resolve(header, measurementSystem = 'metric') {
    const fallbackSystem = displayUnits.resolveMeasurementSystem(measurementSystem);
    const declared = Number(header?.$INSUNITS);
    const known = Number.isInteger(declared) && Object.hasOwn(scales, declared);
    const code = known ? declared : fallbackSystem === 'imperial' ? 1 : 4;
    return { fallbackSystem, declaredCode: known ? declared : null, code,
      scaleToMm: scales[code], assumed: !known };
  }

  function normalizeEntities(entities, header, measurementSystem) {
    const units = resolve(header, measurementSystem);
    const factor = units.scaleToMm;
    const scale = value => {
      if (!Number.isFinite(value)) return value;
      const result = value * factor;
      if (!Number.isFinite(result)) throw new Error('DXF unit conversion exceeds the supported coordinate range');
      return result;
    };
    const point = p => {
      if (!p || typeof p !== 'object') return p;
      const result = { ...p };
      for (const axis of ['x', 'y', 'z']) if (axis in result) result[axis] = scale(result[axis]);
      for (const width of ['startWidth', 'endWidth']) if (width in result) result[width] = scale(result[width]);
      return result;
    };
    // Work on fresh copies even at scale 1: subsequent raw-metadata enrichment
    // may transform extrusion coordinates. Never mutate the source or rescale a cache.
    const normalized = (entities || []).map(entity => {
      const copy = { ...entity };
      for (const key of ['start', 'end', 'center', 'position', 'majorAxisEndPoint',
        'startPoint', 'endPoint', 'alignmentPoint', 'startTangent', 'endTangent']) {
        if (copy[key]) copy[key] = point(copy[key]);
      }
      for (const key of ['vertices', 'points', 'controlPoints', 'fitPoints']) {
        if (Array.isArray(copy[key])) copy[key] = copy[key].map(point);
      }
      for (const key of ['radius', 'width', 'startWidth', 'endWidth', 'elevation',
        'thickness', 'depth', 'textHeight', 'height', 'rowSpacing', 'columnSpacing']) {
        if (key in copy) copy[key] = typeof copy[key] === 'object' ? point(copy[key]) : scale(copy[key]);
      }
      // Bulges, angles, ratios, knot values, weights, normals and extrusion
      // directions are dimensionless and must not be scaled.
      return copy;
    });
    return { entities: normalized, units };
  }
  const api = { resolve, normalizeEntities };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.NestDxfUnits = api;
})(typeof window !== 'undefined' ? window : globalThis);
