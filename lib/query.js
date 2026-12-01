// Validates query-string filters. Malformed input gets a 400 with a message
// that says how to fix it, never a silently empty result.

import { addDays, isIsoDate } from './dates.js';

export const DEFAULT_DAYS = 7;
const MAX_QUERY_LENGTH = 100;

export class QueryError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'QueryError';
    this.status = 400;
    this.details = details;
  }
}

/** `?service=a,b&service=c` → ['a', 'b', 'c'] (trimmed, lower-cased, unique). */
function parseServices(params) {
  const names = params
    .getAll('service')
    .flatMap((v) => v.split(','))
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(names)];
}

/**
 * @param {URLSearchParams} params
 * @param {{services: {name: string}[], range: {from: string, to: string}}} dataset
 * @returns {{services: string[], from: string, to: string, q: string, format: 'json'|'csv'}}
 */
export function parseFilters(params, dataset) {
  const known = dataset.services.map((s) => s.name);
  const services = parseServices(params);
  const unknown = services.filter((s) => !known.includes(s));
  if (unknown.length) {
    throw new QueryError(`Unknown service: ${unknown.join(', ')}`, { knownServices: known });
  }

  const rawFrom = params.get('from') || null;
  const rawTo = params.get('to') || null;
  for (const [name, value] of [['from', rawFrom], ['to', rawTo]]) {
    if (value !== null && !isIsoDate(value)) {
      throw new QueryError(`"${name}" must be a date in YYYY-MM-DD format, got "${value}"`);
    }
  }
  if (rawFrom && rawTo && rawFrom > rawTo) {
    throw new QueryError(`"from" (${rawFrom}) is after "to" (${rawTo})`);
  }

  // `days=N` means "the N days ending at `to`", so presets don't need the
  // client to know where the data ends.
  const rawDays = params.get('days');
  let days = DEFAULT_DAYS;
  if (rawDays !== null && rawDays !== '') {
    if (rawFrom) throw new QueryError('Use either "days" or "from", not both');
    days = Number(rawDays);
    if (!Number.isInteger(days) || days < 1 || days > 366) {
      throw new QueryError(`"days" must be a whole number from 1 to 366, got "${rawDays}"`);
    }
  }

  // Defaults: the most recent week of data. That is "this morning's" view.
  const { from: dataFrom, to: dataTo } = dataset.range;
  let to = rawTo ?? dataTo;
  let from = rawFrom ?? addDays(to, -(days - 1));

  if (to < dataFrom || from > dataTo) {
    throw new QueryError(`No data between ${from} and ${to}. Data covers ${dataFrom} to ${dataTo}.`, {
      dataRange: dataset.range,
    });
  }
  // Partly outside the data: clamp to what exists.
  if (from < dataFrom) from = dataFrom;
  if (to > dataTo) to = dataTo;

  const q = (params.get('q') ?? '').trim();
  if (q.length > MAX_QUERY_LENGTH) throw new QueryError(`Search text is limited to ${MAX_QUERY_LENGTH} characters`);

  const format = (params.get('format') ?? 'json').toLowerCase();
  if (format !== 'json' && format !== 'csv') throw new QueryError(`"format" must be json or csv, got "${format}"`);

  return { services, from, to, q, format };
}
