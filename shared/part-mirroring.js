(function attachPartMirroring(global) {
  'use strict';

  // Reflect in source coordinates, before the solver applies rotation and
  // translation. Reverse polygon winding, but keep DXF vertex attributes
  // attached to the start of their respective segments.
  const ring = points => points.map(([x, y]) => [-x, y]).reverse();
  const point = p => ({ ...p, x: -p.x });
  const turn = 2 * Math.PI;
  const angle = value => ((value % turn) + turn) % turn;

  function mirrorEntity(entity) {
    const result = { ...entity };
    for (const key of ['center', 'start', 'end', 'majorAxisEndPoint', 'startTangent', 'endTangent']) {
      if (entity[key]) result[key] = point(entity[key]);
    }
    for (const key of ['controlPoints', 'fitPoints']) {
      if (entity[key]) result[key] = entity[key].map(point);
    }
    if (entity.vertices) {
      result.vertices = entity.vertices.map(v => v.bulge ? { ...point(v), bulge: -v.bulge } : point(v));
    }
    // DXF arcs run counterclockwise. Reflection swaps the two endpoints.
    if (entity.type === 'ARC') {
      result.startAngle = angle(Math.PI - entity.endAngle);
      result.endAngle = angle(Math.PI - entity.startAngle);
    }
    if (entity.type === 'ELLIPSE') {
      const start = entity.startParameter ?? entity.startAngle ?? 0;
      const end = entity.endParameter ?? entity.endAngle ?? turn;
      result.startParameter = angle(-end);
      result.endParameter = angle(-start);
      if (Math.abs(end - start) >= turn - 1e-10) {
        result.startParameter = 0;
        result.endParameter = turn;
      }
      if (entity.startAngle != null) {
        result.startAngle = result.startParameter;
        result.endAngle = result.endParameter;
      }
    }
    return result;
  }

  function mirrorItem(item) {
    return {
      ...item,
      shape: { ...item.shape, data: ring(item.shape.data) },
      shared_edge_segments: (item.shared_edge_segments || []).map(([x, y, u, v]) => [-x, y, -u, v]),
    };
  }

  function mirrorExport(source) {
    return {
      ...source,
      mirrored: true,
      polygon: ring(source.polygon),
      ...(source.part_polygon ? { part_polygon: ring(source.part_polygon) } : {}),
      holes: source.holes.map(ring),
      material_holes: source.material_holes.map(ring),
      cutout_holes: source.cutout_holes.map(ring),
      entities: source.entities.map(mirrorEntity),
    };
  }

  function exportsForLayout(originals, mirrorSources) {
    const result = { ...originals };
    for (const [id, sourceId] of Object.entries(mirrorSources)) {
      result[id] = mirrorExport(originals[sourceId]);
    }
    return result;
  }

  const api = { mirrorItem, mirrorExport, exportsForLayout };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.NestPartMirroring = api;
})(globalThis);
