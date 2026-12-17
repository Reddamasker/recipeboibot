import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { db } from './db.js';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { day, decryptTurns } from './interview-store.js';
import { questions, scrub } from './interview-guide.js';
import { interviewReport } from './interview-report.js';

// No HTTP route or shared download link. Only the authenticated operator on the host
// can run this command inside the relevant container. Never export provider traces.
export function privateExport(now=Date.now()) {
  const aggregate=interviewReport();
  if (!aggregate || config.testContour) throw Error('Research unavailable');
  const records=[];
  const rows=db.prepare(`SELECT i.ref,i.turns,i.finished,u.display_name,u.username FROM dinner_interviews i
    JOIN users u ON u.id=i.user_id WHERE i.qualified=1 AND i.status='completed' AND i.sync IS NULL
    AND i.turns IS NOT NULL AND i.finished>? AND ${analyticsUserCondition}
    AND NOT EXISTS(SELECT 1 FROM private_test_profiles p WHERE u.id IN (p.owner_user_id,p.test_user_id)) ORDER BY i.finished`)
    .all(now-30*day,...analyticsExcludedIds);
  for (const row of rows) {
    const turns=decryptTurns(row).map(t=>({
      question:questions[t.key],
      answer:scrub(t.answer,row).replace(/(?:меня зовут|мо[её] имя|моя фамилия|мой адрес|мой телефон|пароль|живу в)\s+[^.!?\n]+/giu,'[скрыто]')
        .replace(/(?<!\p{L})[А-ЯЁ][а-яё]+(?:ович|евна|овна|ьевич|инична|овская|евский|овский|енко|ова|ов|ева|ев|ина|ин)(?!\p{L})/gu,'[скрыто]')
    }));
    records.push({code:createHash('sha256').update('export-v1/'+row.ref).digest('hex').slice(0,20),
      date:new Date(row.finished).toISOString().slice(0,10),turns});
  }
  return {version:1,aggregate,records};
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  if (process.argv[2]!=='--private' || process.stdout.isTTY) throw Error('Private transfer only');
  process.stdout.write(JSON.stringify(privateExport()));
}
