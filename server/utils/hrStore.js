// Leave requests and salary data, stored in SQLite (db/hr.sqlite).
//
// These used to be JSON files:
//   db/attendance/leaves.json            -> leaves
//   db/salary/accounts.json              -> salary_accounts
//   db/salary/requests.json              -> salary_requests
//   db/salary/settlements.json           -> salary_settlements
//   db/salary/calculations.json          -> salary_calculations
//   db/salary/profiles.json              -> salary_profiles   ({ userId: {...} })
//   db/salary-visibility/visibility.json -> salary_visibility ({ 'userId_month': {...} })
//   db/salary/config.json                -> salary_config     (one object)
// Each file is imported once on first start and then left untouched as a backup.
//
// Every row keeps the full item as JSON in `data` (no field is lost), with the
// fields used for lookups copied into their own indexed columns.
//
// read(name) returns the same array / object the JSON file held, and
// write(name, value) replaces the collection in one transaction, so callers
// keep their read-modify-write logic and a write is all-or-nothing, like the
// old temp-file + rename.
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');

const DB_DIR = path.join(__dirname, '..', 'db');
// Overridable so tests can run against copies instead of the live files
const DB_PATH = process.env.HR_DB_PATH || path.join(DB_DIR, 'hr.sqlite');
const LEGACY_DIR = process.env.HR_LEGACY_DIR || DB_DIR;

const str = (v) => (v == null ? null : String(v));
const num = (v) => (v == null || v === '' || isNaN(Number(v)) ? null : Number(v));

// kind: 'list' (array of items), 'map' (object keyed by `key`), 'doc' (one object)
const COLLECTIONS = {
  leaves: {
    kind: 'list', legacy: 'attendance/leaves.json',
    columns: { id: 'TEXT', user_id: 'INTEGER', status: 'TEXT', from_date: 'TEXT', to_date: 'TEXT' },
    values: (x) => [str(x.id), num(x.userId), str(x.status), str(x.fromDate), str(x.toDate)],
    indexes: ['user_id', 'status'],
  },
  salary_accounts: {
    kind: 'list', legacy: 'salary/accounts.json',
    columns: { id: 'TEXT', user_id: 'INTEGER' },
    values: (x) => [str(x.id), num(x.userId)],
    indexes: ['user_id'],
  },
  salary_requests: {
    kind: 'list', legacy: 'salary/requests.json',
    columns: { id: 'TEXT', user_id: 'INTEGER', status: 'TEXT' },
    values: (x) => [str(x.id), num(x.userId), str(x.status)],
    indexes: ['user_id', 'status'],
  },
  salary_settlements: {
    kind: 'list', legacy: 'salary/settlements.json',
    columns: { id: 'TEXT', user_id: 'INTEGER', month: 'TEXT', status: 'TEXT' },
    values: (x) => [str(x.id), num(x.userId), str(x.month), str(x.status)],
    indexes: ['user_id', 'month'],
  },
  salary_calculations: {
    kind: 'list', legacy: 'salary/calculations.json',
    columns: { id: 'TEXT', user_id: 'INTEGER', month: 'TEXT' },
    values: (x) => [str(x.id), num(x.userId), str(x.month)],
    indexes: ['user_id', 'month'],
  },
  salary_profiles: {
    kind: 'map', legacy: 'salary/profiles.json',
    columns: { user_id: 'TEXT' },
    values: (x, key) => [key],
  },
  salary_visibility: {
    kind: 'map', legacy: 'salary-visibility/visibility.json',
    columns: { vkey: 'TEXT', user_id: 'INTEGER', month: 'TEXT' },
    values: (x, key) => [key, num(x && x.userId), str(x && x.month)],
  },
  salary_config: {
    kind: 'doc', legacy: 'salary/config.json',
    columns: {},
    values: () => [],
  },
};

let db = null;
let ready = null;

const run = (sql, params = []) => new Promise((resolve, reject) => {
  db.run(sql, params, function (err) { if (err) reject(err); else resolve(this.changes); });
});
const all = (sql, params = []) => new Promise((resolve, reject) => {
  db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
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

const replaceRows = async (name, value) => {
  const c = COLLECTIONS[name];
  const cols = Object.keys(c.columns);
  const insert = `INSERT INTO ${name} (${[...cols, 'data'].join(', ')}) VALUES (${[...cols, 'data'].map(() => '?').join(', ')})`;
  await run(`DELETE FROM ${name}`);
  if (c.kind === 'list') {
    for (const item of value) await run(insert, [...c.values(item || {}), JSON.stringify(item)]);
  } else if (c.kind === 'map') {
    for (const [key, item] of Object.entries(value)) await run(insert, [...c.values(item, key), JSON.stringify(item)]);
  } else if (value != null) {
    await run(insert, [JSON.stringify(value)]);
  }
};

const validate = (name, value) => {
  const c = COLLECTIONS[name];
  if (!c) throw new Error(`hrStore: unknown collection ${name}`);
  if (c.kind === 'list' && !Array.isArray(value)) throw new Error(`hrStore: ${name} must be an array`);
  if (c.kind === 'map' && (typeof value !== 'object' || value === null || Array.isArray(value))) {
    throw new Error(`hrStore: ${name} must be an object`);
  }
};

const importLegacy = async () => {
  const done = new Set((await all("SELECT key FROM hr_meta WHERE key LIKE 'imported:%'")).map(r => r.key.slice(9)));
  for (const [name, c] of Object.entries(COLLECTIONS)) {
    if (done.has(name)) continue;
    const file = path.join(LEGACY_DIR, c.legacy);
    let value = null;
    try {
      value = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`hrStore: cannot import ${file}: ${e.message}`); // never skip a corrupt file silently
    }
    if (value != null) validate(name, value);
    await inTransaction(async () => {
      if (value != null) await replaceRows(name, value);
      await run('INSERT INTO hr_meta (key, value) VALUES (?, ?)', [`imported:${name}`, JSON.stringify({
        at: new Date().toISOString(),
        from: value == null ? null : c.legacy,
        count: value == null ? 0 : (c.kind === 'list' ? value.length : c.kind === 'map' ? Object.keys(value).length : 1),
      })]);
    });
    if (value != null) console.log(`[hrStore] Imported ${c.legacy} into SQLite table ${name}`);
  }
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
    await run('CREATE TABLE IF NOT EXISTS hr_meta (key TEXT PRIMARY KEY, value TEXT)');
    for (const [name, c] of Object.entries(COLLECTIONS)) {
      const cols = Object.entries(c.columns).map(([k, t]) => `${k} ${t}`);
      await run(`CREATE TABLE IF NOT EXISTS ${name} (seq INTEGER PRIMARY KEY AUTOINCREMENT, ${[...cols, 'data TEXT NOT NULL'].join(', ')})`);
      for (const col of c.indexes || []) {
        await run(`CREATE INDEX IF NOT EXISTS idx_${name}_${col} ON ${name} (${col})`);
      }
    }
    await importLegacy();
  })();
  ready.catch((e) => {
    console.error('[hrStore] Failed to initialise:', e);
    ready = null; // let the next call retry
  });
  return ready;
};

/**
 * The collection as the JSON file held it: an array (list), an object (map),
 * or the single object (doc). `fallback` is returned for a doc that was never saved.
 */
const read = async (name, fallback) => {
  const c = COLLECTIONS[name];
  if (!c) throw new Error(`hrStore: unknown collection ${name}`);
  await init();
  const keyCol = c.kind === 'map' ? Object.keys(c.columns)[0] : null;
  const rows = await all(`SELECT ${keyCol ? `${keyCol} AS k, ` : ''}data FROM ${name} ORDER BY seq`);
  if (c.kind === 'list') return rows.map(r => JSON.parse(r.data));
  if (c.kind === 'map') {
    const out = {};
    for (const r of rows) out[r.k] = JSON.parse(r.data);
    return out;
  }
  return rows.length ? JSON.parse(rows[0].data) : (fallback === undefined ? null : fallback);
};

/** Replaces the whole collection in one transaction. */
const write = async (name, value) => {
  validate(name, value);
  const snapshot = JSON.parse(JSON.stringify(value)); // the caller may keep mutating its copy
  await init();
  await inTransaction(() => replaceRows(name, snapshot));
};

const isCollection = (name) => Object.prototype.hasOwnProperty.call(COLLECTIONS, name);

module.exports = { init, read, write, isCollection, DB_PATH };
