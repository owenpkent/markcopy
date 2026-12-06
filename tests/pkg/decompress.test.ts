// @vitest-environment node
import { gzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { bytesSource, RangeReader } from '../../src/binary/reader';
import {
  ByteSink,
  gunzipBounded,
  gunzipUntil,
  readCompressed,
  unxzBounded,
  unxzUntil,
  unzstdBounded,
  unzstdUntil,
} from '../../src/pkg/decompress';
import { PackageError } from '../../src/pkg/model';
import {
  b64,
  concat,
  VECTOR_CONTROL,
  VECTOR_XZ,
  VECTOR_XZ_ZEROS,
  VECTOR_ZST,
  VECTOR_ZST_ZEROS,
  zstdWeights,
} from './debFixture';

const MIB = 1024 * 1024;
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);

describe('gunzipBounded', () => {
  it('inflates a gzip stream', () => {
    expect(text(gunzipBounded(gzipSync(utf8('hello hello hello')), MIB))).toBe('hello hello hello');
  });

  it('inflates concatenated members', () => {
    const data = concat(gzipSync(utf8('one ')), gzipSync(utf8('two')));
    expect(text(gunzipBounded(data, MIB))).toBe('one two');
  });

  it('stops at the cap instead of inflating a bomb', () => {
    const bomb = gzipSync(new Uint8Array(32 * MIB));
    expect(bomb.length).toBeLessThan(100 * 1024);
    expect(() => gunzipBounded(bomb, MIB)).toThrow(PackageError);
    expect(() => gunzipBounded(bomb, MIB)).toThrow('more data than MarkCopy will unpack');
  });

  it('turns empty and damaged input into a PackageError', () => {
    expect(() => gunzipBounded(new Uint8Array(0), MIB)).toThrow(PackageError);
    expect(() => gunzipBounded(utf8('plainly not gzip'), MIB)).toThrow(PackageError);
  });
});

describe('gunzipUntil', () => {
  it('stops early without inflating the rest, even if the rest is a bomb', () => {
    const data = concat(gzipSync(utf8('head')), gzipSync(new Uint8Array(32 * MIB)));
    let seen = 0;
    gunzipUntil(data, MIB, (chunk) => {
      seen += chunk.length;
      return true;
    });
    expect(seen).toBe(4);
  });
});

describe('unxzBounded', () => {
  it('inflates an xz stream made by lzma', async () => {
    const out = await unxzBounded(b64(VECTOR_XZ), MIB);
    expect(out.length).toBe(10240);
    expect(text(out)).toContain(VECTOR_CONTROL.split('\n')[0]);
  });

  it('stops at the cap while streaming, and the next call still works', async () => {
    const bomb = b64(VECTOR_XZ_ZEROS);
    expect(bomb.length).toBeLessThan(1000);
    await expect(unxzBounded(bomb, MIB)).rejects.toThrow('more data than MarkCopy will unpack');
    expect((await unxzBounded(b64(VECTOR_XZ), MIB)).length).toBe(10240);
  });

  it('accepts output exactly at the cap and refuses one byte past it', async () => {
    const bomb = b64(VECTOR_XZ_ZEROS);
    expect((await unxzBounded(bomb, 4 * MIB)).length).toBe(4 * MIB);
    await expect(unxzBounded(bomb, 4 * MIB - 1)).rejects.toThrow(PackageError);
  });

  it('rejects truncated, empty and garbage input without hanging', async () => {
    const good = b64(VECTOR_XZ);
    await expect(unxzBounded(good.subarray(0, 200), MIB)).rejects.toThrow(PackageError);
    await expect(unxzBounded(new Uint8Array(0), MIB)).rejects.toThrow(PackageError);
    await expect(unxzBounded(new Uint8Array(3000).fill(0x41), MIB)).rejects.toThrow(PackageError);
    expect((await unxzBounded(good, MIB)).length).toBe(10240);
  });
});

describe('unzstdBounded', () => {
  it('inflates a Zstandard stream', () => {
    const out = unzstdBounded(b64(VECTOR_ZST), MIB);
    expect(out.length).toBe(10240);
    expect(text(out)).toContain('Package: vectorpkg');
  });

  it('stops at the cap', () => {
    const bomb = b64(VECTOR_ZST_ZEROS);
    expect(bomb.length).toBeLessThan(300);
    expect(() => unzstdBounded(bomb, MIB)).toThrow('more data than MarkCopy will unpack');
    expect(unzstdBounded(bomb, 4 * MIB).length).toBe(4 * MIB);
  });

  it('refuses a frame that declares a huge content size before decoding it', () => {
    // Magic, descriptor 0xE0 (single segment, 8-byte content size), size 2^40, one empty block.
    const frame = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0xe0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0]);
    expect(() => unzstdBounded(frame, MIB)).toThrow('more data than MarkCopy will unpack');
  });

  it('refuses a frame that asks for a huge window', () => {
    // Descriptor 0 (no single segment, no content size), window byte 0xF8 (2^41 bytes).
    const frame = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0xf8, 0x01, 0x00, 0x00]);
    expect(() => unzstdBounded(frame, 64 * MIB)).toThrow('larger Zstandard window');
  });

  it('turns truncated and garbage input into a PackageError', () => {
    const good = b64(VECTOR_ZST);
    expect(() => unzstdBounded(good.subarray(0, 100), MIB)).toThrow(PackageError);
    expect(() => unzstdBounded(new Uint8Array(0), MIB)).toThrow(PackageError);
    expect(() => unzstdBounded(new Uint8Array(500).fill(0x41), MIB)).toThrow(PackageError);
  });
});

describe('readCompressed', () => {
  const data = new Uint8Array(3 * MIB + 5).map((_, i) => i % 251);
  const reader = new RangeReader(bytesSource(data), { maxPages: 512, maxRead: 16 * MIB });

  it('reads a range larger than one piece', async () => {
    const out = await readCompressed(reader, 7, 2 * MIB + 100, 8 * MIB);
    // Compared as buffers: toEqual walks two megabytes element by element,
    // which took over six seconds on a CI runner and timed the test out.
    const expected = data.subarray(7, 7 + 2 * MIB + 100);
    expect(out).toHaveLength(expected.length);
    expect(Buffer.compare(out, expected)).toBe(0);
  });

  it('refuses a length over the cap before reading anything', async () => {
    await expect(readCompressed(reader, 0, 4 * MIB, 3 * MIB)).rejects.toThrow(PackageError);
    await expect(readCompressed(reader, 0, -1, 3 * MIB)).rejects.toThrow(PackageError);
    await expect(readCompressed(reader, 0, Number.NaN, 3 * MIB)).rejects.toThrow(PackageError);
  });

  it('reports a range that runs past the file', async () => {
    await expect(readCompressed(reader, 3 * MIB, 100, MIB)).rejects.toThrow(PackageError);
  });
});

describe('ByteSink', () => {
  it('keeps what was appended across growth', () => {
    const sink = new ByteSink();
    const piece = new Uint8Array(10000).fill(3);
    for (let i = 0; i < 20; i++) {
      sink.append(piece);
    }
    expect(sink.length).toBe(200000);
    expect(sink.bytes().every((b) => b === 3)).toBe(true);
  });
});

describe('Zstandard frames are all checked before any is decoded', () => {
  const skippable = new Uint8Array([0x50, 0x2a, 0x4d, 0x18, 0, 0, 0, 0]);
  const repeat = (part: Uint8Array, times: number): Uint8Array =>
    concat(...Array.from({ length: times }, () => part));
  // Descriptor 0 (no content size), window byte 0xA7 (about 1.875 GiB), then one RLE block.
  const hugeWindow = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0xa7, 0x03, 0x00, 0x04, 0x00]);

  it('refuses a huge window that follows more than eight skippable frames', () => {
    const input = concat(repeat(skippable, 9), hugeWindow);
    expect(() => unzstdBounded(input, 64 * MIB)).toThrow('larger Zstandard window');
  });

  it('refuses a huge window in a second data frame after a good one', () => {
    const input = concat(b64(VECTOR_ZST), hugeWindow);
    expect(() => unzstdBounded(input, 64 * MIB)).toThrow('larger Zstandard window');
  });

  it('refuses a stream of more frames than it will read', () => {
    expect(() => unzstdBounded(repeat(skippable, 40), MIB)).toThrow('more compressed streams');
  });

  it('refuses a frame whose blocks would shift the window too many times', () => {
    // Window byte 0x80 is 2^26 (64 MiB); use 0x68 (2^23 = 8 MiB) with 600 RLE blocks.
    const block = new Uint8Array([0x02, 0x00, 0x04, 0x00]);
    const frame = concat(new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x68]), repeat(block, 600));
    expect(() => unzstdBounded(frame, 64 * MIB)).toThrow(PackageError);
  });

  it('decodes two good frames in a row', () => {
    const out = unzstdBounded(concat(b64(VECTOR_ZST), b64(VECTOR_ZST)), MIB);
    expect(out.length).toBe(2 * 10240);
  });

  it('refuses a frame that names a dictionary or sets the reserved bit', () => {
    expect(() =>
      unzstdBounded(new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x01, 0x00, 0, 0, 0, 0, 0, 0]), MIB),
    ).toThrow(PackageError);
    expect(() =>
      unzstdBounded(new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x08, 0x00, 0, 0, 0, 0, 0, 0]), MIB),
    ).toThrow(PackageError);
  });
});

describe('gzip with many members', () => {
  it('stops at the member cap instead of walking hundreds of thousands of empty members', () => {
    const empty = gzipSync(new Uint8Array(0));
    const data = concat(...Array.from({ length: 5000 }, () => empty));
    expect(() => gunzipBounded(data, MIB)).toThrow('more compressed streams');
  });

  it('still reads a few members', () => {
    const data = concat(gzipSync(utf8('a')), gzipSync(utf8('b')), gzipSync(utf8('c')));
    expect(text(gunzipBounded(data, MIB))).toBe('abc');
  });
});

describe('gzip optional headers are bounded before the decoder sees them', () => {
  /** A gzip member whose header carries the given FNAME and FEXTRA, around one real deflate stream. */
  function member(content: string, name = '', extra = 0): Uint8Array {
    const deflated = gzipSync(utf8(content)).subarray(10); // raw deflate data and trailer
    const flags = (name ? 8 : 0) | (extra ? 4 : 0);
    const header = [0x1f, 0x8b, 8, flags, 0, 0, 0, 0, 0, 3];
    const parts: Uint8Array[] = [new Uint8Array(header)];
    if (extra) {
      parts.push(new Uint8Array([extra & 255, extra >> 8]), new Uint8Array(extra));
    }
    if (name) {
      parts.push(utf8(name), new Uint8Array([0]));
    }
    return concat(...parts, deflated);
  }

  it('reads a short file name and extra field', () => {
    expect(text(gunzipBounded(member('hello', 'control.tar', 20), MIB))).toBe('hello');
  });

  it('refuses a 1 MiB file name in the first member', () => {
    expect(() => gunzipBounded(member('x', 'a'.repeat(MIB)), MIB)).toThrow(PackageError);
  });

  it('refuses an oversized extra field in the first member', () => {
    expect(() => gunzipBounded(member('x', '', 60000), MIB)).toThrow(PackageError);
  });

  it('refuses an oversized header in a later concatenated member', () => {
    const data = concat(member('one '), member('two', 'b'.repeat(MIB)));
    expect(() => gunzipBounded(data, MIB)).toThrow(PackageError);
  });

  it('reads members with short names one after another', () => {
    const data = concat(member('one ', 'a'), member('two', 'b'));
    expect(text(gunzipBounded(data, MIB))).toBe('one two');
  });

  it('refuses a header whose name never ends', () => {
    const header = new Uint8Array([0x1f, 0x8b, 8, 8, 0, 0, 0, 0, 0, 3]);
    expect(() => gunzipBounded(concat(header, utf8('a'.repeat(100000))), MIB)).toThrow(
      PackageError,
    );
  });

  it('refuses reserved flag bits and a method other than deflate', () => {
    const good = gzipSync(utf8('x'));
    const reserved = Uint8Array.from(good);
    reserved[3] = 0x20;
    const method = Uint8Array.from(good);
    method[2] = 7;
    expect(() => gunzipBounded(reserved, MIB)).toThrow(PackageError);
    expect(() => gunzipBounded(method, MIB)).toThrow(PackageError);
  });
});

describe('gzip header guards', () => {
  const head = (flags: number): number[] => [0x1f, 0x8b, 8, flags, 0, 0, 0, 0, 0, 3];

  it('refuses a header that sets FEXTRA but ends before the extra length', () => {
    // Exactly ten bytes, so the fixed header passes and the two length bytes are missing.
    expect(() => gunzipBounded(new Uint8Array(head(4)), MIB)).toThrow(PackageError);
    expect(() => gunzipBounded(new Uint8Array(head(4)), MIB)).toThrow('damaged');
  });

  it('refuses a header that sets FHCRC but ends before the two checksum bytes', () => {
    expect(() => gunzipBounded(new Uint8Array(head(2)), MIB)).toThrow('damaged');
  });

  it('skips the two header checksum bytes when FHCRC is set', () => {
    const deflated = gzipSync(utf8('crc')).subarray(10);
    const data = concat(new Uint8Array(head(2)), new Uint8Array([0xaa, 0xbb]), deflated);
    expect(text(gunzipBounded(data, MIB))).toBe('crc');
  });
});

// Each of these makes fzstd loop forever, so a failure here is a hang, not a wrong answer.
describe('Zstandard Huffman weights that never end', () => {
  it.each([
    ['the first symbol takes all 64 states', [0xf1, 0x07]],
    ['the first symbol takes all 32 states', [0xf0, 0x03]],
    ['after one symbol with no states', [0x11, 0xf0, 0x07]],
    ['after a run of symbols with no states', [0x11, 0xcc, 0x1f]],
  ])('refuses a table where %s', (_name, table) => {
    expect(() => unzstdBounded(zstdWeights(table), MIB)).toThrow('damaged');
  });

  it('refuses the block in a later frame and delivers the frame before it', () => {
    let length = 0;
    const input = concat(b64(VECTOR_ZST), zstdWeights());
    const run = () => unzstdUntil(input, MIB, (chunk) => void (length += chunk.length));
    expect(run).toThrow('damaged');
    expect(length).toBe(10240);
  });
});

describe('Zstandard frame header guards', () => {
  const MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
  const frame = (...rest: number[]): Uint8Array => new Uint8Array([...MAGIC, ...rest]);

  it('refuses stray bytes after a good frame that cannot hold a magic number', () => {
    const input = concat(b64(VECTOR_ZST), new Uint8Array([0x28, 0xb5]));
    expect(() => unzstdBounded(input, MIB)).toThrow('damaged');
  });

  it('refuses a skippable frame whose size field is cut short', () => {
    const input = new Uint8Array([0x5f, 0x2a, 0x4d, 0x18, 0x00, 0x00]);
    expect(() => unzstdBounded(input, MIB)).toThrow('damaged');
  });

  it('refuses a stream made only of skippable frames', () => {
    const skippable = new Uint8Array([0x50, 0x2a, 0x4d, 0x18, 0, 0, 0, 0]);
    expect(() => unzstdBounded(concat(skippable, skippable, skippable), MIB)).toThrow('damaged');
  });

  it('refuses a content size field that runs past the input', () => {
    // Descriptor 0x40 asks for a 2-byte size; window byte present, only one size byte follows.
    expect(() => unzstdBounded(frame(0x40, 0x00, 0x05), MIB)).toThrow('damaged');
  });

  it('refuses a header with the 8-byte size flag and no size bytes', () => {
    expect(() => unzstdBounded(frame(0xe0), MIB)).toThrow(PackageError);
  });

  it('reads a single-segment frame whose one-byte content size is declared', () => {
    // Descriptor 0x20: single segment, flag 0 means a 1-byte size (3), then one raw last block of 'abc'.
    const input = frame(0x20, 0x03, 0x19, 0x00, 0x00, 0x61, 0x62, 0x63);
    expect(text(unzstdBounded(input, MIB))).toBe('abc');
  });

  it('refuses a frame cut short before its first block header', () => {
    // Magic, descriptor 0, window byte: the 3-byte block header never arrives.
    expect(() => unzstdBounded(frame(0x00, 0x00), MIB)).toThrow(PackageError);
  });

  it('refuses the reserved block type', () => {
    // Header 0x000007: last block, type 3.
    expect(() => unzstdBounded(frame(0x00, 0x00, 0x07, 0x00, 0x00), MIB)).toThrow('damaged');
  });

  it('refuses a block larger than 128 KiB', () => {
    // Header 0x100009: last block, raw, size 131073.
    expect(() => unzstdBounded(frame(0x00, 0x00, 0x09, 0x00, 0x10), MIB)).toThrow('damaged');
  });

  it('steps over the checksum so the next frame is still found', () => {
    // Descriptor 0x04 sets the checksum flag: empty raw last block, then four checksum bytes.
    const first = frame(0x04, 0x00, 0x01, 0x00, 0x00, 0, 0, 0, 0);
    const out = unzstdBounded(concat(first, b64(VECTOR_ZST)), MIB);
    expect(out.length).toBe(10240);
  });

  it('stops a frame with no declared size once its output passes the cap', () => {
    // Window byte 0x68 (8 MiB), one RLE last block of 2000 bytes of 0x41, no content size to refuse early.
    const input = frame(0x00, 0x68, 0x83, 0x3e, 0x00, 0x41);
    expect(() => unzstdBounded(input, 1000)).toThrow('more data than MarkCopy will unpack');
    expect(unzstdBounded(input, MIB).length).toBe(2000);
  });
});

describe('unzstdUntil and unxzUntil', () => {
  it('stop at the first piece when the handler says so, and otherwise match the bounded readers', async () => {
    let zstd = 0;
    unzstdUntil(b64(VECTOR_ZST), MIB, (chunk) => {
      zstd += chunk.length;
      return true;
    });
    expect(zstd).toBeGreaterThan(0);
    expect(zstd).toBeLessThanOrEqual(unzstdBounded(b64(VECTOR_ZST), MIB).length);
    let xz = 0;
    await unxzUntil(b64(VECTOR_XZ), MIB, (chunk) => {
      xz += chunk.length;
      return true;
    });
    expect(xz).toBeGreaterThan(0);
    expect(xz).toBeLessThanOrEqual((await unxzBounded(b64(VECTOR_XZ), MIB)).length);
  });

  it('refuse past the cap', async () => {
    expect(() => unzstdUntil(b64(VECTOR_ZST_ZEROS), 1024, () => false)).toThrow(PackageError);
    await expect(unxzUntil(b64(VECTOR_XZ_ZEROS), 1024, () => false)).rejects.toThrow(PackageError);
  });
});

describe('unzstdUntil limits', () => {
  const frame = b64(VECTOR_ZST);
  const frames = (count: number): Uint8Array =>
    concat(...Array.from({ length: count }, () => frame));
  const collect = (data: Uint8Array, limits?: { maxFrames: number; maxShift: number }): number => {
    let total = 0;
    unzstdUntil(
      data,
      64 * MIB,
      (chunk) => {
        total += chunk.length;
        return false;
      },
      limits,
    );
    return total;
  };

  it('keeps the default frame cap: sixteen frames decode and seventeen are refused', () => {
    expect(collect(frames(16))).toBe(16 * 10240);
    expect(() => collect(frames(17))).toThrow('more compressed streams');
  });

  it('counts skippable frames against the default cap too', () => {
    const skippable = new Uint8Array([0x50, 0x2a, 0x4d, 0x18, 0, 0, 0, 0]);
    const input = concat(frame, ...Array.from({ length: 16 }, () => skippable));
    expect(() => collect(input)).toThrow('more compressed streams');
  });

  it('lifts the frame cap when the caller passes its own limits', () => {
    const limits = { maxFrames: 64, maxShift: 4 * 1024 * MIB };
    expect(collect(frames(17), limits)).toBe(17 * 10240);
    expect(collect(frames(64), limits)).toBe(64 * 10240);
    expect(() => collect(frames(65), limits)).toThrow('more compressed streams');
  });

  it('applies the caller shift limit as well', () => {
    expect(() => collect(frames(2), { maxFrames: 64, maxShift: 1 })).toThrow(PackageError);
  });

  it('does not let any limits lift the window cap', () => {
    // Descriptor 0 (no content size), window byte 0xA7 (about 1.875 GiB), then one RLE block.
    const hugeWindow = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0xa7, 0x03, 0x00, 0x04, 0x00]);
    const limits = { maxFrames: 1000, maxShift: Number.MAX_SAFE_INTEGER };
    expect(() => collect(hugeWindow, limits)).toThrow('larger Zstandard window');
  });
});
