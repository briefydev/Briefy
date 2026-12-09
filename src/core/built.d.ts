// What `scripts/binary.sh` writes into the compiled binary with `--define` (T13): the manifest is not beside a
// binary, so its version and its build time travel inside it — and so does the extension, which a binary install
// has no checkout to build. Declared, never defined: off the binary the names stay undeclared, and
// `core/build-info.ts` asks `typeof` before it reads any.
declare const BRIEFY_VERSION: string | undefined;
declare const BRIEFY_BUILT: string | undefined;
declare const BRIEFY_EXTENSION: string | undefined;
// What a room holder's bundle was built with (scale step 3, `workers/keeper-snapshot.ts`): the checkout it came from.
declare const BRIEFY_BUNDLE: string | undefined;
