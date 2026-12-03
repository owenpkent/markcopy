// A port of Review.export_markdown in owenpkent/okstudio-video-kit
// (okstudio_video/review.py, PR #4 on feat/image-region, plus `media: audio` from feat/audio-media and `media: text` from feat/text-review), minus transcript cues. The webview never
// builds markdown; the host does, so the clipboard text matches the file on disk.

import type { ReviewFile } from './schema';
import { secondsToClock, secondsToTimecode } from './timecode';

/** Python's `format(x, "g")` for the plain numbers a frame rate is: 6 significant digits. */
function formatG(value: number): string {
  return String(Number(value.toPrecision(6)));
}

/** Python's `math.floor(v * 100 + 0.5)`: half up, not `round`. */
const percent = (v: number): number => Math.floor(v * 100 + 0.5);

// Python's `str.splitlines` breaks at these; `str.rstrip` strips these.
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const LINE_BREAK = new RegExp('\\r\\n|[\\n\\r\\v\\f\\x1c-\\x1e\\x85' + LS + PS + ']');
const PY_SPACE_END = new RegExp(
  '[\\t\\n\\v\\f\\r \\x1c-\\x1f\\x85\\xa0\\u1680\\u2000-\\u200a' +
    LS +
    PS +
    '\\u202f\\u205f\\u3000]+$',
);

/**
 * The kit's `_md_escape`: a backslash before every ASCII punctuation character, then the
 * leading spaces and tabs as one `&#160;` per column (tabs at 4, Python's `expandtabs(4)`),
 * so an indented line keeps its indent and is not read as a code block.
 */
function mdEscape(s: string): string {
  const escaped = s.replace(/[!-/:-@[-`{-~]/g, (m) => `\\${m}`);
  const body = escaped.replace(/^[ \t]+/, '');
  let columns = 0;
  for (const ch of escaped.slice(0, escaped.length - body.length)) {
    columns += ch === ' ' ? 1 : 4 - (columns % 4);
  }
  return '&#160;'.repeat(columns) + body;
}

/** A text note's lines: `L12` for one line, `L12-14` for a range (whole numbers, as the kit's `int()`). */
const linesLabel = (lines: [number, number]): string =>
  Math.trunc(lines[0]) === Math.trunc(lines[1])
    ? `L${Math.trunc(lines[0])}`
    : `L${Math.trunc(lines[0])}-${Math.trunc(lines[1])}`;

/** `"> " + line` for each line of the quote, as the kit writes the blockquote. */
function quoteLines(exact: string): string[] {
  const parts = exact.split(LINE_BREAK);
  // splitlines leaves no empty piece after a final break.
  if (parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop();
  }
  return parts.map((q) => `> ${mdEscape(q)}`.replace(PY_SPACE_END, ''));
}

/** One markdown section per note, led by a status line. Ends with one newline. */
export function reviewMarkdown(file: ReviewFile): string {
  const audio = file.media === 'audio';
  const text = file.media === 'text';
  const video = file.media !== 'image' && !text;
  const fps = Number(file.fps) || 0;
  const asset = file.asset ?? {};
  const lines: string[] = [`# Review notes: ${file.source ?? ''}`, ''];
  const meta = [
    audio ? 'audio' : video ? `fps ${formatG(fps)}` : text ? 'text' : 'image',
    `status ${asset.status ?? 'none'}`,
  ];
  if (asset.rating) {
    meta.push(`rating ${asset.rating}/5`);
  }
  if (asset.keywords && asset.keywords.length > 0) {
    meta.push(`keywords ${asset.keywords.join(', ')}`);
  }
  lines.push(meta.join(', '), '');
  if (asset.notes) {
    lines.push(String(asset.notes), '');
  }
  for (const note of file.notes ?? []) {
    // Half up, not round(): the web export does the same sum in JS.
    const pin =
      note.point && note.point.length > 0
        ? `${percent(note.point[0])}% from left, ${percent(note.point[1])}% from top`
        : undefined;
    const area =
      note.region && note.region.length > 0
        ? `${percent(note.region[0])}%, ${percent(note.region[1])}%, ${percent(note.region[2])}% x ${percent(note.region[3])}%`
        : undefined;
    let tc: string;
    if (video) {
      const stamp = (t: number): string => (audio ? secondsToClock(t) : secondsToTimecode(t, fps));
      tc = stamp(Number(note.at));
      if (note.out !== undefined && note.out !== null) {
        tc += ` to ${stamp(Number(note.out))}`;
      }
    } else if (text) {
      tc = note.lines && note.lines.length > 0 ? linesLabel(note.lines) : 'no lines';
    } else {
      tc = area ? `area ${area}` : pin ? `pin ${pin}` : 'whole image';
    }
    lines.push(`## ${note.id}  ${tc}  ${note.kind}`, '');
    if (note.target === 'render') {
      lines.push('Target: render (output time)', '');
    }
    if (note.author) {
      lines.push(`By ${note.author}`, '');
    }
    if (video) {
      if (pin) {
        lines.push(`Pin: ${pin}`, '');
      }
      if (area) {
        lines.push(`Area: ${area}`, '');
      }
    }
    if (text && note.quote) {
      lines.push(...quoteLines(note.quote.exact), '');
    }
    if (note.text) {
      lines.push(note.text, '');
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
}
