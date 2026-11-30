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
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import {
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  lstat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, posix, resolve, win32 } from 'node:path';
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
 * Where exports live: one fixed folder per user, a folder for each window's
 * scope inside it, and each export in a folder of its own inside that.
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

// What `prepareExport` names a folder: its prefix and part of a hash of the
// .blend's path. Cleanup touches nothing in a scope folder that is not named like this.
const EXPORT_FOLDER = /^export-[A-Za-z0-9]+$/;

// What Blender writes to while it exports. `exportFileName` never gives a model
// a name that starts with a dot, so cleanup can tell a half-written export from
// the model and from anything the reader saved beside it.
const INCOMING = /^\.incoming-[a-f0-9]{16}\.glb$/;
/**
 * Whether `name` is a file an export is still being written to. The 3D preview
 * leaves these out of what it offers to compare a model with.
 */
export const isIncomingExport = (name: string): boolean => INCOMING.test(name);
/** After this long a half-written export belongs to nothing still running. Far past EXPORT_TIMEOUT_MS. */
const INCOMING_STALE_MS = 60 * 60 * 1000;

/**
 * Whether two paths name the same place.
 *
 * Not `===`. VS Code lowercases the drive letter of a `Uri.fsPath`, and the
 * temp folder comes from the OS spelled `C:`, so on Windows the same folder
 * arrives here in two spellings and a case-sensitive test called it a
 * different one.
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

/** One spelling for a path, so the same file compares equal however it arrived (see `samePath`). */
export const exportPathKey = (path: string): string =>
  process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);

/**
 * The spelling of a .blend's path that its export is filed under.
 *
 * Only the drive letter is folded, because that is the one part VS Code spells
 * both ways. The rest is kept as it came: Windows can hold `Layer.blend` and
 * `layer.blend` side by side in a folder marked case-sensitive, and folding
 * the whole path gave the two one export between them. The price is that one
 * file opened under two spellings has two exports, which costs a little disk.
 */
function sourceKey(source: string): string {
  const full = resolve(source);
  return process.platform === 'win32'
    ? full.replace(/^[A-Z]:/, (drive) => drive.toLowerCase())
    : full;
}

/** What a window's scope may be: the hex `newExportScope` makes. */
const SCOPE = /^[a-f0-9]{8,64}$/;

/** A scope for a window that has none yet. The caller keeps it for the window (see `exportFolderName`). */
export function newExportScope(): string {
  return randomBytes(12).toString('hex');
}

/**
 * The name of the folder the export of one .blend lives in, inside its window's
 * scope folder.
 *
 * One .blend has one export in a window, at one path, so the same tab shows the
 * next export and nothing is deleted to make room. The scope is a random name
 * the window keeps in its workspace state (VS Code gives it back after a reload
 * and to no other window). A window with a folder of its own shares nothing
 * with another, so two windows exporting the same .blend never rename onto one
 * path, and only the window that owns a scope deletes in it.
 */
export function exportFolderName(source: string, scope: string): string {
  const hash = createHash('sha256')
    .update(`${scope}\n${sourceKey(source)}`)
    .digest('hex');
  return `export-${hash.slice(0, 24)}`;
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

// The record `prepareExport` leaves in an export folder names the one model in
// it that MarkCopy made and the .blend it was made from. Its modification time
// is the export's lease: a window renews the lease of each export its tabs show
// (`tendExports` in src/blendEditor.ts), and its sweep deletes only exports whose
// lease has run out.
//
// Layout: `<root>/<scope>/export-<hash>/`. A scope folder belongs to one window.
// Only that window deletes individual exports in it, in the same extension host
// that makes them, so a per-folder lock (`withExportLock`) orders the sweep
// against `prepareExport` and `acceptExport`. Other windows touch a scope only
// when its heartbeat (`.markcopy-alive`, touched by its window) is a week old,
// and then by renaming it to a `.trash-*` folder first.
const RECORD_NAME = '.markcopy-export.json';
const RECORD_MAX_BYTES = 16 * 1024;
const ALIVE_NAME = '.markcopy-alive';
// What a scope folder is renamed to before an abandoned scope is emptied.
const TRASH = /^\.trash-[a-f0-9]{16}$/;

/** How long an export is kept after its lease was last renewed. */
const EXPORT_LEASE_MS = 24 * 60 * 60 * 1000;
/** How long a scope's heartbeat may go untouched before another window removes the scope. */
export const ABANDONED_SCOPE_MS = 7 * 24 * 60 * 60 * 1000;
/** How often a window renews the leases of the exports it shows, touches its heartbeat and sweeps. Far inside the lease. */
export const RENEW_EXPORT_MS = 60 * 60 * 1000;

interface ExportRecord {
  /** The model's file name, within the folder the record is in. */
  file: string;
  /** The .blend the model was exported from, when the record names one that can be believed. */
  source?: string;
  /** When the lease was last renewed: the record's own modification time. */
  renewedMs: number;
}

// One chain of work per export folder, held by whatever reads then changes it.
const folderLocks = new Map<string, Promise<void>>();

/** Run `task` once every earlier task on `folder` has finished. In this process only. */
async function withExportLock<T>(folder: string, task: () => Promise<T>): Promise<T> {
  const key = exportPathKey(folder);
  const run = (folderLocks.get(key) ?? Promise.resolve()).then(task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  folderLocks.set(key, tail);
  try {
    return await run;
  } finally {
    if (folderLocks.get(key) === tail) {
      folderLocks.delete(key);
    }
  }
}

/**
 * The record in `folder`, or undefined when there is none that can be trusted.
 *
 * Whatever it says is held to what `prepareExport` could have written: a bare
 * `.glb` file name, never a path, and a source and scope that are the very
 * ones the folder is named for.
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
    const { file, source, scope } = parsed as { file?: unknown; source?: unknown; scope?: unknown };
    if (
      typeof file !== 'string' ||
      file !== basename(file) ||
      file !== win32.basename(file) ||
      !/\.glb$/i.test(file)
    ) {
      return undefined;
    }
    const believed =
      typeof source === 'string' &&
      typeof scope === 'string' &&
      SCOPE.test(scope) &&
      isAbsolute(source) &&
      exportFolderName(source, scope) === basename(folder);
    return { file, ...(believed ? { source } : {}), renewedMs: info.mtimeMs };
  } catch {
    return undefined;
  }
}

/** The export folder `file` sits directly in (`<root>/<scope>/export-*`), or undefined. */
function exportFolderOf(file: string, root: string): string | undefined {
  const folder = dirname(file);
  const scope = dirname(folder);
  return samePath(dirname(scope), root) &&
    SCOPE.test(basename(scope)) &&
    EXPORT_FOLDER.test(basename(folder))
    ? folder
    : undefined;
}

/** An export under way: where Blender writes, and where the model is shown from once it is whole. */
export interface PendingExport {
  /** The file Blender is to write. */
  incoming: string;
  /** The model's fixed path, which `acceptExport` moves the finished file to. */
  model: string;
}

/** Touch the scope's heartbeat, making it when missing. Best effort. */
async function touchAlive(scopeDir: string, now: number): Promise<void> {
  const path = join(scopeDir, ALIVE_NAME);
  const when = new Date(now);
  try {
    try {
      await utimes(path, when, when);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      await writeFile(path, '', { flag: 'a', mode: 0o600 });
      await utimes(path, when, when);
    }
  } catch {
    /* a missed beat is made up at the next one */
  }
}

/**
 * Show that the window whose scope is `scope` is alive, so no other window
 * removes its exports. Called at startup and every RENEW_EXPORT_MS.
 */
export async function touchScope(
  scope: string,
  root: string = exportDir(),
  now: number = Date.now(),
): Promise<void> {
  if (!SCOPE.test(scope)) {
    return;
  }
  try {
    await ensureProxyDir(root);
    const scopeDir = join(root, scope);
    await ensureProxyDir(scopeDir);
    await touchAlive(scopeDir, now);
  } catch {
    /* the folder is not one to use; nothing to keep alive */
  }
}

/**
 * Make ready the folder for the export of `source` (the .blend's path) in the
 * window whose scope is `scope`, and say where Blender is to write.
 *
 * The folder is the same one every time for the same .blend and window (see
 * `exportFolderName`). The root, the scope folder and the export folder are
 * made with the checks the video proxy folder gets: not a symlink, not another
 * user's. Its record is written, or has its lease renewed when it is already
 * there, since an export under way is a use of the folder.
 *
 * Blender does not write to the model's own path. A model already there is
 * what a tab is showing, and it stays whole until `acceptExport` puts a
 * finished one in its place.
 */
export async function prepareExport(
  source: string,
  scope: string,
  root: string = exportDir(),
): Promise<PendingExport> {
  if (!SCOPE.test(scope)) {
    throw new Error('MarkCopy has no name for this window to keep its exports under.');
  }
  await ensureProxyDir(root);
  const scopeDir = join(root, scope);
  await ensureProxyDir(scopeDir);
  await touchAlive(scopeDir, Date.now());
  const folder = join(scopeDir, exportFolderName(source, scope));
  return withExportLock(folder, async () => {
    await ensureProxyDir(folder);
    const recordPath = join(folder, RECORD_NAME);
    let record = await readRecord(folder);
    if (record === undefined) {
      // None yet, or one that cannot be trusted, which is replaced.
      await removeQuietly(recordPath);
      const file = exportFileName(basename(source));
      const whole = JSON.stringify({ file, source, scope });
      // A path too long for a record that will be read back is left out of it;
      // all that is lost is where Save View as PNG first offers to save.
      const text = Buffer.byteLength(whole) <= RECORD_MAX_BYTES ? whole : JSON.stringify({ file });
      await writeFile(recordPath, text, { flag: 'wx', mode: 0o600 });
      record = { file, renewedMs: Date.now() };
    } else {
      const now = new Date();
      await utimes(recordPath, now, now);
    }
    return {
      incoming: join(folder, `.incoming-${randomBytes(8).toString('hex')}.glb`),
      model: join(folder, record.file),
    };
  });
}

/** Whether `pending` is what `prepareExport` could have returned for `root`. */
function isPending(pending: PendingExport, root: string): boolean {
  const folder = exportFolderOf(pending.incoming, root);
  return (
    folder !== undefined &&
    INCOMING.test(basename(pending.incoming)) &&
    samePath(dirname(pending.model), folder)
  );
}

const RENAME_RETRIES = 5;
const RENAME_RETRY_MS = 100;

/**
 * Put a finished export where it is shown from, in place of the one before it.
 *
 * A rename, so whatever reads the model gets the old file or the new one and
 * never part of each, and so a failure leaves the earlier model as it was.
 * Windows refuses a rename over a file something has open at that moment (a
 * viewer reading it, a virus scanner), so it is tried again a few times before
 * the export is given up. `signal` is asked before every try: an export
 * cancelled while it waits to try again rejects with `ExportCancelled` and
 * the earlier model stays. Held under the folder's lock, so a sweep never
 * deletes the model between the lease check and the rename.
 */
export async function acceptExport(
  pending: PendingExport,
  root: string = exportDir(),
  signal?: AbortSignal,
): Promise<void> {
  const folder = exportFolderOf(pending.incoming, root);
  if (folder === undefined || !isPending(pending, root)) {
    throw new Error('The exported model is not where MarkCopy keeps exports.');
  }
  await withExportLock(folder, async () => {
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) {
        throw new ExportCancelled();
      }
      try {
        await rename(pending.incoming, pending.model);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const busy = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
        if (!busy || attempt >= RENAME_RETRIES) {
          const why = error instanceof Error ? error.message : String(error);
          throw new Error(`The exported model could not be put in place: ${why}`, {
            cause: error,
          });
        }
        await new Promise((done) => setTimeout(done, RENAME_RETRY_MS));
      }
    }
  });
}

/**
 * Delete what an export that failed, was cancelled or was refused had written,
 * quietly.
 *
 * Only the file Blender was writing. The model of an earlier export is not
 * touched, since a tab may be showing it, and neither is the record: with no
 * model beside it, the sweep removes it and the folder once the lease runs out.
 */
export async function discardExport(
  pending: PendingExport,
  root: string = exportDir(),
): Promise<void> {
  if (isPending(pending, root)) {
    await removeModel(pending.incoming);
  }
}

/**
 * The .blend a model was exported from, or undefined for any other file.
 *
 * The viewer's Save View as PNG suggests a place beside the model it has open.
 * For an export that is the temporary folder, where a saved picture is the
 * last thing a reader expects to find later; it is offered beside the .blend.
 *
 * Read from the export's record on disk, so the answer is the same in a window
 * that has been reloaded since the export, and in one that never made it.
 */
export async function exportSource(
  file: string,
  root: string = exportDir(),
): Promise<string | undefined> {
  const folder = exportFolderOf(file, root);
  if (folder === undefined) {
    return undefined;
  }
  const record = await readRecord(folder);
  return record !== undefined && record.file.toLowerCase() === basename(file).toLowerCase()
    ? record.source
    : undefined;
}

/**
 * Whether `file` is inside a folder MarkCopy keeps exports in: the root's scope
 * folders and what is in them. A path comparison only; nothing is read.
 */
export function isExportFolder(folder: string, root: string = exportDir()): boolean {
  return exportFolderOf(join(folder, 'x'), root) !== undefined;
}

/**
 * Renew the lease of the export at `file`. True when `file` is an export
 * MarkCopy made.
 *
 * Called for every model a window's tabs show (`tendExports` in
 * src/blendEditor.ts), in whatever extension host that is: a tab restored after
 * a crash or a reload is shown by a host that did not make the export, and
 * renewing is how it lays claim to it. For any other file this is a comparison
 * of two paths and nothing is read.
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
  return withExportLock(folder, async () => {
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
  });
}

/**
 * Delete the plain file at `path`. True once it is gone, whether this removed it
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

/** Delete the half-written exports in `folder` that nothing can still be writing. */
async function removeStaleIncoming(folder: string, now: number): Promise<void> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return;
  }
  for (const name of names) {
    if (!INCOMING.test(name)) {
      continue;
    }
    const path = join(folder, name);
    try {
      const info = await lstat(path);
      if (info.isFile() && now - info.mtimeMs > INCOMING_STALE_MS) {
        await removeModel(path);
      }
    } catch {
      /* gone already */
    }
  }
}

/**
 * One export folder of the window's own scope, under its lock: the lease is
 * read here, right before anything is deleted. The model goes first and only if
 * that worked do the record and the folder; a model that will not go (Windows,
 * and a viewer reading it) leaves the record as it was, so a renewal or a later
 * sweep treats the export like any other.
 */
async function sweepExportFolder(
  folder: string,
  now: number,
  shown: (file: string) => boolean,
): Promise<void> {
  await removeStaleIncoming(folder, now);
  const record = await readRecord(folder);
  if (record === undefined) {
    // Made, and then nothing: the host died before it wrote the record.
    const info = await lstat(folder);
    if (now - info.mtimeMs > EXPORT_LEASE_MS) {
      await removeIfEmpty(folder);
    }
    return;
  }
  if (now - record.renewedMs <= EXPORT_LEASE_MS || shown(join(folder, record.file))) {
    return;
  }
  if (await removeModel(join(folder, record.file))) {
    await removeModel(join(folder, RECORD_NAME));
    await removeIfEmpty(folder);
  }
}

/**
 * Delete exports of this window's own scope that nothing has shown for a day.
 *
 * Nothing else deletes a model (a failed or cancelled export removes just the
 * file it was writing), and no other window deletes one from this scope. It
 * runs at every activation and every RENEW_EXPORT_MS after, so it is written to
 * be unable to delete anything but an abandoned export:
 *
 * - The root, the scope folder and each export folder have to be real
 *   directories of this user's own. A link is never followed.
 * - Only folders named the way `prepareExport` names them are looked at.
 * - An export whose lease was renewed within the day is left alone, and so is
 *   one `shown` says a tab in this window has open (in case renewing it failed).
 * - From an export past its lease, the one file its record names goes, then
 *   the record, then the folder if that empties it. A second model the reader
 *   saved beside the first is not named, and stays. Nothing is removed
 *   recursively, and a folder with no record has nothing deleted from it.
 * - A half-written export goes once it is an hour old, whatever the lease says.
 */
export async function sweepOwnExports(
  scope: string,
  root: string = exportDir(),
  now: number = Date.now(),
  shown: (file: string) => boolean = () => false,
): Promise<void> {
  if (!SCOPE.test(scope)) {
    return;
  }
  const scopeDir = join(root, scope);
  if (!(await isOwnDirectory(root)) || !(await isOwnDirectory(scopeDir))) {
    return; // no folder yet, which is the common case; or not one to touch
  }
  let entries: string[];
  try {
    entries = await readdir(scopeDir);
  } catch {
    return;
  }
  await Promise.all(
    entries.map(async (name) => {
      if (!EXPORT_FOLDER.test(name)) {
        return;
      }
      const full = join(scopeDir, name);
      try {
        if (await isOwnDirectory(full)) {
          await withExportLock(full, () => sweepExportFolder(full, now, shown));
        }
      } catch {
        /* gone already */
      }
    }),
  );
}

/**
 * Empty and remove a trash folder: only what MarkCopy creates, then each folder
 * if that empties it. Nothing in a trash folder is reachable by any window.
 */
async function emptyTrash(trash: string): Promise<void> {
  if (!(await isOwnDirectory(trash))) {
    return;
  }
  let names: string[];
  try {
    names = await readdir(trash);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(trash, name);
    if (name === ALIVE_NAME) {
      await removeModel(path);
    } else if (EXPORT_FOLDER.test(name) && (await isOwnDirectory(path))) {
      const record = await readRecord(path);
      if (record !== undefined && (await removeModel(join(path, record.file)))) {
        await removeModel(join(path, RECORD_NAME));
      }
      try {
        for (const inner of await readdir(path)) {
          if (INCOMING.test(inner)) {
            await removeModel(join(path, inner));
          }
        }
      } catch {
        /* gone already */
      }
      await removeIfEmpty(path);
    }
  }
  await removeIfEmpty(trash);
}

/**
 * Remove scopes whose window is gone, and finish earlier removals.
 *
 * A scope other than `ownScope` is taken only when its heartbeat (or, with none,
 * the scope folder's own date) is older than ABANDONED_SCOPE_MS. It is renamed
 * to `<root>/.trash-<hex>` in one step, which fails if something has it open
 * (the scope is then left for the next sweep), and emptied there. Leftover
 * `.trash-*` folders are retried every time. Names that are not scopes or trash
 * are left alone, and links are not followed.
 */
export async function sweepAbandonedScopes(
  ownScope: string | undefined,
  root: string = exportDir(),
  now: number = Date.now(),
): Promise<void> {
  if (!(await isOwnDirectory(root))) {
    return;
  }
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return;
  }
  for (const name of entries) {
    const full = join(root, name);
    try {
      if (TRASH.test(name)) {
        await emptyTrash(full);
      } else if (SCOPE.test(name) && name !== ownScope && (await isOwnDirectory(full))) {
        let beat: number;
        try {
          const alive = await lstat(join(full, ALIVE_NAME));
          beat = alive.isFile() ? alive.mtimeMs : (await lstat(full)).mtimeMs;
        } catch {
          beat = (await lstat(full)).mtimeMs;
        }
        if (now - beat <= ABANDONED_SCOPE_MS) {
          continue;
        }
        const trash = join(root, `.trash-${randomBytes(8).toString('hex')}`);
        await rename(full, trash);
        await emptyTrash(trash);
      }
    } catch {
      /* in use, or gone: left for the next sweep */
    }
  }
}
