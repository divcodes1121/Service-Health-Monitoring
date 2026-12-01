// Number and date formatting. One place, so every number on the page reads
// the same way.

const MINUS = '−';
const DASH = '—';
const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const parts = (iso) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return { day: d.getUTCDate(), month: MONTHS[d.getUTCMonth()], year: d.getUTCFullYear(), weekday: WEEKDAYS[d.getUTCDay()] };
};

const signed = (text, negative) => (negative ? `${MINUS}${text}` : `+${text}`);
const trimZeros = (s) => s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');

export const int = (n) => (n == null ? DASH : integer.format(Math.round(n)));

/** 1,284 · 12.9K · 1.49M */
export function compact(n) {
  if (n == null) return DASH;
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${trimZeros((n / 1e6).toFixed(abs >= 1e7 ? 1 : 2))}M`;
  if (abs >= 1e4) return `${trimZeros((n / 1e3).toFixed(abs >= 1e5 ? 0 : 1))}K`;
  return integer.format(Math.round(n));
}

/** Fraction → percent: 0.0027 → "0.27%", 0.123 → "12.3%". */
export function pct(fraction) {
  if (fraction == null) return DASH;
  const p = fraction * 100;
  return `${p.toFixed(Math.abs(p) >= 10 ? 1 : 2)}%`;
}

/** Axis ticks: fewer decimals, but never two ticks that read the same. */
export const pctAxis = (fraction) => `${trimZeros((fraction * 100).toFixed(2))}%`;

export const ms = (n) => (n == null ? DASH : `${integer.format(Math.round(n))} ms`);
export const msAxis = (n) => integer.format(n);

/** $3,975 · $96.98 · $12.4K */
export function usd(n, { compactLarge = false } = {}) {
  if (n == null) return DASH;
  const sign = n < 0 ? MINUS : '';
  const abs = Math.abs(n);
  if (compactLarge && abs >= 1e4) return `${sign}$${compact(abs)}`;
  return `${sign}$${abs >= 100 ? integer.format(Math.round(abs)) : abs.toFixed(2)}`;
}
export const usdAxis = (n) => (n >= 1000 ? `$${compact(n)}` : `$${integer.format(n)}`);

/**
 * Relative change: +4.2%, −18%, or 3.2× once something has more than doubled
 * (a "+221%" is harder to read than "3.2×").
 */
export function change(fraction) {
  if (fraction == null || !Number.isFinite(fraction)) return DASH;
  if (fraction >= 1) return `${(1 + fraction).toFixed(1)}×`;
  const p = Math.abs(fraction * 100);
  if (p < 0.05) return '0%';
  return signed(`${p.toFixed(p < 10 ? 1 : 0)}%`, fraction < 0);
}

export const times = (ratio) => (ratio == null ? DASH : `${ratio.toFixed(1)}×`);

/**
 * 'bad' | 'good' | 'flat' for colouring a change. Changes smaller than
 * `threshold` are normal day-to-day noise and stay uncoloured, so red on the
 * page means the same thing the health check means.
 */
export function tone(fraction, { upIsBad = true, neutral = false, threshold = 0.05 } = {}) {
  if (fraction == null || neutral || Math.abs(fraction) < threshold) return 'flat';
  return (fraction > 0) === upIsBad ? 'bad' : 'good';
}

export const arrow = (fraction) => (fraction == null || Math.abs(fraction) < 0.0005 ? '' : fraction > 0 ? '▲' : '▼');

// Dates ---------------------------------------------------------------------

/** "30 Oct", or "Fri 30 Oct" with weekday. */
export function day(iso, { weekday = false, year = false } = {}) {
  if (!iso) return DASH;
  const p = parts(iso);
  return `${weekday ? `${p.weekday} ` : ''}${p.day} ${p.month}${year ? ` ${p.year}` : ''}`;
}

/** "24–30 Oct 2026", "28 Sep – 4 Oct 2026". */
export function range(from, to) {
  if (!from || !to) return DASH;
  const a = parts(from);
  const b = parts(to);
  if (from === to) return `${b.day} ${b.month} ${b.year}`;
  if (a.year !== b.year) return `${a.day} ${a.month} ${a.year} – ${b.day} ${b.month} ${b.year}`;
  if (a.month !== b.month) return `${a.day} ${a.month} – ${b.day} ${b.month} ${b.year}`;
  return `${a.day}–${b.day} ${b.month} ${b.year}`;
}

export const plural = (n, word, many = `${word}s`) => `${integer.format(n)} ${n === 1 ? word : many}`;
