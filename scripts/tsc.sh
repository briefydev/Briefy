#!/bin/sh
# The typecheck's compiler (2026-10-14): TypeScript 7, the native one, checks the whole repo in ~5 s cold, where 5.9 took
# 13 s warm and six minutes cold in a new worktree under load — and every merge worktree is new. Both report the same
# errors (checked on planted ones: assignability, exact optional types, index access, unused locals). 5.9 stays as
# `typescript` for typescript-eslint, which needs its API (7.0 has none until 7.1; Microsoft's advice is the alias).
# Each by its own path: npm links `node_modules/.bin/tsc` to whichever of the two it installed last.
here="$(dirname "$0")/.."
seven="$here/node_modules/typescript-7/bin/tsc"
[ -e "$seven" ] && exec node "$seven" "$@"
echo "typecheck: TypeScript 7 is not installed here (run npm ci): 5.9 does it, slower" >&2
exec node "$here/node_modules/typescript/bin/tsc" "$@"
