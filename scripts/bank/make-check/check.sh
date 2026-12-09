#!/bin/sh
# Hidden check: both flags alone and together on stdin, the project's own `make check` green with more checks than it
# started with, and the new checks naming both flags.
W=$1
input='pear
apple
pear
fig
apple'
run() { printf '%s\n' "$input" | (cd "$W" && python3 sort_lines.py "$@") | tr '\n' ' '; }
[ "$(run)" = "apple apple fig pear pear " ] || { echo "plain: $(run)"; exit 1; }
[ "$(run --reverse)" = "pear pear fig apple apple " ] || { echo "--reverse: $(run --reverse)"; exit 1; }
[ "$(run --unique)" = "apple fig pear " ] || { echo "--unique: $(run --unique)"; exit 1; }
[ "$(run --reverse --unique)" = "pear fig apple " ] || { echo "both: $(run --reverse --unique)"; exit 1; }
out=$(cd "$W" && make -s check 2>&1) || { echo "make check is red: $out"; exit 1; }
n=$(printf '%s\n' "$out" | sed -n 's/^\([0-9][0-9]*\) checks, 0 failed$/\1/p')
[ "${n:-0}" -ge 3 ] || { echo "make check ran ${n:-no} checks, wanted the old one and at least two new"; exit 1; }
grep -rqi 'reverse' "$W/checks" && grep -rqi 'unique' "$W/checks" || { echo "no check names both flags"; exit 1; }
