'use strict';
// Run with Electron: the cut toolbar on the app's own markup and styles, with
// the real layout editor and the real shared edge finder.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { removeSharedEdges } = require('../main/utils/dxf-shared-edges');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('renderer/index.html');
const between = (from, to) => {
  const start = html.indexOf(from), end = html.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} is in index.html`);
  return html.slice(start, end);
};
let win;
const evaluate = script => win.webContents.executeJavaScript(script);
// Resizes reach the page with a drawn frame, which can be late on a busy machine.
const settle = () => evaluate(`new Promise(resolve => setTimeout(
  () => requestAnimationFrame(() => requestAnimationFrame(resolve)), 60))`);

// Two 40 × 20 parts at the given positions, through the exporter's finder.
function shared(positions) {
  const corners = [[0, 0], [40, 0], [40, 20], [0, 20]];
  const { removedLengthMm, segments, near } = removeSharedEdges(positions.map(([x, y], owner) => ({
    owner, rotation: 0, tx: x + 10, ty: y + 10, outerContour: corners.map(([a, b]) => [a + x + 10, b + y + 10]),
    entity: { type: 'LWPOLYLINE', closed: true, vertices: corners.map(([a, b]) => ({ x: a, y: b })) },
  })), { transformPoint: (p, _r, tx, ty) => ({ x: p.x + tx, y: p.y + ty }), signature: () => '', measureOnly: true });
  const flat = ([a, b]) => [a.x, a.y, b.x, b.y];
  return { lengthMm: removedLengthMm, segments: segments.map(flat), near: near.map(({ segment, gap }) => ({ segment: flat(segment), gap })) };
}

app.whenReady().then(async () => {
  win = new BrowserWindow({ show: false, width: 1100, height: 700, webPreferences: { backgroundThrottling: false } });
  await win.loadURL('data:text/html;charset=utf-8,<!doctype html><body></body>');
  await win.webContents.insertCSS(read('renderer/styles.css'));
  await evaluate(`document.body.innerHTML = ${JSON.stringify(between('<header class="topbar"', '<div class="topbar-right">')
    + '</header>' + between('<div class="canvas-toolbar">', '<div class="canvas-viewport" id="viewport">')
    + '<div class="canvas-viewport" id="viewport" style="height:400px"><button id="layoutEdit-rotationHandle" hidden></button><div id="svgContainer"></div></div><div id="nestStats"></div>' + between('<div class="canvas-hint"', '<div class="canvas-footer">'))};0`);
  for (const file of ['node_modules/@flatten-js/core/dist/main.umd.js', 'shared/units.js', 'shared/cutout-packages.js',
    'shared/placement-editor.js', 'renderer/views/placement-editor.js', 'renderer/views/cam-panels.js', 'renderer/views/cam-toolbar.js']) {
    await evaluate(`${read(file)}\n;0`);
  }
  await evaluate(`
    window.strings = ${JSON.stringify(JSON.parse(read('shared/locales/en/translation.json')))};
    window.NestI18n = { t: (key, options = {}) => ([key, key + '_other'].map(k => k.split('.').reduce((o, k) => o?.[k], strings)).find(Boolean) || key)
      .replace(/{{(\\w+)}}/g, (_, name) => options[name]) };
    window.state = { settings: { measurementSystem: 'metric', removeSharedEdges: false }, status: 'done', nestRunId: 'test',
      activeStripIndex: 0, nestRunPartSpacing: 0, nestResult: { total_shared_edge_length_mm: 20, strips: [1, 2].map(index => ({ index,
        json_path: 'sheet' + index, sheet_width_mode: 'fixed', sheet_width: 300, strip_width: 280, strip_height: 200, sheet_margin: 10,
        item_count: 2, density: 0.1, shared_edge_length_mm: index === 1 ? 20 : 0, svg: 'original' })) } };
    window.positions = [[[20, 20], [60, 20]], [[20, 20], [120, 20]]];
    window.electronAPI = { loadPlacementEditor: async () => ({ success: true, items: { 0: { shape: { data: [[0,0],[40,0],[40,20],[0,20]] } } },
      strips: state.nestResult.strips.map((s, i) => ({ json_path: s.json_path, placements: positions[i].map(translation => ({
        item_id: 0, transformation: { rotation: 0, translation } })) })) }) };
    window.dom = Object.fromEntries(['viewport', 'svgContainer', 'nestStats'].map(id => [id, document.getElementById(id)]));
    window.canvasView = { renderTabs() {}, refreshStats() {}, showNestResult(index) {
      const svg = editor.svgForStrip(state.nestResult.strips[state.activeStripIndex],
        { colors: { background: 'white', sheetStroke: 'gray', partFill: 'lightblue', partStroke: 'blue' } }) || '';
      // As the real canvas: an unchanged drawing stays in place.
      if (svg !== window.shownSvg || !dom.svgContainer.firstChild) dom.svgContainer.innerHTML = window.shownSvg = svg;
      window.dispatchEvent(new CustomEvent('nest-canvas-rendered'));
    } };
    window.requests = []; window.saved = [];
    window.editor = NestPlacementEditorView.createPlacementEditorView({ state, dom, canvasView, measureSharedEdges: async list => list.map(() => 0) });
    editor.bind();
    window.failNext = false;
    NestCamToolbar.createCamToolbar({ state, editor, getSettings: () => state.settings,
      previewCam: async index => (window.plans = (window.plans || 0) + 1, { length: window.cutLength || 10, kerf: window.kerf || 0, narrowCount: window.narrow || 0, leads: [[{x:0,y:0},{x:1,y:0},
        state.nestResult.strips[index].cam?.leadType === 'arc' ? {radius: 2, sweep: 1} : null,
        {sourceIndex: 0, dx: 0, dy: 1, size: 20}]], requestedLeads: 2, nested: 1, missedHoles: [{ x: 30, y: 30, radius: 2, sourceIndex: 0 }],
        bridges: [[{x:60,y:25},{x:60,y:30},{x:70,y:30},{x:70,y:25}]], bridged: [],
        skeleton: { lines: [[{x:150,y:0},{x:150,y:200}]], offcut: { x: 150, y: 0, width: 150, height: 200 } },
        tabs: [], requestedTabs: 2, marks: state.settings.markText === 'number' ? 2 : 1, unmarked: state.settings.markText === 'number' ? [] : [1], unwritable: [], repeats: window.repeats || [], shortened: [0], missedTabs: [1], order: [0, 1].map(sourceIndex => ({ sourceIndex, spot: { x: 50 + sourceIndex * 60, y: 50, radius: 8 } })),
        svg: '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 0"/><path d="M10 40 L20 40"/><path d="M0 0 L300 0"/></svg>',
        kinds: ['cut', 'mark', 'outline'], cuts: [{ sourceIndex: 0, elements: [0] }, { sourceIndex: 1, elements: [] }] }),
      saveSetting: async (key, value) => { state.settings[key] = value; saved.push([key, value]); },
      findSharedEdges: index => new Promise((resolve, reject) => {
        if (failNext) { failNext = false; reject(new Error('expected in this test')); return; }
        requests.push({ index, edits: state.nestResult.strips[index].manual_edits, resolve });
      }) }).bind();
    window.message = () => document.getElementById('layoutEditMessage').textContent;
    window.overlay = () => [...document.querySelectorAll('.shared-cut-line')].map(l => ['x1','y1','x2','y2'].map(k => Number(l.getAttribute(k))));
    window.tool = name => document.querySelector('[data-cam-tool="' + name + '"]');
    window.press = (key, options = {}) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
    0`);
  // Answers the oldest open request as the exporter would for these edits.
  const answer = async moved => {
    const [index, edits] = await evaluate('[requests[0].index, requests[0].edits || null]');
    const positions = moved || (edits ? edits.map(e => e.translation) : (await evaluate('positions'))[index]);
    await evaluate(`requests.shift().resolve(${JSON.stringify(shared(positions))});0`);
    await settle();
    // The other sheets are measured a moment later.
    for (let i = 0; i < 20 && await evaluate('!!state.nestResult.sharedEdgesPending'); i++) await settle();
    await settle();
  };
  const visible = id => evaluate(`getComputedStyle(document.getElementById('${id}')).visibility`);

  assert.deepEqual([await visible('startBtn'), await visible('stopBtn')], ['visible', 'hidden'], 'only Run shows while idle');
  await evaluate(`document.getElementById('stopBtn').disabled = false; document.getElementById('startBtn').click(); window.stops = 0;
    document.getElementById('stopBtn').addEventListener('click', () => { stops++; }); document.getElementById('stopBtn').click(); 0`);
  assert.deepEqual([await visible('startBtn'), await visible('stopBtn')], ['hidden', 'visible'], 'Run turns into Stop');
  assert.equal(await evaluate('stops'), 0, 'a double-click on Run does not stop the run');
  await evaluate('new Promise(resolve => setTimeout(resolve, 520))');
  await evaluate(`document.getElementById('stopBtn').click(); 0`);
  assert.equal(await evaluate('stops'), 1, 'Stop works after that');
  await evaluate(`document.getElementById('stopBtn').disabled = true; 0`);

  const sides = () => evaluate(`[document.getElementById('topbar').classList.contains('is-cutting'),
    document.getElementById('runControls').inert, document.getElementById('camTools').inert]`);
  assert.deepEqual(await sides(), [false, false, true]);
  const row = () => evaluate(`(() => {
    const shown = id => !!document.getElementById(id).offsetParent;
    return { edit: shown('editLayout'), options: shown('layoutEditTools'), zoom: shown('canvasZoom'),
      sheetTop: document.getElementById('viewport').getBoundingClientRect().top };
  })()`);
  const resting = await row();
  assert.deepEqual([resting.edit, resting.options, resting.zoom], [true, false, true]);
  await evaluate(`document.getElementById('editLayout').focus(); document.getElementById('editLayout').click(); 0`);
  await settle();
  assert.deepEqual(await sides(), [true, true, false], 'editing turns the bar to the cut tools');
  assert.deepEqual(await row(), { ...resting, options: true }, 'the sheet stays put');
  const way = () => evaluate("[document.activeElement.id, document.getElementById('editLayout').getAttribute('aria-pressed'), document.getElementById('editLayout').title]");
  assert.deepEqual(await way(), ['editLayout', 'true', 'Done (Esc)'], 'the lit icon leads back out');
  await evaluate("document.getElementById('editLayout').dispatchEvent(new MouseEvent('click', { detail: 2, bubbles: true })); 0");
  assert.equal(await evaluate('editor.isActive()'), true, 'a double-click does not leave again');
  await evaluate("document.getElementById('editLayout').click(); 0");
  await settle();
  assert.deepEqual([await evaluate('editor.isActive()'), ...await way()], [false, 'editLayout', 'false', 'Edit layout']);
  await evaluate("document.getElementById('editLayout').click(); 0");
  await settle();
  const hint = () => evaluate(`(() => { const el = document.getElementById('canvasHint'); return el.classList.contains('is-shown') ? el.textContent : ''; })()`);
  assert.deepEqual([await hint(), await evaluate('message()')], ['Drag to move · Shift+click to select several', ''], 'hints float over the canvas');
  await evaluate(`document.getElementById('viewport').dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true })); 0`);
  assert.equal(await hint(), '', 'the first action clears the hint');
  await evaluate(`tool('move').dispatchEvent(new PointerEvent('pointerenter')); 0`);
  assert.match(await hint(), /Drag to move/, 'hovering the tool shows it again');
  // Tools, the active one included, show their name only when pointed at.
  const names = () => evaluate("[...document.querySelectorAll('.cam-tool > span')].filter(el => getComputedStyle(el).visibility === 'visible').map(el => el.textContent)");
  await evaluate('document.activeElement.blur(); 0');
  assert.deepEqual(await names(), []);
  await new Promise(resolve => setTimeout(resolve, 550)); // the bar has turned
  const middle = name => evaluate("(() => { const r = tool('" + name + "').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()");
  for (const [id, name] of [['move', 'Move'], ['leads', 'Leads']]) {
    win.webContents.sendInputEvent({ type: 'mouseMove', ...await middle(id) });
    await settle();
    assert.deepEqual(await names(), [name], 'hovering names a tool at once');
  }
  assert.deepEqual(await evaluate("[tool('leads').title, tool('leads').querySelector('span').dataset.key, tool('leads').getAttribute('aria-label')]"), ['', 'L', 'Leads']);
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 600 });
  await evaluate(`press('o'); 0`); await settle(); await settle();
  assert.deepEqual([await hint(), await evaluate('message()')], ['File order only; your CAM may reorder paths', 'Parts inside cut-outs go first']);
  await evaluate(`document.getElementById('viewport').dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true })); canvasView.showNestResult(); 0`);
  await settle(); await settle();
  assert.equal(await hint(), '', 'redrawing does not bring it back');
  await evaluate(`press('l'); 0`); await settle();
  assert.equal(await hint(), '');
  await evaluate(`press('m'); 0`);
  assert.equal(await evaluate(`tool('move').getAttribute('aria-pressed')`), 'true');
  for (const name of ['leads', 'tabs', 'marks', 'order', 'more', 'preview']) {
    assert.equal(await evaluate(`!tool('${name}').disabled && !!tool('${name}').querySelector('svg')`), true);
    assert.doesNotMatch(await evaluate(`tool('${name}').getAttribute('aria-label')`), /coming soon/);
  }
  assert.equal(await evaluate('requests.length'), 0, 'nothing is measured for the overlay until it is asked for');

  // Shared cut: found by the exporter, drawn where the parts touch.
  await evaluate(`press('s'); 0`);
  assert.equal(await evaluate('editor.getTool()'), 'shared');
  assert.match(await evaluate('message()'), /Checking/);
  await answer();
  const line = (await evaluate('overlay()'))[0];
  assert.deepEqual([line[0], line[2], ...[line[1], line[3]].sort((a, b) => a - b)], [70, 70, 150, 170], 'the line lies on the common edge');
  assert.equal(await evaluate('message()'), '20 mm cut twice · 20 mm on all sheets');
  assert.equal(await evaluate(`!!document.querySelector('.shared-cut-overlay.is-off')`), true);
  const lineWidths = async width => {
    await evaluate(`(() => { const svg = document.querySelector('#svgContainer svg'); svg.style.width = '${width}px'; svg.style.height = 'auto'; })()`);
    await settle();
    return evaluate(`['line', 'gap'].map(name => { const el = document.querySelector('.shared-cut-' + name); return el && parseFloat(getComputedStyle(el).strokeWidth); })`);
  };
  const [wideLine, wideGap] = await lineWidths(4600), [thinLine] = await lineWidths(300);
  assert.ok(wideLine > wideGap && wideGap > 0, 'an edge cut twice is a double line');
  assert.ok(wideLine > thinLine, `lines get thinner when zoomed out: ${wideLine} > ${thinLine}`);
  await evaluate(`document.getElementById('sharedCutOnce').click(); 0`);
  await settle();
  assert.deepEqual(await evaluate('saved'), [['removeSharedEdges', true]], 'the option is the export setting');
  assert.equal(await evaluate('message()'), '20 mm less to cut · 20 mm on all sheets');
  assert.equal(await evaluate(`document.querySelector('.shared-cut-gap')`), null, 'an edge cut once is a single line');
  assert.equal(await evaluate(`!!document.querySelector('.shared-cut-overlay:not(.is-off)')`), true);
  assert.equal(await evaluate('requests.length'), 0, 'switching the option does not measure again');

  // Parts stay put and Move's keys and options are off.
  await evaluate(`(() => { const part = document.querySelector('.manual-placement use'), r = part.getBoundingClientRect();
    part.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r.x + 5, clientY: r.y + 5, pointerId: 1 }));
    press('Delete'); press('ArrowRight'); })()`);
  assert.equal(await evaluate(`state.nestResult.strips[0].manual_edits === undefined && !document.querySelector('.manual-placement.selected')`), true);
  const options = () => evaluate(`[...document.querySelectorAll('[data-cam-options]')].filter(g => !g.hidden).map(g => g.dataset.camOptions)`);
  assert.deepEqual(await options(), ['shared']);

  // Another sheet, then an edit, an undo and a late answer.
  await evaluate('state.activeStripIndex = 1; canvasView.showNestResult(); 0');
  await answer();
  assert.deepEqual(await evaluate('overlay()'), []);
  assert.equal(await evaluate('message()'), 'No touching edges on this sheet · 20 mm on all sheets');
  await evaluate('state.activeStripIndex = 0; canvasView.showNestResult(); 0');
  await settle();
  assert.equal(await evaluate('requests.length'), 0, 'an unchanged sheet is remembered');
  assert.equal((await evaluate('overlay()')).length, 1);
  await evaluate(`press('m'); 0`);
  assert.deepEqual(await options(), ['move']);
  assert.equal((await evaluate('overlay()')).length, 0, 'the lines belong to the Shared cut tool');
  await evaluate(`(() => { const r = document.querySelector('.manual-placement use').getBoundingClientRect();
    window.at = { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  const at = await evaluate('at');
  win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...at });
  win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...at });
  await settle();
  await evaluate(`press('ArrowLeft'); press('s'); 0`);
  assert.equal(await evaluate('requests.length'), 1, 'an edited sheet is measured again');
  await evaluate(`press('z', { ctrlKey: true }); 0`);
  await settle();
  assert.equal(await evaluate('requests.length'), 2);
  await answer();
  assert.match(await evaluate('message()'), /Checking/, 'an answer for the undone edit is not shown');
  await answer();
  assert.equal(await evaluate('message()'), '20 mm less to cut · 20 mm on all sheets');

  // Spacing rules shared cuts out; a failed check says so and is retried.
  await evaluate('state.nestRunPartSpacing = 5; canvasView.showNestResult(); 0');
  assert.match(await evaluate('message()'), /5 mm apart/);
  assert.equal((await evaluate('overlay()')).length, 0);
  await evaluate(`state.nestRunPartSpacing = 0; press('m'); press('ArrowLeft'); 0`);
  await evaluate(`press('z', { ctrlKey: true, shiftKey: true }); failNext = true; press('s'); 0`);
  await settle();
  assert.match(await evaluate('message()'), /Couldn’t check/);
  await evaluate('canvasView.showNestResult(); 0');
  assert.equal(await evaluate('requests.length'), 1, 'a failed check is tried again');
  // A third part 0.03 mm away from the second: said beside the saving, and
  // drawn on a click.
  await answer([[20, 20], [60, 20], [100.03, 20]]);
  const nearMisses = () => evaluate(`(() => { const el = document.getElementById('sharedNear');
    return [!!el.offsetParent, el.textContent, el.getAttribute('aria-pressed'), document.querySelectorAll('.shared-cut-near').length]; })()`);
  assert.match(await evaluate('message()'), /^20 mm less to cut/);
  assert.equal(await evaluate(`document.getElementById('layoutEditMessage').title.endsWith('1 shared edges')`), true, 'the count is on hover');
  assert.deepEqual(await nearMisses(), [true, '1 edges almost touch', 'false', 0]);
  await evaluate(`document.getElementById('sharedNear').click(); 0`);
  assert.deepEqual(await nearMisses(), [true, '1 edges almost touch', 'true', 1]);
  assert.equal(await hint(), 'Up to 0.03 mm apart. Snap the edges together in Move.');
  await evaluate('canvasView.showNestResult(); 0');
  assert.equal((await nearMisses())[3], 1, 'a redraw keeps them lit');
  await evaluate(`press('m'); 0`);
  assert.equal((await nearMisses())[0], false, 'the button belongs to the Shared cut tool');
  await evaluate(`press('s'); 0`);
  await settle();
  assert.deepEqual((await nearMisses()).slice(2), ['false', 0], 'coming back starts fresh');

  await evaluate(`window.chooseCam = (key, value) => {
    press(key); const el = document.querySelector('#camPanel select:not(#camScope)'); el.value = value; el.onchange();
  }; press('l'); 0`);
  assert.equal(await evaluate("document.querySelector('#camPanel select:not(#camScope)').value"), 'none');
  assert.equal(await evaluate("document.querySelector('#camPanel button')"), null, 'no last lead to offer yet');
  await evaluate("chooseCam('l', 'straight')");
  await settle();
  assert.equal(await evaluate("document.querySelectorAll('.cam-leads').length"), 1);
  assert.equal(await evaluate('state.nestResult.strips[0].cam.leadLength'), 3);
  // Settings reach every sheet by default, as one undo step.
  const cams = () => evaluate('state.nestResult.strips.map(strip => strip.cam?.leadType || null)');
  assert.deepEqual(await cams(), ['straight', 'straight']);
  await evaluate("press('z', { ctrlKey: true }); 0");
  assert.deepEqual(await cams(), [null, null], 'one undo restores every sheet');
  await evaluate("press('z', { ctrlKey: true, shiftKey: true }); 0");
  assert.deepEqual(await cams(), ['straight', 'straight']);
  assert.equal(await evaluate("document.getElementById('camScope')"), null, 'settings always go to every sheet');
  assert.equal(await evaluate('state.activeStripIndex'), 0);
  await evaluate(`chooseCam('l', 'arc');
    const field = document.querySelector('#camPanel input[type=number]'); field.value = 9; field.onchange();
    0`);
  await settle();
  assert.deepEqual(await evaluate('[state.settings.leadType, state.settings.leadLength]'), ['arc', 9], 'the lead is remembered');
  assert.match(await evaluate("document.querySelector('.cam-leads').getAttribute('d')"), /A2,2 0 0 1/);
  // Holes get leads too, unless switched off; the choice is remembered.
  const holes = () => evaluate("[document.querySelector('#camPanel input[type=checkbox]').checked, ...state.nestResult.strips.map(s => s.cam.leadHoles)]");
  assert.deepEqual(await holes(), [true, true, true]);
  await evaluate("document.querySelector('#camPanel input[type=checkbox]').click(); 0");
  assert.deepEqual(await holes(), [false, false, false]);
  assert.equal(await evaluate('state.settings.leadHoles'), false);
  await evaluate("document.querySelector('#camPanel input[type=checkbox]').click(); 0");
  await settle();
  assert.equal(await evaluate("document.querySelectorAll('.cam-hole-missed').length"), 1, 'a hole without a lead is marked');
  // Matching is a Machine setting: changing it plans the open sheet again.
  const plans = await evaluate('window.plans');
  await evaluate('canvasView.showNestResult(); 0');
  await settle();
  assert.equal(await evaluate('window.plans'), plans);
  await evaluate('state.settings.matchIdentical = true; canvasView.showNestResult(); 0');
  await settle();
  assert.equal(await evaluate('window.plans'), plans + 1);
  const partFill = () => evaluate("getComputedStyle(document.querySelector('.manual-placement:not(.cam-skipped) > use')).fill");
  const quiet = await partFill();
  await evaluate("press('m'); 0");
  assert.notEqual(await partFill(), quiet, 'parts have their own colour in Move');
  await evaluate("press('l'); 0");
  await settle();
  assert.equal(await partFill(), quiet, 'parts are neutral while a cut tool is active');
  // Drawn to scale: markers follow the zoom, and one dot is left far out.
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.cam-skipped')].map(el => el.dataset.placementSourceIndex)"), ['1'],
    'the part without a lead stands out');
  assert.match(await evaluate("document.querySelector('.cam-lead-entry').getAttribute('transform')"), /rotate\(-90\)/, 'the arrowhead points along the cut');
  const leadView = async width => {
    await evaluate(`(() => { const svg = document.querySelector('#svgContainer svg'); svg.style.width = '${width}px'; svg.style.height = 'auto'; })()`);
    await settle();
    return evaluate(`(() => { const shown = name => { const r = document.querySelector('.cam-lead-' + name + ' > *').getBoundingClientRect(); return Math.round(r.width); };
      return { far: shown('far'), pierce: shown('pierce') }; })()`);
  };
  const near = await leadView(9200), closer = await leadView(18400), far = await leadView(460);
  assert.ok(near.far === 0 && near.pierce > 0 && near.pierce === closer.pierce, `markers keep their size on screen: ${JSON.stringify([near, closer])}`);
  assert.ok(far.pierce === 0 && far.far > 0, `only a dot remains far out: ${JSON.stringify(far)}`);
  await evaluate("chooseCam('l', 'none')");
  assert.equal(await evaluate("document.querySelector('.cam-skipped')"), null);
  assert.equal(await evaluate("document.querySelector('.cam-leads')"), null);
  await evaluate("press('z', { ctrlKey: true }); 0");
  assert.equal(await evaluate("document.querySelector('#camPanel select:not(#camScope)').value"), 'arc');
  assert.equal(await evaluate("document.querySelector('#camPanel input[type=number]').value"), '9');
  await evaluate(`chooseCam('b', '2'); document.querySelector('.manual-placement').dispatchEvent(new MouseEvent('click', { bubbles:true })); 0`);
  assert.deepEqual(await evaluate('state.nestResult.strips[0].cam.excludedTabs'), [0]);
  assert.equal(await evaluate('state.nestResult.strips[1].cam.excludedTabs'), undefined, 'picks stay on their sheet');
  // Marks: one choice for every sheet and later job, shown at once.
  const marks = () => evaluate(`[[...document.querySelectorAll('#camPanel select')].map(el => el.value), document.querySelector('#camPanel input')?.value || null,
    message(), [...document.querySelectorAll('.cam-skipped')].map(el => el.dataset.placementSourceIndex)]`);
  await evaluate("press('n'); 0"); await settle();
  assert.deepEqual(await marks(), [['name', 'auto', 'simple'], null, '1 parts too small to engrave', ['1']]);
  // Only the first note shows. A click lists them all; pointing at one lights its parts.
  const list = () => evaluate(`[document.querySelector('.layout-edit-more:not([hidden])')?.textContent, [...document.querySelectorAll('.cam-note')].map(el => [el.textContent, el.classList.contains('is-warning')]),
    [...document.querySelectorAll('.cam-noted')].map(el => Number(el.dataset.placementSourceIndex))]`);
  assert.deepEqual(await list(), ['+1', [], []]);
  const note = script => evaluate(`(() => { const el = document.getElementById('layoutEditMessage'), rows = document.querySelectorAll('.cam-note'); ${script} })()`);
  await note("el.dispatchEvent(new PointerEvent('pointerenter'))");
  assert.deepEqual((await list())[2], [1]);
  await note('el.click()');
  assert.deepEqual(await list(), ['+1', [['1 parts too small to engrave', true], ['Shortened to fit: 1', false]], [1]]);
  await note("rows[1].dispatchEvent(new PointerEvent('pointerenter'))");
  assert.deepEqual((await list())[2], [0]);
  await note("rows[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  assert.deepEqual([await list(), await evaluate('editor.isActive()'), await evaluate('document.activeElement.className')], [['+1', [], []], true, 'layout-edit-more'], 'Esc closes the list only');
  await note('el.click()');
  await evaluate("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); 0");
  assert.deepEqual((await list())[1], []);
  await evaluate("(() => { const el = document.querySelectorAll('#camPanel select')[1]; el.value = 'fixed'; el.onchange(); })()"); await settle();
  assert.deepEqual((await marks()).slice(0, 2), [['name', 'fixed', 'simple'], '5']);
  await evaluate("(() => { const el = document.querySelector('#camPanel input'); el.value = 8; el.onchange(); })()");
  assert.equal(await evaluate('state.settings.markHeight'), 8);
  // First and last characters bring a field for how many.
  await evaluate("chooseCam('n', 'first')"); await settle();
  assert.deepEqual((await marks()).slice(0, 2), [['first', 'fixed', 'simple'], '3']);
  await evaluate("(() => { const el = document.querySelector('#camPanel .is-count input'); el.focus(); el.value = 40; el.onchange(); })()"); await settle();
  assert.deepEqual(await evaluate("[state.settings.markCount, document.activeElement.value]"), [9, '9'], 'nine at most, and typing goes on');
  assert.equal(await evaluate("document.querySelectorAll('#camPanel select')[0].options.length"), 6);
  await evaluate("chooseCam('n', 'off')"); await settle();
  assert.deepEqual(await marks(), [['off'], null, '', []]);
  await evaluate("chooseCam('n', 'number')"); await settle();
  assert.deepEqual(await marks(), [['number', 'fixed', 'simple'], '8', 'Shortened to fit: 1', []]);
  assert.equal((await list())[0], undefined, 'one note needs no list');
  assert.equal(await evaluate('state.nestResult.strips.some(strip => "marks" in strip.cam)'), false);
  await evaluate(`chooseCam('o', 'manual');
    document.querySelector('.manual-placement').dispatchEvent(new MouseEvent('click', { bubbles:true })); 0`);
  assert.deepEqual(await evaluate('state.nestResult.strips[0].cam.sequence'), [0]);
  // More opens a menu of further tools.
  const menu = () => evaluate("[...document.querySelectorAll('#camMenu [data-cam-more]')].map(el => [el.dataset.camMore, el.classList.contains('is-used')])");
  const lit = () => evaluate("[...document.querySelectorAll('.cam-tool[aria-pressed=true]')].map(el => el.dataset.camTool)");
  await evaluate("tool('more').click(); 0");
  assert.deepEqual(await menu(), [['skeleton', false], ['bridges', false]]);
  assert.equal(await evaluate("tool('more').getAttribute('aria-expanded')"), 'true');
  await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); 0");
  assert.equal(await evaluate('document.activeElement.dataset.camMore'), 'bridges');
  await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); 0");
  assert.deepEqual([await menu(), await evaluate('editor.isActive()'), await evaluate('document.activeElement.dataset.camTool')], [[], true, 'more'], 'Esc closes the menu only');
  const openMore = name => evaluate(`tool('more').click(); document.querySelector('[data-cam-more="${name}"]').click(); 0`);
  const pick = value => evaluate(`(() => { const el = document.querySelector('#camPanel select'); el.value = '${value}'; el.onchange(); })()`);
  await openMore('skeleton');
  assert.deepEqual([await evaluate('editor.getTool()'), await lit()], ['skeleton', ['more']]);
  await pick('offcut'); await settle();
  assert.equal(await evaluate("document.querySelector('#camPanel input')"), null, 'spacing belongs to slices');
  assert.equal(await evaluate('message()'), 'Offcut: 150 × 200 mm');
  assert.equal(await evaluate("document.querySelectorAll('.cam-offcut, .cam-scrap').length"), 2);
  await pick('both'); await settle();
  assert.deepEqual(await evaluate('state.nestResult.strips.map(s => s.cam.skeleton)'), ['both', 'both']);
  assert.equal(await evaluate('message()'), 'Offcut: 150 × 200 mm');
  await evaluate("(() => { const f = document.querySelector('#camPanel input'); f.value = 2; f.onchange(); })()");
  assert.equal(await evaluate("document.querySelector('#camPanel input').value"), '200', 'too close');
  await openMore('bridges');
  await pick('2'); await settle();
  assert.equal(await evaluate("document.querySelectorAll('.cam-bridge').length"), 1);
  await evaluate("document.querySelector('.manual-placement').dispatchEvent(new MouseEvent('click', { bubbles: true })); 0");
  assert.deepEqual(await evaluate('state.nestResult.strips.map(s => s.cam.excludedBridges || null)'), [[0], null]);
  await evaluate("tool('more').click(); 0");
  assert.deepEqual(await menu(), [['skeleton', true], ['bridges', true]], 'tools in use have a dot');
  await evaluate("window.dispatchEvent(new PointerEvent('pointerdown')); document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); 0");
  assert.deepEqual(await menu(), []);
  await settle();
  const arrows = () => evaluate("getComputedStyle(document.querySelector('.layout-edit-group.layout-edit-history')).display");
  await evaluate("press('m'); 0");
  assert.notEqual(await arrows(), 'none', 'Move has undo arrows');
  for (const key of ['s', 'l', 'b', 'n', 'a', 'o']) {
    await evaluate(`press('${key}'); 0`);
    assert.equal(await arrows(), 'none', `no undo arrows in ${await evaluate('editor.getTool()')}`);
  }
  await evaluate("press('o'); 0");
  await settle();
  assert.equal(await evaluate("document.querySelector('#camPanel input[type=checkbox]').checked"), true, 'inner cuts go first by default');
  assert.equal(await evaluate('message()'), 'Parts inside cut-outs go first');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.cam-badge')].map(el => [el.textContent, el.classList.contains('is-waiting')])"),
    [['1', false], ['2', true]], 'parts not picked yet wait in the background');
  assert.equal(await evaluate("document.querySelector('.cam-route')"), null, 'one picked part makes no route');
  await evaluate(`document.querySelectorAll('.manual-placement')[1].dispatchEvent(new MouseEvent('click', { bubbles:true })); 0`);
  await settle();
  assert.equal(await evaluate("document.querySelectorAll('.cam-route-arrow').length"), 1);
  assert.equal(await evaluate("document.querySelectorAll('.cam-badge.is-first, .cam-badge.is-last').length"), 2);
  // Numbers and cut-outs take the click for their part, and a part nested in a
  // cut-out keeps its own.
  const picks = () => evaluate('state.nestResult.strips[0].cam.sequence');
  const pointAt = (selector, action) => evaluate(`(() => { const box = document.querySelector('${selector}').getBoundingClientRect();
    const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    target.dispatchEvent(new ${action === 'click' ? 'MouseEvent' : 'PointerEvent'}('${action}', { bubbles: true }));
    return target.closest('[data-placement-source-index]')?.parentNode.getAttribute('class'); })()`);
  assert.equal(await pointAt('.cam-badge[data-placement-source-index="0"]', 'pointerover'), 'cam-overlay');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.cam-hover')].map(el => el.dataset.placementSourceIndex)"), ['0', '0'], 'part and number light up together');
  await pointAt('.cam-badge[data-placement-source-index="0"]', 'click');
  assert.deepEqual(await picks(), [1], 'clicking a number takes the part out');
  assert.equal(await evaluate("document.querySelectorAll('.cam-badge').length"), 2, 'numbers stay while the order is worked out');
  await settle(); await settle();
  assert.equal(await evaluate("document.querySelectorAll('.cam-overlay').length"), 1);
  await evaluate(`(() => { const shape = document.querySelector('#item_0 > path');
    shape.setAttribute('d', shape.getAttribute('d') + ' M5,2 L35,2 L35,18 L5,18 Z');
    document.querySelectorAll('.cam-overlay').forEach(el => el.remove()); })()`);
  assert.equal(await pointAt('.manual-placement[data-placement-source-index="0"]', 'click'), 'cam-catch', 'the middle is a cut-out');
  assert.deepEqual(await picks(), [1, 0]);
  await settle(); await settle();
  await pointAt('.cam-badge[data-placement-source-index="0"]', 'click');
  await pointAt('.cam-badge[data-placement-source-index="1"]', 'click');
  await evaluate(`[0, 1].forEach(id => document.querySelector('.manual-placement[data-placement-source-index="' + id + '"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))); 0`);
  assert.deepEqual(await picks(), [0, 1]);
  await settle(); await settle();
  const badge = async width => {
    await evaluate(`(() => { const svg = document.querySelector('#svgContainer svg'); svg.style.width = '${width}px'; svg.style.height = 'auto'; })()`);
    await settle();
    return evaluate(`(() => { const el = document.querySelector('.cam-badge'); return { dot: el.classList.contains('is-dot'), width: Math.round(el.querySelector('circle').getBoundingClientRect().width) }; })()`);
  };
  const [bigBadge, biggerBadge, smallBadge] = [await badge(1840), await badge(3680), await badge(230)];
  assert.ok(!bigBadge.dot && bigBadge.width === biggerBadge.width && smallBadge.dot && smallBadge.width < bigBadge.width,
    `badges keep their size, then shrink with their part: ${JSON.stringify([bigBadge, biggerBadge, smallBadge])}`);
  await evaluate(`press('z', { ctrlKey: true }); press('p'); 0`);
  await settle();
  // The plan stays visible and is covered as it is cut. Here: a 10 mm cut, a
  // 41 mm move at four times the speed, then 10 mm of engraving.
  const playback = share => evaluate(`(() => {
    const slider = document.querySelector('#camPanel input[type=range]');
    if (${share} !== null) { slider.value = ${share} * 1000; slider.oninput(); }
    const [cut, mark] = document.querySelectorAll('.cam-playing .cam-done-cuts > *');
    const shown = el => el.style.visibility === 'hidden' ? 0 : el.getAttribute('stroke-dasharray') === 'none' ? 1 : parseFloat(el.getAttribute('stroke-dasharray'));
    const hidden = name => document.querySelector(name).style.display === 'none';
    return { cut: shown(cut), mark: shown(mark), head: !hidden('.cam-head'), travel: !hidden('.cam-travel > line'),
      text: document.querySelector('.cam-readout').textContent };
  })()`);
  assert.equal(await evaluate("document.querySelectorAll('.cam-planned > *').length"), 2, 'the sheet outline is not a cut');
  assert.equal(await evaluate("document.querySelectorAll('.cam-done-cuts > .is-mark').length"), 1);
  // One button plays and pauses: the tool's own, and its label says which.
  const playTitle = () => evaluate("tool('preview').getAttribute('aria-label')");
  assert.equal(await evaluate("document.querySelector('#camPanel button')"), null, 'no second play button');
  assert.equal(await playTitle(), 'Pause', 'opening Preview starts it');
  const at0 = "Number(document.querySelector('#camPanel input[type=range]').value)";
  await evaluate("new Promise(resolve => setTimeout(resolve, 250))");
  const icon = () => evaluate("tool('preview').querySelector('path').getAttribute('d')");
  const pauseIcon = await icon();
  await evaluate("tool('preview').click(); 0");
  assert.equal(await playTitle(), 'Play', 'a second click pauses');
  assert.notEqual(await icon(), pauseIcon);
  assert.equal(await evaluate("tool('preview').getAttribute('aria-pressed') + tool('preview').querySelector('span').textContent"), 'truePlay');
  const paused = await evaluate(at0);
  assert.ok(paused > 0, 'where it is, without starting over');
  await settle();
  assert.equal(await evaluate(at0), paused);
  await evaluate("press('p'); 0");
  assert.equal(await playTitle(), 'Pause', 'P does the same');
  await evaluate("new Promise(resolve => setTimeout(resolve, 150))");
  assert.ok(await evaluate(at0) > paused, 'and goes on from there');
  await evaluate("press(' '); canvasView.showNestResult(); 0");
  await settle(); await settle();
  assert.equal(await playTitle(), 'Play', 'a redraw does not start it again');
  assert.deepEqual(await playback(null), { cut: 0, mark: 0, head: true, travel: false, text: '0 / 10 mm' }, 'ready at the first cut');
  const early = await playback(.165);
  assert.ok(Math.abs(early.cut - .5) < .01 && early.mark === 0 && !early.travel, JSON.stringify(early));
  assert.deepEqual(await playback(.5), { cut: 1, mark: 0, head: true, travel: true, text: '10 / 10 mm' });
  const engraving = await playback(.9);
  assert.ok(engraving.cut === 1 && engraving.mark > .5 && engraving.mark < 1, JSON.stringify(engraving));
  assert.deepEqual(await playback(1), { cut: 1, mark: 1, head: false, travel: false, text: '10 / 10 mm' });
  await evaluate("tool('preview').click(); 0");
  assert.deepEqual([await playTitle(), await evaluate(at0) < 500], ['Pause', true], 'at the end it plays from the start');
  await evaluate("tool('preview').click(); 0");
  assert.equal((await playback(.165)).mark, 0, 'dragging back clears later cuts');
  // The drawn part of the cut ends at the head at any zoom, trailed by a glow.
  const cutting = await evaluate(`(() => {
    const el = document.querySelector('.cam-done-cuts > *'), end = el.getPointAtLength(parseFloat(el.getAttribute('stroke-dasharray')) * el.getTotalLength());
    const ember = document.querySelector('.cam-trail > line');
    return { effect: getComputedStyle(el).vectorEffect, head: document.querySelector('.cam-head').getAttribute('transform') === 'translate(' + end.x + ' ' + end.y + ')',
      glow: Math.abs(ember.getAttribute('x1') - end.x) < .01 && ember.style.display === '' };
  })()`);
  assert.deepEqual(cutting, { effect: 'none', head: true, glow: true });
  const free = () => evaluate("[...document.querySelectorAll('.cam-cut-free')].map(el => el.dataset.placementSourceIndex)");
  assert.deepEqual(await free(), []);
  await playback(.5);
  assert.deepEqual(await free(), ['0'], 'a part lights up once cut free');
  await playback(.165);
  assert.deepEqual(await free(), []);
  // Nothing to undo while watching.
  assert.equal(await arrows(), 'none');
  const settings = await evaluate('JSON.stringify(state.nestResult.strips.map(strip => strip.cam))');
  await evaluate("press('z', { ctrlKey: true }); 0");
  assert.equal(await evaluate('JSON.stringify(state.nestResult.strips.map(strip => strip.cam))'), settings);
  // Long cuts count in metres; slower speeds come first and the choice stays.
  const long = async (mm, measurementSystem) => {
    await evaluate(`window.cutLength = ${mm}; state.settings.measurementSystem = '${measurementSystem}';
      state.nestResult.strips[0].cam = { ...state.nestResult.strips[0].cam }; canvasView.showNestResult(); 0`);
    await settle();
    return (await playback(1)).text;
  };
  assert.equal(await long(22004.2, 'metric'), '22.00 / 22.00 m');
  assert.equal((await playback(0)).text, '0.00 / 22.00 m');
  assert.equal(await long(22004.2, 'imperial'), '72.2 / 72.2 ft');
  assert.equal(await long(254, 'imperial'), '10.0 / 10.0 in');
  const speeds = "document.querySelector('#camPanel select')";
  assert.deepEqual(await evaluate(`[...${speeds}.options].map(option => option.text)`), ['0.25x', '0.5x', '1x', '2x', '4x', '8x']);
  assert.equal(await evaluate(`${speeds}.selectedOptions[0].text`), '1x');
  await evaluate(`${speeds}.value = '0.25'; ${speeds}.onchange(); 0`);
  await long(10, 'metric');
  assert.equal(await evaluate(`${speeds}.selectedOptions[0].text`), '0.25x');
  await evaluate("press(' '); 0");
  assert.equal(await playTitle(), 'Pause', 'Space plays');
  await evaluate("press(' '); 0");
  assert.equal(await playTitle(), 'Play');
  // A frame's timestamp can be slightly older than the click that asked for it.
  assert.equal(await evaluate(`(() => {
    const request = window.requestAnimationFrame, frames = [];
    window.requestAnimationFrame = callback => frames.push(callback);
    try {
      const play = tool('preview');
      play.click();
      frames.shift()(performance.now() - 50);
      const next = frames.length;
      play.click();
      return next;
    } catch (error) { return error.message; } finally { window.requestAnimationFrame = request; }
  })()`), 1, 'playback survives an early first frame');
  // With a kerf the cut shows at its real width under the lines, marks don't.
  assert.equal(await evaluate("document.querySelectorAll('.cam-kerf').length"), 0);
  await evaluate("window.kerf = .2; window.narrow = 3; press('l'); state.nestResult.strips[0].cam = { ...state.nestResult.strips[0].cam }; tool('preview').click(); 0");
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.deepEqual(await evaluate(`(() => { const band = document.querySelector('.cam-kerf');
    return [band.nextSibling.getAttribute('class'), band.children.length, getComputedStyle(band.firstChild).strokeWidth, getComputedStyle(band.firstChild).vectorEffect, document.getElementById('nestStats').parentNode.textContent.includes('narrower than the kerf: 3')]; })()`),
    ['cam-planned', 1, '0.2px', 'none', true]);
  await evaluate("press('s'); state.lastPlacementExportItems = { 0: { kerf: { width: .2, by: 'software' } } }; window.dispatchEvent(new CustomEvent('nest-canvas-rendered')); 0");
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(await evaluate("[message().startsWith('Shared cuts are off'), overlay().length]"), [true, 0]);
  await evaluate("delete state.lastPlacementExportItems; window.kerf = window.narrow = 0; press('p'); 0");
  await evaluate("tool('preview').click(); press('l'); 0");
  assert.deepEqual([await playTitle(), await icon() === pauseIcon], ['Preview', false], 'another tool ends it');
  await evaluate(`press('p'); press('a'); document.querySelector('.cam-menu-reset').click(); 0`);
  assert.equal(await evaluate("document.getElementById('camMenu')"), null);
  assert.deepEqual(await evaluate('state.nestResult.strips.map(strip => strip.cam || null)'), [null, null], 'reset clears every sheet');
  // Like a new result: leads are off, and one click brings the last ones back.
  await evaluate("press('l'); 0");
  assert.equal(await evaluate("document.querySelector('#camPanel select:not(#camScope)').value"), 'none');
  assert.equal(await evaluate("document.querySelector('#camPanel button').textContent"), 'Use last: Arc, 9 mm');
  await evaluate("document.querySelector('#camPanel button').click(); 0");
  assert.deepEqual(await evaluate('state.nestResult.strips.map(({ cam }) => [cam.leadType, cam.leadLength])'), [['arc', 9], ['arc', 9]]);
  await evaluate("press('z', { ctrlKey: true }); press('a'); 0");
  await evaluate(`press('z', { ctrlKey: true }); 0`);
  assert.equal(await evaluate('state.settings.markText'), 'number', 'neither Reset nor undo changes what is remembered');
  assert.equal(await evaluate("document.querySelectorAll('.cam-overlay').length"), 0);

  await evaluate(`press('Escape'); 0`);
  await settle();
  assert.deepEqual(await sides(), [false, false, true], 'Esc turns the bar back');
  assert.deepEqual(await row(), resting);
  assert.equal((await evaluate('overlay()')).length, 0);
  await evaluate(`document.getElementById('editLayout').click(); 0`);
  await settle();
  assert.equal(await evaluate('editor.getTool()'), 'move', 'editing starts with Move');
  await evaluate(`press('s'); state.status = 'running'; window.dispatchEvent(new Event('nest-status-changed')); 0`);
  assert.deepEqual(await sides(), [false, false, true], 'a run brings Run / Stop back');
  console.log('Cut toolbar: shared edges, edits, spacing, sheet tools, preview and undo passed.');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
