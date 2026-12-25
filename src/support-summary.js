// Host watchdog. No application imports, writers, customer fields or delivery.
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { supportSummary } from './support-desk.js';

const db = new DatabaseSync(config.databasePath, { readOnly: true });
try {
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000');
  process.stdout.write(JSON.stringify(supportSummary(db,Date.now(),config.botPlatform)) + '\n');
} finally { db.close(); }
