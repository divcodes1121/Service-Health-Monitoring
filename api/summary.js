// GET /api/summary?service=search,ledger&from=2026-10-24&to=2026-10-30&q=ap-south
// Everything the dashboard renders for one filter state: KPIs with the
// comparison period, per-service health, "needs attention", and daily series.

import { getDataset } from '../lib/dataset.js';
import { createHandler, json } from '../lib/http.js';
import { buildSummary } from '../lib/metrics.js';
import { parseFilters } from '../lib/query.js';

export default createHandler((params) => {
  const dataset = getDataset();
  return json(buildSummary(dataset, parseFilters(params, dataset)));
});
