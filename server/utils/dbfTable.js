// Read FoxPro DBF tables directly — no JSON or SQLite copies.
//
// Rows come back exactly as the old data/json/*.json mirror held them (the
// watcher used to write JSON.stringify(dbf-orm records)), so callers can switch
// from "parse the JSON file" to readDbf() without other changes:
//   - text fields: utf8, trimmed
//   - N/F: parseInt / parseFloat (blank -> null, unparsable -> null)
//   - L: true / false / null
//   - D: local midnight as an ISO string, e.g. "2026-12-08T18:30:00.000Z" for 9 Dec in IST
//   - the null-flags field: { type: 'Buffer', data: [...] }
//   - every row also has _deleted: false (deleted rows are skipped)
//
// Why it is fast: the file bytes are cached per (mtime, size), and only the
// requested fields of the matching rows are decoded.
//
//   readDbf('BILLDTL', {
//     fields: ['SERIES', 'BILL', 'CODE', 'QTY'],    // decode only these (default: all)
//     where:  { SERIES: 'A', BILL: 8850 },          // value, array of values, or (v) => bool
//     filter: (row) => row.QTY > 0,                  // optional, on the decoded row
//     folder: 'C:/.../D01-2526',                     // optional company/year folder
//   })
const fs = require('fs');
const path = require('path');

const HEADER = 32;
const FIELD_DESC = 32;
const CACHE_LIMIT = 600 * 1024 * 1024; // file bytes kept in memory (outside the JS heap)

// path -> { mtimeMs, size, buf, schema }; Map order = least recently used first
const cache = new Map();
let cachedBytes = 0;

const tableName = (name) => String(name).replace(/\.(json|dbf)$/i, '').toUpperCase();
const dbfPath = (name, folder) =>
  path.join(folder || process.env.DBF_FOLDER_PATH || '', 'data', `${tableName(name)}.DBF`);

// Same field list as dbf-orm: the count comes from the header length, so the
// padding after FoxPro's field terminator shows up as fields with blank names.
function parseSchema(buf) {
  const recordCount = buf.readUInt32LE(4);
  const headerLength = buf.readUInt16LE(8);
  const recordLength = buf.readUInt16LE(10);
  const fieldCount = Math.floor((headerLength - HEADER - 1) / FIELD_DESC);
  const fields = [];
  let offset = 1; // byte 0 of each record is the deletion flag
  for (let i = 0; i < fieldCount; i++) {
    const p = HEADER + i * FIELD_DESC;
    let name = '';
    for (let j = 0; j < 11; j++) {
      const c = buf[p + j];
      if (c === 0) break;
      name += String.fromCharCode(c);
    }
    const size = buf[p + 16];
    fields.push({ name: name.trim(), type: String.fromCharCode(buf[p + 11]), size, decimalPlaces: buf[p + 17], offset });
    offset += size;
  }
  return { recordCount, headerLength, recordLength, fields };
}

const dateCache = new Map();
function decodeDate(s) {
  if (s.length !== 8) return null;
  let v = dateCache.get(s);
  if (v === undefined) {
    const d = new Date(parseInt(s.substring(0, 4), 10), parseInt(s.substring(4, 6), 10) - 1, parseInt(s.substring(6, 8), 10));
    v = d.toJSON(); // null for an invalid date, as JSON.stringify gave
    if (dateCache.size < 50000) dateCache.set(s, v);
  }
  return v;
}

const finite = (n) => (Number.isFinite(n) ? n : null); // NaN / Infinity became null in JSON

function decodeField(buf, start, f) {
  if (f.type === '0') {
    return { type: 'Buffer', data: Array.from(buf.subarray(start + f.offset, start + f.offset + f.size)) };
  }
  const s = buf.toString('utf8', start + f.offset, start + f.offset + f.size).trim();
  switch (f.type) {
    case 'C':
      return s;
    case 'N':
    case 'F':
      if (s === '') return null;
      return finite(f.decimalPlaces > 0 ? parseFloat(s) : parseInt(s, 10));
    case 'L':
      if (s === 'Y' || s === 'y' || s === 'T' || s === 't') return true;
      if (s === 'N' || s === 'n' || s === 'F' || s === 'f') return false;
      return null;
    case 'D':
      return decodeDate(s);
    default:
      return s;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RETRY = new Set(['EBUSY', 'EPERM', 'EACCES', 'EAGAIN']);

function remember(file, entry) {
  const old = cache.get(file);
  if (old) { cachedBytes -= old.buf.length; cache.delete(file); }
  if (entry.buf.length > CACHE_LIMIT) return;
  cache.set(file, entry);
  cachedBytes += entry.buf.length;
  for (const [k, v] of cache) {
    if (cachedBytes <= CACHE_LIMIT) break;
    cache.delete(k);
    cachedBytes -= v.buf.length;
  }
}

function fromCache(file, st) {
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    cache.delete(file); cache.set(file, hit); // mark recently used
    return hit;
  }
  return null;
}

function makeEntry(st, buf) {
  if (buf.length < HEADER) throw new Error('DBF file too short');
  return { mtimeMs: st.mtimeMs, size: st.size, buf, schema: parseSchema(buf) };
}

async function load(file) {
  for (let attempt = 1; ; attempt++) {
    try {
      const st = await fs.promises.stat(file);
      const hit = fromCache(file, st);
      if (hit) return hit;
      const entry = makeEntry(st, await fs.promises.readFile(file)); // read-only open
      remember(file, entry);
      return entry;
    } catch (e) {
      if (!RETRY.has(e.code) || attempt >= 5) throw e;
      await sleep(250 * attempt); // FoxPro has the file locked: try again shortly
    }
  }
}

function loadSync(file) {
  const st = fs.statSync(file);
  const hit = fromCache(file, st);
  if (hit) return hit;
  const entry = makeEntry(st, fs.readFileSync(file));
  remember(file, entry);
  return entry;
}

const matcher = (want) => {
  if (typeof want === 'function') return want;
  if (Array.isArray(want)) { const set = new Set(want); return (v) => set.has(v); }
  return (v) => v === want;
};

function decodeRows({ buf, schema }, opts = {}) {
  const { recordCount, headerLength, recordLength, fields } = schema;
  // Never read past the bytes we actually have (FoxPro may be mid-append)
  const count = Math.min(recordCount, Math.floor((buf.length - headerLength) / recordLength));
  const byName = new Map();
  for (const f of fields) byName.set(f.name, f); // last one wins, as in dbf-orm
  const pick = opts.fields ? opts.fields.map((n) => byName.get(n)).filter(Boolean) : fields;
  const tests = opts.where
    ? Object.entries(opts.where).map(([n, want]) => {
        const f = byName.get(n);
        if (!f) throw new Error(`dbfTable: no field ${n}`);
        return [f, matcher(want)];
      })
    : [];
  const out = [];
  for (let i = 0; i < count; i++) {
    const start = headerLength + i * recordLength;
    if (buf[start] === 0x2a) continue; // deleted
    let ok = true;
    for (const [f, test] of tests) {
      if (!test(decodeField(buf, start, f))) { ok = false; break; }
    }
    if (!ok) continue;
    const row = {};
    for (const f of pick) row[f.name] = decodeField(buf, start, f);
    if (!opts.fields) row._deleted = false;
    if (opts.filter && !opts.filter(row)) continue;
    out.push(row);
  }
  return out;
}

/** Rows of a DBF table (see the top of this file). Rejects with ENOENT if the table does not exist. */
async function readDbf(name, opts = {}) {
  return decodeRows(await load(dbfPath(name, opts.folder)), opts);
}

/** Synchronous version, for code that cannot await. */
function readDbfSync(name, opts = {}) {
  return decodeRows(loadSync(dbfPath(name, opts.folder)), opts);
}

/** Field descriptors of a table: [{ name, type, size, decimalPlaces }]. */
async function dbfFields(name, opts = {}) {
  return (await load(dbfPath(name, opts.folder))).schema.fields.map(({ offset, ...f }) => f);
}

/** Like readDbf, but returns `fallback` when the table is missing or unreadable. */
async function readDbfSafe(name, fallback = [], opts = {}) {
  try {
    return await readDbf(name, opts);
  } catch (e) {
    console.warn(`[dbfTable] ${tableName(name)}: ${e.message}`);
    return fallback;
  }
}

/** mtime of the table file (for caches that rebuild when the data changes); 0 if missing. */
async function dbfMtime(name, opts = {}) {
  try {
    return (await fs.promises.stat(dbfPath(name, opts.folder))).mtimeMs;
  } catch {
    return 0;
  }
}

module.exports = { readDbf, readDbfSync, readDbfSafe, dbfFields, dbfMtime, dbfPath, tableName };
