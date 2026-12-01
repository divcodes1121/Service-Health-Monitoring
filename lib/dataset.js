// Loads and cleans the usage file once per process. On Vercel that means once
// per warm function instance; locally, once per server start.

import { readFileSync } from 'node:fs';
import { cleanUsage } from './clean.js';

const DATA_FILE = new URL('../data/service-usage.json', import.meta.url);

let cached = null;

export function getDataset() {
  if (!cached) cached = cleanUsage(JSON.parse(readFileSync(DATA_FILE, 'utf8')));
  return cached;
}
