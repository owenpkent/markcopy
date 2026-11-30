// @vitest-environment node
import { unzlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { bytesSource } from '../../src/binary/reader';
import {
  BlendError,
  readBlend,
  versionText,
  type BlendInfo,
  type BlendThumbnail,
} from '../../src/blend';
import {
  CUT_SHORT,
  MAX_LIBRARIES,
  MAX_MESHES,
  MAX_NAMES,
  NO_STRUCTS,
  THUMBNAIL_DAMAGED,
  THUMBNAIL_TOO_BIG,
} from '../../src/blend/read';
import { BIG_ENDIAN, MAX_KEPT_PER_CODE, MAX_SCENES, NOT_BLEND } from '../../src/blend/walk';
import {
  buildBlend,
  filler,
  gzipBlend,
  OLD_NAMES,
  zstdBlend,
  type BlendLayout,
  type BlendSpec,
} from './fixture';

const read = (bytes: Uint8Array): Promise<BlendInfo> => readBlend(bytesSource(bytes));

/** The pixels of a PNG this code wrote: width, height and RGBA rows, top row first. */
function decodePng(png: Uint8Array): { width: number; height: number; rows: number[][] } {
  expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(png.buffer, png.byteOffset, png.length);
  let at = 8;
  let width = 0;
  let height = 0;
  const idat: Uint8Array[] = [];
  while (at < png.length) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
    } else if (type === 'IDAT') {
      idat.push(body);
    }
    at += 12 + length;
  }
  const joined = new Uint8Array(idat.reduce((total, part) => total + part.length, 0));
  let fill = 0;
  for (const part of idat) {
    joined.set(part, fill);
    fill += part.length;
  }
  const raw = unzlibSync(joined);
  const stride = width * 4 + 1;
  const rows: number[][] = [];
  for (let y = 0; y < height; y++) {
    // Each row starts with its filter byte, which must be "none".
    expect(raw[y * stride]).toBe(0);
    rows.push(Array.from(raw.subarray(y * stride + 1, (y + 1) * stride)));
  }
  return { width, height, rows };
}

describe('versionText', () => {
  it('keeps the two-digit minor of 2.x', () => {
    expect(versionText(248)).toBe('2.48');
    expect(versionText(280)).toBe('2.80');
    expect(versionText(293)).toBe('2.93');
  });

  it('drops the leading zero of the minor from 3.0 on', () => {
    expect(versionText(300)).toBe('3.0');
    expect(versionText(305)).toBe('3.5');
    expect(versionText(405)).toBe('4.5');
    expect(versionText(501)).toBe('5.1');
  });
});

describe('readBlend: the header facts', () => {
  const cases: [BlendLayout, Partial<BlendInfo>][] = [
    ['legacy64', { version: '4.5', fileVersion: 405, pointerSize: 8, layout: 'legacy' }],
    ['legacy32', { version: '2.49', fileVersion: 249, pointerSize: 4, layout: 'legacy' }],
    ['large', { version: '5.1', fileVersion: 501, pointerSize: 8, layout: 'large' }],
  ];
  for (const [layout, expected] of cases) {
    it(`reads a ${layout} file`, async () => {
      const info = await read(buildBlend({ layout, blocks: [{ code: 'OB', name: 'Cube' }] }));
      expect(info).toMatchObject({
        ...expected,
        compression: 'none',
        complete: true,
        warnings: [],
      });
      expect(info.unpackedSize).toBeUndefined();
      expect(info.kinds).toEqual([{ code: 'OB', label: 'Objects', count: 1, names: ['Cube'] }]);
      // OB, DNA1 and ENDB.
      expect(info.blocks).toBe(3);
    });
  }

  it('reads the names of a 32-bit file through its own pointer size', async () => {
    const info = await read(
      buildBlend({
        layout: 'legacy32',
        blocks: [{ code: 'ME', name: 'Old', vertices: 5, edges: 8, faces: 4 }],
      }),
    );
    expect(info.meshes).toEqual([{ name: 'Old', vertices: 5, edges: 8, faces: 4 }]);
  });

  it('reads a long name from the large layout, whose name field is longer', async () => {
    const name = 'N'.repeat(200);
    const info = await read(buildBlend({ layout: 'large', blocks: [{ code: 'OB', name }] }));
    expect(info.kinds[0].names).toEqual([name]);
  });
});

describe('readBlend: the global block', () => {
  it('reads the subversion, build hash, build date and saved path', async () => {
    const info = await read(
      buildBlend({
        global: {
          subversion: 7,
          buildHash: 'a1b2c3d4e5f6',
          buildTimestamp: 1700000000n,
          savedPath: 'C:\\art\\cube.blend',
        },
      }),
    );
    expect(info.subversion).toBe(7);
    expect(info.buildHash).toBe('a1b2c3d4e5f6');
    expect(info.buildDate).toBe('2023-11-14');
    expect(info.savedAs).toBe('C:\\art\\cube.blend');
  });

  it('reads the saved path from the older field name', async () => {
    const info = await read(
      buildBlend({
        names: OLD_NAMES,
        global: { savedPath: '/home/a/old.blend' },
      }),
    );
    expect(info.savedAs).toBe('/home/a/old.blend');
  });

  it('leaves out what the block does not state', async () => {
    const info = await read(buildBlend({ global: { subversion: 0, buildTimestamp: 0n } }));
    expect(info.subversion).toBe(0);
    expect(info.buildHash).toBeUndefined();
    expect(info.buildDate).toBeUndefined();
    expect(info.savedAs).toBeUndefined();
  });

  it('refuses a build date past the year 3000', async () => {
    const info = await read(buildBlend({ global: { buildTimestamp: 40000000000n } }));
    expect(info.buildDate).toBeUndefined();
  });

  it('shows nothing of the block when the file has no struct table', async () => {
    const info = await read(
      buildBlend({ dna: false, global: { subversion: 7, buildHash: 'abc' } }),
    );
    expect(info.subversion).toBeUndefined();
    expect(info.buildHash).toBeUndefined();
  });

  it('reads the render info of each scene', async () => {
    const info = await read(
      buildBlend({
        scenes: [
          { name: 'Scene', start: 1, end: 250 },
          { name: 'Second', start: -10, end: 0 },
        ],
      }),
    );
    expect(info.scenes).toEqual([
      { name: 'Scene', startFrame: 1, endFrame: 250 },
      { name: 'Second', startFrame: -10, endFrame: 0 },
    ]);
  });
});

describe('readBlend: scenes read from their own blocks', () => {
  const scene = (name: string, start: number, end: number) => ({
    code: 'SC',
    name,
    frames: [start, end] as [number, number],
  });

  it('lists a second scene that has no render-info block, with its own frame range', async () => {
    // Blender writes the render info for the current scene only, so Alternate has none.
    const info = await read(
      buildBlend({
        scenes: [{ name: 'Primary', start: 1, end: 250 }],
        blocks: [scene('Primary', 1, 250), scene('Alternate', 7, 17)],
      }),
    );
    expect(info.scenes).toEqual([
      { name: 'Primary', startFrame: 1, endFrame: 250 },
      { name: 'Alternate', startFrame: 7, endFrame: 17 },
    ]);
    expect(info.kinds.find((k) => k.code === 'SC')?.count).toBe(2);
  });

  it.each(['legacy64', 'legacy32', 'large'] as BlendLayout[])(
    'reads scenes from a %s file',
    async (layout) => {
      const info = await read(buildBlend({ layout, blocks: [scene('Only', -5, 40)] }));
      expect(info.scenes).toEqual([{ name: 'Only', startFrame: -5, endFrame: 40 }]);
    },
  );

  it('prefers the scene block to the render info of the same name', async () => {
    const info = await read(
      buildBlend({
        scenes: [{ name: 'Scene', start: 99, end: 100 }],
        blocks: [scene('Scene', 1, 24)],
      }),
    );
    expect(info.scenes).toEqual([{ name: 'Scene', startFrame: 1, endFrame: 24 }]);
  });

  it('falls back to the render info for a scene it could not read, and without a struct table', async () => {
    const info = await read(
      buildBlend({
        scenes: [
          { name: 'Gone', start: 3, end: 9 },
          { name: 'Kept', start: 1, end: 2 },
        ],
        blocks: [scene('Kept', 1, 2)],
      }),
    );
    expect(info.scenes).toEqual([
      { name: 'Kept', startFrame: 1, endFrame: 2 },
      { name: 'Gone', startFrame: 3, endFrame: 9 },
    ]);
    const noTable = await read(
      buildBlend({
        scenes: [{ name: 'Current', start: 5, end: 6 }],
        blocks: [scene('Current', 5, 6), scene('Other', 7, 8)],
        dna: false,
      }),
    );
    expect(noTable.scenes).toEqual([{ name: 'Current', startFrame: 5, endFrame: 6 }]);
  });

  it('does not list a scene that lives in a library as one of this file', async () => {
    const info = await read(
      buildBlend({
        blocks: [scene('Local', 1, 10), { ...scene('Linked', 50, 60), lib: 0x5000n }],
      }),
    );
    expect(info.scenes).toEqual([{ name: 'Local', startFrame: 1, endFrame: 10 }]);
  });

  it('cleans a scene name taken from its block', async () => {
    const info = await read(buildBlend({ blocks: [scene('Sc\u202ee\u0007ne', 1, 2)] }));
    expect(info.scenes).toHaveLength(1);
    expect(info.scenes[0].name).not.toContain('\u202e');
    expect(info.scenes[0].name).not.toContain('\u0007');
  });

  it('lists at most MAX_SCENES, whatever the file holds', async () => {
    const many = Array.from({ length: MAX_SCENES + 30 }, (_, i) => scene(`S${i}`, i, i + 1));
    const info = await read(buildBlend({ blocks: many }));
    expect(info.scenes).toHaveLength(MAX_SCENES);
    expect(info.kinds.find((k) => k.code === 'SC')?.count).toBe(MAX_SCENES + 30);
    // And says how many there are, so the list can say it is not all of them.
    expect(info.sceneCount).toBe(MAX_SCENES + 30);
  });

  // The scene a file was saved on is the one with a render summary. Listed
  // last among more scenes than fit, it was the one left out.
  it('keeps the scene the file was saved on when there are more scenes than it lists', async () => {
    const others = Array.from({ length: MAX_SCENES }, (_, i) => scene(`S${i}`, i, i + 1));
    const info = await read(
      buildBlend({
        scenes: [{ name: 'ZActive', start: 7, end: 17 }],
        blocks: [...others, scene('ZActive', 7, 17)],
      }),
    );
    expect(info.scenes).toHaveLength(MAX_SCENES);
    expect(info.scenes.at(-1)).toEqual({ name: 'ZActive', startFrame: 7, endFrame: 17 });
    expect(info.scenes.at(-2)?.name).toBe(`S${MAX_SCENES - 2}`);
    expect(info.sceneCount).toBe(MAX_SCENES + 1);
  });

  // Two scenes with render summaries at the very end of a file with more
  // scenes than fit: the saved scene and one set to render in the background.
  it('keeps every scene with a render summary when the list is full, not only the last', async () => {
    const others = Array.from({ length: MAX_SCENES - 1 }, (_, i) => scene(`S${i}`, i, i + 1));
    const info = await read(
      buildBlend({
        scenes: [
          { name: 'Saved', start: 3, end: 4 },
          { name: 'Background', start: 5, end: 6 },
        ],
        blocks: [...others, scene('Saved', 30, 40), scene('Background', 50, 60)],
      }),
    );
    expect(info.scenes).toHaveLength(MAX_SCENES);
    // The scene's own block wins over its summary for the range...
    expect(info.scenes).toContainEqual({ name: 'Saved', startFrame: 30, endFrame: 40 });
    // ...where the walker kept enough of it. Past the first MAX_SCENES blocks it
    // keeps less of each, short of the range, and the summary stands in.
    expect(info.scenes).toContainEqual({ name: 'Background', startFrame: 5, endFrame: 6 });
    expect(info.sceneCount).toBe(MAX_SCENES + 1);
  });

  it('counts a linked scene that comes after the list has filled as linked, not as one more', async () => {
    const locals = Array.from({ length: MAX_SCENES }, (_, i) => scene(`S${i}`, i, i + 1));
    const info = await read(
      buildBlend({ blocks: [...locals, { ...scene('Packed', 1, 2), lib: 0x5000n }] }),
    );
    expect(info.scenes).toHaveLength(MAX_SCENES);
    expect(info.sceneCount).toBe(MAX_SCENES);
  });

  it('counts only the scenes of the file own, and no more than it lists when all fit', async () => {
    const info = await read(
      buildBlend({
        blocks: [scene('Local', 1, 10), { ...scene('Linked', 50, 60), lib: 0x5000n }],
      }),
    );
    expect(info.scenes).toHaveLength(1);
    expect(info.sceneCount).toBe(1);
  });
});

describe('readBlend: what the file holds', () => {
  it('lists each type with its names in file order, and the types in the table order', async () => {
    const info = await read(
      buildBlend({
        blocks: [
          { code: 'MA', name: 'Steel' },
          { code: 'OB', name: 'Zed' },
          { code: 'ZZ', name: 'Odd' },
          { code: 'OB', name: 'Alpha' },
          { code: 'ME', name: 'Mesh' },
          { code: 'OB', name: '' },
        ],
      }),
    );
    expect(info.kinds).toEqual([
      // The unnamed object is counted and has no name to list.
      { code: 'OB', label: 'Objects', count: 3, names: ['Zed', 'Alpha'] },
      { code: 'ME', label: 'Meshes', count: 1, names: ['Mesh'] },
      { code: 'MA', label: 'Materials', count: 1, names: ['Steel'] },
      { code: 'ZZ', label: 'ZZ', count: 1, names: ['Odd'] },
    ]);
  });

  it('caps the names listed for a type at MAX_NAMES and still counts them all', async () => {
    const blocks = Array.from({ length: MAX_NAMES + 5 }, (_, i) => ({
      code: 'OB',
      name: `Object${i}`,
    }));
    const info = await read(buildBlend({ blocks }));
    const [objects] = info.kinds;
    expect(objects.count).toBe(MAX_NAMES + 5);
    expect(objects.names).toHaveLength(MAX_NAMES);
    expect(objects.names[0]).toBe('Object0');
    expect(objects.names[MAX_NAMES - 1]).toBe(`Object${MAX_NAMES - 1}`);
  });

  it('counts a type with no readable names', async () => {
    const info = await read(buildBlend({ dna: false, blocks: [{ code: 'OB' }, { code: 'OB' }] }));
    expect(info.kinds).toEqual([{ code: 'OB', label: 'Objects', count: 2, names: [] }]);
  });

  it('cleans control characters, direction overrides and bad UTF-8 out of names', async () => {
    // "Cube", a right-to-left override (E2 80 AE), a bell, "x", and a byte UTF-8 cannot start with.
    const name = Uint8Array.of(0x43, 0x75, 0x62, 0x65, 0xe2, 0x80, 0xae, 0x07, 0x78, 0xff);
    const info = await read(buildBlend({ blocks: [{ code: 'OB', name }] }));
    expect(info.kinds[0].names).toEqual(['Cubex\uFFFD']);
  });

  it('reads a non-ASCII name as UTF-8', async () => {
    const info = await read(buildBlend({ blocks: [{ code: 'OB', name: 'Würfel' }] }));
    expect(info.kinds[0].names).toEqual(['Würfel']);
  });
});

describe('readBlend: meshes', () => {
  const blocks = [
    { code: 'ME', name: 'Cube', vertices: 8, edges: 12, faces: 6 },
    { code: 'ME', name: 'Plane', vertices: 4, edges: 4, faces: 1 },
  ];

  it('reads the counts under the names Blender 3.6 and later use', async () => {
    const info = await read(buildBlend({ blocks }));
    expect(info.meshes).toEqual([
      { name: 'Cube', vertices: 8, edges: 12, faces: 6 },
      { name: 'Plane', vertices: 4, edges: 4, faces: 1 },
    ]);
    expect(info.meshCount).toBe(2);
  });

  it('reads the counts under the names of 2.8 to 3.5', async () => {
    const info = await read(buildBlend({ names: OLD_NAMES, blocks }));
    expect(info.meshes[0]).toEqual({ name: 'Cube', vertices: 8, edges: 12, faces: 6 });
  });

  it('reads the face count from totface, which 2.7x files use', async () => {
    const info = await read(buildBlend({ names: { ...OLD_NAMES, faces: 'totface' }, blocks }));
    expect(info.meshes[1]).toEqual({ name: 'Plane', vertices: 4, edges: 4, faces: 1 });
  });

  it('lists at most MAX_MESHES and says how many there are', async () => {
    const many = Array.from({ length: MAX_MESHES + 10 }, (_, i) => ({
      code: 'ME',
      name: `M${i}`,
      vertices: i,
    }));
    const info = await read(buildBlend({ blocks: many }));
    expect(info.meshes).toHaveLength(MAX_MESHES);
    expect(info.meshCount).toBe(MAX_MESHES + 10);
    expect(info.meshes[7]).toEqual({ name: 'M7', vertices: 7, edges: 0, faces: 0 });
  });

  it('lists no meshes without a struct table, but still counts them', async () => {
    const info = await read(buildBlend({ dna: false, blocks }));
    expect(info.meshes).toEqual([]);
    expect(info.meshCount).toBe(2);
  });
});

describe('readBlend: libraries', () => {
  it('lists each library with the data-blocks linked from it', async () => {
    const info = await read(
      buildBlend({
        blocks: [
          { code: 'LI', path: '//assets/rock.blend', linked: 3 },
          { code: 'OB', name: 'Local' },
          { code: 'LI', path: '/abs/tree.blend', linked: 1 },
          { code: 'LI', path: '//none.blend' },
        ],
      }),
    );
    expect(info.libraries).toEqual([
      { path: '//assets/rock.blend', linked: 3 },
      { path: '/abs/tree.blend', linked: 1 },
      { path: '//none.blend', linked: 0 },
    ]);
    expect(info.kinds.find((k) => k.code === 'ID')?.count).toBe(4);
  });

  it('counts the data-blocks saved from a library, which are whole blocks and not placeholders', async () => {
    // A packed library's mesh and object are ordinary blocks that name the library in their ID.
    const lib = 0x7f00n;
    const info = await read(
      buildBlend({
        blocks: [
          { code: 'OB', name: 'Local' },
          { code: 'ME', name: 'Mesh', vertices: 3, lib },
          { code: 'OB', name: 'Packed', lib },
          { code: 'MA', name: 'Elsewhere', lib: 0x9999n },
          { code: 'LI', path: '//packed.blend', address: lib, linked: 1 },
        ],
      }),
    );
    expect(info.libraries).toEqual([{ path: '//packed.blend', linked: 3 }]);
  });

  // Packing gives Blender two records for one library file: the library, and
  // an archive holding what was packed from it, which points back at it.
  it('folds a packed archive into the row of the library it was packed from', async () => {
    const source = 0x4100n;
    const archive = 0x4200n;
    const info = await read(
      buildBlend({
        blocks: [
          { code: 'LI', path: '//library.blend', address: source, linked: 1 },
          { code: 'LI', path: '//library.blend', address: archive, archiveOf: source },
          { code: 'ME', name: 'Cube', vertices: 8, lib: archive },
          { code: 'OB', name: 'Cube', lib: archive },
          { code: 'LI', path: '//other.blend', address: 0x4300n, linked: 2 },
        ],
      }),
    );
    expect(info.libraries).toEqual([
      { path: '//library.blend', linked: 1, packed: 2 },
      { path: '//other.blend', linked: 2 },
    ]);
  });

  // Each source and its archive are two records and one row. The cap is on rows.
  it('applies the library limit to rows, after each archive is folded into its source', async () => {
    const pairs = (count: number) =>
      Array.from({ length: count }, (_, i) => {
        const source = BigInt(0x10000 + i * 0x100);
        const archive = source + 0x80n;
        return [
          { code: 'LI', path: `//lib${i}.blend`, address: source, linked: 1 },
          { code: 'LI', path: `//lib${i}.blend`, address: archive, archiveOf: source },
          { code: 'ME', name: `M${i}`, vertices: 3, lib: archive },
        ];
      }).flat();
    const fits = await read(buildBlend({ blocks: pairs(101) }));
    expect(fits.libraries).toHaveLength(101);
    expect(fits.libraries.at(-1)).toEqual({ path: '//lib100.blend', linked: 1, packed: 1 });

    const over = await read(buildBlend({ blocks: pairs(MAX_LIBRARIES + 1) }));
    expect(over.libraries).toHaveLength(MAX_LIBRARIES);
    expect(over.libraries.every((library) => library.packed === 1)).toBe(true);
  });

  it('gives an archive whose source library is not in the file a row of its own', async () => {
    const info = await read(
      buildBlend({
        blocks: [
          { code: 'LI', path: '//gone.blend', address: 0x4200n, archiveOf: 0x9900n },
          { code: 'ME', name: 'Cube', vertices: 8, lib: 0x4200n },
        ],
      }),
    );
    expect(info.libraries).toEqual([{ path: '//gone.blend', linked: 0, packed: 1 }]);
  });

  it.each(['legacy64', 'legacy32', 'large'] as BlendLayout[])(
    'attributes saved-from-library blocks to the right library in a %s file',
    async (layout) => {
      const info = await read(
        buildBlend({
          layout,
          blocks: [
            { code: 'LI', path: '//a.blend', address: 0x1100n },
            { code: 'LI', path: '//b.blend', address: 0x2200n },
            { code: 'OB', name: 'A1', lib: 0x1100n },
            { code: 'OB', name: 'B1', lib: 0x2200n },
            { code: 'OB', name: 'B2', lib: 0x2200n },
          ],
        }),
      );
      expect(info.libraries).toEqual([
        { path: '//a.blend', linked: 1 },
        { path: '//b.blend', linked: 2 },
      ]);
    },
  );

  it('counts saved-from-library blocks past the per-type cap on kept blocks', async () => {
    const extra = 40;
    const blocks = [
      { code: 'LI', path: '//big.blend', address: 0x4400n },
      ...Array.from({ length: MAX_KEPT_PER_CODE + extra }, () => ({
        code: 'MA',
        name: 'M',
        lib: 0x4400n,
      })),
    ];
    const info = await read(buildBlend({ blocks }));
    expect(info.libraries).toEqual([{ path: '//big.blend', linked: MAX_KEPT_PER_CODE + extra }]);
  });

  it('counts no block that names no library, or one this file does not hold', async () => {
    const info = await read(
      buildBlend({
        blocks: [
          { code: 'LI', path: '//lib.blend', address: 0x5500n },
          { code: 'OB', name: 'Local' },
          { code: 'OB', name: 'Stray', lib: 0x5501n },
        ],
      }),
    );
    expect(info.libraries).toEqual([{ path: '//lib.blend', linked: 0 }]);
  });

  it('reads the path from the older field name', async () => {
    const info = await read(
      buildBlend({
        names: OLD_NAMES,
        blocks: [{ code: 'LI', path: '//old.blend', linked: 2 }],
      }),
    );
    expect(info.libraries).toEqual([{ path: '//old.blend', linked: 2 }]);
  });

  it('lists at most MAX_LIBRARIES', async () => {
    const blocks = Array.from({ length: MAX_LIBRARIES + 3 }, (_, i) => ({
      code: 'LI',
      path: `//l${i}.blend`,
    }));
    const info = await read(buildBlend({ blocks }));
    expect(info.libraries).toHaveLength(MAX_LIBRARIES);
  });
});

describe('readBlend: file paths', () => {
  it('lists the path of an image, with the name of the block that holds it', async () => {
    const info = await read(
      buildBlend({ blocks: [{ code: 'IM', name: 'Brick', path: '//textures/brick.png' }] }),
    );
    expect(info.paths).toEqual([{ kind: 'Image', name: 'Brick', path: '//textures/brick.png' }]);
  });

  it('reads the path from "name", where Blender before 2.9 kept it', async () => {
    const info = await read(
      buildBlend({
        names: OLD_NAMES,
        blocks: [
          { code: 'IM', name: 'Old', path: '//old.png' },
          { code: 'SO', struct: 'Image', name: 'Clap', path: '//clap.wav' },
        ],
      }),
    );
    expect(info.paths).toEqual([
      { kind: 'Image', name: 'Old', path: '//old.png' },
      { kind: 'Sound', name: 'Clap', path: '//clap.wav' },
    ]);
  });

  it('does not take "name" for a path in a type that never kept one there', async () => {
    const info = await read(
      buildBlend({
        names: OLD_NAMES,
        blocks: [{ code: 'MA', struct: 'Image', name: 'Steel', path: 'looks like a path' }],
      }),
    );
    expect(info.paths).toEqual([]);
  });

  it('names a type it has no label for by its code', async () => {
    const info = await read(
      buildBlend({ blocks: [{ code: 'ZZ', struct: 'Image', name: 'X', path: '//x.dat' }] }),
    );
    expect(info.paths).toEqual([{ kind: 'ZZ', name: 'X', path: '//x.dat' }]);
  });

  it('ignores a "filepath" that is a pointer, not a string', async () => {
    const info = await read(
      buildBlend({
        names: { imagePath: 'pointer' },
        blocks: [{ code: 'IM', name: 'Pointed' }],
      }),
    );
    expect(info.paths).toEqual([]);
  });

  it('skips a block whose path is empty', async () => {
    const info = await read(buildBlend({ blocks: [{ code: 'IM', name: 'Generated' }] }));
    expect(info.paths).toEqual([]);
    expect(info.kinds).toEqual([{ code: 'IM', label: 'Images', count: 1, names: ['Generated'] }]);
  });
});

describe('readBlend: the thumbnail', () => {
  it('turns the stored bottom-up rows upright and writes a PNG', async () => {
    // Three columns, two rows, stored bottom row first: the first stored row is red, the last green.
    const red = [255, 0, 0, 255];
    const green = [0, 255, 0, 255];
    const stored = Uint8Array.from([...red, ...red, ...red, ...green, ...green, ...green]);
    const info = await read(buildBlend({ thumbnail: { width: 3, height: 2, pixels: stored } }));
    const thumbnail = info.thumbnail as BlendThumbnail;
    expect(thumbnail.width).toBe(3);
    expect(thumbnail.height).toBe(2);
    const png = decodePng(thumbnail.png);
    expect([png.width, png.height]).toEqual([3, 2]);
    // The top row of the picture is the row stored last.
    expect(png.rows[0]).toEqual([...green, ...green, ...green]);
    expect(png.rows[1]).toEqual([...red, ...red, ...red]);
  });

  it('reads a 128 by 128 thumbnail whole, every row where it belongs', async () => {
    const info = await read(buildBlend({ thumbnail: { width: 128, height: 128 } }));
    const png = decodePng((info.thumbnail as BlendThumbnail).png);
    // The fixture writes the stored row number in red.
    for (let y = 0; y < 128; y++) {
      expect(png.rows[y][0], `row ${y}`).toBe(127 - y);
    }
  });

  it('has no thumbnail when the file saved none', async () => {
    const info = await read(buildBlend());
    expect(info.thumbnail).toBeUndefined();
    expect(info.warnings).toEqual([]);
  });

  it('warns that a thumbnail with an impossible size is damaged', async () => {
    const sizes: [number, number, number][] = [
      [0, 5, 0],
      [5, 0, 0],
      [-3, 4, 0],
      [513, 1, 513 * 4],
      [1, 513, 513 * 4],
    ];
    for (const [width, height, bytes] of sizes) {
      const info = await read(
        buildBlend({ thumbnail: { width, height, pixels: new Uint8Array(bytes) } }),
      );
      expect(info.thumbnail, `${width}x${height}`).toBeUndefined();
      expect(info.warnings, `${width}x${height}`).toEqual([THUMBNAIL_DAMAGED]);
    }
  });

  it('warns that a thumbnail with too few pixels is damaged', async () => {
    const info = await read(
      buildBlend({ thumbnail: { width: 4, height: 4, pixels: new Uint8Array(20) } }),
    );
    expect(info.thumbnail).toBeUndefined();
    expect(info.warnings).toEqual([THUMBNAIL_DAMAGED]);
  });

  it('warns that a thumbnail larger than it shows was left out, and reads on', async () => {
    const info = await read(
      buildBlend({
        thumbnail: { width: 600, height: 600 },
        blocks: [{ code: 'OB', name: 'After' }],
      }),
    );
    expect(info.thumbnail).toBeUndefined();
    expect(info.warnings).toEqual([THUMBNAIL_TOO_BIG]);
    expect(info.kinds[0].names).toEqual(['After']);
  });
});

describe('readBlend: files that end early or lack a table', () => {
  const blocks = [
    { code: 'OB', name: 'First' },
    filler(3000),
    { code: 'ME', name: 'Second', vertices: 3 },
  ];

  it('reports a file with no end marker as partial, and still reads its names', async () => {
    const info = await read(buildBlend({ blocks, end: false }));
    expect(info.complete).toBe(false);
    expect(info.warnings).toEqual([`Only part of this file was read: ${CUT_SHORT}`]);
    expect(info.kinds.map((k) => [k.code, k.names])).toEqual([
      ['OB', ['First']],
      ['ME', ['Second']],
    ]);
  });

  it('reports a file cut off in a block, with the blocks before it counted', async () => {
    const whole = buildBlend({ blocks });
    const info = await read(whole.subarray(0, whole.length - 200));
    expect(info.complete).toBe(false);
    expect(info.warnings[0]).toBe(`Only part of this file was read: ${CUT_SHORT}`);
    // The struct table is the last block, so a cut file has none to name things with.
    expect(info.warnings).toContain(NO_STRUCTS);
    expect(info.kinds.map((k) => [k.code, k.count, k.names])).toEqual([
      ['OB', 1, []],
      ['ME', 1, []],
    ]);
  });

  describe('the eight-byte end marker of old files', () => {
    it.each(['legacy64', 'legacy32'] as BlendLayout[])(
      'ends a %s file that closes with ENDB and a four-byte length',
      async (layout) => {
        const info = await read(buildBlend({ layout, blocks, shortEnd: true }));
        expect(info.complete).toBe(true);
        expect(info.warnings).toEqual([]);
        expect(info.kinds.map((k) => k.code)).toEqual(['OB', 'ME']);
      },
    );

    it('reads a compressed file that closes the same way', async () => {
      const info = await read(gzipBlend(buildBlend({ blocks, shortEnd: true })));
      expect(info.complete).toBe(true);
      expect(info.warnings).toEqual([]);
    });

    it('still reports a file cut inside the marker, or inside any other header', async () => {
      const whole = buildBlend({ blocks, shortEnd: true });
      const cutMarker = await read(whole.subarray(0, whole.length - 4));
      expect(cutMarker.complete).toBe(false);
      expect(cutMarker.warnings[0]).toBe(`Only part of this file was read: ${CUT_SHORT}`);
      const cutHeader = await read(buildBlend({ blocks, end: false, truncateAt: 12 + 24 + 5 }));
      expect(cutHeader.complete).toBe(false);
      expect(cutHeader.warnings[0]).toBe(`Only part of this file was read: ${CUT_SHORT}`);
    });

    it('does not take eight bytes of something else for the marker', async () => {
      const whole = buildBlend({ blocks, shortEnd: true });
      const other = Uint8Array.from(whole);
      other.set([0x45, 0x4e, 0x44, 0x58], other.length - 8);
      expect((await read(other)).complete).toBe(false);
    });

    it('leaves a large-layout file without its full end block incomplete', async () => {
      const info = await read(buildBlend({ layout: 'large', blocks, shortEnd: true }));
      expect(info.complete).toBe(false);
    });
  });

  it('reports a file cut off inside its header, as not a Blender file', async () => {
    await expect(read(buildBlend({ truncateAt: 5 }))).rejects.toThrow(NOT_BLEND);
  });

  it('says only that the table could not be read, for a file without one', async () => {
    const info = await read(buildBlend({ blocks, dna: false }));
    expect(info.complete).toBe(true);
    expect(info.warnings).toEqual([NO_STRUCTS]);
    expect(info.meshes).toEqual([]);
    expect(info.kinds.map((k) => [k.code, k.count, k.names])).toEqual([
      ['OB', 1, []],
      ['ME', 1, []],
    ]);
  });

  it('says the table could not be read when it is damaged', async () => {
    const info = await read(
      buildBlend({
        blocks,
        corrupt: (bytes) => {
          const at = Buffer.from(bytes).indexOf('SDNA');
          bytes[at] = 0x58;
        },
      }),
    );
    expect(info.warnings).toEqual([NO_STRUCTS]);
  });

  it('puts the stopping reason of a damaged block in the warning', async () => {
    const info = await read(
      buildBlend({
        blocks: [
          { code: 'OB', name: 'Kept' },
          { code: 'ME', declaredLength: -1 },
        ],
      }),
    );
    expect(info.complete).toBe(false);
    expect(info.warnings[0]).toMatch(/^Only part of this file was read: one of its blocks/);
    expect(info.kinds.map((k) => k.code)).toEqual(['OB']);
  });
});

describe('readBlend: compressed files', () => {
  const spec: BlendSpec = {
    scenes: [{ name: 'Scene', start: 1, end: 100 }],
    thumbnail: { width: 8, height: 8 },
    global: { subversion: 2, buildHash: 'deadbeef', buildTimestamp: 1700000000n },
    blocks: [
      { code: 'OB', name: 'Cube' },
      { code: 'ME', name: 'CubeMesh', vertices: 8, edges: 12, faces: 6 },
      filler(60_000),
      { code: 'IM', name: 'Tex', path: '//t.png' },
      { code: 'LI', path: '//lib.blend', linked: 2 },
    ],
  };
  const plainBytes = buildBlend(spec);

  /** Everything but how the bytes were stored. */
  const content = (info: BlendInfo) => {
    const { compression, unpackedSize, ...rest } = info;
    void compression;
    void unpackedSize;
    return rest;
  };

  it('reads a gzip file as it reads the plain one', async () => {
    const plain = await read(plainBytes);
    const info = await read(gzipBlend(plainBytes));
    expect(info.compression).toBe('gzip');
    expect(info.unpackedSize).toBe(plainBytes.length);
    expect(content(info)).toEqual(content(plain));
    expect(plain.complete).toBe(true);
    expect(plain.libraries).toEqual([{ path: '//lib.blend', linked: 2 }]);
  });

  it('reads a Zstandard file as it reads the plain one', async () => {
    const plain = await read(plainBytes);
    const info = await read(zstdBlend(plainBytes));
    expect(info.compression).toBe('zstd');
    expect(info.unpackedSize).toBe(plainBytes.length);
    expect(content(info)).toEqual(content(plain));
  });

  it('reads Zstandard in more than sixteen frames and a seek table, as Blender writes it', async () => {
    const plain = await read(plainBytes);
    const packed = zstdBlend(plainBytes, { frameSize: 2048, seekTable: true });
    // At least twenty-nine data frames and the seek table after them.
    expect(Math.ceil(plainBytes.length / 2048)).toBeGreaterThan(16);
    const info = await read(packed);
    expect(info.compression).toBe('zstd');
    expect(info.complete).toBe(true);
    expect(info.unpackedSize).toBe(plainBytes.length);
    expect(content(info)).toEqual(content(plain));
  });

  it('reads a large-layout file in Zstandard', async () => {
    const bytes = buildBlend({ ...spec, layout: 'large' });
    const info = await read(zstdBlend(bytes, { frameSize: 4096, seekTable: true }));
    expect(info.layout).toBe('large');
    expect(info.complete).toBe(true);
    expect(info.kinds.find((k) => k.code === 'OB')?.names).toEqual(['Cube']);
  });

  it('gives what came before the damage when gzip data is cut short', async () => {
    const packed = gzipBlend(plainBytes);
    const info = await read(packed.subarray(0, Math.floor(packed.length * 0.6)));
    expect(info.compression).toBe('gzip');
    expect(info.complete).toBe(false);
    expect(info.warnings[0]).toMatch(/^Only part of this file was read: /);
    expect(info.blocks).toBeGreaterThan(0);
    expect(info.kinds.length).toBeGreaterThan(0);
  });

  it('gives what came before the damage when the last Zstandard frame is cut short', async () => {
    const packed = zstdBlend(plainBytes, { frameSize: 8192 });
    const info = await read(packed.subarray(0, packed.length - 500));
    expect(info.compression).toBe('zstd');
    expect(info.complete).toBe(false);
    expect(info.warnings[0]).toMatch(/^Only part of this file was read: /);
    expect(info.kinds.map((k) => k.code)).toContain('OB');
    expect(info.unpackedSize).toBeGreaterThan(8192);
    expect(info.unpackedSize).toBeLessThan(plainBytes.length);
  });

  it('gives what the frames before a damaged one hold, with a note', async () => {
    // Each frame is checked as it is reached. The first is 4 + 2 + 3 + 8192 bytes: magic, header, one block.
    const damaged = Uint8Array.from(zstdBlend(plainBytes, { frameSize: 8192 }));
    damaged.set([0, 0, 0, 0], 8201);
    const info = await read(damaged);
    expect(info.complete).toBe(false);
    expect(info.warnings[0]).toMatch(/^Only part of this file was read: /);
    expect(info.unpackedSize).toBe(8192);
  });
});

describe('readBlend: refusals', () => {
  it('throws a BlendError for empty input', async () => {
    await expect(read(new Uint8Array(0))).rejects.toBeInstanceOf(BlendError);
    await expect(read(new Uint8Array(0))).rejects.toThrow(NOT_BLEND);
  });

  it('throws a BlendError for bytes that are not a .blend', async () => {
    const text = new TextEncoder().encode(
      'Not a Blender file, only some text that is long enough.',
    );
    await expect(read(text)).rejects.toBeInstanceOf(BlendError);
    await expect(read(text)).rejects.toThrow(NOT_BLEND);
  });

  it('throws a BlendError for a compressed file that holds something else', async () => {
    const text = new TextEncoder().encode('Plain text inside, not a Blender file at all.');
    await expect(read(gzipBlend(text))).rejects.toThrow(NOT_BLEND);
    await expect(read(zstdBlend(text))).rejects.toThrow(NOT_BLEND);
  });

  it('throws for a file saved on a big-endian machine, with the reason', async () => {
    await expect(read(buildBlend({ header: 'BLENDER-V405' }))).rejects.toThrow(BIG_ENDIAN);
  });

  it('throws for a compressed stream that is damaged from its first byte', async () => {
    const garbage = Uint8Array.of(0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
    await expect(read(garbage)).rejects.toBeInstanceOf(BlendError);
  });
});
