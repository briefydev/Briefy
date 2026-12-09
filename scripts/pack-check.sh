#!/usr/bin/env bash
# `npm run pack:check` — what an install gets, proven on this machine (task row 16: bun only). This machine's binary
# is built, the command's package and this platform's package are made from it (`scripts/packages.mjs`) and packed
# as npm would publish them, both are installed into a prefix of their own, and the installed `briefy` is run. The
# command is only the launcher and the binary is bun and the program in one file: an install that runs is one that
# carries bun. Nothing here publishes.
set -euo pipefail
cd "$(dirname "$0")/.."
os=$(uname -s | tr '[:upper:]' '[:lower:]')
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) echo "no briefy binary is built for $(uname -m)" >&2; exit 1 ;;
esac
platform="$os-$arch"
version=$(node -p "require('./package.json').version")
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
scripts/binary.sh "$out/briefy-$platform"
node scripts/packages.mjs "$out/npm" "$out/briefy-$platform:$platform" >/dev/null
(cd "$out/npm/briefy" && npm pack --silent --pack-destination "$out" >/dev/null)
(cd "$out/npm/@briefydev/$platform" && npm pack --silent --pack-destination "$out" >/dev/null)
# The other platforms' packages are the registry's to give: an install here is given this machine's by hand. npm
# names a scoped package's tarball `<scope>-<name>-<version>.tgz`.
npm install --global --prefix "$out/prefix" --omit=optional --no-audit --no-fund --loglevel=error "$out/briefydev-briefy-$version.tgz" "$out/briefydev-$platform-$version.tgz"
said=$("$out/prefix/bin/briefy" --version)
echo "installed briefy from its two packages: briefy --version says $said"
