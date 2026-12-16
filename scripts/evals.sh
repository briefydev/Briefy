#!/usr/bin/env bash
# Every eval a machine with no vendor login can run, in one command (R4, R27): CI runs the CI set, so an eval's "8/8" is a
# fact re-checked on every change instead of a note someone typed once, and `more` the rest of them on demand.
# `scripts/evals.sh vendor` is the set that needs a real login and stays on demand (R22: never require a key).
#
# The CI and more sets run four evals at a time (T31): `BRIEFY_EVAL_JOBS` is the width, 4 unset. The evals whose asserts
# are seconds or milliseconds are the `timing` set, on demand, and run one after another, alone: under four neighbours
# they go red on a machine that is fine, and get re-run by hand. `vendor` runs alone too: a login's quota is not four wide.
set -uo pipefail
# The client the evals mount is the one users get: production, as CI runs it (E36).
export NODE_ENV="${NODE_ENV:-production}"

# Everything an eval writes — the store, the socket, the jails, every worktree, every temp repo — lands under a
# home of its own and goes with it at exit. Unset, BRIEFY_HOME was the developer's own ~/.briefy (2,242 orphaned
# worktree roots, 850 MB, and a rewritten store on 2026-09-02), and `os.tmpdir()` was the OS temp dir (28,000
# temp repos, 2.4 GB). Beside the real home, not under /tmp or $TMPDIR: the jail lets a worker write anywhere
# under the platform's temp roots, so a home there would put E55's "outside" inside the fence; and a unix socket
# path is capped near 100 bytes, which macOS's temp dir half spends. A caller that sets BRIEFY_HOME keeps it.
# The home and the temp dir are siblings under one root, never nested: the jail denies a worker every read under
# Briefy's home, and a temp repo a jailed worker must read (E55's main checkout) has to stay outside it.
# In a set every eval gets a home and a temp dir of its own under the root — `<root>/<e>/home`, `<root>/<e>/tmp`
# (T31): four evals at once on one home would share a socket and a store. Short enough for a socket path still.
# Inside a jail — the merge gate's `screens` check (S105) — $HOME is not writable and the jail's own temp roots are the
# only scratch it has, so the root goes under /tmp: the jail's existing walls, not a widening, and a jailed run has no
# E55 "outside" to keep apart from its fence.
own_root=""
if [ -z "${BRIEFY_HOME:-}" ]; then
  if [ -n "${BRIEFY_JAILED:-}" ]; then roots="/tmp"; else roots="$HOME"; fi
  # The old .briefy-evals.XXXXXX prefix needed 104 bytes for e50's home plus the pool's socket reserve
  # under a 12-byte home (or /private/tmp). Ten fewer bytes keep set members and alone runs under 100.
  EVALS_ROOT="$(mktemp -d "$roots/.be.XXXXXX")" || { echo "evals: no home could be made under $roots" >&2; exit 1; }
  own_root="$EVALS_ROOT"
  BRIEFY_HOME="$EVALS_ROOT/home"
  export TMPDIR="$EVALS_ROOT/tmp"
  mkdir -p "$BRIEFY_HOME" "$TMPDIR"
else
  EVALS_ROOT="$BRIEFY_HOME"
fi
export BRIEFY_HOME EVALS_ROOT
EVALS_MARKS=""
# The root goes even when something is still writing into it: an eval's children (a vendor CLI's logs, Chrome's seed
# files, a daemon on its way down) write after this trap has started: one `rm -rf` then fails on "Directory not empty",
# or a writer makes the folder again a moment after it went, and the root stays behind — 107 of them, 637 MB, had
# piled up in $HOME by 2026-10-01 (row 41). So it is removed until it stays gone.
gone() {
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    rm -rf "$1" 2>/dev/null
    sleep 0.5
    [ -e "$1" ] || return 0
  done
  echo "evals: could not remove $1 — something still writes into it" >&2
}
cleanup() {
  [ -n "$own_root" ] && gone "$own_root"
  [ -n "$EVALS_MARKS" ] && gone "$EVALS_MARKS"
  return 0
}
trap cleanup EXIT

# Every eval runs on bun, the one runtime Briefy runs on (task row 16), which runs TypeScript itself.
command -v bun >/dev/null || { echo "bun is not on the PATH (https://bun.sh): the evals run on it" >&2; exit 1; }
EVALS_RUN="bun"
export EVALS_RUN

# The CI set (AGENTS.md "Tests and evals", 2026-10-20): 20 evals at most, each with its one-line reason here, and each
# names its user flow in a `// User flow:` header — `npm run tests:policy` refuses the list otherwise. Every set
# .github/workflows/ci.yml runs counts toward the 20, so CI runs this set and no other. None needs a vendor login.
# e163: first run — the welcome card's dry run merges in a repo of its own and spends nothing
# e6: permissions — asks once, keeps "always" across tasks, lists/revokes it, asks again; "deny" stops it
# e21: merging — a done task's work through /diff, /open, /merge, /kill and /drop
# e58: whole flow — a daemon crash with six tasks in flight loses none of them
# e132: whole flow — walk-away mode takes every permission and every merge itself
# e9: false done — a "done" over a failing test never reaches the developer as done
# e50: /kill honesty — what /kill says is what the board then shows
CI_EVALS="e163 e6 e21 e58 e132 e9 e50"
# The rest that need no login, four at a time (`scripts/evals.sh more`).
MORE_EVALS="e8 e11 e55 e56 e57 e134 e172"
# An assert that is a clock (T31): the interrupt ending a leg (E72). Alone, on demand.
TIMING_EVALS="e72"
# A real login, and for E162 and E165 real money. E57 is in `more` too, where it runs the scripted adapter alone.
VENDOR_EVALS="e57 e162 e165"
# Evals red now and then on a tree that did not change: the full run says a red one without turning red
# (`scripts/gate.sh`). None now. One put here goes back to the CI set when its cause is fixed.
FLAKY_EVALS=""

set="${1:-ci}"
single=""
evals=""
jobs=1
# Several evals by name form a set of their own, one after another, each with its own home and a `failed:` foot.
# One name and its args (`e165 --only hard`) stays single.
named=""
if [ $# -gt 1 ]; then
  named="$*"
  for e in "$@"; do case "$e" in e*) [ -d "src/evals/$e" ] || named="" ;; *) named="" ;; esac; done
fi
[ -n "$named" ] && set=named
case "$set" in
  named)
    evals="$named"
    jobs="${BRIEFY_EVAL_JOBS:-1}"
    set=ci
    for e in $named; do case " $VENDOR_EVALS " in *" $e "*) set=vendor ;; esac; done ;;
  ci) evals="$CI_EVALS"; jobs="${BRIEFY_EVAL_JOBS:-4}" ;;
  more) evals="$MORE_EVALS"; jobs="${BRIEFY_EVAL_JOBS:-4}" ;;
  timing) evals="$TIMING_EVALS" ;;
  vendor) evals="$VENDOR_EVALS" ;;
  flaky) evals="$FLAKY_EVALS" ;;
  e*)
    # One eval by name (`npm run eval:e6` comes here): its output on the terminal, the same home as the set's.
    [ -d "src/evals/$set" ] || { echo "no such eval: $set" >&2; exit 2; }
    single="$set"
    case " $VENDOR_EVALS " in *" $set "*) set=vendor ;; *) set=ci ;; esac ;;
  *) echo "usage: scripts/evals.sh [ci|more|timing|vendor|flaky|e<n> [e<m>…]]" >&2; exit 2 ;;
esac
export BRIEFY_EVAL_SET="$set"
[ -n "$single$evals" ] || { echo "all $set evals green (none in the set)"; exit 0; }

# No login of the developer's (task row 83): every set but the vendor one runs as a CI runner does, signed in nowhere —
# each CLI's home an empty folder of the run's (`scripts/no-login.mts`). Before, the CI set's daemons read the
# developer's sign-ins and their fronts answered on them: 13,659 turns on the owner's plan between 17 Sep and 4 Oct
# 2026, 128M tokens, every session left in the owner's own CLI home.
if [ "$set" != vendor ]; then
  walls="$(bun scripts/no-login.mts "$EVALS_ROOT/no-login")" || { echo "evals: the logins could not be walled off" >&2; exit 1; }
  eval "$walls"
fi

# The extension built once, before any eval runs: Briefy's own browser reads its page scripts from `extension/dist`
# (`src/browser/page-scripts.ts`), and the build empties that folder first. Fresh already, this is a stat, not a build.
node scripts/extension.mjs > /dev/null || { echo "the extension did not build" >&2; exit 1; }

# One eval: its own home and temp dir, its log at <run's log folder>/<e>.log, one line when it ends — and a marker
# under `$EVALS_MARKS` when it failed, which is how a run four wide reports its `failed:` foot. A failing eval's
# line and the tail of its log go out as one write, so four at once do not braid their tails.
EVALS_MARKS="$(mktemp -d "${TMPDIR:-/tmp}/briefy-evals-marks.XXXXXX")"
export EVALS_MARKS
# Each run writes its logs into a folder of its own, kept after the run: one fixed /tmp/briefy-eval-<e>.log was
# shared by every run on the machine, so two sessions running evals wrote over each other's logs (2026-10-09).
EVALS_LOGS="$(mktemp -d "/tmp/briefy-evals-$set.XXXXXX")"
export EVALS_LOGS
eval_budget() {
  local e="$1" budget
  # 300 s where the runs are measured: E50, the CI set's longest, normally takes about a minute. A wedged eval must not
  # hold the machine's gate (`ci`, `flaky`, alone reruns).
  budget=300
  # 10800 s (3 h) in the vendor set: real models and real minutes, unmeasured on this Mac. Its longest bounded eval
  # is E165, 19 questions × a 300 s arm (95 min) plus its boots; three hours is about twice that.
  [ "${BRIEFY_EVAL_SET:-}" = vendor ] && budget=10800
  # Keyed on the set, as the evals' own real-model switch is: E57, in both the `more` and vendor lists, runs its real
  # adapters (240 s a turn each) only where BRIEFY_EVAL_SET is vendor (e57/run.ts:72). Elsewhere it runs the scripted
  # one alone: one row and 0-1 s in all 30 of its kept `ci`/`more` logs (2026-10-18..20), its one turn cut at 240 s.
  # A longer eval declares its seconds in budget-seconds, digits only, so its why is here. E162 1814400
  # (21 days): the history bank, 64 tasks × 3 runs × up to 123 min
  # (a rival's 120, e162/arms.ts:52, and the 3 min oracle, e162/history.ts:29).
  if [ -f "src/evals/$e/budget-seconds" ]; then
    budget=$(cat "src/evals/$e/budget-seconds")
  fi
  case "$budget" in
    ''|*[!0-9]*|0*|??????????*) echo "$e: invalid time budget '$budget' (expected positive integer seconds, at most 9 digits)" >&2; return 1 ;;
  esac
  echo "$budget"
}
# As in gate.sh full_step: the exec'd eval, not its wrapper shell, leads the group.
eval_group() {
  exec perl -e 'setpgrp(0, 0) or die "setpgrp: $!\n"; $SIG{INT} = $SIG{QUIT} = "DEFAULT"; exec @ARGV; die "exec: $!\n"' -- "$@"
}
run_one() {
  set -uo pipefail
  local e="$1" entry start block log budget pid timer="" rc
  shift
  entry=$(ls "src/evals/$e"/run.ts "src/evals/$e"/run.tsx 2>/dev/null | head -1)
  if [ -z "$entry" ]; then echo "MISSING $e"; touch "$EVALS_MARKS/$e"; return 0; fi
  export BRIEFY_HOME="$EVALS_ROOT/$e/home" TMPDIR="$EVALS_ROOT/$e/tmp"
  mkdir -p "$BRIEFY_HOME" "$TMPDIR"
  start=$(date +%s)
  log="$EVALS_LOGS/$e.log"
  if ! budget=$(eval_budget "$e" 2> "$log"); then
    cat "$log"; touch "$EVALS_MARKS/$e"; return 0
  fi
  eval_group "$EVALS_RUN" "$entry" "$@" > "$log" 2>&1 &
  pid=$!
  trap 'kill -KILL -- "-$pid" 2>/dev/null || :; if [ -n "$timer" ]; then kill -KILL -- "-$timer" 2>/dev/null || :; fi' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  # The watchdog has its own group too: cancelling it also reaps its sleep, never an orphaned five-minute timer.
  eval_group bash -c '
    sleep "$1" || exit
    kill -0 -- "-$3" 2>/dev/null || exit 0
    touch "$2"
    kill -TERM -- "-$3" 2>/dev/null || :
    sleep 5
    kill -KILL -- "-$3" 2>/dev/null || :
  ' _ "$budget" "$EVALS_MARKS/$e.timeout" "$pid" >> "$log" 2>&1 &
  timer=$!
  wait "$pid"; rc=$?
  if [ -e "$EVALS_MARKS/$e.timeout" ]; then
    # Finish escalation even if TERM ended the leader while a descendant ignored it.
    wait "$timer" || :
    echo "timed out after $budget s" >> "$log"
    rc=124
  else
    kill -KILL -- "-$timer" 2>/dev/null || :
    wait "$timer" 2>/dev/null || :
  fi
  kill -KILL -- "-$pid" 2>/dev/null || :
  trap - EXIT INT TERM HUP
  [ "${EVALS_SINGLE:-}" = "$e" ] && cat "$log"
  if [ "$rc" = 0 ]; then
    printf '%-5s ok   %3ss  %s\n' "$e" "$(( $(date +%s) - start ))" "$(grep -oE '(PASS|FAIL)' "$log" | tail -1)"
  else
    block=$(printf '%-5s FAIL %3ss  %s\n' "$e" "$(( $(date +%s) - start ))" "$log"; tail -20 "$log")
    printf '%s\n' "$block"
    touch "$EVALS_MARKS/$e"
  fi
  return 0
}
export -f eval_budget eval_group run_one

# Alone reruns get the same deadline and group cleanup as set members, with their full log on the terminal.
if [ -n "$single" ]; then
  export EVALS_SINGLE="$single"
  shift
  (run_one "$single" "$@")
  [ -e "$EVALS_MARKS/$single" ] && exit 1
  exit 0
fi

printf '%s\n' $evals | xargs -P "$jobs" -n 1 bash -c 'run_one "$1"' _

failed=""
for e in $evals; do [ -e "$EVALS_MARKS/$e" ] && failed="$failed $e"; done
echo "logs: $EVALS_LOGS"
# Each failed eval's own last words — its gate, or what moved and how to re-record it (E63) — again at the foot:
# a check's evidence keeps the last 600 characters, and four tails above would push an earlier one out.
for e in $failed; do echo "$e: $(tail -1 "$EVALS_LOGS/$e.log" | sed 's/ · samples → .*//')"; done
if [ -n "$failed" ]; then echo "failed:$failed"; exit 1; fi
echo "all $set evals green"
