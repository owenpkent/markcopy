// The checks a video-review message from the webview must pass before the host
// acts on it. Pure, so they can be unit-tested and fuzzed without `vscode`.
import type { ImageReviewWebviewMessage } from './imageProtocol';
import type { AudioReviewAddMessage, ReviewWebviewMessage } from './protocol';

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const isString = (v: unknown): v is string => typeof v === 'string';
export const isUnit = (v: unknown): boolean => isNumber(v) && v >= 0 && v <= 1;
export const isPair = (v: unknown): boolean =>
  Array.isArray(v) && v.length === 2 && v.every(isUnit);

/**
 * `[x, y, w, h]` as the schema and the kit's `validate` read it: four numbers in
 * 0..1, a positive size, and inside the picture (1e-9 of slack on the far edges).
 */
export const isRegion = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.length === 4 &&
  v.every(isUnit) &&
  (v[2] as number) > 0 &&
  (v[3] as number) > 0 &&
  (v[0] as number) + (v[2] as number) <= 1 + 1e-9 &&
  (v[1] as number) + (v[3] as number) <= 1 + 1e-9;

/** Longest note text a page may send. */
export const MAX_NOTE_TEXT = 10_000;

/** What the validators check times against. `durationSec` is absent when unknown. */
export interface ReviewBounds {
  durationSec?: number;
  fps: number;
}

type AddMessage = Extract<ReviewWebviewMessage, { type: 'reviewAdd' }>;
type DeleteMessage = Extract<ReviewWebviewMessage, { type: 'reviewDelete' }>;
type RestoreMessage = Extract<ReviewWebviewMessage, { type: 'reviewRestore' }>;

/**
 * A key outside `allowed`: the messages come from a page, so extra fields are refused.
 * Compare the answer with undefined: a key can be the empty string.
 */
const extraKey = (msg: Record<string, unknown>, allowed: string[]) =>
  Object.keys(msg).find((k) => !allowed.includes(k));

/** Why a `reviewAdd` is refused, or null when it is fine. */
export function reviewAddError(msg: unknown, bounds: ReviewBounds): string | null {
  if (!isObject(msg)) {
    return 'That note is not valid';
  }
  const extra = extraKey(msg, ['type', 'at', 'out', 'text', 'point']);
  if (extra !== undefined) {
    return `That note has an unexpected field "${extra}"`;
  }
  if (!isNumber(msg.at) || msg.at < 0) {
    return 'The note time must be a number of seconds, 0 or more';
  }
  const hasOut = msg.out !== undefined;
  if (hasOut && (!isNumber(msg.out) || msg.out <= msg.at)) {
    return 'The range end must be after its start';
  }
  if (msg.point !== undefined && !isPair(msg.point)) {
    return 'The pin must be two numbers from 0 to 1';
  }
  if (!isString(msg.text) || msg.text.length > MAX_NOTE_TEXT) {
    return `The note text must be ${MAX_NOTE_TEXT.toLocaleString('en-US')} characters or fewer`;
  }
  // One frame of slack, because the last frame starts a frame before the duration.
  const limit =
    bounds.durationSec !== undefined && bounds.durationSec > 0
      ? bounds.durationSec + 1 / bounds.fps
      : Infinity;
  if (msg.at > limit || (hasOut && (msg.out as number) > limit)) {
    return 'That time is past the end of the video';
  }
  return null;
}

export function isReviewAdd(msg: unknown, bounds: ReviewBounds): msg is AddMessage {
  return reviewAddError(msg, bounds) === null;
}

const knownId = (id: unknown, ids: readonly string[]): id is string =>
  isString(id) && ids.includes(id);

export function isReviewDelete(msg: unknown, ids: readonly string[]): msg is DeleteMessage {
  return isObject(msg) && extraKey(msg, ['type', 'id']) === undefined && knownId(msg.id, ids);
}

export function isReviewRestore(msg: unknown): msg is RestoreMessage {
  return isObject(msg) && extraKey(msg, ['type']) === undefined;
}

type ImageAddMessage = Extract<ImageReviewWebviewMessage, { type: 'reviewAdd' }>;

/** Why an image `reviewAdd` is refused, or null when it is fine. Strict about extra keys. */
export function imageReviewAddError(msg: unknown): string | null {
  if (!isObject(msg)) {
    return 'That note is not valid';
  }
  const extra = extraKey(msg, ['type', 'text', 'point', 'region']);
  if (extra !== undefined) {
    return `That note has an unexpected field "${extra}"`;
  }
  if (msg.point !== undefined && msg.region !== undefined) {
    return 'A note has a pin or an area, not both';
  }
  if (msg.point !== undefined && !isPair(msg.point)) {
    return 'The pin must be two numbers from 0 to 1';
  }
  if (msg.region !== undefined && !isRegion(msg.region)) {
    return 'The area must be four numbers from 0 to 1, with a size above 0, inside the picture';
  }
  if (!isString(msg.text) || msg.text.length > MAX_NOTE_TEXT) {
    return `The note text must be ${MAX_NOTE_TEXT.toLocaleString('en-US')} characters or fewer`;
  }
  return null;
}

export function isImageReviewAdd(msg: unknown): msg is ImageAddMessage {
  return imageReviewAddError(msg) === null;
}

/**
 * Why an audio `reviewAdd` is refused, or null when it is fine. A time in seconds
 * (0 or more), an optional end after it, and the text; no pin, area, drawing or
 * render target (the kit's audio sidecar has none). `durationSec` is the file's
 * length when the host knows it; without it there is no upper bound.
 */
export function audioReviewAddError(msg: unknown, durationSec?: number): string | null {
  if (!isObject(msg)) {
    return 'That note is not valid';
  }
  const extra = extraKey(msg, ['type', 'at', 'out', 'text']);
  if (extra !== undefined) {
    return `That note has an unexpected field "${extra}"`;
  }
  if (!isNumber(msg.at) || msg.at < 0) {
    return 'The note time must be a number of seconds, 0 or more';
  }
  const hasOut = msg.out !== undefined;
  if (hasOut && (!isNumber(msg.out) || msg.out <= msg.at)) {
    return 'The range end must be after its start';
  }
  if (!isString(msg.text) || msg.text.length > MAX_NOTE_TEXT) {
    return `The note text must be ${MAX_NOTE_TEXT.toLocaleString('en-US')} characters or fewer`;
  }
  if (
    durationSec !== undefined &&
    durationSec > 0 &&
    (msg.at > durationSec || (hasOut && (msg.out as number) > durationSec))
  ) {
    return 'That time is past the end of the audio';
  }
  return null;
}

export function isAudioReviewAdd(msg: unknown, durationSec?: number): msg is AudioReviewAddMessage {
  return audioReviewAddError(msg, durationSec) === null;
}

/** Longest quoted text (`exact`) a Markdown comment may carry. */
export const MAX_QUOTE_EXACT = 4096;
/** Longest `prefix` or `suffix`; the format asks for about 32, so this is generous. */
export const MAX_QUOTE_CONTEXT = 256;
/** Most comments one document's sidecar may hold, and the largest sidecar read (bytes). */
export const MAX_TEXT_NOTES = 1000;
export const MAX_TEXT_SIDECAR_BYTES = 1024 * 1024;
/** The largest line number a comment may name; far past any document the preview renders. */
export const MAX_LINE = 10_000_000;

/** Why a quote is refused, or null: strings only, `exact` set, nothing else. */
function quoteProblem(quote: unknown): string | null {
  if (!isObject(quote)) {
    return 'The comment needs the text it is about';
  }
  const extra = extraKey(quote, ['exact', 'prefix', 'suffix']);
  if (extra !== undefined) {
    return `The quote has an unexpected field "${extra}"`;
  }
  if (!isString(quote.exact) || quote.exact === '') {
    return 'The comment needs the text it is about';
  }
  if (quote.exact.length > MAX_QUOTE_EXACT) {
    return `The commented text must be ${MAX_QUOTE_EXACT.toLocaleString('en-US')} characters or fewer`;
  }
  for (const key of ['prefix', 'suffix']) {
    const v = quote[key];
    if (v !== undefined && (!isString(v) || v.length > MAX_QUOTE_CONTEXT)) {
      return `The text around the comment must be ${MAX_QUOTE_CONTEXT} characters or fewer`;
    }
  }
  return null;
}

/**
 * Why a Markdown comment `reviewAdd` is refused, or null when it is fine: the text
 * of the note, the quote (`exact`, and `prefix` and `suffix` when there is context)
 * and optional source `lines` (`[first, last]`, whole numbers from 1, last not before
 * first). The host parser has already taken `docKey` off.
 */
export function textReviewAddError(msg: unknown): string | null {
  if (!isObject(msg)) {
    return 'That comment is not valid';
  }
  const extra = extraKey(msg, ['type', 'text', 'quote', 'lines']);
  if (extra !== undefined) {
    return `That comment has an unexpected field "${extra}"`;
  }
  const bad = quoteProblem(msg.quote);
  if (bad) {
    return bad;
  }
  if (msg.lines !== undefined) {
    const l = msg.lines;
    const ok =
      Array.isArray(l) &&
      l.length === 2 &&
      l.every((v) => isNumber(v) && Number.isInteger(v) && v >= 1 && v <= MAX_LINE) &&
      (l[1] as number) >= (l[0] as number);
    if (!ok) {
      return 'The source lines must be two whole numbers, first and last, from 1';
    }
  }
  if (!isString(msg.text) || msg.text.length > MAX_NOTE_TEXT) {
    return `The note text must be ${MAX_NOTE_TEXT.toLocaleString('en-US')} characters or fewer`;
  }
  return null;
}

/**
 * Why a Markdown comment `reviewUpdate` is refused, or null when it is fine: the id of a
 * note in the file, and `done` (a boolean) and/or `text` (at most 10,000 characters)
 * and nothing else. The host parser has already taken `docKey` off.
 */
export function textReviewUpdateError(msg: unknown, ids: readonly string[]): string | null {
  if (!isObject(msg)) {
    return 'That change is not valid';
  }
  const extra = extraKey(msg, ['type', 'id', 'done', 'text']);
  if (extra !== undefined) {
    return `That change has an unexpected field "${extra}"`;
  }
  if (!knownId(msg.id, ids)) {
    return 'That comment is no longer in the notes file';
  }
  if (msg.done === undefined && msg.text === undefined) {
    return 'That change names nothing to change';
  }
  if (msg.done !== undefined && typeof msg.done !== 'boolean') {
    return 'Done must be true or false';
  }
  if (msg.text !== undefined && (!isString(msg.text) || msg.text.length > MAX_NOTE_TEXT)) {
    return `The note text must be ${MAX_NOTE_TEXT.toLocaleString('en-US')} characters or fewer`;
  }
  return null;
}
