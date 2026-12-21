// Only the server selects the price of a new family order. Previously issued
// invoices remain payable for their original amount and normal lifetime.
export const familyPriceRub = 200;
export const familyPriceKopeks = familyPriceRub * 100;
export const supportedAmounts = '34900, ' + familyPriceKopeks;

// SQLite cannot relax an existing CHECK in place. Copy the parent table with
// foreign keys off on this connection only, preserving child rows and indexes.
export function migrateFamilyOrderPrices(db) {
  const schema=()=>db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='family_web_orders'").get()?.sql;
  const old='CHECK(amount_kopeks = 34900)';
  const current='CHECK(amount_kopeks IN ('+supportedAmounts+'))';
  if(schema()?.includes(current))return;
  const fk=db.prepare('PRAGMA foreign_keys').get().foreign_keys;
  db.exec('PRAGMA foreign_keys=OFF');
  try {
    if(db.prepare('PRAGMA foreign_keys').get().foreign_keys)throw Error('Family price migration needs its own transaction');
    db.exec('BEGIN IMMEDIATE');
    const sql=schema();
    if(!sql?.includes(current)){
      if(!sql?.includes(old)||!sql.startsWith('CREATE TABLE family_web_orders ('))
        throw Error('Unexpected family order schema');
      const dependent=db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='family_web_orders' AND type IN ('index','trigger') AND sql IS NOT NULL").all();
      db.exec(sql.replace('CREATE TABLE family_web_orders (','CREATE TABLE family_orders_repriced (').replace(old,current));
      db.exec(`INSERT INTO family_orders_repriced SELECT * FROM family_web_orders;
        DROP TABLE family_web_orders;
        ALTER TABLE family_orders_repriced RENAME TO family_web_orders;`);
      for(const row of dependent)db.exec(row.sql);
      if(db.prepare('PRAGMA foreign_key_check').get())throw Error('Family order migration failed integrity check');
    }
    db.exec('COMMIT');
  } catch(e) {
    if(db.isTransaction)db.exec('ROLLBACK');
    throw e;
  } finally { db.exec('PRAGMA foreign_keys='+(fk?'ON':'OFF')); }
}
