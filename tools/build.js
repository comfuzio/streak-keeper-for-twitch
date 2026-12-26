// Builds the store packages from the source in this folder:
//   dist/streak-keeper-for-twitch-<version>.zip          Chrome Web Store (and Opera, Edge)
//   dist/streak-keeper-for-twitch-firefox-<version>.zip  Firefox Add-ons (AMO)
//   dist/firefox/                                        unpacked Firefox build (about:debugging › Load Temporary Add-on)
// Run: node tools/build.js
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const FILES = ['manifest.json', 'background.js', 'content.js', 'popup.html', 'popup.js', 'popup.css', 'LICENSE.txt', 'icons'];
const TAR = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar'; // bsdtar: -a makes a zip from the extension

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const v = manifest.version;
fs.mkdirSync(DIST, { recursive: true });

function zip(dir, out, files) {
  if (fs.existsSync(out)) fs.rmSync(out);
  execFileSync(TAR, ['-a', '-cf', out, '-C', dir, ...files], { stdio: 'inherit' });
  console.log('wrote', path.relative(ROOT, out));
}

// Chrome: the source folder as it is.
zip(ROOT, path.join(DIST, `streak-keeper-for-twitch-${v}.zip`), FILES);

// Firefox: same code, its own manifest.
const FF = path.join(DIST, 'firefox');
fs.rmSync(FF, { recursive: true, force: true });
fs.mkdirSync(FF, { recursive: true });
for (const f of FILES) if (f !== 'manifest.json') fs.cpSync(path.join(ROOT, f), path.join(FF, f), { recursive: true });

const ffManifest = { ...manifest };
delete ffManifest.minimum_chrome_version;
ffManifest.permissions = manifest.permissions.filter((p) => p !== 'power'); // Firefox has no power API
ffManifest.background = { scripts: ['background.js'] }; // Firefox runs MV3 backgrounds as event pages, not service workers
ffManifest.browser_specific_settings = {
  gecko: {
    id: 'streak-keeper@e-arena.gr', // permanent: never change it after the first upload
    strict_min_version: '140.0',
    data_collection_permissions: { required: ['none'] }
  }
};
fs.writeFileSync(path.join(FF, 'manifest.json'), JSON.stringify(ffManifest, null, 2) + '\n');

// The background uses promise-style calls (chrome.storage.local.get(...).then): in Firefox that is the `browser` object.
const bg = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
fs.writeFileSync(
  path.join(FF, 'background.js'),
  `// Firefox build: the promise-based browser.* API, used under the name chrome.\n(function (chrome) {\n${bg}\n})(globalThis.browser || globalThis.chrome);\n`
);

zip(FF, path.join(DIST, `streak-keeper-for-twitch-firefox-${v}.zip`), FILES);
