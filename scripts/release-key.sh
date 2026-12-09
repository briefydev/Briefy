#!/bin/sh
# The release key, made once on the owner's machine (2026-10-13): an Ed25519 SSH key, its private half asked a
# passphrase and kept in ~/.ssh (`BRIEFY_SIGNING_KEY` names another place), never in this repository nor in CI. Its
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
set -eu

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
