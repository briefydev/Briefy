#!/bin/sh
# CI re-runs the .githooks checks over a commit range, because hooks are bypassable (R18–R20).
# Commit messages are checked one by one; the range itself is fed to pre-push, which owns the
# private-path and content scans, so the words it screens for live in exactly one file.
set -eu
range=${1:?usage: scripts/check-commits.sh <base>..<head>}
base=$(git rev-parse "${range%%..*}")
head=$(git rev-parse "${range##*..}")
tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
for c in $(git rev-list "$base..$head"); do
  git log -1 --format=%B "$c" > "$tmp"
  .githooks/commit-msg "$tmp" || { printf 'commit %s rejected\n' "$c" >&2; exit 1; }
done
printf 'refs/heads/ci %s refs/heads/ci %s\n' "$head" "$base" | .githooks/pre-push
