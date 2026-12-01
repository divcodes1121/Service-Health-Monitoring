// GET /api/usage?service=search&from=2026-10-01&to=2026-10-30&q=&format=json|csv
// The cleaned daily rows behind the dashboard, newest first. Each row carries
// `flags` for any value the cleaner had to blank (e.g. "cost_invalid").

import { getDataset } from '../lib/dataset.js';
import { createHandler, json, text } from '../lib/http.js';
import { filterUsage } from '../lib/metrics.js';
import { parseFilters } from '../lib/query.js';

const COLUMNS = ['date', 'service', 'region', 'requests', 'errors', 'error_rate', 'p95_ms', 'cost_usd', 'flags'];

function csvCell(value) {
  if (value == null) return '';
  let s = Array.isArray(value) ? value.join(' ') : String(value);
  // Stop spreadsheet apps treating text cells as formulas.
  if (typeof value === 'string' && /^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export default createHandler((params) => {
  const dataset = getDataset();
  const filters = parseFilters(params, dataset);
  const rows = filterUsage(dataset, filters);

  if (filters.format === 'csv') {
    const lines = [COLUMNS.join(','), ...rows.map((r) => COLUMNS.map((c) => csvCell(r[c])).join(','))];
    return text(`${lines.join('\n')}\n`, 'text/csv; charset=utf-8', {
      'Content-Disposition': `attachment; filename="service-usage_${filters.from}_${filters.to}.csv"`,
    });
  }
  const { format: _format, ...applied } = filters;
  return json({ filters: applied, count: rows.length, rows });
});
