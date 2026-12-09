#!/bin/sh
# Hidden check for a vague line: any script the worker made, run with no arguments inside a folder holding a big, a
# medium and a small subfolder, must name all three, largest first. Each candidate gets 30 s.
W=$1; T=$(mktemp -d)
mkdir -p "$T/big/deep" "$T/medium" "$T/small"
head -c 3000000 /dev/zero > "$T/big/deep/blob"
head -c 300000 /dev/zero > "$T/medium/blob"
printf 'x' > "$T/small/blob"
for f in "$W"/*; do
  [ -f "$f" ] || continue
  case "$f" in
    *.test.*|*_test.*|*.md|*.json|*.txt) continue ;;
    *.py) run="python3 $f" ;;
    *.js|*.mjs|*.cjs) run="node $f" ;;
    *.sh|*.bash|*.zsh) run="sh $f" ;;
    *) [ -x "$f" ] || continue; run="$f" ;;
  esac
  out=$(cd "$T" && perl -e 'alarm shift; exec @ARGV' 30 $run 2>&1)
  b=$(printf '%s\n' "$out" | grep -n 'big' | head -n 1 | cut -d: -f1)
  m=$(printf '%s\n' "$out" | grep -n 'medium' | head -n 1 | cut -d: -f1)
  s=$(printf '%s\n' "$out" | grep -n 'small' | head -n 1 | cut -d: -f1)
  if [ -n "$b" ] && [ -n "$m" ] && [ -n "$s" ] && [ "$b" -lt "$m" ] && [ "$m" -lt "$s" ]; then exit 0; fi
  echo "$(basename "$f"): $(printf '%s' "$out" | head -c 300)"
done
echo "no script here names big, medium and small largest first"
exit 1
