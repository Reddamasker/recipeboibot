// Minimal projection for a read-only operator. No customer fields, drafts, send
// commands or dependencies on application writers.
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { resolve,dirname,join } from 'node:path';
import {readFileSync} from 'node:fs';
import { supportSummary,supportNetwork } from './support-desk.js';

export function readSupportInbox(file, expected, now = Date.now()) {
  const db = new DatabaseSync(file,{ readOnly:true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000');
    const { stale,routeReady } = supportSummary(db,now);
    const channels = {};
    for (const platform of expected === 'max' ? ['max'] : ['telegram','site']) {
      const total = db.prepare("SELECT COUNT(*) n FROM support_cases WHERE platform=? AND state<>'confirmed'").get(platform).n;
      const rows = db.prepare(`SELECT number,priority,category,state,due_at AS dueAt,
        assigned_at IS NOT NULL AS assigned,drafted_at IS NOT NULL AS drafted,
        EXISTS(SELECT 1 FROM support_replies r WHERE r.case_id=c.id AND r.state IN ('sending','uncertain')) AS checkHistory
        FROM support_cases c WHERE platform=? AND state<>'confirmed'
        ORDER BY priority,due_at,created_at LIMIT 200`).all(platform);
      channels[platform]={ total,stale,routeReady,rows };
    }
    if(expected==='telegram'){
      // Only the primary service runs the route timer. Do not mount that
      // database or any of its files into the MAX container.
      try {
        channels.network=supportNetwork(JSON.parse(readFileSync(join(dirname(file),'operator-route-state.json'),'utf8')),now);
      } catch {channels.network=null;}
    }
    return channels;
  } finally { db.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try {
    const { config } = await import('./config.js');
    if (!['telegram','max'].includes(config.botPlatform) || config.testContour) throw Error();
    console.log(JSON.stringify(readSupportInbox(config.databasePath,config.botPlatform)));
  } catch { console.log('null'); process.exitCode=1; }
}
