'use strict';

// Around the sheet's figures in the status bar: an ⓘ in front, which holds what
// the line leaves out, and behind them a small sheet, filled as far as the real
// one, with the percentage on hover. While nesting runs, anything that fills up
// would look like the progress of the run, so the percentage is written out.
//
// All of it lives inside #nestStats, so any other message written there (an
// error, a drop hint) removes it together with the figures it belongs to.
(function defineStatusInfo(globalScope) {
  function createStatusInfo({ state, dom }) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'stats-info';
    button.title = ''; // not the line's own tooltip
    button.innerHTML = `
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <circle cx="7" cy="7" r="5.75" stroke="currentColor" stroke-width="1.2"/>
        <path d="M7 6.3v3.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        <circle cx="7" cy="4.3" r=".8" fill="currentColor"/>
      </svg>`;
    const gauge = document.createElement('span');
    gauge.className = 'stats-gauge';
    gauge.title = '';
    gauge.setAttribute('role', 'img');
    gauge.append(document.createElement('span'));
    const written = document.createElement('span');
    const syncShare = () => {
      gauge.hidden = state.status === 'running';
      written.hidden = !gauge.hidden;
    };

    // A card above an element while it is hovered or focused.
    function attachCard(anchor, className = '') {
      const card = document.createElement('div');
      card.className = `part-tooltip ${className}`;
      card.setAttribute('aria-hidden', 'true'); // the anchor's label says the same
      const open = () => {
        if (!card.isConnected) document.body.append(card);
        const at = anchor.getBoundingClientRect();
        const left = Math.min(at.left + at.width / 2 - card.offsetWidth / 2, globalScope.innerWidth - card.offsetWidth - 8);
        card.style.transform = `translate(${Math.round(Math.max(8, left))}px, ${Math.round(at.top - card.offsetHeight - 10)}px)`;
        card.classList.add('visible');
      };
      const close = () => card.classList.remove('visible');
      // After new content, or when the anchor may have gone.
      const sync = () => (anchor.isConnected && !anchor.hidden && anchor.matches(':hover, :focus-visible') ? open() : close());
      anchor.addEventListener('pointerenter', open);
      anchor.addEventListener('pointerleave', close);
      anchor.addEventListener('focus', open);
      anchor.addEventListener('blur', close);
      return { card, sync };
    }
    const details = attachCard(button, 'stats-card'), percentage = attachCard(gauge);

    // Call after writing the figures. rows: [label, value] pairs; share: how
    // full the sheet is, { value: 0–1, text }, or null while unknown.
    function show(title, rows, share = null) {
      const heading = document.createElement('div');
      heading.className = 'part-tooltip-name';
      heading.dir = 'auto';
      heading.textContent = title;
      const list = document.createElement('dl');
      rows.forEach(([label, value]) => {
        const term = document.createElement('dt'), data = document.createElement('dd');
        term.textContent = label;
        // Isolated: "530 × 1000 mm" keeps its order in Arabic.
        data.append(Object.assign(document.createElement('bdi'), { textContent: value }));
        list.append(term, data);
      });
      details.card.replaceChildren(heading, list);
      button.setAttribute('aria-label', [title, ...rows.map(row => row.join(': '))].join(', '));
      dom.nestStats.prepend(button);
      if (share !== null) {
        gauge.firstChild.style.height = `${Math.min(1, Math.max(0, share.value)) * 100}%`;
        gauge.setAttribute('aria-label', share.text);
        percentage.card.textContent = share.text;
        written.textContent = ` · ${share.text}`;
        syncShare();
        dom.nestStats.append(written, gauge);
      }
      details.sync();
      percentage.sync();
    }

    globalScope.addEventListener('nest-status-changed', () => { syncShare(); percentage.sync(); });
    // Taken away by another message: no pointerleave comes.
    new MutationObserver(() => { details.sync(); percentage.sync(); }).observe(dom.nestStats, { childList: true });

    return { show };
  }

  globalScope.NestStatusInfo = { createStatusInfo };
})(window);
