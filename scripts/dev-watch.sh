#!/bin/bash
# The second window: what the TUI cannot tell you.
#   - `tsc --noEmit --watch` — bun strips types instead of checking them, so a type error is invisible at run
#     time; this is the only thing that says so while you work.
#   - the dev loop's own log — what it saw you save, and whether it reloaded or let it pass. The loop prints
#     this in the TUI's window, under the alternate screen, where nobody can read it.
#   - the dev daemon's log — the daemon is a detached process writing to a file, and a stack trace in it is
#     otherwise found only after the fact.
# Usage: scripts/dev-watch.sh          (BRIEFY_DEV_HOME to move the dev home)
set -u
root=$(cd "$(dirname "$0")/.." && pwd)
home=${BRIEFY_DEV_HOME:-$HOME/.briefy-dev}
mkdir -p "$home"
: >>"$home/daemon.log"
: >>"$home/dev.log"
cd "$root" || exit 1

printf '\033[2mbriefy dev watch · types · %s/dev.log · daemon.log\033[0m\n' "$home"

# Only what is written from here on: both logs are append-only across restarts and are already long.
tail -n 0 -F "$home/dev.log" | awk '{ printf "\033[36m[dev]\033[0m %s\n", $0; fflush() }' &
loop=$!
tail -n 0 -F "$home/daemon.log" | awk '{ printf "\033[2m[daemon]\033[0m %s\n", $0; fflush() }' &
tailer=$!
trap 'kill "$tailer" "$loop" 2>/dev/null' EXIT INT TERM

exec ./node_modules/.bin/tsc --noEmit --watch --pretty --preserveWatchOutput
