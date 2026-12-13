// Bills Delivery Register (Billed -> Picked -> Delivered), stored in SQLite (db/delivery.sqlite).
//
// This used to be db/BillsDeliveryRegister.json, an array of
//   { key: 'A-8850', status: 'PICKED' | 'DELIVERED', picked_date: 'DD-MM-YYYY', delivered_date: 'DD-MM-YYYY' }
// The file is imported once on first start and then left untouched as a backup.
//
// Each bill is one row, keyed by `key`, with the whole entry kept as JSON in `data`
// so it comes back exactly as the file held it. A status change touches only that
// bill's row, in a transaction, instead of rewriting the whole file.
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');

const DB_DIR = path.join(__dirname, '..', 'db');
// Overridable so tests can run against copies instead of the live files
const DB_PATH = process.env.DELIVERY_DB_PATH || path.join(DB_DIR, 'delivery.sqlite');
const LEGACY_JSON = process.env.DELIVERY_LEGACY_JSON || path.join(DB_DIR, 'BillsDeliveryRegister.json');

let db = null;
let ready = null;

const run = (sql, params = []) => new Promise((resolve, reject) => {
  db.run(sql, params, function (err) { return err ? reject(err) : resolve(this); });
});
const all = (sql, params = []) => new Promise((resolve, reject) => {
  db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
});
const get = (sql, params = []) => new Promise((resolve, reject) => {
  db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
});

// One write at a time on the shared connection, each in its own transaction
let writeChain = Promise.resolve();
const inTransaction = (fn) => {
  const p = writeChain.then(async () => {
    await run('BEGIN IMMEDIATE');
    try {
      const out = await fn();
      await run('COMMIT');
      return out;
    } catch (e) {
      await run('ROLLBACK').catch(() => {});
      throw e;
    }
  });
  writeChain = p.catch(() => {});
  return p;
};

const insertEntry = (entry) =>
  run('INSERT INTO bill_delivery (key, status, data) VALUES (?, ?, ?)', [entry.key, entry.status || null, JSON.stringify(entry)]);

const importLegacy = async () => {
  if (await get("SELECT 1 FROM delivery_meta WHERE key = 'json_imported'")) return;
  let entries = null;
  try {
    entries = JSON.parse(await fs.promises.readFile(LEGACY_JSON, 'utf8'));
  } catch (e) {
    // never skip a corrupt file silently
    if (e.code !== 'ENOENT') throw new Error(`deliveryStore: cannot import ${LEGACY_JSON}: ${e.message}`);
  }
  if (entries != null && !Array.isArray(entries)) throw new Error(`deliveryStore: ${LEGACY_JSON} is not an array`);
  await inTransaction(async () => {
    await run('DELETE FROM bill_delivery');
    const seen = new Set();
    for (const entry of entries || []) {
      if (!entry || !entry.key || seen.has(entry.key)) continue; // the routes never wrote duplicates
      seen.add(entry.key);
      await insertEntry(entry);
    }
    await run("INSERT INTO delivery_meta (key, value) VALUES ('json_imported', ?)", [
      JSON.stringify({ at: new Date().toISOString(), from: entries ? LEGACY_JSON : null, count: seen.size }),
    ]);
  });
  if (entries) console.log(`[deliveryStore] Imported ${entries.length} bill status(es) from BillsDeliveryRegister.json`);
};

const init = () => {
  if (ready) return ready;
  ready = (async () => {
    await fs.promises.mkdir(path.dirname(DB_PATH), { recursive: true });
    db = await new Promise((resolve, reject) => {
      const d = new sqlite3.Database(DB_PATH, (err) => (err ? reject(err) : resolve(d)));
    });
    db.configure('busyTimeout', 5000);
    await run('PRAGMA journal_mode=WAL');
    await run('CREATE TABLE IF NOT EXISTS delivery_meta (key TEXT PRIMARY KEY, value TEXT)');
    await run(`CREATE TABLE IF NOT EXISTS bill_delivery (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      status TEXT,
      data TEXT NOT NULL
    )`);
    await run('CREATE INDEX IF NOT EXISTS idx_bill_delivery_status ON bill_delivery (status)');
    await importLegacy();
  })();
  ready.catch((e) => {
    console.error('[deliveryStore] Failed to initialise:', e);
    ready = null; // let the next call retry
  });
  return ready;
};

/** All entries, in the order they were added (same as the old JSON array). */
const list = async () => {
  await init();
  return (await all('SELECT data FROM bill_delivery ORDER BY seq')).map((r) => JSON.parse(r.data));
};

/**
 * Same rules as the old file update:
 *  - BILLED removes the bill's entry
 *  - PICKED sets picked_date (and clears delivered_date)
 *  - DELIVERED sets delivered_date
 * A bill seen for the first time is added at the end.
 */
const setStatus = async (key, status, date) => {
  await init();
  return inTransaction(async () => {
    const row = await get('SELECT data FROM bill_delivery WHERE key = ?', [key]);
    if (row) {
      if (status === 'BILLED') {
        await run('DELETE FROM bill_delivery WHERE key = ?', [key]);
        return;
      }
      const entry = JSON.parse(row.data);
      entry.status = status;
      if (status === 'PICKED') {
        entry.picked_date = date;
        delete entry.delivered_date;
      } else if (status === 'DELIVERED') {
        entry.delivered_date = date;
      }
      await run('UPDATE bill_delivery SET status = ?, data = ? WHERE key = ?', [status, JSON.stringify(entry), key]);
    } else if (status !== 'BILLED') {
      const entry = { key, status };
      if (status === 'PICKED') entry.picked_date = date;
      else if (status === 'DELIVERED') entry.delivered_date = date;
      await insertEntry(entry);
    }
  });
};

module.exports = { init, list, setStatus };
