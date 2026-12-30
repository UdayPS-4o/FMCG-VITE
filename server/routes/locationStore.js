// Live location storage.
//
// current.json  – last known position per user (kept in memory, written atomically)
// history/YYYY-MM-DD.jsonl – one line per point, per IST day (append-only)
//
// The old implementation re-read and re-wrote whole JSON files on every update.
// Two phones posting at the same moment made one request read a half-written
// file, fall back to [] and overwrite everything — wiping other users' live
// positions and the whole history. Everything here goes through a single
// in-process queue, and a read failure never results in an overwrite.
//
// Phones keep points while they have no signal and send them later, so a point
// is filed under the time the GPS fix was taken, not the time it reached us.

const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');

const LOCATIONS_DIR = process.env.LOCATIONS_DIR || path.join(__dirname, '..', 'db', 'locations');
const CURRENT_FILE = path.join(LOCATIONS_DIR, 'current.json');
const HISTORY_DIR = path.join(LOCATIONS_DIR, 'history');
const LEGACY_HISTORY_FILE = path.join(LOCATIONS_DIR, 'history.json');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const istDate = (d = new Date()) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().split('T')[0];

let current = null; // Map<string userId, record>
let queue = Promise.resolve();

// Run fn after every previously queued fn; errors don't break the chain.
const enqueue = (fn) => {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
};

const loadCurrent = () => {
  if (current) return current;
  current = new Map();
  try {
    const list = JSON.parse(fsSync.readFileSync(CURRENT_FILE, 'utf8'));
    for (const rec of list) current.set(String(rec.userId), rec);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('locationStore: could not read current.json, starting empty in memory:', e.message);
  }
  return current;
};

const writeAtomic = async (file, data) => {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
};

const MAX_POINT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// 'background-app' = the Android app's own tracker, which keeps running after the app is closed
const isBackgroundSource = (source) => ['background', 'background-app', 'service-worker'].includes(source);

const isCoord = (v, max) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max;
const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Clean one incoming point, or null if it is unusable. */
const normalisePoint = (p, nowMs) => {
  if (!p || !isCoord(p.latitude, 90) || !isCoord(p.longitude, 180)) return null;
  let fixMs = p.timestamp == null ? nowMs : new Date(p.timestamp).getTime();
  if (Number.isNaN(fixMs) || fixMs > nowMs) fixMs = nowMs; // phone clock running ahead
  if (nowMs - fixMs > MAX_POINT_AGE_MS) return null;
  return {
    latitude: p.latitude,
    longitude: p.longitude,
    accuracy: numOrNull(p.accuracy),
    timestamp: new Date(fixMs).toISOString(),
  };
};

/**
 * Record one or more positions for a user, in any order and possibly hours late.
 * An empty list just notes that the phone is still in contact.
 * Returns the number of points stored.
 * source: 'foreground' | 'background' | 'background-app' | 'service-worker' | 'checkin'
 */
const recordLocations = (userId, userName, rawPoints, source = 'foreground') =>
  enqueue(async () => {
    const map = loadCurrent();
    const now = new Date();
    const nowIso = now.toISOString();
    const key = String(userId);
    const previous = map.get(key);

    const points = rawPoints
      .map((p) => normalisePoint(p, now.getTime()))
      .filter(Boolean)
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    if (!points.length && !previous) return 0;

    // History first: if this fails the phone keeps the points and sends them again.
    const byDay = new Map();
    for (const p of points) {
      const day = istDate(new Date(p.timestamp));
      const line = JSON.stringify({ userId, userName, ...p, receivedAt: nowIso, source });
      byDay.set(day, (byDay.get(day) || '') + line + '\n');
    }
    await fs.mkdir(HISTORY_DIR, { recursive: true });
    for (const [day, lines] of byDay) {
      await fs.appendFile(path.join(HISTORY_DIR, `${day}.jsonl`), lines);
    }

    // A late point must not replace a newer position.
    const newest = points[points.length - 1];
    const previousFix = previous?.currentLocation?.timestamp;
    const previousMs = previousFix == null ? NaN : new Date(previousFix).getTime();
    const isNewer = newest && !(previousMs > new Date(newest.timestamp).getTime());

    map.set(key, {
      userId,
      userName,
      currentLocation: isNewer ? newest : previous.currentLocation,
      lastUpdated: nowIso,
      source: isNewer ? source : previous.source,
      isBackgroundTracking: isNewer ? isBackgroundSource(source) : previous.isBackgroundTracking,
    });
    await writeAtomic(CURRENT_FILE, JSON.stringify([...map.values()], null, 2));
    return points.length;
  });

const recordLocation = (userId, userName, location, source) =>
  recordLocations(userId, userName, [location], source);

const getCurrentLocations = () => [...loadCurrent().values()];

/** All points for one user on one IST date (YYYY-MM-DD), oldest first. */
const getRoute = async (userId, date) => {
  const uid = String(userId);
  const points = [];
  const seen = new Set();

  const push = (p) => {
    if (String(p.userId) !== uid) return;
    if (typeof p.latitude !== 'number' || typeof p.longitude !== 'number') return;
    // Older lines carry the arrival time in timestamp and the GPS time in deviceTime
    const deviceMs = p.deviceTime ? new Date(p.deviceTime).getTime() : NaN;
    const timestamp = deviceMs < new Date(p.timestamp).getTime() ? new Date(deviceMs).toISOString() : p.timestamp;
    if (istDate(new Date(timestamp)) !== date) return;
    // The same fix can arrive more than once (retries, several senders)
    const key = `${timestamp}|${p.latitude}|${p.longitude}`;
    if (seen.has(key)) return;
    seen.add(key);
    points.push({ ...p, timestamp });
  };

  try {
    const text = await fs.readFile(path.join(HISTORY_DIR, `${date}.jsonl`), 'utf8');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { push(JSON.parse(line)); } catch { /* skip a torn line */ }
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }

  // Points written by the old code before this change (same day only)
  try {
    const legacy = JSON.parse(await fs.readFile(LEGACY_HISTORY_FILE, 'utf8'));
    for (const h of legacy) {
      if (!h.location || istDate(new Date(h.timestamp)) !== date) continue;
      push({
        userId: h.userId,
        userName: h.userName,
        latitude: h.location.latitude,
        longitude: h.location.longitude,
        accuracy: h.location.accuracy ?? null,
        timestamp: h.timestamp,
        source: h.source,
      });
    }
  } catch { /* legacy file missing or unreadable – ignore */ }

  points.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return points;
};

module.exports = { recordLocation, recordLocations, getCurrentLocations, getRoute, istDate };
