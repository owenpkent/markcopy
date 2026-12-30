# Releasing MarkCopy

How to cut a release and publish to both the VS Code Marketplace and Open VSX. This happens in **two separate phases**: cutting the release in git, and publishing to the registries. They are not the same step (see [Release steps](#release-steps)).

## One-time setup: automated release (GitHub Actions)

[`.github/workflows/release.yml`](../.github/workflows/release.yml) runs when a `vX.Y.Z` tag is pushed. It builds the `.vsix` once, records a build provenance attestation, attaches the file and its SHA-256 to a GitHub Release, and, after a reviewer approves the `release` environment, publishes that same file to the Marketplace and Open VSX with tokenless (OIDC) trusted publishing. It uses no secrets. Set up these four things once, before the first tagged release:

**First run, v1.9.0 on 2026-11-28.** Sections a and b were set up through the GitHub API (the `release` environment with `owenpkent` as required reviewer and a `v*.*.*` tag rule; the `release tags` ruleset blocking deletion and force pushes). The `build` job took 25 s and `github-release` 8 s, both green; the release was published (not a draft) with the `.vsix` and its `.sha256`. `bash scripts/verify-release.sh 1.9.0 <new dir>` printed `VERIFIED` against the live release (checksum, `gh attestation verify` and GitHub's asset digest). The registry jobs then waited for approval as designed. Sections c and d were filled in on the Marketplace and Open VSX web pages while they waited (policy `markcopy-release`; trusted publisher `OwenPKent/markcopy`, both with workflow `release.yml` and environment `release`). The packaged file was installed into a throwaway profile, which listed `owenpkent.markcopy@1.9.0` with the SHA-256 recorded on the release, and opened `sample.md`, `sample.csv` and `sample.pdf` for the smoke check. After approval, `publish-marketplace` (23 s) and `publish-openvsx` (22 s) both reported `Published OwenPKent.markcopy v1.9.0` with tokenless trusted publishing, so a publisher owned by a personal Microsoft account can use it.

### a. The `release` environment

1. On GitHub: **Settings** → **Environments** → **New environment**, name it `release`.
2. Under **Deployment protection rules**, tick **Required reviewers** and add `owenpkent`. Untick **Prevent self-review** if you are the only maintainer, otherwise you cannot approve your own release.
3. Under **Deployment branches and tags**, choose **Selected branches and tags** → **Add deployment branch or tag rule** → type **Tag**, pattern `v*.*.*`.
4. **Save protection rules.**

### b. Protect release tags

1. **Settings** → **Rules** → **Rulesets** → **New ruleset** → **New tag ruleset**.
2. Name it `release tags`, set **Enforcement status** to **Active**.
3. **Target tags** → **Add target** → **Include by pattern** → `v*`.
4. Tick **Restrict deletions** and **Block force pushes** (this stops a tag being moved or deleted after it is cut).
5. **Create**.

### c. Marketplace trusted publishing policy

1. Open <https://marketplace.visualstudio.com/manage>, pick the `OwenPKent` publisher, and open its **Trusted Publishing** page.
2. Add a policy: a name (`markcopy-release`), repository owner `owenpkent`, repository `markcopy`, workflow file `release.yml`, environment `release`.
3. Save. The job needs `id-token: write` (it has it) and runs `npx vsce publish --oidc --packagePath dist-release/*.vsix`; see [Publishing extensions](https://code.visualstudio.com/api/working-with-extensions/publishing-extension).

> **A personal Microsoft account publisher works.** `OwenPKent` is owned by a personal Microsoft account; its **Trusted Publishing** page accepted the policy, and v1.9.0 published through it on 2026-11-28. If a later publish is refused, follow [When a job fails](#when-a-job-fails) and, if the Marketplace is the registry missing the version, the [token fallback](#token-fallback-when-trusted-publishing-is-refused) before 2027-01-27 (it publishes the verified release file and never rebuilds). After that date the Marketplace has no token route: fix trusted publishing and re-run, as [When a job fails](#when-a-job-fails) says.

### d. Open VSX trusted publisher

1. Sign in at <https://open-vsx.org>, avatar → **Settings** → **Trusted Publishers** (you must own the namespace; the Publisher Agreement stays signed as before).
2. Register a trusted publisher. Open VSX scopes it to one extension, so the form needs **Publisher** GitHub, **Namespace** `OwenPKent` and **Extension** `markcopy`, then the GitHub fields: owner `owenpkent`, repository `markcopy`, workflow file `release.yml` (the file name only), environment `release`. Field labels are from the [form's source](https://github.com/eclipse-openvsx/openvsx/blob/main/webui/src/pages/user/trusted-publishing/register-trusted-publisher-dialog.tsx) on 2026-11-24.
3. Save. The publish step runs `npx ovsx publish <file> --trusted-publishing` and exchanges the job's OIDC token for a 15-minute publishing token. Open VSX matches on the workflow file with the ref stripped, so the environment is what ties it to an approved run.

## Manual fallback: tokens

Everything below this point is the manual token path. It remains the fallback if a workflow publish fails, and it is how every release went out before this workflow existed.

> ⚠️ **The Marketplace PAT path ends on 2027-01-27.** Microsoft retires global Azure DevOps PATs that day ([announcement](https://devblogs.microsoft.com/devops/retirement-of-global-personal-access-tokens-in-azure-devops/); on 2026-10-23 it was postponed from 2026-12-01, which some Microsoft pages still show), and the Marketplace token has to be global (**All accessible organizations**; an org-scoped token fails with a 401, as noted below). After that date the manual Marketplace path stops working. Trusted publishing is then the only Marketplace route unless the publisher moves to an organizational Entra tenant. Open VSX tokens are unaffected, and so is its manual path.

### VS Code Marketplace (publisher `OwenPKent`)

First create the publisher (needed either way):

1. Create the publisher at <https://marketplace.visualstudio.com/manage>. The publisher **ID must equal** `package.json` → `publisher` (`OwenPKent`).

Then authenticate `vsce` with a **Personal Access Token (PAT)**. This publisher is owned by a **personal Microsoft account (MSA)** (`owen.p.kent@gmail.com`), so a PAT is the only working method (the token-free Entra path is rejected; see the warning below).

2. Create an Azure DevOps organization, signed in as the **same account that owns the publisher**. This is already done for this publisher (the `owenpkent` org), so it is a first-time-only step. If you ever need it again: <https://aex.dev.azure.com> → **Create new organization** (accept the defaults; the org name and any project are irrelevant). `aex.dev.azure.com` is the reliable entry point only while no org exists yet, because plain <https://dev.azure.com> redirects a fresh account to the marketing page.
3. Create the PAT at <https://dev.azure.com/owenpkent/_usersSettings/tokens> → **New Token**. (That page works now that the org exists; you can also reach it from **User Settings**, the gear icon top-right, _not_ the avatar, → **Personal access tokens**.) Two settings are load-bearing:
   - **Organization = All accessible organizations.** An org-scoped token fails with a 401 even when the scopes are right.
   - **Scope: Marketplace → Manage**, behind **Show all scopes**.

   Set the expiration to the maximum (1 year) while you are there. The default is 30 days, and a silently expired token is what broke publishing just before the 0.8.0 release. Copy the token; it is shown once.

4. Keep the PAT in `.env` (see [Publishing secrets](#publishing-secrets-env)). To publish with it, follow the [token fallback](#token-fallback-when-trusted-publishing-is-refused), which verifies the attested file and passes it to `vsce`. Do not run `npm run publish:vsce` on its own: without a package path it builds a new package from the checkout, with different bytes from the release.

> ⚠️ **The Entra ID / `--azure-credential` path does NOT work for this publisher (do not waste time on it).** `az login` + `npm run publish:vsce:azure` (and even a hand-minted `az account get-access-token` used as a `--pat`) fail with `InvalidAccessException: "The requested operation is not allowed."`, even with `az login` done and the account as publisher **Owner**. That path requires an _organizational_ Entra identity added to the publisher as a member; a personal MSA and its auto-created "Default Directory" tenant are rejected. This is a known, unresolved vsce limitation ([microsoft/vscode-vsce#976](https://github.com/microsoft/vscode-vsce/issues/976)). The `publish:vsce:azure` script is kept only for a possible future move to a real Entra org tenant.

### Open VSX (for Cursor / VSCodium / Windsurf)

1. Sign in at <https://open-vsx.org> with **GitHub**.
2. **Sign the Eclipse Foundation Publisher Agreement**: avatar → **Settings** → sign the agreement. This is the #1 gotcha; publishing fails until it is signed.
3. Create an access token: avatar → **Settings** → **Access Tokens** → **Generate new token**. Copy it (shown once).
4. Create the namespace once (must match the publisher): `npx ovsx create-namespace OwenPKent -p <OVSX_TOKEN>`. (If it already exists, skip.)

> Open VSX's manual path is token auth. Its OIDC route is the trusted publisher in [section d](#d-open-vsx-trusted-publisher), used by the workflow; a token is needed here only for the fallback.

### Verified publisher badge (optional)

**VS Code Marketplace**: on <https://marketplace.visualstudio.com/manage>, open the publisher and start **domain verification**: add the DNS TXT record it shows to a domain you control. Once verified, the listing gets the blue verified checkmark.

**Open VSX**: verification means claiming ownership of the namespace. File a public issue on [EclipseFdn/open-vsx.org](https://github.com/EclipseFdn/open-vsx.org/issues) using the **"Claim namespace ownership"** template. The strongest evidence tier (Option 1) applies here: the namespace is also a VS Code Marketplace publisher, and the published extension's `package.json` repo is owned by the requesting GitHub account. An Eclipse Foundation admin reviews the issue and tags it `granted`, after which the verified checkmark appears on the listing and namespace members can be managed from the open-vsx.org profile. The claim for `OwenPKent` was filed 2026-07-19 as [EclipseFdn/open-vsx.org#11947](https://github.com/EclipseFdn/open-vsx.org/issues/11947).

## Publishing secrets (`.env`)

Both registries need a token (see [Manual fallback: tokens](#manual-fallback-tokens) for how to mint them). The simplest, repeatable way to hold them is a local `.env` file: `vsce` reads `VSCE_PAT` and `ovsx` reads `OVSX_PAT` from the environment automatically, so once `.env` is loaded the publish commands take no extra flags.

1. Create your `.env` once from the template and paste in the two tokens:

   ```bash
   cp .env.example .env
   # then edit .env and set VSCE_PAT= and OVSX_PAT=
   ```

   `.env` is gitignored (`.env.example` is the committed template). Real tokens never get committed, and `.vscodeignore` keeps `.env*` out of the packaged `.vsix`.

2. Load `.env` into the shell you will publish from. This has to be re-run in each new shell:

   ```bash
   # Git Bash / macOS / Linux
   set -a; source .env; set +a
   ```

   ```powershell
   # PowerShell
   Get-Content .env | ForEach-Object {
     if ($_ -match '^\s*([^#=]+)=(.*)$') {
       [Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim())
     }
   }
   ```

3. Confirm they are set before publishing:
   ```bash
   # Git Bash: should print non-empty values
   echo "vsce=${VSCE_PAT:+set} ovsx=${OVSX_PAT:+set}"
   ```
   ```powershell
   # PowerShell
   "vsce=$([bool]$env:VSCE_PAT) ovsx=$([bool]$env:OVSX_PAT)"
   ```

With `.env` loaded, the publish steps below need no `-p` flag. They pass the packaged `.vsix` to each registry so both receive the artifact you smoke-tested. If you would rather not use a file, run `npx vsce login OwenPKent` for the Marketplace and supply `OVSX_PAT` through your shell or secret manager for Open VSX.

## Pre-release checklist

Everything here happens **before** Phase 1 below; nothing in it is destructive, so it can be redone freely until it all passes.

- [ ] `main` is green in CI and your working tree is clean (`git status`). After pulling, run `npm ci` so `node_modules` matches the lockfile (see [A stale `node_modules`](#a-stale-node_modules-fails-npm-run-vsix)).
- [ ] The local gate passes: `npm run lint && npm test && npm run format:check && npm run compile`. (`npm test` is the unit suite and the webview E2E suite together.)
- [ ] No `Fuzz crash:` issue is open (the nightly [fuzz workflow](../.github/workflows/fuzz.yml) files one per failing target; see [Fuzzing](TESTING.md#fuzzing)). A fixed crash has a regression test in `tests/`.
- [ ] Integration tests pass: `npm run test:integration` (on Linux: `xvfb-run -a npm run test:integration`).
- [ ] The manual pass in [docs/TESTING.md](TESTING.md) is done: the ★ smoke rows plus the sections a change touched for a **patch**, the full checklist (including the paste-target pass) for a **minor or major**. (1.7.0, a minor, went out at the maintainer's choice on a quick Extension Development Host pass over the 3D viewer it changed: an STL, the sample 3MF, a section and a comparison, and a sliced print. The other previews were not re-checked by hand. 1.8.0, also a minor, went out the same way: Extension Development Host passes during review over what it added, namely GLB and STEP (`sample.glb`, `sample.step`), the parts panel and its dock beside Section, G-code with **Open as Text**, OBJ with its `.mtl` colors and the top-level **Parts** menu entry, and nozzle playback, including a narrow split editor. Integration tests ran green in CI on each of its pull requests and were not run locally. 1.9.0, also a minor, went out the same way: Extension Development Host passes on 2026-11-24 over Restricted Mode (a Markdown preview still shown, no LaTeX compile offered), a trusted LaTeX compile (asked first, shell escape off), the executable preview on `notepad.exe` and `kernel32.dll`, the package preview on a Windows Installer `.msi`, a JRE `.jar` and a MarkCopy `.vsix`, and a right-click menu opened near the bottom edge. No Debian, RPM, Alpine, disk image or macOS package was opened in the editor. 1.9.1, a patch of six fixes, went out on the local gate and CI alone (integration tests green on each pull request, not run locally): the ★ rows were not walked by hand before tagging, and the fixes were checked by unit, jsdom and headless Chrome tests, as each changelog entry says. The packaged file was then opened in a throwaway profile, as below. 1.10.0, a minor, went out the same way: integration tests green in CI on each pull request, not run locally, and the ★ rows not walked by hand before tagging. During review the maintainer tried Markdown comments in the Extension Development Host (Add Comment, the highlight, the context menu); the audio and video level meters were checked by unit, jsdom and headless Chrome tests but not opened in a real window. 2.0.0 went out the same way: integration tests green in CI on each pull request, not run locally, and the ★ rows not walked by hand before tagging. No manual pass was made for this release: the dialog after an export and the PDF reload were checked by unit and jsdom tests, not in a real window. 2.0.1, a patch, went out with integration tests green in CI, not run locally, and the ★ rows not walked by hand before tagging. The copy fixes were tried in a real VS Code driven by a script (overlapping copies, slides and tables as Markdown); a refused clipboard and Ctrl+C were covered by automated tests only, and the Video and Audio Notes layout was measured in headless Chrome, not opened in a real window. 2.0.2, a patch with no change under `src/` (the Apache-2.0 license, the third-party notices file and development dependencies), went out with integration tests green in CI on each of its pull requests, not run locally, and with no manual pass: every file under `dist/` and `media/` in the package CI built was compared with the published 2.0.1 package, and all 191 were byte-identical.) Rows marked ☑ are covered by the two commands above and want a glance rather than a careful pass, provided both actually ran green.
- [ ] [CHANGELOG.md](../CHANGELOG.md) `[Unreleased]` matches what actually shipped since the last tag (`git log v<last>..HEAD --oneline` is the ground truth), and user-facing changes are reflected in [README.md](../README.md) and `docs/`.
- [ ] If visuals changed, assets are regenerated and committed: `npm run icon` and `npm run screenshot`.
- [ ] The version bump you intend (patch / minor / major) matches the changelog contents.

## Release steps

Releasing has **two phases**, and it is easy to think you are done after the first. **Phase 1 puts the release in git; Phase 2 is what actually ships it to users.** Pushing a commit does **not** publish anything. Pushing a `vX.Y.Z` tag starts [`release.yml`](../.github/workflows/release.yml), which builds and attaches the `.vsix` to a GitHub Release but publishes to the registries only once you approve the `release` environment, so the extension stays at whatever version is currently live on the Marketplace / Open VSX until you do (or, on the manual fallback, until you run the `publish:` commands by hand). Confirm what is actually live at any time with:

```bash
npx vsce show OwenPKent.markcopy                       # Marketplace
curl -s https://open-vsx.org/api/OwenPKent/markcopy    # Open VSX (see .version)
```

### Phase 1: cut the release in git

1. Start from a clean, freshly pulled `main` with green CI, run `npm ci`, and have the [pre-release checklist](#pre-release-checklist) done.
2. Bump the version: `npm version patch --no-git-tag-version` (or `minor` / `major`). This updates `package.json` and `package-lock.json` without committing or tagging. Create the tag in step 6 after the changelog and any regenerated assets are committed, so the tag contains the complete release.
3. Update [CHANGELOG.md](../CHANGELOG.md): move the `[Unreleased]` entries under a new `[x.y.z] - YYYY-MM-DD` heading and refresh the compare links.
4. Sanity checks: `npm run lint && npm test && npm run format:check && npm run compile`. (CI runs these too, including `prettier --check .` over Markdown, but they are fast locally.)
5. If visuals changed, regenerate assets: `npm run icon` and `npm run screenshot`.
6. Commit on a release branch, merge it through a pull request, then tag the merge commit. `main` is protected (a pull request and green CI are required, for admins too), so the release commit cannot be pushed to it directly, and the tag has to wait for the merge so it lands on the commit that is actually on `main`:
   ```bash
   git checkout -b release/x.y.z
   git add -A && git commit -m "chore: release x.y.z"
   git push -u origin release/x.y.z
   gh pr create --base main --title "chore: release x.y.z" --body "..."
   # once CI is green:
   gh pr merge --squash
   git checkout main && git pull --ff-only
   git tag -a vx.y.z -m vx.y.z
   git push origin vx.y.z
   ```
   The release now exists in git, and the tag push starts the release workflow. **Nothing is live to users yet.**

### Phase 2: publish to the registries

#### Primary path: the release workflow

Needs the [one-time setup](#one-time-setup-automated-release-github-actions) done.

1. Pushing the tag (step 6) starts **Release** in the repository's Actions tab. The `build` job fails if the tag differs from `package.json`'s version or the tagged commit is not on `main`, packages the `.vsix` with `vsce package`, checks that it carries `THIRD-PARTY-NOTICES.txt` (`scripts/check-vsix-notices.js`), writes `markcopy-<version>.vsix.sha256`, and attests the file. `github-release` then creates the GitHub Release with both files and that version's CHANGELOG section as its notes.
2. Wait for the GitHub Release to appear. The registry jobs sit at **Waiting**; do not approve them yet. Smoke-test the exact file they will publish. Download it into a clean directory and verify it:
   ```bash
   check=$(mktemp -d)    # a fresh directory every time, never one left over from a past release
   gh release download v<version> -R owenpkent/markcopy -D "$check"
   (cd "$check" && sha256sum --check markcopy-<version>.vsix.sha256)
   gh attestation verify "$check/markcopy-<version>.vsix" -R owenpkent/markcopy
   ```
   Use `"$check/markcopy-<version>.vsix"` for the smoke test below, and `rm -r "$check"` when done.
3. Run the packaged-extension smoke check from [Smoke-testing the file](#smoke-testing-the-file) on that file: install it into a throwaway profile, open a Markdown file, a CSV, and a PDF with the same flags, and confirm the preview, a couple of copy actions, one CSV cell edit, and light/dark. If anything is wrong, do not approve: reject the deployment and fix forward with a new version.
4. Open the run and, when `publish-marketplace` and `publish-openvsx` show **Waiting**, click **Review deployments**, tick `release`, and **Approve and deploy**. One approval releases both. The same approval from a terminal (1.9.1 was approved this way), where `<run>` is the run's id:
   ```bash
   env=$(gh api repos/owenpkent/markcopy/actions/runs/<run>/pending_deployments --jq '.[].environment.id')
   gh api -X POST repos/owenpkent/markcopy/actions/runs/<run>/pending_deployments \
     -F "environment_ids[]=$env" -f state=approved -f comment="Smoke-tested" > /dev/null
   ```
   The two jobs are independent, so one registry failing does not stop the other; if one fails, see [When a job fails](#when-a-job-fails).
5. Verify both registries:
   ```bash
   npx vsce show OwenPKent.markcopy
   curl -s https://open-vsx.org/api/OwenPKent/markcopy
   ```
   Registry lag and a flapping version are normal for a few minutes; see [Troubleshooting Phase 2](#troubleshooting-phase-2).
6. The [security advisory](#after-both-registries-show-the-version) still applies after both registries show the version.

#### When a job fails

Start from the job that failed on the run page; this table is the only entry point.

| Failed job                                                              | Go to                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build`, rejected the tag (`does not match` or `is not on origin/main`) | [The tag is wrong](#the-tag-is-wrong)                                                                                                                                                                                                                                                          |
| Any job, for any other reason                                           | Click **Re-run failed jobs**. If the run can no longer be re-run, or it fails again for a reason a re-run cannot fix, [check where this exact version is live](#the-tag-is-wrong): one registry has it, publish the same verified file to the other (no bump); neither has it, cut a new patch |
| `publish-marketplace` or `publish-openvsx`, trusted publishing refused  | [Token fallback](#token-fallback-when-trusted-publishing-is-refused), by registry; the Marketplace has no token route after 2027-01-27                                                                                                                                                         |

Never publish an existing tag by hand from a fresh build, a fresh checkout or a fresh worktree: a local build is different bytes from the attested ones, and a later `main` can carry the same version number with different code. The only manual publication is the token fallback below, and it publishes the attested artifact.

`github-release` is safe to re-run. If a release for the tag exists, it first checks that the release is not a draft, holds only the two files this run built, and that each one present is byte-identical to this run's, and only then uploads what is missing. Any conflict, or any failure to read the release list, stops it with nothing changed. A draft left by an interrupted run fails with instructions to delete it (`gh release delete v<version>` keeps the tag) before the next re-run. Never create the release by hand.

##### The tag is wrong

The `build` job rejects a tag when it differs from `package.json`'s version (the log says `does not match`), or when its commit is not on `main` (`is not on origin/main`), for example because the tag was cut before the release pull request merged. A fetch or network error in that step is not a rejection: re-run the job instead. Before concluding the tag is wrong, re-check locally:

```bash
git fetch --tags origin
git merge-base --is-ancestor v<version> origin/main && echo "on main"
git show v<version>:package.json | rg '"version"'
```

Only when the mismatch is confirmed, which only a rejected tag in `build` can mean (nothing has been published then), is the fix forward: the tag is protected, so never move or delete it. For a failure in a later job that a re-run cannot fix, first check what each registry serves for **this exact version** (never the latest-version listing, which lags after a publish and shows a limited history):

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://open-vsx.org/api/OwenPKent/markcopy/<version>    # 200 published, 404 not (yet)
npx @vscode/vsce show OwenPKent.markcopy --json | jq -r --arg v <version> '.versions | map(.version) | index($v) != null'    # true or false
```

Treat anything else (an error, a timeout, `false` straight after a publish) as inconclusive and ask again a few minutes later; see [Troubleshooting Phase 2](#troubleshooting-phase-2) for the propagation delay. Then decide per registry:

- **Neither has the version**: cut a new patch (below).
- **One has it**: do not bump. Publish the same verified file to the other:
  - Open VSX missing: the [token fallback](#token-fallback-when-trusted-publishing-is-refused), at any date.
  - Marketplace missing, before 2027-01-27: the token fallback. After it, tokens no longer work: fix trusted publishing (policy, environment, workflow name; section c) and **Re-run failed jobs** while the run is still within GitHub's 30-day re-run window. If the run is too old, the Marketplace cannot receive this version until trusted publishing works or the publisher moves to an organizational tenant. That is a maintainer decision, not something to work around by repackaging.

Cut a new patch only when neither registry has the version. Pick the next free patch version before preparing the replacement release commit. The ordinary `npm version patch` can land on the mistaken tag itself, so check that the new tag is unused on the remote, and that neither registry has it (the two commands above), and bump again if it is taken:

```bash
git ls-remote --tags origin v<new>                     # no output means free
```

Then cut it through Phase 1 and tag that.

##### Token fallback when trusted publishing is refused

The first tagged release is the first test of the Marketplace policy (see the warning in [section c](#c-marketplace-trusted-publishing-policy)). If a publish job is refused and a re-run cannot fix it, publish the file on the GitHub Release for the tag with tokens. The release is the single source: it is what `github-release` verified against the attested build, and what users download. If no release exists for the tag yet, this is not the route: re-run `github-release` first.

Publish only to a registry that does not serve the version (check as above). The Marketplace needs a token for this route, and tokens stop working on [2027-01-27](#manual-fallback-tokens), when Microsoft retires global PATs. After that date the Marketplace has only trusted publishing: there is no token fallback for it. Open VSX tokens are unaffected, so its fallback stays available.

Work from the repository root (the main checkout, where `.env` lives), in Git Bash, and stay there for every step: pass the download directory as a path, never `cd` into it. Do not run `set -e` in your own shell: a failed command would close it. The checks live in a script that stops on any failure instead.

1. Make a fixed, new, empty directory and keep its path (a retry reuses it; `mkdir` fails if it already exists, so remove an old one first): `dir=$HOME/markcopy-<version>-fallback; mkdir "$dir"; echo "$dir"`
2. Run the checks as their own command, not inside `&&`, `||` or `if`: `bash scripts/verify-release.sh <version> "$dir"`. It downloads the release's `.vsix` and `.sha256`, then requires the checksum, `gh attestation verify` and GitHub's recorded asset digest to agree. Publish only if the last line it printed is `VERIFIED <path>` and it exited 0. On any other result stop and investigate; do not publish.
3. Load the tokens (see [Publishing secrets](#publishing-secrets-env)) with `set -a; source .env; set +a`, then publish the verified file with one command per registry, each on its own:
   ```bash
   npx vsce publish --packagePath "$dir/markcopy-<version>.vsix"    # Marketplace, only before 2027-01-27
   npx ovsx publish "$dir/markcopy-<version>.vsix"                  # Open VSX
   ```
4. If a shell closes and you need to retry, start in the repository root again (`cd` there; every command here runs from it, and you never change into `$dir`), set `dir=$HOME/markcopy-<version>-fallback`, and check the file is still intact without leaving the root: `(cd "$dir" && sha256sum --check markcopy-<version>.vsix.sha256)`. Only if that succeeds, load the tokens again and repeat step 3. If it fails, remove the directory and start from step 1.
5. Verify both registries for this exact version, as in step 5 of the primary path and the commands above, then delete `$dir`.

#### Smoke-testing the file

Used by step 3 of the primary path, on the verified release file.

Open a Markdown file, a CSV, and a PDF; confirm the preview, a couple of copy actions, one CSV cell edit, and light/dark. This is a quick re-check of the exact file the registries will receive, not the full manual pass: that already happened in the [pre-release checklist](#pre-release-checklist) (the ★ rows in [docs/TESTING.md](TESTING.md) are the minimum here).

To check the artifact without replacing the copy in your own profile, install it into a throwaway one instead, and open files with the same two flags (0.14.0 was checked this way; 1.5.0 was published without this check, at the maintainer's choice; 1.6.0, 1.6.1, 1.7.0 and 1.8.0 were installed into a throwaway profile, which listed `owenpkent.markcopy@1.6.0`, `owenpkent.markcopy@1.6.1`, `owenpkent.markcopy@1.7.0` and `owenpkent.markcopy@1.8.0`, but no file was opened in it; 1.9.0, 1.9.1 and 1.10.0 were installed the same way and opened `sample.md`, `sample.csv` and `sample.pdf`, and the maintainer checked them before approving; 2.0.0 was published without this check, at the maintainer's choice, after the checksum and the attestation of the release file were verified, and the file each registry then served had the same SHA-256 as the release; 2.0.1 was installed into a throwaway profile, which listed `owenpkent.markcopy@2.0.1`, and a script drove that VS Code through `sample.md` in dark and light, three copy actions, one `sample.csv` cell edit and save, `sample.pdf` and a PowerPoint deck, with screenshots looked at afterwards; both registries then served a file with the same SHA-256 as the release; 2.0.2 was installed into a throwaway profile from the command line, which listed `owenpkent.markcopy@2.0.2`, and no file was opened in it, at the maintainer's choice, because the release file's `dist/` and `media/` were byte-identical to 2.0.1's; its checksum and attestation were verified, `scripts/check-vsix-notices.js` passed on it, and both registries then served a file with the same SHA-256 as the release):

```bash
code --extensions-dir <tmp>/ext --user-data-dir <tmp>/ud --install-extension markcopy-<version>.vsix
code --extensions-dir <tmp>/ext --user-data-dir <tmp>/ud sample.md
```

Glance at the file count and size of the package too (`unzip -l markcopy-<version>.vsix | tail -1`); the build log prints them. Past releases: 0.14.0 was 185 files and 3.54 MB, 0.21.0 and 0.22.0 were 187 files and 3.65 MB, 1.0.0 was 187 files and 3.63 MB, and 1.0.1, 1.0.2 and 1.1.0 were the same, 187 files and 3.63 MB, 1.2.0 was 187 files and 3.65 MB, 1.3.0 was 188 files and 3.67 MB, 1.5.0 was 189 files and 3.7 MB, 1.6.0 and 1.6.1 were 189 files and 3.71 MB, 1.7.0 was 189 files and 3.73 MB, and 1.8.0 was 192 files and 6.77 MB: the three new files are the STEP engine (`media/occt-import-js.wasm.gz`, 3.1 MB) and its two license texts, which account for the jump. 1.9.0 was 193 files and 7.28 MB, 1.9.1 193 files and 7.29 MB, and 1.10.0 196 files and 7.41 MB. 2.0.0 was 197 files and 7.42 MB, one Mermaid chunk file more than 1.10.2. 2.0.1 was the same, 197 files and 7.42 MB. 2.0.2 was 199 files and 7.47 MB: the two new files are `NOTICE` and `THIRD-PARTY-NOTICES.txt` (242 KB before compression). A jump of hundreds of files that no dependency change explains means old build output is being packaged (see [A VSIX much larger than the last one](#a-vsix-much-larger-than-the-last-one)).

#### After both registries show the version

Publish the security advisory, only if the release fixes a security issue (see [Advisories](../.github/SECURITY.md#advisories)). Do this after both registries show the version, so the fix is live on both registries before the details are public. The advisory starts as a draft, normally created from a private report under the repository's Security tab, or opened there with **New draft security advisory** for an issue found internally. Fill in the affected versions (`< x.y.z`), the patched version (`x.y.z`), the severity, and credit for the reporter unless they declined. Then:

- In the UI: Security tab -> Advisories -> the draft -> **Request CVE ID** (leave the CVE field to GitHub) -> **Publish advisory**. GitHub assigns the CVE after publication, normally within a few days.
- With `gh`, which also works for publishing: `gh api -X PATCH repos/owenpkent/markcopy/security-advisories/<GHSA-id> -f state=published`. To ask for a CVE through the API, `gh api -X POST repos/owenpkent/markcopy/security-advisories/<GHSA-id>/cve`. List drafts with `gh api repos/owenpkent/markcopy/security-advisories?state=draft`.
- Add the advisory link to that version's CHANGELOG Security entry, and the CVE once assigned, in a follow-up pull request.

## Troubleshooting Phase 2

Phase 2

The first three came out of the 0.11.0 release, the fourth out of 0.12.0, the fifth out of 0.13.0, the sixth out of 0.14.0, the seventh out of 0.15.0, and the last out of 0.16.0. None of them says what it means.

### `Request timeout: /_apis/gallery` can mean the PAT expired

An expired Marketplace PAT does **not** reliably fail with a 401. It can hang instead, and `vsce` reports the hang rather than the reason:

```
ERROR  Request timeout: /_apis/gallery          # publish
ERROR  Request timeout: /_apis/securityroles    # vsce verify-pat
```

The real message is only visible on a request that happens to get a response:

```
Access Denied: The Personal Access Token used has expired.
```

So **check the token before believing the timeout.** `npx vsce verify-pat OwenPKent` answers this in seconds and without a browser, and it stays useful even while `publish` is timing out (see [verify-pat is the fast way](#verify-pat-answers-while-publish-is-still-timing-out)). If it too hangs, the token list at <https://dev.azure.com/owenpkent/_usersSettings/tokens> shows Status and "Expires on" per token, which is more definitive than any amount of retrying. Delete expired tokens once replaced, so the live one cannot be confused with a dead one at the next release.

Since the token is read from `.env`, confirm the file actually changed after editing it, without printing the secret:

```bash
set -a; source .env; set +a
python -c "import os,hashlib; t=os.environ['VSCE_PAT']; print(len(t), hashlib.sha256(t.encode()).hexdigest()[:12])"
```

### Authenticated Marketplace calls can hang while anonymous ones answer

Independently of the token, requests to the Marketplace's authenticated API can stall for minutes and then time out, while unauthenticated requests to the same host answer in ~0.1s (those are served from the edge and never reach the origin). This is intermittent and clears on its own; it is not something to fix locally.

Confirmed **not** to make a difference: disabling the tool sandbox, forcing IPv4 or IPv6 (`curl -4` / `-6`), `NODE_OPTIONS=--dns-result-order=ipv4first`, `curl` instead of `vsce`, and re-minting the token. Ten-odd attempts failed over roughly an hour and then one succeeded with nothing changed on this side.

A quick way to tell a network stall from a rejected credential, since it answers immediately either way when the path is healthy:

```bash
set -a; source .env; set +a
curl -s -o /dev/null -w '%{http_code} in %{time_total}s\n' \
  -u ":$VSCE_PAT" \
  -H 'Accept: application/json;api-version=3.0-preview.1' \
  'https://marketplace.visualstudio.com/_apis/gallery/publishers/OwenPKent/extensions?api-version=3.0-preview.1' \
  --max-time 30
```

`000` after the full timeout is the network stall: retry later. A `401` or a JSON error body is an answer, and the body names the actual problem.

### `verify-pat` answers while `publish` is still timing out

`vsce verify-pat` and `vsce publish` hit **different endpoints** (`/_apis/securityroles` and `/_apis/gallery`), and in 0.12.0 the first answered normally through a stretch where the second timed out every time. That makes `verify-pat` the fast, browser-free way to split the two causes the timeout can have:

```bash
set -a; source .env; set +a
npx vsce verify-pat OwenPKent
```

- **It succeeds** -> the token is fine and this is the gallery stall. Retry the publish; nothing local needs changing.
- **It reports Access Denied / an expired token** -> mint a new PAT.
- **It hangs too** -> try it a few more times, a minute apart, before falling back to the token list in the browser. In 0.13.0 it hung on two attempts and then succeeded, with anonymous requests to the Marketplace answering in under 0.2s throughout, so a hang on its own is the stall more often than a dead token.

A successful `verify-pat` is also the best moment to retry: in 0.12.0 a publish that had failed repeatedly over ~15 minutes went through on the first attempt made straight after one, which reads as the authenticated path being briefly healthy rather than as a coincidence. So publish immediately on a green `verify-pat` rather than probing further. 0.13.0 went the same way: a loop that checked the live version, ran `verify-pat`, and published the moment it succeeded got through on its third pass, about two minutes in. In 0.14.0 the authenticated path was healthy throughout: `verify-pat` answered at once and the publish went through on the first attempt. 0.16.0 went the same way: both `vsce verify-pat` and `ovsx verify-pat` answered at once and the Marketplace publish succeeded first time. So did 0.18.0, 0.19.1, 0.19.2, 0.20.0, 0.21.0, 0.22.0 and 1.0.0, where both publishes answered in two to three seconds.

The token fallback publishes this way, so retrying is just running that same publish command again on the same downloaded file:

```bash
npx vsce publish --packagePath "$dir/markcopy-<version>.vsix"
```

### After a successful publish, the version flaps

`vsce publish` printing `DONE Published OwenPKent.markcopy v<version>` is authoritative for the upload. The read APIs are **not** immediately consistent afterwards: `npx vsce show` and the gallery `extensionquery` endpoint alternate between the old and new version for a while, because the replicas propagate independently. Immediately after the 0.11.0 publish, six consecutive queries returned the new version once and the old version five times.

0.12.0 was worse: **all six** samples taken right after `DONE Published` reported the old version, and it was still the old version on every read for some minutes after that. So a clean sweep of stale answers is not evidence of a failed publish either -- zero-of-six is a reading this section has seen follow a publish that had in fact succeeded.

So do not read a stale response as a failed publish, and do not republish on the strength of one -- republishing a version number that did upload is the one mistake this section exists to prevent, since the number cannot be reused. Sample it a few times instead: any replica reporting the new version means it is published and still propagating, since an unpublished version appears on none of them. `lastUpdated` lags too, so it is not a tiebreaker.

0.13.0 showed both patterns in one release: straight after `DONE Published`, one of four reads returned the new version, and a batch of six taken a few minutes later all returned the old one.

```bash
for i in 1 2 3 4 5 6; do npx vsce show OwenPKent.markcopy 2>/dev/null | rg -i 'version:' | head -1; done
```

0.14.0 stayed stale for longer: every listing read, from both `vsce show` and the gallery `extensionquery` endpoint, returned 0.13.0 for about eight minutes after `DONE Published`. The download URL for the exact version can end the doubt sooner. During 0.14.0's stale stretch it already returned 200 for 0.14.0, and 404 for a made-up 0.99.0. A 200 proves the version is published. In 0.14.1 the first check, about 40 seconds after `DONE Published`, already returned 200, while the listing stayed on 0.14.0 for about seven minutes, and 0.15.0 went the same way: 200 on the first check, under a minute after `DONE Published`, with `vsce show` still reporting 0.14.1 three minutes later. So did 0.16.0: 200 on the first check, about a minute after `DONE Published`, with `vsce show` still on 0.15.0 a few minutes later. 0.18.0 also returned 200 on the first check, a minute or two after `DONE Published`. 0.19.1 did the same, about a minute after, with `vsce show` and the Open VSX listing both still on 0.19.0 at that moment. 0.19.2 returned 200 on the first check too, within a minute or two, and 0.20.0 returned 200 on the first check about a minute after `DONE Published`, with `vsce show` still on 0.19.2 ten minutes later. 0.21.0 returned 200 on the first check, about 15 seconds after `DONE Published`, and 0.22.0 did too, about a minute after, with `vsce show` still on 0.21.0 six minutes later. 1.0.0 was checked through `vsce show` alone, at 30 second intervals: it reported 0.22.0 for about seven minutes after `DONE Published` and 1.0.0 from the fourteenth check on. 1.9.1, published by the workflow, reported 1.9.0 through `vsce show` for at least eight minutes after `Published`, while the gallery `extensionquery` endpoint already listed 1.9.1 first; `vsce show` caught up by about thirteen minutes. Open VSX showed it within about two minutes. These are measurements, not a guarantee, so a 404 in the first few minutes is still no reason to republish; a 200 is the answer to wait for:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -L \
  "https://marketplace.visualstudio.com/_apis/public/gallery/publishers/OwenPKent/vsextensions/markcopy/<version>/vspackage"
```

### Open VSX 404s a new version for a few minutes

`ovsx publish` printing `Published OwenPKent.markcopy v<version>` does not mean the version is readable yet. After the 0.13.0 publish, `https://open-vsx.org/api/OwenPKent/markcopy/<version>` returned `404 Extension not found` and the extension's own endpoint kept reporting the previous version as latest for about four minutes, then both switched over at once. Wait it out rather than republishing:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://open-vsx.org/api/OwenPKent/markcopy/<version>
```

0.14.0 switched over the same way, all at once, after about three minutes, 0.14.1 within about two and a half, and 0.15.0 after about two and a half as well. 0.16.0 took about two minutes: 404 on the first four checks at 30 second intervals, 200 on the fifth. 0.18.0 took about three: 404 on the first six checks at 30 second intervals, 200 on the seventh. 0.19.1 took about one and a half: 404 on the first three checks at 30 second intervals, 200 on the fourth, with the extension's own endpoint reporting 0.19.1 as latest on the same check. 0.19.2 took about four: 404 on the first seven checks at 30 second intervals, 200 on the eighth. 0.20.0 took about three: 404 on the first five checks at 30 second intervals, 200 on the sixth, with the listing reporting 0.20.0 as latest on the same check. 0.21.0 went the same way: 404 on the first five checks at 30 second intervals, 200 on the sixth, about three minutes after `Published`. 0.22.0 was the slowest so far: 404 on the first nine checks at 30 second intervals, 200 on the tenth, about five and a half minutes after `Published`, with the listing reporting 0.22.0 as latest on the same check. 1.0.0 took longer still, measured through the listing (`/api/OwenPKent/markcopy`) rather than the version URL: it reported 0.22.0 on the first fifteen checks at 30 second intervals and 1.0.0 on the sixteenth, about eight minutes after `Published`. 1.0.1 went the same way: the listing still said 1.0.0 about one minute after `Published`, and both it and the Marketplace reported 1.0.1 by a check at about eight minutes, at 45 second intervals. 1.0.2 was quicker: at 45 second intervals, Open VSX reported it after about four and a half minutes and the Marketplace after about five and a half. 1.1.0 split the other way: Open VSX reported it after about a minute and a half, the Marketplace only after about nine and a half. 1.2.0 was quick on both: the Marketplace download URL returned 200 on the first check, about a minute after `DONE Published`, with `vsce show` still reporting 1.1.0, and the Open VSX listing reported 1.2.0 after about two and a half minutes, at 30 second intervals. 1.3.0 went the same way: the Marketplace download URL returned 200 on the first check, under a minute after DONE Published, and the Open VSX listing reported 1.3.0 on the eighth check at 30 second intervals, about three and a half minutes in. 1.5.0 matched it: the Marketplace download URL returned 200 on the first check, under a minute after DONE Published, and the Open VSX version URL returned 200 on the seventh check at 30 second intervals, about three and a half minutes in. 1.6.0 was much the same: the Marketplace download URL returned 200 on the first check, about a minute after DONE Published, and the Open VSX version URL on the sixth check at 30 second intervals, about three and a half minutes after Published. 1.7.0 kept the Marketplace listing stale for longer than any release noted here: the download URL returned 200 on the first check, about a minute after DONE Published, but `vsce show` reported 1.6.1 on every read for at least eleven minutes; the gallery `extensionquery` endpoint listed 1.7.0 about twelve minutes in, and `vsce show` reported it on the next read after that, twenty-two minutes after publishing. The Open VSX version URL returned 404 on two checks at 30 second intervals and 200 on the third, with the listing on 1.7.0 on the read that followed. 1.8.0, checked at 30 second intervals from a minute or two after both publishes (the GitHub release was cut in between): the Marketplace download URL returned 200 on the first check, the Open VSX version URL on the fourth (about a minute and a half into the checks), and `vsce show` reported 1.8.0 on the seventeenth, about eight and a half minutes in. 2.0.0, published by the workflow and the first publish with `ovsx` 1.5: the Open VSX version URL returned 404 about a minute and a half after `Published` and 200 thirty seconds later, and the listing reported 2.0.0 when it was next read, about seven minutes in. The gallery `extensionquery` endpoint listed 1.10.2 first about a minute after `Published` and 2.0.0 first at roughly eight minutes, with no read in between; the Marketplace download URL returned 200 on that same check, and 404 for a made-up 9.99.0. 2.0.1 was first read about sixteen minutes after both publishes, and by then the Open VSX version URL and listing, the Marketplace download URL and the gallery endpoint all had it, so how quickly they switched over was not measured. For 2.0.2 the Open VSX listing and version URL switched between two reads thirty seconds apart, a few minutes after its publish job. The Marketplace download URL served 2.0.2, with the release's SHA-256, about eight minutes after its publish job finished, while the gallery endpoint still listed 2.0.1 as the newest; the gallery listed 2.0.2 about ten minutes after the job, with a `lastUpdated` of that moment. Request the download URL with `GET`: a `HEAD` request (`curl -I`) returned 405 on every one of twelve checks over those minutes, which says nothing about the version.

### A VSIX much larger than the last one

`vsce package` ships everything in `media/` except source maps, and the webview build names its split chunks by content hash (`media/chunk-[name]-[hash].js`). Until #94, each build wrote new chunks beside the previous build's and nothing removed them, so every leftover went out with the next release. The 0.13.0 VSIX on GitHub holds 865 files and 10.24 MB (sizes here are in the units `vsce` prints), with eight KaTeX and eleven Mermaid chunks; the clean 0.14.0 package is 185 files and 3.54 MB with one of each. Nothing broke, because the entry bundles never load a stale chunk, but 0.13.0's download was about three times the size of 0.14.0's.

`esbuild.web.js` now clears `media/chunk-*.js` before each build, and `vscode:prepublish` runs a full build before packaging, so this should not recur. 0.14.1 was the first release packaged with the fix, straight after a dev build and with no manual clean: 185 files and 3.54 MB, every code file byte-identical to 0.14.0's. If a packaged count still jumps, list what is new and clear the generated files. `git clean -fdX` removes only gitignored files, never the tracked ones in `media/`:

```bash
unzip -l markcopy-<version>.vsix | tail -1                     # files in the package
unzip -l markcopy-<version>.vsix | rg -c 'chunk-katex'         # one per KaTeX version in use
git clean -ndX -- media dist                                    # dry run: what would be removed
git clean -fdX -- media dist && npm run vsix
```

### A VSIX of tens of thousands of files

The first 0.15.0 package came out at 69,611 files and 250.51 MB instead of 185 files and 3.54 MB. `vsce` does not read `.gitignore`, only `.vscodeignore`, and two git worktrees that coding agents had left under `.claude/worktrees/` were full checkouts, `node_modules` included, so `vsce` packaged both. Nothing was published: the size line `vsce` prints while packaging gave it away, the worktrees were removed (their branches were already merged), and the repackaged VSIX was 185 files again. `.vscodeignore` now excludes `.claude/**`. Before packaging, `git worktree list` should show only the main checkout, and the `.vsix` file count is still the check that catches anything else:

```bash
git worktree list                                  # only the main checkout
unzip -l markcopy-<version>.vsix | tail -1         # about 199 files
```

### A stale `node_modules` fails `npm run vsix`

The first `npm run vsix` for 0.16.0 failed because the local `node_modules` predated the Dependabot bumps (dompurify, katex, pdfjs-dist) that had landed on `main`. `npm ci` fixed it and the repackaged VSIX was normal: 185 files and 3.54 MB, as in 0.14.0. Run `npm ci` after every pull of `main` before the gate and packaging, not only when a build breaks.

## Notes

- Packaging from source runs `vscode:prepublish`, which invokes `npm run package` to make a production build. Publishing an existing `.vsix` skips rebuilding and uploads that artifact; the release steps above use this path for both registries.
- The Marketplace signs every extension server-side on publish, and VS Code checks that signature on install. Open VSX signing was not confirmed when this was written (2026-11-24). Neither registry offers a publisher-managed signing key.
- Tokens are needed only for manual publication (the token fallback and the first-time setup): a Marketplace **PAT** for VS Code and an **Open VSX token** for Open VSX. The normal tagged release uses trusted publishing on both registries and needs neither (v1.9.0 did, 2026-11-28). Keep both out of git via a local `.env` (see [Publishing secrets](#publishing-secrets-env)); `.env` is gitignored and `.vscodeignore` keeps it out of the `.vsix`.
- The Entra ID path (`--azure-credential`) would require moving the publisher to an organizational Entra tenant with a service principal added as a publisher member, and was not worth it for a solo publisher. The release workflow uses the Marketplace's own Trusted Publishing instead, which needs no tenant; v1.9.0 confirmed that a personal-account publisher can use it.
