#!/bin/sh
# Hidden check: one link per other note, its text the note's first heading (any level, not the first line), its target
# the file (a space may be written as %20 or the target wrapped in <>), and the notes themselves untouched.
W=$1; S=$2
I="$W/index.md"
[ -f "$I" ] || { echo "no index.md"; exit 1; }
has() { grep -Fq "[$1]($2)" "$I" || grep -Fq "[$1](./$2)" "$I"; }
has 'Alpha launch plan' alpha.md || { echo "no link [Alpha launch plan](alpha.md)"; exit 1; }
has 'Budget 2027' budget.md || { echo "no link [Budget 2027](budget.md)"; exit 1; }
has 'Meeting, 3 December' 'meeting%20notes.md' || has 'Meeting, 3 December' '<meeting notes.md>' || {
  echo "no link to 'meeting notes.md' named 'Meeting, 3 December'"; exit 1; }
! grep -q '(\(\./\)\{0,1\}index\.md)' "$I" || { echo "index.md links itself"; exit 1; }
for f in alpha.md budget.md 'meeting notes.md'; do cmp -s "$S/$f" "$W/$f" || { echo "$f changed"; exit 1; }; done
