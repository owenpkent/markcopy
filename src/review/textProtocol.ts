// Messages between the Markdown preview's host (src/extension.ts, with
// src/markdownReview.ts) and its webview (src/webview/comments.ts) for Markdown
// comments. The sidecar is the OK Studio review format with `media: text`
// (okstudio-video-kit, review.schema.json): every note carries a `quote` of the
// text as the page displays it, and optionally the source `lines` of its blocks.
// Types only, so both bundles can import it without pulling in code.

/** The commented text as displayed, with up to about 32 characters either side. */
export interface TextQuote {
  exact: string;
  prefix?: string;
  suffix?: string;
}

/** `[first, last]`: 1-based inclusive source lines of the block or blocks holding the quote. */
export type TextLines = [number, number];

/** A sidecar note as the webview sees it. */
export interface TextNote {
  id: string;
  text: string;
  /** `note`, or `keep` / `reject` from another tool. Shown, never changed. */
  kind: string;
  done: boolean;
  /** As written by the kit: local time, `YYYY-MM-DDTHH:MM:SS`. */
  created: string;
  author?: string;
  quote: TextQuote;
  lines?: TextLines;
}

/** Host to webview, after every enable, edit and reload. */
export interface TextReviewStateMessage {
  type: 'review';
  /** The document this state is for, so a page that has moved on ignores it. */
  docKey: string;
  /** The sidecar's file name for display, or null when the document has none yet. */
  sidecar: string | null;
  notes: TextNote[];
  /** Why the sidecar cannot be edited (parse or schema failure, not a text review), or null. */
  readOnly: string | null;
  /** The id of the note Restore would bring back (one level, this panel only), or null. */
  restorable: string | null;
  /** The id of the note this panel just added, so the webview can select it; else null. */
  added: string | null;
}

/**
 * Webview to host. `reviewReady`: a Markdown document was drawn; the host starts
 * comments if a sidecar exists. `reviewEnable`: the reader turned comments on from
 * the menu. `reviewCopy`: write `<name>.md.review.md` beside the document and copy
 * it. Edits are checked host-side before anything is written. Every message names
 * the document it was made for (`docKey`); the host drops one for another document.
 */
export type TextReviewWebviewMessage =
  | { type: 'reviewReady'; docKey: string }
  | { type: 'reviewEnable'; docKey: string }
  | { type: 'reviewCopy'; docKey: string }
  | { type: 'reviewAdd'; docKey: string; text: string; quote: TextQuote; lines?: TextLines }
  | { type: 'reviewUpdate'; docKey: string; id: string; done?: boolean; text?: string }
  | { type: 'reviewDelete'; docKey: string; id: string }
  | { type: 'reviewRestore'; docKey: string };
