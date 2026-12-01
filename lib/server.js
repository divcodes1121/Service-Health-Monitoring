// Local server: static files from /public plus the /api handlers, which are
// the same files Vercel deploys as serverless functions. Uses only Node's
// standard library, so `npm start` works without `npm install`.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import apiIndex from '../api/index.js';
import quality from '../api/quality.js';
import summary from '../api/summary.js';
import usage from '../api/usage.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

const API_ROUTES = new Map([
  ['/api', apiIndex],
  ['/api/summary', summary],
  ['/api/usage', usage],
  ['/api/quality', quality],
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.txt']);

function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: 'Not found' }));
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  let relative;
  try {
    relative = decodeURIComponent(pathname);
  } catch {
    return notFound(res);
  }
  if (relative.endsWith('/')) relative += 'index.html';
  const filePath = path.join(PUBLIC_DIR, relative);
  // path.join resolves "..", so anything that escaped PUBLIC_DIR is refused.
  if (!filePath.startsWith(PUBLIC_DIR)) return notFound(res);

  let body;
  try {
    body = await readFile(filePath);
  } catch {
    return notFound(res);
  }
  const ext = path.extname(filePath);
  const headers = {
    'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  };
  // Compress text like a CDN would (Vercel does this itself in production).
  if (COMPRESSIBLE.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
    body = gzipSync(body);
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
  }
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

export function createServer() {
  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    const route = API_ROUTES.get(pathname.replace(/\/+$/, '') || '/');
    if (route) return route(req, res);
    if (pathname.startsWith('/api/')) return notFound(res);
    return serveStatic(req, res, pathname);
  });
}
