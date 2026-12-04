// Pure helpers for the audio preview (src/webview/audio.ts), kept apart so the
// tests can drive them without a DOM.
import { AUDIO_TAG_KEYS, type AudioDetails, type AudioTagKey } from '../messages/audioDetails';
import { formatBytes, formatDuration } from './videoInfo';

/** Playback rates the speed button and the J and L keys walk, slowest first. */
export const AUDIO_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** Seek distances: the arrow keys and the Back and Forward buttons, and Shift plus an arrow. */
export const SEEK_STEP = 5;
export const SEEK_STEP_LONG = 30;

/** The speed `direction` rungs from `rate` on the ladder, stopping at either end. */
export function stepSpeed(rate: number, direction: 1 | -1): number {
  // Start from the rung nearest the current rate, so an off-ladder rate still steps sensibly.
  let nearest = 0;
  for (let i = 1; i < AUDIO_SPEEDS.length; i++) {
    if (Math.abs(AUDIO_SPEEDS[i] - rate) < Math.abs(AUDIO_SPEEDS[nearest] - rate)) {
      nearest = i;
    }
  }
  const next = Math.min(AUDIO_SPEEDS.length - 1, Math.max(0, nearest + direction));
  return AUDIO_SPEEDS[next];
}

/** The speed button's next rate: one rung up, back to the slowest after the fastest. */
export function cycleSpeed(rate: number): number {
  const up = stepSpeed(rate, 1);
  return up === rate ? AUDIO_SPEEDS[0] : up;
}

/** `time` moved by `delta` seconds, kept inside the file. An unknown duration only floors at zero. */
export function seekTarget(time: number, delta: number, duration: number): number {
  const target = Math.max(0, time + delta);
  return Number.isFinite(duration) && duration > 0 ? Math.min(duration, target) : target;
}

/** The position readout: `m:ss / m:ss`, or `h:mm:ss` once either side reaches an hour. */
export function positionReadout(time: number, duration: number): string {
  return `${formatDuration(time)} / ${formatDuration(duration)}`;
}

/** The file's extension in upper case, without the dot; empty when it has none. */
export function formatOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : '';
}

/** The info line under the file name: format, size and duration, whichever are known. */
export function infoLine(name: string, bytes: number, duration: number): string {
  const parts = [formatOf(name), formatBytes(bytes)];
  if (Number.isFinite(duration) && duration > 0) {
    parts.push(formatDuration(duration));
  }
  return parts.filter(Boolean).join(' · ');
}

/**
 * What to tell the reader when the <audio> element gives up on the file. It names
 * the extension and says VS Code cannot decode it. M4A and AAC get the likely
 * reason, since VS Code's Chromium ships without an AAC decoder.
 */
export function describeAudioError(name: string): string {
  const ext = formatOf(name).toLowerCase();
  const label = ext ? `.${ext}` : 'this';
  const why =
    ext === 'm4a' || ext === 'aac'
      ? ' These files usually hold AAC, which VS Code cannot decode.'
      : ' The file may be damaged, or use a codec VS Code cannot decode.';
  return `VS Code cannot play ${name}: it cannot decode ${label} audio.${why} Try opening it in your default player.`;
}

// ---------------------------------------------------------------------------
// Waveform and levels
// ---------------------------------------------------------------------------

/** Files above this many bytes are not decoded for a waveform: the decoded PCM is ~10x the file. */
export const WAVEFORM_SIZE_CAP = 150 * 1024 * 1024;

/**
 * Decoded-memory budget for the waveform: decodeAudioData materialises 32-bit float
 * PCM, so the encoded size says little (a 2 h stereo MP3 of 86 MB decodes to ~2.5 GB).
 * 1 GiB is 48000 Hz x 2 channels x 4 bytes = 384000 bytes/s, about 46 min of 48 kHz stereo.
 */
export const WAVEFORM_DECODE_BUDGET = 1024 * 1024 * 1024;

/**
 * Estimated bytes decodeAudioData will hold: duration x sample rate x channels x 4.
 * The context may resample up, so the rate is never taken below 48 kHz; channels are
 * ffprobe's when known, else 2. NaN when the duration is not finite.
 */
export function decodedBytes(duration: number, sampleRate?: number, channels?: number): number {
  if (!Number.isFinite(duration) || duration < 0) {
    return NaN;
  }
  const rate = Math.max(48000, sampleRate && sampleRate > 0 ? sampleRate : 0);
  const ch = channels && channels > 0 ? channels : 2;
  return duration * rate * ch * 4;
}

/** Spoken length for the skip line: "1 h 58 min", "46 min", "40 s". */
function spokenDuration(seconds: number): string {
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) {
    return m > 0 ? `${h} h ${m} min` : `${h} h`;
  }
  return m > 0 ? `${m} min` : `${total} s`;
}

/** The one line shown when the decoded size would pass the budget, or the length is unknown. */
export function waveformTooLong(duration: number): string {
  return Number.isFinite(duration)
    ? `Waveform skipped: ${spokenDuration(duration)} is too long to decode here.`
    : 'Waveform skipped: the length of this file is not known.';
}

/** Peaks kept per channel. The canvas folds them down to its pixel width at draw time. */
export const PEAK_BUCKETS = 2000;

/** A sample at or beyond this magnitude counts as clipped. */
export const CLIP_THRESHOLD = 0.999;

/** Samples processed between yields to the event loop, so a long file does not freeze the page. */
const CHUNK_SAMPLES = 1 << 21;

/** The one line shown instead of a waveform for a file over the cap. */
export function waveformSkipped(bytes: number): string {
  return `Waveform skipped: ${formatBytes(bytes)} is over the ${formatBytes(WAVEFORM_SIZE_CAP)} limit for decoding.`;
}

export interface AudioAnalysis {
  /** Per channel, `[min0, max0, min1, max1, ...]` for each bucket, in -1..1. */
  peaks: Float32Array[];
  buckets: number;
  /** Largest |sample| over all channels, 0..1 (can exceed 1 for float files). */
  peak: number;
  /** Root mean square over all samples of all channels. */
  rms: number;
  /** Samples with |x| >= CLIP_THRESHOLD, all channels. */
  clipped: number;
  /** Samples per channel. */
  length: number;
}

/**
 * Min and max per bucket for every channel, plus whole-file levels, in one pass.
 * Yields through `yieldFn` after each ~2M samples (default: a macrotask) so a
 * long decode does not block the page.
 */
export async function analyzeChannels(
  channels: ArrayLike<number>[],
  buckets: number = PEAK_BUCKETS,
  yieldFn: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 0)),
): Promise<AudioAnalysis> {
  const length = channels.length > 0 ? channels[0].length : 0;
  const count = Math.max(1, Math.min(buckets, length));
  const peaks = channels.map(() => new Float32Array(count * 2));
  let peak = 0;
  let sumSquares = 0;
  let clipped = 0;
  let sinceYield = 0;
  for (let c = 0; c < channels.length; c++) {
    const data = channels[c];
    const out = peaks[c];
    for (let b = 0; b < count; b++) {
      const from = Math.floor((b * length) / count);
      const to = Math.floor(((b + 1) * length) / count);
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = from; i < to; i++) {
        const x = data[i];
        if (x < lo) {
          lo = x;
        }
        if (x > hi) {
          hi = x;
        }
        const a = x < 0 ? -x : x;
        if (a > peak) {
          peak = a;
        }
        if (a >= CLIP_THRESHOLD) {
          clipped++;
        }
        sumSquares += x * x;
      }
      out[b * 2] = lo === Infinity ? 0 : lo;
      out[b * 2 + 1] = hi === -Infinity ? 0 : hi;
      sinceYield += to - from;
      if (sinceYield >= CHUNK_SAMPLES) {
        sinceYield = 0;
        await yieldFn();
      }
    }
  }
  const total = length * channels.length;
  return {
    peaks,
    buckets: count,
    peak,
    rms: total > 0 ? Math.sqrt(sumSquares / total) : 0,
    clipped,
    length,
  };
}

// ---------------------------------------------------------------------------
// Channel meters
// ---------------------------------------------------------------------------
// The meters play back levels taken from the same decode as the waveform, so the
// <audio> element is never routed through Web Audio. Each channel keeps a peak and
// an RMS value per short window; the page reads the windows the playhead has crossed
// since its last frame and applies meter ballistics to them.

/** Meter windows per second: 20 ms each, finer than a display frame. */
export const METER_RATE = 50;
/** The bottom of the meter scale, in dBFS. */
export const METER_FLOOR_DB = -60;
/** How fast a bar falls once the level drops, in dB per second. */
export const METER_FALL_DB_PER_S = 20;
/** How long the peak-hold tick stays before it follows the bar down. */
export const METER_HOLD_S = 1.5;
/** The scale marks drawn under the bars, in dBFS. */
export const METER_TICKS = [-60, -48, -36, -24, -18, -12, -6, -3, 0];

export interface MeterEnvelope {
  /** Largest |sample| in each window, linear. */
  peak: Float32Array;
  /** Root mean square of each window, linear. */
  rms: Float32Array;
}

/**
 * Peak and RMS per `1 / rate` second window for every channel. Yields like
 * analyzeChannels, so a long file does not block the page.
 */
export async function meterEnvelopes(
  channels: ArrayLike<number>[],
  sampleRate: number,
  rate: number = METER_RATE,
  yieldFn: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 0)),
): Promise<MeterEnvelope[]> {
  const length = channels.length > 0 ? channels[0].length : 0;
  // Window edges come from the cumulative position, not a rounded window length: at
  // 11,025 Hz a window is 220.5 samples, and 221 each would drift a minute in.
  const size = sampleRate / rate > 1 ? sampleRate / rate : 1;
  const count = Math.ceil(length / size - 1e-9);
  const out: MeterEnvelope[] = [];
  let sinceYield = 0;
  for (const data of channels) {
    const peak = new Float32Array(count);
    const rms = new Float32Array(count);
    for (let w = 0; w < count; w++) {
      const from = Math.round(w * size);
      const to = Math.min(length, Math.round((w + 1) * size));
      let hi = 0;
      let sum = 0;
      for (let i = from; i < to; i++) {
        const x = data[i];
        const a = x < 0 ? -x : x;
        if (a > hi) {
          hi = a;
        }
        sum += x * x;
      }
      peak[w] = hi;
      rms[w] = to > from ? Math.sqrt(sum / (to - from)) : 0;
      sinceYield += to - from;
      if (sinceYield >= CHUNK_SAMPLES) {
        sinceYield = 0;
        await yieldFn();
      }
    }
    out.push({ peak, rms });
  }
  return out;
}

/** The window that holds `seconds`, or -1 before the start or for a bad time. */
export function meterIndex(seconds: number, rate: number = METER_RATE): number {
  return Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds * rate) : -1;
}

/** The loudest peak and RMS across windows `from..to` inclusive; zero outside the envelope. */
export function windowLevels(
  env: MeterEnvelope,
  from: number,
  to: number,
): { peak: number; rms: number } {
  const lo = Math.max(0, Math.min(from, to));
  const hi = Math.min(env.peak.length - 1, Math.max(from, to));
  let peak = 0;
  let rms = 0;
  for (let w = lo; w <= hi; w++) {
    peak = Math.max(peak, env.peak[w]);
    rms = Math.max(rms, env.rms[w]);
  }
  return { peak, rms };
}

/** A level as the meter shows it: dBFS, never below the floor. */
export function meterDb(level: number): number {
  return Math.max(METER_FLOOR_DB, toDb(level));
}

/**
 * One frame of meter ballistics: the bar jumps up to a louder level at once and
 * falls toward a quieter one at METER_FALL_DB_PER_S, never below the floor.
 */
export function meterFall(shownDb: number, targetDb: number, dtSeconds: number): number {
  const target = Math.max(METER_FLOOR_DB, targetDb);
  if (!(target < shownDb)) {
    return target;
  }
  return Math.max(target, shownDb - METER_FALL_DB_PER_S * Math.max(0, dtSeconds));
}

/** Where a dBFS value sits along the bar, 0 at the floor and 1 at 0 dBFS. */
export function meterFraction(db: number): number {
  if (!(db > METER_FLOOR_DB)) {
    return 0;
  }
  return Math.min(1, (db - METER_FLOOR_DB) / -METER_FLOOR_DB);
}

/** The short name of each channel, in the order Web Audio decodes them. */
export function channelLabels(count: number): string[] {
  const named: Record<number, string[]> = {
    1: ['M'],
    2: ['L', 'R'],
    4: ['L', 'R', 'SL', 'SR'],
    6: ['L', 'R', 'C', 'LFE', 'SL', 'SR'],
  };
  return named[count] ?? Array.from({ length: count }, (_, i) => String(i + 1));
}

const LAYOUT_LABELS: Record<string, string[]> = {
  mono: ['M'],
  stereo: ['L', 'R'],
  '2.1': ['L', 'R', 'LFE'],
  '3.0': ['L', 'R', 'C'],
  '3.1': ['L', 'R', 'C', 'LFE'],
  quad: ['L', 'R', 'BL', 'BR'],
  '4.0': ['L', 'R', 'C', 'BC'],
  '4.1': ['L', 'R', 'C', 'LFE', 'BC'],
  '5.0': ['L', 'R', 'C', 'BL', 'BR'],
  '5.0(side)': ['L', 'R', 'C', 'SL', 'SR'],
  '5.1': ['L', 'R', 'C', 'LFE', 'BL', 'BR'],
  '5.1(side)': ['L', 'R', 'C', 'LFE', 'SL', 'SR'],
  '6.1': ['L', 'R', 'C', 'LFE', 'BC', 'SL', 'SR'],
  '7.1': ['L', 'R', 'C', 'LFE', 'BL', 'BR', 'SL', 'SR'],
};

/**
 * Lane names for a file's probed channel layout (ffprobe's `channel_layout`, in the
 * file's own channel order). A layout that is missing, unknown or does not match the
 * channel count gets numbered lanes: a guess would send someone to the wrong speaker.
 */
export function layoutLabels(count: number, layout: string | undefined): string[] {
  const named = layout ? LAYOUT_LABELS[layout] : undefined;
  return named && named.length === count
    ? named
    : Array.from({ length: count }, (_, i) => String(i + 1));
}
/** The number beside a bar: the held peak to one place, or `-inf` at the floor. */
export function meterReadout(db: number): string {
  return db > METER_FLOOR_DB ? db.toFixed(1) : '-inf';
}

/** A linear level in dBFS, or -Infinity for silence. */
export function toDb(level: number): number {
  return level > 0 ? 20 * Math.log10(level) : -Infinity;
}

/** A level as shown: `-3.0 dBFS`, or `silent` when there is nothing there. */
export function formatLevel(level: number): string {
  const db = toDb(level);
  return Number.isFinite(db) ? `${db.toFixed(1)} dBFS` : 'silent';
}

/** The clipped-sample row: `none`, or the count with its share of all samples. */
export function formatClipping(clipped: number, length: number, channels: number): string {
  if (clipped <= 0) {
    return 'none';
  }
  const total = length * channels;
  const ratio = total > 0 ? clipped / total : 0;
  const share = total > 0 ? ` (${(ratio * 100).toFixed(ratio < 0.0001 ? 4 : 2)}%)` : '';
  return `${clipped.toLocaleString('en-US')} ${clipped === 1 ? 'sample' : 'samples'}${share}`;
}

/** `h:mm:ss.mmm`, the precise duration the details panel shows. */
export function formatPreciseDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '';
  }
  const ms = Math.round(seconds * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const sec = Math.floor((ms % 60_000) / 1000);
  const milli = ms % 1000;
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(milli).padStart(3, '0')}`;
}

/** `44.1 kHz`, `48 kHz`. */
export function formatSampleRate(hz: number): string {
  return `${Number((hz / 1000).toFixed(3))} kHz`;
}

/** `320 kbps`. */
export function formatBitRate(bps: number): string {
  return `${Math.round(bps / 1000)} kbps`;
}

/** The channel row: `2 (stereo)`, `1 (mono)`, or just the count. */
export function formatChannels(channels: number, layout?: string): string {
  return layout ? `${channels} (${layout})` : String(channels);
}

/** The time under a pointer at `x` pixels into a bar `width` wide, clamped to the file. */
export function timeAtX(x: number, width: number, duration: number): number {
  if (!(width > 0) || !Number.isFinite(duration) || duration <= 0) {
    return 0;
  }
  return Math.min(1, Math.max(0, x / width)) * duration;
}

const TAG_LABELS: Record<AudioTagKey, string> = {
  title: 'Title',
  artist: 'Artist',
  album: 'Album',
  albumArtist: 'Album artist',
  date: 'Date',
  track: 'Track',
  genre: 'Genre',
  comment: 'Comment',
};

/** What the browser itself found out by decoding, used for rows ffprobe did not supply. */
export interface DecodedFacts {
  duration?: number;
  channels?: number;
  sampleRate?: number;
  peak?: number;
  rms?: number;
  clipped?: number;
  length?: number;
}

export type DetailRow = [label: string, value: string];

/**
 * The panel's rows in display order. ffprobe's facts win; the decode fills in
 * duration, channels and sample rate when ffprobe gave none. A row with no value
 * is left out, never shown as a dash.
 */
export function detailRows(
  fileName: string,
  fileBytes: number,
  probe: AudioDetails | undefined,
  decoded: DecodedFacts | undefined,
): DetailRow[] {
  const rows: DetailRow[] = [];
  const add = (label: string, value: string | undefined): void => {
    if (value) {
      rows.push([label, value]);
    }
  };
  const channels = probe?.channels ?? decoded?.channels;
  const sampleRate = probe?.sampleRate ?? decoded?.sampleRate;
  const duration = probe?.duration ?? decoded?.duration;
  add('Format', probe?.format ?? (formatOf(fileName) || undefined));
  add('Codec', probe?.codec);
  add('Sample rate', sampleRate ? formatSampleRate(sampleRate) : undefined);
  add('Channels', channels ? formatChannels(channels, probe?.layout) : undefined);
  add('Bit depth', probe?.bitDepth ? `${probe.bitDepth}-bit` : undefined);
  add('Bitrate', probe?.bitRate ? formatBitRate(probe.bitRate) : undefined);
  add('Duration', duration ? formatPreciseDuration(duration) : undefined);
  add('File size', fileBytes > 0 ? formatBytes(fileBytes) : undefined);
  if (decoded?.peak !== undefined && decoded.rms !== undefined) {
    add('Peak', formatLevel(decoded.peak));
    add('RMS', formatLevel(decoded.rms));
    add(
      'Clipping',
      formatClipping(decoded.clipped ?? 0, decoded.length ?? 0, decoded.channels ?? channels ?? 1),
    );
  }
  return rows;
}

/** The tag rows, in display order. */
export function tagRows(probe: AudioDetails | undefined): DetailRow[] {
  const rows: DetailRow[] = [];
  for (const key of AUDIO_TAG_KEYS) {
    const value = probe?.tags?.[key];
    if (value) {
      rows.push([TAG_LABELS[key], value]);
    }
  }
  return rows;
}

/** The panel as Markdown for the clipboard: a heading, then `- **Label:** value` lines. */
export function detailsMarkdown(fileName: string, rows: DetailRow[], tags: DetailRow[]): string {
  const oneLine = (value: string): string => value.replace(/\s*\n\s*/g, ' ');
  const lines = [`## ${fileName}`, ''];
  for (const [label, value] of rows) {
    lines.push(`- **${label}:** ${oneLine(value)}`);
  }
  if (tags.length > 0) {
    lines.push('', '### Tags', '');
    for (const [label, value] of tags) {
      lines.push(`- **${label}:** ${oneLine(value)}`);
    }
  }
  return lines.join('\n') + '\n';
}

function positiveNumber(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

function shortText(raw: unknown, max: number): string | undefined {
  return typeof raw === 'string' && raw !== '' ? raw.slice(0, max) : undefined;
}

/**
 * Check a `details` message from the host before the page renders it. Anything of
 * the wrong type is dropped, strings are capped, and an unusable message is
 * `undefined`. The result is rendered with textContent only.
 */
export function parseDetails(raw: unknown): AudioDetails | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const r = raw as Record<string, unknown>;
  const details: AudioDetails = {};
  const format = shortText(r.format, 80);
  const codec = shortText(r.codec, 80);
  const layout = shortText(r.layout, 32);
  if (format) {
    details.format = format;
  }
  if (codec) {
    details.codec = codec;
  }
  if (layout) {
    details.layout = layout;
  }
  const sampleRate = positiveNumber(r.sampleRate);
  const channels = positiveNumber(r.channels);
  const bitDepth = positiveNumber(r.bitDepth);
  const bitRate = positiveNumber(r.bitRate);
  const duration = positiveNumber(r.duration);
  if (sampleRate) {
    details.sampleRate = sampleRate;
  }
  if (channels) {
    details.channels = Math.round(channels);
  }
  if (bitDepth) {
    details.bitDepth = bitDepth;
  }
  if (bitRate) {
    details.bitRate = bitRate;
  }
  if (duration) {
    details.duration = duration;
  }
  if (typeof r.tags === 'object' && r.tags !== null && !Array.isArray(r.tags)) {
    const tags: Partial<Record<AudioTagKey, string>> = {};
    for (const key of AUDIO_TAG_KEYS) {
      const value = shortText((r.tags as Record<string, unknown>)[key], 1000);
      if (value) {
        tags[key] = value;
      }
    }
    if (Object.keys(tags).length > 0) {
      details.tags = tags;
    }
  }
  return Object.keys(details).length > 0 ? details : undefined;
}
