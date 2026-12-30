# Fuzzing and unit-test strategy

**Status: P0 to P2 done and P3 partly done, 2026-11-23 (see [Status](#status)).** Written after the executable (#252), package (#253) and
isolated-reader (#254) merges and the 3D format merges (#245 to #249) added more
hostile-input parsing than everything before them. It records what was measured, what
mature projects do for the same formats, and the order the work is done in. The
binary readers (`src/pe/`, `src/pkg/`, `src/binary/` and the worker that runs them)
come first. [TESTING](TESTING.md#fuzzing) says how to run the targets;
[FUZZING-PRIOR-ART](FUZZING-PRIOR-ART.md) is the earlier VLC and GIMP study this builds
on. Update the measurements here when they are re-taken, with the date.

## What can go wrong

Every reader here is TypeScript, so out-of-bounds writes and use-after-free, the
dominant bug class in C parsers, do not occur. What a hostile file can still do:

| Failure                  | What it costs                                                       | Example in this repo                                                   |
| ------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Unbounded allocation     | The worker (or, before #254, the extension host) runs out of memory | The 642-byte package that took the host to 4 GB (SECURITY.md)          |
| Unbounded time           | A preview that never finishes; a stalled host before #254           | Caps that multiply (pages times entries times members)                 |
| Escaped exception        | A generic "reader failed" page instead of a message                 | `RangeError` from a `DataView` past the buffer                         |
| Wrong or misleading page | The page says something the file did not, or shows engine text      | `function Object() { [native code] }` (found 2026-11-23, below)        |
| Markup or URL injection  | Script or a link in the webview                                     | Mitigated by escaping and CSP; asserted by `markdown-html` and `links` |
| Path or command reach    | A file read or a process started from a name in the file            | OBJ `mtllib` names (host reads `.mtl` files), ffmpeg and LaTeX paths   |

A memory-safe language moves the weight from crashes to resource cost and output
correctness, so a fuzz target that only reports exceptions misses most of what can
go wrong. Google's guidance on fuzz targets asks for determinism, speed, small memory
and no global state ([good-fuzz-target](https://github.com/google/fuzzing/blob/master/docs/good-fuzz-target.md));
the Trail of Bits handbook lists invariants, differential testing and round trips as
oracles beside crashes ([appsec.guide](https://appsec.guide/docs/fuzzing/)). Both
point the same way: decide what a correct answer looks like and check it.

## Baseline, measured 2026-11-23

**Nightly status.** The `3mf` target has failed every night since 2026-11-22, the first
run after the parts tree (#246) merged. It never ran an input: `src/webview/threeMf.ts`
now imports `./parts`, and `fuzz/build.js` builds only a hand-kept list of webview
files, which does not include it, so the built target throws `Cannot find module
'./parts'` at load. No issue was opened because the report job files one only when a
crash input exists. Three nights of a red job went unnoticed.

**Fuzz reach.** Bundling each target with esbuild and listing the `src/` files in its
metafile shows which modules no target reaches. Leaving out the UI-only webview files
(menus, panels, players), these parse or shape untrusted input and no target reaches
them:

| Area           | Unreached                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------ |
| Binary readers | `src/binary/file.ts` (file-backed ranged reads), `src/fileInfoTask.ts`, `src/isolate.ts`         |
| 3D             | `src/webview/glb.ts`, `obj.ts`, `step.ts`, `modelSniff.ts` (OBJ `mtllib` names, header sniffing) |
| Audio          | `src/audioProbe.ts` (ffprobe JSON with every tag in the file)                                    |
| Other          | `src/webview/pdfRecolour.ts`, `src/review/*` beyond the YAML parser, `src/stlSiblings.ts`        |

`pe` and `pkg` reach their readers, but with no seed corpus and no dictionary each
starts every night from bytes with a header written over them.

**Unit coverage.** `vitest --coverage` (v8) over `src/`: 88.6% of lines and 83.3% of
branches overall. The new binary readers are well tested by line and weaker by branch,
and the missed branches are mostly the guards a hostile file is meant to hit:

| Module                  | Lines | Branches | Missed branches are mostly                              |
| ----------------------- | ----- | -------- | ------------------------------------------------------- |
| `src/pkg/xar.ts`        | 95.6  | 85.0     | zlib header checks, TOC attribute fallbacks             |
| `src/pkg/rpm.ts`        | 95.9  | 88.7     | string-scan budget, PGP subpacket length forms          |
| `src/pkg/decompress.ts` | 94.6  | 89.5     | zstd frame count, skippable frames, block-size refusals |
| `src/pkg/msi.ts`        | 97.1  | 90.0     | summary property types, code pages                      |
| `src/pkg/axml.ts`       | 93.3  | 90.9     | string-pool and chunk bounds                            |
| `src/pkg/zipRange.ts`   | 96.9  | 92.0     | DER walk in signature files                             |
| `src/pe/signer.ts`      | 95.8  | 89.3     | certificate fields absent or malformed                  |
| `src/isolate.ts`        | 89.3  | 66.7     | a worker that cannot start, an `error` that is not OOM  |
| `src/webview/glb.ts`    | 90.9  | 76.3     | accessor and buffer-view bounds, sparse accessors       |

Two `findFfmpeg` tests in `tests/videoProxy.test.ts` fail on a machine with ffmpeg on
`PATH`, and `tests/binary/text.test.ts`'s timing test times out under coverage
instrumentation. Neither is a product bug; both are listed under the plan.

**Oracle gaps.**

- The `pkg` target's memory check reads `process.memoryUsage().heapUsed`, which does
  not count `ArrayBuffer` backing stores, and every `Uint8Array` a decompressor or a
  table reader allocates lives there. The worker's `maxOldGenerationSizeMb` has the
  same blind spot (`src/isolate.ts` says so). A typed-array blow-up passes both and is
  stopped only by libFuzzer's `-rss_limit_mb=2048`.
- The `pe` target has no cost checks at all, and was not rerun after the icon reader
  was added.
- No target checks the rendered page beyond its size.

**Found while measuring.** Several lookup tables in the binary renderers are plain
objects indexed by text from the file, so a file can name a member of
`Object.prototype`. An executable whose manifest requests `level="constructor"`
renders as `constructor (function Object() { [native code] })`, and an MSI whose
summary template is `constructor;1033` shows its platform as `function Object() {
[native code] }` (`__proto__` gives `[object Object]`). The text is escaped, so this is
not injection, but the page states something the file did not. The same pattern is in
`deb.ts` (`COMPRESSION[suffix]`), `alpine.ts` (`SCRIPTS[name]`) and the AXML attribute
objects (`axml.ts`, where an attribute named `__proto__` is silently dropped). No
target found it because nothing throws.

## What mature projects do for these formats

From the OSS-Fuzz build scripts and project pages (fetched 2026-11-23):

- **One target per format, plus a catch-all.** assimp builds 15 harnesses: a generic
  importer, a round trip (import, then export to every format), post-processing with a
  fuzz-chosen set of steps, and one per format including OBJ, glTF, GLB and 3MF
  ([assimp build.sh](https://raw.githubusercontent.com/google/oss-fuzz/master/projects/assimp/build.sh)).
  yara builds each file in `tests/oss-fuzz/` as its own binary with its own corpus and
  dictionary ([yara build.sh](https://raw.githubusercontent.com/google/oss-fuzz/master/projects/yara/build.sh)).
  elfutils has three targets over libelf and libdwfl
  ([elfutils build.sh](https://raw.githubusercontent.com/google/oss-fuzz/master/projects/elfutils/build.sh)).
  VLC does the same with one binary per demuxer (see FUZZING-PRIOR-ART).
- **One harness for an archive family works only with good seeds.** libarchive fuzzes
  every format through one harness with no dictionary, and makes up for it with its
  test-suite files and the whole corkami `pocs` collection as seeds
  ([libarchive build.sh](https://raw.githubusercontent.com/google/oss-fuzz/master/projects/libarchive/build.sh)).
  MarkCopy's `pkg` target is in the same position without the seeds.
- **Seeds are small, individual files, kept with the target, and crash inputs are
  added back** ([OSS-Fuzz ideal integration](https://google.github.io/oss-fuzz/advanced-topics/ideal-integration/)).
- **Structure-aware fuzzing when checksums or lengths gate the parser**
  ([structure-aware-fuzzing](https://github.com/google/fuzzing/blob/master/docs/structure-aware-fuzzing.md)).
  Jazzer.js has no custom-mutator hook (none documented; the research pass found none),
  so structure goes in the harness: write the magic and fixed fields, and let
  `FuzzedDataProvider` (in `@jazzer.js/core`) choose counts, offsets and sizes.

The bug classes in those projects' advisories that carry over to TypeScript:

- **Count times stride against the buffer.** In C this overflows; in JavaScript it does
  not wrap but yields a huge count that drives a loop or an allocation. glTF accessors,
  ELF and PE tables, MSI and CFB sector tables all have the shape.
- **Sector and chain tables.** libgsf's OLE reader had an integer overflow in the
  sector allocation table and unvalidated sector sizes (CVE-2024-42415,
  [TALOS-2024-2069](https://talosintelligence.com/vulnerability_reports/TALOS-2024-2069)).
  The TypeScript forms are a FAT chain that loops and a declared sector count far above
  the file; `src/pkg/cfb.ts` caps both, and the fuzzer should be pointed at them.
- **XML tables of contents.** libarchive's xar reader over-read on a crafted TOC
  (CVE-2017-14166, [NVD](https://nvd.nist.gov/vuln/detail/CVE-2017-14166)). For MarkCopy
  the risks are entity expansion and depth, which `src/binary/xml.ts` bounds.
- **Names that become paths.** Apktool wrote outside its output folder from `../` in a
  resources string pool (reported as CVE-2026-39973,
  [NVD](https://nvd.nist.gov/vuln/detail/CVE-2026-39973); not verified independently).
  MarkCopy writes nothing from a package, but the OBJ preview does read files named by
  the file, so `mtlNameProblem` gets a property target.
- **Open CASCADE.** The research pass reported a 2026 batch of OCCT CVEs in its STEP,
  IGES, STL and OBJ readers (for example
  [CVE-2026-42481](https://osv.dev/vulnerability/CVE-2026-42481); not verified
  independently) and found no public fuzz harness for OCCT. MarkCopy runs it as
  WebAssembly in the 3D webview, so a fault costs the webview. That is the boundary
  relied on; MarkCopy fuzzes its own code around the engine, not the engine.

Jazzer.js itself is maintained: 4.0.0 was released on 2026-04-15 and the repository was
last pushed on 2026-11-09 (checked through the GitHub API). It ships five bug
detectors, all on by default: command injection, path traversal, prototype pollution,
remote code execution (`eval` and `Function`) and SSRF
([bug-detectors](https://github.com/CodeIntelligenceTesting/jazzer.js/blob/main/docs/bug-detectors.md)).
`--mode=regression` replays a corpus once without mutating
([fuzz-settings](https://github.com/CodeIntelligenceTesting/jazzer.js/blob/main/docs/fuzz-settings.md)).

## Principles

1. **A target is only as good as its oracle.** Every binary target checks, per input:
   the documented error class or a result; time; JavaScript heap _plus_ array buffers;
   page size; and the page's content (no engine text such as `[native code]`,
   `[object Object]`, `undefined` or `NaN` where a value belongs, and only the markup
   the renderer emits).
2. **Differential where two paths exist.** The worker reads a file through
   `fileSource` (short reads, a real handle); the targets read through `bytesSource`.
   The same bytes through both, and through a source that answers in random short
   pieces, must give the same page. Reading the same input twice must too
   (determinism, no state kept between files).
3. **Per format, plus the catch-all.** A target whose first gate is a magic number
   spends most of a night failing it. The `pkg` target gets per-format variants, as
   `image` has (`pkg-elf`, `pkg-rpm`, ...), each seeded with that format's files. The
   catch-all stays, because routing is itself code under test.
4. **Seeds come from the fixture builders.** The unit tests already build every package
   and executable shape in code (`tests/pkg/*Fixture.ts`, `tests/pe/fixture.ts`). A
   script writes small seeds from them, so the corpus is reproducible, licence-free and
   never a binary of unknown origin. Real files from public test suites can be added
   later, licence checked, under the size caps in TESTING.
5. **Dictionaries per format**: magics, tag numbers, section and table names, XML
   element names, and the prototype names (`constructor`, `__proto__`) that found the
   bug above.
6. **The harness is tested on every pull request.** `npm test` loads every built target
   and replays its committed seeds, so a target that cannot load fails CI the day it
   breaks, not three nights later. The nightly report also opens an issue when a target
   fails without a crash input.
7. **A finding becomes three things**: the fix, a unit test with the input, and the
   input in the seed corpus.

## Plan

Ordered by risk; each step lands with its tests and its measurement.

### P0. Harness integrity

- `fuzz/build.js` derives the files to build from each target's imports (an esbuild
  metafile pass) instead of a hand-kept list. Fixes `3mf` and every future import.
- `tests/fuzzTargets.test.ts`: builds the targets once, loads each, and replays every
  file in its `fuzz/corpus/<name>/` through it.
- `fuzz.yml`: the report job opens or updates `Fuzz target broken: <target>` when a job
  fails with no crash input.

### P1. Binary readers (executables, packages, worker)

- Cost oracle for `pe`; both targets count `arrayBuffers` and `external` with the heap.
- Page oracle for both: the content checks in principle 1.
- Fix the prototype-name lookups (`Object.hasOwn` or a `Map`) in `pe/render.ts`,
  `msi.ts`, `deb.ts`, `alpine.ts`, and build AXML attributes on `Object.create(null)`;
  unit tests with `constructor` and `__proto__` for each.
- Per-format `pkg-<format>` variants in `fuzz/run.js` and the nightly matrix.
- `scripts/make-fuzz-seeds.js` writes seeds for `pe` and every `pkg` format from the
  fixture builders; seeds committed under the TESTING caps.
- Dictionaries `fuzz/dict/pe.dict` and `fuzz/dict/pkg.dict`.
- The `blend` target for Blender files, with seeds and `fuzz/dict/blend.dict` (see "Blender files" below).
- `file-source` differential target: `bytesSource` against a short-read file source
  and against a second read, over the `pkg` and `pe` shapes. An executable is read with
  the task's own `readExe`, which adds the reading of an appended zip: until 2026-12-02 the
  target called `readPe` alone, and the first input with an appended zip failed it. The case
  is a generated seed, `appended-zip.exe` (`pe-appended-zip.exe` under `file-source`).
- Unit tests for the guard branches listed in the coverage table (zstd frame limits,
  xar zlib header, rpm string budget and PGP lengths, msi property types, axml pool
  bounds, isolate start failure and non-OOM errors).

### P2. 3D readers

- `glb` target (`readGlb`, async): output arrays agree in length, triangle count at
  most the cap, every part range inside the model.
- `obj` target: `readObj` with `parseMtl` over MTL text taken from the same input,
  same invariants; `mtlNameProblem` property: an accepted name has no separator, no
  `..`, no colon, no leading dot and no control character.
- `step` target: `readStep` with a stand-in engine whose result is built from the
  input by `FuzzedDataProvider` (meshes, indices outside the vertex range, face color
  ranges, a node tree with cycles and depth). This fuzzes MarkCopy's handling of what
  the engine returns, not OCCT.

### P3. Everything else unreached

- `audio-probe` target over `shapeAudioProbe` (tag text, lengths, numbers), beside
  `video-probe`.
- `stlSiblings`, `pdfRecolour`'s operator filter, and the review timeline as small
  property targets when time allows.
- Make the `findFfmpeg` tests independent of the machine's `PATH`, and give the
  `printable` timing test a budget that survives coverage instrumentation.

## Status

Done on 2026-11-23: all of P0, P1 and P2; from P3, the `audio-probe` target and both
flaky tests (`findFfmpeg` now uses a platform whose only candidate is probed on
`PATH`; the `printable` timing test passes in a normal run and times out only under
coverage instrumentation, so it was left alone). Still open from P3: `stlSiblings`,
`pdfRecolour` and the review timeline. Also open: branch coverage of `glb.ts` (79%),
`zipRange.ts` and `pe/signer.ts`, and a merge of the new evolved corpora on Linux
once a few nightlies have run.

What the work found, each now fixed with a unit test and its input kept as a seed:

| Found by                                 | What                                                                                                                       | Reachable from a real file?                          |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Measuring (the page oracle's motivation) | Lookup tables keyed by file text reached `Object.prototype` (PE execution level, MSI platform)                             | Yes                                                  |
| Measuring                                | The `3mf` target had not loaded for three nights; no issue was opened                                                      | n/a (harness)                                        |
| Measuring                                | `heapUsed` alone hid array-buffer growth from the `pkg` cost check                                                         | n/a (harness)                                        |
| `glb` target, within 20 s                | A JSON list that is not a list (`"scenes":[{"nodes":0}]`) threw a `TypeError` instead of a `GlbError`                      | Yes                                                  |
| `step` target                            | The assembly walk had no visit cap: a shared node is exponential, a cycle endless                                          | Not known: the engine builds a fresh object per node |
| `audio-probe` target                     | A fractional channel count rounded to "0 channels"                                                                         | No: ffprobe reports whole numbers                    |
| Writing `file-source`                    | The target itself first shaped package inputs wrongly; a planted short-read bug showed it was blind                        | n/a (harness)                                        |
| `pkg-age` nightly, 2026-12-12            | The key-material check took two age stanza types for one after changing the marker bytes to `0xcd`, which one of them held | n/a (harness)                                        |
| `pkg-deb` nightly, 2026-12-04            | A Zstandard block whose Huffman weight table takes no bits per symbol made `fzstd` loop forever                            | Yes; the worker's 15 second limit ended it           |
| Reading `fzstd` after that               | A Zstandard block whose sequences write far past its buffer ran for many seconds                                           | Yes; the worker's 15 second limit ended it           |
| `messages` nightly, 2026-12-04           | An extra field named with the empty string passed the review validators and the sidecar reader                             | Yes; the field was never used                        |

## Measurements, 2026-11-23

Linux, one core, local runs straight through Jazzer.js 4 (the nightly runs are 10
minutes each). `cov` and `ft` are libFuzzer's edge and feature counts at the end of the
run; one run each, so a difference of a few percent is noise.

| Run                                        | Time | Runs      | cov                    | ft                        | Findings  |
| ------------------------------------------ | ---- | --------- | ---------------------- | ------------------------- | --------- |
| `pe`, as before (no seeds, no dictionary)  | 60 s | 234,959   | 431                    | 991                       | 0         |
| `pe`, 14 seeds and `pe.dict`               | 60 s | 178,345   | 846                    | 2158                      | 0         |
| `pkg`, as before (no seeds, no dictionary) | 60 s | 301,677   | 564                    | 966                       | 0         |
| `pkg`, 27 seeds and `pkg.dict`             | 60 s | 164,772   | 3156                   | 7233                      | 0         |
| `file-source`, 41 seeds                    | 30 s | 37,979    | 3445                   | 6065                      | 0         |
| `pkg-elf` / `rpm` / `deb` / `msi`          | 30 s | 65k-123k  | 486 / 557 / 541 / 820  | 1163 / 1637 / 1411 / 2397 | 0         |
| `pkg-xar` / `zip` / `alpine` / `dmg`       | 30 s | 110k-140k | 576 / 1132 / 407 / 381 | 1361 / 2558 / 1112 / 741  | 0         |
| `glb`                                      | 30 s | 198,363   | 479                    | 1018                      | 1 (fixed) |
| `obj`                                      | 30 s | 378,069   | 404                    | 1820                      | 0         |
| `step`, million-visit cap                  | 30 s | 2,601     | 249                    | 999                       | 0         |
| `audio-probe`                              | 30 s | 279,624   | 130                    | 292                       | 1 (fixed) |

Seeds and dictionaries doubled `pe`'s reach and multiplied `pkg`'s by 5.6 in the same
time. A per-format variant's `cov` counts one reader and is not comparable with the
catch-all's, which counts all of them. `step` ran under 100 inputs a second because a
shared node made each input walk up to a million nodes; with the target's own cap of
20,000 (`maxNodeVisits`) the same 129 inputs replay in 68 ms instead of 2,108 ms.

Unit coverage after the guard tests (v8, whole suite, 3,676 tests): 88.8% of lines and
83.9% of branches overall (from 88.6 and 83.3). By branch: `decompress.ts` 89.5 to
99.1, `xar.ts` 85.0 to 97.2, `axml.ts` 90.9 to 98.5, `rpm.ts` 88.7 to 92.8, `msi.ts`
90.0 to 93.4, `step.ts` 90.8 to 93.4, `audioProbe.ts` 92.7 to 95.2; `isolate.ts` gained
the worker-start failures.

## Encryption labels (PDF, disk image, OpenDocument, Mach-O)

Readers that say what a file declares about its encryption, without asking for a password or decrypting, are fuzzed as
parsers of untrusted text: what they print goes into the page. Three have a target of their own because each sits
behind structure a random input does not have; the fourth is reached by a variant.

| Reader                                          | Reached by                            | What it does                                                                                                                                                                                                          |
| ----------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/pdfEncryption.ts` (the host-side /Encrypt) | `pdf-encryption`                      | The input is a whole PDF, or the Encrypt dictionary text framed as object 9 of a classic PDF, as the dictionary of a cross-reference stream, or inline in the trailer. The label and permissions are checked as text. |
| `src/pkg/dmgEncryption.ts`                      | `dmg-encryption`, and `pkg-dmg` seeds | Version 2 header and version 1 trailer, as they are or with the magic written over. At most 17 slot lines, a cipher label from a fixed set, a plausible block size, no control characters.                            |
| `src/pkg/odf.ts`                                | `odf`, and `pkg-zip` seeds            | The manifest text goes to `scanManifest`, and the same text sits in an OpenDocument zip read through `readPackage` with the shared oracle. Counts bounded, labels short and clean.                                    |
| Mach-O `LC_ENCRYPTION_INFO(_64)` rows           | `pkg-macho` seeds                     | FairPlay (cryptid 1), another cryptid, and not encrypted, in 32 and 64-bit images.                                                                                                                                    |

The first run of `pdf-encryption` found, in under a second, a `/Filter` name with a `#00` escape that put a NUL into the
label (and a name of any length into it). The handler name is now cleaned with `printable` and clipped to 60 characters;
the input is a seed and the unit test is in `tests/pdfEncryption.test.ts`. `odf` and `dmg-encryption` found nothing.

Smoke runs, 2026-11-26, Windows, one process, 25 s each: `pdf-encryption` 124,927 runs, `cov: 269`, `ft: 928` (after the
fix); `odf` 148,419 runs, `cov: 421`, `ft: 755`; `dmg-encryption` 215,737 runs, `cov: 139`, `ft: 316`; `pkg-macho` 127,312
runs, `cov: 544`; `pkg-zip` 106,937 runs, `cov: 1274`; `pkg-dmg` 150,600 runs, `cov: 419`. No other findings.

## Files that are two formats (`polyglot`)

`readPackage` tries a probe table in order, reads the first format that selects the file, then names the other
formats whose structure it also has and reads the first of those that has a reader. The `pkg` target writes one
format's magic over every input, so it almost never makes a file that is two. The `polyglot` target
(`fuzz/targets/polyglot.fuzz.ts`) builds them. Its first input byte picks a mode: a `pkg` shape with an empty zip
end record appended; the bytes as they are under a name that picks `.apk`, `.jar`, `.exe`, `.pdf` or none; a PE
image read as the executable preview reads it, with its appended data read through `readAppended`; or the
structural tests in `src/binary/signatures.ts` on their own.

Beyond the shared page and cost oracle, it asserts that the first reading is the one the same reader gives on its own
(`bound` of the direct call, so the second step never changes it), that `also` names no format twice and never the
primary, that it reads the first named format that has a reader, exactly one of a result and an error, with no
second `also` inside and at most 40 sections, that `findZipEnd` returns a record that ends where the file does with
its directory before it, that `looksLikePe` and `looksLikePdf` never say yes without the header they rest on, and
that two readers over the same bytes agree. The shared oracle learned `ul`, `li` and `role` for the notice the page
now writes. Seeds are polyglots built from the fixtures (an MSI, RPM, ELF, Debian package or PE followed by a zip or
a PDF, a zip that holds a PDF and a `startxref` comment, a PE with a zip overlay), written by `fuzz/seeds.ts`.

The `polyglot` target is listed for `src/binary/signatures.ts` (82.1% of its lines from the committed seeds, minimum 77) and added to `pkg/index.ts` (92.2%), `pkg/render.ts` (88.9%), `pkg/model.ts`, `pe/read.ts`, `pe/render.ts` and `binary/reader.ts`.

Smoke run, 2026-11-26, Windows, one process: 25 s, 59,033 runs, `cov: 2805`, `ft: 6962`, no findings.

## Encrypted containers and key files

7-Zip, RAR, OpenPGP, age, KeePass, LUKS, PKCS #12 and PEM files are read by `src/pkg/sevenZip.ts`, `rar.ts`,
`openpgp.ts`, `age.ts`, `keepass.ts`, `luks.ts` and `keyFiles.ts`, on the shared `der.ts`, `base64.ts` and `labels.ts`.
Each is chosen by content, so each is reached through `readPackage` and the `pkg` target: eight new shapes (two or four
for the formats whose first line or magic differs: RAR 5 and 4, age text and armor, OpenPGP messages, keys and a binary
packet, and four PEM labels) and eight variants (`pkg-7z`, `pkg-rar`, `pkg-luks`, `pkg-kdbx`, `pkg-age`, `pkg-pgp`,
`pkg-pkcs12`, `pkg-pem`), each seeded with files from `tests/pkg/encryptionFixture.ts`: encrypted and plain headers,
every KDF and cipher the tests label, an odd version, a damaged LUKS2 JSON area, an indefinite-length PFX, a legacy PEM.
`fuzz/dict/pkg.dict` gained each format's signature, UUIDs and OIDs, the LUKS JSON keys, and the PEM and armor lines.

A new target, `key-encodings`, takes the encodings directly: DER and BER (`Der`: nodes inside their parent, only
`Undetermined` escapes), the tolerant base64 decoder against Node's, PEM block splitting, OpenPGP armor and the age header.
It has its own dictionary.

These files are sensitive, and the rule in `labels.ts` is that salts, IVs, nonces, wrapped keys and stanza arguments are
never read into a result. The fixtures fill all of them with the byte `0xab`, so the page oracle has a check for it
(`checkNoSecrets` in `fuzz/targets/binaryOracle.ts`, called by the `pkg` target for these formats): when the input holds a
run of 12 or more of that byte and the page shows ten of them as hex, or twelve as base64, it fails. Method IDs, KeePass
cipher and KDF IDs and OpenPGP key IDs are public identifiers the readers print as hex on purpose, so those are removed
from the page first. The check was run against a planted leak, and found two false alarms on the way (a mutated 7z coder
ID and an Alpine digest of `abab...`), both now excluded. The nightly run of 2026-12-02 found two more, in `pkg` and
`pkg-luks`: an age plugin stanza type and a LUKS1 hash-spec field held base64 marker text split by control bytes, which
the readers drop before showing a field, so the page joined the pieces into a run the raw file never held. Rules about
which text a field could show missed leaks in review (text joined across a field's NUL terminator excused a digest a
broken reader added), so the check is now differential: when the page shows a marker the file does not hold as shown,
the file is read and rendered again with every `0xab` byte changed to another value. Occurrences of each form are counted
in both pages: markers still shown were made from the file's text, and if the second page shows fewer, the missing ones
came from the marker bytes and the check fails, even when a public field shows the marker too.
`tests/binaryOracle.test.ts` covers both false alarms (a control byte in the LUKS1 hash name, and in the cipher name the
page joins to the mode) and these positive controls: a reader that adds the master key digest to its result, on a plain
fixture, on one whose hash name has the marker's halves around a NUL, and on one whose hash name shows the marker as
public text beside the digest; and a marker planted in the page as hex or base64. The second read happens
only for a page that shows a marker the file does not hold, which a clean page never does. Both cases are generated seeds, rebuilt from the fixtures in `fuzz/seeds.ts` rather than the fuzzer's
inputs (`age-stanza-type-split-marker.seed`, `luks-luks1-hash-spec-split-marker.seed`), named so that `pkg-age` and
`pkg-luks` take them too; each fails the check as it was before the fix. That other value was always `0xcd` until the
`pkg-age` nightly of 2026-12-12 (#372): the input had two stanza types that differed only in an `0xab` and a `0xcd`, so in the
second reading they were one type and one row, and the marker that went with the other row was taken for a leak. The
value is now one from `0xc0` to `0xff` that the file does not hold, or the rarest of them when it holds all 64, in which
case the same false alarm is still possible. `age-stanza-types-swapped-byte.seed` rebuilds the nightly input's case. The check cannot see a leak in a text format whose input holds the
same text (a PEM's base64), so for those it only covers the hex form.

The `polyglot` target on this branch also reads each new format's reader on its own to compare with the first reading.

Smoke runs, 2026-11-26, Windows, one process, 25 s each, no findings after the oracle changes above: `key-encodings`
580,173 runs (`cov: 274`, `ft: 1514`); `pkg-7z` 126,352 (515, 986); `pkg-rar` 152,739 (490, 1026); `pkg-luks` 77,544 (540,
1016); `pkg-kdbx` 134,802 (491, 953); `pkg-age` 118,398 (389, 1037); `pkg-pgp` 128,696 (581, 1224); `pkg-pkcs12` 127,197
(500, 1054); `pkg-pem` 151,751 (514, 1320); `pkg` 59,552 (4642, 9893); `file-source` 14,358 (4846, 7924); `polyglot`
53,474 (3262, 8199).

## Readers added after 2026-11-23, covered 2026-11-26

The binary readers that merged after the first fuzzing pass (Mach-O, Go build
information, DEX, the RPM payload check, stored digests, the Authenticode image hash,
signer detail, zip and Office encryption labels) were reached only by the general
`pe` and `pkg` targets, with seeds that did not hold them. Each now has seeds that
exercise it; five readers that sit behind a whole file whose structure does not
survive mutation also have a target of their own, which takes the reader's own input
directly. A focused target's first input byte picks the stage and the rest is the
input, so one corpus covers every stage.

| Reader                                                       | Reached by                                           | What the target or seeds do                                                                                                                                                               |
| ------------------------------------------------------------ | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mach-O and universal binaries (`macho.ts`)                   | `pkg-macho`                                          | Seeds with every load command the reader decodes, encrypted images, a wide fat header, and a Java class file that carries the fat magic. The universal shape keeps a plausible count.     |
| Go build information (`goBuildInfo.ts`)                      | `go-buildinfo`, and `pkg-elf` and `pe` seeds         | Stage 0 parses module text; stages 1 and 2 read a section, as written or with the magic and a pointer width written over its start. Caps on rows and settings, no control characters.     |
| DEX summary and digests (`dex.ts`)                           | `dex`, and `pkg-zip` seeds                           | The input is a `classes.dex` in a small stored or deflated zip (and a second file), read through `readPackage` with the shared oracle. Adler-32 is checked against a plain definition.    |
| RPM payload walker and streaming decompressors               | `cpio`, and `pkg-rpm` seeds with real stored digests | Stage 0 walks a cpio stream whole, in pieces of the input's choosing and byte by byte, and the names, finish flag and refusal must be identical. Stages 1 to 3 run gzip, zstd and xz.     |
| Stored digests (`storedDigest.ts`)                           | `pkg-rpm`, `pkg-alpine` and `pkg-zip` seeds          | Seeds whose digests match and whose digests do not.                                                                                                                                       |
| PE: Rich header, long section names, load config, image hash | `pe` seeds                                           | A Rich header, a COFF string table behind `/4` names, 32 and 64-bit load configurations, and signed images whose digest is right, wrong, SHA-1 or SHA-256.                                |
| Signer detail DER, APK signing block v2 and v3 (`signer.ts`) | `signer`, and `pe` and `pkg-zip` seeds               | Stage 0 PKCS #7, 1 a bare certificate, 2 and 3 the signing block value. Nothing may throw; the signer count is capped, a thumbprint is 40 hex digits, no field holds a control character. |
| ELF extended counts, GNU property notes, Go notes            | `pkg-elf` seeds                                      | `PN_XNUM` and `SHT_NULL` counts, x86 and Arm property notes, a property that runs past its note, the Go build ID.                                                                         |
| Zip encryption labels                                        | `pkg-zip` seeds                                      | WinZip AE-1 and AE-2 fields, ZipCrypto, and strong encryption.                                                                                                                            |
| Office `EncryptionInfo` (`ooxml/encrypted.ts`)               | `ooxml-encrypted`                                    | Stage 0 the stream (agile, standard, extensible), stage 1 a whole compound file. The notice is one short line without control characters, and a refusal always comes with a notice.       |

The first run of `ooxml-encrypted` found, in 2 seconds, an agile description whose
`cipherAlgorithm` held a control character, which reached the message the preview shows.
`describeEncryptionInfo` now runs the attribute values through `printable`; the input is a
seed and the unit test is in `tests/ooxmlEncrypted.test.ts`. The first run of `signer` stopped
on its own oracle (a `Signer` field present but undefined), which was a bug in the target.

Smoke runs, 2026-11-26, Windows, one process, 25 s each, straight through Jazzer.js
(the nightly runs are 10 minutes). One run each; no findings after the fix above.

| Target            | Runs    | cov  | ft   |
| ----------------- | ------- | ---- | ---- |
| `cpio`            | 293,904 | 230  | 838  |
| `dex`             | 105,322 | 300  | 396  |
| `go-buildinfo`    | 196,130 | 338  | 1320 |
| `signer`          | 359,204 | 410  | 1042 |
| `ooxml-encrypted` | 99,968  | 246  | 591  |
| `pkg-macho`       | 133,899 | 563  | 1233 |
| `pkg-elf`         | 115,506 | 756  | 1809 |
| `pkg-rpm`         | 65,034  | 878  | 2407 |
| `pkg-zip`         | 88,886  | 1529 | 3416 |
| `pe`              | 70,747  | 1437 | 3052 |

Dictionaries: `pkg.dict` and `pe.dict` gained the Mach-O magics and load command ids, the Go
magic and module text keys, the DEX magics, cpio magics and `TRAILER!!!`, WinZip AES fields,
the APK signing block ids, and the ELF property note markers; each focused target has a
dictionary of its own.

## Blender files (`blend`), 2026-11-29

`src/blend/` reads a `.blend` file's header, block list and struct table (the walker, the
struct-table parser, the gzip and Zstandard unpacking, and the thumbnail) for the read-only
preview. The `blend` target (`fuzz/targets/blend.fuzz.ts`, async like `glb`) reads each
input through `readBlend` and `renderBlendHtml` and runs the shared page and cost oracle
(`binaryOracle.ts`): a `BlendError` is the documented refusal, and anything else (a
`RangeError`, a `TypeError`, a `CostError`, a `PageError`) is a finding. Random bytes almost
never begin with `BLENDER`, so input that is not already a `.blend` and is not gzip or
Zstandard gets one of three headers written over its start, picked by byte 31: legacy 64-bit
(`BLENDER-v405`), legacy 32-bit (`BLENDER_v249`) and Blender 5 large (`BLENDER17-01v0501`).
The unmodified input is read as well, so the unpacking and the refusals stay reachable.
`file-source` has a third kind for it: a first byte of `0xe0` to `0xef` reads the rest as a
Blender file, through the worker's task, from a file, in pieces and from memory a second
time, all four of which must agree.

- **Seeds** (`fuzz/corpus/blend/`, 23 files of 7 bytes to 6 KB, written by
  `scripts/make-fuzz-seeds.js` from `tests/blend/fixture.ts`; each is also in
  `fuzz/corpus/file-source/` after a `0xe0` byte): the three layouts, with and without a
  thumbnail; gzip (64-bit and 32-bit); Zstandard as one frame, as many frames with the seek
  table, and as many frames without it; libraries with linked placeholders; file paths under
  the old (`name`, `filename`) and new (`filepath`) field names and an image path held in a
  pointer; the old and new mesh count names (`totvert` and `verts_num`); no DNA1; no ENDB;
  cut off mid-block and inside the header; a block that declares a length past the file; and
  text with a `BLENDER` prefix that is not a blend file.
- **Dictionary** (`fuzz/dict/blend.dict`, 68 entries): the six file headers, the gzip and
  Zstandard magics and the seek table's, block codes (`REND`, `TEST`, `GLOB`, `DNA1`, `ENDB`,
  `OB\0\0`, ...), the struct table's section tags, the struct and field names the reader
  asks for with their pointer and array spellings, and prototype names (`__proto__`,
  `constructor`, `toString`) as a struct, field or data-block name.
- **Oracle**: the page and cost checks above, with the thumbnail's PNG left out of the
  compared info because the reader made it.

Real-file checks were by hand on Blender 5.0 and 5.1 files only. Blender 2.x to 4.x files, the
gzip packing and the 32-bit layout are known from the format and exercised by the synthetic
seeds, not by files saved by those Blender versions.

Measured on Windows, one process, straight through Jazzer.js 4:

| Run                                    | Time  | Runs    | cov | ft   | Findings |
| -------------------------------------- | ----- | ------- | --- | ---- | -------- |
| `blend`, seeds only (start of the run) | n/a   | 24      | 626 | 1201 | 0        |
| `blend`, 23 seeds and `blend.dict`     | 60 s  | 242,785 | 746 | 2202 | 0        |
| `blend`, 23 seeds and `blend.dict`     | 301 s | 967,112 | n/a | n/a  | 0        |

The 60-second run started from an empty evolved corpus. The 301-second run's coverage and
feature counts were not captured, so they are left out. Neither run found a crash, a cost
or a page failure.

Line coverage of the committed seeds replayed once (`node fuzz/coverage-report.js`), with
the minimums set 5 points under it (10 for files under 40 lines): `walk.ts` 177 of 213
(83.1%, minimum 78), `sdna.ts` 110 of 125 (88%, 83), `unpack.ts` 53 of 62 (85.5%, 80),
`read.ts` 204 of 217 (94%, 89), `render.ts` 87 of 90 (96.7%, 91), `index.ts` 4 of 4 and
`model.ts` 2 of 2 (100%, 90). `blend` is also listed for the shared readers it runs:
`binary/reader.ts`, `binary/text.ts`, `binary/html.ts`, `pkg/decompress.ts` (gunzip and
Zstandard) and `pe/icon.ts` (`encodePng`). Their minimums are unchanged; with `blend` added
they measure 91.4%, 100%, 100%, 80.9% and 85%. How much of that each target contributes
was not measured separately.

## Coverage manifest, measured 2026-11-26

A fuzz target that nobody remembers to write for a new parser is the gap this closes.
`fuzz/coverage.json` lists every parser module and the fuzz targets that reach it:

- `parsers`: `{ "src/pkg/rpm.ts": { "targets": ["pkg-rpm"], "minLineCoverage": 70 } }`. A
  target is any name in the nightly matrix, variants included.
- `notParsers`: a file that sits in a parser folder (or is listed on purpose) but reads
  no untrusted bytes or text, with a one-line reason: types only, output escaping, geometry
  over already-validated data.
- `folders`: the directories whose every `.ts` file must be in one of the two. Standalone
  parsers elsewhere in `src/` (CSV, Markdown rendering, the 3D readers, the probes) are
  listed by path and have no folder to catch a new one, so add them by hand.

**The check** is `tests/fuzzCoverage.test.ts`, part of `npm test`. It fails when a file in
a listed folder is in neither table, when a path no longer exists (a rename), when a
target is not in the `fuzz.yml` matrix, and when a file in `fuzz/targets/` is not run
nightly. The message says what to add. It reads files only; nothing is fuzzed.

**The nightly report** is the `coverage` job in `fuzz.yml`, after the fuzz jobs, on
schedule and `workflow_dispatch` only. `node fuzz/coverage-report.js` (`npm run
fuzz:coverage`) replays each listed target's committed seeds in its own process with
`NODE_V8_COVERAGE`, maps V8's ranges on the built `out/fuzz/` files back to the `.ts`
lines through the source maps, unions the coverage over a parser's targets and compares it
with `minLineCoverage`. The table goes to the job summary. A second job with `issues:
write` (the first holds only `contents: read`, because it runs the repository's code)
opens or updates the `Fuzz coverage below threshold` issue, label `fuzz-coverage`, and
closes it when every parser is back above its minimum. Only a run on the default branch
touches the issue; a manual run on another branch still writes the summary and the
artifact. A listed parser that no fuzz target imports counts as 0% and below its
minimum. That is read from `out/fuzz/reached.json`, which `fuzz/build.js` rewrites on
every build with the sources the `*.fuzz.ts` files reach, directly or through other
files. What sits in `out/fuzz/` does not decide it: esbuild leaves an earlier build's
files there, and the build also compiles the support modules in `fuzz/targets/`, so a
parser imported only by a helper that no target uses is compiled without being run.

What the number means, so it is not read as more than it is:

- It is the committed seeds replayed once. The nightly fuzzer mutates from them and from
  its cached corpus, so it reaches at least this much. A threshold guards a regression in
  the seeds and in the harness (a target that stops reaching a reader), not the fuzzer's
  depth.
- A variant (`pkg-rpm`, `image-png`) is replayed as its catch-all, which reads every
  seed of every format, so the variants of one family measure the same.
- A source line counts when the first token of any built line mapped to it ran (V8 block
  coverage through a source map). It is close to what c8 would report on the `.ts` files,
  not identical, and it is not branch coverage.
- Minimums were set from one local run on Windows, 5 points under the measurement (10 for
  files under 40 lines). The first Linux run may differ by a point or two.

Measured, 135 parsers and 9 non-parsers; 17,212 of 22,447 lines (76.7%) overall:

| Area                                 | Parsers | Lines covered | Lowest file (measured)      | Minimums |
| ------------------------------------ | ------- | ------------- | --------------------------- | -------- |
| `src/pkg/`                           | 41      | 81.5%         | `wheel.ts` 54.8             | 49 to 90 |
| `src/pe/`                            | 8       | 88.1%         | `signer.ts` 83.1            | 78 to 90 |
| `src/blend/` (added 2026-11-29)      | 7       | 89.3%         | `walk.ts` 83.1              | 78 to 91 |
| `src/binary/`                        | 9       | 82.9%         | `goBuildInfo.ts` 71.7       | 66 to 95 |
| `src/xlsx/`                          | 5       | 88.9%         | `render.ts` 87.2            | 82 to 85 |
| `src/pptx/`                          | 10      | 77.9%         | `read/shape.ts` 59.7        | 54 to 95 |
| `src/docx/`                          | 14      | 75.8%         | `read/extras.ts` 19.2       | 13 to 95 |
| `src/ooxml/`                         | 9       | 82.2%         | `zip.ts` 64.7               | 59 to 92 |
| `src/messages/`                      | 12      | 96.3%         | `settings.ts` 87.9          | 71 to 90 |
| `src/review/`                        | 5       | 40.2%         | `markdown.ts` 6.7           | 0 to 53  |
| `src/` and `src/webview/` standalone | 22      | 67.8%         | `webview/videoInfo.ts` 11.8 | 6 to 86  |

The G-code entry was measured again on Windows with Node 22 after adding
`inch-arcs.gcode` for units, position resets, parenthesis comments and radius arcs.
The `gcode` fixtures alone covered 469 of 537 mapped lines in `src/webview/gcode.ts`
(87.3%). The minimum is 82%. The `3mf` target also reaches this reader.

The weak spots are the review sidecar (`session.ts`, `markdown.ts`, `timecode.ts`: the
`review` target reaches the YAML parser but little of what reads its output),
`docx/read/extras.ts`, `webview/parts.ts`, `videoProxy.ts` and `webview/videoInfo.ts`.
They are listed honestly with a low minimum; raising seeds there is the next step.

The PDF viewer's `savePosition` and `openLink` messages (and the LaTeX preview's `openLink`) are seeded in `fuzz/corpus/messages/` (`pdf-save-position*.json`, `pdf-open-link*.json`: valid, boundary and rejected forms) and the `messages` target checks what the parser accepts for them: `src/messages/pdf.ts` went from 22 of 25 lines (88%, below its minimum of 90) to 25 of 25 (100%). The `messages` folder row above was remeasured after that. The Markdown surface was seeded the same way (`revealLine`, `autoScroll`, `revealHidden` and `copyCleanSource` with their `docKey` and `docVersion`, and the `docKey` the CSV edit messages now require; the older `reveal-line`, `edit-cell` and `grid-op` seeds had none and were rejected), taking `markdown.ts` from 46 of 68 lines (67.6%, below its minimum of 71) to 68 of 68. The folder is 317 of 329 lines (96.3%), and no parser is below its minimum.

Markdown comments (`media: text`, added 2026-12-03) changed two parsers. The sidecar reader in `src/review/sidecar.ts` now reads a `quote` mapping and a `lines` pair on every note, and writes the kit's flow-style `quote: {exact: ..., prefix: ..., suffix: ...}` with PyYAML's line wrapping; the `review` target seeds it with `text-*.review.yaml` in `fuzz/corpus/review/` (kit-written files: a full review, an empty one, a wrapped long context, punctuation, unicode), adds a text note to every text review it loads (a quote with a comma, a colon, brackets and a snowman) and fails if the reader then refuses what the writer wrote, and `fuzz/dict/review.dict` gained `media: text`, `quote`, `exact`, `prefix`, `suffix` and `lines`. The page's messages are parsed by `src/messages/markdownReview.ts`: the `messages` target lists `reviewReady`, `reviewEnable`, `reviewCopy`, `reviewAdd`, `reviewUpdate`, `reviewDelete` and `reviewRestore` for the Markdown surface, checks that a comment `textReviewAddError` accepts has a quote of at most 4 KiB, context of at most 256 characters, whole-number lines from 1 and no other field, and, for `reviewUpdate`, that `textReviewUpdateError` accepts only a known note with a boolean `done` and/or text within the limit and no other field (so never the quote or lines); it is seeded by `comments-*.json`. The table above has not been remeasured: `src/messages/markdownReview.ts` has a minimum of 80 and `src/review/sidecar.ts` keeps its 53, both set below what the seeds are expected to reach and neither yet measured with `npm run fuzz:coverage`.

The Zstandard decoder (`src/pkg/fzstd.ts`, vendored 2026-12-06) was a dependency before
that, and only `src/` and the targets are instrumented, so the fuzzer ran it without seeing
which branches an input reached. It is now a listed parser, reached by `cpio` (stage 2),
`blend` and `pkg`, with `deb-zst-endless-weights.seed` and `deb-zst-long-sequences.seed`
for the two stalls in the findings table. The committed seeds replayed once cover 372 of its
488 lines (76.2%, minimum 70), and `pkg/decompress.ts` measures 81.7%. Smoke runs on Windows,
one process, 60 s each, no findings: `pkg-deb` 248,364 runs, `cpio` 432,110 runs. The
nightly has run with it instrumented since 2026-12-07. Up to 2026-12-17 the `pkg`,
`pkg-deb`, `cpio` and `blend` jobs had no findings.

The export writers (`ooxml/xhtml.ts`, `docx/build.ts`, `docx/package.ts`,
`pptx/write/*`, `ooxml/write.ts`, `ooxml/tableLimits.ts`) had no target: they read the
preview's serialized XHTML, whose text, `colspan`, `rowspan` and `style` values come from
a document the user did not write. The `export-ooxml` target (seeds in
`fuzz/corpus/export-ooxml/`, dictionary `fuzz/dict/export-ooxml.dict`) parses the input,
builds both a .docx and a .pptx, checks each is a zip and that the same input gives the
same report twice. Its first smoke run, 25 s on Windows, one process: 83,143 runs, cov
845, ft 2864, no finding. The first version of its oracle compared the two docx byte for
byte and failed within 5 seconds: `fflate` stamps each zip entry with the clock, so the
bytes differ between runs a few seconds apart. That is the harness's mistake, not a
finding, but exports are not byte-reproducible for that reason.

Adding a parser: write its target (or seeds for an existing one) and dictionary tokens,
add its path to `parsers` with the targets and a minimum a few points under what
`npm run fuzz:coverage` prints, add the target to the `fuzz.yml` matrix, and add a row to
the tables above, all in the same PR.

## Measuring progress

Re-take, with the date, after each step: the unreached table (the esbuild metafile
pass), branch coverage of the binary modules, and per-target `cov`/`ft` and runs per
second from a 60 s local run on Linux (merge does not record coverage on Windows, see
TESTING). A step is done when its targets run clean for a nightly, their seeds are
committed, and the numbers here are updated.
