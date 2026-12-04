// @vitest-environment node
//
// The video meter pass: the PCM accumulator, the one-byte wire format and the
// ffmpeg run, with the tool stubbed (no ffmpeg is launched).
import { describe, it, expect, vi } from 'vitest';
import { MeterStream, MAX_METER_CHANNELS } from '../src/meterStream';
import {
  METER_CLIP,
  dequantizeLevel,
  packLevels,
  quantizeLevel,
  unpackLevels,
} from '../src/meterCodec';
import { canMeter, measureLevels, meterArgs } from '../src/videoMeters';
import { CLIP_THRESHOLD } from '../src/webview/audioInfo';

function pcm(frames: number[][]): Buffer {
  const out = Buffer.alloc(frames.length * frames[0].length * 4);
  let at = 0;
  for (const frame of frames) {
    for (const x of frame) {
      out.writeFloatLE(x, at);
      at += 4;
    }
  }
  return out;
}

describe('MeterStream', () => {
  it('keeps a peak and an RMS per window per channel', () => {
    // 100 Hz at 50 windows a second: two frames per window.
    const s = new MeterStream(2, 100, 50);
    s.push(
      pcm([
        [0.5, 0],
        [-0.5, 0.1],
        [0.25, 0],
        [0, 0],
        [1, -0.2],
      ]),
    );
    const [l, r] = s.finish();
    expect(Array.from(l.peak)).toEqual([0.5, 0.25, 1]);
    expect(l.rms[0]).toBeCloseTo(0.5);
    expect(r.peak[0]).toBeCloseTo(0.1);
    expect(r.peak[2]).toBeCloseTo(0.2);
    expect(s.length).toBe(3);
  });

  it('carries a frame split across chunks, at any byte', () => {
    const bytes = pcm([
      [0.5, 0.25],
      [-0.75, 0],
      [0.1, 0.9],
    ]);
    const whole = new MeterStream(2, 50, 50);
    whole.push(bytes);
    const expected = whole.finish();
    for (const cut of [3, 5, 11, 13, 24]) {
      const split = new MeterStream(2, 50, 50);
      split.push(bytes.subarray(0, cut));
      split.push(bytes.subarray(cut));
      expect(split.finish()).toEqual(expected);
    }
  });

  it('grows past its first allocation and treats NaN as silence', () => {
    const s = new MeterStream(1, 50, 50);
    const frames = Array.from({ length: 3000 }, (_, i) => [i === 7 ? NaN : 0.5]);
    s.push(pcm(frames));
    const [m] = s.finish();
    expect(m.peak.length).toBe(3000);
    expect(m.peak[7]).toBe(0);
    expect(m.peak[2999]).toBeCloseTo(0.5);
  });

  it('keeps windows on the clock at 11,025 Hz', () => {
    const s = new MeterStream(1, 11_025);
    const frames = 11_025 * 61;
    const buf = Buffer.alloc(frames * 4);
    buf.writeFloatLE(1, 11_025 * 60 * 4);
    s.push(buf);
    const [m] = s.finish();
    expect(Array.from(m.peak).findIndex((p) => p > 0)).toBe(3000);
    expect(m.peak.length).toBe(3050);
  });

  it('pads a delayed track with leading silence', () => {
    const s = new MeterStream(1, 100, 50);
    s.padSilence(0.1);
    s.push(pcm([[1], [1]]));
    const [m] = s.finish();
    expect(Array.from(m.peak)).toEqual([0, 0, 0, 0, 0, 1]);
  });

  it('pads a long lead without feeding silence through push', () => {
    const push = vi.spyOn(MeterStream.prototype, 'push');
    try {
      // Three minutes of 48 kHz six-channel silence: 51.84 million samples if materialised.
      const s = new MeterStream(6, 48_000);
      s.padSilence(180);
      expect(push).not.toHaveBeenCalled();
      s.push(Buffer.alloc(6 * 4 * 480));
      expect(s.finish()[0].peak.length).toBe(9001);
    } finally {
      push.mockRestore();
    }
  });

  it('places a sample at a fractional lead and refuses a lead it cannot pad', () => {
    const s = new MeterStream(1, 100, 50);
    s.padSilence(0.03);
    const one = Buffer.alloc(4);
    one.writeFloatLE(1);
    s.push(one);
    // 3 frames of lead, then the sample is frame 3: window 1 (frames 2 and 3).
    expect(Array.from(s.finish()[0].peak)).toEqual([0, 1]);
    expect(() => new MeterStream(1, 100).padSilence(3661)).toThrow(RangeError);
    expect(canMeter(1, 48_000, 3661)).toBe(false);
    expect(canMeter(1, 48_000, 3600)).toBe(true);
  });

  it('refuses a channel count it cannot draw', () => {
    expect(() => new MeterStream(0, 48_000)).toThrow(RangeError);
    expect(() => new MeterStream(MAX_METER_CHANNELS + 1, 48_000)).toThrow(RangeError);
    expect(() => new MeterStream(1.5, 48_000)).toThrow(RangeError);
  });
});

describe('meter codec', () => {
  it('matches the page clip threshold and keeps the ends exact', () => {
    expect(METER_CLIP).toBe(CLIP_THRESHOLD);
    expect(quantizeLevel(0)).toBe(0);
    expect(quantizeLevel(NaN)).toBe(0);
    expect(quantizeLevel(0.0005)).toBe(0);
    expect(quantizeLevel(1)).toBe(255);
    expect(quantizeLevel(1.4)).toBe(255);
    expect(dequantizeLevel(0)).toBe(0);
    expect(dequantizeLevel(255)).toBe(1);
    expect(quantizeLevel(0.998)).toBe(254);
  });

  it('keeps a peak under the clip threshold below it after decoding', () => {
    const clipped = (level: number) => {
      const back = unpackLevels(packLevels([{ peak: [level], rms: [level] }]), 1);
      return (back?.[0].peak[0] ?? 0) >= CLIP_THRESHOLD;
    };
    expect(clipped(0.99)).toBe(false);
    expect(clipped(0.998)).toBe(false);
    expect(clipped(Math.fround(0.9989))).toBe(false);
    expect(clipped(1)).toBe(true);
    expect(clipped(0.999)).toBe(true);
  });

  it('round-trips a level within a quarter of a dB', () => {
    for (const db of [-59, -48, -24.3, -12, -6, -3, -0.5]) {
      const back = 20 * Math.log10(dequantizeLevel(quantizeLevel(10 ** (db / 20))));
      expect(Math.abs(back - db)).toBeLessThan(0.13);
    }
  });

  it('packs channel-major and refuses a length that does not divide', () => {
    const bytes = packLevels([
      { peak: [1, 0], rms: [0.5, 0] },
      { peak: [0, 0.25], rms: [0, 0.1] },
    ]);
    expect(bytes.length).toBe(8);
    expect(bytes[0]).toBe(255);
    expect(bytes[4]).toBe(0);
    const back = unpackLevels(bytes, 2);
    expect(back?.[0].peak[0]).toBe(1);
    expect(back?.[1].peak[1]).toBeCloseTo(0.25, 2);
    expect(unpackLevels(bytes, 3)).toBeUndefined();
    expect(unpackLevels(bytes, 0)).toBeUndefined();
    expect(unpackLevels(new Uint8Array(5), 1)).toBeUndefined();
  });
});

describe('measureLevels', () => {
  it('decodes the first audio stream to PCM on stdout, on one thread', () => {
    const args = meterArgs('/v/my clip.mov');
    expect(args.slice(args.indexOf('-i'), args.indexOf('-i') + 2)).toEqual([
      '-i',
      '/v/my clip.mov',
    ]);
    expect(args.join(' ')).toContain('-threads 1');
    expect(args.join(' ')).toContain('-map 0:a:0');
    expect(args.join(' ')).toContain('-f f32le');
    expect(args.at(-1)).toBe('pipe:1');
  });

  it('streams stdout bytes into the meters and posts them as base64', async () => {
    const runTool = vi.fn(
      async (_cmd: string, _args: string[], opts: { onStdoutBytes?: (b: Buffer) => void }) => {
        const bytes = pcm([
          [1, 0.5],
          [0, 0],
        ]);
        opts.onStdoutBytes?.(bytes.subarray(0, 6));
        opts.onStdoutBytes?.(bytes.subarray(6));
        return { code: 0, stdout: '', stderr: '' };
      },
    );
    const msg = await measureLevels('ffmpeg', 'a.mp4', 2, 100, undefined, runTool as never);
    expect(msg.type).toBe('meters');
    expect(msg.channels).toBe(2);
    expect(msg.rate).toBe(50);
    const levels = unpackLevels(new Uint8Array(Buffer.from(msg.data, 'base64')), 2);
    expect(levels?.[0].peak[0]).toBe(1);
    expect(levels?.[1].peak[0]).toBeCloseTo(0.5, 1);
  });

  it('aligns a delayed track to the media start and carries the layout', async () => {
    const runTool = vi.fn(
      async (_c: string, _a: string[], opts: { onStdoutBytes?: (b: Buffer) => void }) => {
        opts.onStdoutBytes?.(pcm([[1], [1]]));
        return { code: 0, stdout: '', stderr: '' };
      },
    );
    const msg = await measureLevels('ffmpeg', 'a.mp4', 1, 100, undefined, runTool as never, {
      leadSec: 2,
      layout: '3.1',
    });
    const peak = unpackLevels(new Uint8Array(Buffer.from(msg.data, 'base64')), 1)?.[0].peak;
    expect(peak?.length).toBe(101);
    expect(peak?.[0]).toBe(0);
    expect(peak?.[99]).toBe(0);
    expect(peak?.[100]).toBe(1);
    expect(msg.layout).toBe('3.1');
  });

  it('sends no meters when a delayed track decodes to no PCM, and meters when it does', async () => {
    const empty = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }));
    await expect(
      measureLevels('ffmpeg', 'a.mp4', 1, 100, undefined, empty as never, { leadSec: 2 }),
    ).rejects.toThrow('no audio decoded');
    const some = vi.fn(
      async (_c: string, _a: string[], opts: { onStdoutBytes?: (b: Buffer) => void }) => {
        opts.onStdoutBytes?.(pcm([[0.5]]));
        return { code: 0, stdout: '', stderr: '' };
      },
    );
    const msg = await measureLevels('ffmpeg', 'a.mp4', 1, 100, undefined, some as never, {
      leadSec: 2,
    });
    expect(msg.type).toBe('meters');
    // A track of real silent samples is audio: one full frame of zeros still meters.
    const silent = vi.fn(
      async (_c: string, _a: string[], opts: { onStdoutBytes?: (b: Buffer) => void }) => {
        opts.onStdoutBytes?.(pcm([[0]]));
        return { code: 0, stdout: '', stderr: '' };
      },
    );
    const quiet = await measureLevels('ffmpeg', 'a.mp4', 1, 100, undefined, silent as never, {
      leadSec: 2,
    });
    expect(quiet.type).toBe('meters');
  });
  it('needs one complete PCM frame: real silence meters, a partial frame does not', async () => {
    const feed = (bytes: Buffer) =>
      vi.fn(async (_c: string, _a: string[], opts: { onStdoutBytes?: (b: Buffer) => void }) => {
        opts.onStdoutBytes?.(bytes);
        return { code: 0, stdout: '', stderr: '' };
      });
    const silent = await measureLevels(
      'ffmpeg',
      'a.mp4',
      2,
      100,
      undefined,
      feed(pcm([[0, 0]])) as never,
      { leadSec: 2 },
    );
    expect(silent.type).toBe('meters');
    // One float of a two-channel frame is not a frame.
    await expect(
      measureLevels('ffmpeg', 'a.mp4', 2, 100, undefined, feed(Buffer.alloc(4)) as never, {
        leadSec: 2,
      }),
    ).rejects.toThrow('no audio decoded');
  });
  it('rejects a failed run and a track that decoded to nothing', async () => {
    const failed = vi.fn(async () => ({ code: 1, stdout: '', stderr: 'bad' }));
    await expect(
      measureLevels('ffmpeg', 'a.mp4', 2, 48_000, undefined, failed as never),
    ).rejects.toThrow();
    const empty = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }));
    await expect(
      measureLevels('ffmpeg', 'a.mp4', 2, 48_000, undefined, empty as never),
    ).rejects.toThrow();
  });

  it('meters only a track with a channel count and a rate', () => {
    expect(canMeter(2, 48_000)).toBe(true);
    expect(canMeter(0, 48_000)).toBe(false);
    expect(canMeter(undefined, 48_000)).toBe(false);
    expect(canMeter(2, 0)).toBe(false);
    expect(canMeter(33, 48_000)).toBe(false);
  });
});
