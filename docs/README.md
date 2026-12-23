# MarkCopy documentation

## Using MarkCopy

- [User guide](guide/README.md): getting started, each format, copying, exporting, and settings.
- [Copy matrix](COPY-MATRIX.md): every right-click action and exactly what it puts on the clipboard.

## Developing MarkCopy

- [Contributing](../.github/CONTRIBUTING.md): setup, build, and debugging.
- [Architecture](ARCHITECTURE.md): how the extension host, webviews, and clipboard fit together.
- [Testing](TESTING.md): the automated suites and the manual release checklist.
- [Releasing](RELEASING.md): cutting and publishing a release.
- [Security](../.github/SECURITY.md): CSP, sandboxing, and reporting a vulnerability.

### Design notes

Background and decisions for individual features, kept for maintainers:

- [Excel preview](XLSX-DESIGN.md)
- [PowerPoint support](PPTX-DESIGN.md)
- [Image viewer](IMAGE-DESIGN.md)
- [Video review](VIDEO-REVIEW-DESIGN.md)
- [Hidden data structure inspector](HIDDEN-DATA-DESIGN.md): proposed, not built
- [Security and fuzzing prior art (VLC, GIMP)](FUZZING-PRIOR-ART.md)
- [Binary viewer prior art (Ghidra, Detect It Easy, PE-bear and others)](BINARY-VIEWER-PRIOR-ART.md): what they show that the executable and package previews do not
- [Binary reader prior art (Ghidra)](GHIDRA-PRIOR-ART.md): what Ghidra's PE, ELF, Mach-O and container readers do, and what MarkCopy could take
- [Fuzzing and unit-test strategy](FUZZING-STRATEGY.md): the plan after the executable, package and 3D merges, and its measurements
