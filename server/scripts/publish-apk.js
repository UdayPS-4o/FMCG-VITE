// Offers the APK that was just built to every staff phone.
//   node scripts/publish-apk.js "What is new"              staff can choose Later
//   node scripts/publish-apk.js "What is new" --required   staff must update to go on
// Raise versionCode in android/app/build.gradle before building, or phones won't see it.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const buildDir = process.env.APK_BUILD_DIR || path.join(__dirname, '..', '..', 'android/app/build/outputs/apk/debug');
const releaseDir = process.env.APP_RELEASE_DIR || path.join(__dirname, '..', 'app-release');
const releaseFile = path.join(releaseDir, 'release.json');

const args = process.argv.slice(2);
const required = args.includes('--required');
const notes = args.find((a) => !a.startsWith('--')) || '';

const { versionCode, versionName, outputFile } =
  JSON.parse(fs.readFileSync(path.join(buildDir, 'output-metadata.json'), 'utf8')).elements[0];
const current = fs.existsSync(releaseFile) ? JSON.parse(fs.readFileSync(releaseFile, 'utf8')) : null;
if (current && versionCode <= current.versionCode) {
  console.error(`Not published: this build is version ${versionCode}, but ${current.versionCode} is already out.`);
  console.error('Raise versionCode in android/app/build.gradle and build again.');
  process.exit(1);
}

const apk = fs.readFileSync(path.join(buildDir, outputFile));
const file = `ekta-${versionCode}.apk`;
fs.mkdirSync(releaseDir, { recursive: true });
fs.writeFileSync(path.join(releaseDir, file), apk);
const release = {
  versionCode, versionName, file, notes, required,
  size: apk.length,
  sha256: crypto.createHash('sha256').update(apk).digest('hex'),
  publishedAt: new Date().toISOString(),
};
// Written last and in one step, so phones never see a half-copied release
fs.writeFileSync(`${releaseFile}.tmp`, JSON.stringify(release, null, 2));
fs.renameSync(`${releaseFile}.tmp`, releaseFile);
console.log(`Published ${versionName} (${versionCode})${required ? ', required' : ''}. Phones will be asked when the app is opened.`);
