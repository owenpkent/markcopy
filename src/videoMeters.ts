// The video preview's channel meter pass: ffmpeg decodes the file's first audio
// track to raw 32-bit float PCM on stdout, MeterStream turns it into a peak and an
// RMS value per 20 ms window per channel as it arrives, and the result is packed one
// byte per value (src/meterCodec.ts) for the page. Nothing is written to disk and
// the PCM is never held whole. The pass runs on one thread (`-threads 1`) so a long
// file costs one core for a while rather than the whole machine. Free of `vscode`.
import { packLevels } from './meterCodec';
import { MAX_METER_CHANNELS, MAX_PAD_SECONDS, MeterStream, STREAM_METER_RATE } from './meterStream';
import { run } from './videoProxy';

/** The meters message the host posts to the video page. */
export interface MetersMessage {
  type: 'meters';
  channels: number;
  /** Windows per second. */
  rate: number;
  /** packLevels() output, base64. */
  data: string;
  /** ffprobe's channel layout (5.1, 3.1), when the track names one; the page labels lanes from it. */
  layout?: string;
}

/** ffmpeg arguments for the PCM pass over `input`'s first audio stream. */
export function meterArgs(input: string): string[] {
  return [
    '-nostdin',
    '-v',
    'error',
    '-threads',
    '1',
    '-i',
    input,
    '-map',
    '0:a:0',
    '-vn',
    '-sn',
    '-dn',
    '-c:a',
    'pcm_f32le',
    '-f',
    'f32le',
    'pipe:1',
  ];
}

/** Whether a probed track can be metered: some channels, within the cap, and a rate, and a start offset the stream can pad (a later track is not metered, not metered early). */
export function canMeter(
  channels: number | undefined,
  sampleRate: number | undefined,
  leadSec = 0,
): boolean {
  return (
    leadSec <= MAX_PAD_SECONDS &&
    Number.isInteger(channels) &&
    (channels ?? 0) >= 1 &&
    (channels ?? 0) <= MAX_METER_CHANNELS &&
    Number.isFinite(sampleRate) &&
    (sampleRate ?? 0) > 0
  );
}

/**
 * Measure `input`'s first audio track. Rejects if ffmpeg fails, exits non-zero,
 * produces no audio, or `signal` aborts (which kills it).
 */
export async function measureLevels(
  ffmpeg: string,
  input: string,
  channels: number,
  sampleRate: number,
  signal?: AbortSignal,
  runTool: typeof run = run,
  track: { leadSec?: number; layout?: string } = {},
): Promise<MetersMessage> {
  const stream = new MeterStream(channels, sampleRate);
  // PCM has no timestamps: pad a delayed track so window 0 is the media's start.
  stream.padSilence(track.leadSec ?? 0);
  const result = await runTool(ffmpeg, meterArgs(input), {
    signal,
    onStdoutBytes: (chunk) => stream.push(chunk),
  });
  if (result.code !== 0) {
    throw new Error(`ffmpeg exited with code ${result.code}`);
  }
  const levels = stream.finish();
  // Padding windows are not measured: a track with no PCM after its lead has no meters.
  if (stream.decodedFrames === 0 || stream.length === 0) {
    throw new Error('no audio decoded');
  }
  return {
    type: 'meters',
    channels,
    rate: STREAM_METER_RATE,
    data: Buffer.from(packLevels(levels)).toString('base64'),
    ...(track.layout ? { layout: track.layout } : {}),
  };
}
