// GET /api — a short, self-describing index of the API.

import { getDataset } from '../lib/dataset.js';
import { createHandler, json } from '../lib/http.js';

export default createHandler(() => {
  const { range, services } = getDataset();
  return json({
    name: 'Service health API',
    data: { from: range.from, to: range.to, services: services.map((s) => s.name) },
    filters: {
      service: 'Comma-separated service names, e.g. service=search,ledger. Default: all.',
      from: 'Start date, YYYY-MM-DD. Default: 6 days before `to`.',
      to: 'End date, YYYY-MM-DD. Default: the latest day in the data.',
      days: 'Alternative to `from`: the N days ending at `to`, e.g. days=14.',
      q: 'Case-insensitive text matched against service name and region.',
    },
    endpoints: {
      '/api/summary': 'KPIs vs the previous period, per-service health, needs-attention list, daily series.',
      '/api/usage': 'Cleaned daily rows. Add format=csv to download.',
      '/api/quality': 'Data problems found in the raw file and how each was handled.',
    },
  });
});
