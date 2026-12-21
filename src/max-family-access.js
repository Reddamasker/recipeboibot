import { db } from './db.js';
import { analyticsExcludedIds } from './analytics-exclusions.js';
import { familyBridgeConfigured, familyMaxClient, queryFamilyMax, purchaseFamilyMax } from './family-max-bridge.js';

// Only the verified expiry lives in MAX. No website order keys or diet data.
// Deleting the local account deletes the marker and invalidates its pseudonym.
if (familyMaxClient()) db.exec(`CREATE TABLE IF NOT EXISTS family_max_access (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS family_max_pending (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  until_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS family_live_max_access (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
)`);

function liveAccess(userId) {
  return familyMaxClient() && !!db.prepare('SELECT 1 FROM family_live_max_access WHERE user_id=? AND expires_at>?')
    .get(userId,new Date().toISOString());
}

export function hasMaxFamilyAccess(userId) {
  return liveAccess(userId) || familyMaxClient() && !!db.prepare('SELECT 1 FROM family_max_access WHERE user_id=? AND expires_at>?')
    .get(userId,new Date().toISOString());
}

export async function resolveMaxFamily(user,digest='',transport=fetch,fromLive=false) {
  if (!familyMaxClient() || !user?.telegram_id?.startsWith('max:')) {
    throw Object.assign(Error('Ссылка недоступна'),{status:404});
  }
  const internal=analyticsExcludedIds.includes(user.telegram_id);
  // A test checkout cannot overwrite a paid menu, even if it expires later.
  const knownLive=liveAccess(user.id);
  let live=digest ? fromLive : knownLive || (!hasMaxFamilyAccess(user.id) && familyBridgeConfigured(true));
  if(digest && !live && liveAccess(user.id)) throw Object.assign(Error('В этом аккаунте уже есть оплаченное меню'),{status:409,existingLive:true});
  let result;
  try { result=await queryFamilyMax(user.id,internal,digest,transport,live); }
  catch(error) {
    // On a fresh local marker store a signed 404 permits trying the test history.
    // A timeout or signature mismatch never changes the entitlement source.
    if(digest || knownLive || !live || error.status!==404 || !familyBridgeConfigured()) throw error;
    live=false;
    result=await queryFamilyMax(user.id,internal,'',transport,false);
  }
  const receipt=digest?result:result.access;
  const table=live?'family_live_max_access':'family_max_access';
  db.prepare(`INSERT INTO ${table}(user_id,expires_at) VALUES(?,?)
    ON CONFLICT(user_id) DO UPDATE SET expires_at=excluded.expires_at
    WHERE ${table}.expires_at<excluded.expires_at`).run(user.id,receipt.expiresAt);
  return result;
}

// Recover a completed checkout after closing the Mini App, without a remote
// lookup for every regular MAX calendar. No order credentials are stored here.
export async function startMaxPurchase(user,order) {
  if(!familyMaxClient()||!user.telegram_id.startsWith('max:'))throw Object.assign(Error('Недоступно'),{status:503});
  db.prepare('DELETE FROM family_max_pending WHERE until_at<=?').run(new Date().toISOString());
  db.prepare('INSERT OR REPLACE INTO family_max_pending VALUES(?,?)').run(user.id,new Date(Date.now()+31*86400000).toISOString());
  return purchaseFamilyMax(user.id,analyticsExcludedIds.includes(user.telegram_id),order);
}

export async function pendingMaxPurchase(user) {
  if(!familyMaxClient())return null;
  const pending=db.prepare('SELECT until_at FROM family_max_pending WHERE user_id=?').get(user.id);
  if(!pending)return null;
  if(pending.until_at<=new Date().toISOString()){
    db.prepare('DELETE FROM family_max_pending WHERE user_id=?').run(user.id);
    return null;
  }
  try {
    const order=await queryFamilyMax(user.id,analyticsExcludedIds.includes(user.telegram_id),'',fetch,true);
    db.prepare('INSERT OR REPLACE INTO family_live_max_access VALUES(?,?)').run(user.id,order.access.expiresAt);
    db.prepare('DELETE FROM family_max_pending WHERE user_id=?').run(user.id);
    return order;
  }catch(e){if(e.status===404)return null;throw e;}
}
