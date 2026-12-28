'use strict';

const { BrowserWindow, ipcMain } = require('electron');
const {
  resolveMeasurementSystem,
  unitLabel,
  formatLength,
  formatLongLength,
  formatCutLength,
  cutMinutes,
  cutCost,
  formatMinutes,
  formatCutCost,
  formatInputLength,
  localNumber,
  localMaterial,
} = require('../../shared/units');
const { COST_CURRENCIES } = require('../../shared/settings');
const { t, getLocalizationState } = require('../i18n');

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatUtilization(density) {
  const numeric = Number(density);
  return Number.isFinite(numeric) && numeric > 0
    ? `${localNumber((numeric * 100).toFixed(1))}%`
    : '—';
}

function formatReportDimension(mm, measurementSystem) {
  if (!(Number(mm) > 0)) return '—';
  if (measurementSystem === 'metric') return String(Math.ceil(Number(mm)));
  return formatLength(mm, {
    system: measurementSystem,
    metricPrecision: 0,
    imperialPrecision: 2,
    includeUnit: false,
  });
}

function formatDateTime(date = new Date()) {
  try {
    return new Intl.DateTimeFormat(getLocalizationState().language, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  } catch {
    return String(date);
  }
}

function utilizationCell(density) {
  const numeric = Number(density);
  const text = escapeHtml(formatUtilization(density));
  if (!(Number.isFinite(numeric) && numeric > 0)) return text;
  const share = Math.min(1, numeric);
  return `<span class="util"><span class="util-bar"><span style="inline-size:${(share * 100).toFixed(1)}%"></span></span>${text}</span>`;
}

function stat(value, label) {
  return `
    <div class="stat">
      <span class="stat-label">${escapeHtml(label)}</span>
      <strong class="stat-value">${escapeHtml(value)}</strong>
    </div>`;
}

function buildReportHtml({ jobName, strips, summary, measurementSystem }) {
  const lengthUnit = unitLabel(measurementSystem);
  const rows = strips.map((strip, index) => `
    <tr>
      <td class="sheet-no">${strip.sheetNumber ?? index + 1}</td>
      <td class="num">${formatReportDimension(strip.sheetWidth, measurementSystem)}</td>
      <td class="num">${formatReportDimension(strip.sheetLength, measurementSystem)}</td>
      <td class="num">${strip.parts}</td>
      <td>${escapeHtml(strip.material)}</td>
      <td class="num">${utilizationCell(strip.density)}</td>
      <td class="num">${escapeHtml(formatCutLength(strip.estimatedCutLengthMm, measurementSystem))}</td>
    </tr>
  `).join('');

  return reportPage({
    title: t('report.title'),
    jobName,
    measurementSystem,
    body: `
          <section class="stats">
            ${stat(String(summary.sheetCount), t('report.sheets'))}
            ${stat(String(summary.totalParts), t('report.parts'))}
            ${stat(formatUtilization(summary.avgUtilization), t('report.averageUtilization'))}
            ${stat(formatLongLength(summary.totalLengthMm, measurementSystem), t('report.totalLength'))}
            ${stat(formatCutLength(summary.estimatedCutLengthMm, measurementSystem), t('report.estimatedCutLength'))}
            ${summary.cutMinutes == null ? '' : `<div class="estimates">
              ${stat(formatMinutes(summary.cutMinutes), t('report.cutTime'))}
            </div>`}
          </section>
          <table>
            <thead>
              <tr>
                <th class="sheet-no">${escapeHtml(t('report.sheet'))}</th>
                <th class="num">${escapeHtml(t('report.sheetWidth', { unit: lengthUnit }))}</th>
                <th class="num">${escapeHtml(t('report.sheetLength', { unit: lengthUnit }))}</th>
                <th class="num">${escapeHtml(t('report.parts'))}</th>
                <th>${escapeHtml(t('report.material'))}</th>
                <th class="num">${escapeHtml(t('report.utilization'))}</th>
                <th class="num">${escapeHtml(t('report.estimatedCutLength'))}</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>`,
  });
}

// The cost estimate: totals first, then each sheet's cut time and cost,
// then the rates and method behind the numbers so the quote can be checked.
function buildEstimateHtml({ jobName, strips, summary, rates, measurementSystem }) {
  const { language } = getLocalizationState();
  const lengthUnit = unitLabel(measurementSystem);
  const money = value => formatCutCost(value, rates.costCurrency, language);
  const count = value => (Number.isFinite(value) ? String(value) : '—');
  const speed = ({ cutSpeed, passes }) => `${localNumber(formatInputLength(cutSpeed, measurementSystem))} ${lengthUnit}/min`
    + (passes > 1 ? ` · ${t('profiles.passes')}: ${passes}` : '');
  const pierce = ({ pierceTime }) => `${localNumber(Number(pierceTime.toFixed(3)))} s`;
  const line = (label, value) => `
              <dt>${escapeHtml(label)}</dt>
              <dd>${escapeHtml(value)}</dd>`;
  // One speed for the whole job, or one line per material that differs.
  // With several layers each one's speed and share of the time.
  const layerBasis = ({ cutLayers }) => cutLayers
    .map(layer => `${layer.name}: ${speed(layer)}${layer.pierceTime > 0 ? ` · ${t('settings.pierceTime')}: ${pierce(layer)}` : ''} · ${formatMinutes(layer.minutes)}`);
  const values = strip => (strip.cutLayers ? layerBasis(strip).join('|') : `${speed(strip.cut)}|${pierce(strip.cut)}`);
  const basis = strips.some(strip => strip.cutLayers)
    ? strips.map((strip, i) => line(`${strip.sheetNumber ?? i + 1} · ${strip.material}`, strip.cutLayers ? layerBasis(strip).join('\n')
      : `${t('settings.cutSpeed')}: ${speed(strip.cut)} · ${t('settings.pierceTime')}: ${pierce(strip.cut)}`)).join('')
    : new Set(strips.map(values)).size === 1
    ? line(t('settings.cutSpeed'), speed(strips[0].cut)) + line(t('settings.pierceTime'), pierce(strips[0].cut))
    : strips.filter((strip, i) => strips.findIndex(other => other.material === strip.material && values(other) === values(strip)) === i)
      .map(({ material, cut }) => line(material, `${t('settings.cutSpeed')}: ${speed(cut)} · ${t('settings.pierceTime')}: ${pierce(cut)}`)).join('');
  const rows = strips.map((strip, index) => `
    <tr>
      <td class="sheet-no">${strip.sheetNumber ?? index + 1}</td>
      <td class="num">${formatReportDimension(strip.sheetWidth, measurementSystem)} × ${formatReportDimension(strip.sheetLength, measurementSystem)}</td>
      <td>${escapeHtml(strip.material)}</td>
      <td class="num">${strip.parts}</td>
      <td class="num">${escapeHtml(formatCutLength(strip.estimatedCutLengthMm, measurementSystem))}</td>
      <td class="num">${count(strip.estimatedPierces)}</td>
      <td class="num">${escapeHtml(formatMinutes(strip.cutMinutes))}</td>
      <td class="num">${escapeHtml(money(strip.cutCost))}</td>
    </tr>
  `).join('');

  return reportPage({
    title: t('report.estimateTitle'),
    jobName,
    measurementSystem,
    css: `
          .totals {
            display: grid;
            grid-template-columns: minmax(0, 1.3fr) repeat(4, minmax(0, 1fr));
            margin-block-end: 14px;
            border-block: 1px solid var(--rule);
          }
          .totals .stat-value { font-size: 13.5px; }
          .totals .total .stat-value { font-size: 22px; line-height: 1.15; }
          .totals .stat-label, .totals .stat-value { white-space: normal; overflow-wrap: anywhere; }
          tfoot td {
            font-weight: 700;
            border-block-start: 1px solid var(--rule);
            border-block-end: 0;
          }
          .basis {
            margin-block-start: 16px;
            padding: 8px 10px;
            border: 1px solid var(--border);
            break-inside: avoid;
          }
          .basis h2 {
            margin: 0 0 6px;
            font-size: 11px;
            font-weight: 700;
          }
          .basis dl {
            display: grid;
            grid-template-columns: auto 1fr;
            gap: 2px 12px;
            margin: 0 0 6px;
          }
          .basis dt { color: var(--muted); }
          .basis dd { margin: 0; white-space: pre-line; font-variant-numeric: tabular-nums; }
          .basis p { margin: 0; color: var(--muted); }
    `,
    body: `
          <section class="totals">
            <div class="stat total">
              <span class="stat-label">${escapeHtml(t('report.cutCost'))}</span>
              <strong class="stat-value">${escapeHtml(money(summary.cutCost))}</strong>
            </div>
            ${stat(formatMinutes(summary.cutMinutes), t('report.cutTime'))}
            ${stat(formatCutLength(summary.estimatedCutLengthMm, measurementSystem), t('report.estimatedCutLength'))}
            ${stat(count(summary.pierces), t('report.pierces'))}
            ${stat(`${summary.sheetCount} · ${summary.totalParts}`, `${t('report.sheets')} · ${t('report.parts')}`)}
          </section>
          <table>
            <thead>
              <tr>
                <th class="sheet-no">${escapeHtml(t('report.sheet'))}</th>
                <th class="num">${escapeHtml(t('report.sheetSize', { unit: lengthUnit }))}</th>
                <th>${escapeHtml(t('report.material'))}</th>
                <th class="num">${escapeHtml(t('report.parts'))}</th>
                <th class="num">${escapeHtml(t('report.cutLength'))}</th>
                <th class="num">${escapeHtml(t('report.pierces'))}</th>
                <th class="num">${escapeHtml(t('report.time'))}</th>
                <th class="num">${escapeHtml(t('report.cost'))}</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
            <tfoot>
              <tr>
                <td colspan="3">${escapeHtml(t('report.total'))}</td>
                <td class="num">${summary.totalParts}</td>
                <td class="num">${escapeHtml(formatCutLength(summary.estimatedCutLengthMm, measurementSystem))}</td>
                <td class="num">${count(summary.pierces)}</td>
                <td class="num">${escapeHtml(formatMinutes(summary.cutMinutes))}</td>
                <td class="num">${escapeHtml(money(summary.cutCost))}</td>
              </tr>
            </tfoot>
          </table>
          <section class="basis">
            <h2>${escapeHtml(t('report.basis'))}</h2>
            <dl>${rates.machine ? line(t('profiles.name'), rates.machine) : ''}${basis}${line(t('settings.machineRate'), t('report.ratePerHour', { rate: money(rates.machineRate) }))}
            </dl>
            <p>${escapeHtml(t('report.estimateMethod'))}</p>
          </section>`,
  });
}

// The printed page shared by both reports: header, black-ink styles, and
// the paper size that goes with the measurement system.
function reportPage({ title, jobName, measurementSystem, body, css = '' }) {
  const pageSize = measurementSystem === 'imperial' ? 'Letter portrait' : 'A4 portrait';
  const pageMargin = measurementSystem === 'imperial' ? '0.5in' : '12mm';
  const { language } = getLocalizationState();
  return `
    <!doctype html>
    <html lang="${language}" dir="${language === 'ar' ? 'rtl' : 'ltr'}">
      <head>
        <meta charset="utf-8">
        <title>${escapeHtml(title)}</title>
        <style>
          /* Black ink only: no colour, no tinted fills, and greys dark
             enough to survive a mono laser printer or a photocopy. */
          :root {
            color-scheme: light;
            --text: #000000;
            --muted: #404040;
            --border: #a3a3a3;
            --rule: #000000;
          }

          @page {
            size: ${pageSize};
            margin: ${pageMargin};
          }

          * {
            box-sizing: border-box;
          }

          body {
            margin: 0;
            font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            font-size: 11.5px;
            line-height: 1.4;
            color: var(--text);
            background: #ffffff;
          }

          .page {
            padding: 2mm 1mm 0;
          }

          /* One-line header: brand and title on the start side, job details
             on the end side, closed by a single rule. */
          .header {
            display: flex;
            align-items: flex-end;
            justify-content: space-between;
            gap: 16px;
            padding-block-end: 8px;
            margin-block-end: 12px;
            border-block-end: 2px solid var(--rule);
          }

          .brand {
            display: block;
            margin-block-end: 2px;
            font-size: 9px;
            font-weight: 700;
            letter-spacing: 0.1em;
            text-transform: uppercase;
            color: var(--muted);
          }

          h1 {
            margin: 0;
            font-size: 17px;
            font-weight: 700;
            line-height: 1.2;
            letter-spacing: -0.01em;
          }

          .meta {
            display: grid;
            grid-template-columns: auto auto;
            gap: 1px 8px;
            font-size: 10.5px;
            text-align: end;
            white-space: nowrap;
          }

          .meta dt {
            color: var(--muted);
          }

          .meta dd {
            margin: 0;
            font-variant-numeric: tabular-nums;
          }

          /* Key figures as one divided strip rather than separate cards. */
          .stats {
            display: grid;
            grid-template-columns: repeat(5, minmax(0, 1fr));
            margin-block-end: 14px;
            border-block: 1px solid var(--rule);
          }

          .stat {
            display: flex;
            flex-direction: column;
            gap: 1px;
            min-width: 0;
            padding: 7px 10px;
          }

          .stat + .stat {
            border-inline-start: 1px solid var(--border);
          }

          .estimates {
            grid-column: 1 / -1;
            display: flex;
            border-block-start: 1px solid var(--border);
          }
          .estimates .stat { flex: 1; }
          .estimates .stat-label, .estimates .stat-value { white-space: normal; overflow-wrap: anywhere; }

          .stat:first-child {
            padding-inline-start: 4px;
          }

          .stat-label {
            font-size: 9.5px;
            color: var(--muted);
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }

          .stat-value {
            font-size: 15px;
            font-weight: 700;
            font-variant-numeric: tabular-nums;
            white-space: nowrap;
          }

          table {
            width: 100%;
            border-collapse: collapse;
          }

          thead {
            display: table-header-group;
          }

          tr {
            break-inside: avoid;
          }

          th,
          td {
            padding: 6px 10px;
            text-align: start;
            vertical-align: middle;
            border-block-end: 1px solid var(--border);
          }

          th {
            font-size: 10px;
            font-weight: 700;
            color: var(--text);
            border-block-end: 1px solid var(--rule);
            white-space: nowrap;
          }

          th:first-child,
          td:first-child {
            padding-inline-start: 4px;
          }

          th:last-child,
          td:last-child {
            padding-inline-end: 4px;
          }

          th.num,
          td.num {
            text-align: end;
            font-variant-numeric: tabular-nums;
            white-space: nowrap;
          }

          .sheet-no {
            inline-size: 1%;
            white-space: nowrap;
            font-variant-numeric: tabular-nums;
          }

          td.sheet-no {
            font-weight: 600;
          }

          .util {
            display: inline-flex;
            align-items: center;
            gap: 6px;
          }

          /* An outlined gauge filled solid black, so it reads in mono. */
          .util-bar {
            display: inline-block;
            inline-size: 36px;
            block-size: 6px;
            border: 1px solid var(--text);
            overflow: hidden;
          }

          .util-bar span {
            display: block;
            block-size: 100%;
            background: var(--text);
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          ${css}
        </style>
      </head>
      <body>
        <main class="page">
          <header class="header">
            <div>
              <span class="brand">Kenzap Nesting</span>
              <h1>${escapeHtml(title)}</h1>
            </div>
            <dl class="meta">
              <dt>${escapeHtml(t('report.job'))}</dt><dd>${escapeHtml(jobName || '—')}</dd>
              <dt>${escapeHtml(t('report.generated'))}</dt><dd>${escapeHtml(formatDateTime())}</dd>
            </dl>
          </header>
          ${body}
        </main>
      </body>
    </html>
  `;
}

async function withPreparedPrintWindow(html, work) {
  const printWindow = new BrowserWindow({
    show: false,
    width: 1280,
    height: 1660,
    backgroundColor: '#ffffff',
  });

  try {
    await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await printWindow.webContents.executeJavaScript(`
      new Promise(resolve => {
        const done = () => requestAnimationFrame(() => requestAnimationFrame(resolve));
        if (document.fonts && document.fonts.ready) {
          document.fonts.ready.then(done).catch(done);
        } else {
          done();
        }
      });
    `);
    return await work(printWindow);
  } finally {
    if (!printWindow.isDestroyed()) printWindow.destroy();
  }
}

async function printReportHtml(html) {
  return withPreparedPrintWindow(html, printWindow => new Promise((resolve, reject) => {
    printWindow.webContents.print(
      {
        silent: false,
        printBackground: true,
      },
      (success, errorType) => {
        if (success) {
          resolve({ success: true });
          return;
        }
        if (/cancel/i.test(String(errorType || ''))) {
          resolve({ success: true, canceled: true });
          return;
        }
        reject(new Error(errorType || t('export.printFailed')));
      }
    );
  }));
}

function registerExportReportIpc() {
  ipcMain.handle('print-sheets-report', async (event, {
    report,
    jobName,
    sheetMaterial,
    measurementSystem: measurementPreference,
    cutCost: costSettings = {},
    strips = [],
  }) => {
    try {
      const measurementSystem = resolveMeasurementSystem(measurementPreference);
      const normalizedStrips = (Array.isArray(strips) ? strips : []).map((strip, index) => ({
        // A printed subset keeps each sheet's number in the nest.
        sheetNumber: Number(strip.sheet_number) >= 1 ? Number(strip.sheet_number) : index + 1,
        sheetWidth: Number(strip.strip_height) || 0,
        sheetLength: Number(strip.sheet_width ?? strip.strip_width) || 0,
        parts: Math.max(0, Number(strip.item_count) || 0),
        material: localMaterial(String(strip.material || sheetMaterial || '').trim()) || '—',
        density: Number(strip.density),
        estimatedCutLengthMm: strip.estimatedCutLengthMm,
        estimatedPierces: strip.estimatedPierces,
        cut: {
          cutSpeed: Number(strip.cut?.cutSpeed),
          pierceTime: Math.max(0, Number(strip.cut?.pierceTime) || 0),
          passes: Math.max(1, Math.trunc(Number(strip.cut?.passes)) || 1),
        },
        // Cut time per layer, when one speed doesn't say it all.
        cutLayers: Array.isArray(strip.cutLayers) && strip.cutLayers.length ? strip.cutLayers.map(layer => ({
          name: String(layer.name || ''),
          cutSpeed: Number(layer.cutSpeed),
          pierceTime: Math.max(0, Number(layer.pierceTime) || 0),
          passes: Math.max(1, Math.trunc(Number(layer.passes)) || 1),
          minutes: Number.isFinite(layer.minutes) ? layer.minutes : NaN,
        })) : null,
      }));
      for (const strip of normalizedStrips) {
        strip.cutMinutes = strip.cutLayers
          ? strip.cutLayers.reduce((sum, layer) => sum + layer.minutes, 0)
          : cutMinutes(strip.estimatedCutLengthMm, strip.estimatedPierces, strip.cut);
        if (!Number.isFinite(strip.cutMinutes)) strip.cutMinutes = null;
      }

      if (!normalizedStrips.length) {
        return { success: false, error: t('report.noSheets') };
      }

      const densities = normalizedStrips
        .map(strip => strip.density)
        .filter(value => Number.isFinite(value) && value > 0);

      const summary = {
        sheetCount: normalizedStrips.length,
        totalParts: normalizedStrips.reduce((sum, strip) => sum + strip.parts, 0),
        avgUtilization: densities.length
          ? densities.reduce((sum, value) => sum + value, 0) / densities.length
          : null,
        totalLengthMm: normalizedStrips.reduce((sum, strip) => sum + (strip.sheetLength || 0), 0),
        estimatedCutLengthMm: normalizedStrips.every(strip => Number.isFinite(strip.estimatedCutLengthMm))
          ? normalizedStrips.reduce((sum, strip) => sum + strip.estimatedCutLengthMm, 0) : null,
      };
      summary.pierces = normalizedStrips.every(strip => Number.isFinite(strip.estimatedPierces))
        ? normalizedStrips.reduce((sum, strip) => sum + strip.estimatedPierces, 0) : null;
      const rates = {
        machine: String(costSettings.machine || '').trim(),
        machineRate: Number(costSettings.machineRate),
        costCurrency: COST_CURRENCIES.includes(costSettings.costCurrency) ? costSettings.costCurrency : '',
      };
      summary.cutMinutes = normalizedStrips.every(strip => Number.isFinite(strip.cutMinutes))
        ? normalizedStrips.reduce((sum, strip) => sum + strip.cutMinutes, 0) : null;
      const reportJobName = String(jobName || '').trim() || t('report.defaultJob');

      // Prices go only into the estimate the user picked, and only when it
      // carries the explicit consent flag and a usable rate.
      const estimate = report === 'estimate' && costSettings.includeCost === true &&
        normalizedStrips.every(strip => strip.cut.cutSpeed > 0) && rates.machineRate > 0;
      let html;
      if (estimate) {
        for (const strip of normalizedStrips) {
          strip.cutCost = cutCost(strip.cutMinutes, rates.machineRate);
        }
        summary.cutCost = cutCost(summary.cutMinutes, rates.machineRate);
        html = buildEstimateHtml({
          jobName: reportJobName, strips: normalizedStrips, summary, rates, measurementSystem,
        });
      } else {
        html = buildReportHtml({
          jobName: reportJobName, strips: normalizedStrips, summary, measurementSystem,
        });
      }

      return await printReportHtml(html);
    } catch (error) {
      return { success: false, error: error.message };
    }
  });
}

module.exports = {
  registerExportReportIpc,
};
