'use strict';

/**
 * The machine in use, at the foot of the sidebar: a quiet name that opens the
 * list of machines (Settings → Machines). Estimates follow the choice. Hidden
 * until there is a machine.
 */
(function defineMachinePicker(root) {
  function createMachinePicker({ library, manage, showError }) {
    const t = root.NestI18n.t;
    const button = document.getElementById('machinePicker');
    const menu = document.getElementById('machinePickerMenu');

    function render() {
      const current = library.machineInUse();
      close();
      root.dispatchEvent(new Event('nest-machine-changed'));
      button.hidden = !current;
      if (!current) return;
      document.getElementById('machinePickerName').textContent = current.name;
      button.title = `${t('profiles.inUse')}: ${current.name}`;
      button.setAttribute('aria-label', button.title);
    }

    function item(text, role, act) {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = 'sheet-menu-item';
      node.setAttribute('role', role);
      const label = document.createElement('span');
      label.textContent = text;
      node.append(label);
      node.addEventListener('click', () => { close(); act(); });
      return node;
    }

    function open() {
      const current = library.machineInUse();
      const separator = document.createElement('div');
      separator.className = 'sheet-menu-sep';
      separator.setAttribute('role', 'separator');
      menu.replaceChildren(...library.machines().map(machine => {
        const node = item(machine.name, 'menuitemradio', () => void choose(machine.id));
        node.setAttribute('aria-checked', String(machine.id === current.id));
        return node;
      }), separator, item(t('profiles.manageMachines'), 'menuitem', manage));
      menu.setAttribute('aria-label', t('settings.pageMachine'));
      menu.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      // Above the button, from its inline start.
      const anchor = button.getBoundingClientRect();
      const left = document.documentElement.dir === 'rtl' ? anchor.right - menu.offsetWidth - 8 : anchor.left + 8;
      menu.style.left = `${Math.max(8, Math.min(root.innerWidth - menu.offsetWidth - 8, left))}px`;
      menu.style.top = `${Math.max(8, anchor.top - menu.offsetHeight - 4)}px`;
      (menu.querySelector('[aria-checked="true"]') || menu.firstChild).focus();
    }

    function close() {
      menu.hidden = true;
      button.setAttribute('aria-expanded', 'false');
    }

    async function choose(id) {
      button.focus();
      const problem = await library.useMachine(id);
      render();
      if (problem) showError(problem);
    }

    button.addEventListener('click', () => (menu.hidden ? open() : close()));
    menu.addEventListener('keydown', event => {
      const items = [...menu.querySelectorAll('button')];
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step) {
        event.preventDefault();
        items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        close();
        button.focus();
      } else if (event.key === 'Tab') close();
    });
    document.addEventListener('pointerdown', event => {
      if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) close();
    });
    root.addEventListener('resize', close);
    root.addEventListener('nest-language-changed', render);

    return { render };
  }

  root.NestMachinePicker = { createMachinePicker };
})(window);
