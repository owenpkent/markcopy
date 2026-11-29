// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  renderBlendHtml,
  THUMB_MEDIA_ID,
  type BlendInfo,
  type RenderOptions,
} from '../../src/blend';

const BASE: BlendInfo = {
  version: '4.5',
  fileVersion: 405,
  pointerSize: 8,
  layout: 'legacy',
  compression: 'none',
  scenes: [],
  sceneCount: 0,
  kinds: [],
  meshes: [],
  meshCount: 0,
  paths: [],
  libraries: [],
  blocks: 1234,
  complete: true,
  warnings: [],
};

const OPTIONS: RenderOptions = { fileName: 'cube.blend', fileSize: 2048 };

const page = (info: Partial<BlendInfo> = {}, options: Partial<RenderOptions> = {}): string =>
  renderBlendHtml({ ...BASE, ...info }, { ...OPTIONS, ...options });

/** The value cell that follows a label cell. */
function row(html: string, label: string): string | undefined {
  const match = new RegExp(`<td>${label}</td><td>([^<]*)</td>`).exec(html);
  return match?.[1];
}

const headings = (html: string): string[] =>
  [...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);

describe('renderBlendHtml: the page', () => {
  it('names the file and the version that saved it', () => {
    const html = page();
    expect(html.startsWith('<div class="mc-exe mc-blend">')).toBe(true);
    expect(html).toContain('<h1>cube.blend</h1>');
    expect(html).toContain('<p>Blender 4.5 file</p>');
  });

  it('shows only the File section for a file that holds nothing it can name', () => {
    expect(headings(page())).toEqual(['File']);
  });

  it('shows every section when there is data for each, in order', () => {
    const html = page({
      scenes: [{ name: 'Scene', startFrame: 1, endFrame: 250 }],
      kinds: [{ code: 'OB', label: 'Objects', count: 1, names: ['Cube'] }],
      meshes: [{ name: 'Cube', vertices: 8, edges: 12, faces: 6 }],
      meshCount: 1,
      libraries: [{ path: '//lib.blend', linked: 3 }],
      paths: [{ kind: 'Image', name: 'Brick', path: '//brick.png' }],
    });
    expect(headings(html)).toEqual([
      'File',
      'Scenes',
      'Contents',
      'Meshes',
      'Linked libraries',
      'File paths',
    ]);
  });

  it('leaves a section out when only its data is empty', () => {
    const html = page({ kinds: [{ code: 'OB', label: 'Objects', count: 1, names: ['Cube'] }] });
    expect(headings(html)).toEqual(['File', 'Contents']);
  });

  it('strips control characters from the file name', () => {
    expect(page({}, { fileName: 'a\u0007b‮.blend' })).toContain('<h1>ab.blend</h1>');
  });
});

describe('renderBlendHtml: the File section', () => {
  it('states the type, version, size, layout and block count', () => {
    const html = page();
    expect(row(html, 'Type')).toBe('Blender file');
    expect(row(html, 'Saved with')).toBe('Blender 4.5');
    expect(row(html, 'Size')).toBe('2.00 KB (2,048 bytes)');
    expect(row(html, 'Compression')).toBe('None');
    expect(row(html, 'Layout')).toBe('64-bit, block headers of Blender 4 and older');
    expect(row(html, 'Blocks')).toBe('1,234');
  });

  it('adds the file version and subversion when the file states one', () => {
    expect(row(page({ subversion: 3 }), 'Saved with')).toBe(
      'Blender 4.5 (file version 405, subversion 3)',
    );
    expect(row(page({ subversion: 0 }), 'Saved with')).toContain('subversion 0');
  });

  it('describes a 32-bit file and a Blender 5 file', () => {
    expect(row(page({ pointerSize: 4 }), 'Layout')).toBe(
      '32-bit, block headers of Blender 4 and older',
    );
    expect(row(page({ layout: 'large' }), 'Layout')).toBe('64-bit, Blender 5 block headers');
  });

  it('describes the compression and the unpacked size', () => {
    expect(row(page({ compression: 'gzip', unpackedSize: 1048576 }), 'Compression')).toBe(
      'gzip, 1.00 MB (1,048,576 bytes) unpacked',
    );
    expect(row(page({ compression: 'zstd', unpackedSize: 5 }), 'Compression')).toBe(
      'Zstandard, 5 bytes unpacked',
    );
  });

  it('says "so far" when a compressed file was only partly unpacked', () => {
    expect(
      row(page({ compression: 'zstd', unpackedSize: 1000, complete: false }), 'Compression'),
    ).toBe('Zstandard, 1,000 bytes unpacked so far');
  });

  it('shows the build hash and date together, or either alone', () => {
    expect(row(page({ buildHash: 'abc123', buildDate: '2023-11-14' }), 'Build')).toBe(
      'abc123, committed 2023-11-14',
    );
    expect(row(page({ buildHash: 'abc123' }), 'Build')).toBe('abc123');
    expect(row(page({ buildDate: '2023-11-14' }), 'Build')).toBe('committed 2023-11-14');
    expect(row(page(), 'Build')).toBeUndefined();
  });

  it('shows where the file was saved, when it says', () => {
    expect(row(page({ savedAs: '/home/a/cube.blend' }), 'Saved as')).toBe('/home/a/cube.blend');
    expect(row(page(), 'Saved as')).toBeUndefined();
  });

  it('shows the SHA-256, or the reason there is none, or neither', () => {
    const digest = 'ab'.repeat(32);
    expect(row(page({}, { sha256: digest }), 'SHA-256')).toBe(digest);
    expect(row(page({}, { sha256: digest, hashNote: 'ignored' }), 'SHA-256')).toBe(digest);
    expect(row(page({}, { hashNote: 'Not computed for a file this large' }), 'SHA-256')).toBe(
      'Not computed for a file this large',
    );
    expect(row(page(), 'SHA-256')).toBeUndefined();
  });
});

describe('renderBlendHtml: the thumbnail', () => {
  const thumbnail = { width: 128, height: 96, png: new Uint8Array([1, 2, 3]) };

  it('draws an image that carries the media id and no source', () => {
    const html = page({ thumbnail });
    const img = /<img [^>]*>/.exec(html)?.[0] ?? '';
    expect(THUMB_MEDIA_ID).toBe('m1');
    expect(img).toContain('data-mc-media="m1"');
    expect(img).toContain('width="128"');
    expect(img).toContain('height="96"');
    expect(img).toContain('alt="Thumbnail saved in the file"');
    expect(img).not.toMatch(/\ssrc=/);
  });

  it('puts the thumbnail in the page head before the title', () => {
    const html = page({ thumbnail });
    const head = /<div class="mc-info-head">(.*?)<div class="mc-info-title">/.exec(html);
    expect(head?.[1]).toContain('class="mc-blend-thumb"');
  });

  it('draws no image for a file without one', () => {
    expect(page()).not.toContain('<img');
  });
});

describe('renderBlendHtml: the tables', () => {
  it('lists each scene and its frame range', () => {
    const html = page({
      scenes: [
        { name: 'Scene', startFrame: 1, endFrame: 250 },
        { name: 'Second', startFrame: -10, endFrame: 0 },
      ],
    });
    expect(html).toContain('<th>Scene</th><th>Frames</th>');
    expect(html).toContain('<td>Scene</td><td>1 to 250</td>');
    expect(html).toContain('<td>Second</td><td>-10 to 0</td>');
  });

  it('lists each type with its count and names', () => {
    const html = page({
      kinds: [
        { code: 'OB', label: 'Objects', count: 2, names: ['Cube', 'Lamp'] },
        { code: 'MA', label: 'Materials', count: 1500, names: [] },
      ],
    });
    expect(html).toContain('<td>Objects</td><td>2</td><td>Cube, Lamp</td>');
    expect(html).toContain('<td>Materials</td><td>1,500</td><td></td>');
  });

  it('says how many names a capped list leaves out', () => {
    const names = Array.from({ length: 200 }, (_, i) => `O${i}`);
    const html = page({ kinds: [{ code: 'OB', label: 'Objects', count: 1250, names }] });
    expect(html).toContain(`${names.join(', ')}, and 1,050 more</td>`);
  });

  it('does not say "and N more" when every name is listed, or none is', () => {
    const html = page({
      kinds: [
        { code: 'OB', label: 'Objects', count: 2, names: ['A', 'B'] },
        { code: 'MA', label: 'Materials', count: 40, names: [] },
      ],
    });
    expect(html).not.toContain('more');
  });

  it('lists each mesh with its counts', () => {
    const html = page({
      meshes: [{ name: 'Cube', vertices: 8, edges: 12, faces: 6 }],
      meshCount: 1,
    });
    expect(html).toContain('<th>Mesh</th><th>Vertices</th><th>Edges</th><th>Faces</th>');
    expect(html).toContain('<td>Cube</td><td>8</td><td>12</td><td>6</td>');
    expect(html).not.toContain('Showing the first');
  });

  it('notes that the mesh list is only the first of them', () => {
    const html = page({
      meshes: [{ name: 'Cube', vertices: 1000000, edges: 0, faces: 0 }],
      meshCount: 1500,
    });
    expect(html).toContain('<td>1,000,000</td>');
    expect(html).toContain('<p class="mc-exe-note">Showing the first 1 of 1,500 meshes.</p>');
  });

  it('lists each library and what is linked from it', () => {
    const html = page({
      libraries: [
        { path: '//lib.blend', linked: 3 },
        { path: '//none.blend', linked: 0 },
      ],
    });
    expect(html).toContain('<th>Library</th><th>Linked data-blocks</th>');
    expect(html).toContain('<td>//lib.blend</td><td>3</td>');
    expect(html).toContain('<td>//none.blend</td><td>0</td>');
  });

  it('adds a packed column only for a file that has packed something', () => {
    const html = page({
      libraries: [
        { path: '//library.blend', linked: 0, packed: 4 },
        { path: '//other.blend', linked: 2 },
      ],
    });
    expect(html).toContain(
      '<th>Library</th><th>Linked data-blocks</th><th>Packed into this file</th>',
    );
    expect(html).toContain('<td>//library.blend</td><td>0</td><td>4</td>');
    expect(html).toContain('<td>//other.blend</td><td>2</td><td>0</td>');
    expect(page({ libraries: [{ path: '//lib.blend', linked: 3 }] })).not.toContain('Packed into');
  });

  it('says so when the scene list is not all of the scenes', () => {
    const scenes = [{ name: 'Scene', startFrame: 1, endFrame: 250 }];
    expect(page({ scenes, sceneCount: 65 })).toContain('Showing 1 of 65 scenes.');
    expect(page({ scenes, sceneCount: 1 })).not.toContain('Showing 1 of');
  });

  it('lists each file path, with a note that the data may be packed instead', () => {
    const html = page({ paths: [{ kind: 'Image', name: 'Brick', path: '//brick.png' }] });
    expect(html).toContain('<th>Type</th><th>Name</th><th>Path</th>');
    expect(html).toContain('<td>Image</td><td>Brick</td><td>//brick.png</td>');
    expect(html).toContain(
      '<p class="mc-exe-note">A path is where Blender last read the data from.',
    );
  });
});

describe('renderBlendHtml: warnings', () => {
  it('draws each warning as a note, before the first section', () => {
    const html = page({ warnings: ['Only part of this file was read: it ends early.', 'Second.'] });
    const first = html.indexOf('<p class="mc-exe-note">Only part of this file was read');
    const second = html.indexOf('<p class="mc-exe-note">Second.</p>');
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    expect(html.indexOf('<h2>File</h2>')).toBeGreaterThan(second);
  });

  it('draws no note for a clean file', () => {
    expect(page()).not.toContain('mc-exe-note');
  });
});

describe('renderBlendHtml: hostile strings', () => {
  const evil = '<script>alert(1)</script>';

  it('escapes names, paths, scene names and the saved path', () => {
    const html = page({
      savedAs: evil,
      scenes: [{ name: evil, startFrame: 1, endFrame: 2 }],
      kinds: [{ code: 'OB', label: 'Objects', count: 1, names: [evil] }],
      meshes: [{ name: evil, vertices: 1, edges: 1, faces: 1 }],
      meshCount: 1,
      libraries: [{ path: evil, linked: 1 }],
      paths: [{ kind: 'Image', name: evil, path: evil }],
      warnings: [evil],
    });
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('escapes the file name and the hash note', () => {
    const html = page({}, { fileName: evil, hashNote: evil });
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>&lt;script&gt;');
  });

  it('cuts a cell that is far too long', () => {
    const html = page({ savedAs: 'x'.repeat(10000) });
    expect(html.length).toBeLessThan(8000);
  });
});

describe('the View in 3D offer', () => {
  const button =
    '<button type="button" class="mc-info-read" data-mc-action="view-3d">View in 3D</button>';
  const missing =
    'Install Blender, or set markcopy.blend.blenderPath, and a View in 3D button appears here.';

  it('shows the button under the title when a Blender was found', () => {
    const html = page({}, { view3d: 'ready' });
    expect(html).toContain(button);
    expect(html).toContain('Blender exports the scene to a temporary GLB');
    expect(html).not.toContain(missing);
    // In the head, under the "Blender X.Y file" line and before any section.
    expect(html.indexOf(button)).toBeGreaterThan(html.indexOf('Blender 4.5 file'));
    expect(html.indexOf(button)).toBeLessThan(html.indexOf('<h2>'));
  });

  it('says what to install when there is no Blender', () => {
    const html = page({}, { view3d: 'no-blender' });
    expect(html).toContain(missing);
    expect(html).not.toContain('data-mc-action="view-3d"');
  });

  it('shows nothing when the host did not offer it', () => {
    const html = page();
    expect(html).not.toContain('view-3d');
    expect(html).not.toContain('View in 3D');
    expect(html).not.toContain('blenderPath');
  });
});
