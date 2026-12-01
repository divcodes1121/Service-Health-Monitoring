import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { parseFilters, QueryError } from '../lib/query.js';

const dataset = {
  services: [{ name: 'search' }, { name: 'ledger' }],
  range: { from: '2026-10-01', to: '2026-10-30' },
};
const parse = (qs) => parseFilters(new URLSearchParams(qs), dataset);

describe('parseFilters', () => {
  test('defaults to the latest 7 days and all services', () => {
    assert.deepEqual(parse(''), { services: [], from: '2026-10-24', to: '2026-10-30', q: '', format: 'json' });
  });

  test('days=N means the N days ending at the latest date', () => {
    assert.equal(parse('days=14').from, '2026-10-17');
    assert.equal(parse('days=30').from, '2026-10-01');
  });

  test('accepts comma-separated and repeated service params, case-insensitively', () => {
    assert.deepEqual(parse('service=Search,ledger&service=search').services, ['search', 'ledger']);
  });

  test('clamps a range that only partly overlaps the data', () => {
    const f = parse('from=2026-09-20&to=2026-11-15');
    assert.equal(f.from, '2026-10-01');
    assert.equal(f.to, '2026-10-30');
  });

  for (const [qs, message] of [
    ['service=nope', /Unknown service: nope/],
    ['from=2026-10-32', /YYYY-MM-DD/],
    ['to=yesterday', /YYYY-MM-DD/],
    ['from=2026-10-20&to=2026-10-10', /after/],
    ['from=2025-01-01&to=2025-01-31', /No data between/],
    ['days=0', /whole number/],
    ['days=7&from=2026-10-01', /either "days" or "from"/],
    ['format=xml', /json or csv/],
    [`q=${'x'.repeat(101)}`, /limited to 100/],
  ]) {
    test(`rejects ${qs.slice(0, 40)} with a 400 and a helpful message`, () => {
      assert.throws(() => parse(qs), (err) => err instanceof QueryError && err.status === 400 && message.test(err.message));
    });
  }
});
