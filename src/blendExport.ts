// Turning a Blender file into something the 3D preview can open, by asking an
// installed Blender to export it.
//
// The Blender file page (src/blendEditor.ts) reads a .blend as bytes and never
// runs it. Showing the scene itself needs Blender's own loader, so the "View in
// 3D" button hands the file to a headless Blender, which writes a temporary
// binary glTF (.glb) that the existing 3D viewer (src/stlEditor.ts) opens like
// any other model. Nothing here is a converter of our own: Blender is the only
// thing that reads the scene.
//
// Blender is a program that parses the file with its own code and is not
// sandboxed, so this is only ever started by a click, only in a trusted
// workspace, and with the options below that keep the file's own scripts from
// running. See .github/SECURITY.md.
//
// Nothing here imports `vscode`, so it is all unit-testable.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { mkdtemp, readdir, rm, stat, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, posix, win32 } from 'node:path';
import { clip, printable } from './binary/text';
import {
  KILL_GRACE_MS,
  ensureProxyDir,
  isExecutable,
  removeQuietly,
  resolveOnPath,
  spawnFailureMessage,
} from './videoProxy';

/** How long an export may take altogether before Blender is stopped. */
export const EXPORT_TIMEOUT_MS = 300_000;

// How much of what Blender printed is kept for the failure message. Only the
// last line is ever shown, but a scene with a thousand warnings prints far more
// than that, and none of it is worth holding on to.
const OUTPUT_TAIL_BYTES = 16 * 1024;

// The longest piece of Blender's output put into a message.
const MESSAGE_CLIP = 300;

const NO_BLENDER_ADVICE =
  'Install Blender, or set markcopy.blend.blenderPath to the full path of blender.';

// ---------------------------------------------------------------------------
// Finding Blender
// ---------------------------------------------------------------------------

/** The numbers in `Blender 4.5`, for ordering install folders. Empty when there are none. */
function folderVersion(name: string): number[] {
  const match = /^Blender\s+(\d+(?:\.\d+)*)/i.exec(name);
  return match ? match[1].split('.').map(Number) : [];
}

/** Larger version first, compared number by number so that 10.0 comes before 9.2. */
function newestFirst(a: { version: number[] }, b: { version: number[] }): number {
  const length = Math.max(a.version.length, b.version.length);
  for (let i = 0; i < length; i++) {
    const diff = (b.version[i] ?? 0) - (a.version[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

function listDirSync(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * Blender executables to try, most preferred first.
 *
 * The bare name leads on every platform, resolved on PATH and never in the
 * workspace folder, because a package manager (winget, Homebrew, apt) puts it
 * there. The fixed paths below it cover a GUI-launched VS Code whose PATH lacks
 * what the user's shell has. The Windows installer puts each version in its own
 * `Blender <version>` folder, so those are listed (through `listDir`, which tests
 * replace) and the newest is tried first.
 *
 * Paths are joined with the separator of the target platform rather than the
 * host's, so the result depends only on the arguments.
 */
export function blenderCandidates(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  listDir: (dir: string) => string[] = listDirSync,
): string[] {
  if (platform === 'win32') {
    const found: { path: string; version: number[] }[] = [];
    for (const root of [env['ProgramFiles'], env['ProgramFiles(x86)']]) {
      if (!root) {
        continue;
      }
      const foundation = win32.join(root, 'Blender Foundation');
      for (const name of listDir(foundation)) {
        const version = folderVersion(name);
        if (version.length > 0) {
          found.push({ path: win32.join(foundation, name, 'blender.exe'), version });
        }
      }
    }
    found.sort(newestFirst);
    return Array.from(new Set(['blender.exe', ...found.map((f) => f.path)]));
  }
  if (platform === 'darwin') {
    const app = ['Applications', 'Blender.app', 'Contents', 'MacOS', 'Blender'];
    const out = ['blender', '/Applications/Blender.app/Contents/MacOS/Blender'];
    if (env['HOME']) {
      out.push(posix.join(env['HOME'], ...app));
    }
    return Array.from(new Set(out));
  }
  return ['blender', '/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender'];
}

/**
 * Locate a Blender able to export, or undefined if there is none.
 *
 * Same contract as `findFfmpeg`: `configured` (the `markcopy.blend.blenderPath`
 * setting) wins outright and is deliberately not probed, so a wrong value fails
 * at spawn with a message naming it instead of being swapped for some other
 * Blender the user did not choose. The search itself probes every candidate.
 */
export async function findBlender(
  configured: string | undefined,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  canRun: (path: string) => Promise<boolean> = isExecutable,
  listDir?: (dir: string) => string[],
): Promise<string | undefined> {
  const trimmed = configured?.trim();
  if (trimmed) {
    return trimmed;
  }
  for (const candidate of blenderCandidates(platform, env, listDir)) {
    const bare = !candidate.includes('/') && !candidate.includes('\\');
    const found = bare
      ? await resolveOnPath(candidate, platform, env, canRun)
      : (await canRun(candidate))
        ? candidate
        : undefined;
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// The export
// ---------------------------------------------------------------------------

// What Blender runs after it has loaded the file. One line with no double
// quotes, so it needs no quoting on any platform when passed as one argument.
//
// The options are filtered against what this Blender's exporter knows, so an
// older exporter drops the ones it lacks instead of failing on them. Textures,
// animation, skins, morph targets, cameras and lights are left out because the
// 3D viewer discards them, and Draco compression is off because the viewer
// refuses it. Modifiers are applied and only visible objects are exported, so
// the model is what the file shows when it is opened.
export const EXPORT_EXPR =
  "import bpy,sys;o=sys.argv[sys.argv.index('--')+1];p=bpy.ops.export_scene.gltf.get_rna_type().properties.keys();k=dict(export_format='GLB',export_apply=True,use_visible=True,export_image_format='NONE',export_animations=False,export_skins=False,export_morph=False,export_cameras=False,export_lights=False,export_draco_mesh_compression_enable=False);bpy.ops.export_scene.gltf(filepath=o,**{n:v for n,v in k.items() if n in p})";

/**
 * The Blender command line that exports `input` to `output`.
 *
 * `--factory-startup` ignores the user's add-ons and preferences, so the export
 * does not depend on them. `--disable-autoexec` keeps the file's own scripts and
 * drivers from running. `--python-exit-code 1` makes an export that raised an
 * error exit non-zero. Everything after `--` is ignored by Blender and read by
 * the expression, which is how the output path reaches it without being pasted
 * into code.
 */
export function exportArgs(input: string, output: string): string[] {
  return [
    '--background',
    '--factory-startup',
    '--disable-autoexec',
    '--python-exit-code',
    '1',
    input,
    '--python-expr',
    EXPORT_EXPR,
    '--',
    output,
  ];
}

export class ExportCancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'ExportCancelled';
  }
}

/**
 * The line of Blender's output that says what went wrong, cleaned and cut for a
 * message, or '' when no line does.
 *
 * The last line is no use: Blender always ends with its version and "Blender
 * quit", and a failed script ends with "Error: script failed" followed by the
 * whole expression. What says something is, in this order, a report Blender
 * logged as an error (`00:01.015  reports | ERROR File format is not
 * supported...`), the exception a Python traceback ends in (`RuntimeError:
 * ...`), or another line that starts with "Error:".
 */
export function blenderError(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let report = '';
  let exception = '';
  let error = '';
  for (const line of lines) {
    const logged = line.indexOf('| ERROR ');
    if (logged >= 0) {
      report = line.slice(logged + '| ERROR '.length);
    } else if (/^[A-Za-z_.]+(?:Error|Exception): /.test(line)) {
      exception = line;
    } else if (line.startsWith('Error: ') && !line.startsWith('Error: script failed')) {
      error = line.slice('Error: '.length);
    }
  }
  return clip(printable(report || exception || error), MESSAGE_CLIP);
}

/**
 * Export `input` to the GLB `output` with Blender.
 *
 * Resolves when Blender has written a non-empty file. Rejects with a message
 * written to be shown as it is, or with `ExportCancelled` when `signal` aborts
 * (which the caller is expected to swallow).
 *
 * The limit is on the whole run, not on progress: Blender prints little while
 * it exports, so a timer that wants regular output would stop a healthy export
 * of a large scene.
 */
export async function exportGlb(opts: {
  blender: string;
  input: string;
  output: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<void> {
  const { blender, input, output, signal, timeoutMs = EXPORT_TIMEOUT_MS } = opts;
  if (signal?.aborted) {
    throw new ExportCancelled();
  }
  const { code, stdout, stderr } = await runBlender(
    blender,
    exportArgs(input, output),
    signal,
    timeoutMs,
  );
  if (code !== 0) {
    if (code === null) {
      throw new Error('Blender was stopped before it finished exporting.');
    }
    // Blender reports a file it cannot load on stdout and a script's traceback
    // on both, so stdout is looked at first.
    const said = blenderError(stdout) || blenderError(stderr);
    throw new Error(
      said ? `Blender could not export this file: ${said}` : `Blender exited with code ${code}.`,
    );
  }
  let size = 0;
  try {
    size = (await stat(output)).size;
  } catch {
    // Reported below with the empty case.
  }
  if (size === 0) {
    throw new Error(
      'Blender finished without writing a model. The file may hold nothing visible to export.',
    );
  }
}

interface BlenderRun {
  /** Null when a signal ended the process. */
  code: number | null;
  /** Only the last `OUTPUT_TAIL_BYTES` of what it printed. */
  stdout: string;
  stderr: string;
}

/**
 * Spawn Blender with an argument vector, and collect the tail of its output.
 *
 * `spawn` without a shell, so a path with a space, a quote or a `&` in it is
 * data and never something a shell could reinterpret. The run is settled on the
 * child's own `close` after a kill, so the caller deletes a half-written output
 * only once Blender has let go of it, which Windows insists on.
 */
function runBlender(
  command: string,
  args: string[],
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<BlenderRun> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { windowsHide: true });
    } catch (err) {
      reject(new Error(spawnFailureMessage(command, err, false, NO_BLENDER_ADVICE)));
      return;
    }

    let stdout = '';
    let stderr = '';
    let started = false;
    let settled = false;
    let cancelled = false;
    let timedOut = false;
    let exitTimer: NodeJS.Timeout | undefined;

    const finish = (fn: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(limitTimer);
      clearTimeout(exitTimer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };

    const rejectKilled = (): void => {
      finish(() =>
        reject(
          cancelled
            ? new ExportCancelled()
            : new Error('Blender did not finish exporting within 5 minutes and was stopped.'),
        ),
      );
    };

    const kill = (): void => {
      child.kill();
      // A process that ignores the polite signal still holds the output open.
      setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS).unref?.();
      // And stop waiting eventually regardless, so a process that will not die
      // cannot leave the caller waiting for ever.
      exitTimer = setTimeout(rejectKilled, KILL_GRACE_MS * 2);
      exitTimer.unref?.();
    };

    function onAbort(): void {
      cancelled = true;
      kill();
    }

    const keepTail = (previous: string, chunk: string): string =>
      (previous + chunk).slice(-OUTPUT_TAIL_BYTES);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout = keepTail(stdout, chunk);
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr = keepTail(stderr, chunk);
    });

    child.on('spawn', () => {
      started = true;
    });
    child.on('error', (err) => {
      finish(() =>
        reject(new Error(spawnFailureMessage(command, err, started, NO_BLENDER_ADVICE))),
      );
    });
    child.on('close', (code) => {
      if (cancelled || timedOut) {
        rejectKilled();
        return;
      }
      finish(() => resolve({ code, stdout, stderr }));
    });

    if (signal?.aborted) {
      onAbort();
    } else {
      signal?.addEventListener('abort', onAbort, { once: true });
    }
    const limitTimer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
  });
}

// ---------------------------------------------------------------------------
// Temp files
// ---------------------------------------------------------------------------

/** Where exports live: one fixed folder, each export in a folder of its own inside it. */
export function exportDir(): string {
  return join(tmpdir(), 'markcopy-blend');
}

// Names Windows will not create a file under, whatever the extension.
const RESERVED_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;

/**
 * The name the model is given: `gush.blend` becomes `gush.glb`.
 *
 * It is the tab's title in the 3D preview, so it is the .blend's own name where
 * it can be, with what a file name cannot hold replaced.
 */
export function exportFileName(sourceName: string): string {
  const stem = basename(sourceName, extname(sourceName))
    .replace(/[^\p{L}\p{N}._ -]+/gu, '-')
    // A leading or trailing dot or space is not a name Windows will accept.
    .replace(/^[-. ]+|[-. ]+$/g, '')
    .slice(0, 80)
    .replace(/[-. ]+$/, '');
  return `${stem === '' || RESERVED_NAME.test(stem) ? 'model' : stem}.glb`;
}

/**
 * Make a folder for one export, and return the path its GLB is to be written to.
 *
 * Each export has a folder of its own so two files with the same name never
 * collide, and so the 3D viewer's list of neighbouring models finds nothing.
 * The folder under the temp directory is made with the checks the video proxy
 * folder gets: not a symlink, not another user's.
 */
export async function prepareExport(
  sourceName: string,
  root: string = exportDir(),
): Promise<string> {
  await ensureProxyDir(root);
  const folder = await mkdtemp(join(root, 'export-'));
  return join(folder, exportFileName(sourceName));
}

/**
 * Delete an export and its folder, quietly.
 *
 * Refuses a path that is not an export folder's file, so a mistake elsewhere
 * cannot turn this into a way to delete something else.
 */
export async function removeExport(file: string, root: string = exportDir()): Promise<void> {
  const folder = dirname(file);
  if (dirname(folder) !== root) {
    return;
  }
  await removeQuietly(file);
  try {
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* a stranded empty folder is not worth failing a close over */
  }
}

// How old an export folder has to be before a sweep will take it. Long enough
// that a model left open overnight keeps its file, short enough that a crashed
// window's leftovers do not live on the disk for ever.
const STALE_EXPORT_MS = 24 * 60 * 60 * 1000;

/**
 * Delete exports left behind by a window that never got the chance to clean up.
 *
 * Every export is removed when its tab closes and every failed or cancelled one
 * when it ends, so normally this finds nothing. It is for an extension host that
 * was killed or a machine that lost power.
 */
export async function sweepExportDir(
  dir: string = exportDir(),
  now: number = Date.now(),
): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return; // no folder yet, which is the common case
  }
  await Promise.all(
    entries.map(async (name) => {
      const full = join(dir, name);
      try {
        // lstat: a symlink is never followed into, only removed if it is old.
        const info = await lstat(full);
        if (now - info.mtimeMs > STALE_EXPORT_MS) {
          await rm(full, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
      } catch {
        /* raced with another window's own cleanup; it can have it */
      }
    }),
  );
}
