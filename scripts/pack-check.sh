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

# Briefy starts from its own settings: a `bunfig.toml` or `.env` in the folder it is started in, or in one above it,
# does not configure its runtime, and one that cannot be read does not stop it.
mkdir -p "$out/plain" "$out/broken" "$out/planted/below"
echo 'preload = [' > "$out/broken/bunfig.toml"
for dir in "$out/planted" "$out/planted/below"; do
  echo "preload = [\"$dir/mark.cjs\"]" > "$dir/bunfig.toml"
  echo "require('node:fs').writeFileSync('$out/marker', '')" > "$dir/mark.cjs"
  echo 'BRIEFY_CAPS=depth=truecolor' > "$dir/.env"
done
screens() { (cd "$1" && env -u BRIEFY_CAPS "$out/prefix/bin/briefy" screens); }
screens "$out/plain" > "$out/plain.txt"
for dir in "$out/broken" "$out/planted" "$out/planted/below"; do
  again=$(cd "$dir" && "$out/prefix/bin/briefy" --version)
  [ "$again" = "$said" ] || { echo "in $dir, briefy --version says $again, not $said" >&2; exit 1; }
  screens "$dir" | cmp - "$out/plain.txt" || { echo "in $dir, briefy screens is drawn otherwise" >&2; exit 1; }
done
[ ! -e "$out/marker" ] || { echo "briefy did not start from its own settings" >&2; exit 1; }
echo "briefy starts the same in folders with Bun settings of their own"
