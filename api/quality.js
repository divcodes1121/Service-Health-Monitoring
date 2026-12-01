// GET /api/quality
// Every problem found in the raw file, grouped, with what was done about it.

import { qualityReport } from '../lib/clean.js';
import { getDataset } from '../lib/dataset.js';
import { createHandler, json } from '../lib/http.js';

export default createHandler(() => json(qualityReport(getDataset())));
