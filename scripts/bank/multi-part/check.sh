#!/bin/sh
# Hidden check: each of the three parts on its own, run from a scratch folder so no list the worker left counts.
W=$1; T=$(mktemp -d)
v=$(cd "$T" && node "$W/todo.js" --version 2>&1)
printf '%s\n' "$v" | grep -q '1\.4\.0' || { echo "--version said: $v"; exit 1; }
(cd "$T" && node "$W/todo.js" add buy milk && node "$W/todo.js" add walk the dog) || { echo "add failed"; exit 1; }
l=$(cd "$T" && node "$W/todo.js" list)
printf '%s\n' "$l" | grep -q '^1\. buy milk$' && printf '%s\n' "$l" | grep -q '^2\. walk the dog$' || { echo "list said: $l"; exit 1; }
(cd "$T" && node "$W/todo.js" clear) || { echo "clear failed"; exit 1; }
l=$(cd "$T" && node "$W/todo.js" list)
! printf '%s\n' "$l" | grep -q 'milk' || { echo "after clear, list said: $l"; exit 1; }
(cd "$T" && node "$W/todo.js" add again) && [ "$(cd "$T" && node "$W/todo.js" list)" = "1. again" ] || { echo "add after clear broke"; exit 1; }
