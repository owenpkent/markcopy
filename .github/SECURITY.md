# Security

## Dependency monitoring

Dependabot security alerts and automatic security update pull requests are enabled.
Weekly version updates are configured in `dependabot.yml`, with compatibility
exclusions for dependencies tied to the project's Node and VS Code versions.

CodeQL (`codeql.yml`) analyses the TypeScript sources with the `security-extended` suite on
pushes to main, pull requests and weekly. Findings appear under the repository's Security
tab (Code scanning). Generated bundles and vendored assets are excluded in
`.github/codeql/codeql-config.yml`.

`npm audit` is clean as of the move to `@vscode/vsce` 4 and `ovsx` 1.3 on Node 22,
and again after `ovsx` 1.4 and jsdom 31 (2026-11-12), and after Vite 8.4.4, the patched
semver releases, `ovsx` 1.5 and jsdom 31.3 (2026-12-17), and after es-toolkit 1.54.0
(2026-12-23).
That removed the only advisory with no fixed release, `braces`
(GHSA-vfj7-8cjw-p6xm), which vsce 3 reached through `secretlint`, `globby`,
`fast-glob` and `micromatch` and which `ovsx` 1.2 pulled in again through its
nested vsce 3. None of that chain was ever bundled into the extension. Check
`npm audit` again after any dependency change.

Every GitHub Action in the workflows is pinned by full commit SHA with its version in a trailing comment, so a moved tag cannot change what CI runs. Dependabot's `github-actions` ecosystem opens weekly pull requests that update the SHA and the comment together. The `github/codeql-action` steps are grouped into one pull request, because `init` and `analyze` must run the same CodeQL version.

The root `package.json` override for `@azure/msal-node`, which `@vscode/vsce` pulls
in through `@azure/identity`, moves it from 6 to 7 to fix
[GHSA-xcx6-jx8p-x3h5](https://github.com/advisories/GHSA-xcx6-jx8p-x3h5) in MSAL's
authorization code flow. Every released `@azure/identity` still declares
`msal-node ^6`, but both majors share the same `msal-common` 16 core. The override
was checked by packaging a VSIX and by requesting a token through
`ClientSecretCredential`, which reached Entra ID and failed cleanly with invalid
credentials. Publishing with `--azure-credential` is not exercised, because releases
use tokenless trusted publishing (`vsce publish --oidc`), with a personal access token only
as the manual fallback (see [RELEASING](../docs/RELEASING.md)).
It is a root override rather than one scoped under `@vscode/vsce` because npm 10,
which CI uses, rejects the scoped form during `npm ci` as out of sync with the
lockfile. Remove this override when `@azure/identity` accepts a patched `msal-node`.

The root `package.json` override for `minimatch` moves every copy in the
development tree (under `@vscode/vsce`, ESLint, Mocha, and `@vscode/test-cli`)
from 9 and 10 to 11 to fix
[GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), a
denial of service through globparts amplification. It is checked by the full
unit and integration suites and by confirming that `vsce ls` packages the same file
list, since `vsce` uses `minimatch` to apply `.vscodeignore`. Its floor is 11.0.31,
past [GHSA-cf2h-pxjq-68xw](https://github.com/advisories/GHSA-cf2h-pxjq-68xw),
[GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4),
[GHSA-hqmv-qgp3-jx75](https://github.com/advisories/GHSA-hqmv-qgp3-jx75) and
[GHSA-p9q2-3w37-w9wr](https://github.com/advisories/GHSA-p9q2-3w37-w9wr) (superlinear
compile time in `mergeRows`, fixed in 11.0.25). Remove this
override once those packages depend on a patched `minimatch` 11 themselves.

The root `package.json` override for `glob` moves the 13 copies under
`@vscode/test-cli` (its own, Mocha 12's, and `c8` through `test-exclude`)
to 15. glob 14 fixed
[GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4), an
AbortSignal cancellation bypass, and by 14.0.7
[GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c) (`ignore`
patterns without the brace expansion limit). The floor is 15.0.5, past
[GHSA-ph72-6qx5-m2gq](https://github.com/advisories/GHSA-ph72-6qx5-m2gq) (with
`includeChildMatches: false`, an `ignore` pattern built from an unescaped directory name),
for which the advisory lists no patched 14 release. 15.0.5 is also outside the ranges of
[GHSA-hp5p-9wvv-f553](https://github.com/advisories/GHSA-hp5p-9wvv-f553) and
[GHSA-c2rc-mfgr-7g6v](https://github.com/advisories/GHSA-c2rc-mfgr-7g6v) (an absolute
`ignore` pattern dropped for some `root` paths), which are fixed in 14.0.8 and 15.0.1, and in
14.0.9 and 15.0.3. glob 15 requires
`minimatch` 11.0.31, which the override above already supplies, and Node 20 or later. Mocha and
`test-exclude` can still use `require('glob')`: Node gives them the ES module build where it can
load one with `require`, and the CommonJS build otherwise. The integration
suite still discovers and runs every test file through the CLI. Remove this override when `@vscode/test-cli` resolves a
patched `glob` on its own.

The root `package.json` override for `tar` moves the copy that `cmake-js` pulls in
for `@jazzer.js/core` (the fuzzing toolchain) from 7 to 8. tar 7 has many
extraction advisories, among them symlink containment bypasses and PAX header
injection such as [GHSA-mpg7-vg3p-wc3m](https://github.com/advisories/GHSA-mpg7-vg3p-wc3m),
fixed only in 8.0.0 to 8.0.2. Its floor is 8.2.3, past the tar 8 advisories that
`npm audit` reports for versions up to 8.2.0, among them
[GHSA-q6pp-gp3x-fc7h](https://github.com/advisories/GHSA-q6pp-gp3x-fc7h) (memory
disclosure through `ReadEntry.arrayBuffer()`) and
[GHSA-4fq2-59rh-c7cw](https://github.com/advisories/GHSA-4fq2-59rh-c7cw) (a symlink
that points outside the extraction directory). `cmake-js` 8.0.0 declares `tar ^7.5.6`, and its
Node header download does not work with tar 8: it pipes into `tar.extract()` as a
stream, which tar 8 replaced with a promise that needs `input` or `file`, so it fails
with `dest.on is not a function`. Nothing in MarkCopy reaches that code. `cmake-js`
runs only from `@jazzer.js/fuzzer`'s own `prebuild` script, for a native rebuild of
the addon; the package has no install script and ships prebuilt addons for Windows
x64, Linux and macOS (x64 and arm64), which local fuzzing and CI load. A native
rebuild needs this override removed for that install. tar 8 needs Node 22, the CI
version. Remove this override when `cmake-js` accepts tar 8.

The `package.json` override for `mermaid` makes it use the project's own `katex`
(`"$katex"` resolves to the direct dependency's version) instead of a nested copy
from its `^0.18` range. This keeps one KaTeX version in the lockfile, so Mermaid's
math labels use the same markup as the KaTeX CSS the preview loads, and the webview
build emits one KaTeX chunk instead of two. Remove this override when Mermaid's own
`katex` range includes the project's version.

## Verifying a release

Releases built by the `release.yml` workflow from the tagged commit carry a build provenance attestation on the `.vsix` (signed by GitHub's Sigstore, naming the workflow and commit that built it) and a `markcopy-<version>.vsix.sha256` file beside it. Earlier releases (up to 1.8.0) were packaged on the maintainer's machine and uploaded as the `.vsix` alone: they have no checksum file and no attestation, so neither command below can verify them. GitHub does record a SHA-256 digest for each release asset, so a download of any of them can still be compared with that:

```bash
gh release view v<version> -R owenpkent/markcopy --json assets --jq '.assets[] | {name, digest}'
sha256sum markcopy-<version>.vsix
```

The two hashes should be equal. This shows your file is the one GitHub stored for that release. It is not build provenance: it does not say what commit or machine built it, and anyone who could replace the asset on GitHub could replace its digest. (Checked read-only against v1.8.0, which returns `sha256:caebfc67...`.) A release with no `digest` (v0.1.0 has no VSIX at all) cannot be checked this way. To check a workflow-built download:

```bash
gh attestation verify markcopy-<version>.vsix -R owenpkent/markcopy
sha256sum --check markcopy-<version>.vsix.sha256
```

The same file is what is published to the Marketplace and Open VSX, using tokenless trusted publishing after a manual approval of the `release` environment. The Marketplace signs every extension it publishes, and VS Code checks that signature on install. Neither registry offers publisher signing yet, so there is no publisher key to verify.

## Threat model

MarkCopy declares limited support in VS Code Restricted Mode (`capabilities.untrustedWorkspaces.supported: "limited"`). Previews work, but every code path that launches an external program (LaTeX compilers, ffmpeg and ffprobe, the Chromium PDF renderer, Blender for View in 3D) checks `workspace.isTrusted` and refuses in an untrusted workspace. `markcopy.allowRemoteImages`, `markcopy.video.ffmpegPath`, `markcopy.blend.blenderPath`, `markcopy.pdf.browserPath` and the `markcopy.tex.compile`, `engine`, `enginePath` and `rootFile` settings are listed as restricted configurations. Files opened in a trusted workspace are still treated as untrusted input.

MarkCopy renders untrusted content (any Markdown, CSV/TSV, spreadsheet, Word document, presentation, executable, package or installer, PDF, STL model, or image you open) into a webview. It can render Mermaid diagrams from fenced code, parses PDFs with pdf.js, and parses STL meshes with Three.js, and decodes GIFs with the browser. The areas that matter are script execution in the preview, diagram rendering, PDF parsing, unpacking and parsing a workbook, parsing a mesh whose header declares its own size, writing an edited CSV cell back to the file, and running a browser to render a PDF export.

LaTeX preview adds a more privileged parser boundary: it runs an installed TeX
engine against the opened source and its included files. Video, audio, GIF, and image previews hand
media to Chromium. The video preview can optionally run ffprobe and ffmpeg, and the audio
preview ffprobe. A Blender file page can,
on a click in a trusted workspace, run an installed Blender to export a scene. Word export parses
webview-produced XHTML and writes an OOXML package, including external links.

## Webview messages

A webview is untrusted: it renders content from files you did not write, so the messages it posts to the extension host are treated as input, not as commands. Each preview has a `parse<Surface>Message` function in `src/messages/` (no `vscode` import) that accepts exactly the message shapes its handler acts on and returns `undefined` for anything else; the host handlers switch over the parsed result only. Messages that write a setting go through per-surface allow-lists in `src/messages/settings.ts`: the shared preview (Markdown, CSV, spreadsheet, deck and Word files, and the executable, package, key file and Blender information pages) may write `theme`, `syncScroll`, `autoPreview`, `math`, `footnotes`, `wrapCode` and `export.openAfter`; the video viewer `theme`, `video.loop`, `video.autoplay`, `video.review`, `video.meters` and `video.volume`; the audio viewer `theme`, `audio.loop`, `audio.autoplay`, `audio.showTags` and `audio.review`; the image viewer `theme`, `image.background` and `image.review`; the 3D viewer `theme` and `stl.upAxis`; the PDF, LaTeX and GIF viewers `theme` only. Each key is checked together with the type or enumerated value it takes. Settings that name an executable (`video.ffmpegPath`, `blend.blenderPath`, `pdf.browserPath`, `tex.enginePath`) are not on any list, so a page cannot point the host at a program. A CSV cell edit is refused past column 500,000 rather than padding a row to that width, and a toast message must be a string.

Messages in the other direction are checked too. Every webview's `message` listener first asks `fromHost()` (`src/webview/fromHost.ts`) whether the event came from the extension host, which VS Code delivers from the webview's outer frame: the event's origin must equal the page's own, or its source must be the parent window. Anything else is dropped before its payload is read. The video viewer never takes a media address from a message: the host writes the file's webview URI and the URI its ffmpeg proxy will have (the proxy's name is fixed per panel before any encode) into the page as `data-mc-src` and `data-mc-proxy-src`, and the `load` message only says which of the two to play, as the audio viewer already did for its one file. The PDF viewer, which the PDF editor, the LaTeX preview and the screenshot harness all host, reads its worker script's address from an attribute the host wrote into the page, not from a message, so the one URL it fetches is never message-supplied; a page without the attribute shows an error instead of fetching.

PDF and LaTeX comments are validated on receipt and when the sidecar is reopened. `src/pdfComments.ts` checks the count, unique IDs, positive integer page numbers, finite coordinates from 0 to 1, and per-note and aggregate text limits. `src/pdfEditor.ts` caps serialized sidecars at 2 MiB. Local writes create an exclusive temporary file beside the sidecar and rename it over the destination, so a sidecar symlink cannot redirect the write. Other filesystem providers use their own stat and rename semantics. A replaced sidecar keeps the permission bits of the file it replaces. If a sidecar exists but not every entry passes validation, MarkCopy shows the valid entries, warns once, and refuses to write that sidecar until it loads cleanly, so a bad entry cannot cause the rest to be overwritten. A webview save that fails validation shows a warning and writes nothing.

The parsers are unit-tested and fuzzed (see [Fuzzing](../docs/TESTING.md#fuzzing)). The nightly Jazzer.js run also covers the zip, workbook, deck, Word, XML, CSV, notes sidecar, Markdown, GIF, image, STL, 3MF, G-code, GLB, OBJ and MTL, Windows executable, Blender file, package and installer (each format also on its own), and video and audio probe parsers, the PDF encryption reader, the paste converters and the Word and PowerPoint writers, MarkCopy's handling of what the STEP engine returns, link handling and sanitized Markdown output. It opens a `Fuzz crash:` issue when an input makes one fail, and a `Fuzz target broken:` issue when a target fails without one (for example when it no longer loads); `npm test` also loads every target and replays its seeds, so a broken target fails the pull request that breaks it. That is a way of finding bugs, not a guarantee: a clean run covers the inputs the fuzzer reached. It also only finds what a target treats as failure. The `pkg` target ran half a million inputs clean while the memory cases above existed, because a reader that spends a gigabyte and returns a small page throws nothing; it now fails an input that takes over three seconds, grows memory (the heap and array buffers together) by over 256 MB, or makes a page of over 4 MB, and the `pe` target does the same. Both also fail a page holding markup the renderers never write, or engine text such as `[native code]` or `undefined` that the file does not contain: that check found file text reaching `Object.prototype` through lookup tables (fixed with `src/binary/own.ts`), and the `file-source` target checks that reading a file from disk, in pieces, or twice gives the same page as reading it from memory. The plan behind these is [FUZZING-STRATEGY](../docs/FUZZING-STRATEGY.md).

## Content Security Policy

The webview is served with a strict CSP and a fresh nonce per load:

```
default-src 'none';
img-src ${cspSource} data: blob:;
base-uri 'none';
form-action 'none';
style-src ${cspSource} 'unsafe-inline';
font-src  ${cspSource} data:;
connect-src ${cspSource} blob:;
script-src 'nonce-${nonce}' 'strict-dynamic';
```

- The nonce is 16 bytes from Node's `crypto.randomBytes` (`getNonce` in `src/previewShell.ts`, shared by every viewer), generated again for each page. It is never built from `Math.random`.
- Only the nonce-tagged bundle script can run. Inline scripts injected through Markdown `html: true` content cannot execute. `'strict-dynamic'` lets that nonce'd entry module import its own code-split chunks (`media/chunk-*.js`) without each one needing its own nonce; it does not relax anything else the policy already refuses.
- `img-src` allows `data:` and `blob:` for embedded images, Mermaid SVGs, and html-to-image output. HTTPS is added only when `markcopy.allowRemoteImages` is enabled in user settings. A workspace cannot set it. Plain HTTP stays blocked.
- `connect-src ${cspSource}` is scoped to the webview's own origin only. It exists so `html-to-image` can fetch and embed KaTeX's web fonts when rasterizing a math equation to PNG (**Copy Equation as PNG**); Mermaid never needed this directive because it renders with system fonts. Being same-origin, it cannot be used to reach any external host. The `blob:` beside it covers only the page's own object URLs, which the pictures of a Word or PowerPoint preview are.
- All local assets (the script and stylesheet) are loaded through `webview.asWebviewUri`. `localResourceRoots` itself is not one fixed folder: it always includes the extension's own `media` folder, and the Markdown/CSV preview also grants the document's workspace folder (or, lacking one, the document's own directory) so relative local images resolve. The read-only PDF, LaTeX, STL, and spreadsheet editors keep `localResourceRoots` to just `media`, since each receives its content as bytes (or, for the spreadsheet, already-rendered markup) rather than a document-relative URI. The video editor also adds the video's own directory and the ffmpeg proxy directory, since it streams the file by URI rather than loading it into memory.

The PDF and LaTeX previews share one policy (the LaTeX preview renders through the same pdf.js viewer): the shared-preview policy above, but with a bare `script-src 'nonce-${nonce}'` (their bundle is not code-split, so `'strict-dynamic'` is not needed), `worker-src ${cspSource} blob:` added for the pdf.js worker, and `connect-src ${cspSource} blob: data:`. It also leaves out `base-uri` and `form-action`, which do not fall back to `default-src`; only the shared preview sets those two. Neither adds `https:` to `img-src`, because a PDF is rendered to a canvas from bytes the extension supplies, not from remote resources.

The 3D preview (STL, 3MF, GLB, STEP, OBJ) is among the most restrictive of the eight webview surfaces (shared preview, PDF, LaTeX, video, audio, GIF, image, and 3D): `default-src 'none'`, a bare nonced `script-src`, and `style-src` / `font-src` scoped to `${cspSource}`, with no `img-src`, `worker-src`, or `media-src` at all. It draws into a WebGL canvas from bytes the extension supplies. It has exactly two additions, both for STEP files: `'wasm-unsafe-eval'` in `script-src`, which no other webview has and which lets the Open CASCADE engine (occt-import-js, WebAssembly) compile and nothing else (it does not permit `eval()` or `new Function()`, and scripts are still nonce-only). The engine's Emscripten glue would otherwise need `'unsafe-eval'`: embind builds each binding with `new Function`. `scripts/occt-no-eval.js` replaces both such invokers with the closure form Emscripten emits under `-sDYNAMIC_EXECUTION=0` when `esbuild.web.js` bundles the glue, fails the build if the glue no longer matches, and `tests/step.test.ts` runs the patched glue in a Node context that refuses code from strings, and `connect-src ${cspSource}`, for the one fetch it makes, the gzipped engine `media/occt-import-js.wasm.gz`, from the extension's own `media/` folder (inside `localResourceRoots`). The webview derives that URL from its own bundle's location and ignores any URL in a message, so a message cannot point the fetch elsewhere. Nothing is fetched from the network, and GLB textures are removed before parsing so `img-src` stays absent. `tests/stlEditor.test.ts` asserts the policy and that no other source file contains `'wasm-unsafe-eval'`. The engine is LGPL-2.1 (occt-import-js and Open CASCADE Technology), its WebAssembly shipped unmodified as its own file with its license texts beside it (`media/license.occt-import-js.txt`, `media/license.occt.txt`), so a rebuilt copy can replace it. GLB and STEP files are hostile input like the others: a GLB is bounded by triangle count from its JSON before the loader runs, and the loader is handed only a pruned copy (the default scene's triangles, positions, normals and colors) whose every accessor is bounds-checked first, bufferless ones included, and whose buffer views together may not exceed the BIN chunk (the loader copies each view whole, so overlapping views would copy the same bytes again), and refused if it needs a compression MarkCopy does not decode or buffers outside the file; a STEP file is bounded by the size cap before it is read and by the triangle cap before the merged arrays are allocated, and both parse in the webview, so a hostile file costs the webview and not the extension host. An OBJ adds one host-side read and no webview capability. The host reads the `.mtl` files an OBJ's `mtllib` lines name, from the OBJ's own folder only: a name must be a bare file name ending in `.mtl` (a path separator of either kind, `..`, a colon so a drive letter or a URI, an absolute or UNC path, a leading dot and control characters are refused before any file system call), at most 8 files are read, each must be a regular file and not a symlink, at most 4 MiB, with no NUL byte, and the webview checks the payload again. The webview parses them itself (`newmtl`, `Kd`, `d`) and ignores every `map_*` line, so MTLLoader and its texture loading are not used, nothing is fetched and `img-src` stays absent. The OBJ is counted line by line before three's `OBJLoader` allocates anything and refused past the triangle cap, 3 x that many vertices, 20,000 objects and groups, 50,000 material switches, a 256 KiB line or a face index that names no vertex. A compiled `.obj` is refused by the host with a message; its **Open as text** button posts `openAsText`, which carries no data and makes the host open its own document in VS Code's default editor. `tests/obj.test.ts` and `tests/stlEditor.test.ts` cover the path rules and the caps, and `openAsText` is in the `messages` fuzz target. The video preview sits between the two: `media-src ${cspSource} blob:` for the `<video>` element and `img-src ${cspSource} blob: data:` for frame capture, but still no `connect-src` or `worker-src` (see [Video preview](#video-preview)).

## Mermaid

Mermaid is initialized with `securityLevel: 'strict'`, which sanitizes diagram-supplied HTML and blocks click bindings from diagram source. The SVG it returns is then passed through DOMPurify (with `foreignObject` re-allowed and set as an HTML integration point, since Mermaid draws every node and edge label as HTML inside one) before it is written into the page, the same defense in depth the rendered Markdown gets. A diagram that fails to parse renders an inline error message rather than executing anything.

## PDF preview

PDFs open in a read-only custom editor. `src/documentFile.ts` caps PDF reads at 64 MiB and local Office reads at 256 MiB. For local files it checks the size on an open regular-file handle, reads a fixed buffer from that handle, and rejects size changes it detects. Other filesystem providers have a 64 MiB limit checked before and after the whole-file read. A provider can still allocate above that limit if the file grows between those calls. The webview renders the supplied PDF bytes locally with pdf.js and a bundled worker. Page canvas rendering runs in the webview. The CSP omits `'unsafe-eval'`, so pdf.js disables its eval-based fast paths.

## LaTeX preview

Every compile trigger checks Workspace Trust and `markcopy.tex.compile`. The default `ask` needs a deliberate compile in each preview before save-triggered builds can run. Consent covers the selected root and is cleared when the engine or executable setting changes. `auto` opts in to compilation on open. `off` blocks all triggers and cancels an active build. Compile mode, engine, and executable path are machine-scoped.

The selected executable is launched in the source directory with an argument array. MarkCopy skips `latexmk` startup rc files with `-norc`, disables shell escape in the bare TeX engines and `latexmk`'s `pdflatex` command with `-no-shell-escape`, and sets `TECTONIC_UNTRUSTED_MODE=1` for Tectonic. Compilers still run with the process's operating-system permissions and can read available files. Only compile sources and included files you trust. Output goes to a hashed temporary directory. Builds are stopped after 45 seconds without output or on cancellation. The output directory is removed when the last preview closes, and abandoned directories are swept after 24 hours.

## PDF export

**Save as PDF** starts an installed Chrome, Edge, or Chromium: it writes the export page to a temporary directory and runs the browser over it with `--headless --print-to-pdf` (see [PDF export](../docs/ARCHITECTURE.md#pdf-export) for the full command line). LaTeX and video preview can also start locally installed tools.

- **The executable is not taken from the document.** It is either the `markcopy.pdf.browserPath` setting or one of a fixed list of known install paths for the platform, and it is spawned with an argument array, never through a shell, so nothing in a document can influence the command. That setting is machine-scoped, so it can only come from your own user settings: a `.vscode/settings.json` travelling with a cloned repository cannot point MarkCopy at a program to run, even in a workspace you have trusted.
- **The page carries no scripts.** The exported body is the preview's own DOM, which has already been through DOMPurify, so a `<script>` in the source Markdown is long gone before the export sees it. The one exception is the fallback route (no browser installed), whose page carries a `window.print()` MarkCopy wrote itself. The only other setting reaching that page, `markcopy.pdf.pageSize`, is checked against the three values it may take before it is written into a `<style>`, since the `enum` in package.json constrains the settings editor and not the file.
- **The browser runs on a throwaway profile** (`--user-data-dir` in a fresh `mkdtemp` directory, plus `--disable-extensions` and `--disable-sync`), so the render touches none of your browsing profile, cookies, or extensions. The directory, page included, is deleted however the render ends.
- **The export page has its own CSP.** It blocks network subresources by default and allows HTTPS images only when `markcopy.allowRemoteImages` is enabled. A hash-authorized script parses the preview markup in an inert template and removes scripts, frames, and navigation metadata before inserting the content.
- **Manual print pages are temporary.** The fallback opens a file in a fresh `markcopy-pdf-preview-*` directory under `print-preview` in the extension's global storage (not the system temp directory, which snap-packaged browsers cannot read). Cleanup is scheduled after 15 minutes, and startup sweeps expired directories. Activation also deletes the `.html` pages earlier versions saved directly in global storage.
- **One file is written, where you chose it.** The destination comes from a save dialog; the export never picks a path on your behalf. The browser renders to a scratch file inside the throwaway directory and the finished PDF is moved into place afterwards, so a render that fails leaves whatever was already at that path untouched.

## HTML in Markdown

`markdown-it` is configured with `html: true`. DOMPurify sanitizes the rendered result before it enters the preview, and the CSP blocks inline scripts in the markup. Raw HTML and Markdown image syntax are subject to the same remote image policy.

## Video preview

The video webview reads the VS Code webview resource URI of the file (rooted at
the video's own directory) and of its possible ffmpeg proxy from attributes the
host wrote into the page, never from a message, and uses a CSP with `media-src`
limited to that origin and `blob:`; it does not fetch arbitrary network media. The browser's media demuxer and
decoder still process the file, so malformed media can consume resources or
trigger a vulnerability in the host's Chromium build.

When Chromium cannot decode a file, MarkCopy may probe and transcode it with
the machine-scoped `markcopy.video.ffmpegPath` executable (or fixed discovery).
ffprobe and ffmpeg receive the source and destination as argument-vector
values, never through a shell. The proxy is written under a temporary
directory, is subject to a 120-second no-progress cancellation, and is
deleted when the preview closes. This does not sandbox ffmpeg or limit the
source file's size; use a trusted ffmpeg build and treat untrusted media as
hostile input.

Review mode reads a `<stem>.review.yaml` file beside the video. It writes that
file when a note is added, deleted or restored, and writes
`<stem>.review.md` beside it on those edits and on the **Copy Notes as
Markdown** action, all without a save dialog. These are the silent writes in the
video preview; the precedent is the PDF preview's `<file>.pdf.mccomments.json`.

- **The path is the host's.** Both names come from the open document's own file
  name and folder. The webview's `reviewEnable` and `reviewCopy` messages carry
  no data, so the page cannot name a path, a content or a destination.
- **Only on an explicit action, from a valid file.** Nothing is written on open
  or when the file changes. Copy re-reads the sidecar, and a missing, invalid or
  non-version-1 file is refused with an error. An edit also re-reads the sidecar
  and is refused when it is read-only (parse or schema failure, another
  version); the sidecar is never overwritten in that state. Only the first note
  on a video with no sidecar creates one.
- **Edit messages are validated on the host.** `reviewAdd`, `reviewDelete`
  and `reviewRestore` carry data from the page, so each is
  checked before any write (`reviewAddError`, `isReviewDelete`,
  `isReviewRestore`): extra fields refused, finite times with
  `out` after `at` and both within the duration plus one frame when it is
  known, note text a string of at most 10,000 characters, an optional pin
  (`point`) of two finite numbers from 0 to 1, and ids that exist in the file
  just read. Ids and timestamps are made by the host. Edits run one at
  a time through a queue, so a second cannot act on a stale read.
- **Edits touch only what they change.** The new text is a splice of the
  original file, not a re-serialisation, so fields MarkCopy does not edit are
  kept byte for byte (see [ARCHITECTURE](../docs/ARCHITECTURE.md#video-review)).
- **Parsed as data.** The sidecar is parsed with the `yaml` package and checked
  against the review schema (unknown fields rejected, numbers finite, version 1
  only); the text of a note is rendered as text, never as HTML.
- **No half files.** The sidecar and the Markdown each go to a dot-prefixed
  temporary file in the same folder and are renamed over the target; the temporary file is deleted if
  either step fails. A copy replaces an existing `<stem>.review.md`, and a file
  by that name is derived output, never read back.
- **A watcher on the sidecar** only re-reads it, through a `RelativePattern` on
  the video's folder, and is disposed with the panel.
- **The clipboard is written by the host** (`vscode.env.clipboard`), not by the
  page. Marker desktop does not re-read its notes before saving, so editing one
  video in both tools at once can lose notes; this is data loss, not a security
  boundary.

## Audio preview

The audio player streams the file by its webview URI, like the video preview, so
`localResourceRoots` holds the extension's `media` folder and the file's own folder.
Its CSP adds `media-src` for the `<audio>` element and `connect-src ${cspSource}` for
the one fetch that draws the waveform; neither reaches another host. Tags and stream
details come from one `ffprobe` run, only for a file on this machine in a trusted
workspace, and `src/audioProbe.ts` shapes its output before the page sees it.

Audio Notes and Markdown comments use the same `NotesSession` as Video Notes, so the
rules listed under [Video preview](#video-preview) hold: paths come from the open
document and never from the page, messages are checked before a write, writes are
atomic and queued, and nothing is written on open. The files are
`<full file name>.review.yaml` and `<full file name>.review.md` beside the document
(`song.mp3.review.yaml`, `notes.md.review.yaml`). Markdown comments also refuse a
sidecar over 1 MiB.

## Word export

Save as Word converts the sanitized, serialized preview XHTML in memory and
writes the resulting `.docx` only after the user chooses a destination. The
host parser uses the same XML handling as the workbook reader, so DTD entity
expansion and XXE are not enabled. Images are accepted only as validated PNG,
JPEG, or GIF data, and unsupported or remote image sources are skipped by the
host rather than embedded. Remote images may still have been fetched by the
preview webview while the export clone was being prepared.

Links are preserved as external Word relationships. Opening an exported file
in Word or another office application may therefore follow those links or
prompt for network access; exporting does not make linked content trusted.

Table spans are untrusted input. DOMPurify keeps `colspan` and `rowspan`
attributes verbatim, the browser's clamp applies to the DOM property rather
than to the attribute the serializer copies out, and both the Word and the
PowerPoint writer expand a table into one output cell per grid position. A raw
`<td colspan="10000">` in Markdown therefore used to reach the host as ten
thousand grid columns of synchronous XML building. `src/ooxml/tableLimits.ts`
is the shared guard: spans are read as plain positive integers (anything else
means 1, as in a browser; leading zeros carry no value, so `0000000002` is 2)
and clamped to the browser's own limits (1,000 columns, 65,534 rows), with a
value of more than nine significant digits clamped to the limit rather than
parsed. A table whose grid would exceed 1,000 columns or 250,000 cells is
replaced by a note in the document and counted in the export summary before
either writer starts expanding it, and the column count itself stops as soon as
the table passes either limit instead of expanding further.

## Word preview

A `.docx` is the same hostile-input surface as a workbook or deck, and `src/docx/read/` reads it in the extension host under the same guards: the guarded unpacker in `src/ooxml/zip.ts` (256 MB file, 1,000 entries, 64 MB per inflated part, 256 MB total), the saxes parser that never expands a DTD entity, and the same DOMPurify pass and CSP in the webview. Beyond that:

- **Links are filtered by scheme.** Only `http`, `https`, and `mailto` become a link; `file:`, `javascript:`, `ftp:`, a UNC path, and a relationship that is not marked external are shown as plain text. The hostile part of a hyperlink is its target, and `readExternalRels` is the only place an external relationship is read; the target is never fetched, only shown as a link the reader clicks.
- **Images are never fetched.** An embedded picture is read from the package and sent to the webview beside the markup, base64 in its own `media` messages, each distinct part once (128 MiB total, 32 MiB per image; past that a picture is a placeholder). The markup carries only a `data-mc-media` reference, and the webview (`src/webview/ooxmlMedia.ts`) accepts an item only with a well-formed id and a MIME type from the reader's own table before turning it into a `blob:` URL; a linked picture (`r:link`) is a placeholder, so opening a document cannot make a network request or leak credentials to a share.
- **Output is escaped.** Every piece of text is HTML-escaped and every attribute value is attribute-escaped before it reaches the preview. Bookmark names become element ids with a fixed prefix and a restricted character set.
- **Bounded work.** Style `basedOn` chains are cycle-safe and capped, table nesting is capped, and the walk stops at a paragraph budget. Generated output has its own document-wide budget (16 MiB): every chart table is charged against it per reference, not once per unique part, so a document that repeats one chart cannot multiply the preview's size; once it is spent, the extras become placeholders and the preview says so. An image reference is a short attribute, so repeating a picture costs nothing beyond its one copy. Equation text is capped at 100,000 characters before conversion, and an oversized equation is dropped. A crafted document therefore costs a bounded amount of time and memory.
- **Parts read.** Beyond the body, styles, numbering, and notes, the reader opens the header and footer parts a section names, `comments.xml` and `commentsExtended.xml`, and the chart parts the body references, always through the guarded unpacker. Header, footer, and comment content goes through the same escaping as the body, and a chart is drawn only from its cached values (no embedded workbook is opened). Each is bounded by the paragraph budget, a text box nesting limit, and chart row and series caps, and a malformed part is skipped rather than failing the preview.
- **Read-only.** The preview never writes to the document, and macros in a `.docm` are not read, let alone run.

## Executable info preview

An executable is the most hostile file MarkCopy opens, so the preview is built around not doing anything with it. `src/pe/` reads a `.exe`, `.dll`, `.sys`, `.ocx`, `.scr`, `.cpl` or `.efi` as bytes and nothing else, in a worker thread and not in the extension host: the file is never run, loaded, mapped or handed to the OS. Beyond the DOMPurify pass and CSP in the webview:

- **Nothing is read until the reader asks.** Opening the file, which a single click in the Explorer does, shows a page with its name, its size (from the file system) and a **Read this file** button; nothing inside the file is touched until the button is pressed or **MarkCopy: Read This File** (`markcopy.fileInfo.read`) is run. The `readFile` message carries no data, so a page cannot name a file or a path to read. Confirmation is per open page, so confirming one file does not confirm the next, and `markcopy.fileInfo.confirm` (default on) can be turned off, which reads a file as soon as it is opened. After a page has been confirmed, a change to the file on disk redraws it without asking again.
- **The reading is isolated.** It runs in a worker thread (`dist/fileInfoWorker.js`, started by `src/isolate.ts`) with a 256 MB heap limit and a time limit of 15 seconds plus one second for every started 8 MiB of the file's size, whether or not the file is hashed (a 1 GiB file is allowed 143 seconds; see [Architecture](../docs/ARCHITECTURE.md#executable-info-preview)). If either is exceeded the worker is ended and the page shows a notice; the extension host, which other extensions share, is unaffected. The worker also computes the SHA-256 (streamed a megabyte at a time, up to 256 MB), through the same open file handle it read the metadata by, so the two describe one file even when the path is replaced by another while it is being read; a rebuild or a finished download renames a new file over the old name, and hashing through a second open paired one version's details with the other's hash. The host itself does not open the file: it renders what the worker returns, and fetches a file that is not on a local disk (up to 64 MB) to hand it over. The limits are on purpose short of what a real file needs (a 900 MB installer reads in 25 ms). **What this does not bound:** memory allocated outside the JavaScript heap (typed arrays, a WebAssembly memory such as the xz decoder's), which the readers' own caps on buffers, windows and dictionaries bound instead, so those caps stay; and it is a worker thread in the same process, not a separate process or an operating-system sandbox, so it protects against runaway memory and time, not against a flaw in the JavaScript engine itself. The measurements are in [TESTING](../docs/TESTING.md), under the package preview's memory audit; whether worker threads behave the same inside VS Code's extension host is checked by the integration tests, which had not run for this change when this was written.
- **"Open in Default App" is removed.** For an executable the default app is the file itself, so opening it that way would run it. The webview hides the row for this kind, and the host ignores the `openExternal` message for this preview (`opensInDefaultApp` in `src/ooxmlEditor.ts`), so a page that posts it anyway launches nothing.
- **Reads are ranged and bounded.** A file on disk is read in ranges through a file handle, so its size never becomes the size of a buffer. Every offset the file supplies is checked against its real size, every table has a cap, and the reader will touch at most 16 MiB of any one file, so a hostile or truncated file yields a notice or a per-table warning, not a crash or an unbounded allocation. A file on a virtual or remote file system is read whole by the host and refused above 64 MB. The SHA-256 is computed only up to 256 MB.
- **Strings are cleaned and escaped.** Text from the file (version strings, names, paths, signer names) has control and bidirectional-override characters removed, so a name cannot be displayed as another, is HTML-escaped, and is sanitized again by the webview.
- **The icon is re-encoded or size-checked.** A bitmap icon is decoded in the host under the format's own limit of 256 pixels a side and sent as a PNG the host wrote. An icon that is already a PNG is sent as is only when its header states at most 1024 pixels a side, and is then decoded by the webview like any image in a Word document.
- **The signature is not verified.** The preview reports that an embedded Authenticode signature is present and the signer, organization, issuer, validity dates, digest algorithm, public key and SHA-1 thumbprint the file names (for an APK, the first signer of its v2, v3 or v3.1 block, read from a value capped at 1 MiB with every length checked against its parent). It does not verify the signature, the hash, the chain, revocation or expiry, and the page says so. These are claims the file makes about itself, not a verdict on whether to trust it.
- **Read-only.** The preview never writes to the file.

## Package info preview

A package or installer is a file whose purpose is to run code on a machine, so the preview is built around not doing anything with it. `src/pkg/` reads a `.deb`, `.udeb`, `.rpm`, `.msi`, `.dmg`, `.pkg`, `.apk`, `.jar`, `.war`, `.ear`, `.vsix`, `.whl`, `.nupkg`, `.snupkg`, `.so`, `.dylib`, `.elf`, `.ko`, `*.so.*`, `.AppImage`, `.7z`, `.rar`, `.gpg`, `.pgp`, `.age`, `.kdbx`, `.p12` or `.pfx` (and, when you choose the key file editor, a `.pem`, `.key` or `.asc`) as bytes and nothing else, in a worker thread and not in the extension host: the file is never installed, run, mounted, unpacked to disk or handed to the OS. Beyond the DOMPurify pass and CSP in the webview:

- **The reading is isolated, and nothing is read until the reader asks.** The same two measures as the executable preview, through the same `src/fileInfoEditor.ts`: a confirmation page first (name and size only, `markcopy.fileInfo.confirm`), then a worker with a 256 MB heap limit and the same time limit, 15 seconds plus one second for every started 8 MiB of the file's size. The same limits apply to what is not bounded: memory outside the JavaScript heap (the xz decoder's WebAssembly memory and the zstd window are bounded by the caps below, not by the worker), and a worker is a thread in the same process, not a sandbox. See the [executable preview](#executable-info-preview) for the detail.
- **"Open in Default App" is removed.** The default app for a package is an installer, and for a `.jar` or an AppImage it is the file itself, so opening it that way would run it. The webview hides the row for this kind, and the host ignores the `openExternal` message for this preview (`opensInDefaultApp` in `src/ooxmlEditor.ts`), so a page that posts it anyway launches nothing.
- **Reads are ranged and bounded.** A file on disk is read in ranges through a file handle by the shared `RangeReader` (`src/binary/reader.ts`): 64 KiB pages, a budget of 32 MiB of them per file (16 MiB for an executable), and a 16 MiB limit on any single read. Every offset the file supplies is checked against its real size, and every table and loop has a named cap, so a hostile or truncated file yields a notice or a warning, not a crash or an unbounded allocation. A file on a virtual or remote file system is read whole and refused above 64 MB. The SHA-256 is computed only up to 256 MB.
- **The format comes from the bytes.** `readPackage` picks a reader from the file's leading bytes (and a disk image's trailer), not its extension, and a file that is none of them gets a notice. `0xcafebabe` opens both a universal Mach-O binary and a Java class file, so it is read as a universal binary only when its architecture table holds 1 to 4,096 entries that all lie inside the file after the table and the first slice starts with a Mach-O magic. The Mach-O reader reads at most 32,768 load commands and 1 MiB of them, and stops with a warning at a command whose size is under 8, not a multiple of 4, or past the end of its slice (each slice of a universal binary is read through a view bounded to its own bytes).
- **Decompression is bounded.** What is inflated is a Debian package's control archive (gzip, xz or zstd), the front of an Alpine package, the small XML files of a macOS installer, an RPM's payload (gzip, zstd or xz, for its member names only, at most 16 MiB in and 256 MiB out), a compressed `.blend` file (at most 512 MiB in, held in memory, and 8 GiB out, walked as a stream), and a zip entry up to the caller's cap. Every helper in `src/pkg/decompress.ts` is capped on both the compressed input and the output and stops as soon as the output reaches the cap, so a small file that expands to gigabytes ends in an error, not an out-of-memory. The data archives of Debian and Alpine packages and the payloads of macOS installers are never decompressed.
- **A page states what the file establishes, and no more.** A signature is reported only when the structure the format defines as one is there: PKCS #7 SignedData with at least one signer that carries a signature value, a xar signature element whose bytes lie in the file beside a certificate, an Apple code-signing container with a CMS signature in it, an APK signing block holding a known scheme, an RPM signature tag holding an OpenPGP packet. A certificate, a signature-named member, an empty container or a notarization ticket is reported as what it is. Rows about what installing does are emitted on the condition the package manager itself acts on (an RPM scriptlet with a body or a program tag, a sysusers line that decodes), and where a row repeats a flag it is worded as the flag, not as an outcome. Reviews of this feature found the opposite repeatedly, a page asserting on a weaker condition than the format's, so each such row now has a test for the case that must not claim. The same holds for what is missing and for what kind of file it is: an absence (no manifest, no signature file, no record) is stated only when the archive listing is complete, a name the format compares as ASCII bytes is compared that way, entries that install to one path are not resolved by archive order, and a row follows the definition for the kind of file in hand (a Windows Installer patch or transform is not read as a package).
- **What a reader may allocate is bounded, not only what it may read.** A cap on how many strings a table holds bounds nothing if each may be long, or if one string is named by every entry. An audit on 2026-11-23 found six files, from 250 bytes to 2 MB, that each took the extension host past 4 GB and aborted it (an Android manifest whose string pool named one 16 KB string 100,000 times, a Windows Installer Property table, two RPM header shapes, a macOS installer's directory name, and a Zstandard frame declaring a 1.9 GiB window behind frames the check did not look past), and several that only held it for seconds. Those files were read in the extension host; the readers now run in the isolated worker described above, so the next such bug ends a worker, not the editor. Every reader follows the same rules: a string from the file is cut to a named cap before it is cleaned or kept; a string addressed by index or offset is decoded once and shared; where a count multiplies a size there is a cap on the total; nothing is built in full to take one element or to count; and every Zstandard frame and gzip member is checked, not the first. XML is parsed by `src/binary/xml.ts` under a budget of elements and depth, because a tree costs about a hundred times its text. Behind all of them, `bound()` in `src/pkg/index.ts` cuts any reader's result to a page of at most a megabyte of text before it is rendered, and a cell is clipped when drawn. The root of the largest cases was in the shared text cleaner, which appended a character at a time: the engine keeps such a string as a chain of nodes of about 32 bytes each until it is flattened, so cleaning a string cost thirty times its length.
- **Scripts are never shown or run.** The page says only that maintainer scripts, scriptlets, custom actions or build scripts exist, since that is what tells a reader an install will run code.
- **Strings are cleaned and escaped.** Text from the file has control and bidirectional-override characters removed, so a name cannot be displayed as another, is HTML-escaped once in `src/binary/html.ts`, and is sanitized again by the webview. Entry names from an archive are only displayed, never used as a path.
- **Signatures are not verified.** The page reports who the file names as its signer (a certificate name, or for an RPM an OpenPGP key ID) and that nothing was checked: not the signature, the hash, the chain, revocation or expiry. An Android package signed only with scheme v2 or later shows the scheme without a signer. These are claims the file makes about itself, not a verdict on whether to trust it.
- **Two decompressors come from outside.** `xz-decompress` (xz, with WebAssembly embedded in the package) is a runtime dependency. `fzstd` 0.1.1 (zstd) is vendored as `src/pkg/fzstd.ts`, because the published package, whose newest release is from 2024, has two loops that a damaged block can keep running: one without end, the other for billions of writes past its buffer. The copy adds a bound to each and changes nothing else, and being in `src/` it is now instrumented by the fuzzer. `npm audit` and Dependabot do not see a vendored file, so its releases and advisories have to be checked by hand. Both are MIT licensed with no dependencies of their own, and both run under the output cap above.
- **Read-only.** The preview never writes to the file.

## Blender file preview and View in 3D

The Blender file page (`src/blendEditor.ts`, `src/blend/`) is the executable and package preview's
sibling: the file is read as bytes in the worker with the same confirmation page and limits, and
nothing in it is run. **Open in Default App** stays on, because the default app for a `.blend` file
is Blender, which runs a file's scripts only when its own **Auto Run Python Scripts** preference
(off by default) allows it.

The **View in 3D** button is the one place MarkCopy starts Blender, and it does so only on a click,
only for a file on a local disk (`file:` scheme), and only when `workspace.isTrusted`. The button is
decided when the page is drawn and the host checks again when the message arrives, so a page cannot
start Blender by posting `viewIn3d` in a workspace that has not been trusted.

- **The program is the user's.** Blender is the machine-scoped `markcopy.blend.blenderPath`
  executable (restricted in an untrusted workspace, and on no webview allow-list, so a page cannot
  point the host at a program) or fixed discovery: the bare name on `PATH` (never the workspace
  folder), then the usual install folders. A configured path is not probed and fails at launch with a
  message naming the setting.
- **No shell, a fixed command line.** Blender is started with an argument vector, never through a
  shell, as `--background --factory-startup --disable-autoexec --python-exit-code 1 <file>
--python-expr <fixed expression> -- <output>`. `--factory-startup` ignores the user's add-ons and
  preferences, and `--disable-autoexec` keeps the file's own scripts and drivers from running. The
  expression is a constant in `src/blendExport.ts`; the output path reaches it through Blender's
  argument list after `--`, not by being pasted into code.
- **Bounded.** The whole run has a five-minute limit, after which Blender is killed (and killed hard
  after a short grace period). Only the last 16 KiB of what it prints is kept, and only its last line,
  with control and bidirectional-override characters removed and cut to 300 characters, is shown.
- **A private temporary folder.** Exports go under `markcopy-blend` in the system temp folder
  (`markcopy-blend-<uid>` where accounts have a numeric id, so two accounts sharing `/tmp` each have
  their own), made with mode 0700 and refused if it is not a directory, is a symlink or is owned by
  another user (the checks of the video proxy folder). Inside it each window has a scope folder (a
  random name kept in the window's workspace state), and a `.blend` has one export folder in that,
  named for a hash of the scope and the `.blend`'s path, with one model in it at a fixed path, so two
  windows never write to each other's model. Each folder is made with the same checks. Blender writes to a hidden
  `.incoming-<random>.glb` file beside it, and a finished export is renamed over the model, so a
  failed or refused one never replaces what a tab is showing. A failed or cancelled export deletes
  only the file it was writing. Nothing is deleted automatically, when a tab closes or later; see the next item.
- **Exports are deleted only by a command, and it deletes exports and nothing else.** MarkCopy never deletes a model on its own: no timer, no startup sweep, no lease or heartbeat, and no window deletes another window's files behind its back. The command `markcopy.deleteBlenderExports` asks first in a modal (a 3D preview tab in another window that shows one of these models loses its file) and then calls `deleteExports`, which refuses a path that is not a real directory of the user's own at every level (the root, each scope folder and each export folder, checked with `lstat`; a link or another user's is skipped, never followed) and looks only at names that `newExportScope` and `prepareExport` make. Each export folder holds a small record, `.markcopy-export.json`, of the one file MarkCopy made in it and the `.blend` it came from. The command removes only the file the record names, which must be a bare `.glb` name and never a path, and only while it is the instance MarkCopy published: when `acceptExport` puts a model in place it stores the model's `size`, `mtimeMs` and `ino` in the record (written to a temporary name and renamed over it), and `deleteExports` deletes the model only if the record has all three and the file's current `lstat` matches them, so a file the user made at that path afterwards, or a model from a record without a fingerprint, is kept (counted as changed for a fingerprint that no longer matches and as unrecorded for a missing or malformed one, apart from models kept because they are open or busy). `acceptExport` applies the same test before it renames onto the model's path: a file there that is not the published instance is never overwritten, and the export goes to a free `<stem>-N.glb` named in the record instead. The target is worked out again before every try and a free name is taken with a hard link, so a file saved there while a try waited is not overwritten either; the record names the new file before it is published (again on every retry that picks another name), so it is never lost, and the fallback name is made from the `.blend`'s own export name (`pump-2025.glb` gives `pump-2025-2.glb`). The record is read through one handle opened with `O_NOFOLLOW` where the platform has it, checked as a regular file and read for at most its 16 KiB limit, so a record swapped for a link or grown after a check is refused. It also deletes any `.incoming-<16 hex>.glb` older than an hour. A model a tab of the window shows, or one that will not delete, is kept. The record and the folders are never deleted: they stay on disk, under the user's private temp folder, and the record holds `file`, `source` (the `.blend`'s absolute path), `scope` and the fingerprint; `source` is believed only when the scope and source hash to the folder's name, so a record edited to name another file is ignored. That is a consistency check, not a secret. No folder is removed, and nothing recursively, so a picture saved beside the model from the 3D view is left where it was put. In one window the command and an export are serialized: an export waits for a running cleanup before it puts its model in place.
- **Blender is not sandboxed.** MarkCopy does not limit what Blender does while it loads the file. It
  parses the file with its own code (the scene, linked libraries, packed data), which is a larger
  and different attack surface than MarkCopy's own byte reader, and `--disable-autoexec` covers
  scripts and drivers, not a flaw in Blender itself. That is why View in 3D is a deliberate click on a
  trusted workspace and why the page says what it does. Use a current Blender, and open the button
  only for files you would be willing to open in Blender.
- **The model is untrusted too.** The GLB goes through the 3D preview's own checks and CSP (see
  [STL preview](#stl-preview)).

## CSV grid and cell editing

A CSV or TSV file is parsed in the extension host and emitted as an HTML table. Every cell value is HTML-escaped on the way out, and the result still passes through the same DOMPurify sanitize step and CSP as Markdown, so a cell containing `<img src=x onerror=...>` renders as that literal text.

The grid's size is bounded on every axis and on their product. Every row is padded out to the widest record, so a header of a few thousand fields over many one-field rows would multiply a small file into a cell for every row/column pair. `markcopy.csv.maxRows` caps rows, `markcopy.csv.maxColumns` caps columns, and `CSV_MAX_CELLS` in `src/csv.ts` caps the total the grid draws, all applied before any markup is built. Only trailing columns are cut, so a cell's position in its row is still its field's position in the record and the editing coordinates below stay honest.

Cell editing is the one place MarkCopy writes to a file rather than only reading one, so it is deliberately narrow:

- An edit only ever happens in response to a user action in the grid, and only against the document currently being previewed. The webview cannot name a different file: it sends a line, a column, and a value, and the host resolves those against the previewed document's URI.
- The host re-parses the document itself to locate the field, rather than trusting offsets from the webview, and rejects the message outright if the field, the line, or the value is not the expected shape.
- Edits are applied as a `WorkspaceEdit`, so they are ordinary undoable editor changes and respect read-only files rather than writing to disk directly.
- The render carries a document version that the grid echoes back; a mismatch drops the edit instead of applying it against stale line numbers.
- Only the edited field's own source span is replaced, so an edit cannot rewrite or reformat any other part of the file.

## Markdown block editing

Edit mode in the Markdown preview is the second place MarkCopy writes to a file, under the same rules as cell editing: the webview names lines and text, never a file; the host applies a `WorkspaceEdit` to the previewed Markdown document only, so edits are undoable and respect read-only files, and nothing is saved automatically. The host validates the `editBlock` message itself (integer lines with `0 <= startLine < endLine <= lineCount`, string fields, text capped at 1,000,000 characters, and a `docKey` that must equal the document the preview currently shows, so an edit in flight when a side preview is retargeted cannot land in the new file) and refuses the edit unless the document's current text for those lines equals the `original` the webview started from, so a stale editor cannot overwrite a newer change. The editor backdrop is built from HTML-escaped pieces only, and the rendered preview still goes through DOMPurify unchanged.

## Spreadsheet preview

An `.xlsx` is a zip of XML parts, which makes it a hostile-input surface before a single tag is parsed. `src/xlsx/` reads it in the extension host, never in the webview, and the resulting HTML goes through the same DOMPurify sanitize and the same CSP as everything else.

- **Decompression is bounded.** `src/ooxml/zip.ts` checks the file size, entry count, per-entry sizes, declared total, and non-overlapping compressed ranges before extracting anything. It checks stored sizes before copying and streams deflated entries in small pushes, stopping if the actual output exceeds the declared size or compressed input advances too far without output. It also rejects an output shorter than declared. The shared reader handles Office and 3MF previews. Entry names are only used as map keys.
- **External relationships are refused.** A workbook can point outside its own package at another workbook on a share, a remote image, or a DDE/OLE link. Following one turns opening a file into a network fetch, which on Windows can hand your credentials to whatever host it names. Any relationship marked `TargetMode="External"` is dropped.
- **Entity expansion cannot happen.** The parser (saxes) resolves the five predefined XML entities and never expands entities declared in a DTD, so the classic billion-laughs expansion and XXE are inert here structurally rather than by a check that could be forgotten. A test pins this, so replacing the parser with one that does expand them fails the suite rather than the extension host.
- **The preview is read-only.** MarkCopy never writes to a workbook, so it cannot corrupt one. There is no equivalent of the CSV grid's cell writeback.
- **Formulas are never evaluated.** A cell showing a formula's result is showing the value the file already had cached; MarkCopy does not compute anything.
- **Column ranges are validated before they are expanded.** A `<col>` element's `min`/`max` is an inclusive range the reader walks to record widths and hidden columns. Both bounds have to be safe positive integers in order, and the range is intersected with `markcopy.xlsx.maxColumns` before the loop runs; a malformed element is skipped whole. Without this a negative `min` expanded thousands of columns left of A, and a `min` beyond the safe-integer range (where `c + 1 === c`) made the loop never advance and stalled the extension host for good.

## STL preview

A binary STL is an 80-byte header, a uint32 triangle count, then 50 bytes per triangle. The count is the file telling the parser how much memory to allocate, and Three.js's `STLLoader` believes it: it sizes its `Float32Array`s from that number without checking the file is large enough to hold that many triangles. An 84-byte file declaring `0xFFFFFFFF` triangles therefore asks for tens of gigabytes, which is a denial of service against the whole window from a file small enough to arrive in an email.

`checkStl()` in `src/webview/stlInfo.ts` runs before any allocation. Its binary-versus-ASCII classification is a byte-for-byte restatement of the pinned `STLLoader`'s own test (a length matching the header's count is binary; otherwise lowercase `solid` at offsets 0 through 4 is ASCII; anything else is binary), and it has to stay one: the binary guards below apply to what `checkStl()` calls binary, the loader allocates from the header count on what _it_ calls binary, and any header the two classified differently was a file that skipped the guards. An earlier, friendlier sniff (case-insensitive, leading whitespace allowed, `facet` required) let `SOLID facet` pass as ASCII and reach the loader as binary. A test runs the same fixtures through the real loader to keep the two in agreement. It refuses three shapes:

- **A count the file cannot back.** If `84 + triangles * 50` exceeds the actual byte length, the file is corrupt or crafted and is rejected with a message in the panel. This is the amplification case above.
- **A count above `MAX_TRIANGLES` (~5.4 million).** A self-consistent 256 MB model is not an attack, but it is not something to hand a WebGL context either.
- **A file above `MAX_STL_BYTES` (256 MiB).** This one applies to ASCII as well as binary. ASCII STL cannot amplify, because it is parsed facet by facet and bounded by the real file length, but bounded is not the same as small: a multi-gigabyte ASCII file is still a frozen webview. `MAX_TRIANGLES` is derived from this cap so the two can never drift apart.

The size check runs in the extension host, off `stat`, before the file is read. Everything else runs on the bytes the host has read, still in the host, before they are base64-encoded and sent. The webview re-checks on arrival: the host-side pass is about not doing pointless work, the webview-side pass is the actual guard on the allocation.

The byte cap is set by the transport, not the renderer. The host ships the file as base64, and Node's maximum string length (536,870,888) means `Buffer.toString('base64')` throws above roughly 384 MiB of input. A cap above that would let a file pass every check and then fail in the host with a string-length error, which reads to the user as MarkCopy refusing a file it had just accepted.

The message payload is treated as untrusted too, separately from the file. The host sends base64 rather than a `Uint8Array` because `webview.postMessage` JSON-encodes, and JSON turns a typed array into a numeric-keyed object roughly 13x the size. `toBytes()` decodes it, and its fallback branches never size an allocation from an unvalidated `length`: a bare `{length: n}` is refused rather than expanded into `n` zero bytes, and a numeric key past the payload cap returns empty rather than throwing `RangeError` or reserving gigabytes.

Both guards are pure functions with no DOM or Three.js dependency, unit-tested in `tests/stlInfo.test.ts`, which is why they can be asserted at all. As with the PDF viewer, the editor is read-only, the bytes come from `workspace.fs.readFile`, and nothing is fetched over the network.

## Clipboard

Copy actions only ever write to the clipboard, and only in response to a user action (a menu click or command). MarkCopy reads the clipboard only when you choose **Paste** on the right-click menu of a text field: the webview reads its text and inserts it into that field. Nothing reads the clipboard in the background.

## Reporting a vulnerability

Please report suspected vulnerabilities privately rather than opening a public issue.

- **Preferred:** GitHub private vulnerability reporting. Open the repository's Security tab and choose **Report a vulnerability**, or go straight to <https://github.com/owenpkent/markcopy/security/advisories/new>. The report stays private between you and the maintainer, and a fix can be developed in a private fork.
- **Alternative:** the contact form at <https://www.owenpkent.com/>, if you do not want to use GitHub.

Include the VS Code version, OS, a minimal reproducing file (`.md`, `.csv`, `.tsv`, `.xlsx`, `.pptx`, `.docx`, `.pdf`, `.tex`, `.stl`, a video such as `.mp4`, or `.gif`), and the observed behavior.

### Response times

- **Acknowledgement:** within 3 business days.
- **Target fix:** within 30 days for anything exploitable by opening a file, and within 90 days for everything else. If a fix will slip past its target, the reporter is told why and given a new date.

### Advisories

Each fixed security issue gets a GitHub Security Advisory, and a CVE is requested from GitHub, which is a CVE Numbering Authority. The advisory is published once the fixed release is live on both the VS Code Marketplace and Open VSX, so the fix is available before the details are. The CHANGELOG's Security entry for that release links the advisory. The reporter is credited unless they ask not to be. See [RELEASING](../docs/RELEASING.md#phase-2-publish-to-the-registries) for the publishing step.

## GIF preview

The GIF viewer reads the file on the extension host (refusing anything above
64 MiB before it is read) and posts it to the webview as base64, where it is
parsed by a small header scanner in `src/webview/gifInfo.ts` and decoded by
Chromium's `ImageDecoder`. The scanner never decodes pixels, bounds every read
by the buffer's length, and advances on every step, so malformed input ends the
scan rather than looping. The CSP is `default-src 'none'` with `img-src`
limited to the webview origin, `blob:`, and `data:`, `style-src` and `font-src`
limited to the webview origin (plus inline styles), and a bare nonced
`script-src`; there is no `media-src`, `connect-src`, or `worker-src`. The
webview may ask the host to save a PNG frame (through a save dialog), open the
document in the default app, reveal it, or write `markcopy.theme`; the host
checks the setting key and value against an allowlist of that one setting. As
with video, the browser's decoder still processes the file, so a malformed GIF
could consume resources or trigger a vulnerability in the host's Chromium build.

## Image preview

The image viewer reads the file on the extension host (refusing anything above
64 MiB before it is read) and posts it to the webview as base64. A small header
parser in `src/webview/imageInfo.ts` reads the magic bytes and reports the
type, and the webview builds a `Blob` from that sniffed type, never from the
file extension; bytes it does not recognise are shown as an error rather than
handed to the decoder. The parser reads only the header, bounds every read by
the buffer's length, and never allocates in proportion to a size the file
declares. An SVG is drawn only through an `<img>` element: it is never parsed
into the page or inlined, so it runs no script and loads no external resource.
It reaches the `<img>` as a `data:image/svg+xml;base64,` URL rather than a Blob
URL (so an SVG with `<foreignObject>` can still be exported to PNG); that is
still an image load under the same restrictions. A UTF-16 SVG is decoded with
`TextDecoder` only, for sniffing and for **Copy SVG Source**.
The CSP, unchanged by this, is `default-src 'none'` with `img-src` limited to the webview origin,
`blob:`, and `data:`, `style-src` and `font-src` limited to the webview origin
(plus inline styles), and a bare nonced `script-src`; there is no
`connect-src`, `media-src`, or `worker-src`. The webview may ask the host to
save a PNG (through a save dialog), open the document in the default app,
reveal it, step to the previous or next image in the folder (`navigate`), edit
its Image Notes (below), or write `markcopy.theme`, `markcopy.image.background`
or `markcopy.image.review`; the host checks the key and value against an
allowlist of those three settings. `navigate` carries only a step of 1 or -1:
the host lists the folder itself, keeps the extensions the editor claims, and
opens the neighbour, so the page cannot name a file. The host
also watches the opened file (a `FileSystemWatcher` on its folder and exact
base name, with glob characters escaped so the name matches literally) and
reloads it when it changes; the watcher reads that same URI and nothing the
webview names. As with
GIF, the browser's decoder still processes the file, so a malformed image could
consume resources or trigger a vulnerability in the host's Chromium build. The
parser and the message validator are unit-tested and fuzzed (see
[Fuzzing](../docs/TESTING.md#fuzzing)).

### Image Notes

Image Notes is the video preview's review mode applied to a still picture, and
its rules are the ones listed under [Video preview](#video-preview): the same
`NotesSession` (`src/review/session.ts`) does the reading and writing. The
sidecar is `<full file name>.review.yaml` (`photo.png.review.yaml`), with
`photo.png.review.md` beside it, and both names come from the open document, not
from the page. `reviewEnable` and `reviewCopy` carry no data. `reviewAdd`,
`reviewDelete` and `reviewRestore` are checked on the host before any write
(`imageReviewAddError` in `src/review/validate.ts`): extra fields refused, at
most one of a `point` (two finite numbers from 0 to 1) and a `region` (four
finite numbers, a positive size, inside the picture), text of at most 10,000
characters, and ids that exist in the file just read. Writes are silent, atomic
(a temporary file renamed over the target) and queued; nothing is written on
open; and a file that is not an image review (a video's, another version, broken
YAML) is shown read-only and never overwritten. Two panels on one image share
one edit queue, so neither can act on a stale read of the other's change.
