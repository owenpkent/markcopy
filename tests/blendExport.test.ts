import { EventEmitter } from 'node:events';
import type * as FsPromises from 'node:fs/promises';
import { utimesSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  blenderCandidates,
  EXPORT_EXPR,
  EXPORT_TIMEOUT_MS,
  ExportCancelled,
  exportArgs,
  exportDir,
  exportFileName,
  exportGlb,
  exportFolderName,
  exportSource,
  isIncomingExport,
  findBlender,
  acceptExport,
  discardExport,
  prepareExport,
  renewExport,
  samePath,
  sweepExportDir,
} from '../src/blendExport';

// `exportGlb` starts Blender, which the test machine may or may not have, and
// which a test must never start. The process boundary is mocked, the same way
// as in tests/texCompile.test.ts (a synchronous factory with a `default` key).
// Windows refuses a rename over a file another program has open, which a test
// cannot arrange with a real file. `rename` runs the real one unless a test
// says otherwise.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  const renameMock = vi.fn((...args: Parameters<typeof actual.rename>) => actual.rename(...args));
  const utimesMock = vi.fn((...args: Parameters<typeof actual.utimes>) => actual.utimes(...args));
  return {
    ...actual,
    rename: renameMock,
    utimes: utimesMock,
    default: { ...actual, rename: renameMock, utimes: utimesMock },
  };
});

vi.mock('node:child_process', () => {
  const spawnMock = vi.fn();
  return { spawn: spawnMock, default: { spawn: spawnMock } };
});

describe('blenderCandidates', () => {
  it('leads with the bare name on every platform', () => {
    expect(blenderCandidates('win32', {}, () => [])[0]).toBe('blender.exe');
    expect(blenderCandidates('darwin', {})[0]).toBe('blender');
    expect(blenderCandidates('linux', {})[0]).toBe('blender');
  });

  it('lists the usual Linux install paths', () => {
    expect(blenderCandidates('linux', {})).toEqual([
      'blender',
      '/usr/bin/blender',
      '/usr/local/bin/blender',
      '/snap/bin/blender',
    ]);
  });

  it('lists the app bundle for the machine and for the user on macOS', () => {
    expect(blenderCandidates('darwin', { HOME: '/Users/x' })).toEqual([
      'blender',
      '/Applications/Blender.app/Contents/MacOS/Blender',
      '/Users/x/Applications/Blender.app/Contents/MacOS/Blender',
    ]);
    expect(blenderCandidates('darwin', {})).toEqual([
      'blender',
      '/Applications/Blender.app/Contents/MacOS/Blender',
    ]);
  });

  it('lists every Blender folder on Windows, the newest version first', () => {
    const folders: Record<string, string[]> = {
      'C:\\Program Files\\Blender Foundation': [
        'Blender 3.6',
        'Blender 10.0',
        'Blender 5.1',
        'Blender 9.2',
        'Blender 4.5',
        'Notes',
      ],
    };
    const found = blenderCandidates(
      'win32',
      { ProgramFiles: 'C:\\Program Files' },
      (dir) => folders[dir] ?? [],
    );
    expect(found).toEqual([
      'blender.exe',
      'C:\\Program Files\\Blender Foundation\\Blender 10.0\\blender.exe',
      'C:\\Program Files\\Blender Foundation\\Blender 9.2\\blender.exe',
      'C:\\Program Files\\Blender Foundation\\Blender 5.1\\blender.exe',
      'C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe',
      'C:\\Program Files\\Blender Foundation\\Blender 3.6\\blender.exe',
    ]);
  });

  it('orders folders from both Program Files roots together', () => {
    const folders: Record<string, string[]> = {
      'C:\\Program Files\\Blender Foundation': ['Blender 3.6'],
      'C:\\Program Files (x86)\\Blender Foundation': ['Blender 4.0', 'Blender 3.10'],
    };
    const found = blenderCandidates(
      'win32',
      { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
      (dir) => folders[dir] ?? [],
    );
    expect(found.slice(1)).toEqual([
      'C:\\Program Files (x86)\\Blender Foundation\\Blender 4.0\\blender.exe',
      'C:\\Program Files (x86)\\Blender Foundation\\Blender 3.10\\blender.exe',
      'C:\\Program Files\\Blender Foundation\\Blender 3.6\\blender.exe',
    ]);
  });

  it('has only the bare name on Windows when the folder cannot be listed', () => {
    expect(blenderCandidates('win32', {}, () => [])).toEqual(['blender.exe']);
    expect(blenderCandidates('win32', { ProgramFiles: 'C:\\P' }, () => [])).toEqual([
      'blender.exe',
    ]);
  });
});

describe('findBlender', () => {
  it('takes the configured path without probing it', async () => {
    const canRun = vi.fn(async () => false);
    expect(await findBlender('  /nowhere/blender ', 'linux', {}, canRun)).toBe('/nowhere/blender');
    expect(canRun).not.toHaveBeenCalled();
  });

  it('ignores an empty setting and searches', async () => {
    const canRun = async (path: string) => path === '/opt/bin/blender';
    expect(await findBlender('  ', 'linux', { PATH: '/usr/lib:/opt/bin' }, canRun)).toBe(
      '/opt/bin/blender',
    );
  });

  it('finds the bare name on PATH before a fixed install path', async () => {
    const canRun = async () => true;
    expect(await findBlender('', 'linux', { PATH: '/p' }, canRun)).toBe('/p/blender');
  });

  it('falls back to a fixed install path when PATH has none', async () => {
    const canRun = async (path: string) => path === '/snap/bin/blender';
    expect(await findBlender(undefined, 'linux', { PATH: '/p' }, canRun)).toBe('/snap/bin/blender');
  });

  it('finds the newest Windows install when PATH has none', async () => {
    const root = 'C:\\Program Files\\Blender Foundation';
    const canRun = async (path: string) => path.endsWith('blender.exe') && path.includes('Blender');
    const found = await findBlender(
      '',
      'win32',
      { ProgramFiles: 'C:\\Program Files', PATH: 'C:\\bin' },
      canRun,
      (dir) => (dir === root ? ['Blender 4.5', 'Blender 5.1'] : []),
    );
    expect(found).toBe(`${root}\\Blender 5.1\\blender.exe`);
  });

  it('reports nothing when there is no Blender', async () => {
    expect(await findBlender('', 'linux', { PATH: '/p' }, async () => false)).toBeUndefined();
    expect(await findBlender('', 'linux', {}, async () => false)).toBeUndefined();
  });
});

describe('exportArgs', () => {
  it('is exactly the headless export command line', () => {
    expect(exportArgs('/a b/scene.blend', '/t/scene.glb')).toEqual([
      '--background',
      '--factory-startup',
      '--disable-autoexec',
      '--python-exit-code',
      '1',
      '/a b/scene.blend',
      '--python-expr',
      EXPORT_EXPR,
      '--',
      '/t/scene.glb',
    ]);
  });

  it('keeps the expression to one line with no double quotes', () => {
    expect(EXPORT_EXPR).not.toContain('"');
    expect(EXPORT_EXPR).not.toContain('\n');
  });

  // What the expression does with these on a given exporter is run for real, in
  // Python, in tests/blendExportExpr.test.ts. This pins what it asks for.
  it('asks for the scene as the file shows it, and leaves out what the viewer discards', () => {
    expect(EXPORT_EXPR).toContain('if a(n,v)');
    for (const option of [
      "export_format='GLB'",
      'export_apply=True',
      'use_visible=True',
      'use_active_scene=True',
      'export_current_frame=True',
      "export_image_format='NONE'",
      'export_animations=False',
      'export_cameras=False',
      'export_lights=False',
      'export_draco_mesh_compression_enable=False',
    ]) {
      expect(EXPORT_EXPR).toContain(option);
    }
  });
});

describe('exportGlb', () => {
  let work: string;

  beforeEach(async () => {
    work = await mkdtemp(join(tmpdir(), 'markcopy-blendexport-'));
  });
  afterEach(async () => {
    vi.mocked(spawn).mockReset();
    vi.useRealTimers();
    await rm(work, { recursive: true, force: true });
  });

  /** A fake child process: an EventEmitter with the parts `exportGlb` touches. */
  function fakeChild() {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter & { setEncoding: () => void };
      stderr: EventEmitter & { setEncoding: () => void };
      kill: ReturnType<typeof vi.fn>;
    };
    const stream = () => Object.assign(new EventEmitter(), { setEncoding: () => undefined });
    child.stdout = stream();
    child.stderr = stream();
    child.kill = vi.fn();
    return child;
  }

  /** Make the next spawn behave as `script` says, on the next tick. */
  function blenderDoes(script: (child: ReturnType<typeof fakeChild>) => void) {
    const children: ReturnType<typeof fakeChild>[] = [];
    vi.mocked(spawn).mockImplementation((() => {
      const child = fakeChild();
      children.push(child);
      setImmediate(() => {
        child.emit('spawn');
        script(child);
      });
      return child;
    }) as unknown as typeof spawn);
    return children;
  }

  const outputPath = () => join(work, 'out.glb');
  const run = (extra: Partial<Parameters<typeof exportGlb>[0]> = {}) =>
    exportGlb({ blender: '/b/blender', input: '/in/x.blend', output: outputPath(), ...extra });

  it('starts Blender with an argument vector and no shell', async () => {
    blenderDoes(async (child) => {
      await writeFile(outputPath(), 'glTF');
      child.emit('close', 0);
    });

    await run();

    const [command, args, options] = vi.mocked(spawn).mock.calls[0] as unknown as [
      string,
      string[],
      { shell?: unknown; windowsHide?: boolean },
    ];
    expect(command).toBe('/b/blender');
    expect(args).toEqual(exportArgs('/in/x.blend', outputPath()));
    expect(options.windowsHide).toBe(true);
    expect(options.shell).toBeUndefined();
  });

  it('bounds the time at five minutes', () => {
    expect(EXPORT_TIMEOUT_MS).toBe(300_000);
  });

  // What Blender 5.1 really prints for a file it cannot load.
  it('quotes the error Blender logged, not the line it ends on', async () => {
    blenderDoes((child) => {
      child.stdout.emit(
        'data',
        '00:01.015  reports          | ERROR File format is not supported in file "C:/x/not.blend"\n' +
          'Blender 5.1.2 (hash ec6e62d40fa9 built 2026-05-19 01:37:34)\n\nBlender quit\n',
      );
      child.emit('close', 1);
    });
    await expect(run()).rejects.toThrow(
      'Blender could not export this file: File format is not supported in file "C:/x/not.blend"',
    );
  });

  // And for an export that raised: a traceback, then the whole expression echoed back.
  it('quotes the exception a failed script ended in, not the echoed script', async () => {
    const traceback =
      'Traceback (most recent call last):\n  File "<frozen os>", line 228, in makedirs\n' +
      "FileNotFoundError: [WinError 3] The system cannot find the path specified: 'Z:/'\n" +
      'Location: <string>:1\n';
    blenderDoes((child) => {
      child.stdout.emit('data', `${traceback}Blender 5.1.2 (hash ec6e62d40fa9)\n\nBlender quit\n`);
      child.stderr.emit(
        'data',
        `${traceback}\nError: script failed, expr: 'import bpy;bpy.ops.export_scene.gltf()', exiting.\n`,
      );
      child.emit('close', 1);
    });
    const message = await run().then(
      () => '',
      (err: Error) => err.message,
    );
    expect(message).toBe(
      "Blender could not export this file: FileNotFoundError: [WinError 3] The system cannot find the path specified: 'Z:/'",
    );
  });

  it('falls back to stderr when stdout said nothing', async () => {
    blenderDoes((child) => {
      child.stdout.emit('data', 'Blender 5.1.2\n\nBlender quit\n');
      child.stderr.emit('data', 'first\nRuntimeError: no scene\n');
      child.emit('close', 1);
    });
    await expect(run()).rejects.toThrow(
      'Blender could not export this file: RuntimeError: no scene',
    );
  });

  it('takes a plain Error: line when there is no report and no exception', async () => {
    blenderDoes((child) => {
      child.stdout.emit('data', 'Error: Cannot read file\nBlender quit\n');
      child.emit('close', 1);
    });
    await expect(run()).rejects.toThrow('Blender could not export this file: Cannot read file');
  });

  it('reports only the exit code when Blender said nothing', async () => {
    blenderDoes((child) => child.emit('close', 3));
    await expect(run()).rejects.toThrow('Blender exited with code 3.');
  });

  it('reports only the exit code when nothing Blender printed names an error', async () => {
    blenderDoes((child) => {
      child.stdout.emit('data', 'Blender 5.1.2 (hash ec6e62d40fa9)\n\nBlender quit\n');
      child.stderr.emit('data', "Error: script failed, expr: 'import bpy', exiting.\n");
      child.emit('close', 1);
    });
    await expect(run()).rejects.toThrow('Blender exited with code 1.');
  });

  it('cleans and cuts what it quotes from Blender', async () => {
    blenderDoes((child) => {
      child.stdout.emit('data', `RuntimeError: bad\u001b[31m${'x'.repeat(1000)}\n`);
      child.emit('close', 1);
    });
    const message = await run().then(
      () => '',
      (err: Error) => err.message,
    );
    expect(message).toContain('Blender could not export this file: RuntimeError: bad[31mxxx');
    expect(message).not.toContain('\u001b');
    expect(message.length).toBeLessThan(400);
    expect(message.endsWith('\u2026')).toBe(true);
  });

  it('keeps only the tail of a very long output', async () => {
    blenderDoes((child) => {
      // One enormous line, then a short one: only the end can survive.
      child.stdout.emit('data', `START${'y'.repeat(200_000)}\n`);
      child.stdout.emit('data', 'RuntimeError: last words\n');
      child.emit('close', 1);
    });
    const message = await run().then(
      () => '',
      (err: Error) => err.message,
    );
    expect(message).toBe('Blender could not export this file: RuntimeError: last words');
  });

  it('keeps a cut-off first line out of the message', async () => {
    blenderDoes((child) => {
      child.stderr.emit('data', `START${'y'.repeat(200_000)}`);
      child.emit('close', 1);
    });
    const message = await run().then(
      () => '',
      (err: Error) => err.message,
    );
    expect(message).not.toContain('START');
    expect(message.length).toBeLessThan(400);
  });

  it('says so when Blender was ended by a signal', async () => {
    blenderDoes((child) => child.emit('close', null));
    await expect(run()).rejects.toThrow('Blender was stopped before it finished exporting.');
  });

  it('reports a clean exit that wrote nothing', async () => {
    blenderDoes((child) => child.emit('close', 0));
    await expect(run()).rejects.toThrow(
      'Blender finished without writing a model. The file may hold nothing visible to export.',
    );
  });

  it('reports a clean exit that wrote an empty file', async () => {
    blenderDoes(async (child) => {
      await writeFile(outputPath(), '');
      child.emit('close', 0);
    });
    await expect(run()).rejects.toThrow('Blender finished without writing a model.');
  });

  it('names the program and the setting when Blender cannot be started', async () => {
    // The error comes before the child reports it started.
    vi.mocked(spawn).mockImplementation((() => {
      const child = fakeChild();
      setImmediate(() =>
        child.emit('error', Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' })),
      );
      return child;
    }) as unknown as typeof spawn);
    const message = await run({ blender: '/nowhere/blender' }).then(
      () => '',
      (err: Error) => err.message,
    );
    expect(message).toContain('could not run /nowhere/blender');
    expect(message).toContain('[ENOENT]');
    expect(message).toContain(
      'Install Blender, or set markcopy.blend.blenderPath to the full path of blender.',
    );
  });

  it('names the setting when spawn throws', async () => {
    vi.mocked(spawn).mockImplementation((() => {
      throw Object.assign(new Error('bad'), { code: 'EINVAL' });
    }) as unknown as typeof spawn);
    await expect(run()).rejects.toThrow('markcopy.blend.blenderPath');
  });

  it('keeps Blender own words for an error after it started', async () => {
    blenderDoes((child) => child.emit('error', new Error('pipe broke')));
    const message = await run().then(
      () => '',
      (err: Error) => err.message,
    );
    expect(message).toBe('could not run /b/blender (pipe broke).');
  });

  it('stops Blender and says so when the time limit passes', async () => {
    const children = blenderDoes(() => undefined);
    const pending = run({ timeoutMs: 30 });
    const assertion = expect(pending).rejects.toThrow(
      'Blender did not finish exporting within 5 minutes and was stopped.',
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(children[0].kill).toHaveBeenCalled();
    // The kill is settled by the process closing, so the output can be deleted after.
    children[0].emit('close', null);
    await assertion;
  });

  it('rejects with ExportCancelled once the process has closed after an abort', async () => {
    const children = blenderDoes(() => undefined);
    const controller = new AbortController();
    const pending = run({ signal: controller.signal });
    const assertion = expect(pending).rejects.toBeInstanceOf(ExportCancelled);
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    expect(children[0].kill).toHaveBeenCalled();
    children[0].emit('close', null);
    await assertion;
  });

  it('does not start Blender when it is already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(run({ signal: controller.signal })).rejects.toBeInstanceOf(ExportCancelled);
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('exportFileName', () => {
  it('names the model after the file', () => {
    expect(exportFileName('gush.blend')).toBe('gush.glb');
    expect(exportFileName('/some/dir/My Scene.BLEND')).toBe('My Scene.glb');
  });

  it('replaces what a file name cannot hold', () => {
    expect(exportFileName('a<b>:c|d?.blend')).toBe('a-b-c-d.glb');
    expect(exportFileName('wall*.blend')).toBe('wall.glb');
  });

  it('keeps letters from any script', () => {
    expect(exportFileName('\u573a\u666f1.blend')).toBe('\u573a\u666f1.glb');
  });

  it('falls back to model for a name with nothing usable', () => {
    expect(exportFileName('???.blend')).toBe('model.glb');
    expect(exportFileName(' . .blend')).toBe('model.glb');
    expect(exportFileName('')).toBe('model.glb');
  });

  it('avoids a name Windows reserves', () => {
    expect(exportFileName('con.blend')).toBe('model.glb');
    expect(exportFileName('LPT1.blend')).toBe('model.glb');
  });

  it('does not end on a dot or a space', () => {
    expect(exportFileName('scene .blend')).toBe('scene.glb');
    expect(exportFileName('scene..blend')).toBe('scene.glb');
  });

  it('shortens a very long name', () => {
    expect(exportFileName(`${'n'.repeat(300)}.blend`).length).toBe(80 + '.glb'.length);
  });
});

const RECORD = '.markcopy-export.json';
const SOURCE = resolve(tmpdir(), 'proj', 'a.blend');
const SCOPE = '0123456789abcdef01234567';
const OTHER_SCOPE = 'fedcba9876543210fedcba98';

describe('export folder', () => {
  let root: string;
  beforeEach(async () => {
    root = join(await mkdtemp(join(tmpdir(), 'markcopy-blendroot-')), 'markcopy-blend');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dirname(root), { recursive: true, force: true });
  });

  it('lives under the system temp folder, in a folder of the user own', () => {
    const uid = process.getuid?.();
    expect(exportDir()).toBe(
      join(tmpdir(), uid === undefined ? 'markcopy-blend' : `markcopy-blend-${uid}`),
    );
  });

  // /tmp is one folder for every account on a Linux machine. One fixed name in
  // it belongs to whoever exported first, and nobody else could export at all.
  it('gives two accounts that share a temp folder a root each', () => {
    const asUser = (uid: number): string => {
      const spy = vi
        .spyOn(process as unknown as { getuid: () => number }, 'getuid')
        .mockReturnValue(uid);
      try {
        return exportDir();
      } finally {
        spy.mockRestore();
      }
    };
    if (process.getuid === undefined) {
      // No account ids here (Windows), and the temp folder is already per user.
      expect(exportDir()).toBe(join(tmpdir(), 'markcopy-blend'));
      return;
    }
    expect(asUser(1000)).toBe(join(tmpdir(), 'markcopy-blend-1000'));
    expect(asUser(1001)).toBe(join(tmpdir(), 'markcopy-blend-1001'));
  });

  it('refuses a folder that is really a file', async () => {
    await mkdir(dirname(root), { recursive: true });
    await writeFile(root, 'not a folder');
    await expect(prepareExport(SOURCE, SCOPE, root)).rejects.toThrow('is not a directory');
  });

  describe('exportFolderName', () => {
    it('gives the same name for the same path and another for another', () => {
      expect(exportFolderName(SOURCE, SCOPE)).toBe(exportFolderName(SOURCE, SCOPE));
      expect(exportFolderName(SOURCE, SCOPE)).not.toBe(
        exportFolderName(resolve(tmpdir(), 'proj', 'b.blend'), SCOPE),
      );
    });

    it('is a prefix and the first 24 hex digits of a hash', () => {
      expect(exportFolderName(SOURCE, SCOPE)).toMatch(/^export-[a-f0-9]{24}$/);
    });

    it('gives a window of its own scope another name for the same path', () => {
      expect(exportFolderName(SOURCE, SCOPE)).not.toBe(exportFolderName(SOURCE, OTHER_SCOPE));
    });

    it.runIf(process.platform === 'win32')(
      'keeps two files whose names differ only in case apart, and a drive letter in either case together',
      () => {
        const layer = resolve('C:\\x\\Layer.blend');
        expect(exportFolderName(layer, SCOPE)).not.toBe(
          exportFolderName(resolve('C:\\x\\layer.blend'), SCOPE),
        );
        expect(exportFolderName(resolve('C:\\x\\a.blend'), SCOPE)).toBe(
          exportFolderName(resolve('c:\\x\\a.blend'), SCOPE),
        );
      },
    );
  });

  describe('prepareExport', () => {
    it('writes a record naming the model and the .blend, in a folder named for the .blend', async () => {
      const pending = await prepareExport(SOURCE, SCOPE, root);
      const folder = dirname(pending.model);
      expect(dirname(folder)).toBe(root);
      expect(basename(folder)).toBe(exportFolderName(SOURCE, SCOPE));
      expect(basename(pending.model)).toBe('a.glb');
      expect(JSON.parse(await readFile(join(folder, RECORD), 'utf8'))).toEqual({
        file: 'a.glb',
        source: SOURCE,
        scope: SCOPE,
      });
    });

    it('has Blender write to a hidden file beside the model, never to the model', async () => {
      const pending = await prepareExport(SOURCE, SCOPE, root);
      expect(basename(pending.incoming)).toMatch(/^\.incoming-[a-f0-9]{16}\.glb$/);
      expect(dirname(pending.incoming)).toBe(dirname(pending.model));
      expect(pending.incoming).not.toBe(pending.model);
    });

    it('gives the same model and another incoming file the second time, and renews the lease', async () => {
      const first = await prepareExport(SOURCE, SCOPE, root);
      const record = join(dirname(first.model), RECORD);
      const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      await utimes(record, old, old);

      const second = await prepareExport(SOURCE, SCOPE, root);
      expect(second.model).toBe(first.model);
      expect(second.incoming).not.toBe(first.incoming);
      expect(Date.now() - (await stat(record)).mtimeMs).toBeLessThan(60_000);
      expect(await readdir(root)).toHaveLength(1);
    });

    it('replaces a record it cannot believe', async () => {
      const first = await prepareExport(SOURCE, SCOPE, root);
      const record = join(dirname(first.model), RECORD);
      const bad = ['not json', JSON.stringify({ file: join('..', 'x.glb'), source: SOURCE })];
      for (const text of bad) {
        await writeFile(record, text);
        const again = await prepareExport(SOURCE, SCOPE, root);
        expect(again.model).toBe(first.model);
        expect(JSON.parse(await readFile(record, 'utf8'))).toEqual({
          file: 'a.glb',
          source: SOURCE,
          scope: SCOPE,
        });
      }
    });

    it('refuses a window scope that is not one MarkCopy made', async () => {
      await expect(prepareExport(SOURCE, 'not hex', root)).rejects.toThrow(
        'no name for this window',
      );
      await expect(prepareExport(SOURCE, '', root)).rejects.toThrow('no name for this window');
    });

    it('gives two windows two folders for the same .blend', async () => {
      const mine = await prepareExport(SOURCE, SCOPE, root);
      const theirs = await prepareExport(SOURCE, OTHER_SCOPE, root);
      expect(dirname(theirs.model)).not.toBe(dirname(mine.model));
      expect(await readdir(root)).toHaveLength(2);
    });

    // A sweep in another window takes the record before it deletes the export,
    // so a claim that finds it gone has lost to the sweep and starts over.
    it('starts over from an empty folder when a sweep takes the record in the moment of the claim', async () => {
      const first = await prepareExport(SOURCE, SCOPE, root);
      const folder = dirname(first.model);
      const record = join(folder, RECORD);
      const real = await vi.importActual<typeof FsPromises>('node:fs/promises');
      vi.mocked(utimes).mockImplementationOnce(async () => {
        await real.rm(record);
        throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
      });

      const second = await prepareExport(SOURCE, SCOPE, root);

      expect(second.model).toBe(first.model);
      expect(JSON.parse(await readFile(record, 'utf8'))).toEqual({
        file: 'a.glb',
        source: SOURCE,
        scope: SCOPE,
      });
      await writeFile(second.model, 'glTF');
      expect(await exportSource(second.model, root)).toBe(SOURCE);
    });

    it('starts over when the sweep took the folder itself', async () => {
      const first = await prepareExport(SOURCE, SCOPE, root);
      const folder = dirname(first.model);
      const real = await vi.importActual<typeof FsPromises>('node:fs/promises');
      vi.mocked(utimes).mockImplementationOnce(async () => {
        await real.rm(folder, { recursive: true });
        throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
      });

      const second = await prepareExport(SOURCE, SCOPE, root);
      expect((await stat(join(dirname(second.model), RECORD))).isFile()).toBe(true);
    });

    it('leaves a path too long for the record out of it', async () => {
      const long = resolve(tmpdir(), 'proj', `${'n'.repeat(17_000)}.blend`);
      const pending = await prepareExport(long, SCOPE, root);
      expect(JSON.parse(await readFile(join(dirname(pending.model), RECORD), 'utf8'))).toEqual({
        file: exportFileName(basename(long)),
      });
      await writeFile(pending.model, 'glTF');
      expect(await exportSource(pending.model, root)).toBeUndefined();
    });
  });

  describe('acceptExport', () => {
    it('puts the new file in the place of the model, whole', async () => {
      const first = await prepareExport(SOURCE, SCOPE, root);
      await writeFile(first.incoming, 'first');
      await acceptExport(first, root);
      const second = await prepareExport(SOURCE, SCOPE, root);
      await writeFile(second.incoming, 'second');
      await acceptExport(second, root);

      expect(await readFile(second.model, 'utf8')).toBe('second');
      await expect(stat(second.incoming)).rejects.toThrow();
    });

    it('leaves another file in the folder alone', async () => {
      const pending = await prepareExport(SOURCE, SCOPE, root);
      const picture = join(dirname(pending.model), 'a-view.png');
      await writeFile(picture, 'PNG');
      await writeFile(pending.incoming, 'glTF');
      await acceptExport(pending, root);
      expect(await readFile(picture, 'utf8')).toBe('PNG');
    });

    it('rejects a pending export that is not inside the root', async () => {
      const pending = await prepareExport(SOURCE, SCOPE, root);
      await writeFile(pending.incoming, 'glTF');
      const other = await mkdtemp(join(tmpdir(), 'markcopy-blendother-'));
      const notHere = 'not where MarkCopy keeps';
      try {
        await expect(acceptExport(pending, other)).rejects.toThrow(notHere);
        const stray = {
          incoming: join(other, 'x', '.incoming-ab.glb'),
          model: join(other, 'x', 'a.glb'),
        };
        await expect(acceptExport(stray, root)).rejects.toThrow(notHere);
        const moved = { incoming: pending.incoming, model: join(other, 'a.glb') };
        await expect(acceptExport(moved, root)).rejects.toThrow(notHere);
      } finally {
        await rm(other, { recursive: true, force: true });
      }
    });

    describe('when the model is open in another program', () => {
      beforeEach(async () => {
        const real = await vi.importActual<typeof FsPromises>('node:fs/promises');
        vi.mocked(rename).mockReset().mockImplementation(real.rename);
      });
      afterEach(async () => {
        const real = await vi.importActual<typeof FsPromises>('node:fs/promises');
        vi.mocked(rename).mockReset().mockImplementation(real.rename);
      });

      const refused = (code: string): Error => Object.assign(new Error(`${code}: busy`), { code });

      it('tries again, and succeeds once the other program lets go', async () => {
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, 'new');
        vi.mocked(rename)
          .mockRejectedValueOnce(refused('EBUSY'))
          .mockRejectedValueOnce(refused('EPERM'));
        await acceptExport(pending, root);
        expect(vi.mocked(rename)).toHaveBeenCalledTimes(3);
        expect(await readFile(pending.model, 'utf8')).toBe('new');
      });

      it('gives up after repeated refusals, with the earlier model as it was', async () => {
        const first = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(first.model, 'earlier');
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, 'new');
        vi.mocked(rename).mockRejectedValue(refused('EPERM'));
        await expect(acceptExport(pending, root)).rejects.toThrow(
          'The exported model could not be put in place',
        );
        expect(await readFile(pending.model, 'utf8')).toBe('earlier');
      });

      it('rejects with ExportCancelled for a signal already aborted, with the earlier model intact', async () => {
        const first = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(first.model, 'earlier');
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, 'new');
        const controller = new AbortController();
        controller.abort();

        await expect(acceptExport(pending, root, controller.signal)).rejects.toBeInstanceOf(
          ExportCancelled,
        );
        expect(vi.mocked(rename)).not.toHaveBeenCalled();
        expect(await readFile(pending.model, 'utf8')).toBe('earlier');
      });

      it('stops trying when the export is cancelled while it waits to try again', async () => {
        const first = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(first.model, 'earlier');
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, 'new');
        const controller = new AbortController();
        vi.mocked(rename).mockImplementationOnce(async () => {
          setTimeout(() => controller.abort(), 20);
          throw refused('EBUSY');
        });

        await expect(acceptExport(pending, root, controller.signal)).rejects.toBeInstanceOf(
          ExportCancelled,
        );
        expect(vi.mocked(rename)).toHaveBeenCalledTimes(1);
        expect(await readFile(pending.model, 'utf8')).toBe('earlier');
      });

      it('does not retry an error that waiting will not cure', async () => {
        const pending = await prepareExport(SOURCE, SCOPE, root);
        vi.mocked(rename).mockRejectedValue(refused('ENOENT'));
        await expect(acceptExport(pending, root)).rejects.toThrow('could not be put in place');
        expect(vi.mocked(rename)).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('discardExport', () => {
    it('removes only the file that was being written', async () => {
      const first = await prepareExport(SOURCE, SCOPE, root);
      await writeFile(first.model, 'earlier');
      const pending = await prepareExport(SOURCE, SCOPE, root);
      await writeFile(pending.incoming, 'half');

      await discardExport(pending, root);
      expect((await readdir(dirname(pending.model))).sort()).toEqual([RECORD, 'a.glb']);
      expect(await readFile(pending.model, 'utf8')).toBe('earlier');
    });

    it('is quiet about a file that is already gone', async () => {
      const pending = await prepareExport(SOURCE, SCOPE, root);
      await expect(discardExport(pending, root)).resolves.toBeUndefined();
    });

    it('touches nothing outside the root, or anything not named like an incoming file', async () => {
      const pending = await prepareExport(SOURCE, SCOPE, root);
      const folder = dirname(pending.model);
      await writeFile(pending.model, 'earlier');
      const outside = join(dirname(root), 'precious.glb');
      await writeFile(outside, 'keep me');
      const picture = join(folder, 'a-view.png');
      await writeFile(picture, 'PNG');

      await discardExport({ incoming: outside, model: join(dirname(outside), 'a.glb') }, root);
      await discardExport({ incoming: picture, model: pending.model }, root);
      await discardExport({ incoming: pending.model, model: pending.model }, root);

      expect(await readFile(outside, 'utf8')).toBe('keep me');
      expect(await readFile(picture, 'utf8')).toBe('PNG');
      expect(await readFile(pending.model, 'utf8')).toBe('earlier');
    });
  });

  describe('on Windows, where one folder has two spellings', () => {
    const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    afterEach(() => {
      if (realPlatform) {
        Object.defineProperty(process, 'platform', realPlatform);
      }
    });
    const onPlatform = (platform: NodeJS.Platform): void => {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    };

    // VS Code hands back `c:\...` for a path the OS spells `C:\...`.
    it('takes a drive letter in either case for the same path', () => {
      onPlatform('win32');
      expect(
        samePath('C:\\Users\\me\\Temp\\markcopy-blend', 'c:\\Users\\me\\Temp\\markcopy-blend'),
      ).toBe(true);
      expect(samePath('C:\\Temp\\markcopy-blend', 'C:\\Temp\\markcopy-other')).toBe(false);
    });

    it('still tells two cases apart where the file system does', () => {
      onPlatform('linux');
      expect(samePath('/tmp/markcopy-blend', '/tmp/Markcopy-Blend')).toBe(false);
      expect(samePath('/tmp/markcopy-blend', '/tmp/markcopy-blend/')).toBe(true);
    });

    it.runIf(process.platform === 'win32')(
      'accepts an export whose path arrives with the drive letter lowercased',
      async () => {
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, 'glTF');
        const lower = (path: string): string => path[0].toLowerCase() + path.slice(1);
        const raised = root[0].toUpperCase() + root.slice(1);

        await acceptExport(
          { incoming: lower(pending.incoming), model: lower(pending.model) },
          raised,
        );
        expect(await readFile(pending.model, 'utf8')).toBe('glTF');
      },
    );
  });

  describe('exportSource', () => {
    // Nothing is remembered in memory: what a window that was reloaded, or that
    // never made the export, has to go on is the files.
    it('gives the .blend a model came from, from the files alone', async () => {
      const pending = await prepareExport(SOURCE, SCOPE, root);
      await writeFile(pending.model, 'glTF');
      vi.resetModules();
      const fresh = await import('../src/blendExport');
      expect(await fresh.exportSource(pending.model, root)).toBe(SOURCE);
    });

    it('gives nothing for a file outside the root or for another file in the folder', async () => {
      const pending = await prepareExport(SOURCE, SCOPE, root);
      await writeFile(pending.model, 'glTF');
      const stray = join(dirname(root), 'a.glb');
      await writeFile(stray, 'glTF');
      expect(await exportSource(stray, root)).toBeUndefined();
      expect(await exportSource(join(dirname(pending.model), 'other.glb'), root)).toBeUndefined();
    });

    it('gives nothing for a record whose .blend is not the one the folder is named for', async () => {
      const pending = await prepareExport(SOURCE, SCOPE, root);
      await writeFile(pending.model, 'glTF');
      const record = join(dirname(pending.model), RECORD);
      const elsewhere = resolve(tmpdir(), 'elsewhere', 'a.blend');
      await writeFile(record, JSON.stringify({ file: 'a.glb', source: elsewhere, scope: SCOPE }));
      expect(await exportSource(pending.model, root)).toBeUndefined();
      // The scope has to be the one the folder is named for as well.
      await writeFile(
        record,
        JSON.stringify({ file: 'a.glb', source: SOURCE, scope: OTHER_SCOPE }),
      );
      expect(await exportSource(pending.model, root)).toBeUndefined();
      await writeFile(record, JSON.stringify({ file: 'a.glb', source: SOURCE }));
      expect(await exportSource(pending.model, root)).toBeUndefined();
      await writeFile(record, JSON.stringify({ file: 'a.glb', source: 'a.blend' }));
      expect(await exportSource(pending.model, root)).toBeUndefined();
    });
  });
});

describe('isIncomingExport', () => {
  it('names the file Blender writes to and nothing else', () => {
    expect(isIncomingExport('.incoming-0123456789abcdef.glb')).toBe(true);
    expect(isIncomingExport('a.glb')).toBe(false);
    expect(isIncomingExport('.incoming-xyz.glb')).toBe(false);
    expect(isIncomingExport('incoming-abc.glb')).toBe(false);
    expect(isIncomingExport('.incoming-abc.glb.png')).toBe(false);
  });
});

describe('sweepExportDir', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const EVICTING = '.markcopy-export.evicting';
  let sourceCount = 0;
  let root: string;
  let outside: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'markcopy-blendsweep-'));
    outside = await mkdtemp(join(tmpdir(), 'markcopy-blendoutside-'));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  /** Date a file or folder. */
  async function age(path: string, ageMs: number, now: number): Promise<void> {
    const when = new Date(now - ageMs);
    await utimes(path, when, when);
  }
  /** A real export, made the way the provider makes one, its lease last renewed `leaseMs` ago. */
  async function exported(
    leaseMs: number,
    now: number,
    dir: string = root,
    source: string = resolve(tmpdir(), `proj${++sourceCount}`, 'a.blend'),
  ): Promise<string> {
    const file = (await prepareExport(source, SCOPE, dir)).model;
    await writeFile(file, 'glTF');
    await age(join(dirname(file), RECORD), leaseMs, now);
    // The folder's own date is the export's age, which no longer decides anything.
    await age(dirname(file), 5 * DAY, now);
    return file;
  }
  /** A folder with a model in it and no record of who made it. */
  async function folderIn(dir: string, name: string, ageMs: number, now: number): Promise<string> {
    const folder = join(dir, name);
    await mkdir(folder);
    await writeFile(join(folder, 'a.glb'), 'glTF');
    await age(folder, ageMs, now);
    return folder;
  }

  it('removes an export whose lease ran out a while ago and keeps one renewed within the day', async () => {
    const now = Date.now();
    const lapsed = await exported(2 * DAY, now);
    const renewed = await exported(60_000, now);
    await sweepExportDir(root, now);
    await expect(stat(dirname(lapsed))).rejects.toThrow();
    expect((await stat(renewed)).isFile()).toBe(true);
  });

  // A tab left open, in this window or another, renews the lease every hour, so
  // an export made days ago is kept as long as it is shown.
  it('goes by the lease, not by how long ago the export was made', async () => {
    const now = Date.now();
    const old = await exported(30 * 60_000, now);
    await sweepExportDir(root, now);
    expect((await stat(old)).isFile()).toBe(true);
  });

  // A host that crashed renewed its lease shortly before. The host that starts
  // next sweeps first, and the restored tab renews the lease after.
  it('keeps the model of a tab restored after a crash, and takes a real orphan of the same age', async () => {
    const now = Date.now();
    const restored = await exported(3 * DAY, now);
    const orphan = await exported(3 * DAY, now);
    await sweepExportDir(root, now, (file) => file === restored);
    expect((await stat(restored)).isFile()).toBe(true);
    await expect(stat(dirname(orphan))).rejects.toThrow();
  });

  it('renews a lease from the 3D preview of the export, and from nothing else', async () => {
    const now = Date.now();
    const file = await exported(3 * DAY, now);
    expect(await renewExport(file, root, now)).toBe(true);
    await sweepExportDir(root, now);
    expect((await stat(file)).isFile()).toBe(true);

    // Another file in the folder, a path outside the root, and a folder with no record.
    await writeFile(join(dirname(file), 'mine.glb'), 'glTF');
    expect(await renewExport(join(dirname(file), 'mine.glb'), root, now)).toBe(false);
    expect(await renewExport(join(outside, 'a.glb'), root, now)).toBe(false);
    const bare = await folderIn(root, 'export-norecord', 0, now);
    expect(await renewExport(join(bare, 'a.glb'), root, now)).toBe(false);
  });

  // Only the file the record names was made by MarkCopy. A second model saved
  // beside it is the reader's, whatever its extension.
  it('takes only the export from an abandoned folder, and leaves what the reader saved there', async () => {
    const now = Date.now();
    const file = await exported(3 * DAY, now);
    const folder = dirname(file);
    await writeFile(join(folder, 'my-variant.glb'), 'glTF');
    await writeFile(join(folder, 'a-view.png'), 'PNG');
    await mkdir(join(folder, 'renders'));
    await writeFile(join(folder, 'renders', 'final.png'), 'PNG');

    await sweepExportDir(root, now);
    expect((await readdir(folder)).sort()).toEqual(['a-view.png', 'my-variant.glb', 'renders']);
    expect(await readdir(join(folder, 'renders'))).toEqual(['final.png']);
  });

  // Windows will not delete a file another program has open. The record is
  // what lets a later sweep finish the job, so it stays until the model goes.
  it('keeps the record of a model it could not delete, and finishes on a later sweep', async () => {
    const now = Date.now();
    const file = await exported(3 * DAY, now);
    // A folder where the model should be can never be removed as a file.
    await rm(file);
    await mkdir(file);
    await sweepExportDir(root, now);
    expect((await readdir(dirname(file))).sort()).toEqual([EVICTING, 'a.glb']);

    await rm(file, { recursive: true });
    await writeFile(file, 'glTF');
    await sweepExportDir(root, now);
    await expect(stat(dirname(file))).rejects.toThrow();
  });

  it('deletes nothing from a folder that has no record of what MarkCopy made in it', async () => {
    const now = Date.now();
    const unknown = await folderIn(root, 'export-norecord', 3 * DAY, now);
    await mkdir(join(root, 'export-empty001'));
    await age(join(root, 'export-empty001'), 3 * DAY, now);

    await sweepExportDir(root, now);
    expect(await readdir(unknown)).toEqual(['a.glb']);
    // An empty one is a folder made just before its host died: that goes.
    expect(await readdir(root)).toEqual(['export-norecord']);
  });

  it('does not act on a record that names a path or another kind of file', async () => {
    const now = Date.now();
    const victim = join(outside, 'precious.glb');
    await writeFile(victim, 'keep me');
    const records = [
      { file: join('..', '..', basename(outside), 'precious.glb') },
      { file: '..\\precious.glb' },
      { file: 'notes.txt' },
      { file: 42 },
      'not an object',
    ];
    const folders: string[] = [];
    for (const [i, record] of records.entries()) {
      const folder = await folderIn(root, `export-bad${i}`, 0, now);
      await writeFile(join(folder, 'notes.txt'), 'notes');
      await writeFile(join(folder, RECORD), JSON.stringify(record));
      await age(join(folder, RECORD), 3 * DAY, now);
      await age(folder, 3 * DAY, now);
      folders.push(folder);
    }

    await sweepExportDir(root, now);
    expect((await stat(victim)).isFile()).toBe(true);
    for (const folder of folders) {
      expect((await readdir(folder)).sort()).toEqual([RECORD, 'a.glb', 'notes.txt']);
    }
  });

  it('leaves alone anything in the root that is not named like an export', async () => {
    const now = Date.now();
    const notes = await folderIn(root, 'notes', 3 * DAY, now);
    await writeFile(join(root, 'export-file01'), 'a file, not a folder');
    await sweepExportDir(root, now);
    expect(await readdir(notes)).toEqual(['a.glb']);
    expect((await readdir(root)).sort()).toEqual(['export-file01', 'notes']);
  });

  // The sweep runs at every activation. A root that is a link would have it
  // listing, and deleting from, wherever the link points.
  it('does nothing at all when the root is a link to another folder', async () => {
    const now = Date.now();
    const target = join(outside, 'documents');
    await mkdir(target);
    const kept = await exported(3 * DAY, now, target);
    await rm(root, { recursive: true, force: true });
    // A junction on Windows, which needs no privilege; a symlink elsewhere.
    await symlink(target, root, 'junction');

    await sweepExportDir(root, now);
    expect((await stat(kept)).isFile()).toBe(true);
  });

  it('does not follow a link that sits where an export folder would', async () => {
    const now = Date.now();
    const kept = await exported(3 * DAY, now, outside);
    await symlink(dirname(kept), join(root, 'export-link01'), 'junction');

    await sweepExportDir(root, now);
    expect((await stat(kept)).isFile()).toBe(true);
    expect(await readdir(root)).toEqual(['export-link01']);
  });

  // A host killed in the middle of an export leaves what Blender was writing.
  it('deletes a half-written export an hour old even in a folder whose lease is fresh, and keeps a younger one', async () => {
    const now = Date.now();
    const model = await exported(60_000, now);
    const folder = dirname(model);
    const stale = join(folder, '.incoming-0123456789abcdef.glb');
    const young = join(folder, '.incoming-fedcba9876543210.glb');
    await writeFile(stale, 'half');
    await writeFile(young, 'half');
    await age(stale, 2 * 60 * 60 * 1000, now);
    await age(young, 10 * 60 * 1000, now);

    await sweepExportDir(root, now);
    await expect(stat(stale)).rejects.toThrow();
    expect((await stat(young)).isFile()).toBe(true);
    expect((await stat(model)).isFile()).toBe(true);
  });

  // The first export of a .blend failed: a record and nothing else.
  it('removes the record and the folder of an export past its lease that never had a model', async () => {
    const now = Date.now();
    const pending = await prepareExport(resolve(tmpdir(), 'projx', 'a.blend'), SCOPE, root);
    const folder = dirname(pending.model);
    await age(join(folder, RECORD), 3 * DAY, now);

    await sweepExportDir(root, now);
    await expect(stat(folder)).rejects.toThrow();
  });

  it('keeps a file the reader saved beside the model when the export goes', async () => {
    const now = Date.now();
    const model = await exported(3 * DAY, now);
    const picture = join(dirname(model), 'a-view.png');
    await writeFile(picture, 'PNG');

    await sweepExportDir(root, now);
    await expect(stat(model)).rejects.toThrow();
    expect(await readdir(dirname(model))).toEqual(['a-view.png']);
  });

  describe('a refresh that starts during the sweep', () => {
    // `shown` is asked after the sweep has read a lease that ran out and before
    // it takes the record, so it stands in for another window's renewal.
    it('keeps the model and the record when the lease is renewed in that moment', async () => {
      const now = Date.now();
      const model = await exported(3 * DAY, now);
      const record = join(dirname(model), RECORD);

      await sweepExportDir(root, now, () => {
        const renewed = new Date(now);
        utimesSync(record, renewed, renewed);
        return false;
      });

      expect((await stat(model)).isFile()).toBe(true);
      expect(await readdir(dirname(model))).not.toContain(EVICTING);
      expect(await exportSource(model, root)).toBeDefined();
    });

    it('removes the whole export when nothing renews it', async () => {
      const now = Date.now();
      const model = await exported(3 * DAY, now);
      await sweepExportDir(root, now, () => false);
      await expect(stat(dirname(model))).rejects.toThrow();
    });
  });

  describe('a record the sweep took', () => {
    const take = async (model: string): Promise<string> => {
      const taken = join(dirname(model), EVICTING);
      await rename(join(dirname(model), RECORD), taken);
      return taken;
    };

    it('finishes an export whose taken record is past its lease and has no record beside it', async () => {
      const now = Date.now();
      const model = await exported(3 * DAY, now);
      await take(model);
      await sweepExportDir(root, now);
      await expect(stat(dirname(model))).rejects.toThrow();
    });

    it('leaves an export whose taken record is inside its lease, for the sweep that took it', async () => {
      const now = Date.now();
      const model = await exported(60_000, now);
      const taken = await take(model);
      await sweepExportDir(root, now);
      expect((await stat(model)).isFile()).toBe(true);
      expect((await stat(taken)).isFile()).toBe(true);
    });

    it('removes a taken record beside a live fresh one and keeps the model', async () => {
      const now = Date.now();
      const model = await exported(60_000, now);
      const folder = dirname(model);
      await writeFile(join(folder, EVICTING), await readFile(join(folder, RECORD)));
      await age(join(folder, EVICTING), 3 * DAY, now);

      await sweepExportDir(root, now);

      expect((await stat(model)).isFile()).toBe(true);
      expect((await readdir(folder)).sort()).toEqual([RECORD, 'a.glb']);
    });

    it('is not renewed: a lease cannot be renewed once its record is taken', async () => {
      const now = Date.now();
      const model = await exported(3 * DAY, now);
      await take(model);
      expect(await renewExport(model, root, now)).toBe(false);
    });
  });

  it('does nothing when there is no folder yet', async () => {
    await expect(sweepExportDir(join(root, 'absent'))).resolves.toBeUndefined();
  });
});
