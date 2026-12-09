#!/usr/bin/env bash
# Every eval a machine with no vendor login can run, in one command (R4, R27): CI runs the CI set, so an eval's "8/8" is a
# fact re-checked on every change instead of a note someone typed once, and `more` the rest of them on demand.
# `scripts/evals.sh vendor` is the set that needs a real login and stays on demand (R22: never require a key).
#
# The CI and more sets run four evals at a time (T31): `BRIEFY_EVAL_JOBS` is the width, 4 unset. The evals whose asserts
# are seconds or milliseconds — a keystroke's frame, a boot, a goal's clock — are the `timing` set, on demand, and run
# one after another, alone: under four neighbours they go red on a machine that is fine, and get re-run by hand.
# `vendor` and `phone` run alone too: a login's quota and one simulator are not four wide.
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
# names its user flow in a `// User flow:` header — `npm run tests:policy` refuses the list otherwise. It was 115
# evals, 392 s serial in the full run at d142f97e; these 19 were 92 s of it. The rest run on demand: `more`. Every set
# .github/workflows/ci.yml runs counts toward the 20, so CI runs this set and no other: `timing` is on demand too.
# Whole user flows no unit test can hold:
# e90: first run — a folder git never saw, through the git card, the first task and a plan approved
# e163: first run — the welcome card's dry run merges in a repo of its own and spends nothing
# e126: sign-in — a site's login is filled on the wire and never reaches the planner
# e6: permissions — asks once, keeps "always" across tasks, lists/revokes it, asks again; "deny" stops it
# e29: merging — three task branches land in dependency order and a conflict becomes one fix task
# e21: merging — a done task's work through /diff, /open, /merge, /kill and /drop
# e64: merging — a clean task reaches the working tree unasked, one that cannot be vouched for waits
# e58: whole flow — a daemon crash with six tasks in flight loses none of them
# e132: whole flow — walk-away mode takes every permission and every merge itself
# Recorded catches, each a bug that reached a user:
# e9: false done — a "done" over a failing test never reaches the developer as done
# e26: telling a running session — your words reach the worker at its next leg, as your words
# e47: goal exits — every state a goal can be in reaches an exit
# e50: /kill honesty — what /kill says is what the board then shows
# e66: the live conversation, byte for byte, as a developer reads it
# e129: a must-fix finding reaches the developer on every surface
# e137: a task a restart paused says so on every screen, and how it carries on
# e143: a worker's prose draws as prose, never as tool-call rows
CI_EVALS="e90 e163 e126 e6 e29 e21 e64 e58 e132 e9 e26 e47 e50 e66 e129 e137 e143"
# Remaining on-demand evals after unit transfers: four at a time (`scripts/evals.sh more`); E144 stays in card-close.test.ts.
# E85/E86/E128/E139/E164 retired after their unit coverage landed (F-e85/F-e86/F-e128/F-e139/F-e164).
MORE_EVALS="e2 e3 e5b e8 e10 e11 e13 e15 e16 e18 e23 e25 e27 e28 e38 e41 e42 e45 e46 e48 e52 e55 e56 e57 e62 e67 e70 e71 e75 e80 e81 e82 e83 e88 e95 e102 e104 e107 e110 e113 e115 e116 e117 e119 e120 e121 e122 e127 e130 e131 e133 e134 e135 e136 e138 e140 e141 e142 e145 e146 e148 e150 e152 e168 e170 e172"
# The evals whose asserts are a clock (T31): a measured duration against a ceiling in ms — a boot within 3 s
# (E22), a keystroke's frame (E36, E77, E91, E93, E94), an answer from the phone in time (E7r), the interrupt
# ending a leg (E72), the extension on the socket within 5 s (E96), a page idle in time (E97, E114), a goal's or a
# replay's clock (E98, E100, E101, E103), a port answering (E105), `--help` warm (E106), Briefy's weight (E154), a room's key (E155), a room come back to (E157), a prompt's checkout kept (E158), the bar saying gone
# (E112), a run's own clock under a native dialog (E123), E97's and E98's cases on the debug door (E124: under load 40,
# 'no idle within 5000 ms'), a background tab's acts within 1.5× + 250 ms of a front tab's (E147: under load 40,
# 2602 ms against 624; both green alone, 2026-10-09), an idle that must run out on a page redrawn every frame
# (E151: four evals' Chrome windows cover each other, a covered page is hidden and its frames stop, so the page goes
# quiet and the idle comes — its one miss in the set, 2 of 3 runs on 2026-09-27; alone, never). Found by grep for
# the stopwatch assert — `took < X_MS`, `p95 <= X_MS`, `median <= UI.keyEchoMs`, `ms < QUICK_MS` — and not for a
# wait with a timeout, which is a budget.
# Alone, in the order they had in the CI set; on demand since 2026-10-20 (`scripts/evals.sh timing`), as the 20-eval
# cap counts every set CI runs and speed is proven in the scale eval.
TIMING_EVALS="e7r e22 e36 e72 e77 e91 e93 e94 e96 e97 e98 e100 e101 e103 e105 e106 e112 e114 e123 e124 e125 e147 e151 e154 e155 e157 e158"
VENDOR_EVALS="e0 e4 e5 e12 e17 e19 e20 e37 e57 e74 e92 e108 e118 e153 e156 e159 e160 e161 e162 e165 e166 e167 e169"
# The flaky set (2026-10-14): evals red now and then on a tree that did not change — E149 red in the gate on 13 Oct
# 17:05 and 23:40 and 14 Oct 10:47, green on the next run each time, its terminal film (case 09) red alone twice and
# then green four times on one commit. A red set that is not the change sends every agent into reruns, and an agent
# who stops looking at reds misses the real one (Fowler, "Eradicating Non-Determinism in Tests"). The full run after
# a merge runs these, one at a time, and says a red one without turning the run red (`scripts/gate.sh`). An eval goes
# back to the CI set when its cause is fixed, as E121 did (`late-frames`, 14 Oct); none stays here for good.
FLAKY_EVALS="e149"
# The phone's gate (T22) needs what a CI runner has not got: a booted iPhone simulator with `idb`, the
# first AVD's emulator (or `BRIEFY_E99_AVD`'s), and a fixture app built once with Xcode and Gradle. It stays
# on demand, like the vendor set: `scripts/evals.sh phone` on this Mac.
PHONE_EVALS="e99"
# The scale set (2026-10-18): E171 stands five repos × 2,000 tasks, eight scripted workers and two rooms in one
# daemon for 30 minutes (`BRIEFY_E171_MINUTES` for fewer) and gates the daemon's loop, click→paint, memory and
# leftovers. Half an hour is no place in the CI or timing sets: on demand, `scripts/evals.sh scale`.
SCALE_EVALS="e171"

set="${1:-ci}"
single=""
jobs=1
# Several evals by name form a set of their own, one after another, each with its own home and a `failed:` foot.
# One name and its args (`e99 --only home`) stays single.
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
  phone) evals="$PHONE_EVALS" ;;
  flaky) evals="$FLAKY_EVALS" ;;
  scale) evals="$SCALE_EVALS" ;;
  e*)
    # One eval by name (`npm run eval:e36` comes here): its output on the terminal, the same home as the set's.
    [ -d "src/evals/$set" ] || { echo "no such eval: $set" >&2; exit 2; }
    single="$set"
    case " $VENDOR_EVALS " in *" $set "*) set=vendor ;; *) case " $PHONE_EVALS " in *" $set "*) set=phone ;; *) case " $SCALE_EVALS " in *" $set "*) set=scale ;; *) set=ci ;; esac ;; esac ;; esac ;;
  *) echo "usage: scripts/evals.sh [ci|more|timing|vendor|phone|flaky|scale|e<n> [e<m>…]]" >&2; exit 2 ;;
esac
export BRIEFY_EVAL_SET="$set"

# No login of the developer's (task row 83): every set but the vendor one runs as a CI runner does, signed in nowhere —
# each CLI's home an empty folder of the run's (`scripts/no-login.mts`). Before, the CI set's daemons read the
# developer's sign-ins and their fronts answered on them: 13,659 turns on the owner's plan between 17 Sep and 4 Oct
# 2026, 128M tokens, every session left in the owner's own CLI home.
if [ "$set" != vendor ]; then
  walls="$(bun scripts/no-login.mts "$EVALS_ROOT/no-login")" || { echo "evals: the logins could not be walled off" >&2; exit 1; }
  eval "$walls"
fi

# The extension built once, before any eval runs: every browser stand builds it, and the build empties
# `extension/dist` first — two stands starting together would hand a Chrome a half-copied folder. Built here, the
# stands find it fresh and leave it alone (`scripts/extension.mjs`); fresh already, this is a stat, not a build.
node scripts/extension.mjs > /dev/null || { echo "the extension did not build" >&2; exit 1; }

# The browser evals run on the Chrome build this Playwright pins, when it is installed. With only an older build
# they ran on that one, and said so only in each eval's own log: Chrome for Testing 1223 (152) under Playwright 1.63,
# which pins 1243 (153). Said once here, and not a failure: the older build still runs them. Only where an older full
# build sits beside the missing one: CI and a fresh machine have only the headless shell (`setup browser`), and the
# browser fixture installs the pinned build there (row 105's review). Not "install it" either: on 153 the extension's
# socket to 127.0.0.1 never opened, so every browser eval failed to pair (task row 105).
wanted=$(node -e "process.stdout.write(require('playwright-core').chromium.executablePath())" 2>/dev/null)
older=$(ls -d "${wanted%%/chromium-*}"/chromium-[0-9]* 2>/dev/null | sort | tail -1)
[ -n "$wanted" ] && [ ! -e "$wanted" ] && [ -n "$older" ] && echo "evals: the Chrome this Playwright pins is not installed ($wanted); the browser evals run on ${older##*/}" >&2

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
  # 300 s where the runs are measured: the CI set's longest eval took 95 s in this Mac's kept logs (E90, 69 runs),
  # E149 (flaky) 155 s (60 runs), and the `more` evals were in the CI set at d142f97e, 392 s serial for all 115.
  # E50 normally takes about a minute. A wedged eval must not hold the machine's gate (`ci`, `flaky`, alone reruns).
  budget=300
  # 10800 s (3 h) in the vendor set: real models and real minutes, unmeasured on this Mac. Its longest bounded eval
  # is E165, 19 questions × a 300 s arm (95 min) plus its boots; three hours is about twice that.
  [ "${BRIEFY_EVAL_SET:-}" = vendor ] && budget=10800
  # Keyed on the set, as the evals' own real-model switch is: E57, in both the `more` and vendor lists, runs its real
  # adapters (240 s a turn each) only where BRIEFY_EVAL_SET is vendor (e57/run.ts:72). Elsewhere it runs the scripted
  # one alone: one row and 0-1 s in all 30 of its kept `ci`/`more` logs (2026-10-18..20), its one turn cut at 240 s.
  # A longer eval declares its seconds in budget-seconds, digits only, so its why is here. E96 900: the spec's 600 s
  # idle (e96/run.ts:26) plus the 300 above. E99 5400: three build steps of up to 20 min each (e99/build.ts:18), the
  # emulator's 3 min boot and nine cases. E162 1814400 (21 days): the history bank, 64 tasks × 3 runs × up to 123 min
  # (a rival's 120, e162/arms.ts:52, and the 3 min oracle, e162/history.ts:29).
  if [ -f "src/evals/$e/budget-seconds" ]; then
    budget=$(cat "src/evals/$e/budget-seconds")
  elif [ "$e" = e171 ]; then
    # Workload minutes, a three-hour board drive and final sample slot, plus 10 min boot and 5 min cleanup.
    budget=$(awk -v minutes="${BRIEFY_E171_MINUTES:-30}" 'BEGIN {
      if (minutes !~ /^[0-9]+([.][0-9]+)?$/ || minutes <= 0) exit 1
      printf "%.0f\n", minutes * 60 + 10800 + 30 + 900
    }') || budget=""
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
