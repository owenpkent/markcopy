// scripts/third-party-notices.js writes the license texts of the bundled packages
// into THIRD-PARTY-NOTICES.txt. The packaged extension is checked separately
// (scripts/check-vsix-notices.js, in CI); these cover how the list is derived,
// which files count as a license, what happens to a package without one, and the
// section check the VSIX checker relies on.
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

interface Entry {
  name: string;
  version: string;
  license: string;
  source: string;
  texts: { file: string; text: string }[];
}

const notices = createRequire(__filename)('../scripts/third-party-notices') as {
  packageDirOf(input: string): string | null;
  packageDirs(metafile: { inputs: Record<string, unknown> }): string[];
  licenseFiles(dir: string): { licenses: string[]; extras: string[] };
  missingSections(text: string, entries: Entry[]): string[];
  collect(
    root: string,
    dirs: string[],
    suppliedDir?: string,
  ): { entries: Entry[]; missing: string[] };
  render(entries: Entry[]): string;
};

const temps: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mc-notices-'));
  temps.push(dir);
  return dir;
}

function addPackage(root: string, dir: string, manifest: object, files: Record<string, string>) {
  mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, dir, 'package.json'), JSON.stringify(manifest));
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(root, dir, name), text);
  }
}

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('packageDirOf', () => {
  it('finds the package a bundled file belongs to', () => {
    expect(notices.packageDirOf('node_modules/markdown-it/lib/index.mjs')).toBe(
      'node_modules/markdown-it',
    );
    expect(notices.packageDirOf('node_modules/@mermaid-js/parser/dist/x.mjs')).toBe(
      'node_modules/@mermaid-js/parser',
    );
  });

  it('uses the innermost package of a nested install', () => {
    expect(notices.packageDirOf('node_modules/d3-sankey/node_modules/d3-array/src/a.js')).toBe(
      'node_modules/d3-sankey/node_modules/d3-array',
    );
  });

  it("returns null for MarkCopy's own files", () => {
    expect(notices.packageDirOf('src/webview/main.ts')).toBeNull();
    expect(notices.packageDirOf('node_modules')).toBeNull();
    expect(notices.packageDirOf('node_modules/@scope')).toBeNull();
  });
});

describe('packageDirs', () => {
  it('lists each package once, sorted, whatever the plugin namespace', () => {
    const dirs = notices.packageDirs({
      inputs: {
        'src/extension.ts': {},
        'node_modules/yaml/dist/index.js': {},
        'node_modules/yaml/dist/parse.js': {},
        'text:node_modules/fflate/esm/browser.js': {},
      },
    });
    expect(dirs).toEqual(['node_modules/fflate', 'node_modules/yaml']);
  });
});

describe('collect', () => {
  it('takes every license file a package ships, under any usual name', () => {
    const root = tempRoot();
    addPackage(
      root,
      'node_modules/one',
      { name: 'one', version: '1.2.3', license: 'MIT', homepage: 'https://example.test/one' },
      { 'LICENSE.md': 'Copyright (c) One\r\n', NOTICE: 'One notice', 'README.md': 'not a license' },
    );
    const { entries, missing } = notices.collect(root, ['node_modules/one'], join(root, 'none'));
    expect(missing).toEqual([]);
    expect(entries).toHaveLength(1);
    expect(entries[0].texts).toEqual([
      { file: 'LICENSE.md', text: 'Copyright (c) One' },
      { file: 'NOTICE', text: 'One notice' },
    ]);
    const text = notices.render(entries);
    expect(text).toContain('one 1.2.3\nLicense: MIT\nSource: https://example.test/one');
    expect(text).toContain('[LICENSE.md]\n\nCopyright (c) One');
    expect(text).not.toContain('not a license');
  });

  it('reports a package with no license file and no supplied text', () => {
    const root = tempRoot();
    addPackage(root, 'node_modules/bare', { name: 'bare', version: '0.1.0', license: 'ISC' }, {});
    const { missing } = notices.collect(root, ['node_modules/bare'], join(root, 'none'));
    expect(missing).toEqual(['bare@0.1.0']);
  });

  // Each of these once passed as "has a license" because a file name matched.
  it('does not take a blank license file for a license', () => {
    const root = tempRoot();
    addPackage(
      root,
      'node_modules/blank',
      { name: 'blank', version: '1.0.0' },
      { LICENSE: ' \n\t\n' },
    );
    const { entries, missing } = notices.collect(root, ['node_modules/blank'], join(root, 'none'));
    expect(missing).toEqual(['blank@1.0.0']);
    expect(entries[0].texts).toEqual([]);
  });

  it('does not take a blank supplied text for a license', () => {
    const root = tempRoot();
    addPackage(root, 'node_modules/bare', { name: 'bare', version: '0.1.0' }, {});
    const supplied = join(root, 'supplied');
    mkdirSync(supplied);
    writeFileSync(join(supplied, 'bare.txt'), '\n\n');
    const { missing } = notices.collect(root, ['node_modules/bare'], supplied);
    expect(missing).toEqual(['bare@0.1.0']);
  });

  it('does not take a notice file for a license, and keeps it', () => {
    const root = tempRoot();
    addPackage(
      root,
      'node_modules/credit',
      { name: 'credit', version: '1.0.0' },
      { NOTICE: 'Thanks to A.' },
    );
    const none = notices.collect(root, ['node_modules/credit'], join(root, 'none'));
    expect(none.missing).toEqual(['credit@1.0.0']);
    const supplied = join(root, 'supplied');
    mkdirSync(supplied);
    writeFileSync(join(supplied, 'credit.txt'), 'The license.');
    const { entries, missing } = notices.collect(root, ['node_modules/credit'], supplied);
    expect(missing).toEqual([]);
    expect(entries[0].texts).toEqual([
      { file: 'supplied by MarkCopy', text: 'The license.' },
      { file: 'NOTICE', text: 'Thanks to A.' },
    ]);
  });

  it('does not take a script with license in its name for a license', () => {
    const root = tempRoot();
    addPackage(
      root,
      'node_modules/tool',
      { name: 'tool', version: '1.0.0' },
      { 'license-update.mjs': 'console.log(1)', 'LICENSE.json': '{}' },
    );
    expect(notices.licenseFiles(join(root, 'node_modules/tool'))).toEqual({
      licenses: [],
      extras: [],
    });
    const { missing } = notices.collect(root, ['node_modules/tool'], join(root, 'none'));
    expect(missing).toEqual(['tool@1.0.0']);
  });

  it('copies the notices that come with a license, after it', () => {
    const root = tempRoot();
    addPackage(
      root,
      'node_modules/big',
      { name: 'big', version: '3.0.0', license: 'MIT' },
      { LICENSE: 'MIT, Big', THIRD_PARTY_NOTICES: 'Parts from Small, (c) S.', 'NOTICE.md': 'N' },
    );
    const { entries } = notices.collect(root, ['node_modules/big'], join(root, 'none'));
    expect(entries[0].texts.map((one) => one.file)).toEqual([
      'LICENSE',
      'NOTICE.md',
      'THIRD_PARTY_NOTICES',
    ]);
  });

  it('uses a supplied text for a package that ships no license file', () => {
    const root = tempRoot();
    addPackage(root, 'node_modules/@s/bare', { name: '@s/bare', version: '2.0.0' }, {});
    const supplied = join(root, 'supplied');
    mkdirSync(supplied);
    writeFileSync(join(supplied, '@s__bare.txt'), 'From the repository.\n\nCopyright (c) Bare\n');
    const { entries, missing } = notices.collect(root, ['node_modules/@s/bare'], supplied);
    expect(missing).toEqual([]);
    expect(entries[0].license).toBe('not declared');
    expect(notices.render(entries)).toContain('[supplied by MarkCopy]\n\nFrom the repository.');
  });

  it('lists a package once when two folders hold the same version', () => {
    const root = tempRoot();
    const manifest = { name: 'twice', version: '1.0.0', license: 'MIT' };
    addPackage(root, 'node_modules/twice', manifest, { LICENSE: 'a' });
    addPackage(root, 'node_modules/x/node_modules/twice', manifest, { LICENSE: 'a' });
    const { entries } = notices.collect(
      root,
      ['node_modules/twice', 'node_modules/x/node_modules/twice'],
      join(root, 'none'),
    );
    expect(entries.map((entry) => entry.name)).toEqual(['twice']);
  });
});

describe('missingSections', () => {
  const entry = (name: string, text: string): Entry => ({
    name,
    version: '1.0.0',
    license: 'MIT',
    source: '',
    texts: [{ file: 'LICENSE', text }],
  });
  // Two packages by the same authors: the second names them too.
  const first = entry('first', 'Copyright (c) A. Author\n\nPermission is granted.');
  const second = entry('second', 'Copyright (c) A. Author\n\nPermission is granted.');

  it('finds every section of a file it has just written', () => {
    expect(notices.missingSections(notices.render([first, second]), [first, second])).toEqual([]);
  });

  it('misses a package whose section is gone, though its authors are still named', () => {
    const text = notices.render([second]);
    expect(text).toContain('A. Author');
    expect(notices.missingSections(text, [first, second])).toEqual(['first@1.0.0']);
  });

  it('misses a package whose license text was replaced', () => {
    const text = notices.render([entry('first', 'MIT'), second]);
    expect(notices.missingSections(text, [first, second])).toEqual(['first@1.0.0']);
  });
});

describe('the installed packages', () => {
  const root = join(__dirname, '..');
  const installed = (file: string): string =>
    readFileSync(join(root, file), 'utf8').replace(/\r\n?/g, '\n').trim();

  it("carries markdown-it's copyright holders, which the bundle itself does not", () => {
    const { entries, missing } = notices.collect(root, ['node_modules/markdown-it']);
    expect(missing).toEqual([]);
    const text = notices.render(entries);
    expect(text).toContain('Vitaly Puzrin');
    expect(text).toContain('Alex Kocharin');
  });

  // Mermaid ships a second file crediting code it took from another project.
  // If an upgrade drops or renames it, look at what replaced it.
  it("carries Mermaid's own third-party notices beside its license", () => {
    const { entries } = notices.collect(root, ['node_modules/mermaid']);
    expect(entries[0].texts).toEqual([
      { file: 'LICENSE', text: installed('node_modules/mermaid/LICENSE') },
      {
        file: 'THIRD_PARTY_NOTICES',
        text: installed('node_modules/mermaid/THIRD_PARTY_NOTICES'),
      },
    ]);
    expect(notices.render(entries)).toContain('kepano');
  });

  it("does not copy cytoscape's license-update script", () => {
    const { entries, missing } = notices.collect(root, ['node_modules/cytoscape']);
    expect(missing).toEqual([]);
    expect(entries[0].texts.map((one) => one.file)).toEqual(['LICENSE']);
  });

  it('has a text for the two dependencies that ship no license file', () => {
    const dirs = ['node_modules/saxes', 'node_modules/xz-decompress'];
    const { entries, missing } = notices.collect(root, dirs);
    expect(missing).toEqual([]);
    expect(entries.map((entry) => entry.texts[0].file)).toEqual([
      'supplied by MarkCopy',
      'supplied by MarkCopy',
    ]);
  });
});
