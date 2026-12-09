#!/bin/sh
# What a tag must be before a release is built from it (2026-11-16), checked first in the release workflow's
# `binaries` job (`.github/workflows/release.yml`), so a wrong tag fails in seconds and nothing is built or published:
#
#   - the release key is committed. A binary carries `RELEASE_KEY` (`src/core/release-sig.ts`) and believes no update
#     another key signed; built while it is '', it trusts no update at all, and every install of it stays on it.
#     `scripts/install.sh` carries the same key, and both the same backup key or none (2026-11-27).
#   - the tag is `v` and the manifest's version. The binary says the manifest's version, `scripts/install.sh` installs
#     none that says another, and npm publishes the manifest's version, which can never be replaced.
#
#     scripts/release-check.sh v0.2.0
set -eu
[ $# -eq 1 ] || { echo "usage: scripts/release-check.sh <tag>" >&2; exit 2; }
tag=$1
cd "$(dirname "$0")/.."
refuse() {
  echo "release $tag stopped before anything was built: $1" >&2
  exit 1
}
# The manifest's own version line, read as `scripts/publish-latest.sh` reads it.
version=$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' package.json | head -n 1)
[ "$tag" = "v$version" ] ||
  refuse "the tag must be v$version, the version package.json says. Tag that, or change the version, commit it and tag the commit: npm never takes a version twice"
# As `scripts/release-key.sh` writes it: the key's type and the key, nothing else.
grep -qE "^export const RELEASE_KEY = 'ssh-ed25519 [A-Za-z0-9+/]+=*';$" src/core/release-sig.ts ||
  refuse "src/core/release-sig.ts carries no release key, so these binaries would trust no update. Run scripts/release-key.sh, commit what it writes, and tag that commit"
# The backup key (`scripts/release-key.sh --backup`): a key or none, never half a line.
grep -qE "^export const BACKUP_KEY = '(ssh-ed25519 [A-Za-z0-9+/]+=*)?';$" src/core/release-sig.ts ||
  refuse "src/core/release-sig.ts carries a backup key that is not a key. Run scripts/release-key.sh --backup <its .pub file>, commit what it writes, and tag that commit"
# Both believe the same releases: the install script carries the keys the binary does. A key in one of them alone
# signs a release that installs and then takes no update, or one a copy updates to and nobody can install.
key=$(sed -n "s/^export const RELEASE_KEY = '\(.*\)';$/\1/p" src/core/release-sig.ts)
backup=$(sed -n "s/^export const BACKUP_KEY = '\(.*\)';$/\1/p" src/core/release-sig.ts)
grep -qxF "KEY='$key'" scripts/install.sh && grep -qxF "BACKUP_KEY='$backup'" scripts/install.sh ||
  refuse "scripts/install.sh does not carry the keys src/core/release-sig.ts does. Run scripts/release-key.sh (and --backup <its .pub file> where there is a backup), commit what it writes, and tag that commit"
echo "release $tag: package.json says $version, and the release key is committed${backup:+, with its backup}"
