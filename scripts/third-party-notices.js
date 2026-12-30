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

// A package's top-level files are read in two groups, and only text counts:
// a name with no extension or one of these. `license-update.mjs` is a script.
const TEXT_EXTENSION = /^(|\.txt|\.md|\.markdown|\.rst)$/i;

// The license itself, whatever the package calls it (LICENSE, LICENSE-MIT.txt,
// license.md, COPYING, UNLICENSE). Every package needs one of these, or a
// supplied text, and it has to say something.
const LICENSE_FILE = /^(licen[sc]e|copying|unlicense)([._-]|$)/i;

// Notices that come with the license and do not replace it: a NOTICE file, a
// list of third-party code the package contains (Mermaid's THIRD_PARTY_NOTICES
// credits code it took from elsewhere), authors, patents. Copied when present.
const EXTRA_FILE = /notice|third[-_ ]?party|^(copyright|authors|patents)([._-]|$)/i;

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

/**
 * The package folders a build read files from, sorted. That is esbuild's list
 * of inputs, so it includes a package whose code tree shaking then removed: the
 * list errs on the side of naming a package.
 */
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

/** Records which packages one build read, for the script run that follows. */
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

/**
 * The text files at a package's top level that are its license (`licenses`) or
 * a notice that goes with it (`extras`), each list sorted by name.
 */
function licenseFiles(dir) {
  const licenses = [];
  const extras = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !TEXT_EXTENSION.test(path.extname(entry.name))) {
      continue;
    }
    if (LICENSE_FILE.test(entry.name)) {
      licenses.push(entry.name);
    } else if (EXTRA_FILE.test(entry.name)) {
      extras.push(entry.name);
    }
  }
  return { licenses: licenses.sort(), extras: extras.sort() };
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
  return [{ file: 'supplied by MarkCopy', text: readText(file) }].filter(hasText);
}

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n').trim();
}

function hasText(one) {
  return one.text !== '';
}

function readAll(dir, names) {
  return names.map((file) => ({ file, text: readText(path.join(dir, file)) })).filter(hasText);
}

/**
 * Reads each package folder (relative to `root`). Two folders holding the same
 * name and version are one entry. `missing` names the packages with no license
 * text: no license file that says anything, and no text in `suppliedDir`
 * either. A notice file alone does not count, and is kept in either case.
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
    const found = licenseFiles(abs);
    let licenses = readAll(abs, found.licenses);
    if (licenses.length === 0) {
      licenses = suppliedText(suppliedDir, manifest.name);
    }
    if (licenses.length === 0) {
      missing.push(key);
    }
    byKey.set(key, {
      name: manifest.name,
      version: manifest.version,
      license: licenseOf(manifest),
      source: repositoryOf(manifest),
      texts: [...licenses, ...readAll(abs, found.extras)],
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
    "MarkCopy's bundles (dist/ and media/ in the packaged extension) are built from",
    'the packages below. Each entry gives the name, version and declared license of',
    'a package, then the license and notice files that package ships, unchanged.',
    'Where a package ships no license file, a text supplied by MarkCopy stands in',
    'and says where it came from.',
    '',
    'This file is generated when MarkCopy is built, by scripts/third-party-notices.js,',
    'from the list of files the bundler read. A package is listed when the bundler',
    'read any file from it, so a few of these contribute no code to the bundles once',
    'unused code has been removed. NOTICE, beside this file, covers the third-party',
    "code kept in MarkCopy's own source.",
    '',
    `Packages: ${entries.length}`,
    '',
  ];
  for (const entry of entries) {
    out.push(RULE, renderEntry(entry), '');
  }
  return out.join('\n');
}

/** One package's section, as it stands in the file between two rules. */
function renderEntry(entry) {
  const out = [`${entry.name} ${entry.version}`, `License: ${entry.license}`];
  if (entry.source) {
    out.push(`Source: ${entry.source}`);
  }
  for (const { file, text } of entry.texts) {
    out.push('', `[${file}]`, '', text);
  }
  return out.join('\n');
}

/**
 * The entries whose section is not in `text` exactly as it would be written
 * today, as `name@version`. A section is looked for between two rules, so one
 * package's credit turning up in another's section does not stand in for it.
 */
function missingSections(text, entries) {
  const sections = new Set(text.split(`\n${RULE}\n`).map((section) => section.trim()));
  return entries
    .filter((entry) => !sections.has(renderEntry(entry)))
    .map((entry) => `${entry.name}@${entry.version}`);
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
      `These bundled packages have no license text:\n  ${missing.join('\n  ')}\n` +
        'Find the license each one is under and save it as scripts/third-party-licenses/<name>.txt.',
    );
  }
  fs.writeFileSync(path.join(root, OUTPUT), render(entries));
  console.log(`[notices] ${OUTPUT}: ${entries.length} packages`);
}

module.exports = {
  collect,
  licenseFiles,
  missingSections,
  packageDirOf,
  packageDirs,
  recordBundled,
  render,
  renderEntry,
};

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
