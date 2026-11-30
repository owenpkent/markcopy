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
import { constants, readdirSync } from 'node:fs';
import { link, open, readdir, rename, rm, stat, lstat, writeFile } from 'node:fs/promises';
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
 * refuses it to everyone else. The account's numeric id keeps the name stable
 * from one session to the next and different from every other account's.
 */
export function exportDir(): string {
  const uid = process.getuid?.();
  return join(tmpdir(), uid === undefined ? 'markcopy-blend' : `markcopy-blend-${uid}`);
}

// What `prepareExport` names a folder: its prefix and part of a hash of the
// .blend's path. `deleteExports` touches nothing in a scope folder that is not named like this.
const EXPORT_FOLDER = /^export-[A-Za-z0-9]+$/;

// What Blender writes to while it exports. `exportFileName` never gives a model
// a name that starts with a dot, so `deleteExports` can tell a half-written export from
// the model and from anything the reader saved beside it.
const INCOMING = /^\.incoming-[a-f0-9]{16}\.glb$/;
/**
 * Whether `name` is a file an export is still being written to. The 3D preview
 * leaves these out of what it offers to compare a model with.
 */
export const isIncomingExport = (name: string): boolean => INCOMING.test(name);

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
 * next export replaces it in place. Nothing is ever deleted to make room. The scope is a random name
 * the window keeps in its workspace state (VS Code gives it back after a reload
 * and to no other window). A window with a folder of its own shares nothing
 * with another, so two windows exporting the same .blend never rename onto one
 * path.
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
// it that MarkCopy made and the .blend it was made from. It is how the 3D
// preview finds the .blend a model came from (`exportSource`) and how
// `deleteExports` knows which file is MarkCopy's and which the reader's. It
// says nothing about when the export may go: nothing deletes one on its own.
//
// Layout: `<root>/<scope>/export-<hash>/`. A scope folder belongs to one window,
// so two windows never write to one path.
const RECORD_NAME = '.markcopy-export.json';
const RECORD_MAX_BYTES = 16 * 1024;

interface ExportRecord {
  /** The model's file name, within the folder the record is in. */
  file: string;
  /** The .blend the model was exported from, when the record names one that can be believed. */
  source?: string;
  /**
   * What `acceptExport` found when it put the model in place: its size, mtime
   * and inode. `deleteExports` removes the model only while the file at the path
   * still matches, so a file the reader made there since is never taken for it.
   */
  print?: ModelPrint;
}

/** The identity of one instance of a model file (see `ExportRecord.print`). */
interface ModelPrint {
  size: number;
  mtimeMs: number;
  ino: number;
}

const printOf = (info: { size: number; mtimeMs: number; ino: number }): ModelPrint => ({
  size: info.size,
  mtimeMs: info.mtimeMs,
  ino: info.ino,
});

const samePrint = (a: ModelPrint, b: ModelPrint): boolean =>
  a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino;

/** The fingerprint fields of a parsed record, or undefined unless all three are sound. */
function parsePrint(value: { size?: unknown; mtimeMs?: unknown; ino?: unknown }) {
  const { size, mtimeMs, ino } = value;
  const sound = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  return sound(size) && sound(mtimeMs) && sound(ino) ? { size, mtimeMs, ino } : undefined;
}

/**
 * The text of the regular file at `path`, read through one handle so the file
 * checked is the file read. A symlink is refused where O_NOFOLLOW exists, and
 * more than `max` bytes is refused however large the file was when last seen.
 */
async function readBoundedFile(path: string, max: number): Promise<string> {
  // The mode is ignored without O_CREAT (nothing is created here); it states
  // that any file this call could ever make would be owner-only.
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > max) {
      throw new Error('The file is not one MarkCopy can use.');
    }
    const buffer = Buffer.alloc(max + 1);
    let length = 0;
    while (length <= max) {
      const { bytesRead } = await handle.read(buffer, length, max + 1 - length, null);
      if (bytesRead === 0) {
        break;
      }
      length += bytesRead;
    }
    if (length > max) {
      throw new Error('The file is larger than MarkCopy will read.');
    }
    return buffer.toString('utf8', 0, length);
  } finally {
    await handle.close();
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
    const parsed: unknown = JSON.parse(await readBoundedFile(path, RECORD_MAX_BYTES));
    if (typeof parsed !== 'object' || parsed === null) {
      return undefined;
    }
    const { file, source, scope } = parsed as { file?: unknown; source?: unknown; scope?: unknown };
    const print = parsePrint(parsed as object);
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
    return { file, ...(believed ? { source } : {}), ...(print ? { print } : {}) };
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
  /** The source's own export file name (`pump.glb`), which fallback names `pump-2.glb` are made from. */
  base: string;
}

/**
 * Make ready the folder for the export of `source` (the .blend's path) in the
 * window whose scope is `scope`, and say where Blender is to write.
 *
 * The folder is the same one every time for the same .blend and window (see
 * `exportFolderName`). The root, the scope folder and the export folder are
 * made with the checks the video proxy folder gets: not a symlink, not another
 * user's. Its record is written when it is missing or cannot be trusted, and
 * left alone otherwise.
 *
 * Blender does not write to the model's own path. A model already there is
 * what a tab is showing, and it stays whole until `acceptExport` puts a
 * finished one in its place.
 */
export async function prepareExport(
  source: string,
  scope: string,
  root: string,
): Promise<PendingExport> {
  if (!SCOPE.test(scope)) {
    throw new Error('MarkCopy has no name for this window to keep its exports under.');
  }
  await ensureProxyDir(root);
  const scopeDir = join(root, scope);
  await ensureProxyDir(scopeDir);
  const folder = join(scopeDir, exportFolderName(source, scope));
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
    record = { file };
  }
  return {
    incoming: join(folder, `.incoming-${randomBytes(8).toString('hex')}.glb`),
    model: join(folder, record.file),
    base: exportFileName(basename(source)),
  };
}

/** Whether `pending` is what `prepareExport` could have returned for `root`. */
function isPending(pending: PendingExport, root: string): boolean {
  const folder = exportFolderOf(pending.incoming, root);
  return (
    folder !== undefined &&
    INCOMING.test(basename(pending.incoming)) &&
    samePath(dirname(pending.model), folder) &&
    typeof pending.base === 'string' &&
    pending.base === basename(pending.base) &&
    pending.base === win32.basename(pending.base) &&
    /\.glb$/i.test(pending.base)
  );
}

const RENAME_RETRIES = 5;
const RENAME_RETRY_MS = 100;
/** How many `<stem>-N.glb` names `acceptExport` tries when a file of the reader's is at the model's path. */
export const MODEL_NAME_ATTEMPTS = 100;

/** Whether nothing is at `path` (an ENOENT from lstat). Any other failure counts as taken. */
async function isFree(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** Where `acceptExport` publishes, and whether a file of MarkCopy's own is there to be overwritten. */
interface PublishTarget {
  path: string;
  /** True only when the file there is the instance MarkCopy published: the one place a publish may overwrite. */
  replace: boolean;
}

/**
 * The path `acceptExport` publishes to: the model's own path while nothing is
 * there or the file there is the instance MarkCopy published (the record's
 * fingerprint matches); otherwise the first free `<stem>-N.glb` beside it, so
 * a file the reader put at a former export path is never overwritten.
 */
async function publishTarget(folder: string, model: string, base: string): Promise<PublishTarget> {
  let info;
  try {
    info = await lstat(model);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { path: model, replace: false };
    }
    throw error;
  }
  const record = await readRecord(folder);
  if (
    info.isFile() &&
    record !== undefined &&
    record.file.toLowerCase() === basename(model).toLowerCase() &&
    record.print !== undefined &&
    samePrint(record.print, printOf(info))
  ) {
    return { path: model, replace: true };
  }
  // From the source's own export name, so a model at `gush-2.glb` is followed
  // by `gush-3.glb`, and `pump-2025.glb` by `pump-2025-2.glb`.
  const stem = base.replace(/\.glb$/i, '');
  for (let n = 2; n < 2 + MODEL_NAME_ATTEMPTS; n++) {
    const candidate = join(folder, `${stem}-${n}.glb`);
    if (await isFree(candidate)) {
      return { path: candidate, replace: false };
    }
  }
  throw new Error(
    `A file of yours is in the way of the exported model, and no free name was found beside it. Move or rename it in ${folder}.`,
  );
}

/**
 * Put a finished export where it is shown from, in place of the one before it,
 * and return the path it was put at.
 *
 * A rename, so whatever reads the model gets the old file or the new one and
 * never part of each, and so a failure leaves the earlier model as it was.
 * Windows refuses a rename over a file something has open at that moment (a
 * viewer reading it, a virus scanner), so it is tried again a few times before
 * the export is given up. `signal` is asked before every try: an export
 * cancelled while it waits to try again rejects with `ExportCancelled` and
 * the earlier model stays.
 *
 * Only MarkCopy's own earlier model is replaced. If a file that is not the
 * instance MarkCopy published is at the model's path (the reader saved one
 * there after a cleanup), the export goes to the first free `<stem>-N.glb`
 * beside it and the record is changed to name that file.
 *
 * The target is worked out again before every try, so a file another program
 * saves while a try waits is never overwritten. A free name is taken with a
 * hard link (which fails with EEXIST if something appeared there), then the
 * incoming file is unlinked. Only where the file system has no hard links
 * (EPERM, ENOTSUP, EOPNOTSUPP, ENOSYS, EXDEV) does it fall back to a rename,
 * after checking the name is still free; that leaves a very short window.
 * Replacing MarkCopy's own model is a rename, which has to overwrite.
 *
 * A new name is pointed at in the record (without a fingerprint) before the
 * model is put there, and given the fingerprint after. So a record never
 * loses the file it names: if it cannot be written the export fails and
 * nothing is published; if the publish fails the record is put back as it was;
 * if only the fingerprint cannot be written the export still succeeds, the
 * record names the model and `exportSource` works, but `deleteExports` leaves
 * the model alone.
 */
export async function acceptExport(
  pending: PendingExport,
  root: string,
  signal?: AbortSignal,
): Promise<string> {
  const folder = exportFolderOf(pending.incoming, root);
  if (folder === undefined || !isPending(pending, root)) {
    throw new Error('The exported model is not where MarkCopy keeps exports.');
  }
  // The record as this export found it, for putting back if it fails.
  let original: string | undefined;
  // The file name the record names now, so every publish to a new name points it there.
  let named: string | undefined;
  try {
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) {
        throw new ExportCancelled();
      }
      let target: string | undefined;
      let recording = false;
      try {
        const chosen = await publishTarget(folder, pending.model, pending.base);
        target = chosen.path;
        // Replacing its own model, the record already names the file, and its
        // fingerprint is what proves the file is ours on a retry: leave it.
        recording = !chosen.replace;
        try {
          if (!chosen.replace) {
            if (named !== basename(target)) {
              const before = await pointRecord(folder, target);
              original ??= before;
              named = basename(target);
            }
          }
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error);
          // No code on it, so it is not retried as a busy file.
          throw new Error(`The exported model could not be recorded: ${why}`, { cause: error });
        }
        recording = false;
        if (chosen.replace) {
          await rename(pending.incoming, target);
        } else {
          await publishFree(pending.incoming, target);
        }
        // Quietly: without it the model is only one `deleteExports` leaves alone.
        await pointRecord(folder, target, true).catch(() => undefined);
        return target;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // A name that was taken while this try ran needs a new target, not a wait.
        const raced = code === 'EEXIST';
        const busy = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
        if (!(busy || raced) || attempt >= RENAME_RETRIES) {
          if (target === undefined || recording) {
            throw error;
          }
          const why = error instanceof Error ? error.message : String(error);
          throw new Error(`The exported model could not be put in place: ${why}`, {
            cause: error,
          });
        }
        if (!raced) {
          await new Promise((done) => setTimeout(done, RENAME_RETRY_MS));
        }
      }
    }
  } catch (error) {
    if (original !== undefined) {
      await writeRecordText(folder, original).catch(() => undefined);
    }
    throw error;
  }
}

/**
 * Move `incoming` to `target` only if nothing is there. Throws EEXIST when
 * something is, and the other errors a link can give.
 */
async function publishFree(incoming: string, target: string): Promise<void> {
  try {
    await link(incoming, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(code ?? '')) {
      throw error;
    }
    // No hard links here: a rename is all there is, once the name is seen free.
    if (!(await isFree(target))) {
      throw Object.assign(new Error(`EEXIST: ${target} appeared`), { code: 'EEXIST' });
    }
    await rename(incoming, target);
    return;
  }
  await removeQuietly(incoming);
}

/** Write the record's text to a temporary name and rename it over the record, so a reader sees the old record or the new one. */
async function writeRecordText(folder: string, text: string): Promise<void> {
  const temp = join(folder, `.record-${randomBytes(8).toString('hex')}.tmp`);
  try {
    await writeFile(temp, text, { flag: 'wx', mode: 0o600 });
    await rename(temp, join(folder, RECORD_NAME));
  } catch (error) {
    await removeQuietly(temp);
    throw error;
  }
}

/**
 * Make the folder's record name `model`, with its fingerprint when
 * `fingerprint` is set and without one otherwise (a fingerprint of another
 * file is never left beside the name). Returns the record's text as it was.
 * Throws when the record cannot be read or written.
 */
async function pointRecord(
  folder: string,
  model: string,
  fingerprint = false,
): Promise<string | undefined> {
  const recordPath = join(folder, RECORD_NAME);
  const text = await readBoundedFile(recordPath, RECORD_MAX_BYTES).catch((error: unknown) => {
    throw new Error('The export record is not a file MarkCopy can use.', { cause: error });
  });
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('The export record is not readable.');
  }
  // The old fingerprint belongs to the old file: dropped, and set again only when asked.
  const rest: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
  delete rest.size;
  delete rest.mtimeMs;
  delete rest.ino;
  const info = fingerprint ? await lstat(model) : undefined;
  if (info !== undefined && !info.isFile()) {
    throw new Error('The exported model is not a file.');
  }
  const next = JSON.stringify({ ...rest, file: basename(model), ...(info ? printOf(info) : {}) });
  if (Buffer.byteLength(next) > RECORD_MAX_BYTES) {
    throw new Error('The export record would be too large.');
  }
  await writeRecordText(folder, next);
  return text;
}

/**
 * Delete what an export that failed, was cancelled or was refused had written,
 * quietly.
 *
 * Only the file Blender was writing. The model of an earlier export is not
 * touched, since a tab may be showing it, and neither is the record, which
 * `exportSource` still reads.
 */
export async function discardExport(pending: PendingExport, root: string): Promise<void> {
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
export async function exportSource(file: string, root: string): Promise<string | undefined> {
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
export function isExportFolder(folder: string, root: string): boolean {
  return exportFolderOf(join(folder, 'x'), root) !== undefined;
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

/** What `deleteExports` did. */
export interface DeleteResult {
  /** Models deleted. */
  deleted: number;
  /** Their size together, in bytes. */
  bytes: number;
  /** Models left because `keep` said so, or because they would not delete (Windows, a viewer reading it). */
  kept: number;
  /** Models left because the file is not the instance MarkCopy published (its fingerprint no longer matches: changed or replaced). */
  changed: number;
  /** Models left because the record has no usable fingerprint, so MarkCopy cannot tell whether the file is its own. */
  unrecorded: number;
}

/**
 * How old a half-written export has to be before `deleteExports` removes it. An
 * export gives up long before this (see the timeout in `exportGlb`), so a file
 * this old is the leftover of one that died. A younger one may be a live export
 * in another window, and deleting it would break that export.
 */
export const INCOMING_STALE_MS = 60 * 60 * 1000;

/**
 * Delete one export folder's own files: the model the record names, and any
 * half-written export old enough to be dead. The record stays, and so does the
 * folder, and whatever else is in it is the reader's.
 */
async function deleteExportFolder(
  folder: string,
  keep: (file: string) => boolean,
  result: DeleteResult,
): Promise<void> {
  const record = await readRecord(folder);
  if (record !== undefined) {
    const model = join(folder, record.file);
    let size: number | undefined;
    let matches = false;
    let unrecorded = false;
    try {
      const info = await lstat(model);
      size = info.isFile() ? info.size : undefined;
      if (size === undefined) {
        result.kept++; // a folder or link wearing the model's name: not ours to remove
        return;
      }
      matches = record.print !== undefined && samePrint(record.print, printOf(info));
      unrecorded = record.print === undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        result.kept++;
        return;
      }
    }
    if (size !== undefined) {
      if (unrecorded) {
        result.unrecorded++;
      } else if (!matches) {
        // A fingerprint that no longer matches: not the file MarkCopy published.
        result.changed++;
      } else if (keep(model)) {
        result.kept++;
      } else if (await removeModel(model)) {
        result.deleted++;
        result.bytes += size;
      } else {
        result.kept++;
      }
    }
  }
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
    try {
      const info = await lstat(join(folder, name));
      if (info.isFile() && Date.now() - info.mtimeMs > INCOMING_STALE_MS) {
        await removeModel(join(folder, name));
      }
    } catch {
      /* gone already */
    }
  }
}

/**
 * Delete the exported models under `root`, for the command that reclaims the
 * space. Nothing else ever deletes one.
 *
 * Written to be unable to delete anything but what MarkCopy made:
 *
 * - The root, each scope folder and each export folder have to be real
 *   directories of this user's own. A link is never followed.
 * - Only names that `newExportScope` and `prepareExport` make are looked at.
 * - In an export folder, only the one file its record names goes, and only
 *   while it is the instance MarkCopy published (the record's size, mtime and
 *   inode still match; a record without them deletes nothing). Any
 *   half-written export more than `INCOMING_STALE_MS` old. A model `keep` names
 *   (one a tab of this window shows, or an export of this window under way)
 *   stays, and so does one that will not delete.
 * - The record and the folders are never removed. An export may be running in
 *   another window: if the command removed a record it found without a model,
 *   the export would publish a model that nothing knows the .blend of. A record
 *   is under 16 KiB and the next export reuses the folder, so leaving them costs
 *   nothing worth that race. A file the reader saved beside a model (a PNG) stays
 *   at its path. Nothing is removed recursively.
 */
export async function deleteExports(
  root: string,
  keep: (file: string) => boolean = () => false,
): Promise<DeleteResult> {
  const result: DeleteResult = { deleted: 0, bytes: 0, kept: 0, changed: 0, unrecorded: 0 };
  if (!(await isOwnDirectory(root))) {
    return result;
  }
  let scopes: string[];
  try {
    scopes = await readdir(root);
  } catch {
    return result;
  }
  for (const scope of scopes) {
    const scopeDir = join(root, scope);
    if (!SCOPE.test(scope) || !(await isOwnDirectory(scopeDir))) {
      continue;
    }
    let folders: string[];
    try {
      folders = await readdir(scopeDir);
    } catch {
      continue;
    }
    for (const name of folders) {
      const folder = join(scopeDir, name);
      if (!EXPORT_FOLDER.test(name) || !(await isOwnDirectory(folder))) {
        continue;
      }
      try {
        await deleteExportFolder(folder, keep, result);
      } catch {
        /* gone already */
      }
    }
  }
  return result;
}
