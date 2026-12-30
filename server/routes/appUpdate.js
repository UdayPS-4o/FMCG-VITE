// Latest Android app for staff phones. The app asks for /latest when it opens.
// A release is made with: node scripts/publish-apk.js "What is new"
// It is read on every request, so publishing needs no server restart.
const express = require('express');
const fs = require('fs').promises;
const path = require('path');

const router = express.Router();
const releaseDir = () => process.env.APP_RELEASE_DIR || path.join(__dirname, '..', 'app-release');

const readRelease = async () => {
  try {
    return JSON.parse(await fs.readFile(path.join(releaseDir(), 'release.json'), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null; // nothing published yet
    throw e;
  }
};

router.get('/latest', async (req, res) => {
  try {
    const release = await readRelease();
    res.set('Cache-Control', 'no-store');
    if (!release) return res.json({ release: null });
    const { versionCode, versionName, sha256, size, notes, required } = release;
    res.json({
      release: { versionCode, versionName, sha256, size, notes, required, path: `/api/app-update/apk?v=${versionCode}` },
    });
  } catch (e) {
    console.error('App update check failed:', e);
    res.status(500).json({ message: 'Could not read the app release' });
  }
});

router.get('/apk', async (req, res) => {
  try {
    const release = await readRelease();
    if (!release) return res.status(404).json({ message: 'No app published' });
    res.type('application/vnd.android.package-archive');
    res.download(path.join(releaseDir(), path.basename(release.file)), `Ekta-Enterprises-${release.versionName}.apk`, (e) => {
      if (e && !res.headersSent) res.status(404).json({ message: 'App file missing' });
    });
  } catch (e) {
    console.error('App download failed:', e);
    if (!res.headersSent) res.status(500).json({ message: 'Could not send the app' });
  }
});

module.exports = router;
