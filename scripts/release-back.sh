#!/bin/sh
# The way back from a bad release: an older release made the newest again. The release workflow runs this when it is
# started by hand with a version (`.github/workflows/release.yml`, its `latest` job, behind the same approval as a
# release), then `scripts/publish-latest.sh` for that version: `latest.json` names the older release again, signed, so
# a new install takes it and no copy updates to the bad one. Nothing is built or uploaded: the older release's own
# files are named, as they were when it was the newest.
#
# The version is typed by a person, so it is checked before anything reads it as a ref: it is a final release's tag,
# this checkout has that tag, and its commit is on main, as every release's was when it was built. Then the install
# script that release shipped replaces this checkout's, so the site serves the installer that release was tested with.
#
#     scripts/release-back.sh v0.3.3 && scripts/publish-latest.sh v0.3.3 ../briefydev.github.io
#
# A copy that already took the bad release stays on it: a copy takes only a higher version
# (`src/core/update-check.ts newer`). It leaves with the next release, which carries the fix.
set -eu
[ $# -eq 1 ] || { echo "usage: scripts/release-back.sh <tag>" >&2; exit 2; }
tag=$1
cd "$(dirname "$0")/.."
refuse() {
  echo "no way back: $1 — nothing changed" >&2
  exit 1
}
# Said without the value: it is not known to be a name yet. One line of digits and dots first, then the shape.
shape="a release is named by its tag, v<major>.<minor>.<patch>, and a pre-release is never the newest"
case "$tag" in
  *[!v0-9.]*) refuse "$shape" ;;
esac
printf '%s\n' "$tag" | grep -qxE 'v[0-9]+\.[0-9]+\.[0-9]+' || refuse "$shape"
git rev-parse -q --verify "refs/tags/$tag^{commit}" > /dev/null || refuse "no tag $tag in this checkout (git fetch --tags)"
git merge-base --is-ancestor "refs/tags/$tag" origin/main || refuse "$tag is not on main, so no release was built from it"
git checkout -q "refs/tags/$tag" -- scripts/install.sh
echo "back to $tag: its install script is in this checkout; scripts/publish-latest.sh $tag <site> signs it as the newest"
