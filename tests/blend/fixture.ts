// Building Blender files as exact bytes.
//
// Written from the .blend format as Blender writes it (a header, a run of
// blocks, a DNA1 block that describes every struct, ENDB), not from
// src/blend/: the fixture is an independent statement of the layout, so a
// reader that agrees with it agrees with the format and not merely with
// itself. Offsets and sizes here are worked out by this file's own small
// struct-layout code, never by the reader's.
//
// Three block-header layouts are written, all little-endian:
//   legacy64  "BLENDER-v405"        24 bytes: code[4] len:i32 old:u64 sdna:i32 nr:i32
//   legacy32  "BLENDER_v249"        20 bytes: code[4] len:i32 old:u32 sdna:i32 nr:i32
//   large     "BLENDER17-01v0501"   32 bytes: code[4] sdna:i32 old:u64 len:i64 nr:i64
// A data-block's code is two capitals and two zero bytes ("OB\0\0"). Every
// other block has a four-character code (REND, TEST, GLOB, DATA, DNA1, ENDB).
import { gzipSync } from 'fflate';

export type BlendLayout = 'legacy64' | 'legacy32' | 'large';

/** [type, name] pairs, the name as DNA spells it: "*next", "name[66]", "mat[4][4]". */
export interface StructDef {
  type: string;
  fields: [type: string, name: string][];
}

/** The spellings that differ between Blender versions. The first of each is the newest. */
export interface FieldNames {
  vertices: 'verts_num' | 'totvert';
  edges: 'edges_num' | 'totedge';
  faces: 'faces_num' | 'totpoly' | 'totface';
  /** A library's path: "filepath" since 2.9, "name" before. */
  libraryPath: 'filepath' | 'name';
  /** The path the file was saved to, in its FileGlobal. */
  savedPath: 'filepath' | 'filename';
  /** An image's path: "filepath", "name" before 2.9, or a pointer field named "filepath". */
  imagePath: 'filepath' | 'name' | 'pointer';
}

export const NEW_NAMES: FieldNames = {
  vertices: 'verts_num',
  edges: 'edges_num',
  faces: 'faces_num',
  libraryPath: 'filepath',
  savedPath: 'filepath',
  imagePath: 'filepath',
};

export const OLD_NAMES: FieldNames = {
  vertices: 'totvert',
  edges: 'totedge',
  faces: 'totpoly',
  libraryPath: 'name',
  savedPath: 'filename',
  imagePath: 'name',
};

export interface BlockSpec {
  /** "OB", "ME", "LI", "IM" and so on make a data-block; any four characters make another block. */
  code: string;
  /** The ID name, which follows the two-letter code in the ID's name field. */
  name?: string | Uint8Array;
  /** The struct the block holds. The default follows the code (OB is Object, ME is Mesh). */
  struct?: string;
  /** Fields to set, by name: a number is written as the field's integer, a string as its chars. */
  values?: Record<string, number | string | Uint8Array>;
  vertices?: number;
  edges?: number;
  faces?: number;
  /** A library's, image's or sound's file path, in whichever field the spelling puts it. */
  path?: string;
  /** For a library: how many `ID` placeholder blocks for linked data follow it. */
  linked?: number;
  /** Zero bytes after the struct (or the whole payload, for a block with no struct). */
  padding?: number;
  /** The length the block header states, when it should not be the payload's. */
  declaredLength?: number;
  /** The address the block header says it was written from, which a linked block's `lib` names. */
  address?: bigint;
  /** The address of the library this data-block came from, written into its ID. */
  lib?: bigint;
  /** For a library that is the archive of packed data: the address of the library it was packed from. */
  archiveOf?: bigint;
  /** For a scene: its frame range, written into its render settings. */
  frames?: [start: number, end: number];
}

export interface ThumbnailSpec {
  width: number;
  height: number;
  /** RGBA rows as stored, bottom row first. Defaults to a pattern where every row differs. */
  pixels?: Uint8Array;
}

export interface GlobalSpec {
  subversion?: number;
  buildHash?: string;
  /** Seconds since 1970. */
  buildTimestamp?: bigint;
  savedPath?: string;
}

export interface BlendSpec {
  layout?: BlendLayout;
  /** 249, 405, 501. The default follows the layout. */
  version?: number;
  /** The file header's exact text, for a file that is not what it should be. */
  header?: string;
  names?: Partial<FieldNames>;
  /** Replace the default structs. */
  structs?: StructDef[];
  scenes?: { name: string; start: number; end: number }[];
  thumbnail?: ThumbnailSpec;
  /** Set to write a GLOB block. */
  global?: GlobalSpec;
  /** Blocks between GLOB and DNA1, in order. */
  blocks?: BlockSpec[];
  /** False leaves DNA1 out. */
  dna?: boolean;
  /** Zero bytes after the struct table, to make DNA1 larger than the reader will keep. */
  dnaPadding?: number;
  /** False leaves ENDB out. */
  end?: boolean;
  /** Write the end marker as old files do: "ENDB" and a four-byte length, eight bytes in all. */
  shortEnd?: boolean;
  /** Keep only this many bytes of the file. */
  truncateAt?: number;
  /** Change the finished bytes. */
  corrupt?: (bytes: Uint8Array) => void;
}

const PRIMITIVES = new Map<string, number>([
  ['char', 1],
  ['short', 2],
  ['int', 4],
  ['float', 4],
  ['int64_t', 8],
  ['uint64_t', 8],
  ['void', 0],
]);

const encoder = new TextEncoder();

/** The default structs: an ID, and the few that carry what the reader looks for. */
export function defaultStructs(layout: BlendLayout, names: FieldNames): StructDef[] {
  const idName = layout === 'large' ? 'name[258]' : 'name[66]';
  const id: [string, string] = ['ID', 'id'];
  const libraryFields: [string, string][] = [id, ['char', `${names.libraryPath}[1024]`]];
  if (names.libraryPath === 'name') {
    libraryFields.push(['char', 'filename[1024]']);
  } else {
    // Blender 5: the archive that holds packed data points back at the library it was packed from.
    libraryFields.push(['Library', '*archive_parent_library']);
  }
  const imageFields: [string, string][] = [id];
  if (names.imagePath === 'pointer') {
    imageFields.push(['char', '*filepath']);
  } else {
    imageFields.push(['char', `${names.imagePath}[1024]`]);
  }
  return [
    {
      type: 'ID',
      fields: [
        ['void', '*next'],
        ['void', '*prev'],
        ['ID', '*newid'],
        ['Library', '*lib'],
        ['char', idName],
      ],
    },
    {
      type: 'FileGlobal',
      fields: [
        ['short', 'subversion'],
        ['char', 'build_hash[16]'],
        ['int64_t', 'build_commit_timestamp'],
        ['char', `${names.savedPath}[1024]`],
      ],
    },
    {
      type: 'Mesh',
      fields: [
        id,
        ['int', names.vertices],
        ['int', names.edges],
        ['int', names.faces],
        ['float', 'loc[3]'],
        ['float', 'mat[4][4]'],
        ['void', '(*func)()'],
      ],
    },
    // The render settings sit well past the start of a scene, as they do in a real one.
    {
      type: 'Scene',
      fields: [id, ['char', '_pad[2200]'], ['RenderData', 'r']],
    },
    {
      type: 'RenderData',
      fields: [
        ['int', 'cfra'],
        ['int', 'sfra'],
        ['int', 'efra'],
      ],
    },
    { type: 'Object', fields: [id, ['void', '*data']] },
    { type: 'Material', fields: [id] },
    { type: 'Library', fields: libraryFields },
    { type: 'Image', fields: imageFields },
  ];
}

const STRUCT_FOR_CODE = new Map<string, string>([
  ['OB', 'Object'],
  ['SC', 'Scene'],
  ['ME', 'Mesh'],
  ['LI', 'Library'],
  ['IM', 'Image'],
]);

interface Laid {
  name: string;
  type: string;
  offset: number;
  size: number;
  pointer: boolean;
  count: number;
}

interface LaidStruct {
  def: StructDef;
  size: number;
  fields: Laid[];
}

function parseFieldName(raw: string): { name: string; pointer: boolean; count: number } {
  const pointer = raw.startsWith('*') || raw.startsWith('(');
  const match = /^[*(]*([A-Za-z_][A-Za-z0-9_]*)/.exec(raw);
  let count = 1;
  for (const bound of raw.matchAll(/\[(\d+)\]/g)) {
    count *= Number(bound[1]);
  }
  return { name: match ? match[1] : raw, pointer, count };
}

/** Sizes of every struct, by this file's own rules: fields are packed with no padding. */
function layOut(structs: StructDef[], pointerSize: number): Map<string, LaidStruct> {
  const sizes = new Map(PRIMITIVES);
  const laid = new Map<string, LaidStruct>();
  const compute = (def: StructDef): LaidStruct => {
    const done = laid.get(def.type);
    if (done) {
      return done;
    }
    let offset = 0;
    const fields: Laid[] = [];
    for (const [type, raw] of def.fields) {
      const parsed = parseFieldName(raw);
      let each = pointerSize;
      if (!parsed.pointer) {
        let known = sizes.get(type);
        if (known === undefined) {
          const inner = structs.find((s) => s.type === type);
          if (!inner) {
            throw new Error(`fixture: unknown type ${type}`);
          }
          known = compute(inner).size;
        }
        each = known;
      }
      const size = each * parsed.count;
      fields.push({ ...parsed, type, offset, size });
      offset += size;
    }
    const result = { def, size: offset, fields };
    laid.set(def.type, result);
    sizes.set(def.type, offset);
    return result;
  };
  for (const def of structs) {
    compute(def);
  }
  return laid;
}

class Out {
  private parts: Uint8Array[] = [];
  length = 0;
  raw(bytes: Uint8Array): this {
    this.parts.push(bytes);
    this.length += bytes.length;
    return this;
  }
  text(value: string): this {
    return this.raw(encoder.encode(value));
  }
  u8(value: number): this {
    return this.raw(Uint8Array.of(value & 0xff));
  }
  u16(value: number): this {
    return this.raw(Uint8Array.of(value & 0xff, (value >> 8) & 0xff));
  }
  i32(value: number): this {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setInt32(0, value, true);
    return this.raw(bytes);
  }
  u32(value: number): this {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value, true);
    return this.raw(bytes);
  }
  u64(value: bigint): this {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setBigUint64(0, value, true);
    return this.raw(bytes);
  }
  i64(value: bigint): this {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setBigInt64(0, value, true);
    return this.raw(bytes);
  }
  pad4(): this {
    return this.raw(new Uint8Array((4 - (this.length % 4)) % 4));
  }
  bytes(): Uint8Array {
    const all = new Uint8Array(this.length);
    let at = 0;
    for (const part of this.parts) {
      all.set(part, at);
      at += part.length;
    }
    return all;
  }
}

/** The DNA1 payload for `structs`: names, types, sizes, then each struct's fields. */
function buildDna(structs: StructDef[], laid: Map<string, LaidStruct>): Uint8Array {
  const names: string[] = [];
  const types: string[] = [...PRIMITIVES.keys()];
  const nameIndex = (name: string): number => {
    let at = names.indexOf(name);
    if (at < 0) {
      names.push(name);
      at = names.length - 1;
    }
    return at;
  };
  const typeIndex = (type: string): number => {
    let at = types.indexOf(type);
    if (at < 0) {
      types.push(type);
      at = types.length - 1;
    }
    return at;
  };
  const rows = structs.map((def) => ({
    type: typeIndex(def.type),
    fields: def.fields.map(([type, name]) => [typeIndex(type), nameIndex(name)] as const),
  }));
  const sizeOf = (type: string): number => PRIMITIVES.get(type) ?? laid.get(type)?.size ?? 0;
  const out = new Out();
  out.text('SDNA').text('NAME').i32(names.length);
  for (const name of names) {
    out.text(name).u8(0);
  }
  out.pad4().text('TYPE').i32(types.length);
  for (const type of types) {
    out.text(type).u8(0);
  }
  out.pad4().text('TLEN');
  for (const type of types) {
    out.u16(sizeOf(type));
  }
  out.pad4().text('STRC').i32(rows.length);
  for (const row of rows) {
    out.u16(row.type).u16(row.fields.length);
    for (const [type, name] of row.fields) {
      out.u16(type).u16(name);
    }
  }
  return out.pad4().bytes();
}

function chars(value: string | Uint8Array): Uint8Array {
  return typeof value === 'string' ? encoder.encode(value) : value;
}

function setField(
  payload: Uint8Array,
  struct: LaidStruct,
  name: string,
  value: number | string | Uint8Array,
): void {
  const field = struct.fields.find((f) => f.name === name);
  if (!field) {
    throw new Error(`fixture: ${struct.def.type} has no field ${name}`);
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.length);
  if (typeof value === 'number') {
    if (field.size === 2) {
      view.setInt16(field.offset, value, true);
    } else {
      view.setInt32(field.offset, value, true);
    }
    return;
  }
  const bytes = chars(value).subarray(0, Math.max(field.size - 1, 0));
  payload.set(bytes, field.offset);
}

/** The two-letter code and then the name, in the name field of the struct's leading ID. */
function writeIdName(
  payload: Uint8Array,
  struct: LaidStruct,
  idStruct: LaidStruct,
  code: string,
  name: string | Uint8Array,
): void {
  const first = struct.fields[0];
  const field = idStruct.fields.find((f) => f.name === 'name');
  if (!first || first.type !== 'ID' || !field) {
    return;
  }
  const text = chars(name);
  const bytes = new Uint8Array(2 + text.length);
  bytes.set(encoder.encode(code), 0);
  bytes.set(text, 2);
  payload.set(bytes.subarray(0, field.size - 1), first.offset + field.offset);
}

export function buildBlend(spec: BlendSpec = {}): Uint8Array {
  const layout = spec.layout ?? 'legacy64';
  const pointerSize = layout === 'legacy32' ? 4 : 8;
  const version = spec.version ?? (layout === 'legacy32' ? 249 : layout === 'large' ? 501 : 405);
  const names: FieldNames = { ...NEW_NAMES, ...spec.names };
  const structs = spec.structs ?? defaultStructs(layout, names);
  const laid = layOut(structs, pointerSize);
  const indexOf = (type: string): number => structs.findIndex((s) => s.type === type);
  const out = new Out();
  if (spec.header !== undefined) {
    out.text(spec.header);
  } else if (layout === 'large') {
    out.text(`BLENDER17-01v${String(version).padStart(4, '0')}`);
  } else {
    out.text(`BLENDER${layout === 'legacy32' ? '_' : '-'}v${String(version).padStart(3, '0')}`);
  }
  let old = 0x1000;
  const block = (
    code: string,
    sdna: number,
    payload: Uint8Array,
    declared: number = payload.length,
    address?: bigint,
  ): void => {
    const head = new Uint8Array(4);
    head.set(encoder.encode(code).subarray(0, 4));
    old += 0x40;
    const at = address ?? BigInt(old);
    if (layout === 'large') {
      out.raw(head).i32(sdna).u64(at).i64(BigInt(declared)).i64(1n);
    } else if (layout === 'legacy64') {
      out.raw(head).i32(declared).u64(at).i32(sdna).i32(1);
    } else {
      out.raw(head).i32(declared).u32(Number(at)).i32(sdna).i32(1);
    }
    out.raw(payload);
  };
  const dataBlock = (code: string, sdna: number, payload: Uint8Array): void =>
    block(`${code}\0\0`, sdna, payload);

  for (const scene of spec.scenes ?? []) {
    const body = new Out().i32(scene.start).i32(scene.end).text(scene.name).u8(0);
    block('REND', 0, body.bytes());
  }
  if (spec.thumbnail) {
    const { width, height } = spec.thumbnail;
    let pixels = spec.thumbnail.pixels;
    if (!pixels) {
      pixels = new Uint8Array(width >= 1 && height >= 1 ? width * height * 4 : 0);
      for (let i = 0; i < pixels.length; i++) {
        // The row number in red, so each row differs from every other.
        pixels[i] = i % 4 === 0 ? Math.floor(i / 4 / width) : i % 4 === 3 ? 255 : 7;
      }
    }
    block('TEST', 0, new Out().i32(width).i32(height).raw(pixels).bytes());
  }
  if (spec.global) {
    const struct = laid.get('FileGlobal');
    if (!struct) {
      throw new Error('fixture: no FileGlobal struct');
    }
    const payload = new Uint8Array(struct.size);
    const global = spec.global;
    if (global.subversion !== undefined) {
      setField(payload, struct, 'subversion', global.subversion);
    }
    if (global.buildHash !== undefined) {
      setField(payload, struct, 'build_hash', global.buildHash);
    }
    if (global.buildTimestamp !== undefined) {
      new DataView(payload.buffer).setBigUint64(
        struct.fields.find((f) => f.name === 'build_commit_timestamp')!.offset,
        global.buildTimestamp,
        true,
      );
    }
    if (global.savedPath !== undefined) {
      setField(payload, struct, names.savedPath, global.savedPath);
    }
    block('GLOB', indexOf('FileGlobal'), payload);
  }
  for (const spec1 of spec.blocks ?? []) {
    const isData = /^[A-Z]{2}$/.test(spec1.code);
    const structName =
      spec1.struct ?? (isData ? (STRUCT_FOR_CODE.get(spec1.code) ?? 'Material') : '');
    const struct = structName === '' ? undefined : laid.get(structName);
    if (isData && !struct) {
      throw new Error(`fixture: no struct ${structName}`);
    }
    const size = (struct?.size ?? 0) + (spec1.padding ?? 0);
    const payload = new Uint8Array(size);
    if (struct && isData) {
      writeIdName(payload, struct, laid.get('ID')!, spec1.code, spec1.name ?? '');
      if (spec1.vertices !== undefined) {
        setField(payload, struct, names.vertices, spec1.vertices);
      }
      if (spec1.edges !== undefined) {
        setField(payload, struct, names.edges, spec1.edges);
      }
      if (spec1.faces !== undefined) {
        setField(payload, struct, names.faces, spec1.faces);
      }
      if (spec1.path !== undefined) {
        const key =
          spec1.code === 'LI'
            ? names.libraryPath
            : struct.fields.find((f) => f.name === 'filepath' || f.name === 'name')?.name;
        if (key) {
          setField(payload, struct, key, spec1.path);
        }
      }
      for (const [key, value] of Object.entries(spec1.values ?? {})) {
        setField(payload, struct, key, value);
      }
      if (spec1.lib !== undefined) {
        const lib = laid.get('ID')!.fields.find((f) => f.name === 'lib')!;
        const view = new DataView(payload.buffer);
        if (pointerSize === 8) {
          view.setBigUint64(lib.offset, spec1.lib, true);
        } else {
          view.setUint32(lib.offset, Number(spec1.lib), true);
        }
      }
      if (spec1.archiveOf !== undefined) {
        const parent = struct.fields.find((f) => f.name === 'archive_parent_library')!;
        const view = new DataView(payload.buffer);
        if (pointerSize === 8) {
          view.setBigUint64(parent.offset, spec1.archiveOf, true);
        } else {
          view.setUint32(parent.offset, Number(spec1.archiveOf), true);
        }
      }
      if (spec1.frames) {
        const render = struct.fields.find((f) => f.name === 'r')!;
        const inner = laid.get(render.type)!;
        const at = (name: string): number =>
          render.offset + inner.fields.find((f) => f.name === name)!.offset;
        const view = new DataView(payload.buffer);
        view.setInt32(at('sfra'), spec1.frames[0], true);
        view.setInt32(at('efra'), spec1.frames[1], true);
      }
    }
    const sdna = struct ? indexOf(structName) : 0;
    if (isData) {
      block(`${spec1.code}\0\0`, sdna, payload, spec1.declaredLength, spec1.address);
      for (let i = 0; i < (spec1.linked ?? 0); i++) {
        dataBlock('ID', 0, new Uint8Array(8));
      }
    } else {
      block(spec1.code, sdna, payload, spec1.declaredLength);
    }
  }
  if (spec.dna !== false) {
    const table = buildDna(structs, laid);
    const padded = new Uint8Array(table.length + (spec.dnaPadding ?? 0));
    padded.set(table);
    block('DNA1', 0, padded);
  }
  if (spec.end !== false) {
    if (spec.shortEnd) {
      out.text('ENDB').i32(0);
    } else {
      block('ENDB', 0, new Uint8Array(0));
    }
  }
  let bytes = out.bytes();
  if (spec.truncateAt !== undefined) {
    bytes = bytes.slice(0, spec.truncateAt);
  }
  spec.corrupt?.(bytes);
  return bytes;
}

/** The struct table (a DNA1 payload) for `structs` alone, for a test of the table's reader. */
export function dnaTable(structs: StructDef[], pointerSize: 4 | 8 = 8): Uint8Array {
  return buildDna(structs, layOut(structs, pointerSize));
}

/** A DATA block of `size` zero bytes, standing in for a mesh's arrays or a packed image. */
export const filler = (size: number): BlockSpec => ({ code: 'DATA', padding: size });

/** gzip, as Blender 2.80 to 2.93 wrote it with "Compress File" on. */
export function gzipBlend(bytes: Uint8Array): Uint8Array {
  return gzipSync(bytes);
}

export interface ZstdOptions {
  /** Unpacked bytes per frame. Blender writes about a megabyte. */
  frameSize?: number;
  /** Append a skippable frame at the end, as Blender does so it can seek in the file. */
  seekTable?: boolean;
  /** Write each frame's unpacked size in its header, as a single-segment frame does. */
  declareSize?: boolean;
}

const MAX_RAW_BLOCK = 128 * 1024;

/**
 * Zstandard frames holding `bytes` in raw (stored) blocks: a valid stream that
 * needs no compressor, which is all the reader's framing and limits care about.
 * Frames carry no content size and name a 2 MiB window, as a streaming writer's do.
 */
export function zstdBlend(bytes: Uint8Array, options: ZstdOptions = {}): Uint8Array {
  const frameSize = options.frameSize ?? 1024 * 1024;
  const out = new Out();
  const sizes: [packed: number, unpacked: number][] = [];
  let from = 0;
  do {
    const piece = bytes.subarray(from, from + frameSize);
    const before = out.length;
    if (options.declareSize) {
      out.raw(Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, 0xa0)).u32(piece.length);
    } else {
      out.raw(Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x58));
    }
    let at = 0;
    do {
      const take = piece.subarray(at, at + MAX_RAW_BLOCK);
      at += take.length;
      const last = at >= piece.length ? 1 : 0;
      const header = (take.length << 3) | last;
      out.raw(Uint8Array.of(header & 0xff, (header >> 8) & 0xff, (header >> 16) & 0xff));
      out.raw(take);
    } while (at < piece.length);
    sizes.push([out.length - before, piece.length]);
    from += frameSize;
  } while (from < bytes.length);
  if (options.seekTable) {
    // Magic 0x184D2A5E, the table's length, an entry per frame, then the footer.
    out.u32(0x184d2a5e).u32(sizes.length * 8 + 9);
    for (const [packed, unpacked] of sizes) {
      out.u32(packed).u32(unpacked);
    }
    out.u32(sizes.length).u8(0).u32(0x8f92eab1);
  }
  return out.bytes();
}
