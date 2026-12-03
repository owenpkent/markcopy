import type * as vscode from 'vscode';
import { NotesSession, type StateFields } from './review/session';
import type { ReviewFile } from './review/schema';
import {
  addNoteText,
  loadSidecar,
  localTimestamp,
  newSidecarId,
  newTextSidecarText,
  type NoteUpdate,
  type SidecarLoad,
  updateNoteText,
} from './review/sidecar';
import type { TextNote, TextReviewStateMessage } from './review/textProtocol';
import {
  MAX_TEXT_NOTES,
  MAX_TEXT_SIDECAR_BYTES,
  isObject,
  isString,
  textReviewAddError,
  textReviewUpdateError,
} from './review/validate';

// The host half of Markdown comments: a notes session over `<name>.md.review.yaml`,
// the OK Studio review format with `media: text` (okstudio-video-kit, feat/text-review).
// A note quotes the text the preview displays, with a little text either side and the
// source lines of its blocks, so the page can find it again after the document
// changes. The sidecar is named after the whole file name (`notes.md.review.yaml`).
// The watcher, queue and writes are in src/review/session.ts; this adds the check of
// an add, the limits, and the state message. One session per document, created when
// the preview shows that document and disposed with it.

const MIB = 1024 * 1024;

export class MarkdownReviewSession extends NotesSession {
  constructor(source: vscode.Uri, webview: vscode.Webview) {
    // No `markcopy.*` setting turns comments on for every document: a sidecar beside
    // the file, or the menu, does.
    super(source, webview, 'text', 'markdown.review');
  }

  /** Refuses a sidecar too large to read in one go: a note list that long is not hand-written. */
  protected override load(text: string): SidecarLoad {
    if (text.length > MAX_TEXT_SIDECAR_BYTES) {
      return {
        notes: [],
        readOnly: `The notes file is larger than MarkCopy reads (${MAX_TEXT_SIDECAR_BYTES / MIB} MiB)`,
        media: 'text',
      };
    }
    return super.load(text);
  }

  /** Add a comment on a quote. The first one creates the sidecar. */
  add(msg: unknown): Promise<void> {
    return this.enqueue(
      () =>
        this.commit((text, loaded) => {
          const bad = textReviewAddError(msg);
          if (bad || !isObject(msg)) {
            return bad ?? 'That comment is not valid';
          }
          if ((loaded?.notes.length ?? 0) >= MAX_TEXT_NOTES) {
            return `A document can have ${MAX_TEXT_NOTES.toLocaleString('en-US')} comments, and this one has that many`;
          }
          const m = msg as {
            text: string;
            quote: { exact: string; prefix?: string; suffix?: string };
            lines?: [number, number];
          };
          // Empty context is left out: it says nothing, and the page sends none.
          const quote: { exact: string; prefix?: string; suffix?: string } = {
            exact: m.quote.exact,
          };
          if (isString(m.quote.prefix) && m.quote.prefix !== '') {
            quote.prefix = m.quote.prefix;
          }
          if (isString(m.quote.suffix) && m.quote.suffix !== '') {
            quote.suffix = m.quote.suffix;
          }
          const base = text ?? newTextSidecarText(this.sourceName, newSidecarId());
          const file = loaded?.file ?? (loadSidecar(base).file as ReviewFile);
          const next = addNoteText(
            base,
            { text: m.text, quote, lines: m.lines, created: localTimestamp(new Date()) },
            file,
          );
          return { text: next.text, added: next.id, applied: () => this.written.add(next.id) };
        }, true),
      'add',
    );
  }

  /** Change a comment's text or whether it is done. The quote and lines are never touched. */
  update(msg: unknown): Promise<void> {
    return this.enqueue(() =>
      this.commit((text, loaded) => {
        const ids = (loaded?.notes ?? []).map((n) => n.id);
        const bad = textReviewUpdateError(msg, ids);
        if (bad || text === undefined || !isObject(msg)) {
          return bad ?? 'That comment is no longer in the notes file';
        }
        const m = msg as { id: string; done?: boolean; text?: string };
        const change: NoteUpdate = {};
        if (m.text !== undefined) {
          change.text = m.text;
        }
        if (m.done !== undefined) {
          change.done = m.done;
        }
        const next = updateNoteText(text, m.id, change);
        return next === null ? 'That comment is no longer in the notes file' : { text: next };
      }),
    );
  }

  protected override stateMessage(
    _loaded: SidecarLoad | undefined,
    fields: StateFields,
  ): TextReviewStateMessage {
    return {
      type: 'review',
      docKey: this.source.toString(),
      ...fields,
      notes: fields.notes as TextNote[],
    };
  }
}
