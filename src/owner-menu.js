// A one-off, server-administered entitlement. No payment, browser token or
// extra copy of the menu. A change of active owner profile fails closed.
import { config } from './config.js';
import { db } from './db.js';
import { live } from './family-checkout-mode.js';

if (live) db.exec(`CREATE TABLE IF NOT EXISTS owner_menu_grants (
  order_id TEXT PRIMARY KEY REFERENCES family_web_orders(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS owner_menu_by_user ON owner_menu_grants(user_id)`);

const activeOwner = `SELECT coalesce(p.test_user_id,u.id) FROM users u
  LEFT JOIN private_test_profiles p ON p.owner_user_id=u.id WHERE u.telegram_id=?`;

export function ownerMenuGrant(userId, at, includeMenu = false) {
  if (!live || !userId) return null;
  const now=at.toISOString();
  return db.prepare(`SELECT g.expires_at${includeMenu?',o.id,o.payload_json':''}
    FROM owner_menu_grants g JOIN family_web_orders o ON o.id=g.order_id AND o.user_id=g.user_id
    WHERE g.user_id=? AND g.granted_at<=? AND g.expires_at>? AND g.revoked_at IS NULL
      AND o.mode='live' AND o.browser_hash LIKE 'bot:%' AND o.paid_at IS NULL
      AND o.payload_json IS NOT NULL AND g.user_id=(${activeOwner})
    ORDER BY g.granted_at DESC LIMIT 1`).get(userId,now,now,String(config.analyticsOwnerId)) ?? null;
}

// Trusted maintenance only. Never called by a request handler. The caller
// pins the existing order, not a recipient, amount or arbitrary duration.
export function grantOwnerMenu(orderId, at = new Date()) {
  if (!live) throw Error('Только основной Telegram');
  const now=at.toISOString(), expiry=new Date(+at+30*86400000).toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const row=db.prepare(`SELECT id,user_id FROM family_web_orders
      WHERE id=? AND user_id=(${activeOwner}) AND mode='live' AND browser_hash LIKE 'bot:%'
        AND created_at<=? AND created_at>? AND payload_json IS NOT NULL
        AND paid_at IS NULL AND claimed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM family_web_max_orders WHERE order_id=family_web_orders.id)`)
      .get(orderId,String(config.analyticsOwnerId),now,new Date(+at-86400000).toISOString());
    if (!row) throw Error('Нет подходящего расчёта владельца');
    db.prepare(`INSERT INTO owner_menu_grants(order_id,user_id,granted_at,expires_at)
      VALUES(?,?,?,?) ON CONFLICT(order_id) DO NOTHING`).run(row.id,row.user_id,now,expiry);
    const grant=ownerMenuGrant(row.user_id,at,true);
    if (grant?.id!==row.id) throw Error('Доступ не выдан');
    db.exec('COMMIT');
    return grant.expires_at;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
