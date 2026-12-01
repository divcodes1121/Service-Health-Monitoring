// Dates are kept as "YYYY-MM-DD" strings end to end and only turned into Date
// objects in UTC for arithmetic. That avoids the classic off-by-one when a
// server or browser in another timezone parses "2026-10-01" as local midnight.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

const toUtc = (iso) => Date.parse(`${iso}T00:00:00Z`);

/** True only for real calendar dates in YYYY-MM-DD form (rejects 2026-02-30). */
export function isIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const ms = toUtc(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function addDays(iso, days) {
  return new Date(toUtc(iso) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from, to) {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

/** Inclusive list of dates from `from` to `to`. */
export function eachDay(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function isWeekend(iso) {
  const day = new Date(toUtc(iso)).getUTCDay();
  return day === 0 || day === 6;
}
