#!/usr/bin/env bash
# Verify the .vsix on a published GitHub Release before publishing it by hand.
#
#   bash scripts/verify-release.sh <version> <new-empty-directory>
#
# Downloads the release's .vsix and .sha256 into the directory, then requires
# all three of these to pass: the checksum file agrees with the .vsix, the
# build attestation verifies, and GitHub's recorded digest for the asset equals
# the file's own SHA-256. Prints "VERIFIED <path>" as the very last line, and
# only then. Any failure exits non-zero without printing it.
#
# Every check is spelled out with `if !` and an explicit exit, and nothing here
# is run in a context where `set -e` would be ignored (a command tested by
# `&&`, `||` or `if`, or a subshell on the left of one). Do not call this
# script as `bash verify-release.sh ... && ...` to decide whether to publish
# without also reading the last output line: run it on its own and check it
# printed VERIFIED and exited 0.
set -euo pipefail

repo="owenpkent/markcopy"

if [ "$#" -ne 2 ]; then
  echo "usage: bash scripts/verify-release.sh <version> <new-empty-directory>" >&2
  exit 2
fi
version="$1"
dir="$2"

case "$version" in
  *[!0-9.]* | "" | .* | *. | *..*)
    echo "FAILED: version must look like 1.2.3, got: $version" >&2
    exit 2
    ;;
esac

if [ -e "$dir" ] && [ -n "$(ls -A "$dir")" ]; then
  echo "FAILED: $dir is not empty; use a new empty directory" >&2
  exit 2
fi
mkdir -p "$dir"

tag="v$version"
vsix="markcopy-$version.vsix"

# A failing download exits here under set -e.
gh release download "$tag" -R "$repo" --dir "$dir"

if [ ! -f "$dir/$vsix" ] || [ ! -f "$dir/$vsix.sha256" ]; then
  echo "FAILED: release $tag does not hold $vsix and $vsix.sha256" >&2
  exit 1
fi

cd "$dir"

if ! sha256sum --check "$vsix.sha256"; then
  echo "FAILED: checksum" >&2
  exit 1
fi

if ! gh attestation verify "$vsix" --repo "$repo"; then
  echo "FAILED: attestation" >&2
  exit 1
fi

own="$(sha256sum "$vsix" | cut -d' ' -f1)"
recorded="$(gh release view "$tag" -R "$repo" --json assets --jq ".assets[] | select(.name == \"$vsix\") | .digest")"
if [ -z "$own" ] || [ "$recorded" != "sha256:$own" ]; then
  echo "FAILED: release asset digest ($recorded) does not match the file (sha256:$own)" >&2
  exit 1
fi

echo "VERIFIED $PWD/$vsix"
