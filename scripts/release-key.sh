#!/bin/sh
# The release key, made once on the owner's machine (2026-10-13): an Ed25519 SSH key, its private half asked a
# passphrase and kept in ~/.ssh (`BRIEFY_SIGNING_KEY` names another place), never in this repository; in CI only as
# the `release` environment's secret (`--ci` below). Its
# public half is written where it is checked: `src/core/release-sig.ts` (the binary) and `scripts/install.sh`.
# Commit both; every binary built after carries it. Run again, it only writes the public half again.
#
#     scripts/release-key.sh
#
# **A backup key** (2026-11-27). With one key, losing it means no installed copy ever takes an update again. So a
# second key is believed too, and only its public half ever comes here. Make it yourself on another machine, with a
# passphrase, and keep its private half there:
#
#     ssh-keygen -t ed25519 -C briefy-release-backup -f ~/.ssh/briefy-release-backup
#
# Bring the `.pub` file alone to this machine, and:
#
#     scripts/release-key.sh --backup briefy-release-backup.pub
#
# It writes that one line's key beside the release key in both files, and nothing else: it makes no key, and it
# reads, asks for and needs no private half, the backup's or the release key's. Anything but a `.pub` file of one
# `ssh-ed25519` public key line is refused, the release key itself too, and both files are left as they were.
# Commit both. Only a copy built after believes the backup, so add it before it is needed. To sign with it, on the
# machine that holds it: `BRIEFY_SIGNING_KEY=~/.ssh/briefy-release-backup scripts/publish-latest.sh <tag> <site>`.
#
# **Signing in the release workflow** (the owner, 2026-12-11: no passphrase typed by hand each release). Run once by
# the owner, on the machine that holds the key:
#
#     scripts/release-key.sh --ci
#
# It makes the repository's `release` environment, with the owner as its required reviewer and only `v*` tags let
# in, so each release waits for one Approve click. It makes a deploy key that may write to the site repository alone;
# its private half goes only into the environment's secret and is deleted here. It asks for the release key's
# passphrase (nothing shows as it is typed), checks it opens the key this repository carries, and puts the key and
# the passphrase into the environment's secrets. Run again, it replaces the secrets and the site's deploy key.
set -eu

if [ "${1:-}" = --ci ]; then
  refuse() {
    echo "$1: nothing set up" >&2
    exit 1
  }
  [ $# -eq 1 ] || { echo "usage: scripts/release-key.sh --ci" >&2; exit 2; }
  cd "$(dirname "$0")/.."
  key="${BRIEFY_SIGNING_KEY:-$HOME/.ssh/briefy-release}"
  repo="${BRIEFY_REPO:-briefydev/Briefy}"
  site="${BRIEFY_SITE_REPO:-briefydev/briefydev.github.io}"
  [ -f "$key" ] && [ -f "$key.pub" ] || refuse "no release key at $key"
  grep -qF "RELEASE_KEY = '$(cut -d ' ' -f 1,2 "$key.pub")'" src/core/release-sig.ts ||
    refuse "$key is not the release key src/core/release-sig.ts carries"
  printf "The release key's passphrase (nothing shows as you type): "
  stty -echo
  IFS= read -r pass || true
  stty echo
  echo
  ssh-keygen -y -P "$pass" -f "$key" > /dev/null 2>&1 || refuse "that passphrase does not open $key"
  me=$(gh api user --jq .id)
  echo "{\"reviewers\":[{\"type\":\"User\",\"id\":$me}],\"deployment_branch_policy\":{\"protected_branches\":false,\"custom_branch_policies\":true}}" |
    gh api -X PUT "repos/$repo/environments/release" --input - > /dev/null
  gh api "repos/$repo/environments/release/deployment-branch-policies" --jq '.branch_policies[] | select(.type == "tag") | .name' |
    grep -qxF 'v*' || gh api -X POST "repos/$repo/environments/release/deployment-branch-policies" -f name='v*' -f type=tag > /dev/null
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  ssh-keygen -q -t ed25519 -N '' -C briefy-site-deploy -f "$tmp/site"
  for id in $(gh repo deploy-key list -R "$site" --json id,title --jq '.[] | select(.title == "briefy release workflow") | .id'); do
    gh repo deploy-key delete "$id" -R "$site"
  done
  gh repo deploy-key add "$tmp/site.pub" -R "$site" --allow-write --title 'briefy release workflow'
  gh secret set SITE_DEPLOY_KEY --env release -R "$repo" < "$tmp/site"
  gh secret set RELEASE_SIGNING_KEY --env release -R "$repo" < "$key"
  printf '%s' "$pass" | gh secret set RELEASE_SIGNING_PASSPHRASE --env release -R "$repo"
  echo "set up: each v* tag's release now waits for your Approve in the release environment, then goes live on briefy.sh"
  exit 0
fi

# `pub`, written as what the binary names `$1` and the install script names `$2`.
written() {
  sed -i.was "s|^export const $1 = '.*';|export const $1 = '$pub';|" src/core/release-sig.ts
  sed -i.was "s|^$2='.*'|$2='$pub'|" scripts/install.sh
  rm -f src/core/release-sig.ts.was scripts/install.sh.was
}

if [ "${1:-}" = --backup ]; then
  refuse() {
    echo "$1: no backup key written" >&2
    exit 1
  }
  [ $# -eq 2 ] || { echo "usage: scripts/release-key.sh --backup <file.pub>" >&2; exit 2; }
  # By its name before a byte of it is read: `ssh-keygen` names the public half `.pub`, and the private half is the
  # file beside it without one — the one a slip of the hand would name here.
  case "$2" in
    *.pub) ;;
    *) refuse "$2 is not a .pub file, and only a key's public half is ever read here" ;;
  esac
  [ -f "$2" ] || refuse "no file at $2"
  # A public half as `ssh-keygen` writes one: the type, the 68 letters an Ed25519 key always is, and a comment or none.
  # A key of another type, a line cut short, a file of several keys and a private half are none of them that.
  [ "$(grep -c '' "$2")" -eq 1 ] && grep -qxE 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}( .*)?' "$2" ||
    refuse "$2 is not one ssh-ed25519 public key line (the .pub file ssh-keygen -t ed25519 writes)"
  pub=$(cut -d ' ' -f 1,2 "$2")
  cd "$(dirname "$0")/.."
  ! grep -qF "RELEASE_KEY = '$pub'" src/core/release-sig.ts ||
    refuse "$2 is the release key itself, and a backup is a second key, made on another machine"
  written BACKUP_KEY BACKUP_KEY
  # Written, or not said: a file that has no such line would leave the owner believing in a backup that is not there.
  grep -qF "BACKUP_KEY = '$pub'" src/core/release-sig.ts && grep -qxF "BACKUP_KEY='$pub'" scripts/install.sh ||
    refuse "src/core/release-sig.ts and scripts/install.sh have no BACKUP_KEY line to write it on"
  echo "backup key $pub written into src/core/release-sig.ts and scripts/install.sh — commit both"
  exit 0
fi

[ $# -eq 0 ] || { echo "usage: scripts/release-key.sh [--backup <file.pub>]" >&2; exit 2; }
cd "$(dirname "$0")/.."
key="${BRIEFY_SIGNING_KEY:-$HOME/.ssh/briefy-release}"
[ -f "$key" ] || ssh-keygen -t ed25519 -C briefy-release -f "$key"
pub=$(cut -d ' ' -f 1,2 "$key.pub")
written RELEASE_KEY KEY
echo "release key $pub written into src/core/release-sig.ts and scripts/install.sh — commit both"
