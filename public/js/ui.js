// UI primitives, written small and dependency-free. Each one mirrors the
// behaviour of a well-known library, so it acts the way people expect:
//
//   place()           Floating UI's computePosition: offset, flip, shift
//   createPopover()   Radix Popover: aria-expanded, Esc, outside click, focus return
//   initTooltips()    Radix Tooltip: delay on hover, instant on focus, Esc hides
//   roving()          Radix roving focus: one tab stop per group, arrow keys inside
//   toast()           Sonner: stacked, interruptible CSS transitions, pause on hover
//   createDrawer()    Vaul: side sheet on desktop, swipe-to-close bottom sheet on touch
//   theme helpers     system / light / dark, persisted, no flash, no transition storm

import { h } from './dom.js';
import { icon } from './icons.js';

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Positioning ------------------------------------------------------------------

/**
 * Places a fixed-position element next to an anchor. Flips to the other side
 * when there is no room and shifts sideways to stay inside the viewport.
 */
export function place(floating, anchor, { placement = 'bottom-end', offset = 8, padding = 8 } = {}) {
  const a = anchor.getBoundingClientRect();
  const width = floating.offsetWidth; // untransformed size, unlike getBoundingClientRect
  const height = floating.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  let [side, align = 'center'] = placement.split('-');

  const room = { bottom: vh - a.bottom - offset - padding, top: a.top - offset - padding };
  if (side === 'bottom' && room.bottom < height && room.top > room.bottom) side = 'top';
  else if (side === 'top' && room.top < height && room.bottom > room.top) side = 'bottom';

  const y = side === 'bottom' ? a.bottom + offset : a.top - offset - height;
  let x = align === 'end' ? a.right - width : align === 'start' ? a.left : a.left + a.width / 2 - width / 2;
  x = Math.min(Math.max(x, padding), vw - padding - width);

  floating.style.left = `${Math.round(x)}px`;
  floating.style.top = `${Math.round(Math.max(padding, y))}px`;
  // Scale from the corner nearest the trigger.
  const originX = align === 'end' ? 'right' : align === 'start' ? 'left' : 'center';
  floating.style.setProperty('--origin', `${originX} ${side === 'bottom' ? 'top' : 'bottom'}`);
  floating.dataset.side = side;
}

function afterTransition(el, done, fallbackMs = 220) {
  if (reducedMotion()) return done();
  let called = false;
  const finish = () => {
    if (called) return;
    called = true;
    done();
  };
  el.addEventListener('transitionend', finish, { once: true });
  setTimeout(finish, fallbackMs);
}

// Popover -------------------------------------------------------------------------

export function createPopover({ trigger, panel, placement = 'bottom-end', onOpen, initialFocus }) {
  let open = false;
  const reposition = () => place(panel, trigger, { placement });

  function onOutside(e) {
    if (!panel.contains(e.target) && !trigger.contains(e.target)) hide({ returnFocus: false });
  }
  function onFocusOut(e) {
    if (open && e.relatedTarget && !panel.contains(e.relatedTarget) && !trigger.contains(e.relatedTarget)) hide({ returnFocus: false });
  }

  function show() {
    if (open) return;
    open = true;
    onOpen?.();
    panel.hidden = false;
    panel.dataset.state = 'closed';
    reposition();
    panel.getBoundingClientRect(); // commit the closed state so the transition runs
    panel.dataset.state = 'open';
    trigger.setAttribute('aria-expanded', 'true');
    (initialFocus?.() ?? panel.querySelector('button, input'))?.focus();
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
  }

  function hide({ returnFocus = true } = {}) {
    if (!open) return;
    open = false;
    panel.dataset.state = 'closed';
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('resize', reposition);
    window.removeEventListener('scroll', reposition, true);
    afterTransition(panel, () => { if (!open) panel.hidden = true; }, 160);
    if (returnFocus) trigger.focus();
  }

  trigger.setAttribute('aria-expanded', 'false');
  trigger.addEventListener('click', () => (open ? hide() : show()));
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      hide();
    }
  });
  panel.addEventListener('focusout', onFocusOut);
  return { show, hide, get open() { return open; } };
}

// Tooltips ---------------------------------------------------------------------------

/** Any element with data-tooltip gets one. It never replaces aria-label. */
export function initTooltips() {
  const tip = h('div', { class: 'floating tip', role: 'tooltip', id: 'tooltip', hidden: true });
  document.body.append(tip);
  let timer = null;
  let current = null;
  let warmUntil = 0; // moving between tooltips skips the delay, as in Radix

  const show = (el) => {
    current = el;
    tip.textContent = el.dataset.tooltip;
    tip.hidden = false;
    tip.dataset.state = 'closed';
    place(tip, el, { placement: el.dataset.tooltipSide === 'top' ? 'top-center' : 'bottom-center', offset: 8 });
    tip.getBoundingClientRect();
    tip.dataset.state = 'open';
    el.setAttribute('aria-describedby', 'tooltip');
  };
  const hide = () => {
    clearTimeout(timer);
    if (!current) return;
    current.removeAttribute('aria-describedby');
    current = null;
    tip.dataset.state = 'closed';
    tip.hidden = true;
    warmUntil = performance.now() + 300;
  };

  document.addEventListener('pointerover', (e) => {
    const el = e.target.closest?.('[data-tooltip]');
    if (!el || el === current || e.pointerType !== 'mouse') return;
    clearTimeout(timer);
    // Data cells (like the health strip) answer instantly, as Tremor's Tracker does.
    const instant = el.hasAttribute('data-tooltip-instant') || performance.now() < warmUntil;
    timer = setTimeout(() => show(el), instant ? 0 : 500);
  });
  document.addEventListener('pointerout', (e) => {
    const el = e.target.closest?.('[data-tooltip]');
    if (el && !el.contains(e.relatedTarget)) hide();
  });
  document.addEventListener('focusin', (e) => {
    const el = e.target.closest?.('[data-tooltip]');
    if (el && el.matches(':focus-visible')) show(el);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });

  return { refresh: () => current && (tip.textContent = current.dataset.tooltip) };
}

// Roving focus ------------------------------------------------------------------------

/**
 * One tab stop per group; arrow keys move between items. `onMove` lets a
 * tablist select on focus (automatic activation).
 */
export function roving(container, selector, { onMove } = {}) {
  container.addEventListener('keydown', (e) => {
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: 'first', End: 'last' };
    if (!(e.key in keys)) return;
    const items = [...container.querySelectorAll(selector)].filter((el) => !el.disabled && !el.hidden);
    const index = items.indexOf(document.activeElement);
    if (index < 0) return;
    e.preventDefault();
    const k = keys[e.key];
    const next = k === 'first' ? 0 : k === 'last' ? items.length - 1 : (index + k + items.length) % items.length;
    items.forEach((el, i) => { el.tabIndex = i === next ? 0 : -1; });
    items[next].focus();
    onMove?.(items[next]);
  });
}

/** Makes the active item (or the first) the group's single tab stop. */
export function setTabStop(container, selector, isActive) {
  const items = [...container.querySelectorAll(selector)];
  const active = items.find(isActive) ?? items[0];
  items.forEach((el) => { el.tabIndex = el === active ? 0 : -1; });
}

// Modal helpers ----------------------------------------------------------------------------

let modalDepth = 0;
/** Makes everything behind a modal inert (unfocusable, hidden from assistive tech). */
export function setInert(on) {
  modalDepth = Math.max(0, modalDepth + (on ? 1 : -1));
  const inert = modalDepth > 0;
  for (const el of document.querySelectorAll('[data-modal-inert]')) el.inert = inert;
  document.documentElement.style.overflow = inert ? 'hidden' : '';
}

export function trapTab(container, event) {
  const focusable = [...container.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

// Toasts -------------------------------------------------------------------------------------

const MAX_TOASTS = 3;

/**
 * toast('Link copied', { description, action: { label: 'Undo', onClick } })
 * Returns a function that dismisses it.
 */
export function toast(title, { description = null, action = null, iconName = 'circle-check', duration = 4000 } = {}) {
  const list = document.getElementById('toasts');
  let timer = null;
  let remaining = duration;
  let startedAt = 0;

  const item = h('li', { class: 'toast', 'data-state': 'closed' },
    icon(iconName, { size: 16 }),
    h('div', { class: 'toast__text' },
      h('p', { class: 'toast__title' }, title),
      description ? h('p', { class: 'toast__desc' }, description) : null),
    action
      ? h('button', { type: 'button', class: 'btn btn--secondary toast__action', onClick: () => { action.onClick(); dismiss(); } }, action.label)
      : null);

  function dismiss() {
    clearTimeout(timer);
    if (item.dataset.state === 'closing') return;
    item.dataset.state = 'closing';
    afterTransition(item, () => item.remove(), 240);
  }
  const start = () => {
    startedAt = Date.now();
    clearTimeout(timer);
    timer = setTimeout(dismiss, remaining);
  };
  const pause = () => {
    clearTimeout(timer);
    remaining -= Date.now() - startedAt;
  };

  list.append(item);
  while (list.children.length > MAX_TOASTS) list.firstElementChild.remove();
  item.getBoundingClientRect();
  item.dataset.state = 'open';
  item.addEventListener('pointerenter', pause);
  item.addEventListener('pointerleave', start);
  item.addEventListener('focusin', pause);
  item.addEventListener('focusout', start);
  start();
  return dismiss;
}

// Drawer -------------------------------------------------------------------------------------

export function createDrawer(root, { onClose } = {}) {
  const panel = root.querySelector('.drawer__panel');
  let open = false;
  let returnTo = null;

  function show(trigger) {
    // Switching content while open keeps the original return target.
    if (open) return;
    returnTo = trigger ?? document.activeElement;
    open = true;
    root.hidden = false;
    setInert(true);
    root.dataset.state = 'closed';
    panel.getBoundingClientRect();
    root.dataset.state = 'open';
    // Focus the dialog itself (as Vaul does); Tab then reaches its controls.
    panel.focus({ preventScroll: true });
  }

  function hide() {
    if (!open) return;
    open = false;
    root.dataset.state = 'closed';
    setInert(false);
    afterTransition(panel, () => { if (!open) root.hidden = true; }, 480);
    if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
    onClose?.();
  }

  root.querySelector('.drawer__overlay').addEventListener('click', hide);
  for (const button of root.querySelectorAll('[data-close]')) button.addEventListener('click', hide);
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide();
    if (e.key === 'Tab') trapTab(panel, e);
  });

  // Swipe down to dismiss on touch screens (bottom-sheet layout).
  let startY = null;
  let startTime = 0;
  let dy = 0;
  for (const zone of root.querySelectorAll('.drawer__handle, .drawer__head')) {
    zone.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' || e.target.closest('button') || !matchMedia('(max-width: 640px)').matches) return;
      startY = e.clientY;
      startTime = performance.now();
      dy = 0;
      root.classList.add('is-dragging');
      zone.setPointerCapture(e.pointerId);
    });
    zone.addEventListener('pointermove', (e) => {
      if (startY == null) return;
      dy = Math.max(0, e.clientY - startY);
      panel.style.transform = `translateY(${dy}px)`;
    });
    const end = () => {
      if (startY == null) return;
      const velocity = dy / Math.max(1, performance.now() - startTime);
      startY = null;
      root.classList.remove('is-dragging');
      panel.style.transform = '';
      if (dy > 120 || velocity > 0.5) hide();
    };
    zone.addEventListener('pointerup', end);
    zone.addEventListener('pointercancel', end);
  }

  return {
    show,
    hide,
    get open() { return open; },
    parts: {
      title: root.querySelector('.drawer__title'),
      subtitle: root.querySelector('.drawer__subtitle'),
      status: root.querySelector('.drawer__status'),
      body: root.querySelector('.drawer__body'),
      foot: root.querySelector('.drawer__foot'),
    },
  };
}

// Theme ------------------------------------------------------------------------------------

export const THEMES = ['system', 'light', 'dark'];

export function themePreference() {
  try {
    return localStorage.getItem('theme') || 'system';
  } catch {
    return 'system';
  }
}

export function applyTheme(pref) {
  const dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  const root = document.documentElement;
  // Switch colours in one frame instead of animating every transition at once.
  root.classList.add('theme-switching');
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.themePref = pref;
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
  try {
    localStorage.setItem('theme', pref);
  } catch {
    // private mode: the choice just isn't remembered
  }
}

export function followSystemTheme(onChange) {
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (themePreference() === 'system') {
      applyTheme('system');
      onChange?.();
    }
  });
}

/** Replaces <span data-icon="name"> placeholders in static HTML with SVG icons. */
export function hydrateIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    el.replaceWith(icon(el.dataset.icon, { size: Number(el.dataset.size) || 16 }));
  }
}
