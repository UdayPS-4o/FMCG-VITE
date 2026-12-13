// Attendance records, stored in SQLite (db/attendance/attendance.sqlite).
//
// These used to live in db/attendance/records.json. That file grew past 100 MB
// (every record carries its selfie as base64) and was read and rewritten whole
// on every check-in. On first start the old file is imported once; the JSON
// file is left in place untouched as a backup.
//
// Each row keeps the full record as JSON in `data` (so no field is ever lost),
// with the selfie in its own column and userId/date/status copied into indexed
// columns for filtering. Callers get back the same record objects as before.
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');

const ATT_DIR = path.join(__dirname, '..', 'db', 'attendance');
// Overridable so tests can run against copies instead of the live files
const DB_PATH = process.env.ATTENDANCE_DB_PATH || path.join(ATT_DIR, 'attendance.sqlite');
const LEGACY_JSON = process.env.ATTENDANCE_LEGACY_JSON || path.join(ATT_DIR, 'records.json');

let db = null;
let ready = null;

const run = (sql, params = []) => new Promise((resolve, reject) => {
  db.run(sql, params, function (err) {
    if (err) reject(err); else resolve({ changes: this.changes, lastID: this.lastID });
  });
});
const all = (sql, params = []) => new Promise((resolve, reject) => {
  db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
});
const get = (sql, params = []) => new Promise((resolve, reject) => {
  db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
});

// Writes go through one chain so a multi-statement transaction is never
// interleaved with another write on the shared connection.
let writeChain = Promise.resolve();
const serialWrite = (fn) => {
  const p = writeChain.then(fn);
  writeChain = p.catch(() => {});
  return p;
};
const inTransaction = (fn) => serialWrite(async () => {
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

const toRow = (record) => {
  const { selfieData, ...rest } = record;
  return [
    String(record.id),
    Number(record.userId),
    String(record.date || ''),
    String(record.status || ''),
    JSON.stringify(rest),
    selfieData == null ? null : String(selfieData),
  ];
};

const fromRow = (row, withSelfie = true) => {
  const rec = JSON.parse(row.data);
  if (withSelfie && row.selfie != null) rec.selfieData = row.selfie;
  return rec;
};

const INSERT_SQL = 'INSERT INTO attendance_records (id, user_id, date, status, data, selfie) VALUES (?, ?, ?, ?, ?, ?)';

const importLegacyJson = async () => {
  const done = await get("SELECT value FROM attendance_meta WHERE key = 'json_imported'");
  if (done) return;
  let records = [];
  try {
    records = JSON.parse(await fs.promises.readFile(LEGACY_JSON, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // a corrupt file must not be silently skipped
  }
  if (!Array.isArray(records)) throw new Error('records.json is not an array');
  await inTransaction(async () => {
    for (const r of records) {
      if (!r || r.id == null) continue;
      await run(INSERT_SQL.replace('INSERT', 'INSERT OR IGNORE'), toRow(r));
    }
    await run("INSERT INTO attendance_meta (key, value) VALUES ('json_imported', ?)",
      [JSON.stringify({ at: new Date().toISOString(), count: records.length })]);
  });
  console.log(`[attendanceStore] Imported ${records.length} record(s) from records.json into SQLite`);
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
    await run(`CREATE TABLE IF NOT EXISTS attendance_records (
      seq     INTEGER PRIMARY KEY AUTOINCREMENT,
      id      TEXT    NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      date    TEXT    NOT NULL,
      status  TEXT,
      data    TEXT    NOT NULL,
      selfie  TEXT
    )`);
    await run('CREATE INDEX IF NOT EXISTS idx_att_user_date ON attendance_records (user_id, date)');
    await run('CREATE INDEX IF NOT EXISTS idx_att_date ON attendance_records (date)');
    await run('CREATE TABLE IF NOT EXISTS attendance_meta (key TEXT PRIMARY KEY, value TEXT)');
    await importLegacyJson();
  })();
  ready.catch((e) => {
    console.error('[attendanceStore] Failed to initialise:', e);
    ready = null; // let the next call retry
  });
  return ready;
};

/**
 * Records matching the filters, in insertion order.
 * filters: { userId, date, fromDate, toDate, month: 'YYYY-MM', status }
 * withSelfie: false skips the (large) selfie column.
 */
const find = async (filters = {}, { withSelfie = true } = {}) => {
  await init();
  const where = [];
  const params = [];
  if (filters.userId != null) { where.push('user_id = ?'); params.push(Number(filters.userId)); }
  if (filters.date) { where.push('date = ?'); params.push(filters.date); }
  if (filters.fromDate) { where.push('date >= ?'); params.push(filters.fromDate); }
  if (filters.toDate) { where.push('date <= ?'); params.push(filters.toDate); }
  if (filters.month) { where.push('substr(date, 1, 7) = ?'); params.push(filters.month); }
  if (filters.status) { where.push('status = ?'); params.push(filters.status); }
  const cols = withSelfie ? 'data, selfie' : 'data';
  const rows = await all(
    `SELECT ${cols} FROM attendance_records${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY seq`,
    params
  );
  return rows.map(r => fromRow(r, withSelfie));
};

const hasRecord = async (userId, date) => {
  await init();
  return !!(await get('SELECT 1 FROM attendance_records WHERE user_id = ? AND date = ? LIMIT 1', [Number(userId), date]));
};

/** Dates on which the user already has a record. */
const datesForUser = async (userId) => {
  await init();
  const rows = await all('SELECT date FROM attendance_records WHERE user_id = ?', [Number(userId)]);
  return new Set(rows.map(r => r.date));
};

/** User ids with any record on the date. */
const userIdsOn = async (date) => {
  await init();
  const rows = await all('SELECT DISTINCT user_id FROM attendance_records WHERE date = ?', [date]);
  return rows.map(r => r.user_id);
};

/**
 * Adds a record unless the user already has one that day (checked atomically).
 * Returns { inserted: true } or { inserted: false, existing }.
 */
const addIfNoneForDay = async (record) => {
  await init();
  return inTransaction(async () => {
    const existing = await get(
      'SELECT data FROM attendance_records WHERE user_id = ? AND date = ? ORDER BY seq LIMIT 1',
      [Number(record.userId), record.date]
    );
    if (existing) return { inserted: false, existing: fromRow(existing, false) };
    await run(INSERT_SQL, toRow(record));
    return { inserted: true };
  });
};

/** Inserts several records in one transaction. */
const addMany = async (records) => {
  await init();
  return inTransaction(async () => {
    for (const r of records) await run(INSERT_SQL, toRow(r));
  });
};

/** Merges `patch` into a record. Returns the updated record (with selfie) or null. */
const update = async (id, patch) => {
  await init();
  return inTransaction(async () => {
    const row = await get('SELECT data, selfie FROM attendance_records WHERE id = ?', [String(id)]);
    if (!row) return null;
    const updated = { ...fromRow(row), ...patch };
    const [, userId, date, status, data, selfie] = toRow(updated);
    await run('UPDATE attendance_records SET user_id = ?, date = ?, status = ?, data = ?, selfie = ? WHERE id = ?',
      [userId, date, status, data, selfie, String(id)]);
    return updated;
  });
};

/** Deletes a record. Returns the deleted record or null. */
const remove = async (id) => {
  await init();
  return inTransaction(async () => {
    const row = await get('SELECT data, selfie FROM attendance_records WHERE id = ?', [String(id)]);
    if (!row) return null;
    await run('DELETE FROM attendance_records WHERE id = ?', [String(id)]);
    return fromRow(row);
  });
};

/** Every record with a selfie, without loading the selfies: { userId, id, date, seq }. */
const selfieIndex = async () => {
  await init();
  const rows = await all(
    "SELECT seq, user_id, id, date FROM attendance_records WHERE selfie IS NOT NULL AND selfie <> '' ORDER BY seq"
  );
  return rows.map(r => ({ seq: r.seq, userId: r.user_id, id: r.id, date: r.date }));
};

const selfiesBySeq = async (seqs) => {
  await init();
  if (!seqs.length) return new Map();
  const rows = await all(
    `SELECT seq, selfie FROM attendance_records WHERE seq IN (${seqs.map(() => '?').join(',')})`, seqs
  );
  return new Map(rows.map(r => [r.seq, r.selfie]));
};

module.exports = {
  init, find, hasRecord, datesForUser, userIdsOn,
  addIfNoneForDay, addMany, update, remove, selfieIndex, selfiesBySeq,
  DB_PATH,
};
