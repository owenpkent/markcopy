// The wire format for channel meter levels, shared by the video host (which
// measures them with ffmpeg) and the page (which draws them). One byte per value:
//
//   0        silence, or anything at or below the -60 dBFS meter floor
//   1..254   -60 dBFS to just under full scale, in steps of 60/253 dB (~0.24 dB); the\n//            top byte decodes to no more than 0.998, so it never reads as clipped
//   255      full scale (|x| >= METER_CLIP), which lights the clip light
//
// Bytes are channel-major: for each channel, its peak windows then its RMS windows.
// A one-hour stereo track at 50 windows a second is 720 kB, under 1 MB as base64.
// Free of `vscode` and of any DOM or Node API, so both bundles can import it.

/** A level at or beyond this counts as clipped; equal to CLIP_THRESHOLD in src/webview/audioInfo.ts. */
export const METER_CLIP = 0.999;
const FLOOR_DB = -60;
const STEPS = 253;
/** The loudest level a byte below 255 decodes to, so a level under METER_CLIP never reads as clipped. */
const UNCLIPPED_MAX = 0.998;

export interface LevelPair {
  peak: ArrayLike<number>;
  rms: ArrayLike<number>;
}

/** One linear level as a byte. */
export function quantizeLevel(level: number): number {
  if (!(level > 0)) {
    return 0;
  }
  if (level >= METER_CLIP) {
    return 255;
  }
  const db = 20 * Math.log10(level);
  if (!(db > FLOOR_DB)) {
    return 0;
  }
  return Math.min(254, Math.max(1, 1 + Math.round(((db - FLOOR_DB) / -FLOOR_DB) * STEPS)));
}

/** A byte back to a linear level. */
export function dequantizeLevel(byte: number): number {
  if (byte <= 0) {
    return 0;
  }
  if (byte >= 255) {
    return 1;
  }
  return Math.min(UNCLIPPED_MAX, 10 ** ((FLOOR_DB + ((byte - 1) / STEPS) * -FLOOR_DB) / 20));
}

/** Every channel's peak and RMS windows as bytes. All channels must have the same length. */
export function packLevels(levels: LevelPair[]): Uint8Array {
  const windows = levels.length > 0 ? levels[0].peak.length : 0;
  const out = new Uint8Array(levels.length * windows * 2);
  let at = 0;
  for (const { peak, rms } of levels) {
    for (let w = 0; w < windows; w++) {
      out[at++] = quantizeLevel(peak[w]);
    }
    for (let w = 0; w < windows; w++) {
      out[at++] = quantizeLevel(rms[w]);
    }
  }
  return out;
}

/**
 * Bytes back to per-channel linear levels, or undefined when the length does not
 * divide into `channels` pairs of equal runs.
 */
export function unpackLevels(
  bytes: Uint8Array,
  channels: number,
): { peak: Float32Array; rms: Float32Array }[] | undefined {
  if (!Number.isInteger(channels) || channels < 1 || bytes.length % (channels * 2) !== 0) {
    return undefined;
  }
  const windows = bytes.length / (channels * 2);
  const table = new Float32Array(256);
  for (let b = 0; b < 256; b++) {
    table[b] = dequantizeLevel(b);
  }
  const out: { peak: Float32Array; rms: Float32Array }[] = [];
  let at = 0;
  for (let c = 0; c < channels; c++) {
    const peak = new Float32Array(windows);
    const rms = new Float32Array(windows);
    for (let w = 0; w < windows; w++) {
      peak[w] = table[bytes[at++]];
    }
    for (let w = 0; w < windows; w++) {
      rms[w] = table[bytes[at++]];
    }
    out.push({ peak, rms });
  }
  return out;
}
