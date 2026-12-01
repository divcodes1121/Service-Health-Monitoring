// ⌘K / Ctrl+K command menu. Follows the cmdk pattern: a combobox input that
// owns a grouped listbox, arrow keys to move, Enter to run, Esc to close. No
// open/close animation: something opened many times a day should feel instant.

import { h, replace } from './dom.js';
import { icon } from './icons.js';
import { setInert } from './ui.js';

/**
 * @param {HTMLElement} root  the .cmdk element
 * @param {() => {group: string, label: string, hint?: string, icon: string, keywords?: string, run: () => void}[]} getCommands
 */
export function createCommandMenu(root, getCommands) {
  const input = root.querySelector('input');
  const list = root.querySelector('.cmdk__list');
  let results = [];
  let active = 0;
  let returnTo = null;

  const isOpen = () => !root.hidden;

  function open() {
    if (isOpen()) return;
    returnTo = document.activeElement;
    root.hidden = false;
    setInert(true);
    input.value = '';
    render();
    input.focus();
  }

  function close({ restoreFocus = true } = {}) {
    if (!isOpen()) return;
    root.hidden = true;
    setInert(false);
    if (restoreFocus && returnTo?.isConnected) returnTo.focus({ preventScroll: true });
  }

  /** Scores label matches above keyword matches, and prefix matches above the rest. */
  function score(cmd, q) {
    if (!q) return 1;
    const label = cmd.label.toLowerCase();
    if (label.startsWith(q)) return 4;
    if (label.split(/[\s·-]+/).some((w) => w.startsWith(q))) return 3;
    if (label.includes(q)) return 2;
    return `${cmd.keywords ?? ''} ${cmd.group}`.toLowerCase().includes(q) ? 1 : 0;
  }

  function render() {
    const q = input.value.trim().toLowerCase();
    const all = getCommands();
    results = all
      .map((cmd, order) => ({ cmd, order, s: score(cmd, q) }))
      .filter((r) => r.s > 0 && (q || !r.cmd.searchOnly)) // some commands only appear when searched for
      .sort((a, b) => (q ? b.s - a.s : 0) || a.order - b.order)
      .map((r) => r.cmd);
    active = 0;

    if (!results.length) {
      replace(list, h('li', { class: 'cmdk__empty', role: 'presentation' }, `No results for “${input.value.trim()}”`));
      input.removeAttribute('aria-activedescendant');
      return;
    }
    // When searching, results are ranked rather than grouped.
    const nodes = [];
    let lastGroup = null;
    results.forEach((cmd, i) => {
      if (!q && cmd.group !== lastGroup) {
        nodes.push(h('li', { class: 'cmdk__group', role: 'presentation' }, cmd.group));
        lastGroup = cmd.group;
      }
      nodes.push(h('li', { class: 'cmdk__item', role: 'option', id: `cmdk-${i}`, 'data-index': i, 'aria-selected': String(i === active) },
        cmd.iconNode ?? icon(cmd.icon, { size: 16 }),
        h('span', {}, cmd.label),
        cmd.hint ? h('span', { class: 'cmdk__item-hint' }, cmd.hint) : null));
    });
    replace(list, nodes);
    input.setAttribute('aria-activedescendant', 'cmdk-0');
  }

  function setActive(i) {
    if (!results.length) return;
    active = (i + results.length) % results.length;
    for (const el of list.querySelectorAll('[role="option"]')) {
      el.setAttribute('aria-selected', String(Number(el.dataset.index) === active));
    }
    const el = list.querySelector(`#cmdk-${active}`);
    input.setAttribute('aria-activedescendant', el.id);
    el.scrollIntoView({ block: 'nearest' });
  }

  function run(i) {
    const cmd = results[i];
    if (!cmd) return;
    close({ restoreFocus: false });
    cmd.run();
  }

  input.addEventListener('input', render);
  root.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
    else if (e.key === 'Home' && e.ctrlKey) { e.preventDefault(); setActive(0); }
    else if (e.key === 'End' && e.ctrlKey) { e.preventDefault(); setActive(results.length - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); run(active); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') e.preventDefault(); // focus stays in the input
  });
  list.addEventListener('pointermove', (e) => {
    const item = e.target.closest('[role="option"]');
    if (item && Number(item.dataset.index) !== active) setActive(Number(item.dataset.index));
  });
  list.addEventListener('click', (e) => {
    const item = e.target.closest('[role="option"]');
    if (item) run(Number(item.dataset.index));
  });
  root.querySelector('.cmdk__overlay').addEventListener('click', () => close());

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (isOpen()) close();
      else open();
    }
  });

  return { open, close };
}
