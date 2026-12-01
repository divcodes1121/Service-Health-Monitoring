import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { cleanUsage } from '../lib/clean.js';
import { addDays, eachDay } from '../lib/dates.js';
import {
  assessService, buildSummary, dailyTimeline, excessErrors, normalLevels, previousPeriod, summarise,
} from '../lib/metrics.js';

const row = (overrides = {}) => ({
  date: '2026-10-01', service: 'alpha', region: 'r1', requests: 1000, errors: 10, p95_ms: 100, cost_usd: 5, flags: [], ...overrides,
});

const realData = cleanUsage(JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8')));
const assessReal = (service, asOf) =>
  assessService(realData.rows.filter((r) => r.service === service), asOf, realData.range.from);

/** `days` days of identical rows for one service, starting 2026-10-01. */
const flat = (days, overrides = {}) => eachDay('2026-10-01', addDays('2026-10-01', days - 1)).map((date) => row({ date, ...overrides }));

describe('summarise', () => {
  test('error rate is total errors over total requests, not an average of daily rates', () => {
    const s = summarise([
      row({ date: '2026-10-01', requests: 1_000, errors: 100 }), // 10% on a quiet day
      row({ date: '2026-10-02', requests: 100_000, errors: 100 }), // 0.1% on a busy day
    ]);
    // Averaging the daily rates would say 5.05%. The true rate is 200 / 101,000.
    assert.equal(s.errorRate, Number((200 / 101_000).toFixed(6)));
  });

  test('per-day traffic averages each service over the days it reported, so a gap is not a dip', () => {
    const s = summarise([
      row({ date: '2026-10-01', service: 'alpha', requests: 1000 }),
      row({ date: '2026-10-02', service: 'alpha', requests: 1000 }),
      row({ date: '2026-10-01', service: 'beta', requests: 500 }),
      // beta has no row on 10-02
    ]);
    assert.equal(s.requestsPerDay, 1500);
  });

  test('an unknown cost is left out of spend and counted, never treated as $0', () => {
    const s = summarise([row({ cost_usd: 10 }), row({ date: '2026-10-02', cost_usd: null })]);
    assert.equal(s.cost, 10);
    assert.equal(s.costUnknownDays, 1);
    assert.equal(s.costPerDay, 10, 'per-day spend uses only days with a known cost');
    assert.equal(s.costPerMillion, 10_000, 'unit cost uses only requests that have a cost');
  });

  test('p95 is the median of the known days, and only for a single service', () => {
    const one = summarise([row({ p95_ms: 100 }), row({ date: '2026-10-02', p95_ms: null }), row({ date: '2026-10-03', p95_ms: 300 })]);
    assert.equal(one.p95, 200);
    assert.equal(one.p95UnknownDays, 1);
    const two = summarise([row(), row({ service: 'beta' })]);
    assert.equal(two.p95, null, 'percentiles from different services cannot be combined');
  });
});

describe('previousPeriod', () => {
  test('is the same length, immediately before', () => {
    assert.deepEqual(previousPeriod('2026-10-24', '2026-10-30', '2026-10-01'),
      { from: '2026-10-17', to: '2026-10-23', days: 7, partial: false });
  });
  test('is trimmed to the start of the data, and says so', () => {
    assert.deepEqual(previousPeriod('2026-10-05', '2026-10-11', '2026-10-01'),
      { from: '2026-10-01', to: '2026-10-04', days: 4, partial: true });
  });
  test('is null when there is no earlier data', () => {
    assert.equal(previousPeriod('2026-10-01', '2026-10-30', '2026-10-01'), null);
  });
});

describe('assessService on the real data', () => {
  test('flags search as critical on 30 Oct and traces the start back to 21 Oct', () => {
    const h = assessReal('search', '2026-10-30');
    assert.equal(h.status, 'critical');
    assert.equal(h.since, '2026-10-21');
    assert.equal(h.rising, true);
    assert.deepEqual(h.signals.map((s) => s.metric).sort(), ['errorRate', 'p95']);
    const er = h.signals.find((s) => s.metric === 'errorRate');
    assert.equal(er.current, 0.026951); // 42,156 errors / 1,564,182 requests, 24-30 Oct
    assert.equal(er.baseline, 0.008405); // 13,495 / 1,605,568, 17-23 Oct
  });

  test('raises no false alarm on any service, for any week the data can judge', () => {
    for (const asOf of eachDay('2026-10-14', '2026-10-30')) {
      for (const { name } of realData.services) {
        if (name === 'search' && asOf >= '2026-10-23') continue; // genuinely degrading
        const h = assessReal(name, asOf);
        assert.equal(h.status, 'ok', `${name} as of ${asOf}: ${JSON.stringify(h.signals)}`);
      }
    }
  });

  test('says "unknown" rather than guessing without two full weeks of history', () => {
    const h = assessReal('search', '2026-10-10');
    assert.equal(h.status, 'unknown');
    assert.deepEqual(h.signals, []);
  });
});

describe('assessService on synthetic patterns', () => {
  const assess = (rows, asOf = '2026-10-14') => assessService(rows, asOf, '2026-10-01');

  test('a 50% traffic drop is a warning (possible outage upstream)', () => {
    const rows = flat(14).map((r) => (r.date >= '2026-10-08' ? { ...r, requests: 500, errors: 5, cost_usd: 2.5 } : r));
    const h = assess(rows);
    assert.equal(h.status, 'warning');
    assert.deepEqual(h.signals.map((s) => [s.metric, s.direction]), [['traffic', 'down']]);
  });

  test('a large relative but tiny absolute error-rate change is not flagged', () => {
    // 0.10% → 0.14%: 1.4x, but only +0.04 points
    const rows = flat(14, { requests: 100_000, errors: 100 }).map((r) => (r.date >= '2026-10-08' ? { ...r, errors: 140 } : r));
    assert.equal(assess(rows).status, 'ok');
  });

  test('error rate doubling by more than 0.25 points is critical', () => {
    const rows = flat(14, { requests: 100_000, errors: 500 }).map((r) => (r.date >= '2026-10-08' ? { ...r, errors: 1_200 } : r));
    const h = assess(rows);
    assert.equal(h.status, 'critical');
    assert.equal(h.since, '2026-10-08');
  });
});

describe('incident impact and context', () => {
  const searchRows = realData.rows.filter((r) => r.service === 'search');

  test('normal levels come from the days before the current week', () => {
    const before = searchRows.filter((r) => r.date < '2026-10-24');
    const rates = before.map((r) => r.errors / r.requests).sort((a, b) => a - b);
    const mid = rates.length / 2;
    const expected = rates.length % 2 ? rates[Math.floor(mid)] : (rates[mid - 1] + rates[mid]) / 2;
    const normal = normalLevels(searchRows, '2026-10-30');
    assert.equal(normal.errorRate, Number(expected.toFixed(6)));
    assert.equal(normal.p95, 253);
  });

  test('excess failed requests = actual errors minus what the normal rate would have produced', () => {
    const normal = normalLevels(searchRows, '2026-10-30').errorRate;
    const incident = searchRows.filter((r) => r.date >= '2026-10-21');
    const requests = incident.reduce((a, r) => a + r.requests, 0);
    const errors = incident.reduce((a, r) => a + r.errors, 0);
    const impact = excessErrors(searchRows, '2026-10-21', '2026-10-30', normal);
    assert.equal(impact.requests, 2_319_032);
    assert.equal(impact.errors, 50_809);
    assert.equal(impact.excess, Math.round(errors - requests * normal));
    assert.ok(impact.excess > 35_000 && impact.excess < 37_000, `${impact.excess}`);
  });

  test('a flagged service carries its impact, and context showing whether load explains it', () => {
    const h = assessReal('search', '2026-10-30');
    assert.equal(h.impact.since, '2026-10-21');
    assert.equal(h.impact.days, 10);
    assert.ok(Math.abs(h.context.trafficChange) < 0.05, 'search traffic was steady, so not a load spike');
    assert.ok(h.signals.find((s) => s.metric === 'errorRate').normal > 0);
  });

  test('a healthy service has no impact figure', () => {
    assert.equal(assessReal('ledger', '2026-10-30').impact, null);
  });

  test('excess is never negative when a period runs better than normal', () => {
    const rows = flat(5, { requests: 1000, errors: 1 });
    assert.equal(excessErrors(rows, '2026-10-01', '2026-10-05', 0.01).excess, 0);
  });
});

describe('dailyTimeline (the 30-day health strip)', () => {
  const strip = (service, to = '2026-10-30') =>
    dailyTimeline(realData.rows.filter((r) => r.service === service), '2026-10-01', to);
  const first = (days, status) => days.find((d) => d.status === status)?.date ?? null;

  test('search: elevated from 21 Oct, matching the "elevated since" text, then critical from 23 Oct', () => {
    const days = strip('search');
    assert.equal(days.length, 30);
    assert.equal(first(days, 'elevated'), '2026-10-21');
    assert.equal(first(days, 'critical'), '2026-10-23');
    assert.ok(days.filter((d) => d.date >= '2026-10-23').every((d) => d.status === 'critical'));
    assert.ok(days.filter((d) => d.date < '2026-10-21').every((d) => d.status === 'normal'));
  });

  test('healthy services show no elevated days at all, so the strip does not cry wolf', () => {
    for (const { name } of realData.services) {
      if (name === 'search') continue;
      const flagged = strip(name).filter((d) => d.status === 'elevated' || d.status === 'critical');
      assert.deepEqual(flagged, [], name);
    }
  });

  test('a missing day is shown as missing, not as normal', () => {
    const day = strip('web-gateway').find((d) => d.date === '2026-10-19');
    assert.deepEqual(day, { date: '2026-10-19', status: 'missing' });
  });

  test('before the incident, every service is normal every day', () => {
    for (const { name } of realData.services) {
      assert.ok(strip(name, '2026-10-20').every((d) => d.status === 'normal' || d.status === 'missing'), name);
    }
  });
});

describe('buildSummary', () => {
  const summary = (filters) => buildSummary(realData, { from: '2026-10-24', to: '2026-10-30', services: [], q: '', ...filters });

  test('default week: only search needs attention, compared with the week before', () => {
    const s = summary();
    assert.deepEqual(s.attention.map((a) => a.service), ['search']);
    assert.deepEqual(s.comparison, { from: '2026-10-17', to: '2026-10-23', days: 7, partial: false });
    assert.equal(s.selected.length, 8);
  });

  test('headline error rate matches a hand calculation from the rows', () => {
    const week = realData.rows.filter((r) => r.date >= '2026-10-24' && r.date <= '2026-10-30');
    const expected = week.reduce((a, r) => a + r.errors, 0) / week.reduce((a, r) => a + r.requests, 0);
    assert.equal(summary().kpis.current.errorRate, Number(expected.toFixed(6)));
  });

  test('filters by service, and by free text over name and region', () => {
    assert.deepEqual(summary({ services: ['search', 'ledger'] }).selected, ['ledger', 'search']);
    assert.deepEqual(summary({ q: 'EU-west' }).selected, ['reports']);
    const none = summary({ q: 'no-such-thing' });
    assert.deepEqual(none.selected, []);
    assert.deepEqual(none.attention, []);
  });

  test('daily series shows a gap, not a zero, where data is missing', () => {
    const s = buildSummary(realData, { from: '2026-10-17', to: '2026-10-23', services: [], q: '' });
    const i = s.series.dates.indexOf('2026-10-19');
    assert.equal(s.series.services['web-gateway'].requests[i], null);
    assert.equal(s.series.total.requests[i], null, 'a total missing one service is not drawn');
    assert.equal(s.series.services['payments-api'].requests[i], 95_398);
  });
});
