// Reading a Blender file: which version saved it, the thumbnail it carries,
// and what is in it.
//
// The file is walked once (see walk.ts), keeping the start of each data-block.
// Its own struct table (see sdna.ts) then says where in those bytes a name, a
// file path or a mesh's vertex count is. No geometry is read: this page says
// what a file holds and does not draw it.
//
// A file that is cut short or damaged part way still gives what came before
// the damage, with a note. Only one that is not a .blend at all is refused.
//
// No `vscode` import: this runs in the file-info worker.
import type { ByteSource } from '../binary/reader';
import { clip, printable } from '../binary/text';
import { encodePng } from '../pe/icon';
import {
  BlendError,
  type BlendInfo,
  type BlendKind,
  type BlendLibrary,
  type BlendMesh,
  type BlendPath,
  type BlendScene,
  type BlendThumbnail,
} from './model';
import { parseDna, type Dna, type DnaField, type DnaStruct } from './sdna';
import { unpackBlend } from './unpack';
import { BlockWalker, MAX_SCENES, MAX_THUMB_SIDE, NOT_BLEND, type Kept } from './walk';

const MAX_TEXT = 1024;
/** Names listed for one type of data-block. */
export const MAX_NAMES = 200;
export const MAX_MESHES = 200;
export const MAX_PATHS = 500;
export const MAX_LIBRARIES = 200;

export const CUT_SHORT = 'it ends before its end marker, as a file cut short in copying does.';
export const NO_STRUCTS =
  'The table that describes the data in this file could not be read, so names and details are not shown.';
export const THUMBNAIL_TOO_BIG = 'The thumbnail saved in this file is larger than MarkCopy shows.';
export const THUMBNAIL_DAMAGED = 'The thumbnail saved in this file is damaged and is not shown.';

// Each code's plural, for the contents table, and its singular, for a row about one.
const LABELS = new Map<string, [plural: string, singular: string]>([
  ['SC', ['Scenes', 'Scene']],
  ['GR', ['Collections', 'Collection']],
  ['OB', ['Objects', 'Object']],
  ['ME', ['Meshes', 'Mesh']],
  ['CU', ['Curves', 'Curve']],
  ['CV', ['Hair curves', 'Hair curves']],
  ['MB', ['Metaballs', 'Metaball']],
  ['VO', ['Volumes', 'Volume']],
  ['PT', ['Point clouds', 'Point cloud']],
  ['GD', ['Grease pencils (legacy)', 'Grease pencil (legacy)']],
  ['GP', ['Grease pencils', 'Grease pencil']],
  ['AR', ['Armatures', 'Armature']],
  ['LT', ['Lattices', 'Lattice']],
  ['CA', ['Cameras', 'Camera']],
  ['LA', ['Lights', 'Light']],
  ['LP', ['Light probes', 'Light probe']],
  ['SK', ['Speakers', 'Speaker']],
  ['MA', ['Materials', 'Material']],
  ['TE', ['Textures', 'Texture']],
  ['IM', ['Images', 'Image']],
  ['NT', ['Node groups', 'Node group']],
  ['WO', ['Worlds', 'World']],
  ['AC', ['Actions', 'Action']],
  ['KE', ['Shape keys', 'Shape key']],
  ['PA', ['Particle settings', 'Particle settings']],
  ['VF', ['Fonts', 'Font']],
  ['TX', ['Texts', 'Text']],
  ['SO', ['Sounds', 'Sound']],
  ['MC', ['Movie clips', 'Movie clip']],
  ['MS', ['Masks', 'Mask']],
  ['CF', ['Cache files', 'Cache file']],
  ['LS', ['Line styles', 'Line style']],
  ['PL', ['Palettes', 'Palette']],
  ['PC', ['Paint curves', 'Paint curve']],
  ['BR', ['Brushes', 'Brush']],
  ['IP', ['Animation curves (legacy)', 'Animation curve (legacy)']],
  ['LI', ['Libraries', 'Library']],
  ['ID', ['Linked data-blocks', 'Linked data-block']],
  ['WS', ['Workspaces', 'Workspace']],
  ['SR', ['Screens', 'Screen']],
  ['SN', ['Screens', 'Screen']],
  ['WM', ['Window managers', 'Window manager']],
]);
const ORDER = [...LABELS.keys()];

// Types that kept their path in a field called "name" before Blender 2.9.
const LEGACY_PATH_CODES = new Set(['IM', 'SO', 'MC', 'VF']);

const utf8 = new TextDecoder('utf-8');

/** The NUL-terminated string in `size` bytes at `offset`, cleaned for showing. */
function text(data: Uint8Array, offset: number, size: number): string {
  if (offset < 0 || size <= 0 || offset >= data.length) {
    return '';
  }
  const end = Math.min(data.length, offset + size);
  let stop = data.indexOf(0, offset);
  if (stop < 0 || stop > end) {
    stop = end;
  }
  return clip(printable(utf8.decode(data.subarray(offset, stop))), MAX_TEXT);
}

function chars(data: Uint8Array, field: DnaField | undefined, skip = 0): string {
  if (!field || field.pointer || field.type !== 'char') {
    return '';
  }
  return text(data, field.offset + skip, field.size - skip);
}

function int(data: Uint8Array, field: DnaField | undefined): number | undefined {
  if (!field || field.pointer || field.size < 4 || field.offset + 4 > data.length) {
    return undefined;
  }
  return new DataView(data.buffer, data.byteOffset, data.length).getInt32(field.offset, true);
}

/** True when the pointer field is all zero bytes: the data-block is this file's own, not linked. */
function pointerIsNull(data: Uint8Array, field: DnaField): boolean {
  if (field.offset + field.size > data.length) {
    return false;
  }
  return data.subarray(field.offset, field.offset + field.size).every((byte) => byte === 0);
}

/** 293 is "2.93", 405 is "4.5": the minor version lost its leading zero with 3.0. */
export function versionText(fileVersion: number): string {
  const major = Math.floor(fileVersion / 100);
  const minor = fileVersion % 100;
  return major >= 3 ? `${major}.${minor}` : `${major}.${String(minor).padStart(2, '0')}`;
}

function structOf(dna: Dna, kept: Kept): DnaStruct | undefined {
  return kept.sdna >= 0 && kept.sdna < dna.structs.length ? dna.structs[kept.sdna] : undefined;
}

function readGlobal(info: BlendInfo, kept: Kept, dna: Dna): void {
  const struct = structOf(dna, kept);
  if (struct?.type !== 'FileGlobal') {
    return;
  }
  const data = kept.data;
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  const subversion = struct.field('subversion');
  if (subversion && !subversion.pointer && subversion.offset + 2 <= data.length) {
    info.subversion = view.getInt16(subversion.offset, true);
  }
  info.buildHash = chars(data, struct.field('build_hash')) || undefined;
  const stamp = struct.field('build_commit_timestamp');
  if (stamp && !stamp.pointer && stamp.size === 8 && stamp.offset + 8 <= data.length) {
    const seconds = view.getBigUint64(stamp.offset, true);
    // Zero when the build had no commit to name. The upper bound is the year 3000.
    if (seconds > 0n && seconds < 32503680000n) {
      info.buildDate = new Date(Number(seconds) * 1000).toISOString().slice(0, 10);
    }
  }
  info.savedAs = chars(data, struct.field('filepath', 'filename')) || undefined;
}

/** The scene a REND block describes: the frame range and name Blender writes ahead of the data-blocks. */
function readSceneSummary(kept: Kept): BlendScene | undefined {
  const data = kept.data;
  if (data.length < 8) {
    return undefined;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  return {
    name: text(data, 8, data.length - 8),
    startFrame: view.getInt32(0, true),
    endFrame: view.getInt32(4, true),
  };
}

/**
 * Every local scene's frame range, read from its own block. Blender writes a
 * REND summary only for the scene that was current and those flagged for
 * background rendering, so a second scene is otherwise missing.
 */
function readScenes(
  walker: BlockWalker,
  dna: Dna | undefined,
): { scenes: BlendScene[]; linked: number } {
  // Every local scene block the walker kept, in file order, with its frame
  // range where the kept bytes reach it. Read in full, not only until the list
  // is full: the linked ones have to be counted for the total, and a scene
  // with a render summary may come after the list would otherwise have filled.
  const local: { name: string; scene?: BlendScene }[] = [];
  // Scenes this file only links, which are not its own and are not listed.
  let linked = 0;
  const idStruct = dna?.struct('ID');
  const nameField = idStruct?.field('name');
  const libField = idStruct?.field('lib');
  const sceneStruct = dna?.struct('Scene');
  const render = sceneStruct?.field('r');
  const renderStruct = render && !render.pointer ? dna?.struct(render.type) : undefined;
  const first = renderStruct?.field('sfra');
  const last = renderStruct?.field('efra');
  if (dna && nameField && libField && libField.pointer && render && first && last) {
    for (const kept of walker.ids) {
      if (kept.code !== 'SC' || structOf(dna, kept) !== sceneStruct || !sceneStruct) {
        continue;
      }
      if (!pointerIsNull(kept.data, libField)) {
        linked++;
        continue;
      }
      const name = chars(kept.data, nameField, 2);
      const start = int(kept.data, { ...first, offset: render.offset + first.offset });
      const end = int(kept.data, { ...last, offset: render.offset + last.offset });
      local.push({
        name,
        scene:
          start !== undefined && end !== undefined
            ? { name, startFrame: start, endFrame: end }
            : undefined,
      });
    }
  }

  // The render summaries name the scene the file was saved on and those set to
  // render in the background: the ones a reader most expects to find. Each of
  // them has a place kept for it whatever else the file holds, and the other
  // scenes share what is left, in file order. A summary only stands in for the
  // range where the scene's own block did not give one.
  const summaries = new Map<string, BlendScene>();
  for (const kept of walker.scenes) {
    const scene = readSceneSummary(kept);
    if (scene && summaries.size < MAX_SCENES && !summaries.has(scene.name)) {
      summaries.set(scene.name, scene);
    }
  }
  const room = MAX_SCENES - summaries.size;
  const scenes: BlendScene[] = [];
  const placed = new Set<string>();
  let others = 0;
  for (const { name, scene } of local) {
    const summary = summaries.get(name);
    if (summary !== undefined) {
      if (!placed.has(name)) {
        scenes.push(scene ?? summary);
        placed.add(name);
      }
    } else if (scene !== undefined && others < room) {
      scenes.push(scene);
      others++;
    }
  }
  for (const [name, summary] of summaries) {
    if (!placed.has(name)) {
      scenes.push(summary);
    }
  }
  return { scenes, linked };
}

/** The address a pointer field holds, or undefined when the field lies outside the kept bytes. */
function pointerOf(data: Uint8Array, field: DnaField | undefined): bigint | undefined {
  if (!field || !field.pointer || field.offset + field.size > data.length) {
    return undefined;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  return field.size === 8
    ? view.getBigUint64(field.offset, true)
    : field.size === 4
      ? BigInt(view.getUint32(field.offset, true))
      : undefined;
}

/** A library as its own block describes it, before a packed copy is folded into its source. */
interface FoundLibrary {
  path: string;
  count: number;
  address?: bigint;
  /** For the archive Blender keeps packed data under: the library the data was packed from. */
  parent?: bigint;
}

/**
 * One row per library file.
 *
 * Packing linked data gives Blender two records for one library: the library
 * itself, and an archive that holds what was packed from it. Both name the
 * same file, so listing them as they come showed that file twice, with
 * different counts and nothing to say which was which. The archive points at
 * its source (`archive_parent_library`), and its count goes on that row as
 * the packed count. One whose source is not in the file keeps a row of its own.
 */
function foldLibraries(found: FoundLibrary[]): BlendLibrary[] {
  const rows: (BlendLibrary & { address?: bigint })[] = [];
  for (const library of found) {
    if (library.parent === undefined) {
      rows.push({ path: library.path, linked: library.count, address: library.address });
    }
  }
  for (const library of found) {
    if (library.parent === undefined) {
      continue;
    }
    const source = rows.find((row) => row.address === library.parent);
    if (source) {
      source.packed = (source.packed ?? 0) + library.count;
    } else {
      rows.push({ path: library.path, linked: 0, packed: library.count });
    }
  }
  return rows.map(({ path, linked, packed }) =>
    packed === undefined ? { path, linked } : { path, linked, packed },
  );
}

// The block is two 32-bit sizes and then 8-bit RGBA rows, bottom row first.
function readThumbnail(kept: Kept): BlendThumbnail | undefined {
  const data = kept.data;
  if (data.length < 8) {
    return undefined;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  const width = view.getInt32(0, true);
  const height = view.getInt32(4, true);
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_THUMB_SIDE ||
    height > MAX_THUMB_SIDE ||
    data.length < 8 + width * height * 4
  ) {
    return undefined;
  }
  const row = width * 4;
  const upright = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) {
    const from = 8 + (height - 1 - y) * row;
    upright.set(data.subarray(from, from + row), y * row);
  }
  return { width, height, png: encodePng(width, height, upright) };
}

function readDataBlocks(info: BlendInfo, walker: BlockWalker, dna: Dna | undefined): void {
  const names = new Map<string, string[]>();
  const nameField = dna?.struct('ID')?.field('name');
  const meshes: BlendMesh[] = [];
  const paths: BlendPath[] = [];
  const libraries: FoundLibrary[] = [];
  if (dna && nameField) {
    for (const kept of walker.ids) {
      const struct = structOf(dna, kept);
      const first = struct?.fields()[0];
      // Every data-block starts with an ID, which holds its name after the two-letter code.
      if (!struct || !first || first.type !== 'ID' || first.pointer) {
        continue;
      }
      const name = chars(kept.data, nameField, 2);
      let list = names.get(kept.code);
      if (!list) {
        list = [];
        names.set(kept.code, list);
      }
      if (name !== '' && list.length < MAX_NAMES) {
        list.push(name);
      }
      if (kept.code === 'ME' && meshes.length < MAX_MESHES) {
        const vertices = int(kept.data, struct.field('verts_num', 'totvert'));
        if (vertices !== undefined) {
          meshes.push({
            name,
            vertices,
            edges: int(kept.data, struct.field('edges_num', 'totedge')) ?? 0,
            faces: int(kept.data, struct.field('faces_num', 'totpoly', 'totface')) ?? 0,
          });
        }
      } else if (kept.code === 'LI') {
        // Before 2.9 "name" was the path as saved and "filepath" the absolute one.
        const path = chars(kept.data, struct.field('name', 'filepath'));
        // Every library record the walker kept (it keeps at most
        // MAX_KEPT_PER_CODE of a type), not only MAX_LIBRARIES of them. A packed
        // archive is a second record for a library already listed, so the cap is
        // on rows and is applied once the archives are folded into them.
        //
        // The walker counts these as it goes, before the struct table at the
        // end of the file has been read, so it goes by where `lib` has sat in
        // every ID for as long as there have been libraries: the fourth
        // pointer. Now that the table is here it gets to confirm that. A file
        // whose own table puts `lib` anywhere else was counted from the wrong
        // bytes, and its count is left out rather than shown.
        const lib = dna.struct('ID')?.field('lib');
        const counted = lib !== undefined && lib.pointer && lib.offset === 3 * lib.size;
        const refs =
          counted && kept.address !== undefined ? (walker.libraryRefs.get(kept.address) ?? 0) : 0;
        const parent = pointerOf(kept.data, struct.field('archive_parent_library'));
        libraries.push({
          path,
          count: (kept.linked ?? 0) + refs,
          address: kept.address,
          parent: parent === undefined || parent === 0n ? undefined : parent,
        });
      } else {
        const field =
          struct.field('filepath') ??
          (LEGACY_PATH_CODES.has(kept.code) ? struct.field('name') : undefined);
        const path = field && field.count > 1 ? chars(kept.data, field) : '';
        if (path !== '' && paths.length < MAX_PATHS) {
          paths.push({ kind: LABELS.get(kept.code)?.[1] ?? kept.code, name, path });
        }
      }
    }
  }
  const order = (code: string): number => {
    const at = ORDER.indexOf(code);
    return at < 0 ? ORDER.length : at;
  };
  const kinds: BlendKind[] = [...walker.counts.entries()]
    .sort(([a], [b]) => order(a) - order(b) || (a < b ? -1 : 1))
    .map(([code, count]) => ({
      code,
      label: LABELS.get(code)?.[0] ?? code,
      count,
      names: names.get(code) ?? [],
    }));
  info.kinds = kinds;
  info.meshes = meshes;
  info.meshCount = walker.counts.get('ME') ?? 0;
  info.paths = paths;
  info.libraries = foldLibraries(libraries).slice(0, MAX_LIBRARIES);
}

export async function readBlend(source: ByteSource): Promise<BlendInfo> {
  const walker = new BlockWalker();
  const unpacked = await unpackBlend(source, walker);
  if (walker.fatal) {
    throw new BlendError(walker.fatal);
  }
  const header = walker.header;
  if (!header) {
    throw new BlendError(unpacked.problem ?? NOT_BLEND);
  }
  const info: BlendInfo = {
    version: versionText(header.fileVersion),
    fileVersion: header.fileVersion,
    pointerSize: header.pointerSize,
    layout: header.large ? 'large' : 'legacy',
    compression: unpacked.compression,
    unpackedSize: unpacked.compression === 'none' ? undefined : unpacked.unpacked,
    scenes: [],
    sceneCount: 0,
    kinds: [],
    meshes: [],
    meshCount: 0,
    paths: [],
    libraries: [],
    blocks: walker.blocks,
    complete: walker.ended,
    warnings: [],
  };
  if (!walker.ended) {
    const why = walker.problem ?? unpacked.problem ?? CUT_SHORT;
    info.warnings.push(`Only part of this file was read: ${why}`);
  }
  const dna = walker.dna ? parseDna(walker.dna.data, header.pointerSize) : undefined;
  if (!dna) {
    info.warnings.push(NO_STRUCTS);
  }
  if (walker.global && dna) {
    readGlobal(info, walker.global, dna);
  }
  const { scenes, linked: linkedScenes } = readScenes(walker, dna);
  info.scenes = scenes;
  // Its own scenes, as far as the file was walked: every scene block but the
  // ones seen to be linked. Never fewer than the list shows.
  info.sceneCount = Math.max(scenes.length, (walker.counts.get('SC') ?? 0) - linkedScenes);
  if (walker.thumbnailTooBig) {
    info.warnings.push(THUMBNAIL_TOO_BIG);
  } else if (walker.thumbnail) {
    info.thumbnail = readThumbnail(walker.thumbnail);
    if (!info.thumbnail) {
      info.warnings.push(THUMBNAIL_DAMAGED);
    }
  }
  readDataBlocks(info, walker, dna);
  return info;
}
