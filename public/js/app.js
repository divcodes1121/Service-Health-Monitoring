// The dashboard page.
//
// State lives in the URL, so any view can be shared or bookmarked; that
// includes an open service drawer. Every filter change refetches /api/summary
// and /api/usage, and every section below the filters renders from that one
// slice, so the numbers always agree.

import { renderLineChart, renderMini, sparkline } from './chart.js';
import { createCommandMenu } from './command.js';
import { h, replace } from './dom.js';
import * as f from './format.js';
import { icon } from './icons.js';
import {
  THEMES, applyTheme, createDrawer, createPopover, followSystemTheme, hydrateIcons, initTooltips,
  roving, setTabStop, themePreference, toast,
} from './ui.js';

const PRESETS = [7, 14, 30];
const DEFAULT_DAYS = 7;

const METRICS = {
  errorRate: { label: 'Error rate', title: 'Daily error rate', format: f.pct, axis: f.pctAxis },
  p95: { label: 'p95 latency', title: 'Daily p95 latency', format: f.ms, axis: f.msAxis },
  requests: { label: 'Requests', title: 'Daily requests', format: f.int, axis: f.compact },
  cost: { label: 'Spend', title: 'Daily spend', format: (v) => f.usd(v), axis: f.usdAxis },
};

const STATUS = {
  critical: { label: 'Critical', icon: 'octagon-alert', rank: 3 },
  warning: { label: 'Warning', icon: 'triangle-alert', rank: 2 },
  unknown: { label: 'No baseline', icon: 'circle-dashed', rank: 1 },
  ok: { label: 'Normal', icon: 'circle-check', rank: 0 },
};

const SIGNAL_ORDER = ['errorRate', 'p95', 'traffic', 'unitCost'];
const SIGNAL_LABEL = { errorRate: 'Error rate', p95: 'p95 latency', traffic: 'Requests / day', unitCost: 'Cost per 1M req.' };

const FLAG_TEXT = {
  p95_missing: 'p95 not reported',
  p95_invalid: 'p95 invalid',
  cost_missing: 'cost not reported',
  cost_invalid: 'cost invalid, excluded',
};

const ISSUE_ICON = {
  conflicting_row: 'split',
  duplicate_row: 'copy',
  invalid_row: 'ban',
  invalid_value: 'circle-slash',
  missing_value: 'circle-dashed',
  missing_day: 'calendar-x',
  renamed_service: 'pencil-line',
  out_of_order: 'arrow-up-down',
};

/** Short names for the at-a-glance card, where the full titles would wrap. */
const ISSUE_SHORT = {
  conflicting_row: 'Row under the wrong name',
  duplicate_row: 'Duplicate row',
  invalid_row: 'Unusable row',
  invalid_value: 'Impossible value',
  missing_value: 'Missing value',
  missing_day: 'Missing day',
  renamed_service: 'Inconsistent name',
  out_of_order: 'Row out of order',
};

const IMPACT_TEXT = {
  excluded: 'Row excluded',
  removed: 'Duplicate removed',
  unknown: 'Set to unknown',
  gap: 'Left as a gap',
  fixed: 'Fixed automatically',
};

const THEME_META = {
  system: { icon: 'monitor', label: 'Theme: system' },
  light: { icon: 'sun', label: 'Theme: light' },
  dark: { icon: 'moon', label: 'Theme: dark' },
};

const $ = (id) => document.getElementById(id);
const els = {
  freshness: $('data-freshness'),
  periodTrigger: $('period-trigger'),
  periodLabel: $('period-label'),
  periodRange: $('period-range'),
  periodPopover: $('period-popover'),
  periodOptions: $('period-options'),
  periodForm: $('period-form'),
  periodError: $('period-error'),
  from: $('from'),
  to: $('to'),
  commandTrigger: $('command-trigger'),
  commandKbd: $('command-kbd'),
  copyLink: $('copy-link'),
  themeToggle: $('theme-toggle'),
  error: $('error'),
  briefTitle: $('brief-title'),
  briefLead: $('brief-lead'),
  briefMeta: $('brief-meta'),
  servicesTrigger: $('services-trigger'),
  servicesLabel: $('services-label'),
  servicesCount: $('services-count'),
  servicesPopover: $('services-popover'),
  servicesFind: $('services-find'),
  servicesOptions: $('services-options'),
  servicesFoot: $('services-foot'),
  servicesAll: $('services-all'),
  filterNote: $('filter-note'),
  fleetRows: $('fleet-rows'),
  fleetNote: $('fleet-note'),
  fleetAxis: $('fleet-axis'),
  glanceFlow: $('glance-flow'),
  glanceList: $('glance-list'),
  search: $('search'),
  reset: $('reset'),
  attention: $('attention'),
  attentionNote: $('attention-note'),
  attentionList: $('attention-list'),
  periodNote: $('period-note'),
  kpis: $('kpis'),
  chartTitle: $('chart-title'),
  chartSub: $('chart-sub'),
  metricSwitch: $('metric-switch'),
  legend: $('legend'),
  chart: $('chart'),
  chartCaption: $('chart-caption'),
  chartTableToggle: $('chart-table-toggle'),
  chartTable: $('chart-table'),
  servicesSub: $('services-sub'),
  servicesTable: $('services-table'),
  qualityStats: $('quality-stats'),
  qualityList: $('quality-list'),
  records: $('records'),
  recordsCount: $('records-count'),
  recordsTable: $('records-table'),
  csvLink: $('csv-link'),
  rules: $('rules'),
  footerSource: $('footer-source'),
};

// State ---------------------------------------------------------------------------

function readUrl() {
  const p = new URLSearchParams(location.search);
  const from = p.get('from');
  const to = p.get('to');
  const days = Number(p.get('days'));
  return {
    days: from || to ? null : PRESETS.includes(days) ? days : DEFAULT_DAYS,
    from: from || null,
    to: to || null,
    services: (p.get('service') ?? '').split(',').map((v) => v.trim()).filter(Boolean),
    q: p.get('q') ?? '',
    metric: METRICS[p.get('metric')] ? p.get('metric') : 'errorRate',
    detail: p.get('detail') || null,
  };
}

let state = readUrl();
let summary = null;
let usage = null;
let quality = null;
let inFlight = null;
let pinned = null; // legend click keeps one series highlighted
let hovered = null; // legend hover highlights while pointing
let serviceSort = { key: 'status', dir: 'desc' };
let recordSort = { key: 'date', dir: 'desc' };
const colorOf = new Map();

function periodParams() {
  const p = new URLSearchParams();
  if (state.days) p.set('days', String(state.days));
  else {
    if (state.from) p.set('from', state.from);
    if (state.to) p.set('to', state.to);
  }
  return p;
}

function apiParams() {
  const p = periodParams();
  if (state.services.length) p.set('service', state.services.join(','));
  if (state.q) p.set('q', state.q);
  return p;
}

function viewUrl({ detail = state.detail } = {}) {
  const p = apiParams();
  if (state.days === DEFAULT_DAYS) p.delete('days');
  if (state.metric !== 'errorRate') p.set('metric', state.metric);
  if (detail) p.set('detail', detail);
  const qs = p.toString();
  return `${location.pathname}${qs ? `?${qs}` : ''}`;
}

const writeUrl = () => history.replaceState(null, '', viewUrl());
const isDefaultView = () => state.days === DEFAULT_DAYS && !state.services.length && !state.q;

function update(patch) {
  state = { ...state, ...patch };
  if ('q' in patch && document.activeElement !== els.search) els.search.value = state.q;
  load();
}

// Data ------------------------------------------------------------------------------

async function getJson(url, signal) {
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed with status ${res.status}`);
  return body;
}

async function load() {
  inFlight?.abort();
  const controller = new AbortController();
  inFlight = controller;
  writeUrl();
  document.body.classList.add('is-loading'); // the previous render stays, dimmed
  const qs = apiParams().toString();
  try {
    const [nextSummary, nextUsage] = await Promise.all([
      getJson(`/api/summary?${qs}`, controller.signal),
      getJson(`/api/usage?${qs}`, controller.signal),
    ]);
    summary = nextSummary;
    usage = nextUsage;
    els.error.hidden = true;
    withTransition(render);
  } catch (error) {
    if (error.name === 'AbortError') return;
    showError(error.message);
    document.body.classList.add('is-ready'); // show the error, not a blank page
  } finally {
    if (inFlight === controller) document.body.classList.remove('is-loading');
  }
}

/**
 * Cross-fades the page when the data changes (View Transitions API), where
 * supported. Skipped on first paint, with reduced motion, and while a menu or
 * the drawer is open: a transition briefly blocks input, and someone ticking
 * several services in a row should never lose a click.
 */
function withTransition(update) {
  const calm = document.body.classList.contains('is-ready') && !drawer.open && !servicesMenu.open && !periodPopover.open;
  if (!document.startViewTransition || !calm || matchMedia('(prefers-reduced-motion: reduce)').matches) return update();
  document.startViewTransition(update);
}

function showError(message) {
  replace(els.error,
    h('div', { class: 'callout__body' }, icon('octagon-alert', { size: 18 }),
      h('p', {}, h('strong', {}, 'Could not load the dashboard. '), message)),
    h('button', { type: 'button', class: 'btn btn--secondary btn--sm', onClick: resetFilters }, 'Reset filters'));
  els.error.hidden = false;
}

function resetFilters() {
  pinned = null;
  update({ days: DEFAULT_DAYS, from: null, to: null, services: [], q: '' });
}

/** Narrow the whole page to one service, with an Undo. */
function showOnly(name) {
  const before = { services: state.services, q: state.q };
  pinned = null;
  update({ services: [name], q: '' });
  toast(`Showing ${name} only`, {
    description: 'Every section now reflects this service.',
    iconName: 'sliders-horizontal',
    action: { label: 'Undo', onClick: () => update(before) },
  });
}

// Small builders ----------------------------------------------------------------------

const statusIcon = (status, size = 16) =>
  icon((STATUS[status] ?? STATUS.unknown).icon, { size, className: `status-icon status-icon--${status}` });

function statusBadge(status) {
  const meta = STATUS[status] ?? STATUS.unknown;
  return h('span', { class: ['badge', `badge--${status}`] }, statusIcon(status, 14), meta.label);
}

/** How big a change must be before it is coloured: the health check's warning thresholds. */
function thresholds() {
  const rules = summary?.healthWindow?.rules;
  return {
    errorRate: rules ? rules.errorRate.warnRatio - 1 : 0.3,
    p95: rules ? rules.p95.warnRatio - 1 : 0.2,
    unitCost: rules ? rules.unitCost.warnRatio - 1 : 0.15,
  };
}

function delta(fraction, { upIsBad = true, neutral = false, suffix = '', threshold, pill = false } = {}) {
  if (fraction == null) return null;
  const tone = f.tone(fraction, { upIsBad, neutral, threshold });
  const arrow = Math.abs(fraction) < 0.0005 ? null : fraction > 0 ? 'arrow-up' : 'arrow-down';
  return h('span', { class: ['delta', `delta--${tone}`, pill && 'delta--pill'] },
    arrow ? icon(arrow, { size: 12, strokeWidth: 2.25 }) : null, `${f.change(fraction)}${suffix}`);
}

function comparisonText(c = summary.comparison) {
  if (!c) return null;
  return c.partial ? `vs the ${f.plural(c.days, 'day')} before (${f.range(c.from, c.to)})` : `vs ${f.range(c.from, c.to)}`;
}

const lineKey = (color) => h('span', { class: 'line-key', style: { background: color }, 'aria-hidden': 'true' });

const addDaysIso = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const daysInclusive = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
const pctAbs = (ratio) => `${Math.round(Math.abs(ratio - 1) * 100)}%`;

function joinClauses(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

function signalClause(sig) {
  switch (sig.metric) {
    case 'errorRate': return `is failing requests ${f.times(sig.ratio)} as often as the week before (${f.pct(sig.current)})`;
    case 'p95': return `is ${f.times(sig.ratio)} slower at p95 (${f.ms(sig.current)})`;
    case 'traffic': return sig.direction === 'down'
      ? `is getting ${pctAbs(sig.ratio)} less traffic (${f.compact(sig.current)} a day)`
      : `is getting ${pctAbs(sig.ratio)} more traffic (${f.compact(sig.current)} a day)`;
    case 'unitCost': return `costs ${pctAbs(sig.ratio)} more per request`;
    default: return `changed on ${sig.metric}`;
  }
}

const sortedSignals = (signals) => [...signals].sort((a, b) => SIGNAL_ORDER.indexOf(a.metric) - SIGNAL_ORDER.indexOf(b.metric));

function formatSignalValue(sig, value) {
  if (sig.metric === 'errorRate') return f.pct(value);
  if (sig.metric === 'p95') return f.ms(value);
  if (sig.metric === 'traffic') return f.compact(value);
  return f.usd(value);
}

// Render -------------------------------------------------------------------------------

function render() {
  summary.data.services.forEach((svc, i) => colorOf.set(svc.name, `var(--series-${i + 1})`));
  if (pinned && !summary.selected.includes(pinned)) pinned = null;
  renderAppBar();
  renderBrief();
  renderFilterBar();
  renderFleet();
  renderAttention();
  renderKpis();
  renderLegend();
  drawChart({ animate: true });
  renderServicesTable();
  // The records table is the largest block on the page; build it only when open.
  if (els.records.open) renderRecords();
  else els.recordsCount.textContent = f.plural(usage.rows.length, 'row');
  renderRules(summary.healthWindow?.rules);
  document.body.classList.add('is-ready');
  if (state.detail && !drawer.open && summary.data.services.some((s) => s.name === state.detail)) openDetail(state.detail);
}

/** Whole days between the latest data and today (in the viewer's time zone). */
function dataAgeDays(latest) {
  const now = new Date();
  const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())).toISOString().slice(0, 10);
  return Math.max(0, daysInclusive(latest, today) - 1);
}

function renderAppBar() {
  const { data, period } = summary;
  const age = dataAgeDays(data.to);
  // A morning dashboard on stale data is worse than none, so say so.
  replace(els.freshness, icon('calendar', { size: 14 }), h('span', {}, `Data through ${f.day(data.to, { weekday: true, year: true })}`),
    age >= 2
      ? h('span', {
        class: 'stale', 'data-tooltip': `Nothing newer than ${f.day(data.to)} has arrived. On a live feed this would alert the data owner.`,
      }, h('i', { class: 'stale__dot', 'aria-hidden': 'true' }), `${age} days old`)
      : null);
  els.periodLabel.textContent = state.days ? `Last ${state.days} days` : 'Custom range';
  els.periodRange.textContent = f.range(period.from, period.to);
}

function renderBrief() {
  const { attention, selected, healthWindow, data } = summary;
  const statuses = data.services.filter((s) => selected.includes(s.name)).map((s) => s.status);
  let title;
  let lead;

  if (!selected.length) {
    title = 'No services match this filter';
    lead = [`Nothing matches “${state.q}”. Clear the filter to see all ${data.services.length} services.`];
  } else if (statuses.every((st) => st === 'unknown')) {
    title = 'Not enough history to judge this week';
    lead = [`The health check compares two full weeks. Choose a period ending ${f.day(addDaysIso(data.from, 13), { weekday: true })} or later.`];
  } else if (!attention.length) {
    title = `${groupName(selected)} ${selected.length === 1 ? 'is' : 'are'} healthy`;
    lead = [`Errors, latency, traffic and cost per request are within normal range for the week ending ${f.day(healthWindow.asOf, { weekday: true })}.`];
  } else {
    const n = attention.length;
    const top = attention[0];
    title = selected.length === 1 ? `${top.service} needs attention` : `${n} of ${selected.length} services ${n === 1 ? 'needs' : 'need'} attention`;
    lead = [h('strong', {}, top.service), ` ${joinClauses(sortedSignals(top.signals).map(signalClause))}.`];
    if (top.since) {
      lead.push(` It started on ${f.day(top.since, { weekday: true })}${top.rising ? ' and is still getting worse' : ''}` +
        `${top.impact?.excess ? `, with about ${approx(top.impact.excess)} more failed requests than normal so far` : ''}.`);
    }
    const others = attention.slice(1).map((a) => a.service);
    if (others.length) lead.push(` ${joinClauses(others)} also ${others.length === 1 ? 'needs' : 'need'} a look.`);
    const healthy = selected.length - n;
    if (healthy > 0) lead.push(` The other ${healthy === 1 ? 'service is' : `${healthy} services are`} normal.`);
  }

  els.briefTitle.textContent = title;
  replace(els.briefLead, lead);
  const meta = [];
  if (healthWindow) {
    meta.push(h('span', {}, icon('calendar', { size: 14 }),
      `Week ending ${f.day(healthWindow.asOf, { weekday: true })}, compared with ${f.range(healthWindow.baseline.from, healthWindow.baseline.to)}`));
  }
  meta.push(h('a', { href: '#quality' }, icon('database', { size: 14 }), `${f.plural(data.issueCount, 'data issue')} handled`));
  meta.push(h('button', { type: 'button', class: 'btn btn--secondary btn--sm brief__copy', onClick: copySummary },
    icon('copy', { size: 14 }), 'Copy summary'));
  replace(els.briefMeta, meta);
}

/** The morning check as plain text, ready to paste into a team channel. */
function plainSummary() {
  const { attention, healthWindow, kpis, period, selected } = summary;
  const lines = [];
  if (healthWindow) lines.push(`Service health, week ending ${f.day(healthWindow.asOf, { weekday: true })} (vs ${f.range(healthWindow.baseline.from, healthWindow.baseline.to)})`);
  lines.push(`${els.briefTitle.textContent}.`);
  for (const item of attention) {
    const parts = sortedSignals(item.signals).map((sig) =>
      `${SIGNAL_LABEL[sig.metric].toLowerCase()} ${formatSignalValue(sig, sig.baseline)} → ${formatSignalValue(sig, sig.current)} (${f.times(sig.ratio)})`);
    if (item.since) parts.push(`elevated since ${f.day(item.since, { weekday: true })}${item.rising ? ', still getting worse' : ''}`);
    if (item.impact?.excess) parts.push(`≈ ${approx(item.impact.excess)} extra failed requests`);
    lines.push(`• ${item.service} (${STATUS[item.status].label.toLowerCase()}): ${parts.join('; ')}`);
  }
  if (!attention.length && selected.length) lines.push('• Everything selected is within normal range.');
  const c = kpis.current;
  lines.push(`${f.range(period.from, period.to)}: error rate ${f.pct(c.errorRate)}, spend ${f.usd(c.cost)}, traffic ${f.compact(c.requestsPerDay)} requests/day.`);
  lines.push(new URL(viewUrl({ detail: null }), location.origin).href);
  return lines.join('\n');
}

async function copySummary() {
  try {
    await navigator.clipboard.writeText(plainSummary());
    toast('Summary copied', { description: 'Plain text with a link back to this view, ready to paste into a channel.', iconName: 'copy' });
  } catch {
    toast('Could not copy the summary', { description: 'Your browser blocked clipboard access.', iconName: 'info' });
  }
}

function renderFilterBar() {
  const { data, comparison } = summary;
  if (document.activeElement !== els.search) els.search.value = state.q;
  els.reset.hidden = isDefaultView();
  const chosen = state.services;
  els.servicesLabel.textContent = !chosen.length ? 'All services' : chosen.length === 1 ? chosen[0] : `${chosen.length} services`;
  els.servicesCount.textContent = chosen.length ? `${chosen.length}/${data.services.length}` : String(data.services.length);
  els.filterNote.textContent = comparison ? `Compared with ${f.range(comparison.from, comparison.to)}` : 'No earlier period to compare';
  syncServiceOptions();
}

// Services multi-select ------------------------------------------------------------------

const isIncluded = (name) => !state.services.length || state.services.includes(name);

function renderServiceOptions() {
  if (!summary) return;
  const q = els.servicesFind.value.trim().toLowerCase();
  const list = summary.data.services.filter((svc) => !q || svc.name.includes(q) || svc.region.toLowerCase().includes(q));
  replace(els.servicesOptions, list.length
    ? list.map((svc) => h('div', { class: 'check-option' },
      h('button', {
        type: 'button', class: 'check-option__toggle', role: 'checkbox', 'data-name': svc.name,
        'aria-checked': String(isIncluded(svc.name)), onClick: () => toggleService(svc.name),
      },
      h('span', { class: 'check-box' }, icon('check', { size: 12, strokeWidth: 3 })),
      statusIcon(svc.status, 16),
      h('span', {}, svc.name),
      h('span', { class: 'check-option__region' }, svc.region)),
      h('button', {
        type: 'button', class: 'btn btn--secondary check-option__only', 'aria-label': `Only ${svc.name}`,
        onClick: () => { update({ services: [svc.name] }); syncServiceOptions(); },
      }, 'Only')))
    : h('p', { class: 'menu__empty' }, `No service matches “${els.servicesFind.value.trim()}”`));
  syncServiceOptions();
}

/** Updates ticks in place, so keyboard focus never jumps while toggling. */
function syncServiceOptions() {
  if (!summary) return;
  for (const toggle of els.servicesOptions.querySelectorAll('.check-option__toggle')) {
    toggle.setAttribute('aria-checked', String(isIncluded(toggle.dataset.name)));
  }
  const total = summary.data.services.length;
  els.servicesFoot.textContent = `${state.services.length || total} of ${total} selected`;
}

function toggleService(name) {
  const all = summary.data.services.map((svc) => svc.name);
  const current = state.services.length ? state.services : all;
  const next = current.includes(name) ? current.filter((n) => n !== name) : [...current, name];
  if (!next.length) return; // at least one service stays selected
  update({ services: next.length === all.length ? [] : all.filter((n) => next.includes(n)) });
  syncServiceOptions();
}

// Daily health strip (pattern after Tremor's Tracker, with accessibility added) --------

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** "search" · "Both services" · "All 8 services": a group named the way people say it. */
const groupName = (names) => (names.length === 1 ? names[0] : names.length === 2 ? 'Both services' : `All ${names.length} services`);

function trackerText(day) {
  const head = `${f.day(day.date, { weekday: true })} · ${day.status === 'missing' ? 'No data' : capitalize(day.status)}`;
  if (day.status === 'missing') return `${head}\nNo row for this day`;
  const times = (r) => (r == null ? '' : ` (${r.toFixed(1)}× normal)`);
  return `${head}\nErrors ${f.pct(day.errorRate)}${times(day.errorRatio)}\np95 ${day.p95 == null ? 'not reported' : `${f.ms(day.p95)}${times(day.p95Ratio)}`}`;
}

/** One cell per day. Cells are mouse-only detail; the row's label carries the summary. */
function tracker(days, period) {
  return h('div', { class: 'tracker', 'aria-hidden': 'true' }, days.map((day) => h('span', {
    class: ['tracker__cell', `tracker__cell--${day.status}`, (day.date < period.from || day.date > period.to) && 'is-outside'],
    'data-tooltip': trackerText(day), 'data-tooltip-instant': true, 'data-tooltip-side': 'top',
  })));
}

function trackerSummary(days) {
  const count = (status) => days.filter((d) => d.status === status).length;
  const parts = [[count('critical'), 'critical'], [count('elevated'), 'elevated'], [count('missing'), 'without data']]
    .filter(([n]) => n).map(([n, label]) => `${n} ${label}`);
  return parts.length ? `${parts.join(', ')} of the last ${days.length} days` : `every one of the last ${days.length} days normal`;
}

function renderFleet() {
  const { timeline, data, period, selected } = summary;
  els.fleetNote.textContent = `${f.range(timeline.from, timeline.to)} · one square per day`;
  const dates = timeline.services[data.services[0].name].map((d) => d.date);
  replace(els.fleetAxis, h('span'), h('div', { class: 'fleet__ticks' },
    h('span', {}, f.day(dates[0])), h('span', {}, f.day(dates[Math.floor((dates.length - 1) / 2)])), h('span', {}, f.day(dates.at(-1)))));
  const order = [...data.services].sort((a, b) => STATUS[b.status].rank - STATUS[a.status].rank || a.name.localeCompare(b.name));
  replace(els.fleetRows, order.map((svc) => {
    const days = timeline.services[svc.name];
    return h('li', { class: ['fleet__row', !selected.includes(svc.name) && 'is-filtered-out'] },
      h('button', {
        type: 'button', class: 'fleet__name', onClick: (e) => openDetail(svc.name, e.currentTarget),
        'aria-label': `${svc.name}: ${STATUS[svc.status].label}, ${trackerSummary(days)}. Open details.`,
      }, statusIcon(svc.status, 14), h('span', {}, svc.name)),
      tracker(days, period));
  }));
}

// Incidents -------------------------------------------------------------------------------

/** "≈ 36,000": an estimate shouldn't look more precise than it is. */
function approx(n) {
  if (n >= 10_000) return f.int(Math.round(n / 1000) * 1000);
  if (n >= 1_000) return f.int(Math.round(n / 100) * 100);
  return f.int(n);
}

const describeDay = (day) => `${f.pct(day.errorRate)} errors · p95 ${f.ms(day.p95)}`;

/** Key moments of an incident, read off the daily strip: when it started, turned critical, and peaked. */
function milestones(item, days) {
  const run = days.filter((d) => item.since && d.date >= item.since && d.status !== 'missing');
  if (!run.length) return [];
  const severity = (d) => Math.max(d.errorRatio ?? 0, d.p95Ratio ?? 0);
  const first = run[0];
  const critical = run.find((d) => d.status === 'critical');
  const worst = run.reduce((w, d) => (severity(d) > severity(w) ? d : w), first);
  const steps = [{ day: first, label: 'First elevated' }];
  if (critical && critical.date !== first.date) steps.push({ day: critical, label: 'Turned critical' });
  if (worst.date !== steps.at(-1).day.date) {
    const latest = worst.date === run.at(-1).date;
    steps.push({ day: worst, label: latest && item.rising ? 'Worst day so far, still rising' : 'Worst day' });
  }
  return steps;
}

/** Does load explain it? Steady traffic points at the service itself. */
function loadContext(item) {
  const t = item.context?.trafficChange;
  if (t == null) return null;
  const change = f.change(t);
  if (Math.abs(t) < 0.1) {
    return `Traffic is steady (${change} week on week), so load doesn’t explain this. The cause is more likely inside ${item.service} or one of its dependencies.`;
  }
  return t > 0
    ? `Traffic is up ${change} week on week, which may be adding pressure.`
    : `Traffic is down ${change} week on week. Check whether requests are being turned away upstream.`;
}

function renderAllClear() {
  const { healthWindow, kpis, selected } = summary;
  const c = kpis.current;
  const d = kpis.change;
  const vs = comparisonText();
  const check = (text, change) => h('li', {}, icon('check', { size: 14, strokeWidth: 2.25 }), h('span', {}, text), change ?? null);
  return h('article', { class: 'all-clear' },
    statusIcon('ok', 22),
    h('div', {},
      h('h3', {}, `All clear for the week ending ${f.day(healthWindow.asOf, { weekday: true })}`),
      h('p', { class: 'all-clear__sub' }, `${groupName(selected)} ${selected.length === 1 ? 'is' : 'are'} within normal range${vs ? `; changes ${vs}` : ''}.`),
      h('ul', { class: 'checks' },
        check(`Error rate ${f.pct(c.errorRate)}`, delta(d?.errorRate, { threshold: thresholds().errorRate })),
        check('p95 latency normal for every service'),
        check(`Traffic ${f.compact(c.requestsPerDay)} a day`, delta(d?.requestsPerDay, { neutral: true })),
        check(`${f.usd(c.costPerMillion)} per 1M requests`, delta(d?.costPerMillion, { threshold: thresholds().unitCost })))));
}

function renderAttention() {
  const { attention, healthWindow, selected, timeline, data } = summary;
  const statuses = data.services.filter((s) => selected.includes(s.name)).map((s) => s.status);
  const judged = healthWindow && selected.length && !statuses.every((st) => st === 'unknown');
  els.attention.hidden = !judged;
  if (!judged) return;
  els.attentionNote.textContent = `Week ending ${f.day(healthWindow.asOf, { weekday: true })} vs ${f.range(healthWindow.baseline.from, healthWindow.baseline.to)}`;
  if (!attention.length) {
    replace(els.attentionList, renderAllClear());
    return;
  }

  const charts = [];
  replace(els.attentionList, attention.map((item) => {
    const days = timeline.services[item.service];
    const normal = timeline.normal[item.service];
    const dates = days.map((d) => d.date);
    const critical = new Set(item.signals.filter((sg) => sg.severity === 'critical').map((sg) => sg.metric));
    const history = (metric, label, values, format) => {
      const el = h('div', { class: 'js-mini' });
      const last = values.filter((v) => v != null).at(-1);
      charts.push([el, {
        values, dates, format, height: 76, bandFrom: item.since ? dates.indexOf(item.since) : null,
        tone: critical.has(metric) ? 'critical' : 'ink', labels: { start: f.day(dates[0]), end: f.day(dates.at(-1)) },
        reference: normal?.[metric] != null ? { value: normal[metric], label: `normal ${format(normal[metric])}` } : null,
        ariaLabel: `${item.service} ${label.toLowerCase()} by day, ${f.range(dates[0], dates.at(-1))}. Latest ${format(last)}; normal ${format(normal?.[metric])}.`,
      }]);
      return h('figure', { class: 'history' },
        h('figcaption', { class: 'history__label' }, h('span', {}, `${label} · ${days.length} days`), h('strong', {}, format(last))),
        el);
    };
    const steps = milestones(item, days);
    const context = loadContext(item);

    return h('article', { class: ['incident', `incident--${item.status}`], 'aria-labelledby': `incident-${item.service}` },
      h('div', { class: 'incident__head' },
        statusIcon(item.status, 22),
        h('h3', { class: 'incident__name', id: `incident-${item.service}` }, item.service),
        h('span', { class: 'incident__region' }, item.region),
        statusBadge(item.status),
        h('div', { class: 'incident__actions' },
          h('button', { type: 'button', class: 'btn btn--secondary btn--sm', onClick: (e) => openDetail(item.service, e.currentTarget) },
            icon('panel-right', { size: 14 }), 'Details'),
          selected.length > 1
            ? h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onClick: () => showOnly(item.service) },
              icon('sliders-horizontal', { size: 14 }), `Show only ${item.service}`)
            : null)),
      h('div', { class: 'incident__summary' },
        h('div', { class: 'compare', role: 'list' }, sortedSignals(item.signals).flatMap((sig) => [
          h('span', { class: 'compare__label', role: 'listitem' }, SIGNAL_LABEL[sig.metric]),
          h('span', { class: 'compare__before' }, formatSignalValue(sig, sig.baseline)),
          h('span', { class: 'compare__arrow' }, icon('arrow-right', { size: 14 })),
          h('span', { class: 'compare__after' }, formatSignalValue(sig, sig.current)),
          // Every signal here is a problem, so its change is coloured as bad
          // whichever way it points (a traffic drop included).
          delta(sig.ratio - 1, { pill: true, upIsBad: sig.ratio >= 1, threshold: 0 }),
        ])),
        item.impact
          ? h('div', { class: 'impact' },
            h('p', { class: 'impact__value' }, `≈ ${approx(item.impact.excess)}`),
            h('p', { class: 'impact__label' }, `more failed requests than normal since ${f.day(item.impact.since, { weekday: true })}`),
            h('p', { class: 'impact__basis' }, `${f.int(item.impact.errors)} failed of ${f.compact(item.impact.requests)}; normal rate ${f.pct(normal?.errorRate)} would mean about ${f.int(item.impact.expected)}`))
          : null),
      steps.length
        ? h('ol', { class: 'steps', 'aria-label': 'Timeline' }, steps.map((step) =>
          h('li', { class: ['step', `step--${step.day.status}`] },
            h('span', { class: 'step__dot', 'aria-hidden': 'true' }),
            h('p', { class: 'step__date' }, f.day(step.day.date, { weekday: true })),
            h('p', { class: 'step__label' }, step.label),
            h('p', { class: 'step__detail' }, describeDay(step.day)))))
        : null,
      context ? h('p', { class: 'incident__context' }, icon('activity', { size: 14 }), h('span', {}, context)) : null,
      h('div', { class: 'incident__history' },
        history('errorRate', 'Error rate', days.map((d) => d.errorRate ?? null), f.pct),
        history('p95', 'p95 latency', days.map((d) => d.p95 ?? null), f.ms)));
  }));
  for (const [el, opts] of charts) renderMini(el, opts);
}

function renderKpis() {
  const { kpis, series, period, selected, comparison } = summary;
  const c = kpis.current;
  const p = kpis.previous;
  const d = kpis.change;
  const vs = comparisonText();
  const t = thresholds();
  els.periodNote.textContent = `${f.range(period.from, period.to)}${vs ? ` ${vs}` : ' · no earlier data to compare with'}`;

  if (!selected.length) {
    replace(els.kpis, h('p', { class: 'empty', style: { padding: '20px 24px' } }, 'No services match the current filters.'));
    return;
  }

  const legend = comparison
    ? h('div', { class: 'kpi__legend' },
      h('span', {}, h('i', { class: 'legend-swatch' }), f.range(period.from, period.to)),
      h('span', {}, h('i', { class: 'legend-swatch legend-swatch--dashed' }), f.range(comparison.from, comparison.to)))
    : null;

  const tiles = [
    {
      label: 'Error rate', question: 'Are more requests failing than before?', value: f.pct(c.errorRate),
      delta: delta(d?.errorRate, { threshold: t.errorRate, pill: true }), was: p ? `was ${f.pct(p.errorRate)}` : null,
      foot: `${f.int(c.errors)} failed of ${f.compact(c.requests)} requests`,
      mini: { values: series.total.errorRate, previous: series.previousTotal?.errorRate, format: f.pct },
    },
    {
      label: 'Spend', question: 'Is cost growing faster than traffic?', value: f.usd(c.cost),
      // Spend rising with traffic is not bad in itself; cost per request is the efficiency signal.
      delta: delta(d?.costPerDay, { neutral: true, suffix: ' / day', pill: true }), was: p ? `was ${f.usd(p.costPerDay)} / day` : null,
      foot: [`${f.usd(c.costPerMillion)} per 1M requests `, delta(d?.costPerMillion, { threshold: t.unitCost })],
      warn: c.costUnknownDays ? `Excludes ${f.plural(c.costUnknownDays, 'day')} with an invalid cost.` : null,
      mini: { values: series.total.cost, previous: series.previousTotal?.cost, format: (v) => f.usd(v) },
    },
    {
      label: 'Traffic', question: 'Is demand normal?', value: f.compact(c.requestsPerDay), unit: 'requests / day',
      delta: delta(d?.requestsPerDay, { neutral: true, pill: true }), was: p ? `was ${f.compact(p.requestsPerDay)}` : null,
      foot: `${f.compact(c.requests)} requests in ${f.plural(period.days, 'day')}`,
      mini: { values: series.total.requests, previous: series.previousTotal?.requests, format: f.compact },
    },
  ];

  const charts = [];
  replace(els.kpis, tiles.map((tile) => {
    const chart = h('div', { class: 'kpi__chart js-mini' });
    charts.push([chart, tile.mini]);
    return h('article', { class: 'kpi' },
      h('h3', { class: 'kpi__label' }, tile.label),
      h('p', { class: 'kpi__question' }, tile.question),
      h('p', { class: 'kpi__value' }, tile.value, tile.unit ? h('span', { class: 'kpi__unit' }, tile.unit) : null),
      h('p', { class: 'kpi__delta' },
        tile.delta ?? h('span', { class: 'delta delta--pill delta--flat' }, 'No comparison'),
        tile.was ? h('span', {}, tile.was) : null),
      chart,
      legend?.cloneNode(true),
      h('p', { class: 'kpi__foot' }, tile.foot),
      tile.warn ? h('p', { class: 'kpi__warn' }, icon('info', { size: 14 }), tile.warn) : null);
  }));
  for (const [el, mini] of charts) renderMini(el, { ...mini, dates: series.dates, height: 64 });
}

// Chart -------------------------------------------------------------------------------

function emphasisSet() {
  const names = summary.selected;
  if (hovered) return new Set([hovered]);
  if (pinned) return new Set([pinned]);
  if (names.length <= 4) return new Set(names);
  const flagged = summary.attention.map((a) => a.service);
  return new Set(flagged.length ? flagged : names);
}

function renderLegend() {
  replace(els.legend, summary.selected.map((name) =>
    h('button', {
      type: 'button', class: 'legend-item', 'data-name': name, 'aria-pressed': String(pinned === name),
      onPointerenter: (e) => { if (e.pointerType === 'mouse') { hovered = name; drawChart(); } },
      onPointerleave: () => { if (hovered) { hovered = null; drawChart(); } },
      onClick: () => { pinned = pinned === name ? null : name; drawChart(); },
    }, h('span', { class: 'line-key' }), name)));
  for (const tab of els.metricSwitch.querySelectorAll('[role="tab"]')) {
    const selected = tab.dataset.metric === state.metric;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
}

function renderLegendState(emph) {
  for (const item of els.legend.querySelectorAll('.legend-item')) {
    const name = item.dataset.name;
    item.setAttribute('aria-pressed', String(pinned === name));
    item.classList.toggle('is-muted', !emph.has(name));
    item.querySelector('.line-key').style.background = emph.has(name) ? colorOf.get(name) : 'var(--deemph)';
  }
}

function drawChart({ animate = false } = {}) {
  if (!summary) return;
  const metric = METRICS[state.metric];
  const { dates, weekend, services } = summary.series;
  const names = summary.selected;
  els.chartTitle.textContent = metric.title;

  if (!names.length) {
    replace(els.chart, h('p', { class: 'empty' }, 'No services match the current filters.'));
    els.chartCaption.textContent = '';
    els.chartSub.textContent = '';
    return;
  }

  const emph = emphasisSet();
  renderLegendState(emph);
  const series = names.map((name) => ({
    id: name, label: name, color: colorOf.get(name), values: services[name][state.metric], emphasis: emph.has(name),
  }));

  // Shade the days a flagged service has been elevated, when that started
  // inside this period and the metric is one the check judges.
  const judged = state.metric === 'errorRate' || state.metric === 'p95';
  const bands = judged
    ? summary.attention
      .filter((a) => a.since && emph.has(a.service) && a.signals.some((sig) => sig.metric === state.metric))
      .map((a) => ({ index: dates.indexOf(a.since), label: `${a.service} elevated since ${f.day(a.since)}` }))
    : [];

  const highlighted = names.filter((n) => emph.has(n));
  els.chartSub.textContent = `${f.range(dates[0], dates.at(-1))} · ${f.plural(names.length, 'service')}` +
    (highlighted.length < names.length ? ` · highlighting ${highlighted.join(', ')}` : '');

  const peak = series.flatMap((sr) => sr.values.map((v, i) => ({ v, i, name: sr.label }))).filter((p) => p.v != null).sort((a, b) => b.v - a.v)[0];
  const ariaLabel = `${metric.title}, ${f.range(dates[0], dates.at(-1))}, ${f.plural(names.length, 'service')}.` +
    (peak ? ` Highest: ${peak.name} at ${metric.format(peak.v)} on ${f.day(dates[peak.i])}.` : '') +
    ' Use the arrow keys to read each day.';

  // With one service in focus, draw its normal level so "how far off" is visible.
  const focus = highlighted.length === 1 && judged ? summary.timeline.normal[highlighted[0]]?.[state.metric] : null;
  const reference = focus != null ? { value: focus, label: `${highlighted[0]} normal · ${metric.format(focus)}` } : null;

  renderLineChart(els.chart, { dates, weekend, series, format: metric.format, axisFormat: metric.axis, bands, ariaLabel, animate, reference });

  const notes = [];
  const ratio = summary.insights.weekendTrafficRatio;
  if (weekend.some(Boolean)) notes.push(`Shaded columns are weekends${ratio ? `, when traffic runs about ${Math.round((1 - ratio) * 100)}% lower` : ''}.`);
  if (judged) {
    for (const a of summary.attention.filter((x) => x.since && x.since < dates[0] && emph.has(x.service))) {
      notes.push(`${a.service} has been elevated since ${f.day(a.since)}, before this period starts.`);
    }
  }
  if (series.some((sr) => sr.values.some((v) => v == null))) notes.push('Gaps are days with no valid value (see Data quality).');
  if (state.metric === 'p95') notes.push('p95 is per service; percentiles from different services cannot be combined.');
  els.chartCaption.textContent = notes.join(' ');

  if (!els.chartTable.hidden) renderChartTable();
}

function renderChartTable() {
  const metric = METRICS[state.metric];
  const { dates, services } = summary.series;
  const names = summary.selected;
  replace(els.chartTable,
    h('div', { class: 'table-scroll' },
      h('table', { class: 'table table--dense' },
        h('caption', { class: 'sr-only' }, `${metric.title} by service`),
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Date'), names.map((n) => h('th', { scope: 'col', class: 'is-num' }, n)))),
        h('tbody', {}, dates.map((d, i) => h('tr', {},
          h('th', { scope: 'row', class: 'mono' }, f.day(d, { weekday: true })),
          names.map((n) => h('td', { class: 'is-num' }, services[n][state.metric][i] == null ? '—' : metric.format(services[n][state.metric][i])))))))));
}

// Tables (sorting model after TanStack Table: a column says how to read its
// value; the table owns sort state; the header carries aria-sort) ---------------

function sortRows(rows, columns, sort, tiebreak) {
  const col = columns.find((c) => c.key === sort.key);
  const dir = sort.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = col.value(a);
    const vb = col.value(b);
    if (va === vb) return tiebreak(a, b);
    if (va == null) return 1;
    if (vb == null) return -1;
    return (va < vb ? -1 : 1) * dir;
  });
}

function headerRow(columns, sort, onSort) {
  return h('tr', {}, columns.map((c) => {
    if (!c.value) return h('th', { scope: 'col', class: c.num ? 'is-num' : null }, c.label);
    const active = sort.key === c.key;
    return h('th', { scope: 'col', class: c.num ? 'is-num' : null, 'aria-sort': active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none' },
      h('button', {
        type: 'button', class: 'sort',
        onClick: () => onSort(active ? { key: c.key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: c.firstDir ?? 'desc' }),
      }, c.label, icon(active && sort.dir === 'asc' ? 'arrow-up' : 'arrow-down', { size: 12, strokeWidth: 2.25 })));
  }));
}

const SERVICE_COLUMNS = [
  { key: 'name', label: 'Service', value: (r) => r.name, firstDir: 'asc' },
  { key: 'status', label: 'Status', value: (r) => STATUS[r.status]?.rank ?? 0 },
  { key: 'requestsPerDay', label: 'Requests / day', num: true, value: (r) => r.current.requestsPerDay, cell: (r) => [f.compact(r.current.requestsPerDay), delta(r.change?.requestsPerDay, { neutral: true })] },
  { key: 'errorRate', label: 'Error rate', num: true, value: (r) => r.current.errorRate, cell: (r) => [f.pct(r.current.errorRate), delta(r.change?.errorRate, { threshold: thresholds().errorRate })] },
  { key: 'p95', label: 'p95 (median day)', num: true, value: (r) => r.current.p95, cell: (r) => [f.ms(r.current.p95), delta(r.change?.p95, { threshold: thresholds().p95 })] },
  { key: 'cost', label: 'Spend', num: true, value: (r) => r.current.cost, cell: (r) => [h('span', { title: r.current.costUnknownDays ? `Excludes ${f.plural(r.current.costUnknownDays, 'day')} with an invalid cost` : null }, f.usd(r.current.cost), r.current.costUnknownDays ? '*' : ''), delta(r.change?.costPerDay, { neutral: true, suffix: ' / day' })] },
  { key: 'costPerMillion', label: '$ per 1M req.', num: true, value: (r) => r.current.costPerMillion, cell: (r) => [f.usd(r.current.costPerMillion), delta(r.change?.costPerMillion, { threshold: thresholds().unitCost })] },
  { key: 'trend', label: 'Daily error rate' },
  { key: 'go', label: '' },
];

function renderServicesTable() {
  const rows = sortRows(summary.services, SERVICE_COLUMNS, serviceSort,
    (a, b) => (b.change?.errorRate ?? 0) - (a.change?.errorRate ?? 0) || a.name.localeCompare(b.name));
  const vs = comparisonText();
  els.servicesSub.textContent = `${f.range(summary.period.from, summary.period.to)}${vs ? `, changes ${vs}` : ''}. Select a service for details.`;

  const body = rows.length
    ? rows.map((r) => h('tr', { onClick: (e) => { if (!e.target.closest('button')) openDetail(r.name, e.currentTarget.querySelector('.service-cell')); } },
      h('th', { scope: 'row' },
        h('button', { type: 'button', class: 'service-cell', onClick: (e) => openDetail(r.name, e.currentTarget) },
          lineKey(colorOf.get(r.name)),
          h('span', { class: 'service-cell__name' }, r.name), ' ',
          h('span', { class: 'service-cell__region' }, r.region),
          h('span', { class: 'sr-only' }, ', open details'))),
      h('td', {}, statusBadge(r.status)),
      SERVICE_COLUMNS.filter((c) => c.cell).map((c) => h('td', { class: 'is-num' }, h('div', { class: 'cell-stack' }, c.cell(r)))),
      h('td', { class: 'spark-cell' }, sparkline(summary.series.services[r.name].errorRate, {
        tone: r.status === 'critical' || r.status === 'warning' ? r.status : 'muted',
      })),
      h('td', {}, icon('chevron-right', { size: 16, className: 'row-chevron' }))))
    : [h('tr', {}, h('td', { colspan: SERVICE_COLUMNS.length, class: 'empty' }, 'No services match the current filters.'))];

  replace(els.servicesTable,
    h('caption', { class: 'sr-only' }, 'Per-service summary for the selected period'),
    h('thead', {}, headerRow(SERVICE_COLUMNS, serviceSort, (next) => { serviceSort = next; renderServicesTable(); })),
    h('tbody', {}, body));
}

const RECORD_COLUMNS = [
  { key: 'date', label: 'Date', value: (r) => r.date },
  { key: 'service', label: 'Service', value: (r) => r.service, firstDir: 'asc' },
  { key: 'requests', label: 'Requests', num: true, value: (r) => r.requests },
  { key: 'errors', label: 'Errors', num: true, value: (r) => r.errors },
  { key: 'error_rate', label: 'Error rate', num: true, value: (r) => r.error_rate },
  { key: 'p95_ms', label: 'p95', num: true, value: (r) => r.p95_ms },
  { key: 'cost_usd', label: 'Spend', num: true, value: (r) => r.cost_usd },
  { key: 'notes', label: 'Notes' },
];

function renderRecords() {
  const rows = sortRows(usage.rows, RECORD_COLUMNS, recordSort, (a, b) => a.service.localeCompare(b.service));
  els.recordsCount.textContent = f.plural(rows.length, 'row');
  els.csvLink.href = `/api/usage?${apiParams().toString()}&format=csv`;
  replace(els.recordsTable,
    h('caption', { class: 'sr-only' }, 'Daily records for the current filters'),
    h('thead', {}, headerRow(RECORD_COLUMNS, recordSort, (next) => { recordSort = next; renderRecords(); })),
    h('tbody', {}, rows.length
      ? rows.map((r) => h('tr', {},
        h('td', { class: 'mono' }, f.day(r.date, { weekday: true })),
        h('td', {}, h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px' } }, lineKey(colorOf.get(r.service)), r.service)),
        h('td', { class: 'is-num' }, f.int(r.requests)),
        h('td', { class: 'is-num' }, f.int(r.errors)),
        h('td', { class: 'is-num' }, f.pct(r.error_rate)),
        h('td', { class: 'is-num' }, f.ms(r.p95_ms)),
        h('td', { class: 'is-num' }, f.usd(r.cost_usd)),
        h('td', {}, r.flags.map((flag) => h('span', { class: 'flag' }, FLAG_TEXT[flag] ?? flag)))))
      : h('tr', {}, h('td', { colspan: RECORD_COLUMNS.length, class: 'empty' }, 'No rows for the current filters.'))));
}

// Data quality (independent of filters, loaded once) ---------------------------------

function renderQuality(report) {
  quality = report;
  els.footerSource.textContent = `Source: service-usage.json · ${f.int(report.rawRows)} rows, ${f.int(report.cleanRows)} used`;
  if (drawer.open && lastDetail?.name === state.detail) renderDetail(lastDetail.name, lastDetail.data);
  replace(els.glanceFlow,
    h('strong', {}, f.int(report.rawRows)), ' rows in the file', icon('arrow-right', { size: 14 }),
    h('strong', {}, f.int(report.cleanRows)), ` used · ${f.plural(report.issueCount, 'issue')} handled, none guessed`);
  replace(els.glanceList, report.groups.map((group) => h('li', {},
    icon(ISSUE_ICON[group.type] ?? 'info', { size: 14 }),
    h('span', {}, ISSUE_SHORT[group.type] ?? group.title, group.count > 1 ? h('span', { class: 'glance__impact' }, `  ×${group.count}`) : null),
    h('span', { class: 'glance__impact' }, IMPACT_TEXT[group.impact] ?? group.impact))));

  replace(els.qualityStats, [
    ['Rows in file', report.rawRows],
    ['Rows used', report.cleanRows],
    ['Rows removed', report.rowsRemoved],
    ['Issues handled', report.issueCount],
  ].map(([label, value]) => h('div', {}, h('dt', {}, label), h('dd', {}, f.int(value)))));

  replace(els.qualityList, report.groups.map((group) =>
    h('li', { class: 'issue', 'aria-labelledby': `issue-${group.type}` },
      h('span', { class: 'issue__icon' }, icon(ISSUE_ICON[group.type] ?? 'info', { size: 15 })),
      h('div', { class: 'issue__head' },
        h('h3', { class: 'issue__title', id: `issue-${group.type}` }, group.title),
        h('span', { class: 'issue__impact' }, IMPACT_TEXT[group.impact] ?? group.impact),
        h('span', { class: 'issue__count' }, `× ${group.count}`)),
      h('p', { class: 'issue__action' }, group.action),
      h('ul', { class: 'issue__items' }, group.items.map((item) =>
        h('li', { class: 'issue__item' },
          h('span', { class: 'issue__where' }, item.date ? f.day(item.date, { weekday: true }) : `Row ${item.row}`, item.service ? h('strong', {}, item.service) : null),
          h('span', { class: 'issue__detail' }, item.detail),
          item.date && item.service
            ? h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onClick: () => viewIssue(item) }, 'View', icon('arrow-right', { size: 14 }))
            : h('span'),
          item.hint ? h('p', { class: 'issue__hint' }, icon('info', { size: 14 }), item.hint) : null))))));
}

/** Jumps to the week around an issue, on the metric it affects. */
function viewIssue(item) {
  const service = item.likelyService ?? item.service;
  const metric = item.field === 'p95_ms' ? 'p95' : item.field === 'cost_usd' ? 'cost' : 'requests';
  const { from: dataFrom, to: dataTo } = summary.data;
  const clamp = (d) => (d < dataFrom ? dataFrom : d > dataTo ? dataTo : d);
  pinned = null;
  update({ services: [service], days: null, from: clamp(addDaysIso(item.date, -3)), to: clamp(addDaysIso(item.date, 3)), q: '', metric });
  document.getElementById('trend').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function renderRules(rules) {
  if (!rules) return;
  const x = (r) => `${r}×`;
  const code = (text) => h('code', {}, text);
  replace(els.rules,
    h('dt', {}, 'Windows'), h('dd', {}, 'The 7 days ending on the last day of the period vs the 7 days before. Whole weeks, so weekend dips cancel out.'),
    h('dt', {}, 'Error rate'), h('dd', {}, 'Warning at ', code(`≥ ${x(rules.errorRate.warnRatio)} and +${(rules.errorRate.warnMinRise * 100).toFixed(1)} pt`), '; critical at ', code(`≥ ${x(rules.errorRate.critRatio)} and +${(rules.errorRate.critMinRise * 100).toFixed(2)} pt`), '. Both bars must be met, so tiny rates don’t raise alarms.'),
    h('dt', {}, 'p95 latency'), h('dd', {}, 'Median day. Warning at ', code(`≥ ${x(rules.p95.warnRatio)}`), '; critical at ', code(`≥ ${x(rules.p95.critRatio)}`), '.'),
    h('dt', {}, 'Cost per request'), h('dd', {}, 'Warning at ', code(`≥ ${x(rules.unitCost.warnRatio)}`), '.'),
    h('dt', {}, 'Traffic'), h('dd', {}, 'Warning when it falls to ', code(`≤ ${x(rules.traffic.dropRatio)}`), ' or rises to ', code(`≥ ${x(rules.traffic.surgeRatio)}`), '.'),
    h('dt', {}, 'Elevated since'), h('dd', {}, 'The first day of the current run of days above the service’s normal level, where normal is the median of all earlier days.'));
}

// Service drawer -----------------------------------------------------------------------

const drawer = createDrawer($('drawer'), {
  onClose: () => {
    state.detail = null;
    writeUrl();
  },
});

/** Services in the order the daily-health panel lists them: worst first. */
const serviceOrder = () => [...summary.data.services]
  .sort((a, b) => STATUS[b.status].rank - STATUS[a.status].rank || a.name.localeCompare(b.name))
  .map((svc) => svc.name);

function stepDetail(direction) {
  if (!drawer.open || !state.detail) return;
  const order = serviceOrder();
  const next = order[(order.indexOf(state.detail) + direction + order.length) % order.length];
  openDetail(next);
}

async function openDetail(name, trigger) {
  const meta = summary.data.services.find((svc) => svc.name === name);
  if (!meta) return;
  state.detail = name;
  writeUrl();
  const { parts } = drawer;
  replace(parts.status, statusIcon(meta.status, 22));
  parts.title.textContent = name;
  replace(parts.subtitle, h('span', { class: 'mono' }, meta.region), statusBadge(meta.status));
  replace(parts.body, h('p', { class: 'skeleton-text' }, 'Loading details…'));
  replace(parts.foot,
    h('button', { type: 'button', class: 'btn btn--primary', onClick: () => { drawer.hide(); showOnly(name); } },
      icon('sliders-horizontal', { size: 14 }), `Show only ${name}`),
    h('button', { type: 'button', class: 'btn btn--secondary', onClick: () => copyLink(new URL(viewUrl({ detail: name }), location.origin).href) },
      icon('link', { size: 14 }), 'Copy link'));
  drawer.show(trigger);

  try {
    const p = periodParams();
    p.set('service', name);
    const detail = await getJson(`/api/summary?${p}`);
    if (state.detail === name) renderDetail(name, detail);
  } catch (error) {
    replace(parts.body, h('p', { class: 'empty' }, `Could not load details: ${error.message}`));
  }
}

let lastDetail = null;

function renderDetail(name, d) {
  lastDetail = { name, data: d };
  const health = d.attention.find((a) => a.service === name);
  const status = d.data.services.find((svc) => svc.name === name)?.status ?? 'unknown';
  const svc = d.services[0];
  const vs = comparisonText(d.comparison);
  const asOf = d.healthWindow?.asOf;

  let verdict;
  if (health) {
    verdict = h('div', { class: 'drawer__verdict' },
      h('ul', {}, sortedSignals(health.signals).map((sig) =>
        h('li', {}, h('strong', {}, SIGNAL_LABEL[sig.metric]), ` ${formatSignalValue(sig, sig.current)}, up from ${formatSignalValue(sig, sig.baseline)} the week before (${f.times(sig.ratio)}).`))),
      health.since
        ? h('p', { class: 'incident__since', style: { marginTop: '12px' } }, icon('clock', { size: 14 }),
          h('span', {}, 'Elevated since ', h('strong', {}, f.day(health.since, { weekday: true })), health.rising ? [' · ', h('strong', {}, 'still getting worse')] : null))
        : null);
  } else if (status === 'unknown') {
    verdict = h('p', { class: 'drawer__verdict' }, 'Not enough history to judge this week. The check needs two full weeks.');
  } else {
    verdict = h('p', { class: 'drawer__verdict' }, `Within normal range on errors, latency, traffic and cost per request for the week ending ${f.day(asOf, { weekday: true })}.`);
  }

  const critical = new Set((health?.signals ?? []).filter((sg) => sg.severity === 'critical').map((sg) => sg.metric));
  const labels = { start: f.day(d.period.from), end: f.day(d.period.to) };
  const normal = d.timeline.normal[name];
  const normalLine = (value, format) => (value != null ? { value, label: `normal ${format(value)}` } : null);
  const multiples = [
    { label: 'Error rate', value: f.pct(svc.current.errorRate), delta: delta(svc.change?.errorRate, { threshold: thresholds().errorRate }), mini: { values: d.series.total.errorRate, previous: d.series.previousTotal?.errorRate, tone: critical.has('errorRate') ? 'critical' : 'ink', format: f.pct, reference: normalLine(normal?.errorRate, f.pct) } },
    { label: 'p95 latency (median day)', value: f.ms(svc.current.p95), delta: delta(svc.change?.p95, { threshold: thresholds().p95 }), mini: { values: d.series.services[name].p95, tone: critical.has('p95') ? 'critical' : 'ink', format: f.ms, reference: normalLine(normal?.p95, f.ms) } },
    { label: 'Requests / day', value: f.compact(svc.current.requestsPerDay), delta: delta(svc.change?.requestsPerDay, { neutral: true }), mini: { values: d.series.total.requests, previous: d.series.previousTotal?.requests, format: f.compact } },
    { label: 'Spend', value: f.usd(svc.current.cost), delta: delta(svc.change?.costPerDay, { neutral: true, suffix: ' / day' }), mini: { values: d.series.services[name].cost, previous: d.series.previousTotal?.cost, format: (v) => f.usd(v) } },
  ];

  const issues = (quality?.groups ?? [])
    .flatMap((g) => g.items.map((item) => ({ ...item, type: g.type })))
    .filter((item) => item.service === name || item.likelyService === name);

  const days = d.timeline.services[name];
  const charts = [];
  replace(drawer.parts.body,
    h('section', { class: 'drawer__section' }, h('h3', {}, `Health, week ending ${f.day(asOf, { weekday: true })}`), verdict),
    h('section', { class: 'drawer__section' },
      h('h3', {}, `Daily health, ${f.range(d.timeline.from, d.timeline.to)}`),
      h('div', { role: 'img', 'aria-label': `${name}: ${trackerSummary(days)}.` }, tracker(days, d.period))),
    h('section', { class: 'drawer__section' },
      h('h3', {}, `${f.range(d.period.from, d.period.to)}${vs ? `, ${vs}` : ''}`),
      h('div', { class: 'multiples' }, multiples.map((m) => {
        const chart = h('div', { class: 'js-mini' });
        charts.push([chart, m.mini]);
        return h('figure', { class: 'multiple' },
          h('div', { class: 'multiple__head' }, h('figcaption', { class: 'multiple__label' }, m.label), m.delta),
          h('p', { class: 'multiple__value' }, m.value),
          chart);
      }))),
    h('section', { class: 'drawer__section' },
      h('h3', {}, 'Data issues for this service'),
      issues.length
        ? issues.map((item) => h('div', { class: 'drawer-issue' }, icon(ISSUE_ICON[item.type] ?? 'info', { size: 14 }),
          h('p', {}, h('span', { class: 'mono' }, f.day(item.date, { weekday: true })), ' · ', item.likelyService === name && item.service !== name ? item.hint : item.detail)))
        : h('p', { class: 'empty' }, 'None. Every row for this service was clean.')));
  for (const [el, mini] of charts) renderMini(el, { ...mini, dates: d.series.dates, height: 76, labels });
}

// Period picker ------------------------------------------------------------------------

const periodPopover = createPopover({
  trigger: els.periodTrigger,
  panel: els.periodPopover,
  placement: 'bottom-start',
  onOpen: renderPeriodOptions,
  initialFocus: () => els.periodOptions.querySelector('[tabindex="0"]'),
});

function renderPeriodOptions() {
  if (!summary) return;
  const { data, period } = summary;
  replace(els.periodOptions, PRESETS.map((n) => {
    const from = addDaysIso(data.to, -(n - 1));
    return h('button', {
      type: 'button', class: 'menu-option', role: 'radio', 'aria-checked': String(state.days === n),
      onClick: () => { periodPopover.hide(); update({ days: n, from: null, to: null }); },
    }, icon('check', { size: 16, strokeWidth: 2.25 }), `Last ${n} days`,
    h('span', { class: 'menu-option__hint' }, f.range(from < data.from ? data.from : from, data.to)));
  }));
  setTabStop(els.periodOptions, '.menu-option', (el) => el.getAttribute('aria-checked') === 'true');
  for (const input of [els.from, els.to]) {
    input.min = data.from;
    input.max = data.to;
    input.removeAttribute('aria-invalid');
  }
  els.from.value = period.from;
  els.to.value = period.to;
  els.periodError.hidden = true;
  submitted = false;
}

// Form validation in the React Hook Form style: validate on submit, then
// re-validate as the user edits.
let submitted = false;
function validateRange() {
  const { from: min, to: max } = summary.data;
  const from = els.from.value;
  const to = els.to.value;
  if (!from) return { field: els.from, message: 'Choose a start date.' };
  if (!to) return { field: els.to, message: 'Choose an end date.' };
  if (from > to) return { field: els.from, message: 'The start date must be on or before the end date.' };
  if (from < min || from > max) return { field: els.from, message: `Data covers ${f.range(min, max)}.` };
  if (to < min || to > max) return { field: els.to, message: `Data covers ${f.range(min, max)}.` };
  return null;
}
function showRangeError(error) {
  for (const input of [els.from, els.to]) input.setAttribute('aria-invalid', String(error?.field === input));
  els.periodError.hidden = !error;
  if (error) replace(els.periodError, icon('info', { size: 14 }), error.message);
}

// Theme, links, shortcuts -------------------------------------------------------------------

function syncThemeButton() {
  const meta = THEME_META[themePreference()] ?? THEME_META.system;
  replace(els.themeToggle, icon(meta.icon));
  els.themeToggle.setAttribute('aria-label', `${meta.label}. Click to change.`);
  els.themeToggle.dataset.tooltip = meta.label;
  tooltips.refresh();
}

async function copyLink(url = location.href) {
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied', { description: 'It opens this exact view, filters included.', iconName: 'link' });
  } catch {
    toast('Could not copy the link', { description: url, iconName: 'info', duration: 8000 });
  }
}

function commands() {
  if (!summary) return [];
  const list = [];
  for (const svc of summary.data.services) {
    list.push({
      group: 'Services', label: svc.name, hint: STATUS[svc.status]?.label, iconNode: statusIcon(svc.status),
      keywords: `${svc.region} details`, run: () => openDetail(svc.name),
    });
  }
  for (const svc of summary.data.services) {
    list.push({ group: 'Filter', label: `Show only ${svc.name}`, icon: 'sliders-horizontal', keywords: svc.region, searchOnly: true, run: () => showOnly(svc.name) });
  }
  for (const n of PRESETS) {
    list.push({ group: 'Period', label: `Last ${n} days`, icon: 'calendar', hint: state.days === n ? 'Current' : null, run: () => update({ days: n, from: null, to: null }) });
  }
  for (const [key, metric] of Object.entries(METRICS)) {
    list.push({
      group: 'Chart', label: `Chart ${metric.label.toLowerCase()}`, icon: 'chart-line', hint: state.metric === key ? 'Current' : null,
      run: () => { setMetric(key); document.getElementById('trend').scrollIntoView({ block: 'start' }); },
    });
  }
  list.push(
    { group: 'Actions', label: 'Copy summary for a channel', icon: 'copy', keywords: 'share text report standup', run: copySummary },
    { group: 'Actions', label: 'Copy link to this view', icon: 'link', keywords: 'share url', run: () => copyLink() },
    { group: 'Actions', label: 'Print or save as PDF', icon: 'printer', keywords: 'export pdf report', run: () => window.print() },
    { group: 'Actions', label: 'Download CSV', icon: 'download', keywords: 'export records', run: () => { els.csvLink.click(); } },
    { group: 'Actions', label: 'Go to data quality', icon: 'database', keywords: 'issues cleaning', run: () => document.getElementById('quality').scrollIntoView({ block: 'start' }) },
    { group: 'Actions', label: 'Reset filters', icon: 'rotate-ccw', keywords: 'clear default', run: resetFilters },
    ...THEMES.map((pref) => ({
      group: 'Theme', label: `Use ${pref} theme`, icon: THEME_META[pref].icon, hint: themePreference() === pref ? 'Current' : null, keywords: 'appearance dark light mode',
      run: () => { applyTheme(pref); syncThemeButton(); },
    })),
  );
  return list;
}

function setMetric(metric) {
  state.metric = metric;
  writeUrl();
  renderLegend();
  drawChart({ animate: true });
}

// Wiring ---------------------------------------------------------------------------------

hydrateIcons();
const tooltips = initTooltips();
const commandMenu = createCommandMenu($('cmdk'), commands);
syncThemeButton();
followSystemTheme(syncThemeButton);

const isMac = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? '');
els.commandKbd.textContent = isMac ? '⌘K' : 'Ctrl K';
els.commandTrigger.addEventListener('click', () => commandMenu.open());
els.copyLink.addEventListener('click', () => copyLink());
els.themeToggle.addEventListener('click', () => {
  const next = THEMES[(THEMES.indexOf(themePreference()) + 1) % THEMES.length];
  applyTheme(next);
  syncThemeButton();
});

els.periodForm.addEventListener('submit', (e) => {
  e.preventDefault();
  submitted = true;
  const error = validateRange();
  showRangeError(error);
  if (error) {
    error.field.focus();
    return;
  }
  periodPopover.hide();
  update({ days: null, from: els.from.value, to: els.to.value });
});
for (const input of [els.from, els.to]) input.addEventListener('input', () => { if (submitted) showRangeError(validateRange()); });
roving(els.periodOptions, '.menu-option');

const servicesMenu = createPopover({
  trigger: els.servicesTrigger,
  panel: els.servicesPopover,
  placement: 'bottom-start',
  onOpen: () => {
    els.servicesFind.value = '';
    renderServiceOptions();
  },
  initialFocus: () => els.servicesFind,
});
els.servicesFind.addEventListener('input', renderServiceOptions);
els.servicesFind.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    els.servicesOptions.querySelector('.check-option__toggle')?.focus();
  }
});
els.servicesAll.addEventListener('click', () => {
  update({ services: [] });
  syncServiceOptions();
});
roving(els.servicesOptions, '.check-option__toggle');

roving(els.metricSwitch, '[role="tab"]', { onMove: (tab) => setMetric(tab.dataset.metric) });
els.metricSwitch.addEventListener('click', (e) => {
  const tab = e.target.closest('[role="tab"]');
  if (tab && tab.dataset.metric !== state.metric) setMetric(tab.dataset.metric);
});

let typing;
els.search.addEventListener('input', () => {
  clearTimeout(typing);
  typing = setTimeout(() => update({ q: els.search.value.trim() }), 250);
});
els.search.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && els.search.value) {
    els.search.value = '';
    update({ q: '' });
  }
});
els.reset.addEventListener('click', resetFilters);

els.chartTableToggle.addEventListener('click', () => {
  const show = els.chartTable.hidden;
  els.chartTable.hidden = !show;
  els.chartTableToggle.setAttribute('aria-pressed', String(show));
  els.chartTableToggle.dataset.tooltip = show ? 'Hide table' : 'Show as table';
  if (show) renderChartTable();
});

els.records.addEventListener('toggle', () => { if (els.records.open && usage) renderRecords(); });

// Print in the light theme whatever the screen uses; restore afterwards.
let themeBeforePrint = null;
window.addEventListener('beforeprint', () => {
  themeBeforePrint = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = 'light';
});
window.addEventListener('afterprint', () => {
  if (themeBeforePrint) document.documentElement.dataset.theme = themeBeforePrint;
});

$('drawer-prev').addEventListener('click', () => stepDetail(-1));
$('drawer-next').addEventListener('click', () => stepDetail(1));
$('drawer').addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest('input, textarea')) return;
  if (e.key === 'j' || e.key === 'J') { e.preventDefault(); stepDetail(1); }
  if (e.key === 'k' || e.key === 'K') { e.preventDefault(); stepDetail(-1); }
});

els.csvLink.addEventListener('click', () => {
  toast('Downloading CSV', { description: `${f.plural(usage?.count ?? 0, 'row')} · ${f.range(summary.period.from, summary.period.to)}`, iconName: 'download' });
});

document.addEventListener('keydown', (e) => {
  const typingInField = e.target.closest?.('input, textarea, [contenteditable="true"]');
  if (e.key === '/' && !typingInField && !e.metaKey && !e.ctrlKey && !drawer.open && $('cmdk').hidden) {
    e.preventDefault();
    els.search.focus();
  }
});

// Redraw charts when their containers change *width*. Height changes are
// ignored, so a re-render never cuts its own fade-in short.
let frame;
const lastWidth = new WeakMap();
const resizeObserver = new ResizeObserver((entries) => {
  const widened = entries.filter((entry) => {
    const width = Math.round(entry.contentRect.width);
    const changed = lastWidth.has(entry.target) && lastWidth.get(entry.target) !== width;
    lastWidth.set(entry.target, width);
    return changed;
  });
  if (!widened.length) return;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    drawChart();
    for (const el of document.querySelectorAll('.js-mini')) if (el._mini && el.isConnected) renderMini(el, el._mini);
  });
});
resizeObserver.observe(els.chart);
resizeObserver.observe(els.kpis);
resizeObserver.observe(document.querySelector('.drawer__panel'));

load();
getJson('/api/quality')
  .then(renderQuality)
  .catch((error) => replace(els.qualityList, h('p', { class: 'empty' }, `Could not load the data-quality report: ${error.message}`)));
