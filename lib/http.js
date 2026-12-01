// A thin wrapper so every API route has the same shape on both runtimes: the
// local Node server and Vercel serverless functions. Both pass Node's
// (req, res), and only core response methods are used, so there is no
// framework lock-in.

import { gzipSync } from 'node:zlib';

import { QueryError } from './query.js';

function send(req, res, status, body, contentType, headOnly) {
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', status === 200 ? 'public, max-age=60' : 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Accept-Encoding');
  let payload = body;
  if (!headOnly && body && body.length > 1024 && /\bgzip\b/.test(req.headers?.['accept-encoding'] ?? '')) {
    payload = gzipSync(body);
    res.setHeader('Content-Encoding', 'gzip');
  }
  res.end(headOnly ? undefined : payload);
}

export const json = (data, status = 200) => ({ status, body: JSON.stringify(data), contentType: 'application/json; charset=utf-8' });
export const text = (body, contentType, extraHeaders = {}) => ({ status: 200, body, contentType, headers: extraHeaders });

/**
 * @param {(params: URLSearchParams) => {status: number, body: string, contentType: string, headers?: object}} route
 */
export function createHandler(route) {
  return function handler(req, res) {
    const headOnly = req.method === 'HEAD';
    if (req.method !== 'GET' && !headOnly) {
      res.setHeader('Allow', 'GET, HEAD');
      const err = json({ error: `Method ${req.method} not allowed. Use GET.` }, 405);
      return send(req, res, err.status, err.body, err.contentType, false);
    }
    let result;
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      result = route(url.searchParams);
    } catch (error) {
      if (error instanceof QueryError) {
        result = json({ error: error.message, ...error.details }, error.status);
      } else {
        console.error(error);
        result = json({ error: 'Something went wrong on our side.' }, 500);
      }
    }
    for (const [name, value] of Object.entries(result.headers ?? {})) res.setHeader(name, value);
    send(req, res, result.status, result.body, result.contentType, headOnly);
  };
}
