import './vscodeStub';
import { EditError, addNoteText, loadSidecar } from '../../src/videoReview';

// loadSidecar reports bad YAML or a schema violation in its result (readOnly)
// rather than throwing, so it is not wrapped. A file that validates is then
// edited the way the notes UI would, where EditError is the documented refusal
// for text the line-level editor cannot place a note in. A Markdown review
// (`media: text`) is added to with a quote and lines, as the comments panel does,
// so the flow-style `quote: {...}` writer is fuzzed along with the reader.
export function fuzz(data: Buffer): void {
  const text = data.toString('utf8');
  const load = loadSidecar(text);
  if (!load.file) {
    return;
  }
  try {
    const next = addNoteText(
      text,
      load.file.media === 'text'
        ? {
            text: 'fuzz',
            quote: { exact: 'a, b: [c] ☃', prefix: 'x '.repeat(20), suffix: ' y' },
            lines: [1, 2],
            created: '2026-01-01T00:00:00',
          }
        : { at: 1, text: 'fuzz', created: '2026-01-01T00:00:00' },
      load.file,
    );
    if (load.file.media === 'text' && loadSidecar(next.text).readOnly !== null) {
      throw new Error('a text comment was written that the reader refuses');
    }
  } catch (err) {
    if (!(err instanceof EditError)) {
      throw err;
    }
  }
}
