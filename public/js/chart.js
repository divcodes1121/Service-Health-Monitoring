// Hand-rolled SVG charts: the main multi-series line chart, mini comparison
// charts, and table sparklines.
//
// Line chart conventions (see the dataviz notes in README):
// - One y-axis, starting at zero. Null values are gaps, never bridged or zeroed.
// - Flagged or chosen series are coloured; the rest are grey, drawn underneath.
//   With exactly one coloured series, a soft area wash sits under it.
// - An anomaly band shades the days a flagged service has been elevated, with
//   a text label (never colour alone).
// - Direct end labels for up to 4 coloured series. A label that would collide
//   is dropped (the legend and tooltip still carry it), never stacked.
// - A crosshair snaps to the nearest day; its tooltip lists every series and
//   works from the keyboard. The tooltip flips to stay inside the chart.

import { h, s } from './dom.js';
import * as f from './format.js';

const HEIGHT = 320;
const MARGIN = { top: 34, right: 24, bottom: 32, left: 56 };
const LABEL_SPACE = 136;
const LABEL_GAP = 15;
const MAX_DIRECT_LABELS = 4;
let uid = 0;

function niceStep(raw) {
  const base = 10 ** Math.floor(Math.log10(raw));
  const m = raw / base;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * base;
}

/** 0-based scale with ~4 round ticks covering `max`. */
export function niceScale(max, count = 4) {
  if (!(max > 0)) return { max: 1, ticks: [0, 1] };
  const step = niceStep(max / count);
  const top = Math.ceil(max / step - 1e-9) * step;
  const ticks = [];
  for (let i = 0; i * step <= top + step / 2; i++) ticks.push(Number((i * step).toPrecision(12)));
  return { max: top, ticks };
}

/** Path through known points; a null lifts the pen. */
function linePath(values, x, y) {
  let d = '';
  let penDown = false;
  values.forEach((v, i) => {
    if (v == null) {
      penDown = false;
      return;
    }
    d += `${penDown ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    penDown = true;
  });
  return d;
}

/** Closed area under each run of known points, down to the baseline. */
function areaPath(values, x, y, baseY) {
  let d = '';
  let run = [];
  const flush = () => {
    if (run.length > 1) {
      d += `M${x(run[0]).toFixed(1)},${baseY}` +
        run.map((i) => `L${x(i).toFixed(1)},${y(values[i]).toFixed(1)}`).join('') +
        `L${x(run[run.length - 1]).toFixed(1)},${baseY}Z`;
    }
    run = [];
  };
  values.forEach((v, i) => (v == null ? flush() : run.push(i)));
  flush();
  return d;
}

const isolated = (values) =>
  values.flatMap((v, i) => (v != null && values[i - 1] == null && values[i + 1] == null ? [i] : []));

const lastIndex = (values) => {
  for (let i = values.length - 1; i >= 0; i--) if (values[i] != null) return i;
  return -1;
};

function gradient(id, color, opacity) {
  return s('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 },
    s('stop', { offset: '0%', style: { stopColor: color, stopOpacity: opacity } }),
    s('stop', { offset: '100%', style: { stopColor: color, stopOpacity: 0 } }));
}

/**
 * @param {HTMLElement} container positioned element; the chart fills its width
 * @param {object} cfg
 * @param {string[]} cfg.dates
 * @param {boolean[]} cfg.weekend
 * @param {{id: string, label: string, color: string, values: (number|null)[], emphasis: boolean}[]} cfg.series
 * @param {(v: number) => string} cfg.format       tooltip and label values
 * @param {(v: number) => string} cfg.axisFormat   y-axis ticks
 * @param {{index: number, label: string}[]} [cfg.bands]  shade from index to the end
 * @param {boolean} [cfg.animate]  fade the series in (on data or metric change only)
 * @param {string} cfg.ariaLabel
 */
export function renderLineChart(container, cfg) {
  const { dates, weekend, series, format, axisFormat, bands = [], ariaLabel, animate = false, reference = null } = cfg;
  const width = Math.max(320, Math.floor(container.clientWidth));
  const emphasised = series.filter((d) => d.emphasis);
  const directLabels = emphasised.length > 0 && emphasised.length <= MAX_DIRECT_LABELS && width >= 560;
  const margin = { ...MARGIN, right: directLabels ? LABEL_SPACE : MARGIN.right };
  const plotW = width - margin.left - margin.right;
  const plotH = HEIGHT - margin.top - margin.bottom;
  const n = dates.length;
  const step = n > 1 ? plotW / (n - 1) : plotW;
  const baseY = margin.top + plotH;

  const values = series.flatMap((d) => d.values).filter((v) => v != null);
  if (reference?.value != null) values.push(reference.value);
  const scale = niceScale(values.length ? Math.max(...values) : 0);
  const x = (i) => margin.left + (n > 1 ? i * step : plotW / 2);
  const y = (v) => margin.top + plotH - (v / scale.max) * plotH;

  const svg = s('svg', {
    class: ['chart-svg', animate && 'is-entering'], width, height: HEIGHT, viewBox: `0 0 ${width} ${HEIGHT}`,
    role: 'img', 'aria-label': ariaLabel, tabindex: 0,
  });
  svg.append(s('title', {}, ariaLabel));
  const defs = s('defs');
  svg.append(defs);

  // Weekends: a quiet band so the regular dip reads as a pattern, not an incident.
  weekend.forEach((isWeekend, i) => {
    if (!isWeekend) return;
    const x0 = Math.max(margin.left, x(i) - step / 2);
    const x1 = Math.min(margin.left + plotW, x(i) + step / 2);
    svg.append(s('rect', { class: 'chart-weekend', x: x0, y: margin.top, width: Math.max(0, x1 - x0), height: plotH }));
  });

  // Anomaly bands, labelled in text.
  for (const band of bands) {
    if (band.index <= 0 || band.index >= n) continue;
    const bx = Math.max(margin.left, x(band.index) - step / 2);
    svg.append(
      s('rect', { class: 'chart-band', x: bx, y: margin.top, width: margin.left + plotW - bx, height: plotH }),
      s('line', { class: 'chart-band-edge', x1: bx, x2: bx, y1: margin.top - 8, y2: baseY }),
      s('text', { class: 'chart-band-label', x: bx + 6, y: margin.top - 12 }, band.label),
    );
  }

  for (const tick of scale.ticks) {
    svg.append(
      s('line', { class: tick === 0 ? 'chart-baseline' : 'chart-grid', x1: margin.left, x2: margin.left + plotW, y1: y(tick), y2: y(tick) }),
      s('text', { class: 'chart-tick', x: margin.left - 10, y: y(tick), 'text-anchor': 'end', 'dominant-baseline': 'middle' }, axisFormat(tick)),
    );
  }

  // The focused service's normal level: dashed, because it is a reference,
  // not data.
  if (reference?.value != null) {
    const ry = y(reference.value);
    svg.append(
      s('line', { class: 'chart-reference', x1: margin.left, x2: margin.left + plotW, y1: ry, y2: ry }),
      s('text', { class: 'chart-reference-label', x: margin.left + 8, y: ry - 7 }, reference.label),
    );
  }

  // X labels counted back from the latest day, so it is always labelled.
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 74))));
  dates.forEach((date, i) => {
    if ((n - 1 - i) % every !== 0) return;
    // The last label hugs the right edge when there's no label column to spill into.
    const anchor = i === n - 1 && n > 1 && !directLabels ? 'end' : 'middle';
    svg.append(s('text', { class: 'chart-tick', x: x(i), y: HEIGHT - margin.bottom + 20, 'text-anchor': anchor },
      f.day(date, { weekday: n <= 8 })));
  });

  const ordered = [...series.filter((d) => !d.emphasis), ...emphasised];
  const washed = emphasised.length === 1 ? emphasised[0] : null;
  for (const d of ordered) {
    const g = s('g', { class: ['chart-series', d.emphasis ? 'is-emphasis' : 'is-muted'] });
    if (d === washed) {
      const id = `area-${++uid}`;
      defs.append(gradient(id, d.color, 0.16));
      g.append(s('path', { class: 'chart-area', d: areaPath(d.values, x, y, baseY), fill: `url(#${id})` }));
    }
    g.append(s('path', { class: 'chart-line', d: linePath(d.values, x, y), style: d.emphasis ? { stroke: d.color } : null }));
    for (const i of isolated(d.values)) {
      g.append(s('circle', { class: 'chart-point', cx: x(i), cy: y(d.values[i]), r: 3, style: d.emphasis ? { fill: d.color } : null }));
    }
    const last = lastIndex(d.values);
    if (d.emphasis && last >= 0) g.append(s('circle', { class: 'chart-end', cx: x(last), cy: y(d.values[last]), r: 4, style: { fill: d.color } }));
    svg.append(g);
  }

  if (directLabels) {
    const candidates = emphasised
      .map((d) => ({ d, i: lastIndex(d.values) }))
      .filter(({ i }) => i >= 0)
      .map(({ d, i }) => ({ d, i, y: y(d.values[i]) }))
      .sort((a, b) => a.y - b.y);
    let lastY = -Infinity;
    for (const c of candidates) {
      if (c.y - lastY < LABEL_GAP) continue;
      lastY = c.y;
      svg.append(
        s('text', { class: 'chart-label', x: x(c.i) + 10, y: c.y, 'dominant-baseline': 'middle' },
          s('tspan', { class: 'chart-label-name' }, c.d.label),
          s('tspan', { class: 'chart-label-value', dx: 6 }, format(c.d.values[c.i]))),
      );
    }
  }

  // Hover layer -------------------------------------------------------------------
  const crosshair = s('line', { class: 'chart-crosshair', y1: margin.top, y2: baseY, visibility: 'hidden' });
  const hoverDots = s('g');
  const overlay = s('rect', { class: 'chart-overlay', x: margin.left - step / 2, y: margin.top, width: plotW + step, height: plotH });
  svg.append(crosshair, hoverDots, overlay);

  const tooltip = h('div', { class: 'chart-tooltip', 'aria-hidden': 'true', 'data-state': 'closed' });
  let active = -1;

  function show(i) {
    active = Math.max(0, Math.min(n - 1, i));
    const cx = x(active);
    crosshair.setAttribute('x1', cx);
    crosshair.setAttribute('x2', cx);
    crosshair.setAttribute('visibility', 'visible');
    hoverDots.replaceChildren(...ordered
      .filter((d) => d.values[active] != null)
      .map((d) => s('circle', {
        class: ['chart-hover-dot', d.emphasis ? null : 'is-muted'], cx, cy: y(d.values[active]), r: 4,
        style: d.emphasis ? { fill: d.color } : null,
      })));

    const rows = series.map((d) => ({ d, v: d.values[active] })).sort((a, b) => (b.v ?? -Infinity) - (a.v ?? -Infinity));
    tooltip.replaceChildren(
      h('p', { class: 'chart-tooltip__date' },
        h('span', {}, f.day(dates[active], { weekday: true })),
        weekend[active] ? h('span', { class: 'chart-tooltip__tag' }, 'Weekend') : null),
      h('ul', { class: 'chart-tooltip__rows' }, rows.map(({ d, v }) =>
        h('li', { class: d.emphasis ? null : 'is-muted' },
          h('span', { class: 'line-key', style: { background: d.emphasis ? d.color : 'var(--deemph)' } }),
          h('span', {}, d.label),
          h('strong', {}, v == null ? 'no data' : format(v))))),
    );
    // Flip to the left of the crosshair if it would overflow the chart.
    const tw = tooltip.offsetWidth;
    const left = cx + 16 + tw > width ? cx - 16 - tw : cx + 16;
    tooltip.style.left = `${Math.max(0, left)}px`;
    tooltip.style.top = `${margin.top}px`;
    tooltip.dataset.state = 'open';
  }

  function hide() {
    active = -1;
    crosshair.setAttribute('visibility', 'hidden');
    hoverDots.replaceChildren();
    tooltip.dataset.state = 'closed';
  }

  const indexAt = (clientX) => {
    const rect = svg.getBoundingClientRect();
    return Math.round((clientX - rect.left - margin.left) / (n > 1 ? step : 1));
  };
  overlay.addEventListener('pointermove', (e) => show(indexAt(e.clientX)));
  overlay.addEventListener('pointerleave', hide);
  svg.addEventListener('focus', () => show(active >= 0 ? active : n - 1));
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', (e) => {
    const moves = { ArrowLeft: -1, ArrowRight: 1 };
    if (e.key === 'Escape') return hide();
    if (e.key === 'Home') { e.preventDefault(); return show(0); }
    if (e.key === 'End') { e.preventDefault(); return show(n - 1); }
    if (!(e.key in moves)) return;
    e.preventDefault();
    show(active < 0 ? n - 1 : active + moves[e.key]);
  });

  container.replaceChildren(svg, tooltip);
}

/**
 * Mini comparison chart: the current period as a line with an area wash, and
 * optionally the previous period dashed, aligned at the end. Solid vs dashed
 * tells them apart without relying on colour.
 * Renders at the container's width and remembers its options so it can be
 * redrawn on resize.
 */
export function renderMini(container, opts) {
  container._mini = opts;
  const {
    values, previous = null, dates = null, height = 56, tone = 'ink', labels = null, format = null,
    bandFrom = null, ariaLabel = null, reference = null,
  } = opts;
  const width = Math.max(120, Math.floor(container.clientWidth));
  const padTop = labels ? 16 : 6;
  const padBottom = labels ? 18 : 4;
  const all = [...values, ...(previous ?? []), reference?.value].filter((v) => v != null);
  const max = all.length ? Math.max(...all) : 0;
  const n = values.length;
  const offset = previous ? Math.max(0, n - previous.length) : 0;
  const step = n > 1 ? (width - 8) / (n - 1) : 0;
  const x = (i) => (n > 1 ? i * step + 4 : width / 2);
  const y = (v) => padTop + (height - padTop - padBottom) * (1 - (max > 0 ? v / max : 0));
  const baseY = height - padBottom;
  const previousAt = (i) => (previous ? previous[i - offset] ?? null : null);

  const id = `mini-${++uid}`;
  const color = tone === 'critical' ? 'var(--status-critical)' : 'var(--ink)';
  const svg = s('svg', {
    class: `mini mini--${tone}`, width, height, viewBox: `0 0 ${width} ${height}`, focusable: 'false',
    ...(ariaLabel ? { role: 'img', 'aria-label': ariaLabel } : { 'aria-hidden': 'true' }),
  }, s('defs', {}, gradient(id, color, tone === 'critical' ? 0.18 : 0.1)));

  // Shade the run of bad days, like the main chart does.
  if (bandFrom != null && bandFrom > 0 && bandFrom < n) {
    const bx = x(bandFrom) - step / 2;
    svg.append(
      s('rect', { class: 'chart-band', x: bx, y: padTop - 4, width: width - bx, height: baseY - padTop + 4 }),
      s('line', { class: 'chart-band-edge', x1: bx, x2: bx, y1: padTop - 4, y2: baseY }),
    );
  }
  svg.append(s('line', { class: 'mini__base', x1: 0, x2: width, y1: baseY, y2: baseY }));
  if (reference?.value != null) {
    const ry = y(reference.value);
    svg.append(
      s('line', { class: 'chart-reference', x1: 0, x2: width, y1: ry, y2: ry }),
      s('text', { class: 'chart-reference-label', x: 2, y: ry - 5 }, reference.label),
    );
  }
  if (previous) svg.append(s('path', { class: 'mini__previous', d: linePath(previous, (i) => x(i + offset), y) }));
  svg.append(
    s('path', { class: 'mini__area', d: areaPath(values, x, y, baseY), fill: `url(#${id})` }),
    s('path', { class: 'mini__line', d: linePath(values, x, y) }),
  );
  const last = lastIndex(values);
  if (last >= 0) svg.append(s('circle', { class: 'mini__dot', cx: x(last), cy: y(values[last]), r: 3 }));
  if (labels) {
    svg.append(
      s('text', { class: 'mini__tick', x: 0, y: height - 3 }, labels.start),
      s('text', { class: 'mini__tick', x: width, y: height - 3, 'text-anchor': 'end' }, labels.end),
    );
    if (format && max > 0 && !dates) svg.append(s('text', { class: 'mini__tick', x: 0, y: 10 }, `max ${format(max)}`));
  }

  const nodes = [svg];
  // Hover readout: date, value, and the previous period's value at that point.
  if (dates && format && n > 0) {
    const cross = s('line', { class: 'mini__cross', y1: padTop - 4, y2: baseY, visibility: 'hidden' });
    const dot = s('circle', { class: 'mini__hover-dot', r: 3.5, visibility: 'hidden' });
    const overlay = s('rect', { class: 'chart-overlay', x: 0, y: 0, width, height });
    svg.append(cross, dot, overlay);
    const readout = h('div', { class: 'mini__readout', 'aria-hidden': 'true', 'data-state': 'closed' });
    nodes.push(readout);

    overlay.addEventListener('pointermove', (e) => {
      const rect = svg.getBoundingClientRect();
      const i = Math.max(0, Math.min(n - 1, Math.round((e.clientX - rect.left - 4) / (step || 1))));
      const v = values[i];
      cross.setAttribute('x1', x(i));
      cross.setAttribute('x2', x(i));
      cross.setAttribute('visibility', 'visible');
      if (v != null) {
        dot.setAttribute('cx', x(i));
        dot.setAttribute('cy', y(v));
        dot.setAttribute('visibility', 'visible');
      } else dot.setAttribute('visibility', 'hidden');
      const prev = previousAt(i);
      readout.replaceChildren(...[
        h('span', { class: 'mini__readout-date' }, f.day(dates[i], { weekday: true })),
        h('strong', {}, v == null ? 'no data' : format(v)),
        prev != null ? h('span', { class: 'mini__readout-prev' }, `prev ${format(prev)}`) : null,
      ].filter(Boolean)); // replaceChildren would print a null as the text "null"
      readout.dataset.state = 'open';
      const w = readout.offsetWidth;
      readout.style.left = `${Math.max(0, Math.min(width - w, x(i) - w / 2))}px`;
    });
    overlay.addEventListener('pointerleave', () => {
      cross.setAttribute('visibility', 'hidden');
      dot.setAttribute('visibility', 'hidden');
      readout.dataset.state = 'closed';
    });
  }
  container.replaceChildren(...nodes);
}

/** Small trend line for table rows. */
export function sparkline(values, { width = 112, height = 28, tone = 'muted' } = {}) {
  const known = values.filter((v) => v != null);
  const max = known.length ? Math.max(...known) : 0;
  const n = values.length;
  const pad = 3;
  const x = (i) => pad + (n > 1 ? (i * (width - 2 * pad)) / (n - 1) : (width - 2 * pad) / 2);
  const y = (v) => height - pad - (max > 0 ? v / max : 0) * (height - 2 * pad);
  const svg = s('svg', { class: `sparkline sparkline--${tone}`, width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true', focusable: 'false' },
    s('path', { class: 'sparkline__line', d: linePath(values, x, y) }));
  const last = lastIndex(values);
  if (last >= 0) svg.append(s('circle', { class: 'sparkline__dot', cx: x(last), cy: y(values[last]), r: 2.5 }));
  return svg;
}
