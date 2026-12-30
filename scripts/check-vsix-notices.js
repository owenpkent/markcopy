// Checks that a packaged extension carries the third-party notices.
//
//   node scripts/check-vsix-notices.js <file.vsix>
//
// The notices file is written by the build (scripts/third-party-notices.js) and
// has to survive .vscodeignore to reach users. This reads it back out of the
// .vsix and requires that it is there beside LICENSE and NOTICE, that it is the
// file the build just wrote, and that it holds the copyright line of one
// bundled package whose own banner in the bundle names no author (markdown-it).
const fs = require('fs');
const path = require('path');
const { unzipSync, strFromU8 } = require('fflate');

const NOTICES = 'extension/THIRD-PARTY-NOTICES.txt';
const BESIDE = ['extension/LICENSE.txt', 'extension/NOTICE'];
const EXPECTED = ['Vitaly Puzrin', 'Alex Kocharin'];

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
const built = fs.readFileSync(path.join(__dirname, '..', 'THIRD-PARTY-NOTICES.txt'), 'utf8');
if (packaged !== built) {
  fail(`${NOTICES} differs from the THIRD-PARTY-NOTICES.txt this build wrote`);
}
for (const name of EXPECTED) {
  if (!packaged.includes(name)) {
    fail(`${NOTICES} does not mention ${name}`);
  }
}
const count = /^Packages: (\d+)$/m.exec(packaged);
console.log(`[check-vsix-notices] ${args[0]}: notices for ${count ? count[1] : '?'} packages`);
