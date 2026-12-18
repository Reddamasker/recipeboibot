import { db } from './db.js';
import { analyticsExcludedIds } from './analytics-exclusions.js';
import { familyMaxClient, queryFamilyMax } from './family-max-bridge.js';

// Only a menu button marker lives in MAX. No website order keys or diet data.
// Deleting the local account deletes the marker and invalidates its pseudonym.
if (familyMaxClient()) db.exec(`CREATE TABLE IF NOT EXISTS family_max_access (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
)`);

export function hasMaxFamilyAccess(userId) {
  return familyMaxClient() && !!db.prepare('SELECT 1 FROM family_max_access WHERE user_id=? AND expires_at>?')
    .get(userId,new Date().toISOString());
}

export async function resolveMaxFamily(user,digest='',transport=fetch) {
  if (!familyMaxClient() || !user?.telegram_id?.startsWith('max:')) {
    throw Object.assign(Error('Ссылка недоступна'),{status:404});
  }
  const internal=analyticsExcludedIds.includes(user.telegram_id);
  const result=await queryFamilyMax(user.id,internal,digest,transport);
  const receipt=digest?result:result.access;
  db.prepare(`INSERT INTO family_max_access(user_id,expires_at) VALUES(?,?)
    ON CONFLICT(user_id) DO UPDATE SET expires_at=excluded.expires_at
    WHERE family_max_access.expires_at<excluded.expires_at`).run(user.id,receipt.expiresAt);
  return result;
}
