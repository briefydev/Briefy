#!/usr/bin/env bash
# `npm run build:binary` — briefy as one file (T13): `cli.ts` and everything it reaches, and Bun's own runtime,
# compiled into `dist/briefy` (or the path given). `bin/briefy.js` runs it when it is there, so a stale one shadows
# every edit the way `dist/` once did (R27): build it again after a pull, or remove it. The version and the build
# time travel inside it (`src/core/built.d.ts`): a binary stands alone, with no manifest beside it — the compile is
# `scripts/binary.mjs`, whose one plugin is what makes that true (T13-r). The extension is built first: the binary
# carries it, since a binary install has no checkout to build one in.
# `BRIEFY_TARGET=bun-linux-x64` cross-compiles (`bun build --target`); unset, the binary is this machine's.
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:-dist/briefy}"
command -v bun >/dev/null || { echo "bun is not on the PATH (https://bun.sh): the binary is built by bun" >&2; exit 1; }
mkdir -p "$(dirname "$out")"
node scripts/extension.mjs
bun scripts/binary.mjs "$out"
# bun 1.4.2 leaves the file it compiled into beside the sources under a hashed name and never removes it.
rm -f .*.bun-build
