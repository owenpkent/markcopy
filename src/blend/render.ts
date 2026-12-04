// The Blender file page's markup, from what the reader found.
//
// Built with the helpers the executable and package pages use, so the tables
// copy the same way and escaping stays in one place (src/binary/html.ts).
import {
  block,
  formatBytes,
  formatNumber,
  grid,
  pageHead,
  properties,
  table,
  type Row,
} from '../binary/html';
import { printable } from '../binary/text';
import { escapeHtml } from '../escape';
import { MEDIA_ATTR } from '../ooxml/media';
import type { BlendInfo } from './model';

export const THUMB_MEDIA_ID = 'm1';

export interface RenderOptions {
  fileName: string;
  fileSize: number;
  /** Lowercase hex. Absent when the host did not hash the file. */
  sha256?: string;
  /** Why there is no hash, to show in its place. */
  hashNote?: string;
  /**
   * Whether to offer View in 3D: `ready` with a button, `no-blender` with a note on
   * what to install. Left out when the file is not local, the workspace is not
   * trusted, the read was partial, or the file holds no objects.
   */
  view3d?: 'ready' | 'no-blender';
}

const note = (text: string): string => `<p class="mc-exe-note">${escapeHtml(text)}</p>`;

function fileSection(info: BlendInfo, options: RenderOptions): string {
  const rows: Row[] = [
    ['Type', 'Blender file'],
    [
      'Saved with',
      `Blender ${info.version}` +
        (info.subversion === undefined
          ? ''
          : ` (file version ${info.fileVersion}, subversion ${info.subversion})`),
    ],
  ];
  if (info.buildHash || info.buildDate) {
    rows.push([
      'Build',
      [info.buildHash, info.buildDate && `committed ${info.buildDate}`].filter(Boolean).join(', '),
    ]);
  }
  if (info.savedAs) {
    rows.push(['Saved as', info.savedAs]);
  }
  rows.push(['Size', formatBytes(options.fileSize)]);
  if (info.compression === 'none') {
    rows.push(['Compression', 'None']);
  } else {
    rows.push([
      'Compression',
      `${info.compression === 'zstd' ? 'Zstandard' : 'gzip'}, ` +
        `${formatBytes(info.unpackedSize ?? 0)} unpacked${info.complete ? '' : ' so far'}`,
    ]);
  }
  rows.push([
    'Layout',
    `${info.pointerSize * 8}-bit, ` +
      (info.layout === 'large'
        ? 'Blender 5 block headers'
        : 'block headers of Blender 4 and older'),
  ]);
  rows.push(['Blocks', formatNumber(info.blocks)]);
  if (options.sha256) {
    rows.push(['SHA-256', options.sha256]);
  } else if (options.hashNote) {
    rows.push(['SHA-256', options.hashNote]);
  }
  return properties(rows);
}

function contentsSection(info: BlendInfo): string {
  return table(
    ['Type', 'Count', 'Names'],
    info.kinds.map((kind) => {
      const more = kind.count - kind.names.length;
      const names = kind.names.join(', ');
      return [
        kind.label,
        formatNumber(kind.count),
        names !== '' && more > 0 ? `${names}, and ${formatNumber(more)} more` : names,
      ];
    }),
    'mc-blend-contents',
  );
}

/** The line under the page's title that offers View in 3D, or nothing. */
function view3dLine(view3d: RenderOptions['view3d']): string {
  if (view3d === 'ready') {
    return '<p class="mc-blend-actions"><button type="button" class="mc-info-read" data-mc-action="view-3d">View in 3D</button> <span class="mc-exe-note">Blender exports the scene to a temporary GLB, which opens in the 3D preview.</span></p>';
  }
  return view3d === 'no-blender'
    ? note(
        'Install Blender, or set markcopy.blend.blenderPath, and a View in 3D button appears here.',
      )
    : '';
}

export function renderBlendHtml(info: BlendInfo, options: RenderOptions): string {
  let thumbnail = '';
  if (info.thumbnail) {
    const { width, height } = info.thumbnail;
    // No src: the bytes follow in a media message and the webview fills it in.
    thumbnail = `<p class="mc-blend-thumb"><img ${MEDIA_ATTR}="${THUMB_MEDIA_ID}" alt="Thumbnail saved in the file" width="${width}" height="${height}"></p>`;
  }
  const parts: string[] = [
    pageHead(
      printable(options.fileName),
      [`<p>${escapeHtml(`Blender ${info.version} file`)}</p>`, view3dLine(options.view3d)],
      thumbnail,
    ),
  ];
  for (const warning of info.warnings) {
    parts.push(note(warning));
  }
  parts.push(block('File', fileSection(info, options)));
  if (info.scenes.length > 0) {
    parts.push(
      block(
        'Scenes',
        grid(
          ['Scene', 'Frames'],
          info.scenes.map((scene) => [scene.name, `${scene.startFrame} to ${scene.endFrame}`]),
        ) +
          (info.sceneCount > info.scenes.length
            ? note(
                `Showing ${formatNumber(info.scenes.length)} of ${formatNumber(info.sceneCount)} scenes.`,
              )
            : ''),
      ),
    );
  }
  if (info.kinds.length > 0) {
    parts.push(block('Contents', contentsSection(info), true));
  }
  if (info.meshes.length > 0) {
    parts.push(
      block(
        'Meshes',
        table(
          ['Mesh', 'Vertices', 'Edges', 'Faces'],
          info.meshes.map((mesh) => [
            mesh.name,
            formatNumber(mesh.vertices),
            formatNumber(mesh.edges),
            formatNumber(mesh.faces),
          ]),
        ) +
          (info.meshCount > info.meshes.length
            ? note(
                `Showing the first ${formatNumber(info.meshes.length)} of ${formatNumber(info.meshCount)} meshes.`,
              )
            : ''),
        true,
      ),
    );
  }
  if (info.libraries.length > 0) {
    parts.push(
      block(
        'Linked libraries',
        // The packed column appears only for a file that has packed something:
        // most have not, and a column of zeros would say nothing.
        info.libraries.some((library) => library.packed !== undefined)
          ? table(
              ['Library', 'Linked data-blocks', 'Packed into this file'],
              info.libraries.map((library) => [
                library.path,
                formatNumber(library.linked),
                formatNumber(library.packed ?? 0),
              ]),
            )
          : table(
              ['Library', 'Linked data-blocks'],
              info.libraries.map((library) => [library.path, formatNumber(library.linked)]),
            ),
        true,
      ),
    );
  }
  if (info.paths.length > 0) {
    parts.push(
      block(
        'File paths',
        table(
          ['Type', 'Name', 'Path'],
          info.paths.map((path) => [path.kind, path.name, path.path]),
        ) +
          note(
            'A path is where Blender last read the data from. The data may also be packed into this file.',
          ),
        true,
      ),
    );
  }
  return `<div class="mc-exe mc-blend">${parts.join('')}</div>`;
}
