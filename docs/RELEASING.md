# Releasing MarkCopy

How to cut a release and publish to both the VS Code Marketplace and Open VSX. This happens in **two separate phases**: cutting the release in git, and publishing to the registries. They are not the same step (see [Release steps](#release-steps)).

## One-time setup: automated release (GitHub Actions)

[`.github/workflows/release.yml`](../.github/workflows/release.yml) runs when a `vX.Y.Z` tag is pushed. It builds the `.vsix` once, records a build provenance attestation, attaches the file and its SHA-256 to a GitHub Release, and, after a reviewer approves the `release` environment, publishes that same file to the Marketplace and Open VSX with tokenless (OIDC) trusted publishing. It uses no secrets. Set up these four things once, before the first tagged release:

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
3. Save. The job needs `id-token: write` (it has it) and runs `npx @vscode/vsce publish --oidc`; see [Publishing extensions](https://code.visualstudio.com/api/working-with-extensions/publishing-extension).

> **Unknown: a personal Microsoft account publisher.** `OwenPKent` is owned by a personal Microsoft account, and no source says whether such a publisher can use Trusted Publishing or only organization-owned ones. The first tagged release is the test. If the policy cannot be created or the publish is refused, use the [manual fallback](#manual-fallback-tokens) below for that release.

### d. Open VSX trusted publisher

1. Sign in at <https://open-vsx.org>, avatar → **Settings** → **Trusted Publishers** (you must own the namespace; the Publisher Agreement stays signed as before).
2. Register a trusted publisher. Open VSX scopes it to one extension, so the form needs **Publisher** GitHub, **Namespace** `OwenPKent` and **Extension** `markcopy`, then the GitHub fields: owner `owenpkent`, repository `markcopy`, workflow file `release.yml` (the file name only), environment `release`. Field labels are from the [form's source](https://github.com/eclipse-openvsx/openvsx/blob/main/webui/src/pages/user/trusted-publishing/register-trusted-publisher-dialog.tsx) on 2026-11-24.
3. Save. The publish step runs `npx ovsx publish <file> --trusted-publishing` and exchanges the job's OIDC token for a 15-minute publishing token. Open VSX matches on the workflow file with the ref stripped, so the environment is what ties it to an approved run.

## Manual fallback: tokens

Everything below this point is the manual token path. It remains the fallback if a workflow publish fails, and it is how every release went out before this workflow existed.

> ⚠️ **The Marketplace PAT path ends on 2027-01-27.** Microsoft retires global Azure DevOps PATs that day ([announcement](https://devblogs.microsoft.com/devops/retirement-of-global-personal-access-tokens-in-azure-devops/); on 2026-10-23 it was postponed from 2026-12-01, which some Microsoft pages still show), and the Marketplace token has to be global (**All accessible organizations**; an org-scoped token fails with a 401, as noted below). After that date the manual Marketplace path stops working. Trusted publishing is then the only route unless the publisher moves to an organizational Entra tenant. Open VSX tokens are unaffected.

### VS Code Marketplace (publisher `OwenPKent`)

First create the publisher (needed either way):

1. Create the publisher at <https://marketplace.visualstudio.com/manage>. The publisher **ID must equal** `package.json` → `publisher` (`OwenPKent`).

Then authenticate `vsce` with a **Personal Access Token (PAT)**. This publisher is owned by a **personal Microsoft account (MSA)** (`owen.p.kent@gmail.com`), so a PAT is the only working method (the token-free Entra path is rejected; see the warning below).

2. Create an Azure DevOps organization, signed in as the **same account that owns the publisher**. This is already done for this publisher (the `owenpkent` org), so it is a first-time-only step. If you ever need it again: <https://aex.dev.azure.com> → **Create new organization** (accept the defaults; the org name and any project are irrelevant). `aex.dev.azure.com` is the reliable entry point only while no org exists yet, because plain <https://dev.azure.com> redirects a fresh account to the marketing page.
3. Create the PAT at <https://dev.azure.com/owenpkent/_usersSettings/tokens> → **New Token**. (That page works now that the org exists; you can also reach it from **User Settings**, the gear icon top-right, _not_ the avatar, → **Personal access tokens**.) Two settings are load-bearing:
   - **Organization = All accessible organizations.** An org-scoped token fails with a 401 even when the scopes are right.
   - **Scope: Marketplace → Manage**, behind **Show all scopes**.

   Set the expiration to the maximum (1 year) while you are there. The default is 30 days, and a silently expired token is what broke publishing just before the 0.8.0 release. Copy the token; it is shown once.

4. Publish with the PAT at release time: `npm run publish:vsce -- -p <PAT>`, or store it once with `npx vsce login OwenPKent` and then just `npm run publish:vsce`.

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
- [ ] The manual pass in [docs/TESTING.md](TESTING.md) is done: the ★ smoke rows plus the sections a change touched for a **patch**, the full checklist (including the paste-target pass) for a **minor or major**. (1.7.0, a minor, went out at the maintainer's choice on a quick Extension Development Host pass over the 3D viewer it changed: an STL, the sample 3MF, a section and a comparison, and a sliced print. The other previews were not re-checked by hand. 1.8.0, also a minor, went out the same way: Extension Development Host passes during review over what it added, namely GLB and STEP (`sample.glb`, `sample.step`), the parts panel and its dock beside Section, G-code with **Open as Text**, OBJ with its `.mtl` colors and the top-level **Parts** menu entry, and nozzle playback, including a narrow split editor. Integration tests ran green in CI on each of its pull requests and were not run locally.) Rows marked ☑ are covered by the two commands above and want a glance rather than a careful pass, provided both actually ran green.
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

1. Pushing the tag (step 6) starts **Release** in the repository's Actions tab. The `build` job fails if the tag differs from `package.json`'s version or the tagged commit is not on `main`, packages the `.vsix` with `vsce package`, writes `markcopy-<version>.vsix.sha256`, and attests the file. `github-release` then creates the GitHub Release with both files and that version's CHANGELOG section as its notes.
2. Wait for the GitHub Release to appear. The registry jobs sit at **Waiting**; do not approve them yet. Smoke-test the exact file they will publish. Download it into a clean directory and verify it:
   ```bash
   check=$(mktemp -d)    # a fresh directory every time, never one left over from a past release
   gh release download v<version> -R owenpkent/markcopy -D "$check"
   (cd "$check" && sha256sum --check markcopy-<version>.vsix.sha256)
   gh attestation verify "$check/markcopy-<version>.vsix" -R owenpkent/markcopy
   ```
   Use `"$check/markcopy-<version>.vsix"` for the smoke test below, and `rm -r "$check"` when done.
3. Run the packaged-extension smoke check from [step 7](#manual-fallback) on that file: install it into a throwaway profile, open a Markdown file, a CSV, and a PDF with the same flags, and confirm the preview, a couple of copy actions, one CSV cell edit, and light/dark. If anything is wrong, do not approve: reject the deployment and fix forward with a new version.
4. Open the run and, when `publish-marketplace` and `publish-openvsx` show **Waiting**, click **Review deployments**, tick `release`, and **Approve and deploy**. One approval releases both. The two jobs are independent, so one registry failing does not stop the other; if one fails, see [A registry job failed](#a-registry-job-failed).
5. Verify both registries:
   ```bash
   npx vsce show OwenPKent.markcopy
   curl -s https://open-vsx.org/api/OwenPKent/markcopy
   ```
   Registry lag and a flapping version are normal for a few minutes; see [Troubleshooting Phase 2](#troubleshooting-phase-2).
6. Step 13 below (the security advisory) still applies after both registries show the version.

#### When a job fails

Start from the job that failed on the run page; this table is the only entry point.

| Failed job                                            | Go to                                                                       |
| ----------------------------------------------------- | --------------------------------------------------------------------------- |
| `build`, tag or `main` check rejected the tag         | [The tag is wrong](#the-tag-is-wrong): fix the version or tag in Phase 1    |
| `build`, the check itself could not run (fetch error) | Click **Re-run failed jobs**; the tag is fine                               |
| `build`, at any other step                            | [The build failed on an eligible tag](#the-build-failed-on-an-eligible-tag) |
| `github-release`                                      | [`github-release` failed](#github-release-failed)                           |
| `publish-marketplace` or `publish-openvsx`            | [A registry job failed](#a-registry-job-failed)                             |

Never package again for a tag whose `build` job succeeded: a local build is different bytes from the attested ones.

##### The tag is wrong

The `build` job rejects a tag when it differs from `package.json`'s version (the log says `does not match`), or when its commit is not on `main` (`is not on origin/main`), for example because the tag was cut before the release pull request merged. A fetch or network error in that step is not a rejection: re-run the job instead. Before concluding the tag is wrong, re-check locally:

```bash
git fetch --tags origin
git merge-base --is-ancestor v<version> origin/main && echo "on main"
git show v<version>:package.json | rg '"version"'
```

Only when the mismatch is confirmed, nothing has been published and the fix is forward: the tag is protected, so never move or delete it. Pick the next free patch version before preparing the replacement release commit. The ordinary `npm version patch` can land on the mistaken tag itself, so check that the new tag is unused, on the remote and on both registries, and bump again if it is taken:

```bash
git ls-remote --tags origin v<new>                     # no output means free
npx vsce show OwenPKent.markcopy                       # the live Marketplace version
curl -s https://open-vsx.org/api/OwenPKent/markcopy    # the live Open VSX version (.version)
```

Then cut it through Phase 1 and tag that.

##### The build failed on an eligible tag

Only when the tag matched and its commit is on `main`, but `build` failed for another reason (for example `npm ci` or packaging), click **Re-run failed jobs** first. If it keeps failing, use the [manual fallback](#manual-fallback) for that tag.

##### `github-release` failed

The run holds the attested `.vsix` and checksum as the `markcopy-vsix` Actions artifact, and both registry jobs were skipped.

1. Click **Re-run failed jobs**. The job is safe to repeat: if a release for the tag exists, it first checks that the release is not a draft, holds only the two files this run built, and that each one present is byte-identical to this run's. Only then does it upload what is missing. Any conflict fails it with nothing changed. A draft left by an interrupted run fails with instructions to delete it (`gh release delete v<version>` keeps the tag) before the next re-run. Do not create the release by hand. Once it passes, carry on from step 2 of the primary path.
2. Only if the run can no longer be re-run, download the artifact by the run's ID into a new directory and verify it (artifacts are kept 90 days by default, so do this promptly):

   ```bash
   gh run list -R owenpkent/markcopy -w release.yml -b v<version> --json databaseId,conclusion
   gh run download <run-id> -R owenpkent/markcopy -n markcopy-vsix -D release-recovery
   (cd release-recovery && sha256sum --check markcopy-<version>.vsix.sha256)
   gh attestation verify release-recovery/markcopy-<version>.vsix -R owenpkent/markcopy
   ```

   Next, establish the state of the GitHub Release for the tag before publishing anything:

   ```bash
   gh release view v<version> -R owenpkent/markcopy --json isDraft,assets --jq '{isDraft, assets: [.assets[] | {name, digest}]}'
   sha256sum release-recovery/markcopy-<version>.vsix
   ```

   - **No release exists** (the command says `release not found`): carry on.
   - **A release exists** and its `.vsix` digest equals the `sha256sum` above, with no other `.vsix` on it: carry on. If it is a draft, stop and delete the draft first (`gh release delete v<version>` keeps the tag).
   - **Its `.vsix` digest differs, an extra `.vsix` is there, or the command fails for any other reason**: stop and investigate. Do not publish: the release would serve different bytes for the same version.

   Smoke-test the verified file. Then go to [A registry job failed](#a-registry-job-failed), do its step 2 (load the credentials) and step 4 (publish `release-recovery/markcopy-<version>.vsix`), and skip its step 3: the file is already downloaded and verified. The GitHub Release stays missing if there was none; say so in an issue rather than creating it by hand.

##### A registry job failed

`github-release` succeeded, so the GitHub Release already holds the attested `.vsix`. One registry may already have the version; publish only to the one that failed. Never recreate the release.

1. Click **Re-run failed jobs**. It reuses the same artifact and re-runs only the failed registry job (it waits for approval again).
2. If that cannot work (for example the trusted publisher was refused again), work from the repository root, where `.env` lives, and stay there. First load the tokens as in [Publishing secrets](#publishing-secrets-env), so no command carries a credential on its command line or in shell history. Both CLIs read them from the environment (`VSCE_PAT`, `OVSX_PAT`).
3. Unless `release-recovery` already holds the verified file (from [`github-release` failed](#github-release-failed)), download it from the existing GitHub Release once, into a new directory, without changing into it, and verify it:
   ```bash
   gh release download v<version> -R owenpkent/markcopy -D release-recovery
   (cd release-recovery && sha256sum --check markcopy-<version>.vsix.sha256)
   gh attestation verify release-recovery/markcopy-<version>.vsix -R owenpkent/markcopy
   ```
4. Publish that verified file to each registry still missing the version, and only those. For the Marketplace: `npx vsce publish --packagePath release-recovery/markcopy-<version>.vsix`. For Open VSX: `npx ovsx publish release-recovery/markcopy-<version>.vsix`. Mind the [2027-01-27 Marketplace token retirement](#manual-fallback-tokens) above: after that date the Marketplace has no token route. Delete `release-recovery` afterwards.
5. Verify both registries as in step 5 of the primary path.

The first tagged release is also the first test of the Marketplace policy (see the warning in [section c](#c-marketplace-trusted-publishing-policy)). If it fails, follow [A registry job failed](#a-registry-job-failed) to publish that same `.vsix` by hand.

#### Manual fallback

Rule: if a build exists for the tag at all (the run's `markcopy-vsix` artifact or an asset on the GitHub Release), publish exactly that file, verified (`gh attestation verify` plus the recorded SHA-256, or for an older release the asset digest from `gh release view v<version> --json assets --jq '.assets[] | {name, digest}'`), and never package again: see [When a job fails](#when-a-job-fails). Package by hand only when no build exists for the tag, and only from a clean checkout of the tag itself, never from `main` or your working tree: a later `main` can carry the same version number with different code. It has no checksum file or attestation.

```bash
git fetch --tags origin
git worktree add ../markcopy-release v<version>
cd ../markcopy-release
git merge-base --is-ancestor HEAD origin/main && echo "on main"
node -p "require('./package.json').version"     # must equal <version>
git rev-parse HEAD v<version>^{commit}          # the two lines must match
npm ci
```

Run the steps below from that directory, and remove it afterwards (`git worktree remove ../markcopy-release`).

7. Package and smoke-test:

   ```bash
   npm run vsix
   code --install-extension markcopy-<version>.vsix
   ```

   Open a Markdown file, a CSV, and a PDF; confirm the preview, a couple of copy actions, one CSV cell edit, and light/dark. This is a quick re-check of the packaged artifact, not the full manual pass: that already happened in the [pre-release checklist](#pre-release-checklist) (the ★ rows in [docs/TESTING.md](TESTING.md) are the minimum here).

   To check the artifact without replacing the copy in your own profile, install it into a throwaway one instead, and open files with the same two flags (0.14.0 was checked this way; 1.5.0 was published without this check, at the maintainer's choice; 1.6.0, 1.6.1, 1.7.0 and 1.8.0 were installed into a throwaway profile, which listed `owenpkent.markcopy@1.6.0`, `owenpkent.markcopy@1.6.1`, `owenpkent.markcopy@1.7.0` and `owenpkent.markcopy@1.8.0`, but no file was opened in it):

   ```bash
   code --extensions-dir <tmp>/ext --user-data-dir <tmp>/ud --install-extension markcopy-<version>.vsix
   code --extensions-dir <tmp>/ext --user-data-dir <tmp>/ud sample.md
   ```

   Glance at the file count and size `vsce` prints while packaging, too: 0.14.0 was 185 files and 3.54 MB, 0.21.0 and 0.22.0 were 187 files and 3.65 MB, 1.0.0 was 187 files and 3.63 MB, and 1.0.1, 1.0.2 and 1.1.0 were the same, 187 files and 3.63 MB, 1.2.0 was 187 files and 3.65 MB, 1.3.0 was 188 files and 3.67 MB, 1.5.0 was 189 files and 3.7 MB, 1.6.0 and 1.6.1 were 189 files and 3.71 MB, 1.7.0 was 189 files and 3.73 MB, and 1.8.0 was 192 files and 6.77 MB: the three new files are the STEP engine (`media/occt-import-js.wasm.gz`, 3.1 MB) and its two license texts, which account for the jump. A jump of hundreds of files that no dependency change explains means old build output is being packaged (see [A VSIX much larger than the last one](#a-vsix-much-larger-than-the-last-one)).

8. Load your tokens (see [Publishing secrets](#publishing-secrets-env)): `set -a; source .env; set +a` (PowerShell users: use the loader in that section). Then check both before publishing; each answers in seconds and neither publishes anything: `npx vsce verify-pat OwenPKent` and `npx ovsx verify-pat OwenPKent`.
9. Publish the tested artifact to the Marketplace: `npm run publish:vsce -- --packagePath markcopy-<version>.vsix` (reads `VSCE_PAT`). The public listing page can 404 for a few minutes to an hour after a publish while it indexes; that is normal. If this step times out, hangs, or seems not to have taken, see [Troubleshooting Phase 2](#troubleshooting-phase-2) before retrying. Confirm the new version through the registry in step 12.
10. Publish the same artifact to Open VSX: `npm run publish:ovsx -- markcopy-<version>.vsix` (reads `OVSX_PAT`).
11. Cut the GitHub release from the pushed tag, attaching the packaged `.vsix`, with the version's [CHANGELOG.md](../CHANGELOG.md) section as its notes. Not `--notes-from-tag`: the tag message from step 6 is just `v<version>`, so that is all the release would say, which is what 0.18.0 first went out with.
    ```bash
    awk '/^## \[<version>\]/{f=1;next} /^## \[/{f=0} f' CHANGELOG.md > notes.md
    gh release create v<version> markcopy-<version>.vsix --notes-file notes.md
    rm notes.md
    ```
12. Verify both registries show the new version (Phase 2 is done only when both report it):
    ```bash
    npx vsce show OwenPKent.markcopy
    curl -s https://open-vsx.org/api/OwenPKent/markcopy
    ```
13. Publish the security advisory, only if the release fixes a security issue (see [Advisories](../.github/SECURITY.md#advisories)). Do this after step 12, so the fix is live on both registries before the details are public. The advisory starts as a draft, normally created from a private report under the repository's Security tab, or opened there with **New draft security advisory** for an issue found internally. Fill in the affected versions (`< x.y.z`), the patched version (`x.y.z`), the severity, and credit for the reporter unless they declined. Then:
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

Step 9 already publishes this way, so retrying is just running that same command again rather than rebuilding:

```bash
npx vsce publish --packagePath markcopy-<version>.vsix
```

### After a successful publish, the version flaps

`vsce publish` printing `DONE Published OwenPKent.markcopy v<version>` is authoritative for the upload. The read APIs are **not** immediately consistent afterwards: `npx vsce show` and the gallery `extensionquery` endpoint alternate between the old and new version for a while, because the replicas propagate independently. Immediately after the 0.11.0 publish, six consecutive queries returned the new version once and the old version five times.

0.12.0 was worse: **all six** samples taken right after `DONE Published` reported the old version, and it was still the old version on every read for some minutes after that. So a clean sweep of stale answers is not evidence of a failed publish either -- zero-of-six is a reading this section has seen follow a publish that had in fact succeeded.

So do not read a stale response as a failed publish, and do not republish on the strength of one -- republishing a version number that did upload is the one mistake this section exists to prevent, since the number cannot be reused. Sample it a few times instead: any replica reporting the new version means it is published and still propagating, since an unpublished version appears on none of them. `lastUpdated` lags too, so it is not a tiebreaker.

0.13.0 showed both patterns in one release: straight after `DONE Published`, one of four reads returned the new version, and a batch of six taken a few minutes later all returned the old one.

```bash
for i in 1 2 3 4 5 6; do npx vsce show OwenPKent.markcopy 2>/dev/null | rg -i 'version:' | head -1; done
```

0.14.0 stayed stale for longer: every listing read, from both `vsce show` and the gallery `extensionquery` endpoint, returned 0.13.0 for about eight minutes after `DONE Published`. The download URL for the exact version can end the doubt sooner. During 0.14.0's stale stretch it already returned 200 for 0.14.0, and 404 for a made-up 0.99.0. A 200 proves the version is published. In 0.14.1 the first check, about 40 seconds after `DONE Published`, already returned 200, while the listing stayed on 0.14.0 for about seven minutes, and 0.15.0 went the same way: 200 on the first check, under a minute after `DONE Published`, with `vsce show` still reporting 0.14.1 three minutes later. So did 0.16.0: 200 on the first check, about a minute after `DONE Published`, with `vsce show` still on 0.15.0 a few minutes later. 0.18.0 also returned 200 on the first check, a minute or two after `DONE Published`. 0.19.1 did the same, about a minute after, with `vsce show` and the Open VSX listing both still on 0.19.0 at that moment. 0.19.2 returned 200 on the first check too, within a minute or two, and 0.20.0 returned 200 on the first check about a minute after `DONE Published`, with `vsce show` still on 0.19.2 ten minutes later. 0.21.0 returned 200 on the first check, about 15 seconds after `DONE Published`, and 0.22.0 did too, about a minute after, with `vsce show` still on 0.21.0 six minutes later. 1.0.0 was checked through `vsce show` alone, at 30 second intervals: it reported 0.22.0 for about seven minutes after `DONE Published` and 1.0.0 from the fourteenth check on. These are measurements, not a guarantee, so a 404 in the first few minutes is still no reason to republish; a 200 is the answer to wait for:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -L \
  "https://marketplace.visualstudio.com/_apis/public/gallery/publishers/OwenPKent/vsextensions/markcopy/<version>/vspackage"
```

### Open VSX 404s a new version for a few minutes

`ovsx publish` printing `Published OwenPKent.markcopy v<version>` does not mean the version is readable yet. After the 0.13.0 publish, `https://open-vsx.org/api/OwenPKent/markcopy/<version>` returned `404 Extension not found` and the extension's own endpoint kept reporting the previous version as latest for about four minutes, then both switched over at once. Wait it out rather than republishing:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://open-vsx.org/api/OwenPKent/markcopy/<version>
```

0.14.0 switched over the same way, all at once, after about three minutes, 0.14.1 within about two and a half, and 0.15.0 after about two and a half as well. 0.16.0 took about two minutes: 404 on the first four checks at 30 second intervals, 200 on the fifth. 0.18.0 took about three: 404 on the first six checks at 30 second intervals, 200 on the seventh. 0.19.1 took about one and a half: 404 on the first three checks at 30 second intervals, 200 on the fourth, with the extension's own endpoint reporting 0.19.1 as latest on the same check. 0.19.2 took about four: 404 on the first seven checks at 30 second intervals, 200 on the eighth. 0.20.0 took about three: 404 on the first five checks at 30 second intervals, 200 on the sixth, with the listing reporting 0.20.0 as latest on the same check. 0.21.0 went the same way: 404 on the first five checks at 30 second intervals, 200 on the sixth, about three minutes after `Published`. 0.22.0 was the slowest so far: 404 on the first nine checks at 30 second intervals, 200 on the tenth, about five and a half minutes after `Published`, with the listing reporting 0.22.0 as latest on the same check. 1.0.0 took longer still, measured through the listing (`/api/OwenPKent/markcopy`) rather than the version URL: it reported 0.22.0 on the first fifteen checks at 30 second intervals and 1.0.0 on the sixteenth, about eight minutes after `Published`. 1.0.1 went the same way: the listing still said 1.0.0 about one minute after `Published`, and both it and the Marketplace reported 1.0.1 by a check at about eight minutes, at 45 second intervals. 1.0.2 was quicker: at 45 second intervals, Open VSX reported it after about four and a half minutes and the Marketplace after about five and a half. 1.1.0 split the other way: Open VSX reported it after about a minute and a half, the Marketplace only after about nine and a half. 1.2.0 was quick on both: the Marketplace download URL returned 200 on the first check, about a minute after `DONE Published`, with `vsce show` still reporting 1.1.0, and the Open VSX listing reported 1.2.0 after about two and a half minutes, at 30 second intervals. 1.3.0 went the same way: the Marketplace download URL returned 200 on the first check, under a minute after DONE Published, and the Open VSX listing reported 1.3.0 on the eighth check at 30 second intervals, about three and a half minutes in. 1.5.0 matched it: the Marketplace download URL returned 200 on the first check, under a minute after DONE Published, and the Open VSX version URL returned 200 on the seventh check at 30 second intervals, about three and a half minutes in. 1.6.0 was much the same: the Marketplace download URL returned 200 on the first check, about a minute after DONE Published, and the Open VSX version URL on the sixth check at 30 second intervals, about three and a half minutes after Published. 1.7.0 kept the Marketplace listing stale for longer than any release noted here: the download URL returned 200 on the first check, about a minute after DONE Published, but `vsce show` reported 1.6.1 on every read for at least eleven minutes; the gallery `extensionquery` endpoint listed 1.7.0 about twelve minutes in, and `vsce show` reported it on the next read after that, twenty-two minutes after publishing. The Open VSX version URL returned 404 on two checks at 30 second intervals and 200 on the third, with the listing on 1.7.0 on the read that followed. 1.8.0, checked at 30 second intervals from a minute or two after both publishes (the GitHub release was cut in between): the Marketplace download URL returned 200 on the first check, the Open VSX version URL on the fourth (about a minute and a half into the checks), and `vsce show` reported 1.8.0 on the seventeenth, about eight and a half minutes in.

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
unzip -l markcopy-<version>.vsix | tail -1         # about 185 files
```

### A stale `node_modules` fails `npm run vsix`

The first `npm run vsix` for 0.16.0 failed because the local `node_modules` predated the Dependabot bumps (dompurify, katex, pdfjs-dist) that had landed on `main`. `npm ci` fixed it and the repackaged VSIX was normal: 185 files and 3.54 MB, as in 0.14.0. Run `npm ci` after every pull of `main` before the gate and packaging, not only when a build breaks.

## Notes

- Packaging from source runs `vscode:prepublish`, which invokes `npm run package` to make a production build. Publishing an existing `.vsix` skips rebuilding and uploads that artifact; the release steps above use this path for both registries.
- The Marketplace signs every extension server-side on publish, and VS Code checks that signature on install. Open VSX signing was not confirmed when this was written (2026-11-24). Neither registry offers a publisher-managed signing key.
- Both registries require a token for this MSA-owned publisher: a Marketplace **PAT** for VS Code and an **Open VSX token** for Open VSX. Keep both out of git via a local `.env` (see [Publishing secrets](#publishing-secrets-env)); `.env` is gitignored and `.vscodeignore` keeps it out of the `.vsix`.
- The Entra ID path (`--azure-credential`) would require moving the publisher to an organizational Entra tenant with a service principal added as a publisher member, and was not worth it for a solo publisher. The release workflow uses the Marketplace's own Trusted Publishing instead, which needs no tenant; whether a personal-account publisher can use it is untested until the first tagged release.
