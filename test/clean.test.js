import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { cleanUsage, qualityReport } from '../lib/clean.js';

const row = (overrides = {}) => ({
  date: '2026-10-01', service: 'alpha', region: 'r1', requests: 1000, errors: 10, p95_ms: 100, cost_usd: 5, ...overrides,
});
const issueTypes = (ds) => ds.issues.map((i) => i.type);

describe('cleanUsage: one rule at a time', () => {
  test('leaves a clean row alone', () => {
    const ds = cleanUsage([row()]);
    assert.deepEqual(ds.rows, [{ ...row(), flags: [] }]);
    assert.deepEqual(ds.issues, []);
  });

  test('drops an exact duplicate so the day is not counted twice', () => {
    const ds = cleanUsage([row(), row()]);
    assert.equal(ds.rows.length, 1);
    assert.deepEqual(issueTypes(ds), ['duplicate_row']);
  });

  test('normalises service-name case and whitespace', () => {
    const ds = cleanUsage([row({ service: '  Alpha ' })]);
    assert.equal(ds.rows[0].service, 'alpha');
    assert.deepEqual(issueTypes(ds), ['renamed_service']);
  });

  test('a mis-cased row that clashes with a real row is excluded, not merged', () => {
    const ds = cleanUsage([row({ requests: 1000 }), row({ service: 'ALPHA', requests: 50_000 })]);
    assert.equal(ds.rows.length, 1);
    assert.equal(ds.rows[0].requests, 1000, 'kept the correctly named row');
    assert.deepEqual(issueTypes(ds), ['conflicting_row']);
  });

  test('two different correctly named rows for one day: keeps neither, since neither can be trusted', () => {
    const ds = cleanUsage([row({ requests: 1000 }), row({ requests: 2000 })]);
    assert.equal(ds.rows.length, 0);
    assert.deepEqual(issueTypes(ds), ['conflicting_row', 'conflicting_row']);
  });

  test('suggests which service an excluded row probably belongs to, without moving it', () => {
    const days = ['2026-10-01', '2026-10-02', '2026-10-03'];
    const raw = days.flatMap((date) => [
      row({ date, service: 'alpha', requests: 1000, p95_ms: 100, cost_usd: 1 }),
      row({ date, service: 'beta', requests: 50_000, p95_ms: 40, cost_usd: 20 }),
    ]).filter((r) => !(r.service === 'beta' && r.date === '2026-10-02'));
    raw.push(row({ date: '2026-10-02', service: 'Alpha', requests: 52_000, p95_ms: 42, cost_usd: 21 }));

    const ds = cleanUsage(raw);
    const conflict = ds.issues.find((i) => i.type === 'conflicting_row');
    assert.equal(conflict.likelyService, 'beta');
    assert.match(conflict.hint, /beta/);
    assert.ok(ds.issues.some((i) => i.type === 'missing_day' && i.service === 'beta' && i.date === '2026-10-02'));
    assert.ok(!ds.rows.some((r) => r.service === 'beta' && r.date === '2026-10-02'), 'not reassigned');
  });

  test('a null p95 becomes unknown; the rest of the row is kept', () => {
    const ds = cleanUsage([row({ p95_ms: null })]);
    assert.equal(ds.rows.length, 1);
    assert.equal(ds.rows[0].p95_ms, null);
    assert.deepEqual(ds.rows[0].flags, ['p95_missing']);
    assert.deepEqual(issueTypes(ds), ['missing_value']);
  });

  test('a negative cost becomes unknown: not zero, not its absolute value', () => {
    const ds = cleanUsage([row({ cost_usd: -130.28 })]);
    assert.equal(ds.rows[0].cost_usd, null);
    assert.deepEqual(ds.rows[0].flags, ['cost_invalid']);
    const [issue] = ds.issues;
    assert.equal(issue.type, 'invalid_value');
    assert.equal(issue.value, -130.28);
  });

  test('reports a service-day with no row as a gap', () => {
    const ds = cleanUsage([
      row({ date: '2026-10-01', service: 'alpha' }),
      row({ date: '2026-10-01', service: 'beta' }),
      row({ date: '2026-10-02', service: 'alpha' }),
    ]);
    assert.deepEqual(ds.issues.map((i) => [i.type, i.date, i.service]), [['missing_day', '2026-10-02', 'beta']]);
  });

  test('sorts by date and service, and reports out-of-order input', () => {
    const ds = cleanUsage([
      row({ date: '2026-10-02', service: 'beta' }),
      row({ date: '2026-10-01', service: 'beta' }),
      row({ date: '2026-10-02', service: 'alpha' }),
      row({ date: '2026-10-01', service: 'alpha' }),
    ]);
    assert.deepEqual(ds.rows.map((r) => `${r.date} ${r.service}`), [
      '2026-10-01 alpha', '2026-10-01 beta', '2026-10-02 alpha', '2026-10-02 beta',
    ]);
    assert.equal(ds.issues.filter((i) => i.type === 'out_of_order').length, 2);
  });

  test('drops rows that cannot be placed or whose counts are impossible', () => {
    const bad = [
      row({ date: '2026-02-30' }), // not a real date
      row({ date: '10/01/2026' }),
      row({ service: '' }),
      row({ requests: -5 }),
      row({ requests: '1000' }),
      row({ errors: 2000 }), // more errors than requests
      null,
      'not a row',
    ];
    const ds = cleanUsage([row(), ...bad]);
    assert.equal(ds.rows.length, 1);
    assert.equal(ds.issues.filter((i) => i.type === 'invalid_row').length, bad.length);
  });

  test('rejects input that is not an array', () => {
    assert.throws(() => cleanUsage({ rows: [] }), TypeError);
  });
});

describe('cleanUsage: the real service-usage.json', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const ds = cleanUsage(raw);

  test('keeps 239 of 241 rows: 8 services over 30 days, minus one day web-gateway lacks', () => {
    assert.equal(ds.stats.rawRows, 241);
    assert.equal(ds.rows.length, 239);
    assert.equal(ds.services.length, 8);
    assert.deepEqual(ds.range, { from: '2026-10-01', to: '2026-10-30' });
  });

  test('leaves exactly one row per service per day', () => {
    const keys = ds.rows.map((r) => `${r.date}|${r.service}`);
    assert.equal(new Set(keys).size, keys.length);
  });

  test('finds every rough edge in the file', () => {
    const counts = Object.fromEntries(qualityReport(ds).groups.map((g) => [g.type, g.count]));
    assert.deepEqual(counts, {
      conflicting_row: 1, // "Payments-API" on 19 Oct
      duplicate_row: 1, // payments-api on 12 Oct, twice
      invalid_value: 1, // search cost -130.28 on 9 Oct
      missing_value: 2, // p95 null: media-resize 5 Oct, auth-api 15 Oct
      missing_day: 1, // web-gateway on 19 Oct
      out_of_order: 1, // ledger 25 Oct listed among 26 Oct rows
    });
  });

  test('"Payments-API" on 19 Oct is not added to payments-api, and is identified as web-gateway', () => {
    const payments = ds.rows.filter((r) => r.date === '2026-10-19' && r.service === 'payments-api');
    assert.equal(payments.length, 1);
    assert.equal(payments[0].requests, 95_398);
    const conflict = ds.issues.find((i) => i.type === 'conflicting_row');
    assert.equal(conflict.rawService, 'Payments-API');
    assert.equal(conflict.likelyService, 'web-gateway');
  });
});
