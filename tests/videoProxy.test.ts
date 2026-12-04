import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  audioCodecLabel,
  canRemux,
  checkerboardFilter,
  codecLabel,
  COPYABLE_VIDEO,
  ensureProxyDir,
  ffmpegCandidates,
  ffprobeFor,
  findFfmpeg,
  hasAlphaPixelFormat,
  parseProbe,
  parseProgressSeconds,
  PLAYABLE_AUDIO,
  probeArgs,
  proxyFileName,
  REMUXABLE_VIDEO,
  silentAudio,
  spawnFailureMessage,
  sweepProxyDir,
  transcodeArgs,
  type SourceProbe,
} from '../src/videoProxy';

const PROBE: SourceProbe = {
  durationSec: 5,
  width: 1920,
  height: 1080,
  frameRate: 24,
  avgFrameRate: 24,
  hasAlpha: false,
  hasAudio: false,
  audioCodec: '',
  codec: 'prores',
  profile: '4444',
};
const probe = (over: Partial<SourceProbe> = {}): SourceProbe => ({ ...PROBE, ...over });

describe('hasAlphaPixelFormat', () => {
  it('recognises the formats that carry an alpha channel', () => {
    // ProRes 4444, ProRes 4444 XQ, PNG/TIFF sources, and the packed RGB forms.
    for (const fmt of ['yuva444p12le', 'yuva420p', 'rgba', 'bgra', 'argb', 'ya8', 'gbrap10le']) {
      expect(hasAlphaPixelFormat(fmt), fmt).toBe(true);
    }
  });

  it('is not fooled by an "a" somewhere else in the name', () => {
    // The whole reason this matches on a prefix: `yuv420p` and `pal8` both
    // contain an "a", and a checkerboard behind an opaque clip would be a bug
    // nobody could explain.
    for (const fmt of ['yuv420p', 'yuv444p10le', 'nv21', 'pal8', 'gbrp', 'gray', '']) {
      expect(hasAlphaPixelFormat(fmt), fmt).toBe(false);
    }
  });
});

describe('ffmpegCandidates', () => {
  it('leads with the bare name on every platform', () => {
    // A package manager put it on PATH in the overwhelming majority of installs;
    // the absolute paths exist for the GUI-launched editor that did not inherit
    // the user's PATH, which is a fallback rather than the common case.
    expect(ffmpegCandidates('win32', {})[0]).toBe('ffmpeg.exe');
    expect(ffmpegCandidates('darwin', {})[0]).toBe('ffmpeg');
    expect(ffmpegCandidates('linux', {})[0]).toBe('ffmpeg');
  });

  it('covers the Windows package managers that install to a known place', () => {
    const found = ffmpegCandidates('win32', {
      LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local',
      USERPROFILE: 'C:\\Users\\x',
    });
    expect(found).toContain('C:\\Users\\x\\AppData\\Local\\Microsoft\\WinGet\\Links\\ffmpeg.exe');
    expect(found).toContain('C:\\Users\\x\\scoop\\shims\\ffmpeg.exe');
  });

  it('puts Homebrew first on macOS and skips it elsewhere', () => {
    expect(ffmpegCandidates('darwin', {})).toContain('/opt/homebrew/bin/ffmpeg');
    expect(ffmpegCandidates('linux', {})).not.toContain('/opt/homebrew/bin/ffmpeg');
  });

  it('builds paths for the target platform, not the host', () => {
    // The whole list has to be a pure function of its arguments, or the tests
    // only ever describe the machine they ran on.
    expect(ffmpegCandidates('win32', { ProgramData: 'C:\\ProgramData' })).toContain(
      'C:\\ProgramData\\Chocolatey\\bin\\ffmpeg.exe',
    );
  });

  it('lists nothing twice when two roots resolve the same', () => {
    const found = ffmpegCandidates('win32', { ProgramFiles: 'C:\\PF', ProgramData: 'C:\\PF' });
    expect(new Set(found).size).toBe(found.length);
  });
});

describe('ffprobeFor', () => {
  it('takes the sibling of the ffmpeg that was found', () => {
    // They ship together, and probing with one build while encoding with another
    // would write a command line from facts that do not describe it.
    expect(ffprobeFor('/opt/homebrew/bin/ffmpeg', 'darwin')).toBe('/opt/homebrew/bin/ffprobe');
    expect(ffprobeFor('C:\\tools\\ffmpeg.exe', 'win32')).toBe('C:\\tools\\ffprobe.exe');
  });

  it('leaves a bare name bare, to be resolved on PATH like any other', () => {
    expect(ffprobeFor('ffmpeg', 'linux')).toBe('ffprobe');
    expect(ffprobeFor('ffmpeg.exe', 'win32')).toBe('ffprobe.exe');
  });

  it('keeps the case of a path that shouts', () => {
    expect(ffprobeFor('C:\\TOOLS\\FFMPEG.EXE', 'win32')).toBe('C:\\TOOLS\\FFPROBE.EXE');
  });
});

describe('findFfmpeg', () => {
  it('takes the configured path without probing it', async () => {
    // Same contract as markcopy.pdf.browserPath: a setting pointing at nothing
    // should fail at spawn time naming the path the user chose, rather than be
    // silently swapped for some other ffmpeg they did not ask for.
    const found = await findFfmpeg('/nowhere/at/all/ffmpeg', 'linux', {});
    expect(found).toEqual({ ffmpeg: '/nowhere/at/all/ffmpeg', ffprobe: '/nowhere/at/all/ffprobe' });
  });

  it('ignores an empty or whitespace setting', async () => {
    // win32 with no environment, because its only candidate is then the bare
    // name: on Linux the fixed install paths (/usr/bin/ffmpeg, ...) are probed
    // too, so the test would pass only on a machine without ffmpeg.
    expect(await findFfmpeg('   ', 'win32', { PATH: '' })).toBeUndefined();
  });

  it('reports nothing rather than a name it never found', async () => {
    // Returning a bare `ffmpeg` unprobed would make every machine look equipped
    // and turn "not installed" into a spawn failure at the worst moment.
    // win32 for the reason in the test above.
    expect(await findFfmpeg('', 'win32', { PATH: '/does/not/exist' })).toBeUndefined();
  });
});

describe('findFfmpeg with a stubbed filesystem', () => {
  const only =
    (...present: string[]) =>
    async (p: string) =>
      present.includes(p);

  it('finds ffmpeg on PATH before the fixed install locations', async () => {
    const found = await findFfmpeg(
      '',
      'linux',
      { PATH: '/a:/b' },
      only('/b/ffmpeg', '/usr/bin/ffmpeg'),
    );
    expect(found).toEqual({ ffmpeg: '/b/ffmpeg', ffprobe: '/b/ffprobe' });
  });

  it('falls back to a known install location when PATH has none', async () => {
    const found = await findFfmpeg('', 'darwin', { PATH: '/a' }, only('/opt/homebrew/bin/ffmpeg'));
    expect(found?.ffmpeg).toBe('/opt/homebrew/bin/ffmpeg');
  });

  it('finds a Linuxbrew install', async () => {
    const brew = '/home/linuxbrew/.linuxbrew/bin/ffmpeg';
    const found = await findFfmpeg('', 'linux', { PATH: '' }, only(brew));
    expect(found).toEqual({ ffmpeg: brew, ffprobe: '/home/linuxbrew/.linuxbrew/bin/ffprobe' });
  });

  it('finds winget on Windows when PATH lacks it', async () => {
    const local = 'C:\\Users\\me\\AppData\\Local';
    const link = local + '\\Microsoft\\WinGet\\Links\\ffmpeg.exe';
    const found = await findFfmpeg('', 'win32', { PATH: '', LOCALAPPDATA: local }, only(link));
    expect(found?.ffmpeg).toBe(link);
  });

  it('never probes the filesystem for a configured path', async () => {
    let probed = false;
    const found = await findFfmpeg('/x/ffmpeg', 'linux', {}, async () => {
      probed = true;
      return false;
    });
    expect(found?.ffmpeg).toBe('/x/ffmpeg');
    expect(probed).toBe(false);
  });

  it('reports nothing when no candidate is present', async () => {
    expect(await findFfmpeg('', 'linux', { PATH: '/a' }, only())).toBeUndefined();
  });
});

describe('spawnFailureMessage', () => {
  it('names the setting when the file is missing', () => {
    const msg = spawnFailureMessage('/old/ffmpeg', { code: 'ENOENT', message: 'spawn ENOENT' });
    expect(msg).toContain('/old/ffmpeg');
    expect(msg).toContain('markcopy.video.ffmpegPath');
    expect(msg).not.toContain('spawn ENOENT');
  });

  it('names the setting when the file is not runnable', () => {
    const err = Object.assign(new Error('spawn EACCES'), { code: 'EACCES' });
    expect(spawnFailureMessage('/etc/hosts', err)).toContain('markcopy.video.ffmpegPath');
  });

  // One rule: an error before the process started is a launch failure, whatever
  // its code. UNKNOWN is what Node 20 on Windows gives for an unusable .exe.
  it.each(['EFTYPE', 'ENOEXEC', 'UNKNOWN', 'EWHATEVER'])(
    'names the path and the setting for %s before the process started',
    (code) => {
      const err = Object.assign(new Error(`spawn ${code}`), { code });
      const msg = spawnFailureMessage('C:/bin/ffmpeg.exe', err);
      expect(msg).toContain('C:/bin/ffmpeg.exe');
      expect(msg).toContain('markcopy.video.ffmpegPath');
      expect(msg).toContain(`[${code}]`);
    },
  );

  it('keeps the original words for an error after the process started', () => {
    const err = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    const msg = spawnFailureMessage('ffmpeg', err, true);
    expect(msg).toBe('could not run ffmpeg (write EPIPE).');
    expect(msg).not.toContain('markcopy.video.ffmpegPath');
    expect(spawnFailureMessage('ffmpeg', 'odd', true)).toBe('could not run ffmpeg (odd).');
  });
});

describe('probeArgs', () => {
  it('asks only for the fields the encode reads', () => {
    // A camera original's full -show_streams runs to hundreds of lines of side
    // data per stream, all of it parsed and thrown away.
    const args = probeArgs('/tmp/clip.mov');
    expect(args).toContain('-show_entries');
    expect(args.join(' ')).toContain('pix_fmt');
    expect(args.slice(-2)).toEqual(['-i', '/tmp/clip.mov']);
  });
});

describe('parseProbe', () => {
  const json = JSON.stringify({
    streams: [
      {
        index: 0,
        codec_name: 'prores',
        profile: '4444',
        codec_type: 'video',
        pix_fmt: 'yuva444p12le',
        width: 1920,
        height: 1080,
        r_frame_rate: '24/1',
      },
      {
        index: 1,
        codec_type: 'audio',
        codec_name: 'pcm_s24le',
        channels: 6,
        sample_rate: '48000',
      },
    ],
    format: { duration: '5.000000' },
  });

  it('reads what the encode needs out of ffprobe', () => {
    expect(parseProbe(json)).toEqual({
      durationSec: 5,
      width: 1920,
      height: 1080,
      frameRate: 24,
      avgFrameRate: 0,
      hasAlpha: true,
      hasAudio: true,
      audioCodec: 'pcm_s24le',
      audioChannels: 6,
      audioSampleRate: 48_000,
      codec: 'prores',
      profile: '4444',
    });
  });

  it('reads the audio layout and how late the track starts', () => {
    expect(probeArgs('a.mp4').join(' ')).toContain('channel_layout');
    expect(probeArgs('a.mp4').join(' ')).toContain('start_time');
    const probe = parseProbe(
      JSON.stringify({
        streams: [
          { codec_type: 'video', start_time: '0.000000' },
          { codec_type: 'audio', channels: 4, channel_layout: '3.1', start_time: '2.000000' },
        ],
        format: { start_time: '0.000000' },
      }),
    );
    expect(probe.audioLayout).toBe('3.1');
    expect(probe.audioLeadSec).toBe(2);
    const early = parseProbe(
      JSON.stringify({
        streams: [{ codec_type: 'audio', start_time: '0.0' }],
        format: { start_time: '0.0' },
      }),
    );
    expect(early.audioLeadSec).toBeUndefined();
  });

  it('works out a fractional frame rate', () => {
    const ntsc = parseProbe(
      JSON.stringify({ streams: [{ codec_type: 'video', r_frame_rate: '30000/1001' }] }),
    );
    expect(ntsc.frameRate).toBeCloseTo(29.97, 2);
  });

  it('reads the average rate beside the nominal one, and asks for both', () => {
    expect(probeArgs('a.mp4').join(' ')).toContain('r_frame_rate,avg_frame_rate');
    // The meter pass needs the audio stream's layout.
    expect(probeArgs('a.mp4').join(' ')).toContain('channels,channel_layout,sample_rate');
    const avg = (raw: unknown) =>
      parseProbe(
        JSON.stringify({
          streams: [{ codec_type: 'video', r_frame_rate: '60/1', avg_frame_rate: raw }],
        }),
      );
    expect(avg('30000/1001').avgFrameRate).toBeCloseTo(29.97, 2);
    expect(avg('30000/1001').frameRate).toBe(60);
    expect(avg('0/0').avgFrameRate).toBe(0);
    expect(avg(undefined).avgFrameRate).toBe(0);
    expect(avg('25').avgFrameRate).toBe(25);
  });

  it('answers blankly rather than throwing on junk', () => {
    // Every field here is an optimisation: the codec in the message, the total
    // behind the percentage, the checkerboard behind an alpha channel. A probe
    // that fails should cost those, not the transcode.
    for (const bad of ['', 'not json', '{}', '{"streams":null}']) {
      const result = parseProbe(bad);
      expect(result.codec, bad).toBe('');
      expect(result.hasAlpha, bad).toBe(false);
      expect(result.durationSec, bad).toBe(0);
    }
  });

  it('answers blankly for a root or stream entry that is not an object', () => {
    // JSON.parse returns null for "null", which has no .streams to read; a null
    // entry in "streams" used to throw on its codec_type.
    for (const bad of ['null', '5', '"x"', 'true', '[]']) {
      expect(parseProbe(bad).codec, bad).toBe('');
    }
    const odd = parseProbe(
      '{"streams":[null,1,"x",[],{"codec_type":"video","codec_name":"h264","tags":null},{"codec_type":"audio","codec_name":"aac"}],"format":null}',
    );
    expect(odd.codec).toBe('h264');
    expect(odd.hasAlpha).toBe(false);
    expect(odd.audioCodec).toBe('aac');
    expect(odd.durationSec).toBe(0);
  });

  it('treats a missing or zero duration as unknown', () => {
    expect(parseProbe(JSON.stringify({ format: { duration: 'N/A' } })).durationSec).toBe(0);
  });

  it('reports no audio for a video-only file', () => {
    expect(parseProbe(JSON.stringify({ streams: [{ codec_type: 'video' }] })).hasAudio).toBe(false);
  });
});

describe('parseProbe audio codec', () => {
  it('names the first audio stream, and nothing when there is none', () => {
    const json = JSON.stringify({
      streams: [
        { codec_type: 'video', codec_name: 'h264' },
        { codec_type: 'audio', codec_name: 'aac' },
        { codec_type: 'audio', codec_name: 'opus' },
      ],
    });
    expect(parseProbe(json).audioCodec).toBe('aac');
    expect(
      parseProbe(JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'h264' }] }))
        .audioCodec,
    ).toBe('');
  });

  it('keeps hasAudio true for a stream whose codec ffprobe did not name', () => {
    const result = parseProbe(JSON.stringify({ streams: [{ codec_type: 'audio' }] }));
    expect(result.hasAudio).toBe(true);
    expect(result.audioCodec).toBe('');
  });
});

describe('silentAudio', () => {
  it('is true for the codecs this Chromium cannot decode', () => {
    expect(silentAudio(probe({ hasAudio: true, audioCodec: 'aac' }))).toBe(true);
    expect(silentAudio(probe({ hasAudio: true, audioCodec: 'ac3' }))).toBe(true);
    expect(silentAudio(probe({ hasAudio: true, audioCodec: 'opus' }))).toBe(true);
    expect(silentAudio(probe({ hasAudio: true, audioCodec: 'alac' }))).toBe(true);
  });

  it('is false for the codecs it can', () => {
    for (const codec of PLAYABLE_AUDIO) {
      expect(silentAudio(probe({ hasAudio: true, audioCodec: codec })), codec).toBe(false);
    }
    expect([...PLAYABLE_AUDIO].sort()).toEqual(['flac', 'mp3', 'vorbis']);
    expect(silentAudio(probe({ hasAudio: true, audioCodec: 'pcm_s16be' }))).toBe(false);
    expect(silentAudio(probe({ hasAudio: true, audioCodec: 'vorbis' }))).toBe(false);
    expect(silentAudio(probe({ hasAudio: true, audioCodec: 'flac' }))).toBe(false);
  });

  it('is false when there is no audio at all', () => {
    expect(silentAudio(probe({ hasAudio: false, audioCodec: '' }))).toBe(false);
  });

  it('assumes the worst for an audio stream with no codec name', () => {
    expect(silentAudio(probe({ hasAudio: true, audioCodec: '' }))).toBe(true);
  });
});

describe('audioCodecLabel', () => {
  it('spells the names a reader would', () => {
    const label = (audioCodec: string) => audioCodecLabel(probe({ hasAudio: true, audioCodec }));
    expect(label('aac')).toBe('AAC');
    expect(label('alac')).toBe('ALAC');
    expect(label('ac3')).toBe('AC-3');
    expect(label('eac3')).toBe('E-AC-3');
    expect(label('pcm_s16le')).toBe('PCM');
    expect(label('wmav2')).toBe('WMAV2');
  });

  it('names nothing when there is no audio codec', () => {
    expect(audioCodecLabel(probe())).toBe('');
  });
});

describe('codecLabel', () => {
  it('spells the names the way the industry does', () => {
    expect(codecLabel(probe())).toBe('ProRes 4444');
    expect(codecLabel(probe({ codec: 'dnxhd', profile: '' }))).toBe('DNxHD');
    expect(codecLabel(probe({ codec: 'hevc', profile: 'Main 10' }))).toBe('HEVC Main 10');
  });

  it('passes an unknown codec through rather than guessing', () => {
    expect(codecLabel(probe({ codec: 'cfhd', profile: '' }))).toBe('CFHD');
  });

  it('drops a profile that says nothing', () => {
    expect(codecLabel(probe({ codec: 'h264', profile: 'unknown' }))).toBe('H.264');
  });

  it('names nothing when the probe found nothing', () => {
    expect(codecLabel(probe({ codec: '', profile: '' }))).toBe('');
  });
});

describe('transcodeArgs', () => {
  it('encodes H.264 that a browser will start before the file is read', () => {
    const args = transcodeArgs('in.mov', 'out.mp4', probe());
    expect(args).toContain('libx264');
    expect(args.join(' ')).toContain('-movflags +faststart');
    expect(args[args.length - 1]).toBe('out.mp4');
  });

  it('rounds odd dimensions off, which yuv420p cannot carry', () => {
    expect(transcodeArgs('in.mov', 'out.mp4', probe()).join(' ')).toContain(
      'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    );
  });

  it('lays a clip with alpha over a checkerboard instead of black', () => {
    // Flattening a lower third onto black gives a frame that is 99% black and
    // reads as "this clip renders nothing".
    const args = transcodeArgs('in.mov', 'out.mp4', probe({ hasAlpha: true }));
    expect(args).toContain('-filter_complex');
    expect(args).toContain('[v]');
    expect(args.join(' ')).toContain('overlay=shortest=1');
  });

  it('falls back to the plain path when the probe gave no dimensions', () => {
    // There is no checkerboard to draw without a size, and refusing the encode
    // over it would lose a proxy that would have worked.
    const args = transcodeArgs('in.mov', 'out.mp4', probe({ hasAlpha: true, width: 0, height: 0 }));
    expect(args).not.toContain('-filter_complex');
    expect(args).toContain('0:v:0');
  });

  it('takes the first audio stream, optionally, and re-encodes it', () => {
    // ProRes originals routinely carry PCM, which no browser plays in an MP4.
    const args = transcodeArgs('in.mov', 'out.mp4', probe({ hasAudio: true }));
    expect(args).toContain('0:a:0?');
    expect(args).toContain('libmp3lame');
    expect(args[args.indexOf('-b:a') + 1]).toBe('192k');
    expect(args).not.toContain('aac');
    expect(args).not.toContain('libopus');
  });

  it('downmixes to stereo at 48 kHz so MP3 accepts any source layout', () => {
    const args = transcodeArgs('in.mov', 'out.mp4', probe({ hasAudio: true }));
    expect(args[args.indexOf('-ac') + 1]).toBe('2');
    expect(args[args.indexOf('-ar') + 1]).toBe('48000');
  });

  it('copies a playable picture and re-encodes only the sound when asked', () => {
    const args = transcodeArgs(
      'in.mp4',
      'out.mp4',
      probe({ codec: 'h264', hasAudio: true, audioCodec: 'aac' }),
      { copyVideo: true },
    );
    expect(args[args.indexOf('-c:v') + 1]).toBe('copy');
    expect(args).not.toContain('libx264');
    expect(args).not.toContain('-vf');
    expect(args).not.toContain('-filter_complex');
    expect(args).not.toContain('-crf');
    expect(args).toContain('libmp3lame');
    expect(args).toContain('+faststart');
    expect(args[args.length - 1]).toBe('out.mp4');
  });

  it('only copies codecs the player can show, and re-encodes the rest', () => {
    expect([...COPYABLE_VIDEO].sort()).toEqual(['av1', 'h264', 'hevc', 'vp9']);
    const args = transcodeArgs('in.mov', 'out.mp4', probe({ codec: 'prores' }), {
      copyVideo: true,
    });
    expect(args).toContain('libx264');
    expect(args).not.toContain('copy');
  });

  it('stream-copies a picture that only failed on its container', () => {
    const args = transcodeArgs(
      'in.mkv',
      'out.mp4',
      probe({ codec: 'h264', hasAudio: true, audioCodec: 'aac' }),
    );
    expect(args[args.indexOf('-c:v') + 1]).toBe('copy');
    expect(args).not.toContain('libx264');
    expect(args).not.toContain('-vf');
    // The soundtrack still goes through MP3, which is what plays in an MP4.
    expect(args).toContain('libmp3lame');
    expect(args).toContain('+faststart');
  });

  it('re-encodes HEVC, VP8 and the rest instead of copying them', () => {
    for (const codec of ['hevc', 'vp8', 'wmv2', 'mpeg2video', 'prores']) {
      const args = transcodeArgs('in.mkv', 'out.mp4', probe({ codec }));
      expect(args, codec).toContain('libx264');
      expect(args, codec).not.toContain('copy');
    }
  });

  it('does not copy a picture with alpha, which needs the checkerboard', () => {
    const args = transcodeArgs('in.mkv', 'out.mp4', probe({ codec: 'h264', hasAlpha: true }));
    expect(args).toContain('-filter_complex');
    expect(args).toContain('libx264');
    expect(args).not.toContain('copy');
  });

  it('only remuxes the codecs measured to decode inside an MP4', () => {
    expect([...REMUXABLE_VIDEO].sort()).toEqual(['av1', 'h264', 'vp9']);
    expect(canRemux(probe({ codec: 'vp9' }), 'clip.webm')).toBe(true);
    expect(canRemux(probe({ codec: 'hevc' }), 'clip.mkv')).toBe(false);
    expect(canRemux(probe({ codec: 'h264', hasAlpha: true }), 'clip.mkv')).toBe(false);
  });

  it('re-encodes an H.264 file the player refused inside an MP4 container', () => {
    // The container was not the problem there, so a copy would fail again.
    expect(canRemux(probe({ codec: 'h264' }), 'clip.mov')).toBe(false);
    expect(canRemux(probe({ codec: 'h264' }), 'CLIP.MP4')).toBe(false);
    const args = transcodeArgs('in.mov', 'out.mp4', probe({ codec: 'h264' }));
    expect(args).toContain('libx264');
    expect(args).not.toContain('copy');
  });

  it('asks for silence when there is no audio to take', () => {
    expect(transcodeArgs('in.mov', 'out.mp4', probe())).toContain('-an');
  });

  it('reports progress on stdout so stderr holds only the failure', () => {
    const args = transcodeArgs('in.mov', 'out.mp4', probe());
    expect(args.join(' ')).toContain('-progress pipe:1');
    expect(args.join(' ')).toContain('-loglevel error');
  });

  it('never lets a path be read as anything but a path', () => {
    // The argument vector is what makes that true: a file named like a switch is
    // still just the input, because it is never pasted into a command string.
    const args = transcodeArgs('-not-a-flag.mov', 'out.mp4', probe());
    expect(args[args.indexOf('-i') + 1]).toBe('-not-a-flag.mov');
  });
});

describe('checkerboardFilter', () => {
  it('evaluates the board once and holds it, rather than per frame', () => {
    // geq is a per-pixel expression; running it over two million pixels for
    // every frame costs more than the encode it is decorating.
    const filter = checkerboardFilter(1920, 1080, 24);
    expect(filter).toContain('d=1:r=1');
    expect(filter).toContain('loop=loop=-1:size=1:start=0');
    expect(filter).toContain('fps=24');
  });

  it('escapes the commas inside the expression', () => {
    // ffmpeg's filtergraph parser splits on commas before the expression parser
    // ever sees the string, so an unescaped one truncates the condition.
    expect(checkerboardFilter(64, 64, 24)).toContain('\\,');
  });

  it('picks a frame rate when the probe could not', () => {
    expect(checkerboardFilter(64, 64, 0)).toContain('fps=30');
  });
});

describe('parseProgressSeconds', () => {
  it('reads the position out of a progress block', () => {
    expect(parseProgressSeconds('frame=120\nout_time_us=5000000\nprogress=end\n')).toBe(5);
  });

  it('takes the last position when a read holds several blocks', () => {
    const chunk =
      'out_time_us=1000000\nprogress=continue\nout_time_us=3083333\nprogress=continue\n';
    expect(parseProgressSeconds(chunk)).toBeCloseTo(3.083, 3);
  });

  it('reads out_time_ms as microseconds, which is what ffmpeg means by it', () => {
    // A long-standing quirk of ffmpeg's own output, not a mistake here.
    expect(parseProgressSeconds('out_time_ms=2000000\n')).toBe(2);
  });

  it('ignores the negative placeholder ffmpeg emits before the first frame', () => {
    expect(parseProgressSeconds('out_time_us=-9223372036854775807\n')).toBeUndefined();
  });

  it('says nothing about a chunk that carried no timestamp', () => {
    expect(parseProgressSeconds('frame=1\nfps=0.00\nbitrate=N/A\n')).toBeUndefined();
    expect(parseProgressSeconds('')).toBeUndefined();
  });
});

describe('proxyFileName', () => {
  it('keeps the source recognisable in a temp listing', () => {
    expect(proxyFileName('lower-third-khan-5s.mov', 'abc123')).toBe(
      'lower-third-khan-5s-abc123.mp4',
    );
  });

  it('takes characters a file name cannot carry out of the name', () => {
    expect(proxyFileName('take 3 (final?).mov', 'x')).toBe('take-3-final-x.mp4');
  });

  it('bounds the length, so a deep temp path stays inside MAX_PATH', () => {
    const long = `${'x'.repeat(200)}.mov`;
    expect(proxyFileName(long, 'x').length).toBeLessThanOrEqual(70);
  });

  it('still produces a name for a file that had none left', () => {
    expect(proxyFileName('...', 'x')).toBe('video-x.mp4');
    expect(proxyFileName('', 'x')).toBe('video-x.mp4');
    expect(proxyFileName('!!!.mov', 'x')).toBe('video-x.mp4');
  });
});

describe('ensureProxyDir', () => {
  let root = '';

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'markcopy-test-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('creates the directory when it is not there', async () => {
    const dir = join(root, 'proxies');
    expect(await ensureProxyDir(dir)).toBe(dir);
    expect(await readdir(dir)).toEqual([]);
  });

  it('accepts a directory it already made', async () => {
    const dir = join(root, 'proxies');
    await ensureProxyDir(dir);
    await expect(ensureProxyDir(dir)).resolves.toBe(dir);
  });

  it('refuses a path that is a file rather than a directory', async () => {
    const dir = join(root, 'proxies');
    await writeFile(dir, 'not a directory');
    await expect(ensureProxyDir(dir)).rejects.toThrow(/not a directory/);
  });

  // The reason `recursive` is not used: it would follow this happily, and the
  // directory is handed to the webview as a localResourceRoot.
  it('refuses a symlink standing in for the directory', async () => {
    const elsewhere = join(root, 'elsewhere');
    await mkdir(elsewhere);
    const dir = join(root, 'proxies');
    try {
      await symlink(elsewhere, dir, 'dir');
    } catch {
      return; // Windows without developer mode cannot make one; nothing to test
    }
    await expect(ensureProxyDir(dir)).rejects.toThrow(/not a directory/);
  });
});

describe('sweepProxyDir', () => {
  let dir = '';
  const DAY = 24 * 60 * 60 * 1000;
  const now = Date.UTC(2026, 0, 2);

  const proxy = async (name: string, ageMs: number): Promise<string> => {
    const full = join(dir, name);
    await writeFile(full, 'x');
    const when = new Date(now - ageMs);
    await utimes(full, when, when);
    return full;
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'markcopy-sweep-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('removes proxies a crashed window left behind', async () => {
    await proxy('old-a1b2c3.mp4', 3 * DAY);
    await sweepProxyDir(dir, now);
    expect(await readdir(dir)).toEqual([]);
  });

  it('keeps one a panel open right now could still be playing', async () => {
    await proxy('live-a1b2c3.mp4', 60_000);
    await proxy('stale-d4e5f6.mp4', 2 * DAY);
    await sweepProxyDir(dir, now);
    expect(await readdir(dir)).toEqual(['live-a1b2c3.mp4']);
  });

  it('leaves subdirectories alone', async () => {
    await mkdir(join(dir, 'nested'));
    await sweepProxyDir(dir, now + 10 * DAY);
    expect(await readdir(dir)).toEqual(['nested']);
  });

  it('says nothing about a directory that was never made', async () => {
    await expect(sweepProxyDir(join(dir, 'absent'), now)).resolves.toBeUndefined();
  });
});

// Verbatim `ffprobe` output (probeArgs) for transparent WebM fixtures, made with
//   ffmpeg -f lavfi -i "color=c=red@0.25:s=64x64:r=5:d=1,format=yuva420p" //     -c:v libvpx-vp9 -pix_fmt yuva420p -auto-alt-ref 0 alpha.webm   (libvpx for VP8)
// The pixel format is plain yuv420p; only the alpha_mode tag says it is transparent.
const VP9_ALPHA_PROBE = `{
    "programs": [

    ],
    "stream_groups": [

    ],
    "streams": [
        {
            "index": 0,
            "codec_name": "vp9",
            "profile": "Profile 0",
            "codec_type": "video",
            "width": 64,
            "height": 64,
            "pix_fmt": "yuv420p",
            "r_frame_rate": "5/1",
            "tags": {
                "alpha_mode": "1"
            }
        }
    ],
    "format": {
        "duration": "1.000000"
    }
}`;
const VP8_ALPHA_PROBE = `{
    "programs": [

    ],
    "stream_groups": [

    ],
    "streams": [
        {
            "index": 0,
            "codec_name": "vp8",
            "profile": "0",
            "codec_type": "video",
            "width": 64,
            "height": 64,
            "pix_fmt": "yuv420p",
            "r_frame_rate": "5/1",
            "tags": {
                "alpha_mode": "1"
            }
        }
    ],
    "format": {
        "duration": "1.000000"
    }
}`;

describe('transparent WebM', () => {
  it('requests the alpha_mode stream tag from ffprobe', () => {
    expect(probeArgs('a.webm').join(' ')).toContain(':stream_tags=alpha_mode');
  });

  for (const [name, json, codec, decoder] of [
    ['VP9', VP9_ALPHA_PROBE, 'vp9', 'libvpx-vp9'],
    ['VP8', VP8_ALPHA_PROBE, 'vp8', 'libvpx'],
  ] as const) {
    it(`${name}: reads alpha from the tag, refuses the remux, decodes with libvpx`, () => {
      const parsed = parseProbe(json);
      expect(parsed.hasAlpha).toBe(true);
      expect(parsed.codec).toBe(codec);
      expect(canRemux(parsed, 'alpha.webm')).toBe(false);
      const args = transcodeArgs('alpha.webm', 'out.mp4', parsed);
      expect(args).toContain('-filter_complex');
      expect(args).toContain('libx264');
      expect(args).not.toContain('copy');
      expect(args[args.indexOf('-i') - 1]).toBe(decoder);
      expect(args[args.indexOf('-i') - 2]).toBe('-c:v');
    });
  }

  it('does not override the decoder for an opaque VP9 WebM or an alpha ProRes', () => {
    const opaque = parseProbe(VP9_ALPHA_PROBE.replace('"alpha_mode": "1"', '"language": "und"'));
    expect(opaque.hasAlpha).toBe(false);
    expect(canRemux(opaque, 'clip.webm')).toBe(true);
    const prores = transcodeArgs('in.mov', 'out.mp4', probe({ hasAlpha: true }));
    expect(prores.slice(0, prores.indexOf('-i'))).not.toContain('-c:v');
  });

  it('still remuxes an opaque H.264 .mkv', () => {
    const args = transcodeArgs('in.mkv', 'out.mp4', probe({ codec: 'h264' }));
    expect(args).toContain('copy');
    expect(args).not.toContain('libx264');
  });
});
