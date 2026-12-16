#!/bin/sh
# A release made the newest. Since 2026-12-11 the release workflow's `latest` job runs this once the owner approves
# it in the `release` environment, and pushes the site (`scripts/release-key.sh --ci` sets that up); by hand, as
# below, it stays the way when that job cannot run or the backup key signs. After a tag's workflow put the four
# binaries and their `.sha256` on the GitHub release (`.github/workflows/release.yml`), this writes `latest.json`
# from those sums — one platform to a line, which `scripts/install.sh` reads — signs it with the release key
# (`ssh-keygen -Y sign`, namespace briefy-release; `src/core/release-sig.ts` checks it), and puts it, its `.sig` and
# `install.sh` in a checkout of the site briefy.sh is served from (briefydev/briefydev.github.io, its CNAME). It
# commits there and pushes nothing: `git push` in the site is the step that makes the release live, and every
# install's daily check finds it.
#
#     scripts/publish-latest.sh v0.2.0 ../briefydev.github.io
#
# `BRIEFY_SIGNING_KEY` names the key (default ~/.ssh/briefy-release) — the release key, or its backup where that one
# is the key at hand (`scripts/release-key.sh --backup`); `BRIEFY_REPO` the repository the release is on. `BRIEFY_DOWNLOADS` the other
# address its files are at (https://dl.briefy.sh), unset where they are on GitHub alone.
set -eu
[ $# -eq 2 ] || { echo "usage: scripts/publish-latest.sh <tag> <site checkout>" >&2; exit 2; }
tag=$1
site=$2
key="${BRIEFY_SIGNING_KEY:-$HOME/.ssh/briefy-release}"
repo="${BRIEFY_REPO:-briefydev/Briefy}"
version="${tag#v}"
cd "$(dirname "$0")/.."
[ -f "$key" ] || { echo "no release key at $key: scripts/release-key.sh makes it once" >&2; exit 1; }
[ -d "$site/.git" ] || { echo "$site is not a checkout of the site" >&2; exit 1; }

# **What goes live is what the tag built** (2026-11-16). Run from a tree whose key was never committed, this signed
# a release with a key no binary and no install script carried, put an `install.sh` on the site that refuses every
# install ("this install script carries no release key yet"), and said it goes live. So, before anything is fetched
# or signed: the tag's own manifest names this version — a binary says its manifest's version, and `install.sh`
# installs none that says another — and the binaries the tag built and the install script that goes to the site
# both carry the public half of the key that signs here, as their release key or as its backup.
refuse() {
  echo "$1: nothing signed" >&2
  exit 1
}
# **A pre-release is never made the newest** (2026-11-28). An installed copy compares versions number by number
# (`src/core/update-check.ts newer`), which reads `0.2.0-rc.1` as newer than `0.2.0`: a copy that took the candidate
# would never take its final. Until that compare knows a tag, what is signed as the latest is a final.
case "$version" in
  *-*) refuse "$version is a pre-release: an installed copy reads it as newer than ${version%%-*} and would never take that final — sign a final as the latest" ;;
esac
[ -f "$key.pub" ] || refuse "no public half of the release key at $key.pub"
pub=$(cut -d ' ' -f 1,2 "$key.pub")
git rev-parse -q --verify "refs/tags/$tag^{commit}" > /dev/null || refuse "no tag $tag in this checkout (git fetch --tags)"
built=$(git show "$tag:package.json" | sed -n 's/^  "version": "\([^"]*\)".*/\1/p' | head -n 1)
[ "$built" = "$version" ] || refuse "$tag was built from a manifest that says ${built:-no version}, not $version"
git show "$tag:src/core/release-sig.ts" | grep -qF -e "RELEASE_KEY = '$pub'" -e "BACKUP_KEY = '$pub'" ||
  refuse "the binaries $tag built do not carry $key.pub (scripts/release-key.sh, commit it, then tag)"
grep -qxF -e "KEY='$pub'" -e "BACKUP_KEY='$pub'" scripts/install.sh ||
  refuse "scripts/install.sh in this checkout does not carry $key.pub (scripts/release-key.sh, or check out the release's commit)"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

gh release download "$tag" -R "$repo" -p '*.sha256' -D "$tmp"
{
  printf '{\n  "version": "%s",\n  "files": {\n' "$version"
  sep=''
  # The four the release workflow builds, by the names it gives them.
  for platform in darwin-arm64 darwin-x64 linux-arm64 linux-x64; do
    sum=$(cut -d ' ' -f 1 "$tmp/briefy-$platform.sha256")
    hub="https://github.com/$repo/releases/download/$tag/briefy-$platform"
    # `BRIEFY_DOWNLOADS`: the folder the release's files were also put in, which serves them faster. GitHub is then the
    # backup, for a copy that cannot fetch from it.
    file=$hub
    backup=''
    [ -z "${BRIEFY_DOWNLOADS:-}" ] || { file="$BRIEFY_DOWNLOADS/$tag/briefy-$platform"; backup=", \"backup\": \"$hub\""; }
    # The same binary gzipped, where the release has it: under half the bytes. A copy from before 2026-12-16 reads `url`.
    gz=''
    [ ! -f "$tmp/briefy-$platform.gz.sha256" ] || gz=", \"gz\": \"$file.gz\", \"gzSha256\": \"$(cut -d ' ' -f 1 "$tmp/briefy-$platform.gz.sha256")\""
    printf '%s    "%s": { "url": "%s", "sha256": "%s"%s%s }' "$sep" "$platform" "$file" "$sum" "$gz" "$backup"
    sep=',
'
  done
  printf '\n  }\n}\n'
} > "$site/latest.json"
rm -f "$site/latest.json.sig"
ssh-keygen -Y sign -q -f "$key" -n briefy-release "$site/latest.json"
cp scripts/install.sh "$site/install.sh"
git -C "$site" add latest.json latest.json.sig install.sh
git -C "$site" commit -q -m "briefy $version"
echo "briefy $version signed into $site — it goes live with: git -C $site push"
