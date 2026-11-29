// Walking a .blend from front to back.
//
// A .blend is a short header and then a run of blocks, each a small block
// header (a four-byte code, the payload's length, the struct it holds) and its
// payload. The last block is ENDB. The block before it, DNA1, describes every
// struct in the file, so nothing in a payload can be decoded until the walk is
// over: the walker keeps the start of each block that will be wanted and passes
// over the rest, which is nearly all of the file.
//
// Three block-header layouts exist. A legacy header (twelve bytes,
// "BLENDER-v405") is followed by 24-byte block headers, or 20-byte ones when
// the file was saved by a 32-bit build ("BLENDER_v249"). Blender 5.0 writes a
// larger header ("BLENDER17-01v0500": its own length, a layout version, a
// four-digit version) and 32-byte block headers with 64-bit lengths.
//
// The walker never throws. A file that is not a .blend sets `fatal`; one that
// goes wrong part way sets `problem` and keeps what was read.
//
// No `vscode` import: this runs in the file-info worker.
import type { BlendSink } from './unpack';

export const NOT_BLEND = 'it is not a Blender file.';
export const BIG_ENDIAN = 'it was saved on a big-endian machine, which MarkCopy does not read.';
export const NEWER_LAYOUT = 'it uses a newer .blend layout than MarkCopy reads.';
export const BAD_BLOCK = 'one of its blocks states an impossible size, so reading stopped there.';

/** Bytes kept from the start of each data-block: its name, a file path, a mesh's counts. */
export const KEEP_ID = 2048;
/** Data-blocks of one type whose start is kept. The rest are only counted. */
export const MAX_KEPT_PER_CODE = 500;
/** Data-blocks whose start is kept, of every type together. */
export const MAX_KEPT = 8000;
/**
 * Bytes kept from a scene, the first MAX_SCENES of them: its frame range sits
 * past the first kilobyte, inside the render settings.
 */
export const KEEP_SCENE = 8192;
export const MAX_SCENES = 64;
/** Distinct library pointers whose data-blocks are counted. Another file's worth are ignored. */
export const MAX_LIBRARY_REFS = 4096;
/** The longest side of a thumbnail that is shown. Blender writes 128 or 256. */
export const MAX_THUMB_SIDE = 512;
/** The struct table is about 130 KiB in Blender 5. */
export const MAX_DNA = 1024 * 1024;

const LEGACY_HEAD = 12;
const LARGE_HEAD = 17;
/** The shortest end marker an old file may have: "ENDB" and a zero length. */
const LEGACY_END = 8;
const MAX_HEAD = 32;
/** An ID starts with four pointers: next, prev, newid, and the library the block came from. */
const REF_END = 4;
const GLOB_KEEP = 4096;
const REND_KEEP = 1024;
const THUMB_KEEP = 8 + MAX_THUMB_SIDE * MAX_THUMB_SIDE * 4;

export interface BlendHeader {
  pointerSize: 4 | 8;
  /** True for the 5.0 header and its 32-byte block headers. */
  large: boolean;
  /** 293, 405, 501. */
  fileVersion: number;
}

/** The start of a block that was kept, and what its block header said. */
export interface Kept {
  code: string;
  /** Index of the struct the payload holds, in the file's struct table. */
  sdna: number;
  /** The payload's full length. `data` is its first bytes. */
  length: number;
  data: Uint8Array;
  /** For a library: how many placeholder blocks for linked data followed it. */
  linked?: number;
  /** For a library: the address its block was written from, which the data-blocks it holds point back to. */
  address?: bigint;
}

const isDigit = (byte: number): boolean => byte >= 0x30 && byte <= 0x39;
const isUpper = (byte: number): boolean => byte >= 0x41 && byte <= 0x5a;

function digits(bytes: Uint8Array, from: number, to: number): number | undefined {
  let value = 0;
  for (let i = from; i < to; i++) {
    if (!isDigit(bytes[i])) {
      return undefined;
    }
    value = value * 10 + (bytes[i] - 0x30);
  }
  return value;
}

export class BlockWalker implements BlendSink {
  header?: BlendHeader;
  /** Set when the bytes are not a .blend this reader takes. */
  fatal?: string;
  /** Set when the walk stopped part way through a file that began well. */
  problem?: string;
  /** True once the end marker was reached. */
  ended = false;
  blocks = 0;
  /** Data-blocks by two-letter code. */
  readonly counts = new Map<string, number>();
  readonly ids: Kept[] = [];
  readonly scenes: Kept[] = [];
  thumbnail?: Kept;
  /** A thumbnail was there and was larger than is shown. */
  thumbnailTooBig = false;
  global?: Kept;
  dna?: Kept;
  dnaTooBig = false;
  /**
   * Data-blocks that name a library in their ID, by the library's address. A
   * block saved from a library (a packed one, say) is a whole data-block of its
   * own type, not a placeholder, and this is the only thing that ties it to one.
   */
  readonly libraryRefs = new Map<bigint, number>();

  private readonly head = new Uint8Array(MAX_HEAD);
  private readonly headView = new DataView(this.head.buffer);
  // Bytes of a header still being collected: `want` in all, `have` so far.
  // `want` is 0 while a payload is passing.
  private want = LEGACY_HEAD;
  private have = 0;
  private blockHead = 0;
  // The block being kept, where it goes when it is whole, and how much of it has arrived.
  private keeping?: { kept: Kept; store: (kept: Kept) => void };
  private filled = 0;
  // Bytes of the current payload that are passed over once the kept part is in.
  private drop = 0;
  private done = false;
  private library?: Kept;
  private readonly keptOf = new Map<string, number>();

  push(chunk: Uint8Array): boolean {
    let at = 0;
    while (at < chunk.length && !this.done) {
      if (this.want > 0) {
        const take = Math.min(this.want - this.have, chunk.length - at);
        this.head.set(chunk.subarray(at, at + take), this.have);
        this.have += take;
        at += take;
        if (this.have === this.want) {
          if (this.header) {
            this.blockHeader();
          } else {
            this.fileHeader();
          }
        }
        continue;
      }
      if (this.keeping) {
        const data = this.keeping.kept.data;
        const take = Math.min(data.length - this.filled, chunk.length - at);
        data.set(chunk.subarray(at, at + take), this.filled);
        this.filled += take;
        at += take;
        if (this.filled < data.length) {
          break;
        }
        this.keeping.store(this.keeping.kept);
        this.keeping = undefined;
      }
      const take = Math.min(this.drop, chunk.length - at);
      this.drop -= take;
      at += take;
      if (this.drop === 0) {
        this.nextBlock();
      }
    }
    return this.done;
  }

  skippable(): number {
    return this.want === 0 && !this.keeping && !this.done ? this.drop : 0;
  }

  skip(count: number): void {
    this.drop -= Math.min(count, this.drop);
    if (this.drop === 0 && this.want === 0 && !this.keeping) {
      this.nextBlock();
    }
  }

  /**
   * Told that the bytes have ended. Old files end with a bare "ENDB" and its
   * four-byte length, eight bytes and not a whole block header, so the walker
   * is still waiting for the rest of a header that is not coming.
   */
  finish(): void {
    if (this.done || this.ended || !this.header || this.header.large || this.want === 0) {
      return;
    }
    const head = this.head;
    if (
      this.have >= LEGACY_END &&
      head[0] === 0x45 &&
      head[1] === 0x4e &&
      head[2] === 0x44 &&
      head[3] === 0x42
    ) {
      this.blocks++;
      this.ended = true;
      this.done = true;
    }
  }

  private nextBlock(): void {
    this.want = this.blockHead;
    this.have = 0;
  }

  private stop(fatal: string): void {
    this.fatal = fatal;
    this.done = true;
  }

  private fileHeader(): void {
    const head = this.head;
    if (String.fromCharCode(...head.subarray(0, 7)) !== 'BLENDER') {
      this.stop(NOT_BLEND);
      return;
    }
    const legacy = head[7] === 0x2d || head[7] === 0x5f; // "-" or "_"
    if (legacy) {
      const version = digits(head, 9, 12);
      if ((head[8] !== 0x76 && head[8] !== 0x56) || version === undefined) {
        this.stop(NOT_BLEND);
        return;
      }
      if (head[8] === 0x56) {
        this.stop(BIG_ENDIAN);
        return;
      }
      const pointerSize = head[7] === 0x2d ? 8 : 4;
      this.header = { pointerSize, large: false, fileVersion: version };
      this.blockHead = pointerSize === 8 ? 24 : 20;
      this.nextBlock();
      return;
    }
    // "BLENDER17-01v0500": the header's length, then the layout version.
    const size = digits(head, 7, 9);
    if (size === undefined) {
      this.stop(NOT_BLEND);
      return;
    }
    if (size < LARGE_HEAD || size > MAX_HEAD) {
      this.stop(NEWER_LAYOUT);
      return;
    }
    if (this.have < size) {
      this.want = size;
      return;
    }
    const layout = digits(head, 10, 12);
    const version = digits(head, 13, 17);
    if (head[9] !== 0x2d || layout === undefined || version === undefined) {
      this.stop(NOT_BLEND);
      return;
    }
    if (head[12] === 0x56) {
      this.stop(BIG_ENDIAN);
      return;
    }
    if (head[12] !== 0x76) {
      this.stop(NOT_BLEND);
      return;
    }
    if (layout !== 1) {
      this.stop(NEWER_LAYOUT);
      return;
    }
    this.header = { pointerSize: 8, large: true, fileVersion: version };
    this.blockHead = 32;
    this.nextBlock();
  }

  private blockHeader(): void {
    const header = this.header as BlendHeader;
    const view = this.headView;
    let length: number;
    let sdna: number;
    if (header.large) {
      sdna = view.getInt32(4, true);
      const long = view.getBigInt64(16, true);
      length = long >= 0n && long <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(long) : -1;
    } else {
      length = view.getInt32(4, true);
      sdna = view.getInt32(header.pointerSize === 8 ? 16 : 12, true);
    }
    if (length < 0) {
      this.problem = BAD_BLOCK;
      this.done = true;
      return;
    }
    this.blocks++;
    this.want = 0;
    this.drop = length;
    this.filled = 0;
    const head = this.head;
    // A data-block's code is two capitals and two zero bytes: "OB", "ME".
    if (head[2] === 0 && head[3] === 0 && isUpper(head[0]) && isUpper(head[1])) {
      this.dataBlock(String.fromCharCode(head[0], head[1]), sdna, length);
      return;
    }
    const code = String.fromCharCode(head[0], head[1], head[2], head[3]);
    if (code === 'ENDB') {
      this.ended = true;
      this.done = true;
    } else if (code === 'REND') {
      if (this.scenes.length < MAX_SCENES) {
        this.keep(code, sdna, length, REND_KEEP, (kept) => this.scenes.push(kept));
      }
    } else if (code === 'TEST') {
      if (!this.thumbnail && !this.thumbnailTooBig) {
        if (length > THUMB_KEEP) {
          this.thumbnailTooBig = true;
        } else {
          this.keep(code, sdna, length, THUMB_KEEP, (kept) => {
            this.thumbnail = kept;
          });
        }
      }
    } else if (code === 'GLOB') {
      if (!this.global) {
        this.keep(code, sdna, length, GLOB_KEEP, (kept) => {
          this.global = kept;
        });
      }
    } else if (code === 'DNA1') {
      if (!this.dna && !this.dnaTooBig) {
        if (length > MAX_DNA) {
          this.dnaTooBig = true;
        } else {
          this.keep(code, sdna, length, MAX_DNA, (kept) => {
            this.dna = kept;
          });
        }
      }
    }
  }

  private dataBlock(code: string, sdna: number, length: number): void {
    this.counts.set(code, (this.counts.get(code) ?? 0) + 1);
    // "ID" stands in for a data-block that lives in the library named just before it.
    if (code === 'ID') {
      if (this.library) {
        this.library.linked = (this.library.linked ?? 0) + 1;
      }
      return;
    }
    const pointerSize = (this.header as BlendHeader).pointerSize;
    if (code === 'LI') {
      this.library = undefined;
    }
    const kept = this.keptOf.get(code) ?? 0;
    if (kept >= MAX_KEPT_PER_CODE || this.ids.length >= MAX_KEPT) {
      // Past the cap the start is not kept, but the library it names is still counted.
      if (code !== 'LI') {
        this.keep(code, sdna, length, REF_END * pointerSize, (whole) => this.tally(whole));
      }
      return;
    }
    this.keptOf.set(code, kept + 1);
    const most = code === 'SC' && kept < MAX_SCENES ? KEEP_SCENE : KEEP_ID;
    const block = this.keep(code, sdna, length, most, (whole) => {
      this.ids.push(whole);
      if (code !== 'LI') {
        this.tally(whole);
      }
    });
    if (code === 'LI') {
      block.linked = 0;
      block.address = this.address(this.headView, 8, pointerSize);
      this.library = block;
    }
  }

  private address(view: DataView, at: number, size: number): bigint {
    return size === 8 ? view.getBigUint64(at, true) : BigInt(view.getUint32(at, true));
  }

  /** Count the library a data-block's ID points at. `lib` follows `next`, `prev` and `newid`. */
  private tally(kept: Kept): void {
    const size = (this.header as BlendHeader).pointerSize;
    if (kept.data.length < REF_END * size) {
      return;
    }
    const view = new DataView(kept.data.buffer, kept.data.byteOffset, kept.data.length);
    const lib = this.address(view, (REF_END - 1) * size, size);
    if (lib === 0n) {
      return;
    }
    const seen = this.libraryRefs.get(lib);
    if (seen !== undefined) {
      this.libraryRefs.set(lib, seen + 1);
    } else if (this.libraryRefs.size < MAX_LIBRARY_REFS) {
      this.libraryRefs.set(lib, 1);
    }
  }

  private keep(
    code: string,
    sdna: number,
    length: number,
    most: number,
    store: (kept: Kept) => void,
  ): Kept {
    const size = Math.min(length, most);
    const kept: Kept = { code, sdna, length, data: new Uint8Array(size) };
    this.drop = length - size;
    if (size === 0) {
      store(kept);
    } else {
      this.keeping = { kept, store };
    }
    return kept;
  }
}
