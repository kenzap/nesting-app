(function attachNestQtyStepper(global) {
  'use strict';

  // The quantity control used by the Parts sidebar and the DXF preview's
  // shape list. At rest it is just the number, flush right. On row hover or
  // keyboard focus, − | + join onto its LEFT as one segmented control
  // [ − | + | 6 ], laid over the end of the row's name, so the number never
  // moves and no space is reserved for the buttons (see styles.css).
  //
  // Edits update the control in place rather than asking for a rebuild, so
  // it stays under the pointer (and keeps focus) through repeated clicks,
  // hold-to-repeat and arrow-key presses.

  const STEP_REPEAT_DELAY = 400;
  const STEP_REPEAT_EVERY = 70;
  const BIG_STEP = 10;

  // One hold-to-repeat at a time across the app; it ends on release or when
  // the window loses focus mid-press.
  let repeatTimer = null;
  const stopRepeat = () => { clearTimeout(repeatTimer); repeatTimer = null; };
  global.addEventListener?.('blur', stopRepeat);

  const MINUS = '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 5h6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  const PLUS = '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 5h6M5 2v6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

  // Markup for one control; `qty` only sizes the box before bind() runs.
  function markup(qty = 1) {
    return `
      <div class="qty-stepper" style="--qty-chars:${String(qty).length}">
        <div class="qty-stepper-control">
          <span class="qty-stepper-buttons">
            <button type="button" class="qty-stepper-dec" tabindex="-1" aria-hidden="true">${MINUS}</button>
            <button type="button" class="qty-stepper-inc" tabindex="-1" aria-hidden="true">${PLUS}</button>
          </span>
          <input class="qty-stepper-input" type="text" inputmode="numeric" role="spinbutton"
            aria-valuemin="1" maxlength="5" autocomplete="off" spellcheck="false">
        </div>
      </div>`;
  }

  // Wires the control inside `container`.
  //   get()        → the current quantity
  //   set(qty)     → saves a new quantity (≥ 1, and different from get())
  //   label        → the field's accessible name
  //   onLeave()    → after Enter or Escape; defaults to blurring the field
  function bind(container, { get, set, label, onLeave }) {
    const box = container.querySelector('.qty-stepper');
    if (!box) return null;
    const input = box.querySelector('.qty-stepper-input');
    const dec = box.querySelector('.qty-stepper-dec');
    const inc = box.querySelector('.qty-stepper-inc');
    const t = global.NestI18n?.t;
    const current = () => Math.max(1, parseInt(get() || 1, 10));
    if (label) input.setAttribute('aria-label', label);
    if (t) dec.title = inc.title = t('parts.stepHint', { step: BIG_STEP });
    const leave = onLeave || (() => input.blur());

    // Lets the box grow with the digits, including while a value is typed.
    const fitWidth = () => box.style.setProperty('--qty-chars', String(Math.max(1, input.value.length)));

    function show(qty) {
      input.value = String(qty);
      fitWidth();
      input.setAttribute('aria-valuenow', String(qty));
      dec.disabled = qty <= 1;
    }

    function commit(qty) {
      const next = Math.max(1, qty);
      if (next !== current()) set(next);
      show(next);
    }

    // Typed values: anything that isn't a whole number ≥ 1 restores the last
    // valid quantity.
    function commitTyped() {
      const text = input.value.trim();
      const typed = /^\d+$/.test(text) ? Number.parseInt(text, 10) : 0;
      if (typed >= 1) commit(typed);
      else show(current());
    }

    show(current());
    // Clicks inside the control must not also act on the row (open, select).
    box.addEventListener('click', event => event.stopPropagation());

    // − and +: a press steps once (by 10 with Shift); holding repeats after a
    // short pause. The buttons never take focus, so a value being typed stays
    // in the field and is committed first (type 5, press + → 6).
    [[dec, -1], [inc, 1]].forEach(([button, direction]) => {
      button.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        event.preventDefault();
        stopRepeat();
        commitTyped();
        const delta = direction * (event.shiftKey ? BIG_STEP : 1);
        const step = () => {
          commit(current() + delta);
          if (direction < 0 && current() <= 1) stopRepeat();
        };
        step();
        const again = () => { step(); if (repeatTimer) repeatTimer = setTimeout(again, STEP_REPEAT_EVERY); };
        if (!(direction < 0 && current() <= 1)) repeatTimer = setTimeout(again, STEP_REPEAT_DELAY);
        button.setPointerCapture?.(event.pointerId);
      });
      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => button.addEventListener(type, stopRepeat));
    });

    input.addEventListener('focus', () => input.select());
    input.addEventListener('input', fitWidth);
    input.addEventListener('blur', commitTyped);
    // Keys handled here stop at the field so app shortcuts (Escape closing a
    // dialog or leaving measure mode, arrows nudging parts or moving between
    // rows) don't also act on them. Shift+arrows and Page Up/Down step by 10.
    input.addEventListener('keydown', event => {
      const steps = { ArrowUp: 1, ArrowDown: -1, PageUp: BIG_STEP, PageDown: -BIG_STEP };
      if (event.key in steps || event.key === 'Enter' || event.key === 'Escape') event.stopPropagation();
      if (event.key in steps) {
        event.preventDefault();
        const big = event.shiftKey && Math.abs(steps[event.key]) === 1 ? BIG_STEP : 1;
        commitTyped();
        commit(current() + steps[event.key] * big);
        input.select();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        commitTyped();
        leave();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        show(current());
        leave();
      }
    });

    // Starts editing with a first typed digit (for rows that take keyboard
    // focus themselves).
    function typeDigit(digit) {
      input.focus();
      input.value = digit;
      input.dispatchEvent(new Event('input'));
    }

    return { input, typeDigit };
  }

  global.NestQtyStepper = { markup, bind, BIG_STEP };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.NestQtyStepper;
})(typeof window !== 'undefined' ? window : globalThis);
