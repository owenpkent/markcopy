// Channel meter levels from a stream of interleaved 32-bit float PCM, as ffmpeg
// writes it with `-f f32le`. The video preview's host feeds ffmpeg's stdout through
// this and posts the result to the page, which draws it with src/webview/audioMeters.ts.
// The windows match meterEnvelopes() in src/webview/audioInfo.ts: a peak and an RMS
// value per 1 / rate seconds per channel. Chunks may split a sample or a frame
// anywhere; the leftover bytes carry into the next chunk. Free of `vscode`.

/** Meter windows per second, as METER_RATE in src/webview/audioInfo.ts. */
export const STREAM_METER_RATE = 50;

/** The most channels the meters accept: a frame wider than this is refused. */
export const MAX_METER_CHANNELS = 32;

export interface ChannelLevels {
  peak: Float32Array;
  rms: Float32Array;
}

export class MeterStream {
  private readonly size: number;
  private readonly sums: Float64Array;
  private readonly his: Float64Array;
  private readonly out: { peak: Float32Array; rms: Float32Array }[];
  private windows = 0;
  private inWindow = 0;
  private carry: Buffer = Buffer.alloc(0);

  constructor(
    readonly channels: number,
    sampleRate: number,
    rate: number = STREAM_METER_RATE,
  ) {
    if (!Number.isInteger(channels) || channels < 1 || channels > MAX_METER_CHANNELS) {
      throw new RangeError(`unsupported channel count ${channels}`);
    }
    this.size = Math.max(1, Math.round(sampleRate / rate) || 1);
    this.sums = new Float64Array(channels);
    this.his = new Float64Array(channels);
    this.out = Array.from({ length: channels }, () => ({
      peak: new Float32Array(1024),
      rms: new Float32Array(1024),
    }));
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
      if (++this.inWindow === this.size) {
        this.flushWindow();
      }
    }
    this.carry = Buffer.from(data.subarray(frames * frameBytes));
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
  }
}

function grow(a: Float32Array): Float32Array {
  const next = new Float32Array(a.length * 2);
  next.set(a);
  return next;
}
