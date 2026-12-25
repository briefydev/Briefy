#!/bin/sh
# One real build, as `.github/workflows/builds.yml` runs it: run.sh <case> <with|without> [entry left out]. `without` runs
# in the checkout `against`, on its own code with this folder's cases. It installs a Briefy in the home, as
# `scripts/install.sh` does, so it runs on GitHub's machines only and replaces no Briefy that is there.
set -eu
stop() { echo "run.sh: $1" >&2; exit 1; }
[ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] || stop "runs on GitHub's own machines only, since it installs a Briefy in the home"
installed="$HOME/.local/share/briefy/versions/0.0.0" link="$HOME/.local/bin/briefy"
# A link that leads nowhere is there too.
for path in "$installed" "$link"; do
  if [ -e "$path" ] || [ -L "$path" ]; then stop "$path is there already"; fi
done
: "${RUNNER_TEMP:?run by the builds workflow}"
if [ "$2" = without ]; then
  rm -rf against/src/evals/builds
  cp -R src/evals/builds against/src/evals/builds
  cd against
fi
npm install --global --prefix "$RUNNER_TEMP/bun" bun@1.4.2
npm ci
# Short: the daemon's sockets lie in it, and a socket's path has a limit.
mkdir -p "$RUNNER_TEMP/b"
export BRIEFY_HOME="$RUNNER_TEMP/b/h"
# Laid out and started as `scripts/install.sh` leaves Briefy: the sandbox starts this program inside it to carry the proxy
# in, so where it lies is part of what a build proves.
mkdir -p "$installed" "$HOME/.local/bin"
install -m 755 "$RUNNER_TEMP/bun/bin/bun" "$installed/briefy"
ln -s "$installed/briefy" "$link"
export PATH="$HOME/.local/bin:$PATH"
exec briefy src/evals/builds/run.ts "$1" "$2" "$RUNNER_TEMP/builds" "${3:-}"
