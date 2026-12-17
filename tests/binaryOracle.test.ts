// @vitest-environment node
// The checks the pe, pkg and file-source fuzz targets apply to every page
// (fuzz/targets/binaryOracle.ts). Each must pass the pages real fixtures make
// and fail the kinds of page a broken reader would.
import { describe, expect, it } from 'vitest';
import { bytesSource } from '../src/binary/reader';
import { readPe, renderPeHtml } from '../src/pe';
import { readPackage, renderPackageHtml } from '../src/pkg';
import { propertySection } from '../src/pkg/model';
import {
  checkNoSecrets,
  checkPage,
  CostError,
  memoryInUse,
  PageError,
  shownText,
  startCost,
} from '../fuzz/targets/binaryOracle';
import { iconBitmap, buildPe } from './pe/fixture';
import { buildApk, PKGINFO } from './pkg/alpineFixture';
import { buildDeb } from './pkg/debFixture';
import { buildElf } from './pkg/elfFixture';
import { buildMsi } from './pkg/msiFixture';
import { buildRpm } from './pkg/rpmFixture';
import { ageFile, luks1 } from './pkg/encryptionFixture';

const none = new Uint8Array(0);

describe('checkPage', () => {
  it('passes the pages real executables and packages make', async () => {
    const pe = buildPe({
      version: { fileVersion: [1, 2, 3, 4] },
      icons: [
        {
          id: 1,
          width: 16,
          height: 16,
          bitCount: 32,
          data: iconBitmap({ width: 16, height: 16, bitCount: 32 }),
        },
      ],
    });
    checkPage(
      'x.exe',
      renderPeHtml(await readPe(bytesSource(pe)), { fileName: 'x.exe', sha256: 'f'.repeat(64) }),
      pe,
    );
    for (const [bytes, name] of [
      [buildElf(), 'x.so'],
      [buildRpm(), 'x.rpm'],
      [buildDeb(), 'x.deb'],
      [buildMsi(), 'x.msi'],
    ] as const) {
      const info = await readPackage(bytesSource(bytes), name);
      checkPage(
        name,
        renderPackageHtml(info, { fileName: name, fileSize: bytes.length, sha256: 'f'.repeat(64) }),
        bytes,
      );
    }
  });

  it('fails a tag, an attribute or a stray < the renderers never write', () => {
    expect(() => checkPage('x', '<p>a</p><script>1</script>', none)).toThrow(PageError);
    expect(() => checkPage('x', '<p onclick="x">a</p>', none)).toThrow(PageError);
    expect(() => checkPage('x', '<img src="javascript:1">', none)).toThrow(PageError);
    expect(() => checkPage('x', '<td>a < b</td>', none)).toThrow(PageError);
    expect(() => checkPage('x', '<div class="a&quot;b">', none)).toThrow(PageError);
    expect(() =>
      checkPage('x', '<table class="mc-info-props"><tr><td>a &lt; b</td></tr></table>', none),
    ).not.toThrow();
  });

  it('accepts engine text the reader decoded from the file, not only raw bytes', async () => {
    // A gzip-compressed description holding "undefined": the raw bytes do not.
    const apk = buildApk({
      signature: null,
      pkginfo: PKGINFO.replace('URL retrieval utility and library', 'Error on undefined variables'),
    });
    const name = 'x.apk';
    const info = await readPackage(bytesSource(apk), name);
    const html = renderPackageHtml(info, {
      fileName: name,
      fileSize: apk.length,
      sha256: 'f'.repeat(64),
    });
    expect(html).toContain('undefined');
    expect(() => checkPage(name, html, apk)).toThrow(PageError);
    expect(() => checkPage(name, html, apk, info)).not.toThrow();

    // A bidi control the reader strips: the file holds "un<RLO>defined".
    const description = `un${String.fromCodePoint(0x202e)}defined behavior`;
    const pe = buildPe({ version: { strings: [['FileDescription', description]] } });
    const peInfo = await readPe(bytesSource(pe));
    const peHtml = renderPeHtml(peInfo, { fileName: 'x.exe', sha256: 'f'.repeat(64) });
    expect(() => checkPage('x.exe', peHtml, pe, peInfo)).not.toThrow();
  });

  it('still fails engine text the reader did not decode from the file', async () => {
    const pe = buildPe({ version: { strings: [['FileDescription', 'Plain tool']] } });
    const info = await readPe(bytesSource(pe));
    const html = renderPeHtml(info, { fileName: 'x.exe', sha256: 'f'.repeat(64) });
    expect(() => checkPage('x.exe', html, pe, info)).not.toThrow();
    // A renderer that writes a word its reader never returned.
    expect(() => checkPage('x.exe', `${html}<p>undefined</p>`, pe, info)).toThrow(PageError);
    expect(() => checkPage('x.exe', `${html}<p>[object Object]</p>`, pe, info)).toThrow(PageError);
  });

  it('fails engine text the file does not hold, and passes it when the file does', () => {
    for (const text of [
      'function Object() { [native code] }',
      '[object Object]',
      'undefined',
      'NaN bytes',
      'Infinity',
    ]) {
      expect(() => checkPage('x', `<td>${text}</td>`, none), text).toThrow(PageError);
      expect(() =>
        checkPage('x', `<td>${text}</td>`, Buffer.from(`..${text}..`, 'latin1')),
      ).not.toThrow();
      expect(() =>
        checkPage('x', `<td>${text}</td>`, Buffer.from(`..${text}..`, 'utf16le')),
      ).not.toThrow();
    }
    // A word that merely contains one is not one.
    expect(() => checkPage('x', '<td>NaNo, Infinityx</td>', none)).not.toThrow();
  });
});

describe('checkNoSecrets', () => {
  // The base64 marker the fixtures' 0xab salts and keys become, split in two.
  const HALF = 'q6urq6urq6';
  const MARKER = 'q6urq6urq6urq6urq6ur';
  const REST = MARKER.slice(HALF.length);
  /** The LUKS1 master key digest, which luks1() fills with the marker byte. */
  const digest = (file: Uint8Array) => Buffer.from(file.subarray(112, 132)).toString('base64');

  /** The LUKS reader and renderer, or a broken reader that adds the digest to its result. */
  async function read(file: Uint8Array, leaks = false) {
    const info = await readPackage(bytesSource(file), 'x.luks');
    if (leaks) {
      info.sections.push(...propertySection('Key', [['Master key digest', digest(file)]]));
    }
    const html = renderPackageHtml(info, { fileName: 'x.luks', fileSize: file.length, sha256: '' });
    return { info, html };
  }

  /** The check as the pkg target runs it, rereading with the same reader. */
  async function check(file: Uint8Array, options: { leaks?: boolean; planted?: string } = {}) {
    const { info, html } = await read(file, options.leaks);
    const reread = async (other: Uint8Array) => {
      const again = await read(other, options.leaks);
      return shownText(again.html, again.info);
    };
    const shown = options.planted === undefined ? html : `${html}<td>${options.planted}</td>`;
    return checkNoSecrets('x', info.format, shown, file, info, reread);
  }

  it('passes fields whose halves the reader joined by dropping a control byte', async () => {
    const hash = luks1({ hash: `${HALF}\f${REST}` });
    expect((await read(hash)).html).toContain(MARKER);
    await expect(check(hash)).resolves.toBeUndefined();
    // The cipher name is shown joined to the mode ("...-xts-plain64"), so no field is the file's text.
    const cipher = luks1({ cipher: `${HALF}\f${REST}` });
    expect((await read(cipher)).html).toContain(MARKER);
    await expect(check(cipher)).resolves.toBeUndefined();
  });

  // Two age stanza types that show the marker and differ in one byte, which the reader groups by.
  const twoTypes = (other: number, payload: Uint8Array) =>
    Buffer.concat([
      Buffer.from(
        ageFile([0xab, other].map((b) => `-> ${HALF}\f${REST}${String.fromCharCode(b)} x`)),
        'latin1',
      ),
      Buffer.alloc(16, 0xab),
      payload,
    ]);

  it('passes two names that differ only in a marker byte and any other value', async () => {
    for (let other = 0xc0; other <= 0xff; other++) {
      const file = twoTypes(other, none);
      const { info, html } = await read(file);
      expect(info.format).toMatch(/\bage\b/);
      expect(html.split(MARKER)).toHaveLength(3);
      await expect(check(file)).resolves.toBeUndefined();
    }
  });

  it('still fails a planted marker when the file holds every value a marker byte can become', async () => {
    const all = Uint8Array.from({ length: 64 }, (_, i) => 0xc0 + i);
    const file = twoTypes(0xcd, all);
    await expect(check(file)).resolves.toBeUndefined();
    const leaky = luks1({ hash: `${HALF}\f${REST}` });
    const full = Buffer.concat([leaky, all]);
    await expect(check(full)).resolves.toBeUndefined();
    await expect(check(full, { leaks: true })).rejects.toThrow(PageError);
  });

  it('fails a reader that puts the key digest in its result', async () => {
    // The NUL ends the hash name, so its halves are never one field; a check that joins the file's
    // text across it would take the digest's marker for the file's own. With a control byte instead,
    // the hash name shows the marker as public text beside the leaked one, which must still fail.
    const fixtures = [
      luks1(),
      luks1({ hash: `${HALF}\0${REST}` }),
      luks1({ hash: `${HALF}\f${REST}` }),
    ];
    for (const file of fixtures) {
      await expect(check(file)).resolves.toBeUndefined();
      expect((await read(file, true)).html).toContain(digest(file));
      await expect(check(file, { leaks: true })).rejects.toThrow(PageError);
    }
  });

  it('fails a marker planted in the page as hex or base64', async () => {
    const file = luks1({ hash: `${HALF}\0${REST}` });
    for (const planted of ['ABABABABABABABABABABABAB', MARKER]) {
      await expect(check(file, { planted })).rejects.toThrow(PageError);
    }
  });

  it('fails a marker the file does not hold as shown when it cannot reread', async () => {
    const file = luks1({ hash: `${HALF}\f${REST}` });
    const { info, html } = await read(file);
    await expect(checkNoSecrets('x', info.format, html, file, info)).rejects.toThrow(PageError);
  });
});

describe('startCost', () => {
  it('counts typed arrays, not only the JavaScript heap', () => {
    // Compared with the heap read just after, not with a reading taken before the
    // allocation: garbage from earlier tests can be collected in between, which
    // shrank a before/after delta below its margin in a loaded full run. While
    // `held` is alive the typed-array share is at least its 64 MB whatever is
    // collected, and a heap-only counter would leave a gap of about zero.
    const held = new Uint8Array(64 * 1024 * 1024).fill(1);
    const total = memoryInUse();
    const heap = process.memoryUsage().heapUsed;
    expect(total - heap).toBeGreaterThan(60 * 1024 * 1024);
    expect(held[0]).toBe(1);
  });

  it('fails a page over the size limit and passes an ordinary one', () => {
    startCost('x', 1)('<p>ok</p>');
    expect(() => startCost('x', 1)('x'.repeat(4 * 1024 * 1024 + 1))).toThrow(CostError);
  });
});
