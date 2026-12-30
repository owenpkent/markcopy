// Checks that a packaged extension carries the third-party notices.
//
//   node scripts/check-vsix-notices.js <file.vsix>
//
// The notices file is written by the build (scripts/third-party-notices.js) and
// has to survive .vscodeignore to reach users. This reads it back out of the
// .vsix and requires that it is there beside LICENSE and NOTICE, and that it is
// the file the build just wrote.
//
// It then looks for particular packages, by a route that does not go through the
// bundler's list: every runtime dependency in package.json is bundled (the VSIX
// carries no node_modules), and so is Mermaid. Each of those must have its own
// section, holding its installed license and notice files word for word. A
// credit that only turns up in another package's section does not count: two
// other packages name markdown-it's authors.
const fs = require('fs');
const path = require('path');
const { unzipSync, strFromU8 } = require('fflate');
const { collect, missingSections } = require('./third-party-notices');

const root = path.join(__dirname, '..');
const NOTICES = 'extension/THIRD-PARTY-NOTICES.txt';
const BESIDE = ['extension/LICENSE.txt', 'extension/NOTICE'];
// Bundled, though a development dependency in package.json.
const ALSO_BUNDLED = ['mermaid'];

function fail(message) {
  console.error(`[check-vsix-notices] ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length !== 1) {
  fail(`expected exactly one .vsix, got ${args.length}`);
}
const wanted = new Set([NOTICES, ...BESIDE]);
const files = unzipSync(fs.readFileSync(args[0]), { filter: (file) => wanted.has(file.name) });
for (const name of wanted) {
  if (!files[name]) {
    fail(`${name} is not in ${args[0]}`);
  }
}
const packaged = strFromU8(files[NOTICES]);
const built = fs.readFileSync(path.join(root, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
if (packaged !== built) {
  fail(`${NOTICES} differs from the THIRD-PARTY-NOTICES.txt this build wrote`);
}

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const names = [...Object.keys(manifest.dependencies), ...ALSO_BUNDLED];
const { entries, missing } = collect(
  root,
  names.map((name) => `node_modules/${name}`),
);
if (missing.length > 0) {
  fail(`no license text for ${missing.join(', ')}`);
}
const absent = missingSections(packaged, entries);
if (absent.length > 0) {
  fail(`${NOTICES} has no section, or a changed one, for ${absent.join(', ')}`);
}

const count = /^Packages: (\d+)$/m.exec(packaged);
console.log(
  `[check-vsix-notices] ${args[0]}: notices for ${count ? count[1] : '?'} packages, ` +
    `${entries.length} of them checked against the installed license files`,
);
