// Small numeric helpers shared by the cleaning and metrics code.

export const sum = (values) => values.reduce((total, v) => total + v, 0);

export function median(values) {
  const sorted = values.filter((v) => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export const mean = (values) => (values.length ? sum(values) / values.length : null);

/** a / b, or null when the ratio is undefined. */
export const ratio = (a, b) => (a == null || b == null || b === 0 ? null : a / b);

/** Change from `previous` to `current` as a fraction (+0.25 = 25% higher). */
export function pctChange(current, previous) {
  const r = ratio(current, previous);
  return r == null ? null : r - 1;
}

export const round = (value, digits = 4) =>
  value == null ? null : Math.round(value * 10 ** digits) / 10 ** digits;
