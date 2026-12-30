// Writes THIRD-PARTY-NOTICES.txt: the license texts of the packages the bundles
// contain, so that the packaged extension carries the copyright and permission
// notices those licenses ask to accompany copies.
//
// The list is not kept by hand. Each build (esbuild.js, esbuild.web.js) asks
// esbuild for its metafile and records, with recordBundled(), which package
// folders its bundles took files from. Run as a script after both builds, this
// reads those lists and copies each package's own license files into one text
// file at the repository root, which .vscodeignore leaves in the VSIX.
//
// What it cannot see: code that a package's authors bundled into their own
// published files from somewhere else. Such code appears here only as far as
// that package's license files mention it.
const fs = require('fs');
const path = require('path');

const OUTPUT = 'THIRD-PARTY-NOTICES.txt';
const LIST_DIR = path.join('out', 'third-party');

// The license files a package ships at its top level, whatever it calls them.
const LICENSE_FILE = /^(licen[sc]e|copying|notice|unlicense)([._-].*)?$/i;

// A few packages publish no license file. For each, a text kept in this folder
// as <package name>.txt stands in (a scoped name's slash becomes two
// underscores), and says where it came from. A bundled package with neither
// fails the build, so that a new one gets looked at.
const SUPPLIED_DIR = path.join(__dirname, 'third-party-licenses');

/** The package folder an input path belongs to, or null for MarkCopy's own files. */
function packageDirOf(input) {
  const parts = input.replace(/\\/g, '/').split('/');
  const at = parts.lastIndexOf('node_modules');
  if (at < 0 || at + 1 >= parts.length) {
    return null;
  }
  const scoped = parts[at + 1].startsWith('@');
  const end = at + (scoped ? 3 : 2);
  if (end > parts.length) {
    return null;
  }
  return parts.slice(0, end).join('/');
}

/** The package folders a metafile's bundles took files from, sorted. */
function packageDirs(metafile) {
  const dirs = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    // A plugin's namespace comes first ("ns:path"); a drive letter is not one.
    const file = input.replace(/^[a-z][a-z0-9-]+:(?!\/\/)/i, '');
    const dir = packageDirOf(file);
    if (dir) {
      dirs.add(dir);
    }
  }
  return [...dirs].sort();
}

/** Records which packages one build bundled, for the script run that follows. */
function recordBundled(name, metafiles) {
  const dirs = new Set();
  for (const metafile of metafiles) {
    for (const dir of packageDirs(metafile)) {
      dirs.add(dir);
    }
  }
  fs.mkdirSync(LIST_DIR, { recursive: true });
  fs.writeFileSync(path.join(LIST_DIR, `${name}.json`), JSON.stringify([...dirs].sort(), null, 2));
}

function licenseFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

function repositoryOf(manifest) {
  const repository = manifest.repository;
  const url = typeof repository === 'string' ? repository : repository && repository.url;
  return manifest.homepage || url || '';
}

function licenseOf(manifest) {
  const license = manifest.license;
  if (typeof license === 'string') {
    return license;
  }
  if (license && license.type) {
    return license.type;
  }
  if (Array.isArray(manifest.licenses)) {
    return manifest.licenses.map((one) => one.type).join(' OR ');
  }
  return 'not declared';
}

function suppliedText(suppliedDir, name) {
  const file = path.join(suppliedDir, `${name.replace('/', '__')}.txt`);
  if (!fs.existsSync(file)) {
    return [];
  }
  return [{ file: 'supplied by MarkCopy', text: readText(file) }];
}

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n').trim();
}

/**
 * Reads each package folder (relative to `root`). Two folders holding the same
 * name and version are one entry. `missing` names the packages that have no
 * license file and no text in `suppliedDir` either.
 */
function collect(root, dirs, suppliedDir = SUPPLIED_DIR) {
  const byKey = new Map();
  const missing = [];
  for (const dir of dirs) {
    const abs = path.join(root, dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(abs, 'package.json'), 'utf8'));
    const key = `${manifest.name}@${manifest.version}`;
    if (byKey.has(key)) {
      continue;
    }
    let texts = licenseFiles(abs).map((file) => ({ file, text: readText(path.join(abs, file)) }));
    if (texts.length === 0) {
      texts = suppliedText(suppliedDir, manifest.name);
    }
    if (texts.length === 0) {
      missing.push(key);
    }
    byKey.set(key, {
      name: manifest.name,
      version: manifest.version,
      license: licenseOf(manifest),
      source: repositoryOf(manifest),
      texts,
    });
  }
  const entries = [...byKey.values()].sort(
    (a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en'),
  );
  return { entries, missing };
}

const RULE = '-'.repeat(78);

function render(entries) {
  const out = [
    'MarkCopy third-party notices',
    '============================',
    '',
    "MarkCopy's bundles (dist/ and media/ in the packaged extension) contain code",
    'from the packages below. Each entry gives the name, version and declared license',
    'of a package, then the license files that package ships, unchanged. Where a',
    'package ships none, a text supplied by MarkCopy stands in and says where it',
    'came from.',
    '',
    'This file is generated when MarkCopy is built, by scripts/third-party-notices.js,',
    'from the list of files the bundler reports it put in the bundles. NOTICE, beside',
    "this file, covers the third-party code kept in MarkCopy's own source.",
    '',
    `Packages: ${entries.length}`,
    '',
  ];
  for (const entry of entries) {
    out.push(RULE, `${entry.name} ${entry.version}`, `License: ${entry.license}`);
    if (entry.source) {
      out.push(`Source: ${entry.source}`);
    }
    for (const { file, text } of entry.texts) {
      out.push('', `[${file}]`, '', text);
    }
    out.push('');
  }
  return out.join('\n');
}

function main() {
  const root = path.join(__dirname, '..');
  const dirs = new Set();
  for (const name of ['host', 'web']) {
    const list = path.join(root, LIST_DIR, `${name}.json`);
    if (!fs.existsSync(list)) {
      throw new Error(`${list} is missing: run the ${name} build first (npm run compile).`);
    }
    for (const dir of JSON.parse(fs.readFileSync(list, 'utf8'))) {
      dirs.add(dir);
    }
  }
  const { entries, missing } = collect(root, [...dirs].sort());
  if (missing.length > 0) {
    throw new Error(
      `These bundled packages have no license file:\n  ${missing.join('\n  ')}\n` +
        'Find the license each one is under and save it as scripts/third-party-licenses/<name>.txt.',
    );
  }
  fs.writeFileSync(path.join(root, OUTPUT), render(entries));
  console.log(`[notices] ${OUTPUT}: ${entries.length} packages`);
}

module.exports = { collect, licenseFiles, packageDirOf, packageDirs, recordBundled, render };

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
