// Feeding a .blend to its reader as a stream of unpacked bytes.
//
// Blender saves a file as it is, or compressed whole: gzip until 3.0,
// Zstandard since (a run of small frames, so Blender can seek in it). The
// reader walks the file once from front to back, so it takes the bytes as a
// stream and never needs them all at once. A plain file is read in pieces, and
// the parts the reader says it does not want are not read at all. A compressed
// one is held in memory as it is on disk, up to a limit, and unpacked a piece
// at a time.
//
// No `vscode` import: this runs in the file-info worker.
import type { ByteSource } from '../binary/reader';
import { ReadError } from '../binary/reader';
import { gunzipUntil, unzstdUntil } from '../pkg/decompress';

/** What takes the unpacked bytes. */
export interface BlendSink {
  /** Take the next bytes. Returns true when nothing more is wanted. */
  push(chunk: Uint8Array): boolean;
  /** How many of the bytes that come next would be thrown away unread. */
  skippable(): number;
  /** Told that `count` bytes were passed over without being pushed. */
  skip(count: number): void;
  /** Told that the bytes ran out, as opposed to the sink saying it had enough. */
  finish?(): void;
}

export interface Unpacked {
  compression: 'none' | 'gzip' | 'zstd';
  /** Unpacked bytes handed over or passed over. */
  unpacked: number;
  /** Why the stream stopped early, when it did. */
  problem?: string;
}

const PIECE = 256 * 1024;

/** The most of a compressed file that is held in memory to unpack. */
export const MAX_PACKED = 512 * 1024 * 1024;
/** The most unpacked data that is walked. */
export const MAX_UNPACKED = 8 * 1024 * 1024 * 1024;

export const PACKED_TOO_BIG =
  'its compressed data is larger than MarkCopy will unpack, so only the start of it was read.';

// A Blender frame holds a megabyte or two, and a megabyte of zeros packs into
// a few dozen bytes, so the frame count is bounded by the input and not by a
// constant. The same goes for the bytes the decoder moves: sixteen times the
// output for a two-megabyte window, and the output is rarely more than a
// hundred times the input.
const zstdLimits = (length: number) => ({
  maxFrames: 16 + Math.floor(length / 16),
  maxShift: 4 * 1024 * 1024 * 1024 + 2048 * length,
});

async function readAll(source: ByteSource, length: number): Promise<Uint8Array> {
  const out = new Uint8Array(length);
  let done = 0;
  while (done < length) {
    const piece = await source.read(done, Math.min(1024 * 1024, length - done));
    if (piece.length === 0) {
      break;
    }
    out.set(piece.subarray(0, Math.min(piece.length, length - done)), done);
    done += piece.length;
  }
  return done < length ? out.subarray(0, done) : out;
}

async function plain(source: ByteSource, sink: BlendSink): Promise<number> {
  let pos = 0;
  while (pos < source.size) {
    // A mesh's arrays or a packed image run to megabytes the reader has no use for.
    const jump = Math.min(sink.skippable(), source.size - pos);
    if (jump >= PIECE) {
      sink.skip(jump);
      pos += jump;
      continue;
    }
    const piece = await source.read(pos, Math.min(PIECE, source.size - pos));
    if (piece.length === 0) {
      break;
    }
    pos += piece.length;
    if (sink.push(piece)) {
      break;
    }
  }
  return pos;
}

/** Hand the file's unpacked bytes to `sink`, from the start, until it has enough or they run out. */
export async function unpackBlend(
  source: ByteSource,
  sink: BlendSink,
  budget: number = MAX_UNPACKED,
): Promise<Unpacked> {
  const magic = await source.read(0, Math.min(4, source.size));
  const gzip = magic.length >= 2 && magic[0] === 0x1f && magic[1] === 0x8b;
  const zstd =
    magic.length >= 4 &&
    magic[0] === 0x28 &&
    magic[1] === 0xb5 &&
    magic[2] === 0x2f &&
    magic[3] === 0xfd;
  if (!gzip && !zstd) {
    const unpacked = await plain(source, sink);
    sink.finish?.();
    return { compression: 'none', unpacked };
  }
  const cut = source.size > MAX_PACKED;
  const data = await readAll(source, Math.min(source.size, MAX_PACKED));
  let unpacked = 0;
  let problem: string | undefined;
  let enough = false;
  const onChunk = (chunk: Uint8Array): boolean => {
    unpacked += chunk.length;
    enough = sink.push(chunk);
    return enough;
  };
  try {
    if (gzip) {
      gunzipUntil(data, budget, onChunk);
    } else {
      unzstdUntil(data, budget, onChunk, zstdLimits(data.length));
    }
  } catch (error) {
    if (!(error instanceof ReadError)) {
      throw error;
    }
    problem = error.message;
  }
  if (cut && !enough) {
    problem = PACKED_TOO_BIG;
  }
  if (!enough && !problem) {
    sink.finish?.();
  }
  return { compression: gzip ? 'gzip' : 'zstd', unpacked, problem };
}
