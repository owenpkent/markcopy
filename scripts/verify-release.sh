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

own="$(sha256sum "$vsix" | cut -d' ' -f1)"
if ! printf '%s' "$own" | LC_ALL=C awk '{ exit !($0 ~ /^[0-9a-f]{64}$/) }'; then
  echo "FAILED: could not compute the file's SHA-256" >&2
  exit 1
fi

# The checksum file must be exactly one record, for exactly this VSIX, and its
# hash must be the file's own. `sha256sum --check` alone accepts whichever
# files the checksum file happens to list.
lines="$(awk 'END { print NR }' "$vsix.sha256")"
if [ "$lines" != "1" ]; then
  echo "FAILED: checksum file must hold exactly one line" >&2
  exit 1
fi
if ! LC_ALL=C awk -v want="$own" -v name="$vsix" '
  { n = split($0, f, /[ \t]+/)
    file = f[2]; sub(/^\*/, "", file)
    exit !(n == 2 && f[1] == want && file == name && f[1] ~ /^[0-9a-f]{64}$/) }' "$vsix.sha256"; then
  echo "FAILED: checksum file does not hold this file's hash under the name $vsix" >&2
  exit 1
fi

if ! sha256sum --check "$vsix.sha256"; then
  echo "FAILED: checksum" >&2
  exit 1
fi

if ! gh attestation verify "$vsix" --repo "$repo"; then
  echo "FAILED: attestation" >&2
  exit 1
fi

# One call for the draft flag, the tag and the asset digest. The draft flag is
# converted with tostring, never tested with `jq -e`, which exits 1 on false.
meta="$(gh release view "$tag" -R "$repo" --json isDraft,tagName,assets --jq "(.isDraft | if type == \"boolean\" then tostring else error(\"isDraft missing\") end) + \" \" + .tagName + \" \" + ((.assets[] | select(.name == \"$vsix\") | .digest) // \"\")")"
read -r is_draft got_tag recorded <<< "$meta"
if [ "$is_draft" != "false" ]; then
  echo "FAILED: release $tag is not published (draft: $is_draft)" >&2
  exit 1
fi
if [ "$got_tag" != "$tag" ]; then
  echo "FAILED: release tag is $got_tag, expected $tag" >&2
  exit 1
fi
if [ "${recorded:-}" != "sha256:$own" ]; then
  echo "FAILED: release asset digest (${recorded:-none}) does not match the file (sha256:$own)" >&2
  exit 1
fi

echo "VERIFIED $PWD/$vsix"
