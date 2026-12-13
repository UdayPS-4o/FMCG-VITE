// Safe read/modify/write for the db/*.json files.
//
// Why: two overlapping requests (e.g. a double-clicked "Approve") used to
// interleave fs.writeFile calls on the same file. One opened (truncated) the
// file while the other was mid-write, producing invalid JSON such as "[]  {...".
// - withFileLock: runs read-modify-write sections for the same key one at a time
//   (single-process server, so an in-memory promise chain is enough).
// - writeJsonAtomic: writes to a temp file and renames it into place, so a reader
//   never sees a truncated/half-written file.

const fs = require('fs').promises;
const path = require('path');

const locks = new Map();

function withFileLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  locks.set(key, tail);
  tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key);
  });
  return run;
}

async function writeJsonAtomic(filePath, data) {
  const tmp = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  // On Windows the rename can briefly fail with EPERM/EBUSY if another
  // process has the target open for reading; retry a few times.
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmp, filePath);
      return;
    } catch (err) {
      if (attempt >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) {
        await fs.unlink(tmp).catch(() => {});
        throw err;
      }
      await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
    }
  }
}

/** Read a JSON array; missing file → []. Invalid JSON throws (never silently treated as empty). */
async function readJsonArray(filePath) {
  let raw;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  if (!raw.trim()) return [];
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Corrupt JSON in ${filePath}: ${err.message}`);
  }
}

// One lock for all db files so approve paths that touch both the pending and
// approved file can't interleave with each other.
const DB_LOCK = 'db-json';

module.exports = { withFileLock, writeJsonAtomic, readJsonArray, DB_LOCK };
