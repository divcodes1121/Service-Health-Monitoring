// Everything the dashboard computes from clean rows: period summaries,
// period-over-period changes, and the "needs attention" health check.

import { addDays, daysBetween, eachDay, isWeekend } from './dates.js';
import { mean, median, pctChange, ratio, round, sum } from './stats.js';

/**
 * Thresholds for the health check. They are deliberately plain so an ops lead
 * can read them. A metric must cross both the relative and the absolute bar, so
 * a quiet service going from 0.10% to 0.14% errors does not raise an alarm.
 */
export const HEALTH_RULES = {
  windowDays: 7, // whole weeks, so weekend dips cancel out
  errorRate: { warnRatio: 1.3, warnMinRise: 0.001, critRatio: 2, critMinRise: 0.0025 },
  p95: { warnRatio: 1.2, critRatio: 1.5 },
  unitCost: { warnRatio: 1.15 },
  traffic: { dropRatio: 0.7, surgeRatio: 1.5 },
  risingRatio: 1.25, // last 3 days of a streak vs its first 3
  minDaysPerWindow: 4,
};

const SEVERITY_RANK = { critical: 2, warning: 1 };

const inRange = (rows, from, to) => rows.filter((r) => r.date >= from && r.date <= to);

function groupByService(rows) {
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.service)) groups.set(r.service, []);
    groups.get(r.service).push(r);
  }
  return groups;
}

/**
 * Summary of any set of rows (one service or many, any date span).
 *
 * - Error rate is total errors / total requests, not the average of daily
 *   rates. The average would weight a quiet Sunday the same as a busy Monday.
 * - Per-day figures average each service over the days it actually reported,
 *   then add services up, so a missing day does not look like a traffic drop.
 * - Unknown costs are excluded and counted, never treated as $0.
 * - p95 is the median of daily p95s. Percentiles cannot be added or averaged
 *   into a true p95, so this is only offered per service.
 */
export function summarise(rows) {
  const requests = sum(rows.map((r) => r.requests));
  const errors = sum(rows.map((r) => r.errors));
  const costRows = rows.filter((r) => r.cost_usd != null);
  const cost = sum(costRows.map((r) => r.cost_usd));
  const costedRequests = sum(costRows.map((r) => r.requests));

  let requestsPerDay = 0;
  let costPerDay = 0;
  for (const own of groupByService(rows).values()) {
    requestsPerDay += mean(own.map((r) => r.requests));
    const costs = own.filter((r) => r.cost_usd != null).map((r) => r.cost_usd);
    if (costs.length) costPerDay += mean(costs);
  }

  const empty = rows.length === 0;
  const singleService = new Set(rows.map((r) => r.service)).size === 1;
  return {
    days: new Set(rows.map((r) => r.date)).size,
    requests,
    errors,
    errorRate: round(ratio(errors, requests), 6),
    requestsPerDay: empty ? null : Math.round(requestsPerDay),
    cost: empty ? null : round(cost, 2),
    costPerDay: empty || !costRows.length ? null : round(costPerDay, 2),
    costPerMillion: round(costedRequests ? (cost / costedRequests) * 1e6 : null, 2),
    costUnknownDays: rows.length - costRows.length,
    p95: singleService ? median(rows.map((r) => r.p95_ms)) : null,
    p95UnknownDays: rows.filter((r) => r.p95_ms == null).length,
  };
}

/** Relative change of each metric (0.25 = +25%), or null where undefined. */
export function compare(current, previous) {
  if (!current || !previous) return null;
  return {
    errorRate: round(pctChange(current.errorRate, previous.errorRate), 4),
    errorRatePoints: current.errorRate != null && previous.errorRate != null
      ? round(current.errorRate - previous.errorRate, 6)
      : null,
    p95: round(pctChange(current.p95, previous.p95), 4),
    requestsPerDay: round(pctChange(current.requestsPerDay, previous.requestsPerDay), 4),
    costPerDay: round(pctChange(current.costPerDay, previous.costPerDay), 4),
    costPerMillion: round(pctChange(current.costPerMillion, previous.costPerMillion), 4),
  };
}

/**
 * The same number of days immediately before the period, trimmed to the data
 * that exists. Null when there is no earlier data at all.
 */
export function previousPeriod(from, to, dataFrom) {
  const length = daysBetween(from, to) + 1;
  const prevTo = addDays(from, -1);
  if (prevTo < dataFrom) return null;
  const idealFrom = addDays(from, -length);
  const prevFrom = idealFrom < dataFrom ? dataFrom : idealFrom;
  return { from: prevFrom, to: prevTo, days: daysBetween(prevFrom, prevTo) + 1, partial: prevFrom !== idealFrom };
}

const DAILY = {
  errorRate: (r) => (r.requests > 0 ? r.errors / r.requests : null),
  p95: (r) => r.p95_ms,
  unitCost: (r) => (r.cost_usd != null && r.requests > 0 ? r.cost_usd / r.requests : null),
};

/**
 * A service's normal day as of `to`: the median of the days before the
 * current 7-day health window. It falls back to all days when there are too
 * few. This one definition is shared by the health check's "elevated since"
 * streak, the daily strip, the incident impact estimate and the "normal"
 * lines on charts, so they can never disagree.
 */
function baselineDays(serviceRows, to) {
  const windowFrom = addDays(to, -(HEALTH_RULES.windowDays - 1));
  const upTo = serviceRows.filter((r) => r.date <= to);
  const before = upTo.filter((r) => r.date < windowFrom);
  return before.length >= HEALTH_RULES.windowDays ? before : upTo;
}

export function normalLevels(serviceRows, to) {
  const base = baselineDays(serviceRows, to);
  return {
    errorRate: round(median(base.map(DAILY.errorRate)), 6),
    p95: median(base.map(DAILY.p95)),
    unitCost: median(base.map(DAILY.unitCost)),
  };
}

/**
 * Failed requests above what the service's normal error rate would have
 * produced, from the start of an incident to `asOf`: "how many requests did
 * this cost us?", in a unit anyone can read.
 */
export function excessErrors(serviceRows, since, asOf, normalErrorRate) {
  const days = serviceRows.filter((r) => r.date >= since && r.date <= asOf);
  const requests = sum(days.map((r) => r.requests));
  const errors = sum(days.map((r) => r.errors));
  const expected = requests * normalErrorRate;
  return {
    since,
    days: days.length,
    requests,
    errors,
    expected: Math.round(expected),
    excess: Math.max(0, Math.round(errors - expected)),
  };
}

/**
 * Finds how long a metric has been elevated. Walks back from `asOf` while each
 * day is above `factor` times the service's normal level (see normalLevels).
 * Days with no value neither extend nor break the streak.
 */
function elevatedStreak(serviceRows, asOf, metric, factor) {
  const valueOf = DAILY[metric];
  const normal = normalLevels(serviceRows, asOf)[metric];
  if (normal == null || normal <= 0) return null;

  const run = [];
  let since = null;
  const newestFirst = serviceRows.filter((r) => r.date <= asOf).sort((a, b) => (a.date < b.date ? 1 : -1));
  for (const row of newestFirst) {
    const value = valueOf(row);
    if (value == null) continue;
    if (value <= normal * factor) break;
    since = row.date;
    run.unshift(value);
  }
  if (!since) return null;
  const rising = run.length >= 4 && mean(run.slice(-3)) >= mean(run.slice(0, 3)) * HEALTH_RULES.risingRatio;
  return { since, days: daysBetween(since, asOf) + 1, normal, rising };
}

/**
 * Health of one service as of a given day: the 7 days ending `asOf` compared
 * with the 7 days before.
 */
export function assessService(serviceRows, asOf, dataFrom, rules = HEALTH_RULES) {
  const currentFrom = addDays(asOf, -(rules.windowDays - 1));
  const baselineTo = addDays(currentFrom, -1);
  const baselineFrom = addDays(baselineTo, -(rules.windowDays - 1));
  const window = { current: { from: currentFrom, to: asOf }, baseline: { from: baselineFrom, to: baselineTo } };

  if (baselineFrom < dataFrom) {
    return { status: 'unknown', reason: `Needs ${rules.windowDays * 2} days of history; data starts ${dataFrom}.`, window, signals: [] };
  }
  const currentRows = inRange(serviceRows, currentFrom, asOf);
  const baselineRows = inRange(serviceRows, baselineFrom, baselineTo);
  if (currentRows.length < rules.minDaysPerWindow || baselineRows.length < rules.minDaysPerWindow) {
    return { status: 'unknown', reason: 'Too few days with data to compare.', window, signals: [] };
  }

  const cur = summarise(currentRows);
  const base = summarise(baselineRows);
  const signals = [];
  const add = (metric, severity, current, baseline, direction = 'up') =>
    signals.push({ metric, severity, direction, current, baseline, ratio: round(ratio(current, baseline), 3) });

  const er = ratio(cur.errorRate, base.errorRate);
  if (er != null) {
    const rise = cur.errorRate - base.errorRate;
    const { warnRatio, warnMinRise, critRatio, critMinRise } = rules.errorRate;
    if (er >= critRatio && rise >= critMinRise) add('errorRate', 'critical', cur.errorRate, base.errorRate);
    else if (er >= warnRatio && rise >= warnMinRise) add('errorRate', 'warning', cur.errorRate, base.errorRate);
  }

  const p95 = ratio(cur.p95, base.p95);
  if (p95 != null) {
    if (p95 >= rules.p95.critRatio) add('p95', 'critical', cur.p95, base.p95);
    else if (p95 >= rules.p95.warnRatio) add('p95', 'warning', cur.p95, base.p95);
  }

  const unitCost = ratio(cur.costPerMillion, base.costPerMillion);
  if (unitCost != null && unitCost >= rules.unitCost.warnRatio) {
    add('unitCost', 'warning', cur.costPerMillion, base.costPerMillion);
  }

  const traffic = ratio(cur.requestsPerDay, base.requestsPerDay);
  if (traffic != null && traffic <= rules.traffic.dropRatio) add('traffic', 'warning', cur.requestsPerDay, base.requestsPerDay, 'down');
  else if (traffic != null && traffic >= rules.traffic.surgeRatio) add('traffic', 'warning', cur.requestsPerDay, base.requestsPerDay, 'up');

  // For each degraded metric, find when it started.
  const warnFactor = { errorRate: rules.errorRate.warnRatio, p95: rules.p95.warnRatio, unitCost: rules.unitCost.warnRatio };
  for (const signal of signals) {
    if (!(signal.metric in warnFactor)) continue;
    const streak = elevatedStreak(serviceRows, asOf, signal.metric, warnFactor[signal.metric]);
    if (streak) Object.assign(signal, { since: streak.since, streakDays: streak.days, rising: streak.rising, normal: round(streak.normal, 6) });
  }

  signals.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.ratio - a.ratio);
  const status = signals.some((s) => s.severity === 'critical') ? 'critical' : signals.length ? 'warning' : 'ok';
  const starts = signals.map((s) => s.since).filter(Boolean).sort();
  const since = starts[0] ?? null;

  // Context for anyone diagnosing: did traffic or unit cost move too? Steady
  // traffic with rising errors points at the service itself, not at load.
  const context = {
    trafficChange: round(pctChange(cur.requestsPerDay, base.requestsPerDay), 4),
    unitCostChange: round(pctChange(cur.costPerMillion, base.costPerMillion), 4),
  };
  const errorSignal = signals.find((s) => s.metric === 'errorRate');
  const impact = errorSignal && since
    ? excessErrors(serviceRows, since, asOf, normalLevels(serviceRows, asOf).errorRate)
    : null;

  return {
    status,
    window,
    signals,
    since,
    rising: signals.some((s) => s.rising),
    context,
    impact,
    current: cur,
    baseline: base,
  };
}

/**
 * Thresholds for the daily health strip. Looser than the weekly check,
 * because single days are noisier than whole weeks. On this data, healthy
 * services peak at 1.37x on errors and 1.18x on p95.
 */
export const DAILY_RULES = {
  errorRate: { warnRatio: 1.5, warnMinRise: 0.001, critRatio: 2.5, critMinRise: 0.0025 },
  p95: { warnRatio: 1.3, critRatio: 2 },
};

/**
 * One status per day for one service: normal, elevated, critical, or
 * missing. Each day is compared with the service's normal day, which is the
 * median of the days before the current health window. That is the same
 * baseline the "elevated since" streak uses, so the strip and the text agree.
 * It falls back to all days when there is too little history.
 */
export function dailyTimeline(serviceRows, from, to, rules = DAILY_RULES) {
  const { errorRate: normalErrorRate, p95: normalP95 } = normalLevels(serviceRows, to);
  const byDate = new Map(serviceRows.filter((r) => r.date <= to).map((r) => [r.date, r]));

  return eachDay(from, to).map((date) => {
    const row = byDate.get(date);
    if (!row) return { date, status: 'missing' };
    const errorRate = DAILY.errorRate(row);
    const errorRatio = ratio(errorRate, normalErrorRate);
    const p95Ratio = ratio(row.p95_ms, normalP95);
    const rise = errorRate - normalErrorRate;
    const er = rules.errorRate;
    const critical = (errorRatio >= er.critRatio && rise >= er.critMinRise) || (p95Ratio != null && p95Ratio >= rules.p95.critRatio);
    const elevated = (errorRatio >= er.warnRatio && rise >= er.warnMinRise) || (p95Ratio != null && p95Ratio >= rules.p95.warnRatio);
    return {
      date,
      status: critical ? 'critical' : elevated ? 'elevated' : 'normal',
      errorRate: round(errorRate, 6),
      p95: row.p95_ms,
      errorRatio: round(errorRatio, 2),
      p95Ratio: round(p95Ratio, 2),
    };
  });
}

/** Services matching the explicit selection (if any) and the free-text search. */
export function selectServices(allServices, requested = [], q = '') {
  let list = requested.length ? allServices.filter((s) => requested.includes(s.name)) : allServices;
  const needle = q.trim().toLowerCase();
  if (needle) list = list.filter((s) => s.name.includes(needle) || s.region.toLowerCase().includes(needle));
  return list;
}

/** Daily values per service plus combined totals, with nulls for gaps. */
export function buildSeries(rows, names, from, to) {
  const dates = eachDay(from, to);
  const index = new Map(rows.map((r) => [`${r.date}|${r.service}`, r]));
  const services = {};
  for (const name of names) {
    const points = dates.map((d) => index.get(`${d}|${name}`) ?? null);
    services[name] = {
      requests: points.map((r) => r?.requests ?? null),
      errors: points.map((r) => r?.errors ?? null),
      errorRate: points.map((r) => (r ? round(DAILY.errorRate(r), 6) : null)),
      p95: points.map((r) => r?.p95_ms ?? null),
      cost: points.map((r) => r?.cost_usd ?? null),
    };
  }
  // A combined total is only drawn when every selected service reported that
  // day. A total with a missing part would look like a real dip.
  const total = { requests: [], errorRate: [], cost: [] };
  for (const date of dates) {
    const day = names.map((n) => index.get(`${date}|${n}`));
    const present = day.filter(Boolean);
    const complete = names.length > 0 && present.length === names.length;
    total.requests.push(complete ? sum(present.map((r) => r.requests)) : null);
    total.errorRate.push(present.length ? round(ratio(sum(present.map((r) => r.errors)), sum(present.map((r) => r.requests))), 6) : null);
    total.cost.push(complete && present.every((r) => r.cost_usd != null) ? round(sum(present.map((r) => r.cost_usd)), 2) : null);
  }
  return { dates, weekend: dates.map(isWeekend), services, total };
}

/** Average weekend traffic as a share of average weekday traffic. */
function weekendTrafficRatio(rows) {
  const byDay = new Map();
  for (const r of rows) byDay.set(r.date, (byDay.get(r.date) ?? 0) + r.requests);
  const weekend = [];
  const weekday = [];
  for (const [date, total] of byDay) (isWeekend(date) ? weekend : weekday).push(total);
  return weekend.length && weekday.length ? round(mean(weekend) / mean(weekday), 3) : null;
}

/**
 * Everything the page needs for one filter state, in one response.
 * @param {object} dataset output of cleanUsage
 * @param {{services: string[], from: string, to: string, q: string}} filters already validated
 */
export function buildSummary(dataset, { services: requested = [], from, to, q = '' }) {
  const selected = selectServices(dataset.services, requested, q);
  const names = selected.map((s) => s.name);
  const nameSet = new Set(names);
  const rowsOf = (f, t) => dataset.rows.filter((r) => nameSet.has(r.service) && r.date >= f && r.date <= t);

  const period = { from, to, days: daysBetween(from, to) + 1 };
  const comparison = previousPeriod(from, to, dataset.range.from);
  const currentRows = rowsOf(from, to);
  const previousRows = comparison ? rowsOf(comparison.from, comparison.to) : [];
  const current = summarise(currentRows);
  const previous = comparison ? summarise(previousRows) : null;

  // Health for every service, so filter chips can show status for all of them.
  const health = new Map(
    dataset.services.map((s) => [
      s.name,
      assessService(dataset.rows.filter((r) => r.service === s.name), to, dataset.range.from),
    ]),
  );

  const serviceSummaries = selected.map((s) => {
    const cur = summarise(currentRows.filter((r) => r.service === s.name));
    const prev = comparison ? summarise(previousRows.filter((r) => r.service === s.name)) : null;
    const h = health.get(s.name);
    return { name: s.name, region: s.region, status: h.status, current: cur, previous: prev, change: compare(cur, prev) };
  });

  const attention = selected
    .map((s) => ({ service: s.name, region: s.region, ...health.get(s.name) }))
    .filter((h) => h.status === 'critical' || h.status === 'warning')
    .map(({ current: _c, baseline: _b, ...rest }) => rest)
    .sort((a, b) => SEVERITY_RANK[b.status] - SEVERITY_RANK[a.status] || (b.signals[0]?.ratio ?? 0) - (a.signals[0]?.ratio ?? 0));

  const anyHealth = health.values().next().value;

  return {
    data: {
      from: dataset.range.from,
      to: dataset.range.to,
      services: dataset.services.map((s) => ({ ...s, status: health.get(s.name).status })),
      issueCount: dataset.issues.length,
      rowsRemoved: dataset.stats.rawRows - dataset.stats.cleanRows,
    },
    filters: { services: requested, q, from, to },
    selected: names,
    period,
    comparison,
    healthWindow: anyHealth ? { asOf: to, ...anyHealth.window, rules: HEALTH_RULES } : null,
    kpis: { current, previous, change: compare(current, previous) },
    services: serviceSummaries,
    attention,
    series: {
      ...buildSeries(currentRows, names, from, to),
      previousTotal: comparison ? buildSeries(previousRows, names, comparison.from, comparison.to).total : null,
    },
    insights: { weekendTrafficRatio: weekendTrafficRatio(dataset.rows.filter((r) => nameSet.has(r.service))) },
    // Day-by-day health for every service, from the start of the data to the
    // end of the period: the page's 30-day strip.
    timeline: {
      from: dataset.range.from,
      to,
      rules: DAILY_RULES,
      services: Object.fromEntries(dataset.services.map((s) => [
        s.name,
        dailyTimeline(dataset.rows.filter((r) => r.service === s.name), dataset.range.from, to),
      ])),
      // Each service's normal day, drawn as the dashed "normal" line on charts.
      normal: Object.fromEntries(dataset.services.map((s) => [
        s.name,
        normalLevels(dataset.rows.filter((r) => r.service === s.name), to),
      ])),
    },
  };
}

/** Clean daily rows for the selection, newest first, with error rate added. */
export function filterUsage(dataset, { services: requested = [], from, to, q = '' }) {
  const names = new Set(selectServices(dataset.services, requested, q).map((s) => s.name));
  return dataset.rows
    .filter((r) => names.has(r.service) && r.date >= from && r.date <= to)
    .map((r) => ({ ...r, error_rate: round(DAILY.errorRate(r), 6) }))
    .sort((a, b) => (a.date === b.date ? a.service.localeCompare(b.service) : a.date < b.date ? 1 : -1));
}
