'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { allows, transform } = require('../../shared/cutout-packages');
const { sameMaterial, normalizeMaterial } = require('../../shared/sheet-stock');

// Sheets planned together share one material. One without a label fits any.
function oneMaterial(sheets) {
  const labelled = sheets.filter(s => normalizeMaterial(s.material));
  return labelled.every(s => sameMaterial(s.material, labelled[0].material));
}

// Each occurrence is a distinct physical copy. The engine may reorder slots,
// skip empty sheets or replace the entire plan, so never infer IDs from output order.
function stockSlots(sheets, margin, demand, limit) {
  if (!sheets.every(s => s.kind === 'size' || s.kind === 'dxf' && s.outline) || !oneMaterial(sheets)) return [];
  const slots = [];
  for (const sheet of sheets) {
    if (!sheet.outline && (sheet.width <= 2 * margin || sheet.height <= 2 * margin)) continue;
    for (let i = 0; i < Math.min(sheet.quantity, demand) && slots.length < limit; i++) slots.push(sheet);
  }
  return slots;
}

// The native solver grows its active prefix as needed. Only slots it actually
// fills become sheets. Automatic copies have no inventory ID, even at equal sizes.
function automaticSlots(slots, payload, margin, demand, limit) {
  const sheet = payload.sheets?.[0];
  if (!slots.length || slots.length >= limit || !sheet
      || (payload.settings?.multiSheetStrategy || 'auto') !== 'auto'
      || !['fixed', 'max'].includes(sheet.width_mode || 'fixed')) return [];
  const width = Number(sheet.width), height = Number(sheet.height);
  if (![width, height].every(v => Number.isFinite(v) && v > 2 * margin)) return [];
  if (!oneMaterial([...slots, sheet])) return [];
  const automatic = { kind: 'size', automatic: true, width, height, mode: sheet.width_mode || 'fixed' };
  return Array(Math.min(demand, limit - slots.length)).fill(automatic);
}

function decodePlan(sheets, slots, items, sheetMargin) {
  const seen = new Set();
  const left = items.map(item => item.demand);
  return sheets.map(({ slot, placements }) => {
    const sheet = slots[slot];
    if (!Number.isInteger(slot) || !sheet || seen.has(slot) || !placements.length) throw new Error('Invalid stock slot');
    seen.add(slot);
    const margin = sheet.outline ? 0 : sheetMargin;
    let minX = Infinity, maxX = -Infinity;
    for (const { item_id: id, transformation: t } of placements) {
      const item = items[id];
      if (!item || --left[id] < 0 || !Number.isFinite(t.rotation) || !allows(item.allowed_orientations, t.rotation)
          || t.translation.length !== 2 || !t.translation.every(Number.isFinite)) throw new Error('Invalid stock placement');
      // The native job runs inside the usable rectangle. Restore both margins
      // exactly once, with the same translation precision used for DXF export.
      t.translation = t.translation.map(v => Math.round((v + margin) * 10000) / 10000);
      for (const [x, y] of transform(item.shape.data, t)) {
        if (x < margin - 1e-6 || x > sheet.width - margin + 1e-6 ||
            y < margin - 1e-6 || y > sheet.height - margin + 1e-6) throw new Error('Placement outside stock');
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
      }
    }
    if (sheet.automatic && sheet.mode === 'max') {
      // Crop unused stock on both sides, preserving the physical margin once.
      const shift = Math.max(0, Math.floor((minX - margin) * 10000) / 10000);
      for (const p of placements) p.transformation.translation[0] -= shift;
      const width = Math.min(sheet.width, Math.ceil((maxX - shift + margin) * 10000) / 10000);
      return { sheet: { ...sheet, width }, placements };
    }
    return { sheet, placements };
  });
}

// How long the engine may take to hand over its best layout after Stop.
const STOP_GRACE_MS = 15000;

async function runStockBarriers({ directory, executable, slots, items, margin, spacing, seconds, settings, isCancelled, onStarted, preview }) {
  const input = path.join(directory, 'stock-barriers.json');
  // DXF stock uses the material outline as drawn, not the rectangular inset.
  const heights = slots.map(s => s.height - (s.outline ? 0 : 2 * margin));
  const autoStart = slots.findIndex(s => s.automatic);
  const shapes = [], indexes = new Map();
  const masks = slots.map(sheet => {
    if (!sheet.outline) return null;
    if (!indexes.has(sheet.id)) {
      indexes.set(sheet.id, shapes.length);
      shapes.push({ outline: sheet.outline, voids: sheet.voids });
    }
    return indexes.get(sheet.id);
  });
  fs.writeFileSync(input, JSON.stringify({
    name: 'stock', items, strip_height: Math.max(...heights), stock_heights: heights,
    stock_margin: margin, stock_lengths: slots.map(s => s.width - (s.outline ? 0 : 2 * margin)),
    ...(autoStart >= 0 ? { stock_auto_start: autoStart } : {}),
    ...(shapes.length ? { stock_masks: masks, stock_shapes: shapes } : {}),
  }));
  const stopFile = path.join(directory, 'stop-requested');
  const args = ['--stock-barriers', '-i', input, '--stop-file', stopFile, '--global-time', String(seconds),
    '--min-item-separation', String(spacing), '--workers', String(Math.max(1, Math.trunc(Number(settings.workers) || 3))),
    '--rng-seed', String(Number.isFinite(settings.rngSeed) ? Math.trunc(settings.rngSeed) : 42)];
  if (settings.earlyStopping) args.push('--early-termination');
  if (!spacing && settings.exactFitAssist) args.push('--exact-fit-assist');
  if (!spacing && settings.favorSharedEdges) args.push('--favor-shared-edges');
  const align = settings.preferredAlignment || 'bottom-left';
  if (align !== 'none') args.push('--align-' + (align === 'auto' ? 'top-left'
    : align.replace(/^(top|bottom)/, y => y === 'top' ? 'bottom' : 'top')));
  const child = spawn(executable, args, { cwd: directory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.once('spawn', () => {
    if (!isCancelled()) onStarted?.({ seconds, earlyStop: !!settings.earlyStopping });
  });
  let final, failure, stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', line => {
    if (!line.startsWith('STOCK ') || failure) return;
    let frame;
    try {
      frame = JSON.parse(line.slice(6));
      const plan = decodePlan(frame.sheets, slots, items, margin);
      if (frame.final) final = plan;
      else if (!isCancelled()) preview?.(plan);
    } catch (error) {
      // Discard a trial that fails the original-coordinate checks without
      // interrupting the solver. Never relax validation of the final result.
      if (frame?.final === false) return;
      failure = error;
      child.kill();
    }
  });
  // Stop: the engine finishes with the best layout it has.
  let grace;
  const cancel = setInterval(() => {
    if (!isCancelled()) return;
    clearInterval(cancel);
    try {
      fs.writeFileSync(stopFile, 'stop\n');
      grace = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
    } catch {
      child.kill();
    }
  }, 100);
  // Favor shared edges closes gaps for up to half the time limit, 30 s at most.
  const finishing = args.includes('--favor-shared-edges') ? Math.min(30, seconds / 2) : 0;
  const timeout = setTimeout(() => child.kill('SIGKILL'), (seconds + finishing + 15) * 1000);
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    // Stopped before there was any layout.
    if (isCancelled() && !final) return [];
    if (failure) throw failure;
    if (code !== 0 || !final) throw new Error(stderr || 'Stock barrier optimization failed');
    return final;
  } finally {
    clearInterval(cancel);
    clearTimeout(grace);
    clearTimeout(timeout);
    lines.close();
  }
}

module.exports = { stockSlots, automaticSlots, runStockBarriers };
