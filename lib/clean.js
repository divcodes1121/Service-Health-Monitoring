// Turns the raw usage export into one trustworthy row per (date, service),
// and records every change it makes so the dashboard can say what it did.
//
// Principle: fix what is unambiguous (case, ordering, exact duplicates),
// refuse to guess at what is not (an impossible cost, a row that clashes with
// another), and never let a bad value silently skew a total.

import { eachDay, isIsoDate } from './dates.js';
import { median } from './stats.js';

/** Every kind of issue the cleaner can raise, in the order the page lists them. */
export const ISSUE_TYPES = {
  conflicting_row: {
    title: 'Row clashes with another row for the same service and day',
    action: 'Excluded from every metric. The row with the correctly spelled service name is kept. The excluded row is not reassigned to another service.',
    impact: 'excluded',
  },
  duplicate_row: {
    title: 'Exact duplicate row',
    action: 'Dropped the extra copy. Keeping it would have counted that day twice.',
    impact: 'removed',
  },
  invalid_row: {
    title: 'Unusable row',
    action: 'Dropped. It has no valid date or service, or its request and error counts are impossible.',
    impact: 'excluded',
  },
  invalid_value: {
    title: 'Impossible value',
    action: 'Treated as unknown and left out of totals and medians. The corrected value is not guessed.',
    impact: 'unknown',
  },
  missing_value: {
    title: 'Missing value',
    action: 'Left as a gap. Summaries use only the days that have a value.',
    impact: 'unknown',
  },
  missing_day: {
    title: 'Missing day',
    action: 'Shown as a gap. Per-day averages count only days with data, so the gap does not look like a traffic drop.',
    impact: 'gap',
  },
  renamed_service: {
    title: 'Inconsistent service name',
    action: 'Trimmed and lower-cased to the standard name.',
    impact: 'fixed',
  },
  out_of_order: {
    title: 'Row out of date order',
    action: 'Sorted by date and service on load.',
    impact: 'fixed',
  },
};

const isCount = (v) => Number.isInteger(v) && v >= 0;
const normaliseName = (name) => name.trim().toLowerCase();
const fmt = (n) => n.toLocaleString('en-US');

/** Why a row can't be placed on a (date, service) or its counts are impossible. */
function structuralProblem(row) {
  if (row === null || typeof row !== 'object' || Array.isArray(row)) return 'Not an object';
  if (!isIsoDate(row.date)) return `Invalid date ${JSON.stringify(row.date)}`;
  if (typeof row.service !== 'string' || row.service.trim() === '') return 'Missing service name';
  if (!isCount(row.requests)) return `Invalid request count ${JSON.stringify(row.requests)}`;
  if (!isCount(row.errors)) return `Invalid error count ${JSON.stringify(row.errors)}`;
  if (row.errors > row.requests) return `More errors (${fmt(row.errors)}) than requests (${fmt(row.requests)})`;
  return null;
}

const sameValues = (a, b) =>
  a.date === b.date &&
  a.service === b.service &&
  a.region === b.region &&
  a.requests === b.requests &&
  a.errors === b.errors &&
  a.p95_ms === b.p95_ms &&
  a.cost_usd === b.cost_usd;

const byDateThenService = (a, b) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.service.localeCompare(b.service);

/** Validates an optional measurement. Returns the clean value plus any issue. */
function checkMeasure(value, { allowZero }) {
  if (value === null || value === undefined) return { value: null, problem: 'missing' };
  const ok = typeof value === 'number' && Number.isFinite(value) && (allowZero ? value >= 0 : value > 0);
  return ok ? { value, problem: null } : { value: null, problem: 'invalid' };
}

/**
 * Typical shape of each service (median traffic, latency, unit cost). Used to
 * suggest which service an orphaned row most likely belongs to.
 */
function serviceProfiles(rows) {
  const profiles = new Map();
  for (const service of new Set(rows.map((r) => r.service))) {
    const own = rows.filter((r) => r.service === service);
    profiles.set(service, {
      requests: median(own.map((r) => r.requests)),
      p95: median(own.map((r) => r.p95_ms)),
      unitCost: median(own.filter((r) => r.cost_usd != null && r.requests > 0).map((r) => r.cost_usd / r.requests)),
    });
  }
  return profiles;
}

/**
 * Among services with no row on that day, the one whose profile is within 2x of
 * the orphan row on traffic, p95 and cost per request. Null if none fits.
 */
function likelyOwner(row, candidates, profiles) {
  const observed = {
    requests: row.requests,
    p95: typeof row.p95_ms === 'number' && row.p95_ms > 0 ? row.p95_ms : null,
    unitCost: typeof row.cost_usd === 'number' && row.cost_usd > 0 && row.requests > 0 ? row.cost_usd / row.requests : null,
  };
  let best = null;
  for (const service of candidates) {
    const profile = profiles.get(service);
    if (!profile) continue;
    const distances = Object.keys(observed)
      .filter((k) => observed[k] != null && profile[k] != null && observed[k] > 0 && profile[k] > 0)
      .map((k) => Math.abs(Math.log(observed[k] / profile[k])));
    if (distances.length < 2) continue;
    const worst = Math.max(...distances);
    if (worst < Math.log(2) && (!best || worst < best.worst)) best = { service, worst };
  }
  return best?.service ?? null;
}

/**
 * Cleans raw usage rows.
 * @param {unknown} raw parsed JSON from the usage export
 * @returns {{ rows: object[], services: {name: string, region: string}[], range: {from: string|null, to: string|null}, issues: object[], stats: {rawRows: number, cleanRows: number} }}
 */
export function cleanUsage(raw) {
  if (!Array.isArray(raw)) throw new TypeError('Usage data must be a JSON array of daily rows.');

  const issues = [];
  const parsed = [];

  // Pass 1: shape. A row we cannot place on a (date, service) is unusable.
  raw.forEach((row, index) => {
    const problem = structuralProblem(row);
    if (problem) {
      issues.push({ type: 'invalid_row', row: index + 1, date: row?.date ?? null, service: row?.service ?? null, detail: problem });
      return;
    }
    const service = normaliseName(row.service);
    parsed.push({
      index,
      rawService: row.service,
      record: {
        date: row.date,
        service,
        region: typeof row.region === 'string' && row.region.trim() ? row.region.trim() : 'unknown',
        requests: row.requests,
        errors: row.errors,
        p95_ms: row.p95_ms,
        cost_usd: row.cost_usd,
      },
    });
  });

  // Ordering. Harmless once sorted, but worth knowing: anything that assumes
  // "last row = latest day" would be wrong on this file.
  for (let i = 1; i < parsed.length; i++) {
    const prev = parsed[i - 1].record;
    const cur = parsed[i].record;
    if (cur.date < prev.date) {
      issues.push({
        type: 'out_of_order', row: parsed[i].index + 1, date: cur.date, service: cur.service,
        detail: `Appears after rows for ${prev.date}`,
      });
    }
  }

  // Pass 2: exactly one row per (date, service).
  const groups = new Map();
  for (const p of parsed) {
    const key = `${p.record.date}|${p.record.service}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }

  const kept = [];
  for (const group of groups.values()) {
    const distinct = [];
    for (const candidate of group) {
      const twin = distinct.find((d) => sameValues(d.record, candidate.record));
      if (twin) {
        issues.push({
          type: 'duplicate_row', row: candidate.index + 1, date: candidate.record.date, service: candidate.record.service,
          detail: `Identical to row ${twin.index + 1}`,
        });
      } else {
        distinct.push(candidate);
      }
    }
    if (distinct.length === 1) {
      kept.push(distinct[0]);
      continue;
    }
    // Several different rows claim the same service-day. Trust the one whose
    // name was already in canonical form, if there is exactly one; otherwise
    // there is no basis to pick, so keep none of them.
    const canonical = distinct.filter((d) => d.rawService === d.record.service);
    const winner = canonical.length === 1 ? canonical[0] : null;
    if (winner) kept.push(winner);
    for (const loser of distinct) {
      if (loser === winner) continue;
      const { date, service } = loser.record;
      issues.push({
        type: 'conflicting_row', row: loser.index + 1, date, service, rawService: loser.rawService,
        values: { requests: loser.record.requests, errors: loser.record.errors, p95_ms: loser.record.p95_ms, cost_usd: loser.record.cost_usd },
        detail: winner
          ? `Named "${loser.rawService}", which clashes with the ${service} row for this day (${fmt(loser.record.requests)} vs ${fmt(winner.record.requests)} requests). Merging it would double-count ${service}.`
          : `${distinct.length} different rows for ${service} on this day, and nothing shows which one is right.`,
      });
    }
  }

  for (const { index, rawService, record } of kept) {
    if (rawService !== record.service) {
      issues.push({
        type: 'renamed_service', row: index + 1, date: record.date, service: record.service,
        detail: `"${rawService}" → "${record.service}"`,
      });
    }
  }

  // Pass 3: measurements. A bad value becomes null (unknown), never 0. Zero
  // would drag down medians and totals as if it were real.
  const rows = kept
    .map(({ index, record }) => {
      const flags = [];
      const p95 = checkMeasure(record.p95_ms, { allowZero: false });
      const cost = checkMeasure(record.cost_usd, { allowZero: true });
      for (const [field, result, label] of [['p95_ms', p95, 'p95'], ['cost_usd', cost, 'cost']]) {
        if (!result.problem) continue;
        flags.push(`${label}_${result.problem}`);
        issues.push({
          type: result.problem === 'missing' ? 'missing_value' : 'invalid_value',
          row: index + 1, date: record.date, service: record.service, field, value: record[field] ?? null,
          detail: result.problem === 'missing'
            ? `${field} is ${JSON.stringify(record[field] ?? null)}`
            : `${field} is ${JSON.stringify(record[field])}, which is impossible`,
        });
      }
      return { ...record, p95_ms: p95.value, cost_usd: cost.value, flags };
    })
    .sort(byDateThenService);

  const serviceNames = [...new Set(rows.map((r) => r.service))].sort();
  const range = { from: rows[0]?.date ?? null, to: rows.at(-1)?.date ?? null };

  // Gaps: every service should report every day in the range.
  const present = new Set(rows.map((r) => `${r.date}|${r.service}`));
  if (range.from) {
    for (const date of eachDay(range.from, range.to)) {
      for (const service of serviceNames) {
        if (!present.has(`${date}|${service}`)) {
          issues.push({ type: 'missing_day', date, service, detail: `No row for ${service} on ${date}` });
        }
      }
    }
  }

  // For rows excluded as conflicts, say where they probably belong, as a hint
  // for whoever owns the export. The row is not moved.
  const profiles = serviceProfiles(rows);
  for (const issue of issues) {
    if (issue.type !== 'conflicting_row') continue;
    const missingThatDay = serviceNames.filter((s) => !present.has(`${issue.date}|${s}`));
    const owner = likelyOwner(issue.values, missingThatDay, profiles);
    if (owner) {
      issue.likelyService = owner;
      issue.hint = `This looks like ${owner}'s data: its traffic, p95 and cost per request match ${owner}, and ${owner} has no row for ${issue.date}. Confirm with the data owner before reassigning it.`;
    }
  }

  const typeOrder = Object.keys(ISSUE_TYPES);
  issues.sort((a, b) => typeOrder.indexOf(a.type) - typeOrder.indexOf(b.type) || String(a.date).localeCompare(String(b.date)));

  const services = serviceNames.map((name) => {
    const regions = rows.filter((r) => r.service === name).map((r) => r.region);
    const counts = regions.reduce((m, r) => m.set(r, (m.get(r) ?? 0) + 1), new Map());
    const region = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    return { name, region };
  });

  return { rows, services, range, issues, stats: { rawRows: raw.length, cleanRows: rows.length } };
}

/** Groups issues by type for display, with what was done about each. */
export function qualityReport({ issues, stats }) {
  const groups = Object.entries(ISSUE_TYPES)
    .map(([type, meta]) => ({ type, ...meta, items: issues.filter((i) => i.type === type) }))
    .filter((g) => g.items.length > 0)
    .map((g) => ({ ...g, count: g.items.length }));
  return {
    rawRows: stats.rawRows,
    cleanRows: stats.cleanRows,
    rowsRemoved: stats.rawRows - stats.cleanRows,
    issueCount: issues.length,
    groups,
  };
}
