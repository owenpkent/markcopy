# Working on MarkCopy

MarkCopy is a TypeScript VS Code extension with separate extension-host and
browser webview bundles. Read [CONTRIBUTING](.github/CONTRIBUTING.md) for setup
and [ARCHITECTURE](docs/ARCHITECTURE.md) before changing a feature's host/webview
boundary.

## Code and assets

- `src/extension.ts` owns activation, Markdown/CSV preview lifecycle, and export
  orchestration. Other preview providers live beside it in `src/`.
- `src/webview/` contains browser behavior. `src/previewShell.ts` provides the
  shared Markdown/CSV/Excel/PowerPoint/Word/executable/package/Blender shell; PDF, 3D, video, audio, GIF, and image have separate viewers.
- `src/xlsx/` reads workbooks, `src/pptx/` reads and builds decks, and `src/docx/` builds
  Word documents and, in `src/docx/read/`, reads them; `src/ooxml/` holds the container code they share. `src/pe/` reads
  Windows executables for the read-only `src/exeEditor.ts` preview. `src/pkg/` reads
  packages and installers (Debian, RPM, Alpine, Windows Installer, disk images, macOS
  installers, ELF, Mach-O, and zip-based formats) for the read-only `src/packageEditor.ts` preview.
  `src/pkg/fzstd.ts` there is vendored: keep changes small and mark each with a `MarkCopy:` comment.
  `src/blend/` reads Blender `.blend` files for the read-only `src/blendEditor.ts` preview,
  whose View in 3D button has an installed Blender export a temporary GLB (`src/blendExport.ts`,
  free of `vscode`, modelled on `src/videoProxy.ts`).
  `src/binary/` and `src/fileInspect.ts` hold the ranged reader, text cleaning, HTML
  helpers and SHA-256 that it and the executable preview share. These previews sit on
  `src/fileInfoEditor.ts`, which shows a confirmation page and reads only when asked,
  in a worker thread (`src/isolate.ts` starts it, `src/fileInfoWorker.ts` is its entry
  and `src/fileInfoTask.ts` the task it runs). Keep the `vscode` module out of the
  worker's imports.
- Edit source files and `media/preview.css`, not generated bundles. `esbuild.js`
  builds two host bundles (`dist/extension.js` and the worker `dist/fileInfoWorker.js`); `esbuild.web.js` builds webviews and copies KaTeX assets.
  Both record which packages they bundled, and `scripts/third-party-notices.js` (the last step of
  `compile` and `package`) writes those packages' license texts to `THIRD-PARTY-NOTICES.txt`, which
  ships in the VSIX. A bundled package with no license file needs its text in `scripts/third-party-licenses/`.
- Keep `vscode` external to the host bundle. Preserve CSP, sanitization, and
  host-side validation of webview messages. See [SECURITY](.github/SECURITY.md).

## Validation

- Use `npm ci` for a reproducible install. Change the manifest and lockfile
  together when updating dependencies.
- For code changes, run `npm run lint`, `npm run format:check`, `npm test`, and
  `npm run compile`. Compilation includes type-checking.
- CI runs `npm run test:integration` on every pull request. Run it locally only
  when the maintainer asks: it opens a second VS Code window, and on the
  maintainer's machine heavy local test runs have frozen the desktop and crashed
  the on-screen keyboard they type with. On Linux, use
  `xvfb-run -a npm run test:integration` for a virtual display.
- `npm test` uses half the CPU cores (`maxWorkers` in `vitest.config.ts`). Keep
  that cap, run one test command at a time, and never start test runs in parallel
  agents or alongside another tool's tests.
- A new or changed parser (a reader of bytes or text the user did not write) comes with its fuzz
  target or seeds, dictionary tokens, a `fuzz/coverage.json` entry and its row in
  [FUZZING-STRATEGY](docs/FUZZING-STRATEGY.md), in the same PR. `npm test` fails a file in
  a parser folder that the manifest does not list.
- A test for a hang in synchronous code runs it in a child process with a timeout (see
  `tests/pkg/zstdStall.test.ts`); Vitest's own timeout cannot fire.
- A webview test file that imports its page script in each test calls `isolatePageScripts()`
  (`tests/webview/pageScripts.ts`) before its own hooks: a copy left running answers the next
  test's events and writes to its page. Timers are coarser on Windows (about 15 ms) than
  on the Linux runner, so a test that depends on when one fires can pass locally and fail in CI.
- For documentation-only changes, check formatting and local links; a manual
  extension-host run is unnecessary unless the change needs behavior verification.
- Use [TESTING](docs/TESTING.md) for manual coverage of canvas, media playback,
  theme legibility, and paste targets. Automated tests do not prove these work.

## Dependency compatibility

CI uses Node 22 (the floor for `@vscode/vsce` 4 and `ovsx` 1.3), and
`engines.vscode` currently starts at VS Code 1.90. Keep `@types/node` on the
extension host's Node major (20 for VS Code 1.90), not the CI version, and
`@types/vscode` aligned with the engine floor. Review `.github/dependabot.yml` before upgrading TypeScript,
jsdom, or Vitest across majors. Do not bypass dependency conflicts with
`--force` or `--legacy-peer-deps`.

The scoped test CLI overrides are documented in [SECURITY](.github/SECURITY.md).
Check `npm audit` after dependency changes and verify both build and integration
CI before merging them.

## Documentation and releases

- Use `rg` for searches and never use em dashes in text or comments.
- Update [COPY-MATRIX](docs/COPY-MATRIX.md) when copy actions or formats change.
  Keep the README, user guide (`docs/guide/`), architecture, testing guide,
  and changelog aligned with substantive behavior changes. Record measured results, not assumed coverage.
- Follow [RELEASING](docs/RELEASING.md) for releases. Tag the complete release
  commit after updating the changelog, and publish the smoke-tested VSIX to
  both registries. A push or tag alone does not publish the extension.
- Keep credentials, local configuration, and generated artifacts out of
  commits. Do not add AI authorship trailers or AI session links to published
  commits, PRs, issues, or documentation.
