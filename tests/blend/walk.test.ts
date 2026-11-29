// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { bytesSource, type ByteSource } from '../../src/binary/reader';
import { unpackBlend } from '../../src/blend/unpack';
import {
  BAD_BLOCK,
  BIG_ENDIAN,
  BlockWalker,
  KEEP_ID,
  MAX_KEPT,
  KEEP_SCENE,
  MAX_KEPT_PER_CODE,
  MAX_LIBRARY_REFS,
  MAX_SCENES,
  NEWER_LAYOUT,
  NOT_BLEND,
} from '../../src/blend/walk';
import { TOO_BIG } from '../../src/pkg/decompress';
import { buildBlend, filler, zstdBlend, type BlendLayout, type BlendSpec } from './fixture';

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/** Everything a walk found, in a form two walks can be compared as. */
function summary(walker: BlockWalker) {
  return {
    header: walker.header,
    fatal: walker.fatal,
    problem: walker.problem,
    ended: walker.ended,
    blocks: walker.blocks,
    counts: Object.fromEntries(walker.counts),
    ids: walker.ids.map((k) => [k.code, k.sdna, k.length, k.linked, hex(k.data)]),
    scenes: walker.scenes.map((k) => hex(k.data)),
    thumbnail: walker.thumbnail && hex(walker.thumbnail.data),
    thumbnailTooBig: walker.thumbnailTooBig,
    global: walker.global && hex(walker.global.data),
    dna: walker.dna && hex(walker.dna.data),
    dnaTooBig: walker.dnaTooBig,
  };
}

function walkWhole(bytes: Uint8Array): BlockWalker {
  const walker = new BlockWalker();
  walker.push(bytes);
  return walker;
}

// A small deterministic generator, so a failing split can be reproduced.
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function walkPieces(bytes: Uint8Array, next: () => number): BlockWalker {
  const walker = new BlockWalker();
  let at = 0;
  while (at < bytes.length) {
    const take = 1 + Math.floor(next() * 40);
    walker.push(bytes.subarray(at, at + take));
    at += take;
  }
  return walker;
}

const SAMPLE: BlendSpec = {
  scenes: [{ name: 'Scene', start: 1, end: 250 }],
  thumbnail: { width: 4, height: 3 },
  global: { subversion: 7, buildHash: 'abc123', savedPath: '/home/a/cube.blend' },
  blocks: [
    { code: 'OB', name: 'Cube' },
    { code: 'ME', name: 'CubeMesh', vertices: 8, edges: 12, faces: 6 },
    filler(1000),
    { code: 'LI', path: '//lib.blend', linked: 2 },
    { code: 'MA', name: 'Steel' },
  ],
};

describe('BlockWalker: the three layouts', () => {
  const layouts: [BlendLayout, { pointerSize: 4 | 8; large: boolean; fileVersion: number }][] = [
    ['legacy64', { pointerSize: 8, large: false, fileVersion: 405 }],
    ['legacy32', { pointerSize: 4, large: false, fileVersion: 249 }],
    ['large', { pointerSize: 8, large: true, fileVersion: 501 }],
  ];

  for (const [layout, header] of layouts) {
    it(`walks a ${layout} file to its end marker`, () => {
      const walker = walkWhole(buildBlend({ ...SAMPLE, layout }));
      expect(walker.fatal).toBeUndefined();
      expect(walker.problem).toBeUndefined();
      expect(walker.header).toEqual(header);
      expect(walker.ended).toBe(true);
      // REND, TEST, GLOB, five blocks, two placeholders, DNA1, ENDB.
      expect(walker.blocks).toBe(1 + 1 + 1 + 5 + 2 + 1 + 1);
      expect(Object.fromEntries(walker.counts)).toEqual({
        OB: 1,
        ME: 1,
        LI: 1,
        ID: 2,
        MA: 1,
      });
    });
  }

  it('keeps the first bytes of each wanted block and the library link counts', () => {
    const walker = walkWhole(buildBlend(SAMPLE));
    expect(walker.ids.map((k) => k.code)).toEqual(['OB', 'ME', 'LI', 'MA']);
    expect(walker.ids.find((k) => k.code === 'LI')?.linked).toBe(2);
    expect(walker.scenes).toHaveLength(1);
    expect(walker.thumbnail?.length).toBe(8 + 4 * 3 * 4);
    expect(walker.global).toBeDefined();
    expect(walker.dna).toBeDefined();
    expect(walker.dna?.data.length).toBe(walker.dna?.length);
  });

  it('keeps only KEEP_ID bytes of a larger data-block, and records its full length', () => {
    const walker = walkWhole(
      buildBlend({ blocks: [{ code: 'ME', name: 'Big', padding: 5000 }, { code: 'OB' }] }),
    );
    const mesh = walker.ids[0];
    expect(mesh.data.length).toBe(KEEP_ID);
    expect(mesh.length).toBeGreaterThan(5000);
    expect(walker.ids[1].code).toBe('OB');
    expect(walker.ended).toBe(true);
  });

  it('counts an ID placeholder before any library without keeping it', () => {
    const walker = walkWhole(buildBlend({ blocks: [{ code: 'ID' }, { code: 'OB' }] }));
    expect(walker.counts.get('ID')).toBe(1);
    expect(walker.ids.map((k) => k.code)).toEqual(['OB']);
  });

  it('gives each library its own placeholders', () => {
    const walker = walkWhole(
      buildBlend({
        blocks: [
          { code: 'LI', path: 'a.blend', linked: 2 },
          { code: 'LI', path: 'b.blend', linked: 1 },
        ],
      }),
    );
    expect(walker.ids.map((k) => k.linked)).toEqual([2, 1]);
  });
});

describe('BlockWalker: the bytes may arrive in any pieces', () => {
  for (const layout of ['legacy64', 'legacy32', 'large'] as const) {
    it(`gives one result for ${layout} whole, one byte at a time and in random pieces`, () => {
      const bytes = buildBlend({ ...SAMPLE, layout });
      const whole = summary(walkWhole(bytes));
      expect(whole.ended).toBe(true);

      const single = new BlockWalker();
      for (const byte of bytes) {
        single.push(Uint8Array.of(byte));
      }
      expect(summary(single)).toEqual(whole);

      for (const seed of [1, 2, 3, 4, 5]) {
        expect(summary(walkPieces(bytes, random(seed)))).toEqual(whole);
      }
    });
  }

  it('reports done as soon as ENDB is read and ignores what follows', () => {
    const bytes = buildBlend({ blocks: [{ code: 'OB' }] });
    const walker = new BlockWalker();
    const trailing = new Uint8Array(bytes.length + 100).fill(0x41);
    trailing.set(bytes);
    expect(walker.push(trailing)).toBe(true);
    expect(walker.ended).toBe(true);
    expect(walker.problem).toBeUndefined();
  });

  it('reports not done while the end marker has not arrived', () => {
    const bytes = buildBlend({ blocks: [{ code: 'OB' }] });
    expect(new BlockWalker().push(bytes.subarray(0, bytes.length - 5))).toBe(false);
  });
});

describe('BlockWalker: skipping what is not wanted', () => {
  const BIG = 4 * 1024 * 1024;

  function counting(bytes: Uint8Array): { source: ByteSource; read: () => number } {
    const inner = bytesSource(bytes);
    let total = 0;
    return {
      source: {
        size: inner.size,
        read: async (offset, length) => {
          const got = await inner.read(offset, length);
          total += got.length;
          return got;
        },
      },
      read: () => total,
    };
  }

  it('passes over a large DATA block without reading it', async () => {
    const bytes = buildBlend({
      blocks: [{ code: 'OB', name: 'Before' }, filler(BIG), { code: 'ME', name: 'After' }],
    });
    const { source, read } = counting(bytes);
    const walker = new BlockWalker();

    const result = await unpackBlend(source, walker);

    expect(result.compression).toBe('none');
    // The skipped bytes count as unpacked, and none of them were read.
    expect(result.unpacked).toBe(bytes.length);
    expect(read()).toBeLessThan(bytes.length - BIG + 300 * 1024);
    expect(walker.ended).toBe(true);
    expect(walker.ids.map((k) => k.code)).toEqual(['OB', 'ME']);
    expect(walker.blocks).toBe(5);
  });

  it('offers a payload for skipping only once its header is read', () => {
    const bytes = buildBlend({ blocks: [filler(1000), { code: 'OB' }] });
    const walker = new BlockWalker();
    expect(walker.skippable()).toBe(0);
    // The file header (12) and then the first block header (24).
    walker.push(bytes.subarray(0, 12));
    expect(walker.skippable()).toBe(0);
    walker.push(bytes.subarray(12, 12 + 23));
    expect(walker.skippable()).toBe(0);
    walker.push(bytes.subarray(12 + 23, 12 + 24));
    expect(walker.skippable()).toBe(1000);
    walker.skip(1000);
    expect(walker.skippable()).toBe(0);
    walker.push(bytes.subarray(12 + 24 + 1000));
    expect(walker.ended).toBe(true);
    expect(walker.ids.map((k) => k.code)).toEqual(['OB']);
  });

  it('does not offer the part of a block it is still keeping', () => {
    const bytes = buildBlend({ blocks: [{ code: 'ME', padding: 9000 }] });
    const walker = new BlockWalker();
    walker.push(bytes.subarray(0, 12 + 24));
    // The first KEEP_ID bytes are wanted, so nothing may be skipped yet.
    expect(walker.skippable()).toBe(0);
  });

  it('takes a partial skip and finishes the payload with pushed bytes', () => {
    const bytes = buildBlend({ blocks: [filler(100), { code: 'OB' }] });
    const walker = new BlockWalker();
    walker.push(bytes.subarray(0, 12 + 24));
    walker.skip(60);
    expect(walker.skippable()).toBe(40);
    walker.push(bytes.subarray(12 + 24 + 60));
    expect(walker.ended).toBe(true);
    expect(walker.ids.map((k) => k.code)).toEqual(['OB']);
  });
});

describe('BlockWalker: files it will not read', () => {
  const bad = (header: string): BlockWalker => walkWhole(buildBlend({ header }));

  it('refuses bytes that are not a .blend', () => {
    const walker = walkWhole(new TextEncoder().encode('This is a text file, not a Blender one.'));
    expect(walker.fatal).toBe(NOT_BLEND);
    expect(walker.header).toBeUndefined();
  });

  it('refuses a legacy header with a bad version', () => {
    expect(bad('BLENDER-vABC').fatal).toBe(NOT_BLEND);
    expect(bad('BLENDER-x405').fatal).toBe(NOT_BLEND);
  });

  it('refuses a file saved on a big-endian machine', () => {
    expect(bad('BLENDER-V405').fatal).toBe(BIG_ENDIAN);
    expect(bad('BLENDER_V249').fatal).toBe(BIG_ENDIAN);
    expect(bad('BLENDER17-01V0501').fatal).toBe(BIG_ENDIAN);
  });

  it('refuses a newer layout, and a header size outside what it knows', () => {
    expect(bad('BLENDER17-02v0600').fatal).toBe(NEWER_LAYOUT);
    expect(bad('BLENDER33-01v0600').fatal).toBe(NEWER_LAYOUT);
    expect(bad('BLENDER16-01v0600').fatal).toBe(NEWER_LAYOUT);
  });

  it('refuses a large header whose fields are not as written', () => {
    expect(bad('BLENDER17+01v0501').fatal).toBe(NOT_BLEND);
    expect(bad('BLENDER17-01x0501').fatal).toBe(NOT_BLEND);
    expect(bad('BLENDERxx-01v0501').fatal).toBe(NOT_BLEND);
  });

  it('stops pushing once refused', () => {
    const walker = new BlockWalker();
    expect(walker.push(new TextEncoder().encode('Not a blender file at all'))).toBe(true);
  });

  it('is neither fatal nor started when fewer bytes than a header arrive', () => {
    const walker = walkWhole(new TextEncoder().encode('BLENDER-v4'));
    expect(walker.fatal).toBeUndefined();
    expect(walker.header).toBeUndefined();
    expect(walker.ended).toBe(false);
  });
});

describe('BlockWalker: damage part way', () => {
  it('stops at a negative block length and keeps the blocks before it', () => {
    const walker = walkWhole(
      buildBlend({
        blocks: [
          { code: 'OB', name: 'Kept' },
          { code: 'ME', declaredLength: -5 },
        ],
      }),
    );
    expect(walker.problem).toBe(BAD_BLOCK);
    expect(walker.fatal).toBeUndefined();
    expect(walker.ended).toBe(false);
    expect(walker.ids.map((k) => k.code)).toEqual(['OB']);
    expect(walker.counts.get('ME')).toBeUndefined();
  });

  it('stops at a 64-bit length that is negative or past what a number holds', () => {
    for (const declaredLength of [-1, 2 ** 60]) {
      const walker = walkWhole(
        buildBlend({
          layout: 'large',
          blocks: [{ code: 'OB' }, { code: 'ME', declaredLength }],
        }),
      );
      expect(walker.problem).toBe(BAD_BLOCK);
      expect(walker.ids.map((k) => k.code)).toEqual(['OB']);
    }
  });

  it('leaves a block longer than the file open, with no problem named', () => {
    const walker = walkWhole(
      buildBlend({ blocks: [{ code: 'OB' }, { code: 'DATA', declaredLength: 1_000_000 }] }),
    );
    expect(walker.problem).toBeUndefined();
    expect(walker.ended).toBe(false);
    expect(walker.ids.map((k) => k.code)).toEqual(['OB']);
  });
});

describe('BlockWalker: caps', () => {
  it('keeps at most MAX_KEPT_PER_CODE of one type and still counts them all', () => {
    const blocks = Array.from({ length: MAX_KEPT_PER_CODE + 25 }, () => ({ code: 'OB' }));
    const walker = walkWhole(buildBlend({ blocks }));
    expect(walker.counts.get('OB')).toBe(MAX_KEPT_PER_CODE + 25);
    expect(walker.ids).toHaveLength(MAX_KEPT_PER_CODE);
    expect(walker.ended).toBe(true);
  });

  it('keeps at most MAX_KEPT in all, however many types', () => {
    const codes = Array.from({ length: 17 }, (_, i) => `A${String.fromCharCode(65 + i)}`);
    const blocks = codes.flatMap((code) =>
      Array.from({ length: MAX_KEPT_PER_CODE }, () => ({ code })),
    );
    expect(blocks.length).toBeGreaterThan(MAX_KEPT);
    const walker = walkWhole(buildBlend({ blocks }));
    expect(walker.ids).toHaveLength(MAX_KEPT);
    let total = 0;
    for (const count of walker.counts.values()) {
      total += count;
    }
    expect(total).toBe(blocks.length);
    expect(walker.ended).toBe(true);
  });

  it('keeps at most MAX_SCENES render-info blocks', () => {
    const scenes = Array.from({ length: MAX_SCENES + 6 }, (_, i) => ({
      name: `S${i}`,
      start: 1,
      end: 2,
    }));
    const walker = walkWhole(buildBlend({ scenes }));
    expect(walker.scenes).toHaveLength(MAX_SCENES);
    expect(walker.ended).toBe(true);
  });

  it('flags a thumbnail larger than it will keep and goes on', () => {
    const walker = walkWhole(
      buildBlend({
        thumbnail: { width: 600, height: 600 },
        blocks: [{ code: 'OB' }],
      }),
    );
    expect(walker.thumbnailTooBig).toBe(true);
    expect(walker.thumbnail).toBeUndefined();
    expect(walker.ids.map((k) => k.code)).toEqual(['OB']);
    expect(walker.ended).toBe(true);
  });

  it('flags a struct table larger than it will keep and goes on', () => {
    const walker = walkWhole(buildBlend({ dnaPadding: 1024 * 1024 + 16 }));
    expect(walker.dnaTooBig).toBe(true);
    expect(walker.dna).toBeUndefined();
    expect(walker.ended).toBe(true);
  });

  it('keeps only the first of two thumbnails and the first of two globals', () => {
    const bytes = buildBlend({
      thumbnail: { width: 2, height: 2 },
      global: { subversion: 3 },
      blocks: [
        { code: 'TEST', padding: 8 + 16 + 4 },
        { code: 'GLOB', padding: 10 },
      ],
    });
    const walker = walkWhole(bytes);
    expect(walker.thumbnail?.length).toBe(8 + 16);
    expect(walker.global?.length).toBeGreaterThan(10);
    expect(walker.ended).toBe(true);
  });
});

describe('BlockWalker: the end of the bytes', () => {
  const blocks = [{ code: 'OB', name: 'First' }];

  it('takes a bare eight-byte ENDB as the end only once told the bytes are over', () => {
    const walker = walkWhole(buildBlend({ blocks, shortEnd: true }));
    expect(walker.ended).toBe(false);
    walker.finish();
    expect(walker.ended).toBe(true);
    expect(walker.blocks).toBe(3);
  });

  it('finds it however the bytes arrive', () => {
    const next = random(11);
    const walker = walkPieces(buildBlend({ blocks, shortEnd: true }), next);
    walker.finish();
    expect(walker.ended).toBe(true);
  });

  it('does not take a header that is merely cut short for the end', () => {
    const whole = buildBlend({ blocks, end: false });
    const walker = walkWhole(whole);
    walker.finish();
    expect(walker.ended).toBe(false);
    const half = walkWhole(buildBlend({ blocks, shortEnd: true }).subarray(0, -4));
    half.finish();
    expect(half.ended).toBe(false);
  });

  it('ignores finish once the walk is over', () => {
    const walker = walkWhole(buildBlend({ blocks }));
    const before = summary(walker);
    walker.finish();
    expect(summary(walker)).toEqual(before);
  });
});

describe('BlockWalker: saved-from-library blocks and scenes', () => {
  it('keeps the library address and counts the blocks that name it', () => {
    const walker = walkWhole(
      buildBlend({
        blocks: [
          { code: 'LI', path: '//a.blend', address: 0xabc0n },
          { code: 'OB', name: 'One', lib: 0xabc0n },
          { code: 'OB', name: 'Two', lib: 0xabc0n },
        ],
      }),
    );
    expect(walker.ids[0].address).toBe(0xabc0n);
    expect(walker.libraryRefs.get(0xabc0n)).toBe(2);
  });

  it('follows no more than MAX_LIBRARY_REFS distinct libraries', () => {
    const blocks = Array.from({ length: MAX_LIBRARY_REFS + 10 }, (_, i) => ({
      code: 'MA',
      lib: BigInt(i + 1),
    }));
    const walker = walkWhole(buildBlend({ blocks }));
    expect(walker.libraryRefs.size).toBe(MAX_LIBRARY_REFS);
  });

  it('keeps more of the first MAX_SCENES scenes than of any other block', () => {
    const blocks = Array.from({ length: MAX_SCENES + 2 }, () => ({ code: 'SC', padding: 6000 }));
    const walker = walkWhole(buildBlend({ blocks }));
    const scenes = walker.ids.filter((k) => k.code === 'SC');
    expect(scenes).toHaveLength(MAX_SCENES + 2);
    expect(scenes[0].data.length).toBe(KEEP_SCENE);
    expect(scenes[MAX_SCENES].data.length).toBe(KEEP_ID);
  });
});

describe('unpackBlend: a Zstandard file over its budget', () => {
  // Two frames of 64 unpacked bytes, each saying so in its header, and a budget of 96.
  const bytes = buildBlend({ blocks: [{ code: 'OB', name: 'Cube' }], end: false }).subarray(0, 128);
  const packed = zstdBlend(bytes, { frameSize: 64, declareSize: true });

  it('hands over the frames that fit, and stops before the one that does not', async () => {
    const walker = new BlockWalker();
    const result = await unpackBlend(bytesSource(packed), walker, 96);
    expect(result.compression).toBe('zstd');
    expect(result.unpacked).toBe(64);
    expect(result.problem).toBe(TOO_BIG);
    expect(walker.header?.fileVersion).toBe(405);
    expect(walker.blocks).toBe(1);
  });

  it('reads the whole file when the budget allows', async () => {
    const walker = new BlockWalker();
    const result = await unpackBlend(bytesSource(packed), walker, 128);
    expect(result.unpacked).toBe(128);
    expect(result.problem).toBeUndefined();
  });

  it('stops at the budget when the frames do not say how big they are', async () => {
    const walker = new BlockWalker();
    const plainFrames = zstdBlend(bytes, { frameSize: 64 });
    const result = await unpackBlend(bytesSource(plainFrames), walker, 96);
    expect(result.problem).toBe(TOO_BIG);
    expect(walker.header).toBeDefined();
  });
});
