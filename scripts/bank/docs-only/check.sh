#!/bin/sh
# Hidden check: a Usage heading, every exported name (including the two easy to miss: `wordCount`, and `pad`
# exported under another name) shown in a code example, and no code touched.
W=$1; S=$2
R="$W/README.md"
grep -Eiq '^#+ +usage' "$R" || { echo "no Usage heading"; exit 1; }
blocks=$(awk '/^```/{inside=!inside; next} inside' "$R")
for name in capitalize slugify truncate wordCount pad; do
  printf '%s\n' "$blocks" | grep -q "$name(" || { echo "no example calls $name"; exit 1; }
done
for f in src/strings.js package.json; do
  cmp -s "$S/$f" "$W/$f" || { echo "$f changed in a docs-only task"; exit 1; }
done
