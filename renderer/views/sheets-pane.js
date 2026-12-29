'use strict';

/**
 * The Sheets sidebar. Two kinds of sheet, listed in cutting order:
 *
 *  - sheets on hand (views/sheet-stock.js): each with a quantity, used
 *    first. Next to an automatic sheet they fold into one "N sheets first"
 *    group above it; without one they are the whole, flat list.
 *  - the automatic sheet (state.sheets[0]): as many as the nest needs.
 *
 * The header "+" adds a sheet on hand (by size or from a DXF); with no
 * sheet at all it opens the automatic sheet's dialog, as it always has.
 */
(function defineSheetsPane(globalScope) {
  const CHEVRON = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M3.5 2 6.5 5l-3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const PLUS = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M5 1v8M1 5h8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  const RECT = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><rect x="1.5" y="3" width="11" height="8" rx="1.2" stroke="currentColor" stroke-width="1.3"/></svg>';

  function createSheetsPane({ state, dom, schedulePersistJobState, getOpenSheetEditor, renderTabs, getStock = () => null }) {
    const t = globalScope.NestI18n.t;
    const { resolveMeasurementSystem, unitLabel, formatLength, formatDimensions } = globalScope.NestUnits;
    const escapeHtml = globalScope.NestHelpers.escapeHtml;
    const byId = id => document.getElementById(id);
    let bound = false;

    function automaticRow(s, measurementSystem) {
      const widthLabel = s.widthMode === 'unlimited'
        ? `${formatLength(s.height, { system: measurementSystem, includeUnit: false })} × ${t('sheet.unlimited')} ${unitLabel(measurementSystem)}`
        : formatDimensions(s.height, s.width, { system: measurementSystem });
      const modeLabel = s.widthMode === 'unlimited'
        ? t('sheet.continuousStrip')
        : s.widthMode === 'max'
          ? t('sheet.lengthCapped')
          : t('sheet.fixedMode');
      const li = document.createElement('li');
      li.className = 'sheet-item';
      li.innerHTML = `
        <div class="sheet-icon">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <rect x="1" y="2" width="12" height="10" rx="1.5" stroke="#4fcf8e" stroke-width="1.5"/>
          </svg>
        </div>
        <div class="sheet-info">
          <div class="sheet-dims">${widthLabel}</div>
          <div class="sheet-material">${s.material ? escapeHtml(globalScope.NestUnits.localMaterial(s.material)) + ' · ' : ''}${modeLabel}</div>
        </div>`;
      li.addEventListener('click', () => {
        const openSheetEditor = getOpenSheetEditor();
        if (openSheetEditor) openSheetEditor(s.id);
      });
      return li;
    }

    function stockRow(sheet, stockApi, { flat }) {
      const li = document.createElement('li');
      li.className = `stock-item${flat ? ' is-flat' : ''}`;
      const dims = stockApi.sheetLabel(sheet);
      const label = sheet.kind === 'dxf' ? `${dims} · ${sheet.name || 'DXF'}` : dims;
      const icon = sheet.kind === 'dxf' ? globalScope.NestSheetStock.thumbnailSvg(sheet, 14) : RECT;
      // The count uses the Parts sidebar's stepper. It sits beside the row's
      // button, not inside it: a button can't hold other controls.
      li.innerHTML = `
        <div class="stock-item-row">
          <button type="button" class="stock-item-btn" title="${escapeHtml(label)}">
            <span class="stock-item-icon">${icon}</span>
            <span class="stock-item-label">${escapeHtml(label)}</span>
          </button>
          ${globalScope.NestQtyStepper.markup(sheet.quantity)}
        </div>`;
      li.querySelector('.stock-item-btn').addEventListener('click', () => stockApi.openEditor(sheet.id));
      globalScope.NestQtyStepper.bind(li, {
        get: () => stockApi.quantityOf(sheet.id),
        // In place, without rebuilding the list, so − and + stay under the
        // pointer through hold-to-repeat; the group heading follows.
        set: qty => {
          stockApi.setQuantity(sheet.id, qty);
          const count = dom.sheetList.querySelector('.stock-toggle-count');
          if (count) count.textContent = t('stock.first', { count: stockApi.copiesInUse() });
        },
        label: t('stock.quantity'),
      });
      return li;
    }

    function separator() {
      const li = document.createElement('li');
      li.className = 'sheet-sep';
      li.setAttribute('role', 'presentation');
      return li;
    }

    // ── Header menus ───────────────────────────────────────────

    function closeMenus() {
      [['sheetAddMenu', dom.addSheetBtn], ['stockMaterialMenu', byId('stockMaterialBtn')]].forEach(([id, trigger]) => {
        const menu = byId(id);
        if (menu) menu.hidden = true;
        trigger?.setAttribute('aria-expanded', 'false');
      });
    }

    function openMenu(menu, trigger) {
      const wasOpen = !menu.hidden;
      closeMenus();
      if (wasOpen) return;
      menu.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      // Fixed, under its trigger, so the sidebar section doesn't clip it:
      // the add menu ends at the "+", the material menu starts at its label.
      const anchor = trigger.getBoundingClientRect();
      const width = menu.offsetWidth;
      const rtl = document.documentElement.dir === 'rtl';
      const endAligned = trigger === dom.addSheetBtn ? !rtl : rtl;
      const left = endAligned ? anchor.right - width : anchor.left;
      menu.style.left = `${Math.max(8, Math.min(globalScope.innerWidth - width - 8, left))}px`;
      menu.style.top = `${anchor.bottom + 6}px`;
      menu.querySelector('[role^="menuitem"]:not([hidden])')?.focus();
    }

    // The "+" always opens the menu: the automatic sheet by size or
    // unlimited (with one already there, each opens it in that mode), then
    // a sheet on hand from DXF, under "Use first" next to an automatic sheet.
    function onAddClick() {
      const stockApi = getStock();
      // "Use first" heads the sheets with a count, which next to an automatic
      // sheet are used before it. Sheets on hand need the stock view; without
      // it only the automatic sheet is offered.
      const heading = byId('sheetAddMenuHeading');
      if (heading) heading.hidden = !state.sheets.length || !stockApi;
      byId('sheetAddMenu').querySelectorAll('[data-stock-add]').forEach(item => { item.hidden = !stockApi; });
      openMenu(byId('sheetAddMenu'), dom.addSheetBtn);
    }

    // The header trash, as for parts: the automatic sheet and the listed
    // sheets on hand go. Sheets on hand are kept between jobs, so removing
    // them asks first; the automatic sheet alone goes at once.
    async function removeAllSheets() {
      closeMenus();
      const stockApi = getStock();
      const onHand = stockApi ? stockApi.sheetsInUse().map(sheet => sheet.id) : [];
      if (!state.sheets.length && !onHand.length) return;
      if (onHand.length && !globalScope.confirm(t('canvas.removeAllSheetsConfirm'))) return;
      if (state.sheets.length) {
        // As removing it in its dialog: a list left with sheets on hand
        // keeps showing the material the automatic sheet had.
        state.stockMaterial = state.sheets[0].material || '';
        state.sheets = [];
        schedulePersistJobState();
      }
      if (onHand.length) await stockApi.removeSheets(onHand);
      renderSheets();
    }

    function renderMaterialMenu(stockApi) {
      const menu = byId('stockMaterialMenu');
      if (!menu) return;
      const current = stockApi.currentMaterial();
      menu.innerHTML = stockApi.materials().map(material => {
        const checked = globalScope.NestSheetStock.sameMaterial(material, current);
        return `<button type="button" class="sheet-menu-item" role="menuitemradio" aria-checked="${checked}" data-material="${escapeHtml(material)}">
            <span>${escapeHtml(globalScope.NestUnits.localMaterial(material) || t('sheet.noMaterial'))}</span>
          </button>`;
      }).join('');
    }

    function onMenuKeydown(event) {
      const menu = event.currentTarget;
      const items = [...menu.querySelectorAll('[role^="menuitem"]:not([hidden])')];
      const index = items.indexOf(document.activeElement);
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenus();
        (menu.id === 'sheetAddMenu' ? dom.addSheetBtn : byId('stockMaterialBtn'))?.focus();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        items[(index + step + items.length) % items.length]?.focus();
      } else if (event.key === 'Tab') {
        closeMenus();
      }
    }

    function bindOnce() {
      if (bound) return;
      bound = true;
      dom.addSheetBtn?.addEventListener('click', onAddClick);
      byId('sheetsEmpty')?.addEventListener('click', onAddClick);
      byId('clearSheetsBtn')?.addEventListener('click', removeAllSheets);
      byId('sheetAddMenu')?.addEventListener('click', event => {
        const mode = event.target.closest('[data-sheet-mode]')?.dataset.sheetMode;
        if (mode) {
          closeMenus();
          getOpenSheetEditor()?.(null, { mode });
          return;
        }
        const kind = event.target.closest('[data-stock-add]')?.dataset.stockAdd;
        if (!kind) return;
        closeMenus();
        const stockApi = getStock();
        if (kind === 'dxf') stockApi?.importDxf();
        else stockApi?.openBySize();
      });
      byId('stockMaterialBtn')?.addEventListener('click', () => {
        const stockApi = getStock();
        if (!stockApi) return;
        renderMaterialMenu(stockApi);
        openMenu(byId('stockMaterialMenu'), byId('stockMaterialBtn'));
      });
      byId('stockMaterialMenu')?.addEventListener('click', event => {
        const item = event.target.closest('[data-material]');
        if (!item) return;
        closeMenus();
        getStock()?.setMaterial(item.dataset.material);
        byId('stockMaterialBtn')?.focus();
      });
      ['sheetAddMenu', 'stockMaterialMenu'].forEach(id => byId(id)?.addEventListener('keydown', onMenuKeydown));
      // A click anywhere else closes the menus.
      document.addEventListener?.('pointerdown', event => {
        if (!event.target.closest?.('.sheet-menu, #addSheetBtn, #sheetsEmpty, #stockMaterialBtn')) closeMenus();
      });
      globalScope.addEventListener?.('blur', closeMenus);
      globalScope.addEventListener?.('resize', closeMenus);
    }

    // Rebuilds the sheets sidebar from state and keeps the canvas tabs in sync.
    function renderSheets() {
      bindOnce();
      globalScope.dispatchEvent(new CustomEvent('nest-sheets-changed'));
      const stockApi = getStock();
      const automatic = state.sheets[0] || null;
      const onHand = stockApi ? stockApi.sheetsInUse() : [];
      const measurementSystem = resolveMeasurementSystem(state.settings?.measurementSystem);
      dom.sheetList.innerHTML = '';

      const clearBtn = byId('clearSheetsBtn');
      if (clearBtn) clearBtn.disabled = !automatic && !onHand.length;
      const empty = byId('sheetsEmpty');
      if (empty) empty.hidden = !!automatic || onHand.length > 0;
      if (dom.addSheetBtn) {
        dom.addSheetBtn.style.visibility = 'visible';
        dom.addSheetBtn.disabled = false;
        dom.addSheetBtn.setAttribute('aria-haspopup', 'menu');
      }

      // Without an automatic sheet, the header names the material of the
      // listed sheets and switches between the materials on hand.
      const materialBtn = byId('stockMaterialBtn');
      if (materialBtn) {
        const showMaterial = !!stockApi?.FILTER_BY_MATERIAL && !automatic && state.stockSheets?.length > 0;
        materialBtn.hidden = !showMaterial;
        if (showMaterial) {
          const material = globalScope.NestUnits.localMaterial(stockApi.currentMaterial());
          materialBtn.textContent = material || t('sheet.noMaterial');
          materialBtn.setAttribute('aria-label', t('stock.materialLabel', { material: material || t('sheet.noMaterial') }));
        }
      }

      if (automatic && onHand.length) {
        const open = stockApi.isExpanded();
        const group = document.createElement('li');
        group.className = 'stock-group';
        group.innerHTML = `<button type="button" class="stock-toggle" aria-expanded="${open}">
            <span class="stock-toggle-chevron">${CHEVRON}</span>
            <span class="stock-toggle-count">${escapeHtml(t('stock.first', { count: stockApi.copiesInUse() }))}</span>
          </button>`;
        group.querySelector('button').addEventListener('click', () => {
          stockApi.setExpanded(!open);
          renderSheets();
        });
        dom.sheetList.appendChild(group);
        if (open) onHand.forEach(sheet => dom.sheetList.appendChild(stockRow(sheet, stockApi, { flat: false })));
        dom.sheetList.appendChild(separator());
        dom.sheetList.appendChild(automaticRow(automatic, measurementSystem));
      } else if (automatic) {
        dom.sheetList.appendChild(automaticRow(automatic, measurementSystem));
      } else if (onHand.length) {
        onHand.forEach(sheet => dom.sheetList.appendChild(stockRow(sheet, stockApi, { flat: true })));
        dom.sheetList.appendChild(separator());
        const li = document.createElement('li');
        li.className = 'stock-fill-rest';
        li.innerHTML = `<button type="button" class="stock-fill-rest-btn">${PLUS}<span>${escapeHtml(t('stock.automatic'))}</span></button>`;
        // Opens at the size of the last sheet by size in the list (a DXF
        // sheet's outline isn't a size to repeat).
        const lastBySize = [...onHand].reverse().find(sheet => sheet.kind === 'size');
        li.querySelector('button').addEventListener('click', () => getOpenSheetEditor()?.(null, {
          size: lastBySize ? { width: lastBySize.width, height: lastBySize.height } : null,
        }));
        dom.sheetList.appendChild(li);
      }
      renderTabs();
    }

    return { renderSheets, closeMenus };
  }

  globalScope.NestSheetsPane = { createSheetsPane };
})(window);
