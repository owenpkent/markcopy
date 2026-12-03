// Comments on the Markdown preview: the notes panel, the highlights and the draft.
// The host half is src/markdownReview.ts; the format is the OK Studio review
// sidecar with `media: text`. Matching a quote to the page is src/webview/textAnchor.ts
// (pure), and the displayed text it works on is read by src/webview/textDom.ts.
//
// Nothing here changes the document: a comment is shown with the CSS Custom Highlight
// API over Ranges, so copy, export and edit-in-place see the page as it was. Without
// the API the panel still lists, adds, edits and deletes comments, and clicking one still
// scrolls to its text; there is just no colour on the page. Note text only ever goes
// into the DOM through `textContent`.
import type { MenuEntry } from './menu';
import { createNoteField, fitNoteField, oneLine } from './noteField';
import {
  describeSelection,
  findQuote,
  inDocumentOrder,
  snippet,
  type AnchorLines,
  type AnchorMatch,
  type AnchorQuote,
} from './textAnchor';
import { inSkipped, readDisplayedText, type DomText } from './textDom';
import type { TextNote, TextReviewStateMessage } from '../review/textProtocol';

const ALL = 'mc-comments';
const ACTIVE = 'mc-comment-active';

/** What the context menu captured when it opened: the quote and lines to store. */
export interface CommentDraft {
  quote: AnchorQuote;
  lines: AnchorLines;
  /** The page range, to show the draft's text in the active colour. */
  range: Range | null;
}

interface HighlightApi {
  set(name: string, value: unknown): void;
  delete(name: string): void;
}

/** The Custom Highlight API, or undefined where the webview's Chromium lacks it. */
function highlightApi():
  { registry: HighlightApi; make: (ranges: Range[]) => unknown } | undefined {
  const registry = (globalThis as { CSS?: { highlights?: HighlightApi } }).CSS?.highlights;
  const Ctor = (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  return registry && typeof Ctor === 'function'
    ? { registry, make: (ranges) => new Ctor(...ranges) }
    : undefined;
}

/**
 * The quote and lines to store for the selection, or null when a comment cannot be
 * made on it: nothing selected, an end outside the rendered blocks, inside viewer
 * chrome (`data-mc-ignore`), or inside a text field (an edit in progress).
 */
export function selectionDraft(
  root: HTMLElement,
  dom: DomText,
  selection: Selection | null,
): CommentDraft | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }
  const range = selection.getRangeAt(0);
  const ends: Node[] = [range.startContainer, range.endContainer];
  for (const node of ends) {
    if (!root.contains(node)) {
      return null;
    }
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    if (
      !element ||
      element.closest('textarea, input, [contenteditable="true"], [data-mc-ignore]') ||
      !element.closest('[data-source-line]') ||
      inSkipped(node, root)
    ) {
      return null;
    }
  }
  const start = dom.offsetAt(range.startContainer, range.startOffset);
  const end = dom.offsetAt(range.endContainer, range.endOffset);
  const described = describeSelection(dom.doc, start, end);
  if (!described) {
    return null;
  }
  // Inside a code block the quote keeps its indentation and spacing as written; the
  // collapsed text is only for matching.
  const exact = dom.verbatim(described.start, described.end);
  const quote =
    exact !== null && exact.trim() !== '' ? { ...described.quote, exact } : described.quote;
  return { quote, lines: described.lines, range: range.cloneRange() };
}

export interface CommentsOptions {
  content: HTMLElement;
  post: (msg: Record<string, unknown>) => void;
  toast: (text: string) => void;
}

export interface Comments {
  /** Handles `review`, `reviewError` and the copy toast; true when the message was used. */
  onMessage(msg: Record<string, unknown>): boolean;
  /** The page's content was just replaced, before anything async: forget its text. */
  pageChanged(): void;
  /** A render finished: the document, and whether it can have comments at all. */
  afterRender(docKey: string, supported: boolean): void;
  /**
   * The preview is switching to another document: clear the panel (cards, selection,
   * editor, draft) at once and offer no comment action until a state for the new
   * document arrives, so nothing of the old one can be acted on as the new one's.
   */
  leaveDocument(): void;
  /** Context menu rows for the right-click on `target`. */
  selectionEntries(): MenuEntry[];
  panelEntry(): MenuEntry[];
  /** A click on the page: selects the comment under it, when there is one. */
  onContentClick(e: MouseEvent): void;
  isOpen(): boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function button(
  className: string,
  label: string,
  onClick: () => void,
  title?: string,
): HTMLButtonElement {
  const b = el('button', className, label);
  b.type = 'button';
  if (title) {
    b.title = title;
  }
  b.addEventListener('click', onClick);
  return b;
}

export function createComments(opts: CommentsOptions): Comments {
  const { content, post, toast } = opts;
  const highlights = highlightApi();

  let docKey = '';
  let supported = false;
  let state: TextReviewStateMessage | undefined;
  let open = false;
  // The reader closed the panel for this document, so a sidecar change does not reopen it.
  let closed = false;
  let selected = '';
  let draft: CommentDraft | null = null;
  // The note whose text is being edited in the panel, and what the field holds so far.
  // `start` is the text the editor opened with, which is what "untouched" means.
  let editing: { id: string; value: string; start: string } | null = null;
  let editField: HTMLTextAreaElement | undefined;
  // A draft handed to the host and not yet acknowledged, so a failed save can give it back.
  let sent: { text: string; draft: CommentDraft } | null = null;
  let dom: DomText | undefined;
  let found = new Map<string, AnchorMatch | null>();
  let ui: ReturnType<typeof build> | undefined;
  let copyPending = false;

  const readOnly = (): boolean => state?.readOnly != null;

  // ---------------------------------------------------------------------------
  // Building
  // ---------------------------------------------------------------------------
  function build() {
    const root = el('aside', 'mc-cm');
    root.hidden = true;
    root.setAttribute('aria-label', 'Comments');
    const titleRow = el('div', 'mc-cm-titlerow');
    const count = el('h2', 'mc-cm-count');
    const copy = button('mc-cm-btn', 'Copy as Markdown', copyNotes, 'Save and copy the comments');
    const close = button('mc-cm-btn mc-cm-close', '×', () => setOpen(false), 'Close comments');
    close.setAttribute('aria-label', 'Close comments');
    titleRow.append(count, close);
    const tools = el('div', 'mc-cm-tools');
    tools.append(copy);
    const banner = el('div', 'mc-cm-banner');
    banner.setAttribute('role', 'status');
    banner.hidden = true;
    const restore = button('mc-cm-btn', '', () => {
      if (state?.restorable) {
        post({ type: 'reviewRestore', docKey });
      }
    });
    restore.hidden = true;
    const list = el('div', 'mc-cm-list');

    const composer = el('div', 'mc-cm-composer');
    composer.setAttribute('role', 'group');
    composer.setAttribute('aria-label', 'Write a comment');
    composer.hidden = true;
    const quoted = el('p', 'mc-cm-draftquote');
    const field = createNoteField();
    field.placeholder = 'Write a comment';
    field.setAttribute('aria-label', 'Comment text');
    const send = button('mc-cm-btn mc-cm-send', 'Send', sendDraft, 'Add comment (Enter)');
    const cancel = button('mc-cm-btn', 'Cancel', cancelDraft, 'Discard (Escape)');
    for (const b of [send, cancel]) {
      // A press on these must not take focus from the field.
      b.addEventListener('mousedown', (e) => e.preventDefault());
    }
    field.addEventListener('keydown', (e) => {
      // Typing belongs to the field: no preview shortcut may fire.
      e.stopPropagation();
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        sendDraft();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelDraft();
      }
    });
    const write = el('div', 'mc-cm-write');
    write.append(field, send, cancel);
    composer.append(quoted, write);

    root.append(titleRow, tools, banner, restore, list, composer);
    document.body.appendChild(root);
    return { root, count, copy, banner, restore, list, composer, quoted, field, send };
  }

  // ---------------------------------------------------------------------------
  // The page: displayed text, matches, highlights
  // ---------------------------------------------------------------------------
  function readText(): DomText {
    dom ??= readDisplayedText(content);
    return dom;
  }

  /** The page was replaced or edited: read its text again next time. */
  function invalidate(): void {
    dom = undefined;
  }

  // Opening or closing a <details> changes what is displayed without a render. `toggle` does
  // not bubble, so it is heard in the capture phase.
  content.addEventListener(
    'toggle',
    () => {
      invalidate();
      refresh();
    },
    true,
  );

  function locate(): void {
    found = new Map();
    if (!state) {
      return;
    }
    const text = readText();
    for (const note of state.notes) {
      found.set(note.id, findQuote(text.doc, note.quote, note.lines));
    }
  }

  function paint(): void {
    if (!highlights) {
      return;
    }
    highlights.registry.delete(ALL);
    highlights.registry.delete(ACTIVE);
    if (!open || !dom) {
      return;
    }
    const ranges: Range[] = [];
    let active: Range | null = null;
    for (const [id, match] of found) {
      const range = match ? dom.rangeFor(match.start, match.end) : null;
      if (!range) {
        continue;
      }
      if (id === selected) {
        active = range;
      } else {
        ranges.push(range);
      }
    }
    if (draft?.range) {
      active = draft.range;
    }
    if (ranges.length > 0) {
      highlights.registry.set(ALL, highlights.make(ranges));
    }
    if (active) {
      highlights.registry.set(ACTIVE, highlights.make([active]));
    }
  }

  function scrollToNote(id: string): void {
    const match = found.get(id);
    const range = match && dom ? dom.rangeFor(match.start, match.end) : null;
    const target = range?.startContainer;
    const element = target?.nodeType === Node.ELEMENT_NODE ? target : target?.parentElement;
    (element as Element | null | undefined)?.scrollIntoView({ block: 'center' });
  }

  // ---------------------------------------------------------------------------
  // The panel
  // ---------------------------------------------------------------------------
  function card(note: TextNote, isFound: boolean): HTMLElement {
    // The document this card was drawn for: its buttons name it, whatever is shown later.
    const shownFor = docKey;
    const item = el('div', 'mc-cm-item');
    const b = el('button', 'mc-cm-card');
    b.type = 'button';
    b.dataset.id = note.id;
    if (note.id === selected) {
      b.classList.add('mc-cm-card--selected');
      b.setAttribute('aria-current', 'true');
    }
    const meta = el('span', 'mc-cm-meta');
    meta.append(el('span', 'mc-cm-id', note.id));
    if (note.lines) {
      const [a, z] = note.lines;
      meta.append(el('span', 'mc-cm-kind', a === z ? `line ${a}` : `lines ${a}-${z}`));
    }
    if (note.kind !== 'note') {
      meta.append(el('span', 'mc-cm-kind', note.kind));
    }
    if (note.author) {
      meta.append(el('span', 'mc-cm-kind', note.author));
    }
    if (note.done) {
      meta.append(el('span', 'mc-cm-done', 'Done'));
    }
    b.append(meta, el('span', 'mc-cm-quote', snippet(note.quote.exact)));
    const editingThis = editing?.id === note.id && !readOnly();
    if (note.text && !editingThis) {
      b.append(el('span', 'mc-cm-text', note.text));
    }
    if (!isFound) {
      b.setAttribute('data-missing', 'true');
    }
    b.addEventListener('click', () => select(note.id, true));
    item.append(b);
    if (editingThis && editing) {
      item.append(editGroup(editing));
    } else if (note.id === selected && !readOnly()) {
      const actions = el('div', 'mc-cm-actions');
      const doneLabel = el('label', 'mc-cm-donebox');
      const done = el('input');
      done.type = 'checkbox';
      done.checked = note.done;
      done.addEventListener('change', () => {
        post({ type: 'reviewUpdate', docKey: shownFor, id: note.id, done: done.checked });
      });
      doneLabel.append(done, el('span', undefined, 'Done'));
      actions.append(
        doneLabel,
        button('mc-cm-btn', 'Edit', () => startEdit(note), 'Edit the comment text'),
        button('mc-cm-btn mc-cm-delete', 'Delete', () => {
          post({ type: 'reviewDelete', docKey: shownFor, id: note.id });
        }),
      );
      item.append(actions);
    }
    return item;
  }

  /** The in-place editor for a comment's text: Enter saves, Escape cancels. */
  function editGroup(edit: { id: string; value: string; start: string }): HTMLElement {
    const group = el('div', 'mc-cm-edit');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Edit comment');
    const field = createNoteField();
    field.placeholder = 'Write a comment';
    field.setAttribute('aria-label', 'Comment text');
    field.value = edit.value;
    field.addEventListener('input', () => {
      edit.value = field.value;
    });
    field.addEventListener('keydown', (e) => {
      // Typing belongs to the field: no preview shortcut may fire.
      e.stopPropagation();
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        saveEdit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelEdit();
      }
    });
    const save = button('mc-cm-btn mc-cm-send', 'Save', saveEdit, 'Save the text (Enter)');
    const cancel = button('mc-cm-btn', 'Cancel', cancelEdit, 'Discard the change (Escape)');
    for (const b of [save, cancel]) {
      // A press on these must not take focus from the field.
      b.addEventListener('mousedown', (e) => e.preventDefault());
    }
    const write = el('div', 'mc-cm-write');
    write.append(field, save, cancel);
    group.append(write);
    editField = field;
    return group;
  }

  function startEdit(note: TextNote): void {
    editing = { id: note.id, value: note.text, start: note.text };
    renderPanel();
  }

  function saveEdit(): void {
    if (!editing || readOnly()) {
      return;
    }
    const { id, value, start } = editing;
    // The field cannot take a line break from typing or a paste (src/webview/noteField.ts), so
    // any in the value came from the note itself (the kit allows them): keep them. Only the
    // line-ending form is made the same before comparing.
    const lf = (s: string): string => s.replace(/\r\n?/g, '\n');
    const present = state?.notes.some((n) => n.id === id) === true;
    editing = null;
    editField = undefined;
    // Unchanged text, compared with what the editor opened with and before any tidying (so a
    // note with line breaks or padding is not rewritten by pressing Enter, and a newer change
    // of the note from another window is not overwritten with the old text), is not a
    // write. A changed one loses the spaces at its ends, as a new comment does.
    if (present && lf(start) !== lf(value)) {
      post({ type: 'reviewUpdate', docKey, id, text: lf(value).trim() });
    }
    renderPanel();
  }

  function cancelEdit(): void {
    editing = null;
    editField = undefined;
    renderPanel();
  }

  /** Forget everything about the document shown: the state, the cards, the editor, the draft. */
  function reset(): void {
    state = undefined;
    selected = '';
    draft = null;
    editing = null;
    editField = undefined;
    sent = null;
    closed = false;
    open = false;
    found = new Map();
    if (ui) {
      ui.field.value = '';
      ui.list.textContent = '';
      ui.count.textContent = '';
      ui.copy.disabled = true;
      ui.banner.hidden = true;
      ui.restore.hidden = true;
      ui.composer.hidden = true;
    }
  }

  function renderPanel(): void {
    if (!ui || !state) {
      return;
    }
    const notes = state.notes;
    ui.count.textContent = `${notes.length} ${notes.length === 1 ? 'comment' : 'comments'}`;
    ui.copy.disabled = state.sidecar === null;
    ui.copy.title = state.sidecar === null ? 'No comments file for this document yet' : '';
    ui.banner.hidden = state.readOnly === null;
    ui.banner.textContent = state.readOnly === null ? '' : `Read-only: ${state.readOnly}`;
    ui.restore.hidden = !state.restorable;
    if (state.restorable) {
      ui.restore.textContent = `Restore ${state.restorable}`;
      ui.restore.setAttribute('aria-label', `Restore ${state.restorable}`);
    }

    const scroll = ui.list.scrollTop;
    ui.list.textContent = '';
    if (notes.length === 0) {
      ui.list.append(
        el(
          'p',
          'mc-cm-empty',
          state.sidecar === null
            ? 'No comments yet. Select text, right-click and choose Add Comment.'
            : `No comments yet in ${state.sidecar}.`,
        ),
      );
    }
    const ordered = inDocumentOrder(
      notes.map((note) => ({ note, match: found.get(note.id) ?? null })),
    );
    const lost = ordered.filter((p) => p.match === null);
    for (const p of ordered.filter((x) => x.match !== null)) {
      ui.list.append(card(p.note, true));
    }
    if (lost.length > 0) {
      ui.list.append(el('h3', 'mc-cm-lost', 'Text not found'));
      for (const p of lost) {
        ui.list.append(card(p.note, false));
      }
    }
    ui.list.scrollTop = scroll;
    if (editField && editing) {
      const field = editField;
      fitNoteField(field);
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    }
    renderComposer();
  }

  function renderComposer(): void {
    if (!ui) {
      return;
    }
    const show = draft !== null && !readOnly();
    ui.composer.hidden = !show;
    ui.quoted.textContent = draft ? `“${snippet(draft.quote.exact)}”` : '';
    ui.field.disabled = sent !== null;
    ui.send.disabled = sent !== null;
  }

  function relayout(): void {
    document.body.classList.toggle('mc-cm-open', open && supported);
    if (ui) {
      ui.root.hidden = !(open && supported);
    }
  }

  function setOpen(on: boolean): void {
    if (on && !supported) {
      return;
    }
    open = on;
    closed = !on;
    if (on) {
      ui ??= build();
      relayout();
      if (!state) {
        // The first time: ask the host to start comments (and make an empty panel).
        post({ type: 'reviewEnable', docKey });
      } else {
        refresh();
      }
    } else {
      draft = null;
      editing = null;
      sent = null;
      relayout();
      paint();
    }
  }

  function select(id: string, scroll: boolean): void {
    if (editing && editing.id !== id) {
      editing = null;
    }
    selected = id;
    renderPanel();
    paint();
    if (scroll) {
      scrollToNote(id);
    }
    const mine = Array.from(ui?.list.querySelectorAll<HTMLElement>('[data-id]') ?? []).find(
      (x) => x.dataset.id === id,
    );
    mine?.scrollIntoView({ block: 'nearest' });
  }

  /** Locate everything again and redraw the panel and the page. */
  function refresh(): void {
    if (!state || !supported) {
      return;
    }
    locate();
    if (ui) {
      renderPanel();
    }
    paint();
  }

  // ---------------------------------------------------------------------------
  // Draft
  // ---------------------------------------------------------------------------
  function startDraft(next: CommentDraft): void {
    if (!supported || readOnly()) {
      return;
    }
    draft = next;
    closed = false;
    open = true;
    ui ??= build();
    relayout();
    if (!state) {
      // No state yet: the host answers `reviewEnable` with it, and the draft waits.
      post({ type: 'reviewEnable', docKey });
    }
    renderComposer();
    paint();
    ui.field.value = '';
    fitNoteField(ui.field);
    ui.field.focus();
  }

  function cancelDraft(): void {
    draft = null;
    if (ui) {
      ui.field.value = '';
      fitNoteField(ui.field);
    }
    renderComposer();
    paint();
  }

  function sendDraft(): void {
    if (!ui || !draft || readOnly() || sent) {
      return;
    }
    const text = oneLine(ui.field.value).trim();
    // One comment in flight at a time, so a failed save always has its own draft to give back.
    const msg: Record<string, unknown> = {
      type: 'reviewAdd',
      docKey,
      text,
      quote: draft.quote,
      lines: draft.lines,
    };
    sent = { text, draft };
    post(msg);
    ui.field.value = '';
    fitNoteField(ui.field);
    draft = null;
    renderComposer();
  }

  function sendFailed(): void {
    if (!ui || !sent) {
      return;
    }
    const back = sent;
    sent = null;
    if (!draft && ui.field.value === '') {
      draft = back.draft;
      ui.field.value = back.text;
      fitNoteField(ui.field);
    }
    renderComposer();
    paint();
  }

  function copyNotes(): void {
    if (state?.sidecar) {
      copyPending = true;
      post({ type: 'reviewCopy', docKey });
    }
  }

  // ---------------------------------------------------------------------------
  // The interface the page uses
  // ---------------------------------------------------------------------------
  return {
    onMessage(msg) {
      if (msg.type === 'toast' && copyPending) {
        copyPending = false;
        // The preview's own toast shows the text.
        toast(String(msg.message ?? ''));
        return true;
      }
      if (msg.type === 'reviewError') {
        copyPending = false;
        if (msg.failed === 'add') {
          sendFailed();
        }
        toast(String(msg.message ?? ''));
        return true;
      }
      if (msg.type !== 'review') {
        return false;
      }
      const next = msg as unknown as TextReviewStateMessage;
      // A state for a document the page has left is stale.
      if (next.docKey !== docKey || !supported) {
        return true;
      }
      if (next.added) {
        sent = null;
        selected = next.added;
      }
      state = next;
      if (!next.notes.some((n) => n.id === selected)) {
        selected = '';
      }
      if (editing && !next.notes.some((n) => n.id === editing?.id)) {
        editing = null;
      }
      // A sidecar that exists opens the panel, unless the reader closed it.
      if (!open && !closed && (next.notes.length > 0 || draft)) {
        open = true;
        ui ??= build();
        relayout();
      }
      invalidate();
      refresh();
      if (next.added) {
        scrollToNote(next.added);
      }
      return true;
    },

    pageChanged: invalidate,

    afterRender(key, canComment) {
      const changed = key !== docKey;
      docKey = key;
      supported = canComment;
      invalidate();
      if (changed) {
        reset();
        if (supported) {
          // Starts the session on the host: it answers with a state if a sidecar exists.
          post({ type: 'reviewReady', docKey });
        }
      }
      relayout();
      if (!supported) {
        paint();
        return;
      }
      refresh();
    },

    leaveDocument() {
      reset();
      docKey = '';
      supported = false;
      relayout();
      paint();
    },

    selectionEntries() {
      if (!supported || readOnly()) {
        return [];
      }
      // The menu must always open: a page in the middle of being replaced reads as no selection.
      let captured: CommentDraft | null = null;
      try {
        captured = selectionDraft(content, readText(), window.getSelection());
      } catch {
        invalidate();
      }
      if (!captured) {
        return [];
      }
      const draftNow = captured;
      return [{ kind: 'item', label: 'Add Comment', run: () => startDraft(draftNow) }];
    },

    panelEntry() {
      if (!supported) {
        return [];
      }
      return [
        // A Show/Hide label like Start/Stop Auto-scroll beside it: a checkbox's tick
        // pushes the label out of line with the plain items around it.
        {
          kind: 'item',
          label: open ? 'Hide Comments' : 'Show Comments',
          run: () => setOpen(!open),
        },
      ];
    },

    onContentClick(e) {
      if (!open || !state || !dom || e.defaultPrevented) {
        return;
      }
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) {
        return;
      }
      if ((e.target as Element | null)?.closest?.('a, button, input, textarea, [data-mc-ignore]')) {
        return;
      }
      const doc = document as Document & {
        caretPositionFromPoint?: (
          x: number,
          y: number,
        ) => { offsetNode: Node; offset: number } | null;
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
      };
      let node: Node | null = null;
      let offset = 0;
      const pos = doc.caretPositionFromPoint?.(e.clientX, e.clientY);
      if (pos) {
        node = pos.offsetNode;
        offset = pos.offset;
      } else {
        const r = doc.caretRangeFromPoint?.(e.clientX, e.clientY);
        if (r) {
          node = r.startContainer;
          offset = r.startOffset;
        }
      }
      if (!node) {
        return;
      }
      const at = dom.offsetOfPoint(node, offset);
      if (at === null) {
        return;
      }
      // The narrowest comment holding the point; the first on a tie.
      let hit: { id: string; size: number } | null = null;
      for (const [id, m] of found) {
        if (m && at >= m.start && at < m.end && (!hit || m.end - m.start < hit.size)) {
          hit = { id, size: m.end - m.start };
        }
      }
      if (hit) {
        select(hit.id, false);
      }
    },

    isOpen: () => open && supported,
  };
}
