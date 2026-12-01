// Entry point for `npm start`.

import { getDataset } from './lib/dataset.js';
import { createServer } from './lib/server.js';

const port = Number(process.env.PORT) || 3000;

// Load and clean the data up front so a broken file fails here, loudly,
// rather than on the first page view.
const { stats, issues, range } = getDataset();
console.log(
  `Loaded ${stats.rawRows} rows (${range.from} to ${range.to}): ` +
    `${stats.cleanRows} clean, ${issues.length} data issues handled. See /api/quality.`,
);

const server = createServer();
server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Set the PORT environment variable to use another port.`);
    process.exit(1);
  }
  throw error;
});
server.listen(port, () => {
  console.log(`Service health dashboard running at http://localhost:${port}`);
});
