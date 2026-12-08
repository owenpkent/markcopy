import * as vscode from 'vscode';
import { revealInOs, openInDefaultApp } from './revealInOs';
import { join } from 'node:path';
import { getNonce } from './previewShell';
import { escapeAttr } from './escape';
import { applyMarkcopySetting } from './settingsScope';
import { parseVideoMessage } from './messages/video';
import { isViewerSetting } from './messages/settings';
import { ReviewSession, type ProbeInfo } from './videoReview';
import { canMeter, measureLevels, type MetersMessage } from './videoMeters';
import {
  audioCodecLabel,
  canRemux,
  codecLabel,
  ensureProxyDir,
  findFfmpeg,
  probeSource,
  proxyDir,
  proxyFileName,
  removeQuietly,
  silentAudio,
  TranscodeCancelled,
  transcode,
  type FfmpegTools,
  type SourceProbe,
} from './videoProxy';

// A read-only custom editor that plays QuickTime (.mov) and MP4 (.mp4/.m4v)
// files in a webview, with MarkCopy's copy actions on the current frame.
//
// The file is streamed, not loaded: unlike the PDF and STL editors, which read
// the whole file and base64 it through postMessage, this one hands the webview
// a resource URI and lets the <video> element pull ranges off disk as it plays.
// A video is one to three orders of magnitude larger than either of those, and
// the base64 round trip would cost several times the file's size in the
// extension host, where running out of memory takes the whole window with it.
// The theme values package.json allows for `markcopy.theme`.
// The allow-list lives with the message parsers; re-exported for the callers
// and tests that have always imported it from here.
export { isViewerSetting };

export class VideoEditorProvider implements vscode.CustomReadonlyEditorProvider {
  public static readonly viewType = 'markcopy.videoPreview';

  constructor(private readonly context: vscode.ExtensionContext) {}

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => undefined };
  }

  async resolveCustomEditor(
    document: vscode.CustomDocument,
    panel: vscode.WebviewPanel,
  ): Promise<void> {
    const webview = panel.webview;
    const mediaRoot = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    // The video's own folder has to be a resource root as well. Workspace
    // folders are roots by default, but a video opened from outside the
    // workspace (a Downloads folder, a drag onto the window) is the ordinary
    // case for this editor, and without its directory here the element would be
    // handed a URI the webview refuses to serve.
    const fileRoot = vscode.Uri.joinPath(document.uri, '..');
    // Where an ffmpeg-built proxy would go. Registered up front, before any
    // proxy exists, because this list is fixed at the moment the element asks
    // for a URI: a root added later would come too late for the file it is for.
    const proxyRoot = vscode.Uri.file(proxyDir());
    webview.options = {
      enableScripts: true,
      localResourceRoots: [mediaRoot, fileRoot, proxyRoot],
    };

    const nonce = getNonce();
    // Cache-bust the script/style so a rebuilt bundle always loads fresh: the
    // webview otherwise caches these by their (unchanged) resource URL.
    const asUri = (file: string) =>
      webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, file)).with({ query: `v=${nonce}` });
    const theme = vscode.workspace
      .getConfiguration('markcopy', document.uri)
      .get<string>('theme', 'auto');
    // Both addresses the element may ever play are written into the page here,
    // and the load message only says which of the two to use. The proxy's name
    // is decided now, before any encode, so the page can carry it: a URL that
    // arrives in a message would be a value a message could steer.
    const proxyPath = join(proxyDir(), proxyFileName(basename(document.uri)));
    webview.html = this.html(
      webview,
      asUri('video.js'),
      asUri('preview.css'),
      nonce,
      theme,
      webview.asWebviewUri(document.uri).toString(),
      webview.asWebviewUri(vscode.Uri.file(proxyPath)).toString(),
    );

    const proxy = new ProxySession(document.uri, proxyPath, webview, (built) =>
      this.sendLoad(webview, document.uri, built),
    );

    const review = new ReviewSession(document.uri, webview, () => proxy.reviewProbe());

    webview.onDidReceiveMessage(async (raw) => {
      const msg = parseVideoMessage(raw);
      if (!msg) {
        return;
      }
      switch (msg.type) {
        case 'ready':
          // A webview that reloads inside the same panel starts over from `ready`.
          // A copy already built for this panel is what it was playing, and the
          // sound copy in particular would not come back by itself: the original
          // would report `playable` again into a session that has already made
          // its one offer.
          await this.sendLoad(webview, document.uri, proxy.current);
          // Review mode follows the sidecar: one beside the video, or the setting.
          await review.onReady();
          // The channel meters: measured once per panel, re-sent to a reloaded page.
          void proxy.sendMeters();
          break;
        case 'revealInOS':
          revealInOs(document.uri);
          break;
        case 'saveFrame':
          await saveFrame(document.uri, msg.name, msg.data, webview);
          break;
        case 'openExternal':
          // The escape hatch for a codec VS Code's Chromium cannot decode
          // (ProRes, DNxHD, most HEVC), which is a common shape for a .mov.
          await openInDefaultApp(document.uri);
          break;
        case 'proxyRequest':
          // The element gave up on the file. Whether that is the end of the story
          // depends on things only the host can see: the setting, and ffmpeg.
          await proxy.offer();
          break;
        case 'playable':
          // The original file just loaded and plays. That is not the end of the
          // story for its sound: the picture can be fine while the soundtrack is
          // AAC, which this Chromium drops without an error. Only the host can
          // probe for that.
          await proxy.offerSound();
          break;
        case 'proxyStart':
          await proxy.build(msg.kind);
          break;
        case 'proxyCancel':
          proxy.cancel();
          break;
        case 'reviewEnable':
          await review.enable();
          break;
        case 'reviewCopy':
          await review.copy();
          break;
        case 'reviewAdd':
          // The edits carry data from the page, so the session checks each one with
          // its exported validator before it touches the file.
          await review.add(msg.raw);
          break;
        case 'reviewDelete':
          await review.delete(msg.raw);
          break;
        case 'reviewRestore':
          await review.restore(msg.raw);
          break;
        case 'updateSetting':
          // Persist a setting changed from the viewer's menu (theme, loop,
          // autoplay, volume, channel meters) at the scope where it is defined, matching the other
          // previews. Only the keys the menu can send are written: the message
          // comes from a webview, and an unchecked key would let it set
          // `video.ffmpegPath`, which the host later executes.
          await applyMarkcopySetting(msg.key, msg.value, document.uri);
          break;
      }
    });

    // Retint when markcopy.theme changes elsewhere (another preview's Theme
    // menu, or settings.json), matching src/pdfEditor.ts and src/stlEditor.ts.
    const themeListener = vscode.workspace.onDidChangeConfiguration((e) => {
      // The meters turn on and off at once, from this page's menu or settings.json.
      if (e.affectsConfiguration('markcopy.video.meters', document.uri)) {
        proxy.metersSettingChanged();
      }
      if (!e.affectsConfiguration('markcopy.theme', document.uri)) {
        return;
      }
      const value = vscode.workspace
        .getConfiguration('markcopy', document.uri)
        .get<string>('theme', 'auto');
      void webview.postMessage({ type: 'setTheme', value });
    });
    // Trusting the folder while the panel is open measures the meters at once.
    const trustListener = vscode.workspace.onDidGrantWorkspaceTrust(() => void proxy.sendMeters());
    panel.onDidDispose(() => {
      themeListener.dispose();
      trustListener.dispose();
      review.dispose();
      // The proxy is scratch, not an export: nothing offers to keep it, so the
      // panel closing is what it was scoped to.
      void proxy.dispose();
    });
  }

  /**
   * Point the webview at something playable and tell it what it is about to play.
   *
   * The message names the source (`file` or `proxy`) rather than carrying a URL:
   * both URLs are already in the page, written by `html()`.
   * `built` swaps the source for an ffmpeg proxy while leaving every other field
   * describing the original, because that is what the reader opened: the name in
   * the status line, the path its copy actions yield, and the size on disk are
   * all facts about their file, not about the scratch copy standing in for it.
   */
  private async sendLoad(
    webview: vscode.Webview,
    uri: vscode.Uri,
    built?: BuiltProxy,
  ): Promise<void> {
    // Only for the readout. A file that cannot be stat'd may still play, so a
    // failure here drops the size rather than the video.
    const size = await vscode.workspace.fs.stat(uri).then(
      (stat) => stat.size,
      () => 0,
    );
    // Read after the wait: a configuration is a snapshot, and one taken before it could
    // undo a change the page has been told of since (`setMeters`).
    const cfg = vscode.workspace.getConfiguration('markcopy', uri);
    void webview.postMessage({
      type: 'load',
      source: built ? 'proxy' : 'file',
      name: basename(uri),
      path: uri.fsPath,
      size,
      autoplay: cfg.get<boolean>('video.autoplay', false),
      loop: cfg.get<boolean>('video.loop', false),
      meters: cfg.get<boolean>('video.meters', true),
      volume: clampVolume(cfg.get<number>('video.volume', 100)),
      proxyNote: built?.note,
    });
  }

  private html(
    webview: vscode.Webview,
    scriptUri: vscode.Uri,
    styleUri: vscode.Uri,
    nonce: string,
    theme: string,
    fileSrc: string,
    proxySrc: string,
  ): string {
    const csp = [
      `default-src 'none'`,
      // media-src is what lets the <video> element load the file at all; blob:
      // is not used today but keeps a future in-memory source working.
      `media-src ${webview.cspSource} blob:`,
      `img-src ${webview.cspSource} blob: data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      // The bundle is a single entry point with no code splitting, so a bare
      // nonce is enough here (no 'strict-dynamic', unlike src/previewShell.ts).
      `script-src 'nonce-${nonce}'`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<link href="${styleUri}" rel="stylesheet" />
<title>MarkCopy Video Preview</title>
<style>
  /* Viewport background per markcopy.theme; 'auto' follows the VS Code theme.
     The palette matches media/preview.css so a forced theme looks the same
     across the Markdown, PDF, STL, and video previews. Video is letterboxed
     against it, so it stays deliberately dark by default: a white surround
     around a dark clip is the one thing a player should not do. */
  body.mc-video {
    --mc-video-bg: #1e1e1e;
    --mc-video-fg: var(--vscode-foreground);
    /* The layout from the bottom: the status line, the sound notice when it is up,
       then the control bar, then the stage. Fullscreen drops the status line. */
    --mc-status-h: 30px;
    --mc-bar-h: 44px;
  }
  body.mc-video.mc-fullscreen { --mc-status-h: 0px; }
  /* Auto keeps the dark surround under a light VS Code theme too, so the theme's own
     foreground (#3b3b3b in Light Modern, about 1.4:1 on #1e1e1e) cannot be used
     for the controls and readout drawn on it. VS Code's Dark Modern foreground
     reads at about 10:1 here, and still over 7:1 at the buttons' 0.8 opacity. */
  body.mc-video.vscode-light[data-mc-theme='auto'],
  body.mc-video.vscode-high-contrast-light[data-mc-theme='auto'] { --mc-video-fg: #cccccc; }
  body.mc-video[data-mc-theme='light'] { --mc-video-bg: #f6f8fa; --mc-video-fg: #1f2328; }
  body.mc-video[data-mc-theme='dark'] { --mc-video-bg: #0d1117; --mc-video-fg: #e6edf3; }
  body.mc-video[data-mc-theme='green'] { --mc-video-bg: #000000; --mc-video-fg: #33ff33; }

  html, body.mc-video {
    height: 100%;
    margin: 0;
    overflow: hidden;
    background: var(--mc-video-bg);
    color: var(--mc-video-fg);
    font-family: var(--vscode-font-family);
  }
  #mc-stage {
    position: fixed;
    /* --mc-notice-h is the sound notice's height, set by the webview while it is
       up, so the notice pushes the control bar up rather than covering it. */
    inset: 0 0 calc(var(--mc-status-h) + var(--mc-notice-h, 0px) + var(--mc-bar-h) + var(--mc-meters-h, 0px)) 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
    box-sizing: border-box;
  }
  /* The element is sized by the box, not the file: a 4K clip must not push the
     control bar off-screen, and a 240p one must not be blown up to fill it. */
  #mc-video { max-width: 100%; max-height: 100%; outline: none; }
  #mc-status {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    height: var(--mc-status-h);
    display: flex;
    align-items: center;
    padding: 0 12px;
    box-sizing: border-box;
    font-size: 11px;
    opacity: 0.75;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  body.mc-fullscreen #mc-status { display: none; }

  /* The control bar, built by src/webview/video.ts: play, the speaker, the time,
     the seek slider and fullscreen. It sits above the notice and the status line,
     and review mode's transport replaces it. Colours are the viewer's own tokens,
     so it reads in all four themes. */
  #mc-controls {
    position: fixed;
    left: 0;
    right: 0;
    bottom: calc(var(--mc-status-h) + var(--mc-notice-h, 0px));
    height: var(--mc-bar-h);
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 8px;
    box-sizing: border-box;
    color: var(--mc-video-fg);
  }
  #mc-controls[hidden], body.mc-review #mc-controls { display: none; }
  /* The channel meters, between the stage and the control bar. The webview sets
     --mc-meters-h once the levels arrive; review mode has its own layout and
     drops the strip, and an overlay (the stage hidden) hides it too. */
  #mc-meters {
    position: fixed;
    left: 12px;
    right: 12px;
    bottom: calc(var(--mc-status-h) + var(--mc-notice-h, 0px) + var(--mc-bar-h));
    border: 1px solid var(--mc-border);
    border-radius: 6px;
    background: var(--mc-pre-bg);
    user-select: none;
  }
  #mc-meters[title]:not([title='']) { cursor: pointer; }
  #mc-meters-canvas { display: block; width: 100%; }
  /* A capped strip scrolls its lanes; the clear-clip button stays at the corner. */
  .mc-meters-lanes { overflow-y: auto; }
  .mc-meters-reset {
    position: absolute; right: 8px; bottom: 3px; padding: 0 6px;
    font: 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; line-height: 14px;
    color: var(--mc-quote-fg); background: transparent; border: 1px solid var(--mc-border);
    border-radius: 4px; cursor: pointer;
  }
  .mc-meters-reset-armed { color: var(--mc-error-fg); border-color: var(--mc-error-fg); }
  .mc-meters-status {
    position: absolute; width: 1px; height: 1px; overflow: hidden;
    clip-path: inset(50%); white-space: nowrap;
  }
  #mc-meters-canvas[hidden], #mc-meters-note[hidden] { display: none; }
  #mc-meters-note { margin: 0; padding: 6px 12px; font-size: 12px; color: var(--mc-quote-fg); }
  #mc-meters[hidden], #mc-meters.mc-meters-collapsed, body.mc-review #mc-meters, #mc-stage[hidden] ~ #mc-meters { display: none; }
  body.mc-review { --mc-meters-h: 0px !important; }
  /* The time, the seek slider and the time left, one group that takes the room
     between the speaker and full screen. Both times always show. */
  .mc-video-scrub {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
  }
  .mc-video-time {
    flex: none;
    padding: 0 4px;
    font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  /* The seek bar's look (.mc-range) is in media/preview.css; here only its place.
     Its thumb is 12px wide, SEEK_THUMB in src/webview/video.ts. */
  .mc-video-seek {
    flex: 1 1 80px;
    min-width: 60px;
    height: 32px;
    margin: 0 4px;
  }
  /* The time left, a step quieter than the position. */
  .mc-video-remain { opacity: 0.7; }
  /* The speaker: a 32px mute button and a slider for the level. */
  .mc-video-volume { flex: 0 0 auto; display: flex; align-items: center; gap: 4px; }
  .mc-video-ctl {
    width: 32px;
    height: 32px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: inherit;
    background: none;
    border: 0;
    border-radius: 6px;
    opacity: 0.8;
    cursor: pointer;
  }
  .mc-video-ctl:hover { opacity: 1; background: color-mix(in srgb, currentColor 12%, transparent); }
  .mc-video-ctl:focus-visible { outline: 2px solid var(--mc-accent, #4493f8); outline-offset: -2px; opacity: 1; }
  .mc-video-volume-slider {
    width: 88px;
    height: 32px;
    margin: 0;
  }
  /* A narrow pane. One row needs about 500px before the seek slider is usable,
     and the bar cannot scroll (the page is overflow: hidden), so below that the
     slider and its two times take a row of their own over the buttons and the bar
     doubles in height. Narrower still, the volume slider goes (the speaker, the
     wheel and Up/Down remain), so play, the speaker and full screen always fit. */
  @media (max-width: 560px) {
    body.mc-video { --mc-bar-h: 76px; }
    #mc-controls { flex-wrap: wrap; align-content: center; row-gap: 0; }
    .mc-video-scrub { order: -1; flex: 1 0 100%; }
    .mc-video-seek { margin: 0 4px; height: 28px; }
    .mc-video-fullscreen { margin-left: auto; }
  }
  @media (max-width: 360px) { .mc-video-volume-slider { display: none; } }
  #mc-error {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    padding: 32px;
    text-align: center;
  }
  .mc-video-error-text { margin: 0; max-width: 44em; line-height: 1.5; font-size: 13px; }
  .mc-video-button {
    border: 1px solid var(--vscode-contrastBorder, transparent);
    border-radius: 4px;
    padding: 6px 14px;
    font-size: 13px;
    background: var(--vscode-button-background, #0969da);
    color: var(--vscode-button-foreground, #ffffff);
    cursor: pointer;
  }
  .mc-video-button:hover { background: var(--vscode-button-hoverBackground, #0a6ad1); }
  .mc-video-actions { display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; }

  /* The transcode's progress. Fixed width rather than a share of the viewport:
     a bar that resizes with the panel reads as motion, and this one is already
     moving for a reason. */
  .mc-video-progress {
    width: 260px;
    max-width: 80%;
    height: 4px;
    border-radius: 2px;
    overflow: hidden;
    /* A neutral track rather than a faded copy of the fill colour: opacity on
       the track would fade the fill inside it too, and mid-grey at this alpha
       reads as a groove against both the light and the dark viewport. */
    background: rgba(128, 128, 128, 0.35);
  }
  .mc-video-progress-fill {
    height: 100%;
    width: 0;
    background: var(--vscode-progressBar-background, #0969da);
    transition: width 120ms linear;
  }
  /* A container with no duration gives no percentage to show, so the bar paces
     instead of claiming a position it cannot compute. */
  .mc-video-progress-fill--waiting {
    width: 40%;
    animation: mc-video-pace 1.4s ease-in-out infinite;
  }
  @keyframes mc-video-pace {
    0% { transform: translateX(-100%); }
    100% { transform: translateX(250%); }
  }
  @media (prefers-reduced-motion: reduce) {
    .mc-video-progress-fill { transition: none; }
    .mc-video-progress-fill--waiting { animation: none; width: 100%; opacity: 0.5; }
  }

  /* Both boxes above set display:flex on an id selector, which outranks the
     user agent's [hidden] { display: none } and would leave the stage and the
     error overlay on screen together. The toast and the menu need no such rule:
     neither one sets a display. */
  #mc-stage[hidden], #mc-error[hidden] { display: none; }

  /* The sound-copy notice. A bar sitting on top of the status line, under the control bar, so it never
     hides the picture behind a blocking overlay. Colours come from VS Code's own
     widget tokens, which are defined for light, dark, and high-contrast themes
     alike; the fallbacks only matter outside VS Code. The top border picks up
     contrastBorder in high-contrast themes (unset elsewhere) so the bar stays
     distinct from the video behind it. */
  #mc-notice {
    position: fixed;
    left: 0;
    right: 0;
    bottom: var(--mc-status-h);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    padding: 8px 12px;
    box-sizing: border-box;
    font-size: 12px;
    line-height: 1.4;
    background: var(--vscode-editorWidget-background, #252526);
    color: var(--vscode-editorWidget-foreground, var(--vscode-foreground, #cccccc));
    border-top: 1px solid var(--vscode-contrastBorder, var(--vscode-editorWidget-border, transparent));
  }
  #mc-notice[hidden] { display: none; }
  .mc-video-notice-text { margin: 0; flex: 1 1 24em; }
  .mc-video-notice .mc-video-actions { justify-content: flex-start; gap: 8px; }
  .mc-video-notice .mc-video-button { padding: 3px 10px; font-size: 12px; }
  .mc-video-notice .mc-video-progress { flex: 0 0 160px; width: 160px; }
</style>
</head>
<body class="mc-video" data-mc-theme="${theme}" data-mc-src="${escapeAttr(fileSrc)}" data-mc-proxy-src="${escapeAttr(proxySrc)}" data-vscode-context='{"preventDefaultContextMenuItems":true}'>
  <div id="mc-stage" hidden>
    <video id="mc-video" playsinline preload="metadata"></video>
  </div>
  <div id="mc-error" hidden></div>
  <div id="mc-notice" class="mc-video-notice" role="status" hidden></div>
  <div id="mc-status"></div>
  <div id="mc-menu" class="mc-menu" role="menu" hidden></div>
  <div id="mc-toast" class="mc-toast" hidden></div>
  <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

/**
 * Which of the two things the ffmpeg session can build.
 *
 * `picture` rescues a file the element refused outright, so the webview shows its
 * blocking overlay. `sound` is for a file that already plays but is silent: the
 * picture is copied, the webview keeps playing the original meanwhile, and every
 * message is scoped so it lands in a notice bar instead of the overlay.
 */
type ProxyKind = 'picture' | 'sound';

/** A finished proxy: where it is, and how the status line should describe it. */
interface BuiltProxy {
  path: string;
  note: string;
}

// How often the encode's position is pushed to the webview. ffmpeg reports about
// twice a second; a 4K master reports just as often and would otherwise fill the
// message channel with numbers nobody can read that fast.
const PROGRESS_INTERVAL_MS = 250;

/**
 * One panel's attempt to make an unplayable file playable.
 *
 * Owns everything with a lifetime: the running ffmpeg, the file it is writing,
 * and the reader's place in the conversation about it. All of that is scoped to
 * the panel, which is why it is an object per panel rather than module state.
 */
class ProxySession {
  private abort: AbortController | undefined;
  private built: BuiltProxy | undefined;
  private running = false;
  // Set by dispose. An encode that lands in the same tick as the panel closing
  // has a finished proxy and nowhere to play it, and must not keep the file.
  private disposed = false;
  // Both looked up once and kept for the panel's life. Under `auto`, `offer`
  // hands straight over to `build`, and without these the PATH walk and the
  // ffprobe run would each happen twice for one transcode. The probe is also
  // what lets a cancelled encode come back offering to build the same named
  // codec, rather than falling back to the generic message.
  private tools: FfmpegTools | undefined;
  /** The `video.ffmpegPath` value `tools` was found with. */
  private toolsFor = '';
  private probed: Promise<SourceProbe> | undefined;
  // The sound offer is made at most once per panel, so a webview that reports
  // `playable` again (a reload, a second load) cannot nag after a Dismiss.
  private soundOffered = false;
  // The channel meter pass: one per panel, its result kept for a reloaded page.
  private meterAbort: AbortController | undefined;
  private meters: MetersMessage | undefined;
  /** Whether the page was told meters need trust, so granting it must take that note down. */
  private untrustedNoted = false;

  constructor(
    private readonly source: vscode.Uri,
    /** Where the proxy goes when built. Fixed per panel, so the page can name it up front. */
    private readonly output: string,
    private readonly webview: vscode.Webview,
    private readonly play: (built: BuiltProxy) => Promise<void>,
  ) {}

  /**
   * Answer the viewer's question: can this file be rescued, and should we?
   *
   * Under `auto` this goes straight on to the encode. The setting exists because
   * "straight on" is the wrong default for someone whose folder is 4K camera
   * masters, where the honest answer is a dialogue rather than a ten-minute
   * spinner they did not ask for.
   */
  async offer(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('markcopy', this.source);
    const mode = cfg.get<string>('video.transcode', 'auto');
    if (mode === 'off' || !vscode.workspace.isTrusted) {
      this.post({ state: 'unavailable', reason: 'disabled' });
      return;
    }
    const tools = await this.find(cfg);
    if (!tools) {
      this.post({ state: 'unavailable', reason: 'missing' });
      return;
    }
    if (mode === 'ask') {
      // Probe first, so the offer can name the codec rather than describe the
      // whole family of things it might be.
      this.post(this.askMessage(await this.probe(tools.ffprobe)));
      return;
    }
    await this.build();
  }

  /**
   * The original plays, but does it make a sound?
   *
   * Chromium here cannot decode AAC, so the ordinary mp4 plays silently with no
   * error to trigger `offer`. None of that is visible to the webview, so it just
   * reports the file as playable and the host decides. Silent on every branch
   * that cannot be sure: without ffprobe the codec is unknown, and a notice that
   * may be wrong is worse than none.
   */
  async offerSound(): Promise<void> {
    if (this.soundOffered || this.built || this.running || this.disposed) {
      return;
    }
    const cfg = vscode.workspace.getConfiguration('markcopy', this.source);
    const mode = cfg.get<string>('video.transcode', 'auto');
    if (mode === 'off') {
      return;
    }
    const tools = await this.find(cfg);
    if (!tools) {
      return;
    }
    const probe = await this.probe(tools.ffprobe);
    if (!silentAudio(probe) || this.disposed || this.soundOffered) {
      return;
    }
    this.soundOffered = true;
    if (mode === 'ask') {
      this.post({ state: 'soundAsk', codec: audioCodecLabel(probe) }, 'sound');
      return;
    }
    await this.build('sound');
  }

  /**
   * The video's average frame rate and duration for review mode, 0 where they
   * cannot be known. Unlike `offerSound` this probes even when `video.transcode`
   * is `off`, because neither has anything to do with transcoding; it still needs
   * ffmpeg. Shares the cached probe, so it never costs a second ffprobe run.
   */
  async reviewProbe(): Promise<ProbeInfo> {
    const tools = await this.find(vscode.workspace.getConfiguration('markcopy', this.source));
    if (!tools) {
      return { fps: 0, durationSec: 0 };
    }
    const probe = await this.probe(tools.ffprobe);
    return { fps: probe.avgFrameRate, durationSec: probe.durationSec };
  }

  /** Encode the proxy, reporting progress, and play it when it lands. */
  async build(kind: ProxyKind = 'picture'): Promise<void> {
    if (this.running) {
      return;
    }
    if (this.built) {
      // Already have one; a second press is a request to watch it, not to spend
      // the encode again.
      await this.play(this.built);
      return;
    }

    const cfg = vscode.workspace.getConfiguration('markcopy', this.source);
    const tools = await this.find(cfg);
    if (!tools) {
      // A missing ffmpeg is only worth a message when the picture is stuck on it.
      // The sound path never gets here without having found one, but the
      // notice's button can outlive an uninstall.
      if (kind === 'picture') {
        this.post({ state: 'unavailable', reason: 'missing' });
      }
      return;
    }

    this.running = true;
    this.abort = new AbortController();
    const abort = this.abort;
    // Named out here so the cleanup below can reach it: a cancelled or failed
    // encode has already written part of this file.
    let output: string | undefined;
    // What to tell the webview once the cleanup has settled. Posted from the
    // `finally` rather than the `catch` because the offer invites a retry, and a
    // retry writes the same path: an offer made before the cancelled attempt's
    // removal finished would have its own copy deleted by that removal.
    let afterCleanup: (() => void) | undefined;
    try {
      const probe = await this.probe(tools.ffprobe);
      this.post({ state: 'running', seconds: 0, durationSec: probe.durationSec }, kind);

      await ensureProxyDir();
      output = this.output;

      let lastPost = 0;
      await transcode({
        ffmpeg: tools.ffmpeg,
        input: this.source.fsPath,
        output,
        probe,
        copyVideo: kind === 'sound',
        signal: abort.signal,
        onProgress: (seconds) => {
          const now = Date.now();
          if (now - lastPost < PROGRESS_INTERVAL_MS) {
            return;
          }
          lastPost = now;
          this.post({ state: 'running', seconds, durationSec: probe.durationSec }, kind);
        },
      });

      if (this.disposed) {
        // The panel went while ffmpeg was working. There is no webview left to
        // play this, so leave it unclaimed and let the cleanup below take it.
        return;
      }
      this.built = {
        path: output,
        // Said in the status line for as long as the proxy is on screen. The
        // checkerboard half matters more than it looks: a frame grabbed from a
        // composited proxy has the board baked into it, and the reader has to
        // know that before pasting it into a bug report.
        note:
          kind === 'sound'
            ? 'ffmpeg copy · sound re-encoded to MP3'
            : canRemux(probe, basename(this.source))
              ? 'ffmpeg copy · repackaged as MP4'
              : probe.hasAlpha
                ? 'ffmpeg preview copy · alpha on checkerboard'
                : 'ffmpeg preview copy',
      };
      await this.play(this.built);
    } catch (err) {
      if (err instanceof TranscodeCancelled) {
        // Back to the offer rather than to an error: the reader stopped this,
        // and may well want it again once they know how long it takes. The
        // probe is already in hand, so the offer still names the codec.
        const probe = await this.probe(tools.ffprobe);
        afterCleanup = () => {
          if (kind === 'sound') {
            this.post({ state: 'soundAsk', codec: audioCodecLabel(probe) }, 'sound');
          } else {
            this.post(this.askMessage(probe));
          }
        };
      } else {
        const detail = err instanceof Error ? err.message : String(err);
        afterCleanup = () => this.post({ state: 'failed', detail }, kind);
      }
    } finally {
      // Anything written but never claimed is scratch nothing will ever come
      // looking for: a cancelled encode, a failed one, or one whose panel closed
      // underneath it. Left here it would sit in the temp directory forever,
      // and a cancelled 4K master is not a small thing to leave behind.
      // `transcode` settles only once ffmpeg has actually exited, so by now the
      // file is no longer open and Windows will let go of it.
      if (output !== undefined && this.built?.path !== output) {
        await removeQuietly(output);
      }
      // The lock opens only now. Every build of this panel writes the same path,
      // so a retry let in before the removal settled would be writing the file
      // the removal is about to delete.
      this.running = false;
      this.abort = undefined;
      afterCleanup?.();
    }
  }

  /**
   * The offer for the picture path.
   *
   * `remux` says the build will be a stream copy, which the webview combines with
   * the file's extension to tell a container problem (an H.264 .mkv) from a codec
   * one. The host cannot word that itself: the same flag on an .mp4 means the
   * file is broken in some other way, and promising a repackage there would be
   * wrong.
   */
  private askMessage(probe: SourceProbe): Record<string, unknown> {
    return {
      state: 'ask',
      codec: codecLabel(probe),
      remux: canRemux(probe, basename(this.source)),
    };
  }

  /** The copy this panel has finished building, if any. */
  get current(): BuiltProxy | undefined {
    return this.built;
  }

  cancel(): void {
    this.abort?.abort();
  }

  /** `markcopy.video.meters` changed: tell the page, and measure or stop measuring. */
  metersSettingChanged(): void {
    const value = vscode.workspace
      .getConfiguration('markcopy', this.source)
      .get<boolean>('video.meters', true);
    void this.webview.postMessage({ type: 'setMeters', value });
    if (value) {
      void this.sendMeters();
    } else if (!this.meters) {
      // Forgotten as well as stopped, so turning the meters back on starts a new pass.
      this.meterAbort?.abort();
      this.meterAbort = undefined;
    }
  }

  /**
   * Post the channel meter levels, measuring them first if this panel has not.
   * Silent on every failure (no ffmpeg, an untrusted workspace, no audio track,
   * the setting off, a decode error): the page simply shows no meters.
   */
  async sendMeters(): Promise<void> {
    // The setting is read first: a reloaded page must not get cached levels once it is off.
    const cfg = vscode.workspace.getConfiguration('markcopy', this.source);
    if (vscode.workspace.isTrusted && this.untrustedNoted) {
      // Trust came after the note went up. Take it down first, even with the setting
      // off or a file with no levels: it needs no measurement.
      this.untrustedNoted = false;
      void this.webview.postMessage({ type: 'metersTrusted' });
    }
    if (!cfg.get<boolean>('video.meters', true) || this.source.scheme !== 'file') {
      return;
    }
    if (this.meters) {
      void this.webview.postMessage(this.meters);
      return;
    }
    if (this.meterAbort) {
      // Already measuring; the result is posted when it lands.
      return;
    }
    if (!vscode.workspace.isTrusted) {
      this.untrustedNoted = true;
      // The one silent failure worth a word: everything else (no ffmpeg, no audio)
      // is the file's or the machine's, but this one the reader can fix with a click.
      // Granting trust calls this again, which replaces the note with the meters.
      void this.webview.postMessage({ type: 'metersUntrusted' });
      return;
    }
    const abort = new AbortController();
    this.meterAbort = abort;
    // Asked after each wait, so a pass called off meanwhile starts no further tool.
    const calledOff = (): boolean => this.disposed || abort.signal.aborted;
    try {
      const tools = await this.find(cfg);
      if (!tools || calledOff()) {
        return;
      }
      const probe = await this.probe(tools.ffprobe);
      if (
        !probe.hasAudio ||
        !canMeter(probe.audioChannels, probe.audioSampleRate, probe.audioLeadSec) ||
        calledOff()
      ) {
        return;
      }
      const message = await measureLevels(
        tools.ffmpeg,
        this.source.fsPath,
        probe.audioChannels ?? 0,
        probe.audioSampleRate ?? 0,
        abort.signal,
        undefined,
        { leadSec: probe.audioLeadSec, layout: probe.audioLayout },
      );
      if (this.disposed) {
        return;
      }
      this.meters = message;
      // The setting may have been turned off while ffmpeg ran; a page that reloaded in
      // the meantime must not get the strip back. The levels stay cached for a re-enable.
      if (
        vscode.workspace
          .getConfiguration('markcopy', this.source)
          .get<boolean>('video.meters', true)
      ) {
        void this.webview.postMessage(message);
      }
    } catch {
      // No meters for this file; playback is unaffected.
    } finally {
      if (this.meterAbort === abort && !this.meters) {
        this.meterAbort = undefined;
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.abort?.abort();
    this.meterAbort?.abort();
    if (this.built) {
      await removeQuietly(this.built.path);
      this.built = undefined;
    }
  }

  /**
   * The ffmpeg for this panel, found once per value of `video.ffmpegPath`.
   *
   * Only a successful lookup sticks. A failed one is deliberately not
   * remembered: "no ffmpeg" is the answer most likely to stop being true while
   * the panel is open, because the message the reader is looking at is the one
   * telling them to go and install it.
   */
  private async find(cfg: vscode.WorkspaceConfiguration): Promise<FfmpegTools | undefined> {
    // Never launch an external tool from an untrusted workspace.
    if (!vscode.workspace.isTrusted) {
      return undefined;
    }
    const configured = cfg.get<string>('video.ffmpegPath', '');
    if (this.tools && configured !== this.toolsFor) {
      // The setting changed while the panel was open: the old executable (and
      // the probe it produced) no longer answers for the new one.
      this.tools = undefined;
      this.probed = undefined;
    }
    if (!this.tools) {
      this.tools = await findFfmpeg(configured);
      this.toolsFor = configured;
    }
    return this.tools;
  }

  /**
   * What the source is, or a blank answer.
   *
   * A probe that fails is not a reason to refuse the encode: every field it
   * yields is an optimisation (the codec in the message, the total behind the
   * percentage, the checkerboard behind an alpha channel), and `transcodeArgs`
   * already treats an empty probe as "take the plain path".
   */
  private probe(ffprobe: string): Promise<SourceProbe> {
    // The promise is the cache, so two callers racing (the sound check and the
    // review frame rate) share one ffprobe run.
    this.probed ??= probeSource(ffprobe, this.source.fsPath).catch(() => ({
      durationSec: 0,
      width: 0,
      height: 0,
      frameRate: 0,
      avgFrameRate: 0,
      hasAlpha: false,
      hasAudio: false,
      audioCodec: '',
      audioChannels: 0,
      audioSampleRate: 0,
      codec: '',
      profile: '',
    }));
    return this.probed;
  }

  /**
   * `scope: 'sound'` is what keeps a sound build's messages out of the blocking
   * overlay: the webview routes on it, so the picture it is still playing is
   * never hidden behind a progress screen for a file that was fine all along.
   */
  private post(msg: Record<string, unknown>, kind: ProxyKind = 'picture'): void {
    void this.webview.postMessage({
      type: 'proxy',
      ...msg,
      ...(kind === 'sound' ? { scope: 'sound' } : {}),
    });
  }
}

// Write a grabbed frame wherever the reader points the save dialog, defaulting
// to the video's own folder.
export async function saveFrame(
  videoUri: vscode.Uri,
  name: unknown,
  data: unknown,
  webview: vscode.Webview,
): Promise<void> {
  if (typeof data !== 'string' || !data) {
    return;
  }
  const fileName = typeof name === 'string' && name ? name : 'frame.png';
  const target = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.joinPath(videoUri, '..', fileName),
    filters: { 'PNG image': ['png'] },
  });
  if (!target) {
    return; // cancelled
  }
  try {
    await vscode.workspace.fs.writeFile(target, Buffer.from(data, 'base64'));
    void webview.postMessage({ type: 'toast', message: 'Frame saved' });
  } catch (err) {
    void vscode.window.showErrorMessage(`MarkCopy: could not save the frame (${String(err)}).`);
  }
}

export function basename(uri: vscode.Uri): string {
  const p = uri.path;
  return p.substring(p.lastIndexOf('/') + 1);
}

/**
 * The markcopy.video.volume setting as a whole percentage. settings.json is
 * hand-editable, so a value outside the schema (a string, 150, 0.5) is mapped
 * back into range rather than handed to the page, where `video.volume` throws
 * on anything outside 0 to 1.
 */
export function clampVolume(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 100;
  }
  return Math.min(100, Math.max(0, Math.round(value)));
}
