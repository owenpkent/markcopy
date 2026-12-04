// Channel meter levels from a stream of interleaved 32-bit float PCM, as ffmpeg
// writes it with `-f f32le`. The video preview's host feeds ffmpeg's stdout through
// this and posts the result to the page, which draws it with src/webview/audioMeters.ts.
// The windows match meterEnvelopes() in src/webview/audioInfo.ts: a peak and an RMS
// value per 1 / rate seconds per channel. Chunks may split a sample or a frame
// anywhere; the leftover bytes carry into the next chunk. Free of `vscode`.

/** Meter windows per second, as METER_RATE in src/webview/audioInfo.ts. */
export const STREAM_METER_RATE = 50;

/** The longest leading silence padSilence will add: a stream starting later than this is not metered (padSilence throws). */
export const MAX_PAD_SECONDS = 3600;

/** The most channels the meters accept: a frame wider than this is refused. */
export const MAX_METER_CHANNELS = 32;

export interface ChannelLevels {
  peak: Float32Array;
  rms: Float32Array;
}

export class MeterStream {
  private readonly samplesPerWindow: number;
  private readonly sums: Float64Array;
  private readonly his: Float64Array;
  private readonly out: { peak: Float32Array; rms: Float32Array }[];
  private windows = 0;
  private inWindow = 0;
  /** Frames seen so far, and the frame index at which the current window closes. */
  private position = 0;
  private decoded = 0;
  private windowEnd = 0;
  private carry: Buffer = Buffer.alloc(0);

  constructor(
    readonly channels: number,
    private readonly sampleRate: number,
    rate: number = STREAM_METER_RATE,
  ) {
    if (!Number.isInteger(channels) || channels < 1 || channels > MAX_METER_CHANNELS) {
      throw new RangeError(`unsupported channel count ${channels}`);
    }
    this.samplesPerWindow = sampleRate / rate > 1 ? sampleRate / rate : 1;
    this.windowEnd = this.boundary(1);
    this.sums = new Float64Array(channels);
    this.his = new Float64Array(channels);
    this.out = Array.from({ length: channels }, () => ({
      peak: new Float32Array(1024),
      rms: new Float32Array(1024),
    }));
  }

  /** Frames of real PCM pushed, not counting padSilence. */
  get decodedFrames(): number {
    return this.decoded;
  }

  /** Windows finished so far. */
  get length(): number {
    return this.windows;
  }

  /** Feed the next run of bytes. */
  push(chunk: Buffer): void {
    const data = this.carry.length > 0 ? Buffer.concat([this.carry, chunk]) : chunk;
    const frameBytes = this.channels * 4;
    const frames = Math.floor(data.length / frameBytes);
    for (let f = 0; f < frames; f++) {
      const base = f * frameBytes;
      for (let c = 0; c < this.channels; c++) {
        const x = data.readFloatLE(base + c * 4);
        // A NaN or infinite sample would poison the window; count it as silence.
        if (!Number.isFinite(x)) {
          continue;
        }
        const a = x < 0 ? -x : x;
        if (a > this.his[c]) {
          this.his[c] = a;
        }
        this.sums[c] += x * x;
      }
      this.inWindow++;
      if (++this.position >= this.windowEnd) {
        this.flushWindow();
      }
    }
    this.decoded += frames;
    this.carry = Buffer.from(data.subarray(frames * frameBytes));
  }

  /**
   * Start the levels seconds late, as silence: raw PCM carries no timestamps, so a track
   * that starts after the media's own start (a delayed audio stream) is padded to line up
   * with the page's currentTime. Call before the first push.
   */
  padSilence(seconds: number): void {
    if (!(seconds > 0) || this.position > 0 || this.carry.length > 0) {
      return;
    }
    if (seconds > MAX_PAD_SECONDS) {
      throw new RangeError(
        `a lead of ${seconds} s is past the ${MAX_PAD_SECONDS} s the meters pad`,
      );
    }
    // Silence is not run through push(): whole windows are closed one at a time (a few
    // thousand at most, however many samples they hold) and the remainder is counted.
    let frames = Math.round(seconds * this.sampleRate);
    while (frames >= this.windowEnd - this.position) {
      frames -= this.windowEnd - this.position;
      this.inWindow += this.windowEnd - this.position;
      this.position = this.windowEnd;
      this.flushWindow();
    }
    this.position += frames;
    this.inWindow += frames;
  }
  /** Close the last, partial window and return the levels, trimmed to length. */
  finish(): ChannelLevels[] {
    if (this.inWindow > 0) {
      this.flushWindow();
    }
    this.carry = Buffer.alloc(0);
    return this.out.map((o) => ({
      peak: o.peak.slice(0, this.windows),
      rms: o.rms.slice(0, this.windows),
    }));
  }

  private flushWindow(): void {
    const w = this.windows;
    for (let c = 0; c < this.channels; c++) {
      const o = this.out[c];
      if (w >= o.peak.length) {
        o.peak = grow(o.peak);
        o.rms = grow(o.rms);
      }
      o.peak[w] = this.his[c];
      o.rms[w] = Math.sqrt(this.sums[c] / this.inWindow);
      this.his[c] = 0;
      this.sums[c] = 0;
    }
    this.windows++;
    this.inWindow = 0;
    this.windowEnd = Math.max(this.position + 1, this.boundary(this.windows + 1));
  }

  /**
   * Where window 
 ends, as a frame index taken from the cumulative position, so a
   * fractional samples-per-window (11,025 Hz: 220.5) does not drift the way a rounded
   * window length would.
   */
  private boundary(n: number): number {
    return Math.max(1, Math.round(n * this.samplesPerWindow));
  }
}

function grow(a: Float32Array): Float32Array {
  const next = new Float32Array(a.length * 2);
  next.set(a);
  return next;
}
