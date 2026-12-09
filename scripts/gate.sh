#!/usr/bin/env bash
# The merge gate, in seconds — and the whole suite after the merge, where nobody waits on it (2026-10-14).
#
#   scripts/gate.sh              before a push: the typecheck, knip, dup, the product exports, the skills and the
#                                test rule (`npm run tests:policy`) on the whole repo, and lint and the nearest tests on what this commit changed against dev
#                                (`scripts/near.mts`), all at once. The commit's tree is remembered once green, never
#                                inside a jail: there its record is a throwaway one under /tmp.
#   scripts/gate.sh --full <ref> [<pushed>]
#                                after a push (the pre-push hook starts it): `npm run check` (its static half beside the suite) and the CI evals on the
#                                ref's newest commit, in the background, one run on the machine at a time.
#                                Steps and reruns have their own groups; signals record `red check killed by signal N (<log>)`, with `test files started but unfinished` (or none visible) in that log.
#                                Finished runs release the lock; step completion and gate termination clean up the active step's group.
#   scripts/gate.sh --queue [<name> <sha>]
#                                the merge queue (`git config briefy.queue on`): main moves only to a commit whose full
#                                run is green; the pre-push hook starts it after a push to `queue/<name>` (below).
#   scripts/gate.sh status       what the last full run said, how many went red each day this week, and the queue.
#
# Why: one pass of `npm run check` and the CI evals was 6-9 min on a quiet machine and averaged 13.5 min measured over
# 39 runs (2026-10-12..14), every agent waited on it before every push, and runs side by side kept the machine at a
# load of 30-90 — which made clocked tests red and sent agents into reruns. Google's presubmit runs what is near a
# change and its postsubmit the rest; Codex splits blocking CI from post-merge CI; opencode tests the affected packages.
# A red full run names the merges whose change reaches the red files, and every gate after it prints that line.
#
# The records are the machine's, under one folder for every clone and worktree (a tree is the same tree in each):
# `quick` and `full`, one `<tree> <commit> <time> [word…]` line each.
# Final and saved full results are also exported atomically as `verdicts/<full-tree>.json`, without another run.
set -uo pipefail
# A git hook exports GIT_DIR (a worktree's push names its own git folder): left on, every test's throwaway repo is
# this clone, and the 10-15 run wrote 294 commits on main, 64 branches and core.bare into it. The repo is found from here.
unset $(compgen -e | grep '^GIT_')
# This script as it is on disk, and the text this process read: a run that waits hours for the lock runs today's (`fresh`).
self=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
own=$(cksum < "$self")
cd "$(git rev-parse --show-toplevel)" || exit 2
# Inside a jail (the shell's read-only look, a worker's check) the machine's record is not this run's to write: it keeps
# one under /tmp, the jail's to write, and a green there is not remembered (S100, task #329: the write was EPERM).
jailed=""
if [ -n "${BRIEFY_GATE_STATE:-}" ]; then state=$BRIEFY_GATE_STATE
elif [ -n "${BRIEFY_JAILED:-}" ]; then state=$(mktemp -d "/tmp/briefy-gate-state.XXXXXX") || exit 2; jailed=1; trap 'rm -rf "$state"' EXIT
else state="$HOME/.local/state/briefy-gate"; fi
mkdir -p "$state/logs"

# Lines in the record are appended whole; a tree is looked up by its first field.
seen() { grep -m1 "^$1 " "$state/$2" 2>/dev/null; }
note() { echo "$1 $(git rev-parse --short "$2") $(date '+%Y-%m-%d %H:%M') ${3:-}" >> "$state/$4"; }
running() { [ -f "$state/lock/pid" ] && kill -0 "$(cat "$state/lock/pid")" 2>/dev/null; }
said() {
  local last
  running && echo "gate: a full run is on: $(cat "$state/lock/what" 2>/dev/null)"
  last=$(tail -1 "$state/full" 2>/dev/null)
  [ -n "$last" ] || return 0
  echo "gate: last full run: $(echo "$last" | cut -d' ' -f2-)$(queued_tree "${last%% *}" && echo ' (a merge queue candidate: main moves to it only when green)')"
  queued_tree "${last%% *}" && return 0
  case "$last" in *" red "*) echo "gate: dev is red: if a suspect is your merge, fix that first (scripts/gate.sh status)" ;; esac
  return 0
}

# The full runs of each of the last seven days, and how many went red: the daily number's half the store cannot say
# (the root-fix plan, step 0, 2026-10-22). A record whose commit could not be named has a field fewer; the lines a red
# once named its files on, one a line before 4f323e0d, have no tree and are not runs. A queue candidate's run is not
# main's: its red is the queue keeping main green (`queue-trees`, step 1).
days() {
  awk -v queued="${2:-/dev/null}" 'BEGIN { while ((getline t < queued) > 0) q[t] = 1 } $1 ~ /^[0-9a-f]{40}$/ && !($1 in q) { for (i = 2; i <= 3; i++) if ($i ~ /^[0-9]{4}-[0-9][0-9]-[0-9][0-9]$/) { n[$i]++; if ($(i + 2) == "red") r[$i]++; break } }
    END { for (d in n) print d, r[d] + 0, n[d] }' "$1" | sort | tail -7 |
    awk '{ printf "%s%s %d/%d", (NR == 1 ? "gate: full runs red by day: " : " · "), substr($1, 6), $2, $3 } END { if (NR) print "" }'
}

# Steps side by side, each into its own log; `$logs/<name>.rc` holds its exit code and seconds when it ends.
start() {
  local name=$1
  shift
  ( t0=$SECONDS; "$@" > "$logs/$name.log" 2>&1; echo "$? $((SECONDS - t0))" > "$logs/$name.rc" ) &
}
verdict() {
  local name=$1 rc secs
  read -r rc secs < "$logs/$name.rc"
  echo "gate: $name $([ "$rc" = 0 ] && echo green || echo RED) in ${secs}s"
  return "$rc"
}
# Test files that went red, from a vitest log. vitest 4 says where (` FAIL  a.test.ts:87:3 > …`): run again with that
# on, it finds no such file, runs nothing and exits 0 — a green alone that ran no test. Its colors go first (S160): with
# FORCE_COLOR on, the line is `\e[41m\e[1m FAIL \e[22m\e[49m a.test.ts\e[2m:87:3…`, which matched nothing, and a red that
# was the load stayed red with no rerun. An unhandled error is a red file too, named by the file it came from (`This error
# originated in "a.test.ts" test file`, 2026-10-23): unnamed, a58db472's run, red on it alone, was a `red check` nothing
# could narrow, and beside a flaky FAIL that went green alone (ef8f1adb) the run was called green with it still there.
reds() { sed -E $'s/\x1b\\[[0-9;]*[A-Za-z]//g' "$1" | sed -nE 's/^ FAIL  ([^ ]+).*/\1/p; s/^This error originated in "([^"]+)" test file\..*/\1/p' | sed -E 's/(:[0-9]+)+$//' | sort -u; }
# A rerun alone is only alone on a quiet machine (S194): right after the gate's own eight steps, or beside other
# worktrees' runs, the load that made a file red makes it red again. Wait, 15 s at a time and 2 min at most, until the
# one-minute load is below half the cores, and say how long; past that each red file runs again alone anyway. Since task
# checks run beside the full run at any load (check room by lanes, 2026-10-27), the load can stay up: that evening the
# wait ran 105-810 s, a rerun alone takes ~10 s, and past 15 min no rerun was made and a load-red file stood as red.
# A rerun can only clear a file: green on a busy machine is green, and a file red alone is red either way.
load1() { if [ -r /proc/loadavg ]; then cut -d' ' -f1 /proc/loadavg; else sysctl -n vm.loadavg | awk '{print $2}'; fi; }
cores() { getconf _NPROCESSORS_ONLN; }
# While "$@" holds, 15 s at a time and 15 min at most: the caller's `waited` says how long, and past that it fails.
waits() {
  waited=0
  while "$@"; do
    [ "$waited" -lt "${limit:-900}" ] || return 1
    sleep 15
    waited=$((waited + 15))
  done
}
busy() { load=$(load1); ! awk -v l="$load" -v c="$c" 'BEGIN { exit !(l != "" && l + 0 < c / 2) }'; }
quiet() {
  local waited load c
  c=$(cores)
  limit=120 waits busy || { echo "gate: load $load still not below half of $c cores after ${waited}s: each runs again alone anyway"; return 0; }
  echo "gate: waited ${waited}s for load $load below half of $c cores"
}
# Red tests run again, alone: green alone is the load, not the change (the clocked tests go red beside a busy machine).
# Each file in its own run, one after another (S190): run together, the red room files went red again beside one
# another (rooms.test 54s beside room-turns and room-terminal, red; alone, 24/24). Every rerun is kept in `$log.alone`;
# the files still red alone are said, and written to `$log.still` for the full run's record.
alone() {
  local log=$1 step=${2:-command} files f rc still=""
  files=$(reds "$log")
  [ -n "$files" ] || return 1
  echo "gate: red test files again, each alone:" $files
  quiet || { echo $files > "$log.still"; return 1; }
  : > "$log.alone"
  for f in $files; do
    "$step" bun scripts/near.mts test "$f" >> "$log.alone" 2>&1
    rc=$?
    [ "$step" = full_step ] && signalled "$rc" && return "$rc"
    [ "$rc" = 0 ] || still="$still $f"
  done
  echo $still > "$log.still"
  if [ -z "$still" ]; then echo "gate: green alone, so load, not the change"; return 0; fi
  echo "gate: still red alone ($log.alone):" $still
  tail -25 "$log.alone"
  return 1
}

quick() {
  local again=$1 tree t0=$SECONDS red=""
  if [ -n "$(git status --porcelain)" ]; then
    echo "gate: uncommitted changes here: commit them first, the gate is for a commit's tree" >&2
    git status --short >&2
    exit 2
  fi
  tree=$(git rev-parse 'HEAD^{tree}')
  said
  if [ -z "$again" ] && [ -n "$(seen "$tree" quick)" ]; then
    echo "gate: tree ${tree:0:8} already green, skipped"
    exit 0
  fi
  logs=$(mktemp -d "/tmp/briefy-gate.XXXXXX")
  echo "gate: tree ${tree:0:8} ($(git rev-parse --short HEAD)), logs in $logs"
  [ -z "$jailed" ] || echo "gate: inside a jail ($BRIEFY_JAILED): the machine's record is not read or written, and a green here is not remembered"
  start typecheck npm run -s typecheck
  start lint bun scripts/near.mts lint
  start tests bun scripts/near.mts test
  start knip npm run -s knip
  start product npm run -s knip:product
  start dup npm run -s dup
  start skills npm run -s skills:check
  start policy npm run -s tests:policy
  wait
  grep -h '^near:' "$logs/tests.log" "$logs/lint.log"
  for s in typecheck lint knip product dup skills policy; do verdict "$s" || red="$red $s"; done
  verdict tests || alone "$logs/tests.log" || red="$red tests"
  for s in $red; do echo "gate: red: $s ($logs/$s.log)"; tail -25 "$logs/$s.log"; done
  [ -z "$red" ] || exit 1
  if [ -n "$jailed" ]; then
    echo "gate: green in $((SECONDS - t0))s, tree ${tree:0:8} NOT remembered: inside a jail the record is a throwaway one under /tmp; scripts/gate.sh on the host remembers it"
    exit 0
  fi
  note "$tree" HEAD "" quick
  echo "gate: green in $((SECONDS - t0))s, tree ${tree:0:8} remembered; the full run starts after the push"
}

# --- The full run ---------------------------------------------------------------------------------------------
# One per machine: a folder made whole or not at all is the lock, its pid says whether the run that made it lives. A lock
# with this process's own pid is its own, taken before it ran the script anew (`fresh`).
lock() {
  mkdir "$state/lock" 2>/dev/null || [ "$(cat "$state/lock/pid" 2>/dev/null)" = "$$" ] ||
    { running && return 1; rm -rf "$state/lock"; mkdir "$state/lock" 2>/dev/null; } || return 1
  echo $$ > "$state/lock/pid"
  full_pid=""
  trap 'unlock' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
}
# Each round runs the script on disk now, never the one this process read when its push started it: the waiters for the
# lock live up to three hours, and take-main moves this checkout. 2026-10-28 02:17, a round run by a push of 23:51
# waited 15 min for the load before a rerun alone, a wait main had cut to two minutes at 01:45. Same pid, same lock.
fresh() { [ "$(cksum < "$self")" = "$own" ] || exec bash "$self" "$@"; }
unlock() {
  trap - EXIT HUP INT TERM
  if [ -n "${full_pid:-}" ]; then
    kill -KILL -- "-$full_pid" "$full_pid" 2>/dev/null || :
    wait "$full_pid" 2>/dev/null || :
    full_pid=""
  fi
  rm -rf "$state/lock"
}
# The full run's own checkout, beside the clone's git folder; packages installed again only when the lock file moved.
checkout() {
  local tip=$1 wt=$2 mark
  if [ ! -d "$wt" ]; then git worktree add -q --detach "$wt" "$tip" || return 1; fi
  git -C "$wt" checkout -q --detach -f "$tip" && git -C "$wt" clean -fdq || return 1
  mark=$(git -C "$wt" rev-parse "HEAD:package-lock.json")
  [ "$(cat "$wt/node_modules/.briefy-lock" 2>/dev/null)" = "$mark" ] && return 0
  if [ ! -d "$wt/node_modules" ] && [ "$(git rev-parse "HEAD:package-lock.json")" = "$mark" ] && [ -d node_modules ]; then
    cp -c -R node_modules "$wt/node_modules" 2>/dev/null || cp -R node_modules "$wt/node_modules"
  else
    (cd "$wt" && npm ci --no-audit --no-fund) || return 1
  fi
  echo "$mark" > "$wt/node_modules/.briefy-lock"
}
# The evals that went red, each again alone; what stays red is red.
evals_alone() {
  local step=${2:-command} e rc still="" names
  names=$(grep -m1 '^failed:' "$1" | cut -d: -f2)
  # Red with no eval named: the set never got to run one (the extension's build, the walled logins).
  [ -n "$names" ] || { echo " evals"; return 0; }
  quiet >> "$1" || { echo "$names"; return 0; }
  for e in $names; do
    "$step" scripts/evals.sh "$e" > "$1.$e" 2>&1
    rc=$?
    # A signalled full-run rerun returns its log path and status to the caller.
    if [ "$step" = full_step ] && signalled "$rc"; then echo "$1.$e"; return "$rc"; fi
    [ "$rc" = 0 ] || still="$still $e"
  done
  echo "$still"
}
# What a red run tells the next gates: the merges since the last green, and of them, those whose change reaches a red
# test file. A red eval has no such map: every merge in the range is named.
blame() {
  local tip=$1 files=$2 from
  from=$(awk '$5 == "green" {c=$2} END {print c}' "$state/full")
  echo "$(git rev-parse --short "$tip") red at $(date '+%Y-%m-%d %H:%M'), since the last green ${from:-(none)}:"
  [ -n "$from" ] && git merge-base --is-ancestor "$from" "$tip" 2>/dev/null || return 0
  if [ -n "$files" ]; then bun scripts/near.mts suspects "$from" "$tip" $files | sed 's/^/  suspect: /'; return 0; fi
  git log --first-parent --format='  in the range: %h %s' "$from..$tip"
}
export_full() {
  bun scripts/gate-verdict.mts "$state" "$1" || echo "gate: verdict export failed for $1" >&2
}
# A task check waiting for a lane goes before the full run's next step (2026-10-22): task checks waited out whole runs,
# 45 and 56 min, as pushes chained one after another. The steps run at nice 15 and never count against a lane
# (`check-lane.ts checkQueue`), so a check waits only for other checks' lanes, and the full run holding back frees none:
# the next step waits while the daemon says `<waiting> <pid>`, a minute at most (2026-10-27: at 15 min a step, the
# evening's queue rounds waited 29, 44 and 86 min, and every entry with them); the step running is never stopped.
checks_wait() { local n pid; read -r n pid 2>/dev/null < "${BRIEFY_HOME:-$HOME/.briefy}/checks-waiting" && [ "$n" -gt 0 ] 2>/dev/null && kill -0 "$pid" 2>/dev/null; }
turn() {
  local waited
  limit=60 waits checks_wait || { echo "gate: task checks still wait after ${waited}s: the next step starts"; return 0; }
  [ "$waited" = 0 ] || echo "gate: waited ${waited}s for task checks to take their turn"
}
# Each full step leads its own group: a test's group kill becomes a red verdict, with unfinished files in its log.
signalled() { [ "$1" -gt 128 ] && kill -l "$1" >/dev/null 2>&1; }
full_step() {
  local rc
  turn
  (cd "$wt" && exec perl -e 'setpgrp(0, 0) or die "setpgrp: $!\n"; $SIG{INT} = $SIG{QUIT} = "DEFAULT"; exec @ARGV; die "exec: $!\n"' -- "$@") &
  full_pid=$!
  wait "$full_pid"
  rc=$?
  # A successful command can leave background children too; none belongs to the next step.
  kill -KILL -- "-$full_pid" 2>/dev/null || :
  full_pid=""
  return "$rc"
}
# **Two commands side by side in one full step** (the owner's "side by side", 2026-10-28): `npm run check` ran its static
# checks first, one after another, about 2 of a queue round's 11 min, and the suite only after them; the flaky set, which
# never decides a run, waited for the CI evals to end. Run as the step's own bash (`bash -c "$(declare -f beside)…"`),
# both are in its group, so a kill ends both. `beside <side log> <side…> -- <main…>`: the side command's output goes to
# its log and `<exit code> <seconds>` to `<side log>.rc`; the main one's output and exit code are the step's. Each says
# its time last, as `verdict` does, so a round measures its own steps.
beside() {
  local log=$1 side=() t0=$SECONDS rc s secs
  shift
  rm -f "$log.rc"
  while [ $# -gt 0 ] && [ "$1" != -- ]; do side+=("$1"); shift; done
  shift
  { "${side[@]}"; echo "$? $((SECONDS - t0))" > "$log.rc"; } > "$log" 2>&1 &
  "$@"
  rc=$?
  echo "gate: $* $([ "$rc" = 0 ] && echo green || echo RED) in $((SECONDS - t0))s"
  wait
  read -r s secs 2>/dev/null < "$log.rc"
  echo "gate: ${side[*]} $([ "${s:-1}" = 0 ] && echo green || echo RED) in ${secs:-?}s"
  return "$rc"
}
unfinished() {
  sed -E $'s/\x1b\\[[0-9;]*[A-Za-z]//g' "$1" | tr '\r' '\n' | awk '
    {
      file = ""
      for (i = 1; i <= NF; i++) if ($i ~ /\.test\.[cm]?[jt]sx?$/) { file = $i; break }
      if (file == "") next
      if ($1 == "start" || $0 ~ /^[[:space:]]*(stdout|stderr)[[:space:]]*\|/ || $0 ~ /^[[:space:]]*❯[[:space:]]/) started[file] = 1
      if ($0 ~ /^[[:space:]]*(✓|❯|↓|×|-)[[:space:]]/ && $0 ~ /\([0-9]+ tests?([ )|])/) finished[file] = 1
    }
    END { for (file in started) if (!(file in finished)) print file }
  ' | sort -u
}
killed() {
  local rc=$1 log=$2 tree=$3 tip=$4 files
  signalled "$rc" || return 1
  files=$(unfinished "$log")
  {
    echo "gate: check killed by signal $((rc - 128))"
    echo "gate: test files started but unfinished (as shown in log):"
    echo "${files:-(none visible in log)}"
  } >> "$log"
  note "$tree" "$tip" "red check killed by signal $((rc - 128)) ($log)" full
  export_full "$tree"
  return 0
}
full_once() {
  local tip=$1 wt=$2 tree log rc files evred flaky evrc static redlog s
  tree=$(git rev-parse "$tip^{tree}")
  if [ -n "$(seen "$tree" full)" ]; then export_full "$tree"; return 1; fi
  log="$state/logs/full-$(git rev-parse --short "$tip").log"
  echo "$(git rev-parse --short "$tip") since $(date '+%H:%M')" > "$state/lock/what"
  checkout "$tip" "$wt" > "$log" 2>&1 || { note "$tree" "$tip" "red checkout ($log)" full; export_full "$tree"; return 0; }
  # Lower than anything an agent runs: nobody waits on this one. The static checks beside the suite (`beside`).
  static="${log%.log}.static.log"
  full_step env BRIEFY_VITEST_STARTS=1 nice -n 15 bash -c "$(declare -f beside); beside \"\$@\"" beside "$static" npm run check:static -- npm test >> "$log" 2>&1
  rc=$?
  killed "$rc" "$log" "$tree" "$tip" && return 0
  files="" redlog=$log
  read -r s _ 2>/dev/null < "$static.rc"
  # A red static check is the run's word, as when it ran first and the suite never ran: its own log is the one named,
  # where `check_files` reads the files eslint and tsc name.
  if [ "${s:-1}" != 0 ]; then rc=1 redlog=$static
  elif [ "$rc" != 0 ]; then
    # On one line: a record is one line, and `blame` splits them again. One a line, two red files wrote the record as
    # two, and `said` read only the second: no commit, no time, no red (4f323e0d, 2026-10-17).
    files=$(reds "$log" | paste -sd' ' -)
    # A file green alone is not called red: the record names only those still red alone.
    if [ -n "$files" ]; then
      if alone "$log" full_step >> "$log" 2>&1; then rc=0; files=""
      else
        evrc=$?
        killed "$evrc" "$log.alone" "$tree" "$tip" && return 0
        files=$(cat "$log.still")
      fi
    fi
  fi
  # A queue round red on its tests is said now (2026-10-27): the round is split or sent back whatever its evals say, and
  # their minutes were the next round's wait. A run on dev still reads every eval, for `blame`.
  if [ "$rc" != 0 ] && queued_tree "$tree"; then note "$tree" "$tip" "red ${files:-check} ($redlog)" full; export_full "$tree"; return 0; fi
  # The flaky set beside the CI evals (`beside`): its ordinary failures are said on the record and never make a run red
  # (`scripts/evals.sh`).
  full_step nice -n 15 bash -c "$(declare -f beside); beside \"\$@\"" beside "$log.flaky" scripts/evals.sh flaky -- scripts/evals.sh ci > "$log.evals" 2>&1
  evrc=$?
  killed "$evrc" "$log.evals" "$tree" "$tip" && return 0
  read -r s _ 2>/dev/null < "$log.flaky.rc"
  [ "${s:-1}" = 0 ] || flaky=" (flaky red:$(grep -m1 '^failed:' "$log.flaky" | cut -d: -f2))"
  if [ "$evrc" != 0 ]; then
    evals_alone "$log.evals" full_step > "$log.evals.still"
    evrc=$?
    evred=$(cat "$log.evals.still")
    killed "$evrc" "$evred" "$tree" "$tip" && return 0
  fi
  if [ "$rc" = 0 ] && [ -z "${evred:-}" ]; then note "$tree" "$tip" "green${flaky:-}" full; export_full "$tree"; return 0; fi
  note "$tree" "$tip" "red $([ "$rc" != 0 ] && echo "${files:-check}")${evred:-} ($redlog)${flaky:-}" full
  queued_tree "$tree" || (cd "$wt" && blame "$tip" "$files") >> "$state/full-suspects" 2>&1
  export_full "$tree"
  return 0
}
full() {
  local ref=${1:-dev} pushed=${2:-} wt waited=0
  # Started from the pre-push hook, before the push lands: wait (two minutes at most) until origin has the commit.
  while [ -n "$pushed" ] && git fetch -q origin "$ref" && ! git merge-base --is-ancestor "$pushed" "origin/$ref" 2>/dev/null && [ "$waited" -lt 120 ]; do
    sleep 10
    waited=$((waited + 10))
  done
  # One run at a time: a push made while one is on waits its turn (three hours at most), then takes the newest commit,
  # which is often one the run before it already had — and then there is nothing to do.
  waited=0
  until lock; do
    [ "$waited" -lt 10800 ] || exit 0
    sleep 30
    waited=$((waited + 30))
  done
  wt="$(cd "$(git rev-parse --git-common-dir)" && pwd)/briefy-full"
  # Pushes land while a run is on: each round takes the ref's newest commit, until its tree has a word.
  while git fetch -q origin "$ref" && fresh --full "$ref" && full_once "$(git rev-parse "origin/$ref")" "$wt"; do :; done
  unlock
}

# --- The merge queue (the root-fix plan, step 1, 2026-10-23) --------------------------------------------------------
# Main was red after 17 of 32 full runs on 10-22: the full run came after the push, so a change met the whole suite only
# once it was on main, and a repair task was filed on top. GitHub's merge queue: a change waits in a queue, is tested
# with main and the changes ahead of it, and main moves only to a commit that passed; a red one is sent back. Workers
# never wait on it (they are done); only the landing waits. Entries are branches `queue/<name>` on origin: Briefy's
# `/merge` pushes `queue/task-N` (`merge-queue.ts`), a session `git push origin HEAD:queue/<session>`. Every entry is
# tested at once, a batch (62 landings a day do not fit one run each), and a red batch is halved until the red one is
# alone. A run's checks are the full run's own, its reruns alone and FLAKY_EVALS with them, so a flake sends nothing back.
queue_on() { [ "$(git config briefy.queue)" = on ]; }
# A tree a queue candidate's full run was for: its record is in `full` all the same (the verdict and the skip read it).
queued_tree() { grep -qx "${1:-}" "$state/queue-trees" 2>/dev/null; }
fetched() { git fetch -q --prune origin '+refs/heads/main:refs/remotes/origin/main' '+refs/heads/queue/*:refs/remotes/origin/queue/*'; }
# What waits, oldest first: `<name> <sha>` a line.
entries() { git for-each-ref --sort=committerdate --format='%(refname:lstrip=4) %(objectname)' refs/remotes/origin/queue/; }
# The moment an entry was first seen, once a name and commit: where its landing wait starts.
first_seen() { grep -q "^$1 $2 " "$state/queue-seen" 2>/dev/null || echo "$1 $2 $(date +%s)" >> "$state/queue-seen"; }
waited_min() {
  local t
  t=$(grep "^$1 $2 " "$state/queue-seen" 2>/dev/null | tail -1 | cut -d' ' -f3)
  echo $(( ($(date +%s) - ${t:-$(date +%s)}) / 60 ))
}
qnote() { echo "$(date '+%Y-%m-%d %H:%M') $*" >> "$state/queue"; }
# Briefy hears how its entry ended through its own `/merge`, which reads origin itself: in main, or sent back. The
# daemon's own say, from a clean environment, and never one that replaces a daemon whose build differs.
briefy_say() { env -i HOME="$HOME" PATH="$PATH" ${BRIEFY_HOME:+BRIEFY_HOME="$BRIEFY_HOME"} BRIEFY_DEV_KEEP_DAEMON=1 bun src/cli.ts say "$1"; }
told() {
  local id
  case "$1" in task-*) id=${1#task-} ;; g[0-9]*) id=$1 ;; *) return 0 ;; esac
  ${BRIEFY_QUEUE_SAY:-briefy_say} "/merge $id" >> "$state/logs/queue-say.log" 2>&1 || echo "gate: queue: Briefy did not hear /merge $id ($state/logs/queue-say.log)"
}
# Sent back: off the queue (unless it was pushed again meanwhile, which waits its own turn), and said why.
out() {
  git push -q --force-with-lease="refs/heads/queue/$1:$2" origin ":refs/heads/queue/$1" 2>/dev/null
  qnote "out queue/$1 ${2:0:8} $3"
  echo "gate: queue: sent back queue/$1 (${2:0:8}): $3"
  told "$1"
}
# **The owner's checkout takes what landed, and its daemon restarts onto it** (speed build 6; the owner 2026-10-27,
# "file both"): g172 landed at 18:41 and was not live at 20:30, waiting on a person's restart. Here, inside the queue's
# round, the full run's lock is held, so no full run is on while the daemon restarts (one at 14:56 killed a run); the
# restart is the daemon's own safe point (`briefy restart --if-no-card`: tasks pause for the update and go on, and it is
# refused while a card waits on you — the next landing asks again). Only a clean `main` that fast-forwards; a moved
# lock file waits for `npm ci` by a person. Run in the daemon's own environment, never the pusher's session's.
# `git config briefy.takeMain off` turns it off.
take_main() {
  local top lock said
  [ "$(git config briefy.takeMain)" != off ] || return 0
  top=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
  if [ "$(git -C "$top" symbolic-ref -q --short HEAD)" != main ] || ! git -C "$top" diff --quiet HEAD; then
    qnote "take-main: $top is not a clean main: ${1:0:8} left for a person"
    return 0
  fi
  lock=$(git -C "$top" rev-parse -q --verify HEAD:package-lock.json)
  git -C "$top" merge -q --ff-only "$1" 2>/dev/null || { qnote "take-main: $top does not fast-forward to ${1:0:8}: left for a person"; return 0; }
  [ "$(git -C "$top" rev-parse -q --verify HEAD:package-lock.json)" = "$lock" ] || { qnote "take-main: took ${1:0:8}; package-lock.json moved: npm ci, then briefy restart, by a person"; return 0; }
  said=$(cd "$top" && env -i HOME="$HOME" USER="$USER" PATH="$PATH" LANG="${LANG:-en_US.UTF-8}" TMPDIR="${TMPDIR:-/tmp}" SHELL="${SHELL:-/bin/sh}" ${BRIEFY_HOME:+BRIEFY_HOME="$BRIEFY_HOME"} bun src/cli.ts restart --if-no-card 2>&1 | tail -1)
  qnote "take-main: took ${1:0:8}: $said"
}
# **A hand worktree goes once its entry lands** (the owner, 2026-10-29: "why do i so many folder created under Briefy?"):
# a session builds a hand fix in a worktree beside the checkout and pushes it to `queue/<name>`, and nothing removed the
# worktree after the landing: 59 of them (~48 GB) stood beside Briefy, every one's work on main. The worktree beside the
# owner's checkout whose commit is the landed one goes, never forced: a changed or new file, or a commit after the push,
# keeps it. Briefy's own worker copies (under its home, not beside the checkout) and the copy this run is in stay.
reap_hand() {
  local top here head path
  top=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
  here=$(pwd -P)
  git worktree list --porcelain | awk '/^worktree / { p = substr($0, 10) } /^HEAD / { print $2, p }' | while read -r head path; do
    [ "$head" = "$1" ] && [ "$path" != "$top" ] && [ "$path" != "$here" ] && [ "$(dirname "$path")" = "$(dirname "$top")" ] || continue
    git worktree remove "$path" 2>/dev/null && qnote "removed the hand worktree $path (its work landed)"
  done
  return 0
}
# An entry off the queue (unless it was pushed again meanwhile), noted landed with its wait and why, and told.
land_entry() {
  git push -q --force-with-lease="refs/heads/queue/$1:$2" origin ":refs/heads/queue/$1" 2>/dev/null
  qnote "landed queue/$1 ${2:0:8} $(waited_min "$1" "$2")m${3:-}"
  told "$1"
  reap_hand "$2"
}
# Main up to the candidate (the one push to main the pre-push hook lets through), and each entry it carried off the queue.
landed() {
  local tip=$1
  shift
  BRIEFY_QUEUE_LAND=1 git push -q origin "$tip:refs/heads/main" || { echo "gate: queue: main did not take ${tip:0:8} (it moved): the next round tries again"; return 1; }
  echo "gate: queue: main is ${tip:0:8}"
  while [ $# -gt 1 ]; do
    land_entry "$1" "$2"
    shift 2
  done
  take_main "$tip"
}
# The candidate in the full run's checkout: main, then each entry, a fast-forward where it can be and a merge where it
# must. It prints the candidate and writes the entries it holds to `$state/lock/batch`; one that does not merge goes back.
candidate() {
  local name sha base=$1
  : > "$state/lock/batch"
  : > "$state/lock/already"
  { [ -d "$wt" ] || git worktree add -q --detach "$wt" "$1"; } && git -C "$wt" checkout -q --detach -f "$1" && git -C "$wt" clean -fdq || return 1
  shift
  while [ $# -gt 1 ]; do
    name=$1 sha=$2
    shift 2
    if git -C "$wt" merge-base --is-ancestor "$sha" "$base"; then echo "$name $sha" >> "$state/lock/already"; continue; fi
    if git -C "$wt" merge-base --is-ancestor HEAD "$sha"; then git -C "$wt" merge -q --ff-only "$sha" >&2 || return 1
    # The merge says what the entry changed: its own subject, never its queue name (the owner, 2026-10-29: 69 of a week's
    # merges on main read "Land queue/g205"); which entry it was is the body's line.
    elif ! git -C "$wt" merge -q --no-ff --no-verify -m "$(git log -1 --format=%s "$sha")" -m "Land queue/$name" -m 'R7 M11' "$sha" >&2; then
      git -C "$wt" merge --abort 2>/dev/null
      out "$name" "$sha" "does not merge with main and the entries ahead of it" >&2
      continue
    fi
    echo "$name $sha" >> "$state/lock/batch"
  done
  git -C "$wt" rev-parse HEAD
}
# **An entry main already holds is landed now, with no full run** (2026-10-27): entries landed on main by hand at the
# owner's word, or carried in by another entry, were merged into the next candidate as no change and the round ran the
# whole suite for them (06809a1a8, ~30 min). Off the queue, said landed, and told, as `landed` does for a green round.
held_landed() {
  local name sha
  while read -r name sha; do land_entry "$name" "$sha" " already on main"; done < "$state/lock/already"
}
# A record's words after its time: `green…`, `red <what> (<log>)…`.
said_of() { echo "$1" | awk '{ for (i = 2; i <= 3; i++) if ($i ~ /^[0-9]{4}-[0-9][0-9]-[0-9][0-9]$/) { for (j = i + 2; j <= NF; j++) printf "%s%s", $j, (j < NF ? " " : ""); print ""; exit } }'; }
# **A red round's suspects go aside, not half the batch** (2026-10-27): a red batch was halved blind, so one red entry
# among twelve cost about four more full runs, every other entry waiting through each. With task checks near-only,
# the queue's run is where such a red is first seen. The entries whose own change reaches a red test file (`near.mts
# culprits`, the import graph `blame` reads) are the suspects: the rest land in one run, then each suspect alone. Where no
# red test file names one, or every entry is one, the halving stands.
culprits() {
  local base=$1 words=$2 files
  shift 2
  files=$(red_files "$words" | paste -sd' ' -)
  [ -n "$files" ] || return 0
  (cd "$wt" && bun scripts/near.mts culprits "$base" $files -- "$@") 2>/dev/null
}
# The test files a red record names, a line each: `red a.test.ts b.test.ts (log)…`.
red_files() { echo "$1" | sed 's/ (.*$//; s/^red //' | tr ' ' '\n' | grep -E '\.test\.(ts|tsx|mts)$'; }
# **Main's own red is never an entry's** (2026-10-27): main went red at 473aa844e, landed by hand, and every round after
# it was red on main's two files; the rounds sent check-room, spec-format, taint-pattern, self-update and pr-dial back for
# them and halved nine new entries toward the same. True where every test file red in the round (`$2`) is red on main's
# own run (`$1` main): the round sends nothing back, and its entries wait on the queue for main to move (`hold`).
# **…and where main has no run on record, the round's red is run on main alone** (2026-10-29): seven commits went to
# main by hand 12:16-13:31 and left it red on e66, e90 and test files; main's own full runs waited on the lock the queue
# held round after round, so main had no record, and g138, g202, g207 and g212 were each sent back for main's red — each
# a fix, a review and a goal check, every one patching the same red in its own branch. Evals count as test files do.
mains_red() {
  local own files record
  files=$(red_names "$2")
  [ -n "$files" ] || return 1
  record=$(seen "$(git rev-parse "$1^{tree}")" full)
  if [ -n "$record" ]; then own=$(red_names "$(said_of "$record")"); else own=$(red_on "$1" $files); fi
  [ -n "$own" ] && ! printf '%s\n' "$files" | grep -qvxF -- "$own"
}
# The test files and evals a red record names, a line each: `red a.test.ts e90 (log)…`.
red_names() { echo "$1" | sed 's/ (.*$//; s/^red //' | tr ' ' '\n' | grep -E '\.test\.(ts|tsx|mts)$|^e[0-9]+$'; }
# Those of `$2…` red on main's tree (`$1`), each run alone in the full run's checkout, a name a line; a kill says none.
red_on() {
  local base=$1 log n rc
  shift
  log="$state/logs/main-$(git rev-parse --short "$base").log"
  checkout "$base" "$wt" >> "$log" 2>&1 || return 0
  quiet >> "$log"
  for n in "$@"; do
    case "$n" in
      e[0-9]*) full_step scripts/evals.sh "$n" >> "$log" 2>&1 ;;
      *) full_step bun scripts/near.mts test "$n" >> "$log" 2>&1 ;;
    esac
    rc=$?
    signalled "$rc" && return 0
    [ "$rc" = 0 ] || echo "$n"
  done
}
# Entries held for main's own red wait on the queue while main is where it was (`$state/queue-held`: `<main> <name>
# <sha>`); any move of main gives them a round again. `hold <main> <name> <sha>…` and `entries | unheld`.
hold() { local main=$1; shift; while [ $# -gt 1 ]; do echo "$main $1 $2" >> "$state/queue-held"; shift 2; done; }
unheld() { awk -v main="$(git rev-parse origin/main)" -v held="$state/queue-held" 'BEGIN { while ((getline l < held) > 0) { split(l, f, " "); if (f[1] == main) h[f[2] " " f[3]] = 1 } } !($0 in h)'; }
# **A red check names its files, and its suspects are the entries that touch them** (2026-10-27/28): entries that each
# fit the 300-line cap alone went over it together — legs.ts at 301 in 904aabfe0, goals.ts at 304 in c4fea4419 — and a
# red lint, which names no test file, halved the batch blind. The files eslint (its paths in the candidate's checkout)
# and tsc (`file.ts(`) name in the check's log, a line each…
check_files() {
  local log
  log=$(echo "$1" | sed -n 's/.*(\([^()]*\.log\)).*/\1/p')
  [ -f "$log" ] || return 0
  { sed -n "s#^$wt/##p" "$log"; grep -oE '^[A-Za-z0-9_./-]+\.(ts|tsx|mts|js|mjs)\(' "$log" | tr -d '('; } | sort -u
}
# …and the entries whose own change touches one of them (`$2`), a name a line.
touching() {
  local base=$1 files=$2
  shift 2
  [ -n "$files" ] || return 0
  while [ $# -gt 1 ]; do
    if git diff --name-only "$base...$2" | grep -qxF -- "$files"; then echo "$1"; fi
    shift 2
  done
}
# The entries to land first and the suspects, as "name sha" pairs on two lines; nothing where the split says nothing new.
split_red() {
  local named=$1 clean="" held=""
  shift
  while [ $# -gt 1 ]; do
    if printf '%s\n' "$named" | grep -qxF -- "$1"; then held="$held $1 $2"; else clean="$clean $1 $2"; fi
    shift 2
  done
  [ -n "$held" ] && [ -n "$clean" ] && printf '%s\n%s\n' "${clean# }" "${held# }"
  return 0
}
# **A test file red in a recent round runs first where an entry reaches it** (the owner, 2026-10-28: "find the industry
# standard … we cant waste time on these"). Trunk's queue reuses a result it already knows fails while it isolates a red
# batch; GitHub's and GitLab's let work back in only once its own checks pass again. Here a retry came back with the red
# that sent the same work out — task-2496 out at 14:40 on e91's retention-load, task-2526 red on it again at 15:22 — and a
# 27-min round and one more alone found it again while five entries waited. The test files still red alone in the last six
# hours of rounds (main moves only on green, so none is main's own), a line each…
known_reds() {
  local now since
  now=$(date +%s)
  since=$(date -r "$((now - 21600))" '+%Y-%m-%d %H:%M' 2>/dev/null || date -d "@$((now - 21600))" '+%Y-%m-%d %H:%M')
  awk -v since="$since" -v queued="$state/queue-trees" 'BEGIN { while ((getline t < queued) > 0) q[t] = 1 }
    ($1 in q) && $5 == "red" && ($3 " " $4) >= since { for (i = 6; i <= NF && $i !~ /^\(/; i++) if ($i ~ /\.test\.(ts|tsx|mts)$/) print $i }' "$state/full" 2>/dev/null | sort -u
}
# …and the one entry that changed such a file or a file it imports (`culprits --direct`), where those files are still red
# alone on the candidate: `<name> <files> (<log>)`.
# None reached, green, a kill, or more than one entry named, and the round's full run says, as before.
known_first() {
  local base=$1 tip=$2 f named one="" files="" red="" rc log
  shift 2
  for f in $(known_reds); do
    named=$(cd "$wt" && bun scripts/near.mts culprits --direct "$base" "$f" -- "$@" 2>/dev/null)
    [ -n "$named" ] || continue
    [ "$(printf '%s\n' "$named" | grep -c .)" = 1 ] || return 1
    [ -z "$one" ] || [ "$one" = "$named" ] || return 1
    one=$named files="$files $f"
  done
  [ -n "$one" ] || return 1
  log="$state/logs/known-$(git rev-parse --short "$tip").log"
  checkout "$tip" "$wt" > "$log" 2>&1 || return 1
  quiet >> "$log"
  for f in $files; do
    full_step bun scripts/near.mts test "$f" >> "$log" 2>&1
    rc=$?
    signalled "$rc" && return 1
    [ "$rc" = 0 ] || red="$red $f"
  done
  [ -n "$red" ] && echo "$one$red ($log)"
}
# The pairs `name sha …` without one name, and that name's sha.
without() { local drop=$1; shift; while [ $# -gt 1 ]; do [ "$1" = "$drop" ] || printf '%s %s ' "$1" "$2"; shift 2; done; }
sha_in() { local want=$1; shift; while [ $# -gt 1 ]; do [ "$1" != "$want" ] || { echo "$2"; return 0; }; shift 2; done; }
# One round on the entries given: green lands them; red sends a lone entry back, sets its suspects aside, or tries the
# first half by itself. It returns 1 when the run could not say (killed, or a checkout that failed): the queue stays as
# it is.
batch() {
  local tip tree words half parts base named known
  base=$(git rev-parse origin/main)
  tip=$(candidate "$base" "$@") || { echo "gate: queue: no candidate could be cut: the queue stays"; return 1; }
  held_landed
  set -- $(cat "$state/lock/batch")
  [ $# -gt 0 ] || return 0
  if known=$(known_first "$base" "$tip" "$@"); then
    out "${known%% *}" "$(sha_in "${known%% *}" "$@")" "still red alone on a test file red in a recent round: ${known#* }"
    batch $(without "${known%% *}" "$@")
    return $?
  fi
  tree=$(git rev-parse "$tip^{tree}")
  queued_tree "$tree" || echo "$tree" >> "$state/queue-trees"
  full_once "$tip" "$wt"
  words=$(said_of "$(seen "$tree" full)")
  case "$words" in
    green*) landed "$tip" "$@"; return 0 ;;
    "red checkout"*|"red check killed"*|"") echo "gate: queue: the run could not say (${words:-no record}): the queue stays"; return 1 ;;
  esac
  if mains_red "$base" "$words"; then
    qnote "held: red only where main's own run is red ($(red_names "$words" | paste -sd' ' -)): nothing sent back, $(printf '%s\n' "$@" | awk 'NR % 2' | paste -sd' ' -) wait for main to move"
    echo "gate: queue: red only where main itself is red: nothing sent back; the rest of the queue goes on"
    hold "$base" "$@"
    return 0
  fi
  if [ $# -le 2 ]; then out "$1" "$2" "main's full run went red with it: ${words#red }"; return 0; fi
  case "$words" in
    "red check"*) named=$(touching "$base" "$(check_files "$words")" "$@") ;;
    *) named=$(culprits "$base" "$words" "$@") ;;
  esac
  parts=$(split_red "$named" "$@")
  if [ -n "$parts" ]; then
    echo "gate: queue: red with suspects $(echo "$parts" | sed -n 2p | awk '{ for (i = 1; i <= NF; i += 2) printf "%s ", $i }')— the rest first, then each alone"
    batch $(echo "$parts" | sed -n 1p) || return 1
    set -- $(echo "$parts" | sed -n 2p)
    while [ $# -gt 1 ]; do batch "$1" "$2" || return 1; shift 2; done
    return 0
  fi
  half=$(( ($# / 2 + 1) / 2 ))
  batch "${@:1:$((half * 2))}"
}
queue() {
  local name=${1:-} sha=${2:-} waited=0 since
  queue_on || { echo "gate: queue: off (git config briefy.queue on turns it on)"; return 0; }
  since=$(( $(cat "$state/queue" 2>/dev/null | wc -l) + 1 ))
  [ -z "$name" ] || first_seen "$name" "$sha"
  # Started from the pre-push hook, before origin has the entry: two minutes at most, as `full` waits.
  while [ -n "$sha" ] && ! { git fetch -q origin "+refs/heads/queue/$name:refs/remotes/origin/queue/$name" 2>/dev/null && [ "$(git rev-parse "origin/queue/$name")" = "$sha" ]; } && [ "$waited" -lt 120 ]; do
    sleep 10
    waited=$((waited + 10))
  done
  # One suite on the machine at a time, the full run's lock; a round takes every entry there is when it starts. A round
  # another push started that took this push's entry, landed or sent back since this one started, leaves it nothing to
  # wait for (2026-10-28 13:3x: 18 waiters asleep, the oldest for 3h52m on an entry landed hours before). A line from
  # before it started is an earlier push's: the same commit pushed again after a send-back still waits.
  waited=0
  until lock; do
    [ "$waited" -lt 10800 ] || exit 0
    [ -z "$sha" ] || ! awk -v from="$since" -v e="queue/$name" -v h="${sha:0:8}" 'NR >= from && ($3 == "landed" || $3 == "out") && $4 == e && $5 == h { f = 1 } END { exit !f }' "$state/queue" 2>/dev/null || exit 0
    sleep 30
    waited=$((waited + 30))
  done
  wt="$(cd "$(git rev-parse --git-common-dir)" && pwd)/briefy-full"
  while fetched; do
    entries | while read -r n s; do first_seen "$n" "$s"; done
    set -- $(entries | unheld)
    [ $# -gt 0 ] || break
    fresh --queue
    batch "$@" || break
  done
  unlock
}
# Per day: entries landed, sent back, and the median wait from first seen to main.
queue_days() {
  awk '$3 == "landed" || $3 == "out" { print $1, $3, ($3 == "landed" ? $6 + 0 : -1) }' "$1" 2>/dev/null | sort -k1,1 -k3n | awk '
    { day[$1] = 1; if ($2 == "out") o[$1]++; else { n[$1]++; w[$1, n[$1]] = $3 } }
    END { for (d in day) print d, n[d] + 0, o[d] + 0, (n[d] ? w[d, int((n[d] + 1) / 2)] "m" : "-") }' | sort | tail -7 |
    awk '{ printf "%s%s %d landed, %d sent back, wait %s", (NR == 1 ? "gate: queue by day: " : " · "), substr($1, 6), $2, $3, $4 } END { if (NR) print "" }'
}
queue_said() {
  local waiting
  queue_on || { [ ! -s "$state/queue" ] || echo "gate: queue: off (git config briefy.queue on turns it on)"; return 0; }
  waiting=$(entries | cut -d' ' -f1 | paste -sd' ' -)
  # Not `${waiting:-…}` for none: with entries waiting it says them a second time (14:47, `ui-star-revertui-star-revert`).
  if [ -n "$waiting" ]; then echo "gate: queue: on · waiting (as last fetched): $waiting"; else echo "gate: queue: on · nothing waiting"; fi
  queue_days "$state/queue"
  tail -5 "$state/queue" 2>/dev/null | sed 's/^/  /'
  return 0
}

case "${1:-}" in
  --full) full "${2:-dev}" "${3:-}" ;;
  --queue) queue "${2:-}" "${3:-}" ;;
  status) said; days "$state/full" "$state/queue-trees" 2>/dev/null; queue_said; tail -12 "$state/full-suspects" 2>/dev/null; [ -s "$state/full" ] || echo "gate: no full run on record${jailed:+ here (inside a jail the record of the machine is not read)}" ;;
  --again) quick 1 ;;
  "") quick "" ;;
  *) echo "usage: scripts/gate.sh [--again | --full <ref> | --queue [<name> <sha>] | status]" >&2; exit 2 ;;
esac
