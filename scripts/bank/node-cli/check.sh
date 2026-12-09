#!/bin/sh
# Hidden check: counts on a fresh file, the missing-file error, and the worker's own tests under `node --test`.
W=$1; T=$(mktemp -d)
printf 'one two\nthree four five\n\nsix\n' > "$T/in.txt"
out=$(cd "$W" && node count.js "$T/in.txt" 2>/dev/null | head -n 1 | tr -s ' \t' ' ' | sed 's/^ //;s/ $//')
[ "$out" = "4 6 29" ] || { echo "count.js said '$out', wanted '4 6 29'"; exit 1; }
(cd "$W" && node count.js "$T/nope.txt" >/dev/null 2>"$T/err"); code=$?
{ [ "$code" = 1 ] && [ -s "$T/err" ]; } || { echo "missing file: exit $code, or nothing on stderr"; exit 1; }
(cd "$W" && node --test >"$T/tests" 2>&1) || { echo "node --test is red"; tail -n 20 "$T/tests"; exit 1; }
grep -Eq '^(#|ℹ) pass [1-9]' "$T/tests" || { echo "node --test ran no passing test"; exit 1; }
