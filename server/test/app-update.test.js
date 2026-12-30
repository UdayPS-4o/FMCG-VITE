// App update: publishing and downloading. Uses temp folders and a fake APK.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const express = require('express');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-test-'));
process.env.APP_RELEASE_DIR = path.join(root, 'release');
process.env.APK_BUILD_DIR = path.join(root, 'build');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const build = (versionCode, content) => {
  fs.mkdirSync(process.env.APK_BUILD_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.APK_BUILD_DIR, 'app.apk'), content);
  fs.writeFileSync(path.join(process.env.APK_BUILD_DIR, 'output-metadata.json'),
    JSON.stringify({ elements: [{ versionCode, versionName: `1.${versionCode}`, outputFile: 'app.apk' }] }));
};
const publish = (...args) =>
  spawnSync(process.execPath, [path.join(__dirname, '../scripts/publish-apk.js'), ...args], { env: process.env }).status;

test('publish, check and download', async (t) => {
  const server = express().use(require('../routes/middleware')).use('/api/app-update', require('../routes/appUpdate')).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const latest = async () => (await (await fetch(`${base}/api/app-update/latest`)).json()).release;

  assert.equal(await latest(), null);
  assert.equal((await fetch(`${base}/api/app-update/apk`)).status, 404);

  build(3, 'apk three');
  assert.equal(publish('Better tracking'), 0);
  const release = await latest();
  assert.equal(release.versionCode, 3);
  assert.equal(release.notes, 'Better tracking');
  assert.equal(release.required, false);

  const res = await fetch(base + release.path);
  assert.equal(res.headers.get('content-type'), 'application/vnd.android.package-archive');
  const body = Buffer.from(await res.arrayBuffer());
  assert.equal(body.length, release.size);
  assert.equal(crypto.createHash('sha256').update(body).digest('hex'), release.sha256);

  build(3, 'same number again');
  assert.equal(publish(), 1);
  build(4, 'apk four');
  assert.equal(publish('--required'), 0);
  assert.equal((await latest()).required, true);
});
