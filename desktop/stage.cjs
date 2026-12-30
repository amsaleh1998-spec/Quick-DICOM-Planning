// Copy the built web app (../dist, from `npm run build` in the main folder) into ./app, which the
// program serves and the installer packs.
const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname, '..', 'dist');
const dst = path.join(__dirname, 'app');
if (!fs.existsSync(path.join(src, 'index.html')) || !fs.existsSync(path.join(src, 'build.json'))) {
  console.error('No built app in ../dist: run `npm run build` in the main folder first.');
  process.exit(1);
}
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
// what the web version needs only in a browser: the installers of the browser helpers stay (linked
// from the app), the service worker is not used here
const build = JSON.parse(fs.readFileSync(path.join(dst, 'build.json'), 'utf8'));
console.log(`Staged version ${build.app} (${build.version}, built ${build.built}) into app/`);
