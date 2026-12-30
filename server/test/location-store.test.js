// Location storage: late, repeated and bad points. Writes only to a temp folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.LOCATIONS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'loc-test-'));
const store = require('../routes/locationStore');

const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString();
const pt = (latitude, timestamp) => ({ latitude, longitude: 79.54, accuracy: 5, timestamp });
const current = (id) => store.getCurrentLocations().find((l) => l.userId === id);

test.after(() => fs.rmSync(process.env.LOCATIONS_DIR, { recursive: true, force: true }));

test('points sent late are filed under the time of the fix, in order', async () => {
  const day = 24 * 60;
  const [a, b] = [at(day + 2), at(day)];
  await store.recordLocations(1, 'A', [pt(22.2, b), pt(22.1, a)], 'background-app');
  const days = new Set([a, b].map((t) => store.istDate(new Date(t))));
  const route = (await Promise.all([...days].map((d) => store.getRoute(1, d)))).flat();
  assert.deepEqual(route.map((p) => p.latitude), [22.1, 22.2]);
});

test('a late point does not replace a newer position', async () => {
  await store.recordLocations(2, 'B', [pt(22.5, at(1))], 'background-app');
  await store.recordLocations(2, 'B', [pt(22.4, at(60))], 'foreground');
  assert.equal(current(2).currentLocation.latitude, 22.5);
  assert.equal(current(2).source, 'background-app');
});

test('a batch sent twice shows once', async () => {
  const p = pt(22.6, at(0));
  await store.recordLocations(3, 'C', [p], 'background');
  await store.recordLocations(3, 'C', [p], 'background');
  assert.equal((await store.getRoute(3, store.istDate(new Date(p.timestamp)))).length, 1);
});

test('an empty batch refreshes contact and keeps the position', async () => {
  await store.recordLocations(4, 'D', [pt(22.7, at(5))], 'background');
  const before = current(4).lastUpdated;
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await store.recordLocations(4, 'D', [], 'background'), 0);
  assert.equal(current(4).currentLocation.latitude, 22.7);
  assert.ok(current(4).lastUpdated > before);
});

test('unusable points are dropped and a fast phone clock is capped', async () => {
  const stored = await store.recordLocations(5, 'E', [
    null, pt(NaN, at(1)), pt(200, at(1)), pt(22, at(60 * 24 * 30)), pt(22.8, at(-120)),
  ], 'background');
  assert.equal(stored, 1);
  assert.ok(new Date(current(5).currentLocation.timestamp).getTime() <= Date.now());
});

test('old-format lines use the GPS time, not the arrival time', async () => {
  const day = '2026-12-28';
  fs.writeFileSync(path.join(process.env.LOCATIONS_DIR, 'history', `${day}.jsonl`),
    ['2026-12-28T06:00:05.000Z', '2026-12-28T16:00:00.000Z'].map((timestamp) => JSON.stringify({
      userId: 6, latitude: 22, longitude: 79, deviceTime: '2026-12-28T06:00:00.000Z', timestamp,
    })).join('\n'));
  const route = await store.getRoute(6, day);
  assert.deepEqual(route.map((p) => p.timestamp), ['2026-12-28T06:00:00.000Z']);
});
