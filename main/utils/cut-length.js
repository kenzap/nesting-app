'use strict';

const { getLineEndpoints, splineToPoints } = require('../../renderer/utils/dxf-geometry');
const turn = 2 * Math.PI;

function pathLength(points, closed, useBulges = false) {
  let length = 0;
  for (let i = 0; i < points.length - (closed ? 0 : 1); i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    const bulge = useBulges && Math.abs(a.bulge || 0);
    length += bulge ? chord * Math.atan(bulge) * (bulge + 1 / bulge) : chord;
  }
  return length;
}

function entityLength(entity) {
  switch (entity.type) {
    case 'LINE': {
      const ends = getLineEndpoints(entity);
      return ends ? pathLength([ends.start, ends.end], false) : 0;
    }
    case 'CIRCLE': return entity.center ? turn * Math.abs(entity.radius) : 0;
    case 'ARC': {
      const sweep = (((entity.endAngle || 0) - (entity.startAngle || 0)) % turn + turn) % turn;
      return entity.center ? sweep * Math.abs(entity.radius) : 0;
    }
    case 'POLYLINE':
    case 'LWPOLYLINE':
      return pathLength(entity.vertices || [], entity.closed || entity.shape || entity.is3dPolygonMeshClosed, true);
    case 'ELLIPSE': {
      if (!entity.center || !entity.majorAxisEndPoint) return 0;
      const major = Math.hypot(entity.majorAxisEndPoint.x, entity.majorAxisEndPoint.y);
      const minor = major * (entity.axisRatio || 1);
      const start = entity.startParameter ?? 0;
      const end = entity.endParameter ?? turn;
      const sweep = ((end - start) % turn + turn) % turn || turn;
      const steps = Math.max(8, Math.ceil(128 * sweep / turn));
      const step = sweep / steps;
      let sum = 0;
      for (let i = 0; i < steps; i++) {
        const t = start + (i + 0.5) * step;
        sum += Math.hypot(major * Math.sin(t), minor * Math.cos(t));
      }
      return sum * step;
    }
    case 'SPLINE':
      return pathLength(splineToPoints({ ...entity, knotValues: entity.knotValues || entity.knots }), entity.closed);
    default: return 0;
  }
}

function sheetCutLength(records) {
  let length = 0;
  for (const { entity, engravingLayer } of records) {
    if (entity.layer !== 'SHEET_BOUNDARY' && (entity.layer || '0') !== engravingLayer) length += entityLength(entity);
  }
  return Number.isFinite(length) ? length : null;
}

module.exports = { sheetCutLength };
