// Webview to host: Markdown comments. Split from src/messages/markdown.ts so the
// parser there stays short. Every message names the document it was made for
// (`docKey`) and the host drops one for another; the note edits carry `raw`, the
// page's object without `docKey`, which the session checks with the validators in
// src/review/validate.ts (strict about extra fields) and answers a refused edit
// with a message the page is waiting for.
import type { Dict } from './common';

export type MarkdownReviewMessage =
  | { type: 'reviewReady'; docKey: string }
  | { type: 'reviewEnable'; docKey: string }
  | { type: 'reviewCopy'; docKey: string }
  | { type: 'reviewAdd'; docKey: string; raw: Dict }
  | { type: 'reviewUpdate'; docKey: string; raw: Dict }
  | { type: 'reviewDelete'; docKey: string; raw: Dict }
  | { type: 'reviewRestore'; docKey: string; raw: Dict };

export function parseMarkdownReviewMessage(msg: Dict): MarkdownReviewMessage | undefined {
  if (typeof msg.docKey !== 'string') {
    return undefined;
  }
  const docKey = msg.docKey;
  switch (msg.type) {
    case 'reviewReady':
    case 'reviewEnable':
    case 'reviewCopy':
      return { type: msg.type, docKey };
    case 'reviewAdd':
    case 'reviewUpdate':
    case 'reviewDelete':
    case 'reviewRestore': {
      const raw: Dict = { ...msg };
      delete raw.docKey;
      return { type: msg.type, docKey, raw };
    }
    default:
      return undefined;
  }
}
