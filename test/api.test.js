// End to end over HTTP: the same handlers Vercel runs, behind the local server.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';

import { createServer } from '../lib/server.js';

let server;
let base;

before(async () => {
  server = createServer().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const get = async (path, init) => {
  const res = await fetch(base + path, init);
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, type, headers: res.headers, body: type.includes('json') ? await res.json() : await res.text() };
};

describe('GET /api/summary', () => {
  test('default view: last 7 days, search flagged critical since 21 Oct', async () => {
    const { status, body } = await get('/api/summary');
    assert.equal(status, 200);
    assert.deepEqual(body.period, { from: '2026-10-24', to: '2026-10-30', days: 7 });
    assert.equal(body.attention.length, 1);
    assert.equal(body.attention[0].service, 'search');
    assert.equal(body.attention[0].status, 'critical');
    assert.equal(body.attention[0].since, '2026-10-21');
  });

  test('service filter narrows everything to that service', async () => {
    const { body } = await get('/api/summary?service=ledger&days=14');
    assert.deepEqual(body.selected, ['ledger']);
    assert.deepEqual(body.services.map((s) => s.name), ['ledger']);
    assert.deepEqual(Object.keys(body.series.services), ['ledger']);
    assert.equal(body.period.days, 14);
    assert.equal(body.data.services.length, 8, 'status for every service is still returned for the chips');
  });

  test('bad input is a 400 with a reason, not an empty 200', async () => {
    const { status, body } = await get('/api/summary?from=2026-10-20&to=2026-10-01');
    assert.equal(status, 400);
    assert.match(body.error, /after/);
  });
});

describe('GET /api/usage', () => {
  test('returns clean rows with flags for values that were blanked', async () => {
    const { body } = await get('/api/usage?service=search&from=2026-10-09&to=2026-10-09');
    assert.equal(body.count, 1);
    assert.equal(body.rows[0].cost_usd, null);
    assert.deepEqual(body.rows[0].flags, ['cost_invalid']);
  });

  test('exports CSV as a download', async () => {
    const { status, type, headers, body } = await get('/api/usage?service=payments-api&from=2026-10-19&to=2026-10-19&format=csv');
    assert.equal(status, 200);
    assert.match(type, /text\/csv/);
    assert.match(headers.get('content-disposition'), /attachment/);
    const lines = body.trim().split('\n');
    assert.equal(lines[0], 'date,service,region,requests,errors,error_rate,p95_ms,cost_usd,flags');
    assert.equal(lines.length, 2, 'one row: the mislabeled "Payments-API" row is not in it');
    assert.match(lines[1], /^2026-10-19,payments-api,ap-south-1,95398,/);
  });
});

describe('GET /api/quality', () => {
  test('lists every issue with how it was handled', async () => {
    const { body } = await get('/api/quality');
    assert.equal(body.rawRows, 241);
    assert.equal(body.cleanRows, 239);
    assert.equal(body.issueCount, 7);
    for (const group of body.groups) assert.ok(group.action.length > 0, `${group.type} explains its handling`);
  });
});

describe('server', () => {
  test('serves the page', async () => {
    const { status, type, body } = await get('/');
    assert.equal(status, 200);
    assert.match(type, /text\/html/);
    assert.match(body, /<title>Service health/);
  });

  test('every asset the page references is served', async () => {
    const { body: html } = await get('/');
    const refs = [...html.matchAll(/(?:href|src)="(\/[^"]*)"/g)].map((m) => m[1]).filter((p) => !p.startsWith('/api'));
    assert.ok(refs.length >= 5, `expected stylesheets, script and fonts, got ${refs}`);
    for (const ref of refs) assert.equal((await fetch(base + ref)).status, 200, ref);
  });

  test('every front-end module import points at a real file', async () => {
    const dir = new URL('../public/js/', import.meta.url);
    for (const file of readdirSync(dir)) {
      const source = readFileSync(new URL(file, dir), 'utf8');
      for (const [, spec] of source.matchAll(/from '(\.\/[^']+)'/g)) {
        assert.ok(existsSync(new URL(spec, new URL(file, dir))), `${file} imports missing ${spec}`);
      }
    }
  });

  test('serves fonts with the right type and compresses text', async () => {
    const font = await fetch(`${base}/fonts/Geist-Variable.woff2`);
    assert.equal(font.headers.get('content-type'), 'font/woff2');
    const js = await fetch(`${base}/js/app.js`, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(js.headers.get('content-encoding'), 'gzip');
    assert.match(await js.text(), /import/, 'still readable after decompression');
  });

  test('refuses to serve files outside /public', async () => {
    const { status } = await get('/%2e%2e/package.json');
    assert.equal(status, 404);
  });

  test('API is read-only', async () => {
    const { status, headers } = await get('/api/summary', { method: 'POST' });
    assert.equal(status, 405);
    assert.equal(headers.get('allow'), 'GET, HEAD');
  });

  test('unknown API path is a 404', async () => {
    assert.equal((await get('/api/nope')).status, 404);
  });
});
