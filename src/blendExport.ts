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
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  rmdir,
  stat,
  lstat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, posix, resolve, win32 } from 'node:path';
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
// Textures, animation, skins, morph targets, cameras and lights are left out
// because the 3D viewer discards them, and Draco compression is off because the
// viewer refuses it. The rest make the model what the file shows when it is
// opened: modifiers applied, only visible objects, only the scene the file was
// saved on, and at the frame it was saved on.
//
// The last two are not the exporter's defaults. Left alone it writes every
// scene in the file, and the viewer draws one while its size limit counts them
// all; and with animation off it still rewinds to frame zero first, so a scene
// saved on frame 30 came out posed as it is on frame 0.
const EXPORT_OPTIONS = [
  "export_format='GLB'",
  'export_apply=True',
  'use_visible=True',
  'use_active_scene=True',
  'export_current_frame=True',
  "export_image_format='NONE'",
  'export_animations=False',
  'export_skins=False',
  'export_morph=False',
  'export_cameras=False',
  'export_lights=False',
  'export_draco_mesh_compression_enable=False',
];

// What Blender runs after it has loaded the file. One line with no double
// quotes, so it needs no quoting on any platform when passed as one argument.
//
// Every option is checked against what this Blender's exporter accepts, so an
// older one drops what it cannot take instead of failing the whole export:
//
// - `r` is the exporter's own list of properties. An option it does not have
//   is dropped (`n in r`).
// - `e(n)` is the values an enum option lists. Having the option is not enough:
//   Blender 3.0 has `export_image_format` and takes only AUTO and JPEG for it,
//   so NONE made it reject the call, for a cube with no textures at all. A
//   value the list does not hold is dropped and the exporter's default stands.
//   An enum whose values are worked out when the dialog opens (`export_format`
//   is one) lists nothing here, and nothing is not a refusal.
export const EXPORT_EXPR = [
  'import bpy,sys',
  "o=sys.argv[sys.argv.index('--')+1]",
  'r=bpy.ops.export_scene.gltf.get_rna_type().properties',
  "e=lambda n:[i.identifier for i in r[n].enum_items] if r[n].type=='ENUM' else []",
  'a=lambda n,v:n in r and (not e(n) or v in e(n))',
  `k=dict(${EXPORT_OPTIONS.join(',')})`,
  'bpy.ops.export_scene.gltf(filepath=o,**{n:v for n,v in k.items() if a(n,v)})',
].join(';');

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

/**
 * Where exports live: one fixed folder per user, each export in a folder of its
 * own inside it.
 *
 * The system temp folder is the user's own on Windows and macOS. On Linux it is
 * `/tmp`, shared by every account, and a single fixed name there belongs to
 * whoever exported first: it is made with mode 0700, `ensureProxyDir` rightly
 * refuses it to everyone else, and since cleanup only ever removes what is
 * inside it, it stays refused. The account's numeric id keeps the name stable
 * from one session to the next and different from every other account's.
 */
export function exportDir(): string {
  const uid = process.getuid?.();
  return join(tmpdir(), uid === undefined ? 'markcopy-blend' : `markcopy-blend-${uid}`);
}

// What `prepareExport` names a folder: its prefix and the characters mkdtemp
// adds. Cleanup touches nothing in the root that is not named like this.
const EXPORT_FOLDER = /^export-[A-Za-z0-9]+$/;

/**
 * Whether two paths name the same place.
 *
 * Not `===`. VS Code lowercases the drive letter of a `Uri.fsPath`, and the
 * temp folder comes from the OS spelled `C:`, so on Windows the same folder
 * arrives here in two spellings and a case-sensitive test called it a
 * different one: the export was never deleted when its tab closed.
 */
export function samePath(a: string, b: string): boolean {
  const left = resolve(a);
  const right = resolve(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/**
 * Whether `root` is a real directory of this user's own: not a link to one, and
 * not someone else's. The same two questions `ensureProxyDir` asks before an
 * export is written, asked again before anything is deleted.
 */
async function isOwnDirectory(root: string): Promise<boolean> {
  try {
    // lstat: a symlink or a junction reads as a link here, not as the directory
    // it points at, which is the whole point of looking.
    const info = await lstat(root);
    const uid = process.getuid?.();
    return info.isDirectory() && (uid === undefined || info.uid === uid);
  } catch {
    return false;
  }
}

// Which .blend each export on disk was made from, by the export's path. The 3D
// viewer opens the GLB as a file like any other and knows nothing of the
// .blend; this is how it finds out where "beside the model" really is.
const exportSources = new Map<string, string>();
/** One spelling for a path, so the same file compares equal however it arrived (see `samePath`). */
export const exportPathKey = (glb: string): string =>
  process.platform === 'win32' ? resolve(glb).toLowerCase() : resolve(glb);
const sourceKey = exportPathKey;

/** Record the .blend an export was made from. Forgotten when the export is removed. */
export function noteExportSource(glb: string, source: string): void {
  exportSources.set(sourceKey(glb), source);
}

/**
 * The .blend a model was exported from, or undefined for any other file.
 *
 * The viewer's Save View as PNG suggests a place beside the model it has open.
 * For an export that is the temporary folder, where a saved picture is the
 * last thing a reader expects to find later; it is offered beside the .blend.
 */
export function exportSource(glb: string): string | undefined {
  return exportSources.get(sourceKey(glb));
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

// The record `prepareExport` leaves in an export folder names the one file in
// it that MarkCopy made, and its modification time is the export's lease.
//
// Cleanup used to work both out. "Made by MarkCopy" was any `.glb`, which took
// a model the reader had saved beside the export. "Abandoned" was first any
// folder a day old, which took a model out from under a tab left open overnight,
// and then any folder whose maker's process had gone, which took the model of a
// tab restored after the extension host restarted. A lease answers the question
// that matters, whether anything has shown the model lately: the 3D preview
// renews it when it opens an export and every RENEW_EXPORT_MS while it shows
// one, whichever host it runs in, and the sweep takes only exports whose lease
// has run out.
const RECORD_NAME = '.markcopy-export.json';
const RECORD_MAX_BYTES = 1024;

/** How long an export is kept after its lease was last renewed. */
const EXPORT_LEASE_MS = 24 * 60 * 60 * 1000;
/** How often the 3D preview renews the lease of an export it shows. Far inside the lease. */
export const RENEW_EXPORT_MS = 60 * 60 * 1000;

interface ExportRecord {
  /** The export's file name, within the folder the record is in. */
  file: string;
  /** When the lease was last renewed: the record's own modification time. */
  renewedMs: number;
}

/**
 * The record in `folder`, or undefined when there is none that can be trusted.
 *
 * Whatever it says is held to what `prepareExport` could have written: a bare
 * `.glb` file name, never a path.
 */
async function readRecord(folder: string): Promise<ExportRecord | undefined> {
  try {
    const path = join(folder, RECORD_NAME);
    const info = await lstat(path);
    if (!info.isFile() || info.size > RECORD_MAX_BYTES) {
      return undefined;
    }
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) {
      return undefined;
    }
    const { file } = parsed as { file?: unknown };
    if (
      typeof file !== 'string' ||
      file !== basename(file) ||
      file !== win32.basename(file) ||
      !/\.glb$/i.test(file)
    ) {
      return undefined;
    }
    return { file, renewedMs: info.mtimeMs };
  } catch {
    return undefined;
  }
}

/** The export folder `file` sits directly in, or undefined when it is not an export's file. */
function exportFolderOf(file: string, root: string): string | undefined {
  const folder = dirname(file);
  return samePath(dirname(folder), root) && EXPORT_FOLDER.test(basename(folder))
    ? folder
    : undefined;
}

/**
 * Make a folder for one export, and return the path its GLB is to be written to.
 *
 * Each export has a folder of its own so two files with the same name never
 * collide, and so the 3D viewer's list of neighbouring models finds nothing.
 * The folder under the temp directory is made with the checks the video proxy
 * folder gets: not a symlink, not another user's. The record naming what is
 * about to be written there goes in first, which also starts its lease.
 */
export async function prepareExport(
  sourceName: string,
  root: string = exportDir(),
): Promise<string> {
  await ensureProxyDir(root);
  const folder = await mkdtemp(join(root, 'export-'));
  const file = exportFileName(sourceName);
  await writeFile(join(folder, RECORD_NAME), JSON.stringify({ file }), { flag: 'wx', mode: 0o600 });
  return join(folder, file);
}

/**
 * Renew the lease of the export at `file`. True when `file` is an export
 * MarkCopy made, so the caller knows to keep renewing it while it is shown.
 *
 * Called by the 3D preview for any model it opens, in whatever extension host
 * it runs: a tab restored after a crash or a reload is shown by a host that did
 * not make the export, and renewing is how it lays claim to it.
 */
export async function renewExport(
  file: string,
  root: string = exportDir(),
  now: number = Date.now(),
): Promise<boolean> {
  const folder = exportFolderOf(file, root);
  if (folder === undefined) {
    return false;
  }
  const record = await readRecord(folder);
  if (record === undefined || record.file.toLowerCase() !== basename(file).toLowerCase()) {
    return false;
  }
  try {
    const when = new Date(now);
    await utimes(join(folder, RECORD_NAME), when, when);
    return true;
  } catch {
    return false;
  }
}

/**
 * Delete an export, and its folder if that leaves it empty, quietly.
 *
 * Refuses a path that is not an export folder's file, so a mistake elsewhere
 * cannot turn this into a way to delete something else.
 *
 * Only the export and its record are deleted, and the record only once the
 * export is gone: a model Windows would not let go of (a viewer still reading
 * it) keeps the record that lets a later sweep finish the job. The folder is
 * removed with `rmdir`, which fails on one that still holds something, and that
 * is the intent: anything else in there was put there by the reader (a picture
 * saved from the 3D view lands beside the model it was taken of), and it is
 * theirs to keep.
 */
export async function removeExport(file: string, root: string = exportDir()): Promise<void> {
  const folder = exportFolderOf(file, root);
  if (folder === undefined) {
    return;
  }
  exportSources.delete(sourceKey(file));
  if (await removeModel(file)) {
    await removeQuietly(join(folder, RECORD_NAME));
    await removeIfEmpty(folder);
  }
}

/**
 * Delete the model file at `path`. True once it is gone, whether this removed it
 * or it was never there; false when it is still there, or is not a plain file.
 */
async function removeModel(path: string): Promise<boolean> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
  // A file, and not a link or a folder that happens to carry the name.
  if (!info.isFile()) {
    return false;
  }
  try {
    await rm(path, { force: true, maxRetries: 5, retryDelay: 100 });
    return true;
  } catch {
    return false;
  }
}

async function removeIfEmpty(folder: string): Promise<void> {
  try {
    await rmdir(folder);
  } catch {
    /* not empty, so it holds something of the reader's; or already gone */
  }
}

/**
 * Delete exports nothing has shown for a day.
 *
 * Every export is removed when its tab closes and every failed or cancelled one
 * when it ends, so normally this finds nothing. It is for an extension host that
 * was killed, a machine that lost power, or a window closed with a model open.
 *
 * It runs at every activation, whether or not a Blender file was ever opened,
 * so it is written to be unable to delete anything but an abandoned export:
 *
 * - The root has to be a real directory of this user's own. `readdir` follows
 *   a symlink or a junction, and a root that is one would have had this walking
 *   and deleting from whatever it pointed at. A linked root ends the sweep.
 * - Only folders named the way `prepareExport` names them are looked at, and
 *   only real ones: a link in that place is left alone, not followed.
 * - An export whose lease was renewed within the day is left alone, and so is
 *   one `shown` says a tab in this window has open (the sweep runs before a
 *   restored tab's preview has had the chance to renew it).
 * - From an export past its lease, the one file its record names goes, then
 *   the record, and the folder only if that empties it. A second model the
 *   reader saved beside the first is not named, and stays. Nothing is removed
 *   recursively, and a folder with no record has nothing deleted from it.
 */
export async function sweepExportDir(
  dir: string = exportDir(),
  now: number = Date.now(),
  shown: (file: string) => boolean = () => false,
): Promise<void> {
  if (!(await isOwnDirectory(dir))) {
    return; // no folder yet, which is the common case; or not one to touch
  }
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  await Promise.all(
    entries.map(async (name) => {
      if (!EXPORT_FOLDER.test(name)) {
        return;
      }
      const full = join(dir, name);
      try {
        const info = await lstat(full);
        if (!info.isDirectory()) {
          return;
        }
        const record = await readRecord(full);
        if (record === undefined) {
          // Made, and then nothing: the host died before it wrote the record.
          if (now - info.mtimeMs > EXPORT_LEASE_MS) {
            await removeIfEmpty(full);
          }
          return;
        }
        const model = join(full, record.file);
        if (now - record.renewedMs <= EXPORT_LEASE_MS || shown(model)) {
          return;
        }
        if (await removeModel(model)) {
          await removeQuietly(join(full, RECORD_NAME));
          await removeIfEmpty(full);
        }
      } catch {
        /* raced with another window's own cleanup; it can have it */
      }
    }),
  );
}
