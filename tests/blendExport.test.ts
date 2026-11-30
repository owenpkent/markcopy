import { EventEmitter } from 'node:events';
import type * as FsPromises from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mkdir,
  mkdtemp,
  link,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  blenderCandidates,
  EXPORT_EXPR,
  EXPORT_TIMEOUT_MS,
  INCOMING_STALE_MS,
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
  MODEL_NAME_ATTEMPTS,
  deleteExports,
  discardExport,
  prepareExport,
  samePath,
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
  const rmMock = vi.fn((...args: Parameters<typeof actual.rm>) => actual.rm(...args));
  const linkMock = vi.fn((...args: Parameters<typeof actual.link>) => actual.link(...args));
  return {
    ...actual,
    rename: renameMock,
    rm: rmMock,
    link: linkMock,
    default: { ...actual, rename: renameMock, rm: rmMock, link: linkMock },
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
// Where the .blend sources live: made once per file, so no path here is built
// from the shared temp folder itself.
let sources = '';
let SOURCE = '';
beforeAll(async () => {
  sources = await mkdtemp(join(tmpdir(), 'markcopy-blendsrc-'));
  SOURCE = join(sources, 'proj', 'a.blend');
});
afterAll(async () => {
  await rm(sources, { recursive: true, force: true });
});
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
        exportFolderName(join(sources, 'proj', 'b.blend'), SCOPE),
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
      expect(dirname(folder)).toBe(join(root, SCOPE));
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

    it('gives the same model and another incoming file the second time, and leaves the record alone', async () => {
      const first = await prepareExport(SOURCE, SCOPE, root);
      const record = join(dirname(first.model), RECORD);
      // One handle for the text and the time, so what is checked is what is read.
      const snapshot = async (): Promise<{ text: string; modified: number }> => {
        const handle = await open(record, 'r');
        try {
          return { text: await handle.readFile('utf8'), modified: (await handle.stat()).mtimeMs };
        } finally {
          await handle.close();
        }
      };
      const before = await snapshot();

      const second = await prepareExport(SOURCE, SCOPE, root);
      expect(second.model).toBe(first.model);
      expect(second.incoming).not.toBe(first.incoming);
      expect(await snapshot()).toEqual(before);
      expect(await readdir(root)).toEqual([SCOPE]);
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
      expect(dirname(dirname(theirs.model))).not.toBe(dirname(dirname(mine.model)));
      expect(await readdir(root)).toHaveLength(2);
    });

    it('makes the scope folder, and the export folder inside it', async () => {
      const pending = await prepareExport(SOURCE, SCOPE, root);
      expect(dirname(dirname(pending.model))).toBe(join(root, SCOPE));
      expect(await readdir(join(root, SCOPE))).toEqual([exportFolderName(SOURCE, SCOPE)]);
    });

    it('refuses a scope folder that is a link', async () => {
      const target = await mkdtemp(join(tmpdir(), 'markcopy-blendtarget-'));
      try {
        await mkdir(root);
        await symlink(target, join(root, SCOPE), 'junction');
        await expect(prepareExport(SOURCE, SCOPE, root)).rejects.toThrow();
        expect(await readdir(target)).toEqual([]);
      } finally {
        await rm(target, { recursive: true, force: true });
      }
    });

    it('leaves a path too long for the record out of it', async () => {
      const long = join(sources, 'proj', `${'n'.repeat(17_000)}.blend`);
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

    it('returns the path it published to', async () => {
      const pending = await prepareExport(SOURCE, SCOPE, root);
      await writeFile(pending.incoming, 'x');
      expect(await acceptExport(pending, root)).toBe(pending.model);
    });

    describe('a file of the reader at the model path', () => {
      const publish = async (text: string): Promise<string> => {
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, text);
        return acceptExport(pending, root);
      };

      it('is never overwritten: the new model gets a -2 name the record names', async () => {
        const first = await publish('first');
        expect((await deleteExports(root)).deleted).toBe(1);
        await writeFile(first, 'my own file');

        const second = await publish('second');
        expect(second).toBe(first.replace(/\.glb$/, '-2.glb'));
        expect(await readFile(first, 'utf8')).toBe('my own file');
        expect(await readFile(second, 'utf8')).toBe('second');
        const record = JSON.parse(await readFile(join(dirname(first), RECORD), 'utf8'));
        expect(record.file).toBe(basename(second));
        expect(record.size).toBe(6);
        expect(await exportSource(second, root)).toBe(SOURCE);

        // A third export replaces the second in place; the reader's file stays.
        expect(await publish('third')).toBe(second);
        expect(await readFile(second, 'utf8')).toBe('third');

        expect(await deleteExports(root)).toMatchObject({ deleted: 1, kept: 0, changed: 0 });
        await expect(stat(second)).rejects.toThrow();
        expect(await readFile(first, 'utf8')).toBe('my own file');
      });

      it('skips a -2 name that is taken too', async () => {
        const first = await publish('first');
        await deleteExports(root);
        await writeFile(first, 'mine');
        await writeFile(first.replace(/\.glb$/, '-2.glb'), 'mine too');

        const out = await publish('new');
        expect(out).toBe(first.replace(/\.glb$/, '-3.glb'));
        expect(await readFile(first.replace(/\.glb$/, '-2.glb'), 'utf8')).toBe('mine too');
      });

      it('replaces an existing MarkCopy model in place', async () => {
        const first = await publish('first');
        expect(await publish('second')).toBe(first);
        expect(await readFile(first, 'utf8')).toBe('second');
        expect(await readdir(dirname(first))).toEqual([RECORD, basename(first)].sort());
      });

      it('does not overwrite a file when the record has no fingerprint', async () => {
        const first = await publish('first');
        const recordPath = join(dirname(first), RECORD);
        const { size, mtimeMs, ino, ...old } = JSON.parse(await readFile(recordPath, 'utf8'));
        expect([size, mtimeMs, ino]).toHaveLength(3);
        await writeFile(recordPath, JSON.stringify(old));

        const second = await publish('second');
        expect(second).not.toBe(first);
        expect(await readFile(first, 'utf8')).toBe('first');
      });

      it('throws naming the folder when no free name is left', async () => {
        const first = await publish('first');
        await deleteExports(root);
        await writeFile(first, 'mine');
        for (let n = 2; n < 2 + MODEL_NAME_ATTEMPTS; n++) {
          await writeFile(first.replace(/\.glb$/, `-${n}.glb`), 'mine');
        }
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, 'new');
        await expect(acceptExport(pending, root)).rejects.toThrow(dirname(first));
        expect(await readFile(first, 'utf8')).toBe('mine');
      });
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
          base: 'a.glb',
        };
        await expect(acceptExport(stray, root)).rejects.toThrow(notHere);
        const moved = { incoming: pending.incoming, model: join(other, 'a.glb'), base: 'a.glb' };
        await expect(acceptExport(moved, root)).rejects.toThrow(notHere);
      } finally {
        await rm(other, { recursive: true, force: true });
      }
    });

    describe('when the model is open in another program', () => {
      beforeEach(async () => {
        const real = await vi.importActual<typeof FsPromises>('node:fs/promises');
        vi.mocked(rename).mockReset().mockImplementation(real.rename);
        vi.mocked(link).mockReset().mockImplementation(real.link);
      });
      afterEach(async () => {
        const real = await vi.importActual<typeof FsPromises>('node:fs/promises');
        vi.mocked(rename).mockReset().mockImplementation(real.rename);
        vi.mocked(link).mockReset().mockImplementation(real.link);
      });

      const refused = (code: string): Error => Object.assign(new Error(`${code}: busy`), { code });

      it('tries again, and succeeds once the other program lets go', async () => {
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, 'new');
        // A free name is taken with a hard link, so that is what is refused.
        vi.mocked(link)
          .mockRejectedValueOnce(refused('EBUSY'))
          .mockRejectedValueOnce(refused('EACCES'));
        await acceptExport(pending, root);
        expect(vi.mocked(link)).toHaveBeenCalledTimes(3);
        expect(await readFile(pending.model, 'utf8')).toBe('new');
      });

      it("tries a refused rename again when it replaces MarkCopy's own model", async () => {
        const first = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(first.incoming, 'old');
        await acceptExport(first, root);
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, 'new');
        const real = await vi.importActual<typeof FsPromises>('node:fs/promises');
        let refusedOnce = false;
        vi.mocked(rename).mockImplementation(async (from, to) => {
          if (to === pending.model && !refusedOnce) {
            refusedOnce = true;
            throw refused('EBUSY');
          }
          return real.rename(from, to);
        });
        await acceptExport(pending, root);
        expect(refusedOnce).toBe(true);
        expect(await readFile(pending.model, 'utf8')).toBe('new');
      });

      it('never overwrites a file saved at the target while it waited to try again', async () => {
        const first = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(first.incoming, 'old');
        await acceptExport(first, root);
        await deleteExports(root);
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, 'new');
        // The first try is refused; while it waits, the reader saves a file at the target.
        vi.mocked(link).mockImplementationOnce(async () => {
          await writeFile(pending.model, 'saved meanwhile');
          throw refused('EBUSY');
        });
        const out = await acceptExport(pending, root);

        expect(out).toBe(pending.model.replace(/\.glb$/, '-2.glb'));
        expect(await readFile(pending.model, 'utf8')).toBe('saved meanwhile');
        expect(await readFile(out, 'utf8')).toBe('new');
        const record = JSON.parse(await readFile(join(dirname(out), RECORD), 'utf8'));
        expect(record.file).toBe(basename(out));
      });

      it('recomputes the target when a file appears just before the link', async () => {
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, 'new');
        vi.mocked(link).mockImplementationOnce(async () => {
          await writeFile(pending.model, 'raced');
          throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
        });
        const out = await acceptExport(pending, root);
        expect(out).toBe(pending.model.replace(/\.glb$/, '-2.glb'));
        expect(await readFile(pending.model, 'utf8')).toBe('raced');
      });

      it('falls back to a rename where hard links are not supported', async () => {
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, 'new');
        vi.mocked(link).mockRejectedValue(refused('ENOTSUP'));
        expect(await acceptExport(pending, root)).toBe(pending.model);
        expect(await readFile(pending.model, 'utf8')).toBe('new');
        await expect(stat(pending.incoming)).rejects.toThrow();
      });

      it('gives up after repeated refusals, with the earlier model as it was', async () => {
        const first = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(first.model, 'earlier');
        const pending = await prepareExport(SOURCE, SCOPE, root);
        await writeFile(pending.incoming, 'new');
        const recordBefore = await readFile(join(dirname(pending.model), RECORD), 'utf8');
        vi.mocked(link).mockRejectedValue(refused('EBUSY'));
        await expect(acceptExport(pending, root)).rejects.toThrow(
          'The exported model could not be put in place',
        );
        expect(await readFile(pending.model, 'utf8')).toBe('earlier');
        // The record is as it was, naming no file that does not exist.
        expect(await readFile(join(dirname(pending.model), RECORD), 'utf8')).toBe(recordBefore);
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
        vi.mocked(link).mockImplementationOnce(async () => {
          setTimeout(() => controller.abort(), 20);
          throw refused('EBUSY');
        });

        await expect(acceptExport(pending, root, controller.signal)).rejects.toBeInstanceOf(
          ExportCancelled,
        );
        expect(vi.mocked(link)).toHaveBeenCalledTimes(1);
        expect(await readFile(pending.model, 'utf8')).toBe('earlier');
      });

      it('does not retry an error that waiting will not cure', async () => {
        const pending = await prepareExport(SOURCE, SCOPE, root);
        vi.mocked(link).mockRejectedValue(refused('ENOENT'));
        await expect(acceptExport(pending, root)).rejects.toThrow('could not be put in place');
        expect(vi.mocked(link)).toHaveBeenCalledTimes(1);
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

      await discardExport(
        { incoming: outside, model: join(dirname(outside), 'a.glb'), base: 'a.glb' },
        root,
      );
      await discardExport({ incoming: picture, model: pending.model, base: pending.base }, root);
      await discardExport(
        { incoming: pending.model, model: pending.model, base: pending.base },
        root,
      );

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
          { incoming: lower(pending.incoming), model: lower(pending.model), base: pending.base },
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
      const elsewhere = join(sources, 'elsewhere', 'a.blend');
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
    expect(isIncomingExport('.incoming-cafe.glb')).toBe(false);
    expect(isIncomingExport('incoming-abc.glb')).toBe(false);
    expect(isIncomingExport('.incoming-abc.glb.png')).toBe(false);
  });
});

describe('deleteExports', () => {
  let root: string;
  let outside: string;
  let sourceCount = 0;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'markcopy-blenddelete-'));
    outside = await mkdtemp(join(tmpdir(), 'markcopy-blendoutside-'));
  });
  afterEach(async () => {
    const real = await vi.importActual<typeof FsPromises>('node:fs/promises');
    vi.mocked(rm).mockReset().mockImplementation(real.rm);
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  const newSource = (): string => join(sources, `proj${++sourceCount}`, 'a.blend');
  const scopeDir = (scope: string = SCOPE): string => join(root, scope);
  /** A real export, made the way the provider makes one, with `size` bytes of model. */
  async function exported(
    dir: string = root,
    scope: string = SCOPE,
    size = 4,
    source: string = newSource(),
  ): Promise<string> {
    const pending = await prepareExport(source, scope, dir);
    await writeFile(pending.incoming, Buffer.alloc(size, 1));
    return acceptExport(pending, dir);
  }

  /** Give a file the age of one a dead export left behind. */
  const age = async (file: string, ms: number): Promise<void> => {
    const then = new Date(Date.now() - ms);
    await utimes(file, then, then);
  };

  it('deletes the models and the old incoming files of every scope, and nothing else', async () => {
    const one = await exported(root, SCOPE, 10);
    const two = await exported(root, OTHER_SCOPE, 20);
    const halfOne = join(dirname(one), '.incoming-0123456789abcdef.glb');
    const halfTwo = join(dirname(two), '.incoming-fedcba9876543210.glb');
    await writeFile(halfOne, 'half');
    await writeFile(halfTwo, 'half');
    await age(halfOne, INCOMING_STALE_MS + 60_000);
    await age(halfTwo, INCOMING_STALE_MS + 60_000);

    expect(await deleteExports(root)).toEqual({
      deleted: 2,
      bytes: 30,
      kept: 0,
      changed: 0,
      unrecorded: 0,
    });
    // The records and the folders stay: the next export reuses them.
    expect(await readdir(dirname(one))).toEqual([RECORD]);
    expect(await readdir(dirname(two))).toEqual([RECORD]);
    expect((await readdir(root)).sort()).toEqual([SCOPE, OTHER_SCOPE].sort());
  });

  it('keeps an incoming file under an hour old, which may be an export in another window', async () => {
    const model = await exported();
    const live = join(dirname(model), '.incoming-0123456789abcdef.glb');
    const dead = join(dirname(model), '.incoming-fedcba9876543210.glb');
    await writeFile(live, 'half');
    await writeFile(dead, 'half');
    await age(live, INCOMING_STALE_MS - 60_000);
    await age(dead, INCOMING_STALE_MS + 60_000);

    await deleteExports(root);

    expect((await readdir(dirname(model))).sort()).toEqual([basename(live), RECORD]);
  });

  it('does not strand a model published after it found the folder without one', async () => {
    const source = newSource();
    const pending = await prepareExport(source, SCOPE, root);
    await writeFile(pending.incoming, 'glTF');

    // The command runs in the middle of the export: a record, and no model yet.
    expect(await deleteExports(root)).toEqual({
      deleted: 0,
      bytes: 0,
      kept: 0,
      changed: 0,
      unrecorded: 0,
    });
    await acceptExport(pending, root);

    expect(await exportSource(pending.model, root)).toBe(source);
    expect(await deleteExports(root)).toEqual({
      deleted: 1,
      bytes: 4,
      kept: 0,
      changed: 0,
      unrecorded: 0,
    });
    await expect(stat(pending.model)).rejects.toThrow();
  });

  it('leaves the record and the folders, so the next export reuses them', async () => {
    const source = newSource();
    const model = await exported(root, SCOPE, 4, source);
    await deleteExports(root);

    expect(await readdir(dirname(model))).toEqual([RECORD]);
    expect(await readdir(root)).toEqual([SCOPE]);
    expect(await exportSource(model, root)).toBe(source);
    const again = await prepareExport(source, SCOPE, root);
    expect(again.model).toBe(model);
  });

  it('leaves a picture saved beside a model readable at its path, and the folders it is in', async () => {
    const model = await exported();
    const picture = join(dirname(model), 'mine.png');
    await writeFile(picture, 'PNG');

    expect(await deleteExports(root)).toMatchObject({ deleted: 1, kept: 0, changed: 0 });
    expect(await readFile(picture, 'utf8')).toBe('PNG');
    expect((await readdir(dirname(model))).sort()).toEqual([RECORD, 'mine.png']);
    expect(await readdir(root)).toEqual([SCOPE]);
  });

  it('skips a model keep names, counts it, and leaves its record', async () => {
    const shown = await exported();
    const other = await exported();
    const result = await deleteExports(root, (file) => file === shown);

    expect(result).toEqual({ deleted: 1, bytes: 4, kept: 1, changed: 0, unrecorded: 0 });
    expect((await readdir(dirname(shown))).sort()).toEqual([RECORD, 'a.glb']);
    expect(await readdir(dirname(other))).toEqual([RECORD]);
    expect(await exportSource(shown, root)).toBeDefined();
  });

  // Windows will not delete a file another program has open.
  it('counts a model that will not delete (EBUSY) as kept, with its record', async () => {
    const busy = await exported();
    const free = await exported();
    const real = await vi.importActual<typeof FsPromises>('node:fs/promises');
    vi.mocked(rm).mockImplementation(async (path, options) => {
      if (String(path) === busy) {
        throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
      }
      return real.rm(path, options);
    });

    expect(await deleteExports(root)).toEqual({
      deleted: 1,
      bytes: 4,
      kept: 1,
      changed: 0,
      unrecorded: 0,
    });
    expect((await readdir(dirname(busy))).sort()).toEqual([RECORD, 'a.glb']);
    expect(await readdir(dirname(free))).toEqual([RECORD]);
  });

  it('keeps a folder where the model should be, and its record', async () => {
    const file = await exported();
    await rm(file);
    await mkdir(file);
    expect(await deleteExports(root)).toEqual({
      deleted: 0,
      bytes: 0,
      kept: 1,
      changed: 0,
      unrecorded: 0,
    });
    expect((await readdir(dirname(file))).sort()).toEqual([RECORD, 'a.glb']);
  });

  it('does nothing when there is no root', async () => {
    expect(await deleteExports(join(root, 'absent'))).toEqual({
      deleted: 0,
      bytes: 0,
      kept: 0,
      changed: 0,
      unrecorded: 0,
    });
  });

  it('does nothing at all when the root is a link to another folder', async () => {
    const target = join(outside, 'documents');
    await mkdir(target);
    const kept = await exported(target);
    await rm(root, { recursive: true, force: true });
    // A junction on Windows, which needs no privilege; a symlink elsewhere.
    await symlink(target, root, 'junction');

    expect(await deleteExports(root)).toEqual({
      deleted: 0,
      bytes: 0,
      kept: 0,
      changed: 0,
      unrecorded: 0,
    });
    expect((await stat(kept)).isFile()).toBe(true);
  });

  it('does not follow a link that sits where a scope folder would', async () => {
    const kept = await exported(outside);
    await symlink(dirname(dirname(kept)), scopeDir(), 'junction');

    expect(await deleteExports(root)).toEqual({
      deleted: 0,
      bytes: 0,
      kept: 0,
      changed: 0,
      unrecorded: 0,
    });
    expect((await stat(kept)).isFile()).toBe(true);
  });

  it('does not follow a link that sits where an export folder would', async () => {
    const kept = await exported(outside);
    await mkdir(scopeDir());
    await symlink(dirname(kept), join(scopeDir(), 'export-link01'), 'junction');

    expect(await deleteExports(root)).toEqual({
      deleted: 0,
      bytes: 0,
      kept: 0,
      changed: 0,
      unrecorded: 0,
    });
    expect((await stat(kept)).isFile()).toBe(true);
    expect(await readdir(scopeDir())).toEqual(['export-link01']);
  });

  it('leaves alone names that are not scopes, export folders or incoming files', async () => {
    const model = await exported();
    const notes = join(root, 'notes');
    await mkdir(notes);
    await writeFile(join(notes, 'a.glb'), 'glTF');
    await writeFile(join(root, 'export-file01'), 'a file');
    const stray = join(scopeDir(), 'misc');
    await mkdir(stray);
    await writeFile(join(stray, 'a.glb'), 'glTF');
    await writeFile(join(dirname(model), '.incoming-xyz.glb'), 'not ours');
    await writeFile(join(dirname(model), 'my-variant.glb'), 'glTF');

    expect(await deleteExports(root)).toMatchObject({ deleted: 1 });
    expect(await readdir(notes)).toEqual(['a.glb']);
    expect(await readFile(join(root, 'export-file01'), 'utf8')).toBe('a file');
    expect(await readdir(stray)).toEqual(['a.glb']);
    expect((await readdir(dirname(model))).sort()).toEqual([
      '.incoming-xyz.glb',
      RECORD,
      'my-variant.glb',
    ]);
  });

  it('does not act on a record that names a path or another kind of file', async () => {
    const victim = join(outside, 'precious.glb');
    await writeFile(victim, 'keep me');
    const records = [
      { file: join('..', '..', basename(outside), 'precious.glb') },
      { file: '..\\precious.glb' },
      { file: 'notes.txt' },
      { file: 42 },
      'not an object',
    ];
    await mkdir(scopeDir());
    const folders: string[] = [];
    for (const [i, record] of records.entries()) {
      const folder = join(scopeDir(), `export-bad${i}`);
      await mkdir(folder);
      await writeFile(join(folder, 'notes.txt'), 'notes');
      await writeFile(join(folder, RECORD), JSON.stringify(record));
      folders.push(folder);
    }

    expect(await deleteExports(root)).toEqual({
      deleted: 0,
      bytes: 0,
      kept: 0,
      changed: 0,
      unrecorded: 0,
    });
    expect((await stat(victim)).isFile()).toBe(true);
    for (const folder of folders) {
      expect((await readdir(folder)).sort()).toEqual([RECORD, 'notes.txt']);
    }
  });

  describe('the model MarkCopy published', () => {
    it('is the only file at the path the command deletes, on a second run too', async () => {
      const source = newSource();
      const model = await exported(root, SCOPE, 4, source);
      expect(await deleteExports(root)).toMatchObject({ deleted: 1 });

      // The reader makes an unrelated file at the same path.
      await writeFile(model, 'my own notes');
      expect(await deleteExports(root)).toEqual({
        deleted: 0,
        bytes: 0,
        kept: 0,
        changed: 1,
        unrecorded: 0,
      });
      expect(await readFile(model, 'utf8')).toBe('my own notes');
    });

    it('keeps a model whose record has no fingerprint', async () => {
      const model = await exported();
      const recordPath = join(dirname(model), RECORD);
      const { size, mtimeMs, ino, ...old } = JSON.parse(await readFile(recordPath, 'utf8'));
      expect([size, mtimeMs, ino].every((n) => typeof n === 'number')).toBe(true);
      await writeFile(recordPath, JSON.stringify(old));

      expect(await deleteExports(root)).toEqual({
        deleted: 0,
        bytes: 0,
        kept: 0,
        changed: 0,
        unrecorded: 1,
      });
      expect(await readFile(model)).toHaveLength(4);
    });

    it('keeps a model whose record fingerprint is malformed', async () => {
      const model = await exported();
      const recordPath = join(dirname(model), RECORD);
      const record = JSON.parse(await readFile(recordPath, 'utf8'));
      await writeFile(recordPath, JSON.stringify({ ...record, size: -1 }));

      expect(await deleteExports(root)).toMatchObject({
        deleted: 0,
        kept: 0,
        changed: 0,
        unrecorded: 1,
      });
      expect(await readFile(model)).toHaveLength(4);
    });

    it('is fingerprinted again by a re-export, and the new model deletes', async () => {
      const source = newSource();
      const model = await exported(root, SCOPE, 4, source);
      const before = JSON.parse(await readFile(join(dirname(model), RECORD), 'utf8'));
      const again = await prepareExport(source, SCOPE, root);
      // prepareExport leaves the fingerprint as it was.
      expect(JSON.parse(await readFile(join(dirname(model), RECORD), 'utf8'))).toEqual(before);
      await writeFile(again.incoming, Buffer.alloc(9, 2));
      await acceptExport(again, root);
      const after = JSON.parse(await readFile(join(dirname(model), RECORD), 'utf8'));
      expect(after.size).toBe(9);
      expect(after.source).toBe(source);
      expect(after.scope).toBe(SCOPE);
      expect(await readdir(dirname(model))).toEqual([RECORD, basename(model)].sort());

      expect(await deleteExports(root)).toEqual({
        deleted: 1,
        bytes: 9,
        kept: 0,
        changed: 0,
        unrecorded: 0,
      });
    });

    // Fail the Nth write of the record (a rename onto its name) and no other.
    const failRecordWrite = async (nth: number): Promise<void> => {
      const real = await vi.importActual<typeof FsPromises>('node:fs/promises');
      let writes = 0;
      vi.mocked(rename).mockImplementation(async (from, to) => {
        if (basename(String(to)) === RECORD && ++writes === nth) {
          throw Object.assign(new Error('ENOSPC: full'), { code: 'ENOSPC' });
        }
        return real.rename(from, to);
      });
    };
    const restoreRename = async (): Promise<void> => {
      const real = await vi.importActual<typeof FsPromises>('node:fs/promises');
      vi.mocked(rename).mockReset().mockImplementation(real.rename);
    };

    it('fails the export, publishing nothing, when the record cannot be written', async () => {
      const source = newSource();
      const first = await prepareExport(source, SCOPE, root);
      await writeFile(first.incoming, 'old');
      await acceptExport(first, root);
      await deleteExports(root);
      await writeFile(first.model, 'mine');
      const pending = await prepareExport(source, SCOPE, root);
      await writeFile(pending.incoming, 'new');
      const folder = dirname(pending.model);
      const recordBefore = await readFile(join(folder, RECORD), 'utf8');

      await failRecordWrite(1);
      try {
        await expect(acceptExport(pending, root)).rejects.toThrow('could not be recorded');
      } finally {
        await restoreRename();
      }
      expect(await readFile(join(folder, RECORD), 'utf8')).toBe(recordBefore);
      expect(await readFile(first.model, 'utf8')).toBe('mine');
      expect((await readdir(folder)).sort()).toEqual(
        [RECORD, basename(first.model), basename(pending.incoming)].sort(),
      );
    });

    it('keeps the -2 name in the record when only the fingerprint cannot be written', async () => {
      const source = newSource();
      const first = await prepareExport(source, SCOPE, root);
      await writeFile(first.incoming, 'old');
      await acceptExport(first, root);
      await deleteExports(root);
      await writeFile(first.model, 'mine');
      const pending = await prepareExport(source, SCOPE, root);
      await writeFile(pending.incoming, 'new');
      const folder = dirname(pending.model);

      await failRecordWrite(2);
      let out: string;
      try {
        out = await acceptExport(pending, root);
      } finally {
        await restoreRename();
      }
      expect(out).toBe(first.model.replace(/\.glb$/, '-2.glb'));
      expect(JSON.parse(await readFile(join(folder, RECORD), 'utf8'))).toEqual({
        file: basename(out),
        source,
        scope: SCOPE,
      });
      expect(await exportSource(out, root)).toBe(source);

      // The model cannot be proved MarkCopy's, so the command leaves it and says so.
      expect(await deleteExports(root)).toEqual({
        deleted: 0,
        bytes: 0,
        kept: 0,
        changed: 0,
        unrecorded: 1,
      });
      expect(await readFile(out, 'utf8')).toBe('new');

      // The next export does not overwrite it either: it goes to the next free name
      // beside it, the record follows, and that one is deleted by the command.
      const again = await prepareExport(source, SCOPE, root);
      await writeFile(again.incoming, 'again');
      const next = await acceptExport(again, root);
      expect(next).toBe(first.model.replace(/\.glb$/, '-3.glb'));
      expect(await readFile(out, 'utf8')).toBe('new');
      expect(await exportSource(next, root)).toBe(source);
      expect(await deleteExports(root)).toMatchObject({ deleted: 1, unrecorded: 0 });
    });

    it('names every file it publishes to in the record, so a later failure leaves the last one findable', async () => {
      const source = newSource();
      const first = await prepareExport(source, SCOPE, root);
      await writeFile(first.incoming, 'old');
      await acceptExport(first, root);
      await deleteExports(root);
      await writeFile(first.model, 'mine');
      const pending = await prepareExport(source, SCOPE, root);
      await writeFile(pending.incoming, 'new');
      const folder = dirname(pending.model);
      const second = first.model.replace(/\.glb$/, '-2.glb');
      const third = first.model.replace(/\.glb$/, '-3.glb');
      const named = async (): Promise<string> =>
        JSON.parse(await readFile(join(folder, RECORD), 'utf8')).file;
      const real = await vi.importActual<typeof FsPromises>('node:fs/promises');
      const seen: string[] = [];
      vi.mocked(link)
        .mockImplementationOnce(async () => {
          seen.push(await named());
          // The name just chosen is taken while the link is made.
          await writeFile(second, 'taken meanwhile');
          throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
        })
        .mockImplementationOnce(async (from, to) => {
          seen.push(await named());
          return real.link(from, to);
        });

      // Record writes: -2 (1), -3 (2), then the fingerprint (3), which fails.
      await failRecordWrite(3);
      let out: string;
      try {
        out = await acceptExport(pending, root);
      } finally {
        await restoreRename();
      }
      expect(out).toBe(third);
      expect(seen).toEqual([basename(second), basename(third)]);
      expect(await named()).toBe(basename(third));
      expect(await exportSource(third, root)).toBe(source);
    });

    it('restores the record as it was when every publish fails', async () => {
      const source = newSource();
      const first = await prepareExport(source, SCOPE, root);
      await writeFile(first.incoming, 'old');
      await acceptExport(first, root);
      await deleteExports(root);
      await writeFile(first.model, 'mine');
      const pending = await prepareExport(source, SCOPE, root);
      await writeFile(pending.incoming, 'new');
      const recordPath = join(dirname(pending.model), RECORD);
      const before = await readFile(recordPath, 'utf8');
      vi.mocked(link).mockRejectedValue(Object.assign(new Error('x'), { code: 'EBUSY' }));
      try {
        await expect(acceptExport(pending, root)).rejects.toThrow('could not be put in place');
      } finally {
        vi.mocked(link)
          .mockReset()
          .mockImplementation((await vi.importActual<typeof FsPromises>('node:fs/promises')).link);
      }
      expect(await readFile(recordPath, 'utf8')).toBe(before);
    });

    it('keeps a number that is part of the source name when a name is taken', async () => {
      const source = join(sources, 'pumps', 'pump-2025.blend');
      const first = await prepareExport(source, SCOPE, root);
      expect(basename(first.model)).toBe('pump-2025.glb');
      await writeFile(first.incoming, 'old');
      await acceptExport(first, root);
      await deleteExports(root);
      await writeFile(first.model, 'mine');
      const pending = await prepareExport(source, SCOPE, root);
      await writeFile(pending.incoming, 'new');
      const second = await acceptExport(pending, root);
      expect(basename(second)).toBe('pump-2025-2.glb');

      // The record now names the -2 file, which is taken with no fingerprint to prove it ours.
      const again = await prepareExport(source, SCOPE, root);
      expect(basename(again.model)).toBe('pump-2025-2.glb');
      await writeFile(again.incoming, 'again');
      await writeFile(second, 'reader replaced it');
      expect(basename(await acceptExport(again, root))).toBe('pump-2025-3.glb');
    });
  });

  describe('the export record read', () => {
    it('refuses a record larger than the limit, however large it looked before', async () => {
      const pending = await prepareExport(newSource(), SCOPE, root);
      await writeFile(pending.incoming, 'x');
      const recordPath = join(dirname(pending.model), RECORD);
      const text = await readFile(recordPath, 'utf8');
      // The record grows after it was made, past what is read.
      await writeFile(recordPath, text + ' '.repeat(20_000));
      expect(await exportSource(pending.model, root)).toBeUndefined();
      await expect(acceptExport(pending, root)).rejects.toThrow('could not be recorded');
      await expect(stat(pending.model)).rejects.toThrow();
    });

    it.skipIf(constants.O_NOFOLLOW === undefined)(
      'refuses a record that is a symlink',
      async () => {
        const pending = await prepareExport(newSource(), SCOPE, root);
        const recordPath = join(dirname(pending.model), RECORD);
        const real = join(dirname(pending.model), 'real-record.json');
        await rename(recordPath, real);
        await symlink(real, recordPath, 'file');
        expect(await exportSource(pending.model, root)).toBeUndefined();
      },
    );
  });
});
