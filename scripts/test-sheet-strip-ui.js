'use strict';
// Run with Electron: the sheet previews in the footer, on the app's own styles
// with the real canvas view, drawing SVGs in the solver's format.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
let win;
const evaluate = script => win.webContents.executeJavaScript(script);
async function until(script, message) {
  for (let i = 0; i < 100; i++) {
    if (await evaluate(script)) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail(`${message}: ${script}`);
}

app.whenReady().then(async () => {
  win = new BrowserWindow({ show: false, width: 900, height: 600, webPreferences: { backgroundThrottling: false } });
  await win.loadURL('data:text/html;charset=utf-8,<!doctype html><body></body>');
  await win.webContents.insertCSS(read('renderer/styles.css'));
  await evaluate(`document.body.innerHTML = '<div id="canvasArea" style="width:900px;height:500px"></div>'
    + '<div class="canvas-footer"><div class="canvas-tabs" id="canvasTabs"></div><div class="canvas-statusbar"><span id="nestStats"></span></div></div>'; 0`);
  for (const file of ['shared/units.js', 'shared/cutout-packages.js', 'renderer/utils/part-colors.js',
    'renderer/views/canvas-view.js', 'renderer/views/sheet-strip.js', 'renderer/views/status-info.js']) await evaluate(`${read(file)}\n;0`);
  await evaluate(`
    window.strings = ${JSON.stringify(JSON.parse(read('shared/locales/en/translation.json')))};
    window.NestI18n = { t: (key, options = {}) => {
      const find = k => k.split('.').reduce((o, part) => o?.[part], strings);
      return (find(key) || find(key + (options.count === 1 ? '_one' : '_other')) || key).replace(/{{(\\w+)}}/g, (_, name) => options[name]);
    } };
    // One 100 x 100 part at each position of a 400 x 200 sheet, y up.
    window.solverSvg = spots => '<svg viewBox="0 0 400 200" xmlns="http://www.w3.org/2000/svg"><g id="container_0"><path d="M0,0 L400,0 L400,200 L0,200 z" fill="#D3D3D3" stroke="black" stroke-width="1"/></g>'
      + '<g id="items"><defs><g id="item_0"><path d="M0,0 L100,0 L100,100 L0,100 z" fill="#7A7A7A" fill-opacity="0.5" fill-rule="nonzero" stroke="black" stroke-width="1"/></g></defs>'
      + spots.map(([x, y]) => '<use href="#item_0" transform="translate(' + x + ' ' + y + '), rotate(0)"><title>item</title></use>').join('') + '</g></svg>';
    window.sheet = spots => ({ svg: solverSvg(spots), svg_path: 's', sheet_width_mode: 'fixed', sheet_width: 400, strip_width: 400,
      strip_height: 200, sheet_margin: 0, item_count: spots.length, density: spots.length / 8 });
    window.state = { settings: { measurementSystem: 'metric' }, files: [], status: 'done', zoom: 1, activeStripIndex: 0,
      sheets: [{ width: 400, height: 200, widthMode: 'fixed' }], nestResult: { strips: [sheet([[0, 0]]), sheet([[0, 0], [300, 100]])] } };
    window.node = id => document.getElementById(id) || Object.assign(document.createElement('div'), { id });
    window.dom = Object.fromEntries(['canvasArea', 'canvasTabs', 'nestStats', 'viewport', 'svgContainer', 'emptyState', 'sheetDimensionBadge',
      'zoomLabel', 'zoomIn', 'zoomOut', 'fitView', 'previousSheet', 'nextSheet'].map(id => [id, node(id)]));
    window.canvasView = NestCanvasView.createCanvasView({ state, dom, getCurrentNestingSettings: () => state.settings, setNestStatsTone() {}, syncViewportEmptyState() {} });
    window.paints = 0;
    window.sheetStripApi = NestSheetStrip.createSheetStrip({ state, dom, getSettings: () => state.settings,
      canvasView: { ...canvasView, stripPreviewSvg: index => { paints++; return canvasView.stripPreviewSvg(index); } } });
    sheetStripApi.bind();
    window.statusInfoApi = NestStatusInfo.createStatusInfo({ dom });
    canvasView.renderTabs(); canvasView.showNestResult(0);
    window.tabs = () => [...document.querySelectorAll('.canvas-tab')];
    // Which quarters of the preview hold a part: left/right column, top/bottom row.
    window.drawn = (canvas, spots = [[.12, .75], [.88, .25], [.5, .5]]) => canvas.width ? spots.map(([x, y]) =>
      canvas.getContext('2d').getImageData(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1).data[3] > 60) : null;
    window.look = index => JSON.stringify(drawn(tabs()[index].querySelector('canvas')));
    0`);

  await until("look(0) === '[true,false,false]'", 'sheet 1 shows its part at the bottom left');
  await until("look(1) === '[true,true,false]'", 'sheet 2 shows both parts');
  assert.deepEqual(await evaluate("tabs().map(tab => [tab.textContent, tab.getAttribute('aria-label'), tab.getAttribute('aria-current')])"), [
    ['1', 'Sheet 1, 1 part placed, Utilization: 12.5%', 'true'],
    ['2', 'Sheet 2, 2 parts placed, Utilization: 25.0%', null],
  ]);
  assert.deepEqual(await evaluate("(({ width, height }) => [width, height])(tabs()[0].querySelector('canvas').getBoundingClientRect())"), [44, 22], 'the preview has the shape of the sheet');
  assert.deepEqual(await evaluate(`[[6000, 1000], [500, 1000], [0, 0]].map(([width, height]) => Object.values(NestSheetStrip.fitSize({ width, height }, { width: 60, height: 22 })))`),
    [[60, 10], [11, 22], [44, 22]]);

  // The status line leaves the sheet's position and size to its info icon.
  const info = "document.querySelector('.stats-info')", facts = "document.querySelector('.stats-card')";
  // Rendered text: what is hidden does not count.
  const line = () => evaluate('nestStats.innerText.trim()');
  assert.equal(await line(), '1 part placed', 'the percentage is left to the small sheet');
  const fill = "document.querySelector('.stats-gauge > span')?.style.height";
  assert.equal(await evaluate(fill), '12.5%', 'the small sheet shows how full the sheet is');
  assert.equal(await evaluate(`${info}.getAttribute('aria-label')`), 'Sheet 1 of 2, Utilization: 12.5%, Sheet size: 200 × 400 mm, Total Parts: 3, Shared edges (total): unavailable');
  await evaluate("document.querySelector('.stats-gauge').dispatchEvent(new PointerEvent('pointerenter')); 0");
  const cards = () => evaluate("[...document.querySelectorAll('.part-tooltip.visible')].map(el => el.textContent).join()");
  assert.equal(await cards(), 'Utilization: 12.5%');
  await evaluate("document.querySelector('.stats-gauge').dispatchEvent(new PointerEvent('pointerleave')); 0");
  // A run's previews keep the small sheet. They redraw the line all the time:
  // the percentage must stay open under a resting pointer.
  await evaluate("state.status = 'running'; state.nestResult.is_preview = true; window.dispatchEvent(new Event('nest-status-changed')); canvasView.refreshStats(); 0");
  assert.equal(await line(), 'Preview · 1 part placed');
  assert.equal(await evaluate(fill), '12.5%');
  const at = await evaluate("(({ left, top, width, height }) => ({ x: Math.round(left + width / 2), y: Math.round(top + height / 2) }))(document.querySelector('.stats-gauge').getBoundingClientRect())");
  win.webContents.sendInputEvent({ type: 'mouseMove', ...at });
  await until("document.querySelector('.part-tooltip.visible')?.textContent === 'Utilization: 12.5%'", 'the pointer opens the percentage');
  assert.deepEqual(await evaluate(`(async () => {
    const seen = new Set();
    for (let i = 0; i < 12; i++) {
      state.nestResult.strips[0].density = (i % 2 ? 1 : 2) / 8;
      canvasView.refreshStats();
      for (let frame = 0; frame < 3; frame++) {
        await new Promise(requestAnimationFrame);
        seen.add([...document.querySelectorAll('.part-tooltip.visible')].map(el => el.textContent).join() || 'closed');
      }
    }
    return [...seen].sort();
  })()`), ['Utilization: 12.5%', 'Utilization: 25.0%'], 'it follows the run without closing');
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 5 });
  await until("!document.querySelector('.part-tooltip.visible')", 'and closes when the pointer leaves');
  await evaluate("state.status = 'done'; state.nestResult.is_preview = false; window.dispatchEvent(new Event('nest-status-changed')); canvasView.refreshStats(); 0");
  assert.equal(await line(), '1 part placed');
  await evaluate(`${info}.dispatchEvent(new PointerEvent('pointerenter')); 0`);
  assert.deepEqual(await evaluate(`[${facts}.classList.contains('visible'), ${facts}.getBoundingClientRect().right <= innerWidth - 7]`), [true, true]);
  await evaluate("nestStats.textContent = 'A part does not fit'; 0");
  assert.deepEqual(await evaluate(`[${info}, ${facts}.classList.contains('visible'), document.querySelector('.stats-gauge')]`), [null, false, null], 'other messages have no info icon or gauge');
  await evaluate('state.nestResult.strips[0].density = null; canvasView.refreshStats(); 0');
  assert.equal(await evaluate("document.querySelector('.stats-gauge')"), null, 'no gauge without a known utilization');
  await evaluate('state.nestResult.strips[0].density = 1 / 8; canvasView.refreshStats(); canvasView.refreshStats(); 0');
  assert.equal(await evaluate("document.querySelectorAll('.stats-gauge').length"), 1);
  assert.equal(await evaluate(`!!${info}`), true);

  assert.equal(await evaluate("Math.round(nestStats.getBoundingClientRect().right - document.querySelector('.canvas-footer').getBoundingClientRect().right)"), -12, 'the figures end at the edge');

  // Same content: nothing is drawn again, and buttons stay.
  await evaluate('window.first = tabs()[0]; window.paintsBefore = paints; canvasView.renderTabs(); canvasView.showNestResult(0); 0');
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.deepEqual(await evaluate('[paints - paintsBefore, tabs()[0] === first]'), [0, true]);

  // A moved part shows, on that sheet only.
  await evaluate('state.nestResult.strips[1] = sheet([[300, 100]]); canvasView.renderTabs(); 0');
  await until("look(1) === '[false,true,false]'", 'the preview follows the layout');
  assert.equal(await evaluate('paints - paintsBefore'), 1);
  // A sheet with the same layout copies the drawing.
  await evaluate('state.nestResult.strips.push({ ...state.nestResult.strips[1] }); canvasView.renderTabs(); 0');
  await until("tabs().length === 3 && look(2) === '[false,true,false]'", 'an equal sheet is drawn');
  assert.equal(await evaluate('paints - paintsBefore'), 1);
  // Queued sheets are blank instead of borrowing a drawing.
  await evaluate('state.nestResult.strips[2] = { state: "queued", is_preview: true }; canvasView.renderTabs(); 0');
  await until("look(2) === '[false,false,false]'", 'a queued sheet is blank');

  // Hover details, clicks and keyboard focus.
  const card = "document.querySelector('.sheet-card')";
  await evaluate("tabs()[1].dispatchEvent(new PointerEvent('pointerover', { bubbles: true })); 0");
  await until(`${card}?.classList.contains('visible')`, 'hovering shows the details');
  assert.deepEqual(await evaluate(`[...${card}.children].slice(1).map(el => el.textContent)`), ['Sheet 2', '1 part placed · Utilization: 12.5%']);
  assert.deepEqual(await evaluate(`drawn(${card}.querySelector('canvas'))`), [false, true, false]);
  assert.equal(await evaluate(`(() => { const a = ${card}.getBoundingClientRect(), b = tabs()[1].getBoundingClientRect(); return a.left >= 8 && a.bottom < b.top; })()`), true, 'the card stays in the window, above the strip');
  await evaluate("tabs()[0].dispatchEvent(new PointerEvent('pointerover', { bubbles: true })); 0");
  await until(`${card}.children[1].textContent === 'Sheet 1'`, 'it follows the pointer');
  assert.deepEqual(await evaluate(`drawn(${card}.querySelector('canvas'))`), [true, false, false]);
  await evaluate("canvasTabs.dispatchEvent(new PointerEvent('pointerleave')); 0");
  assert.equal(await evaluate(`${card}.classList.contains('visible')`), false);
  await evaluate('tabs()[1].click(); 0');
  assert.deepEqual(await evaluate("[state.activeStripIndex, tabs().map(tab => tab.getAttribute('aria-current')), svgContainerIndex = dom.svgContainer.dataset.activeIndex]"), [1, [null, 'true', null], '1']);

  // A long job: sheets out of view wait, and the wheel scrolls.
  await evaluate(`window.paintsBefore = paints; state.nestResult.strips = Array.from({ length: 60 }, (_, i) => sheet([[i * 5, 0]])); canvasView.renderTabs(); 0`);
  await until('paints > paintsBefore + 5', 'previews in view are drawn');
  await new Promise(resolve => setTimeout(resolve, 900));
  assert.ok(await evaluate('paints - paintsBefore') < 40, 'sheets far out of view are not drawn yet');
  await evaluate("canvasTabs.scrollLeft = 0; canvasTabs.dispatchEvent(new WheelEvent('wheel', { deltaY: 5000, bubbles: true, cancelable: true })); 0");
  assert.ok(await evaluate('canvasTabs.scrollLeft') > 500);
  await until('tabs()[59].querySelector("canvas").width > 0', 'the last sheet is drawn once in view');
  assert.equal(await evaluate('nestStats.scrollWidth <= nestStats.clientWidth'), true, 'the strip leaves room for the figures');

  await evaluate('state.nestResult = null; canvasView.renderTabs(); 0');
  assert.equal(await evaluate('tabs().length'), 0);
  console.log('Sheet strip: previews, updates, reuse, hover details, selection, status details and long jobs passed.');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
