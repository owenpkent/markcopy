// Which `markcopy.*` settings a webview may write, and with what value. Pure, so
// the editors, their message parsers and the tests share one list. A webview is
// untrusted: an unchecked key would let it set `video.ffmpegPath`,
// `pdf.browserPath` or `tex.enginePath`, which the host later executes.

export const THEMES = ['auto', 'light', 'dark', 'green'];

const isTheme = (value: unknown): boolean => typeof value === 'string' && THEMES.includes(value);

/** True for the settings the video viewer's menus write, with a value of the right type. */
export function isViewerSetting(key: string, value: unknown): boolean {
  if (key === 'theme') {
    return isTheme(value);
  }
  if (key === 'video.volume') {
    return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100;
  }
  return (
    (key === 'video.loop' ||
      key === 'video.autoplay' ||
      key === 'video.review' ||
      key === 'video.meters') &&
    typeof value === 'boolean'
  );
}

/** The settings the audio viewer's menus write (src/webview/audio.ts): the theme, Loop, Autoplay, Show Tags and Audio Notes. */
export function isAudioSetting(key: string, value: unknown): boolean {
  if (key === 'theme') {
    return isTheme(value);
  }
  return (
    (key === 'audio.review' ||
      key === 'audio.loop' ||
      key === 'audio.autoplay' ||
      key === 'audio.showTags') &&
    typeof value === 'boolean'
  );
}

/** True for the one setting the GIF viewer's menus write, with a valid value. */
export function isGifSetting(key: string, value: unknown): boolean {
  return key === 'theme' && isViewerSetting(key, value);
}

export const STL_UP_AXES = ['z', 'y'];

/** The settings the STL viewer's menus write (src/webview/stl.ts): the theme and which axis is up. */
export function isStlSetting(key: string, value: unknown): boolean {
  if (key === 'stl.upAxis') {
    return typeof value === 'string' && STL_UP_AXES.includes(value);
  }
  return key === 'theme' && isTheme(value);
}

export const IMAGE_BACKGROUNDS = ['checkerboard', 'light', 'dark', 'theme'];

/** The settings the image viewer's menus write: the theme, the picture's backdrop and Image Notes. */
export function isImageSetting(key: string, value: unknown): boolean {
  if (key === 'image.review') {
    return typeof value === 'boolean';
  }
  if (key === 'image.background') {
    return typeof value === 'string' && IMAGE_BACKGROUNDS.includes(value);
  }
  return key === 'theme' && isTheme(value);
}

/** What `markcopy.export.openAfter` may be (src/afterExport.ts). */
export const EXPORT_OPEN_AFTER = ['defaultApp', 'vscode', 'ask', 'nothing'] as const;
export type ExportOpenAfter = (typeof EXPORT_OPEN_AFTER)[number];

/**
 * The settings the Markdown, CSV, spreadsheet, deck and Word previews' Preferences
 * menu writes (src/webview/main.ts, buildSettingsEntries): the theme, what to do
 * after an export, and five toggles.
 */
export function isPreviewSetting(key: string, value: unknown): boolean {
  if (key === 'theme') {
    return isTheme(value);
  }
  if (key === 'export.openAfter') {
    return EXPORT_OPEN_AFTER.some((known) => known === value);
  }
  return (
    (key === 'syncScroll' ||
      key === 'autoPreview' ||
      key === 'math' ||
      key === 'footnotes' ||
      key === 'wrapCode') &&
    typeof value === 'boolean'
  );
}

/** The one setting the PDF and LaTeX viewers' Theme menu writes (src/webview/pdf.ts). */
export function isPdfSetting(key: string, value: unknown): boolean {
  return key === 'theme' && isTheme(value);
}
