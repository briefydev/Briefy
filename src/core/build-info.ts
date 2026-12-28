// What the build wrote into the binary (`core/built.d.ts`), in a module that imports nothing (task row 128): the
// version a `briefy --version` says is read here before anything else of Briefy's is loaded.

/** What the build wrote into the binary: its version, when, and the extension's two builds — each file in
 *  base64 by its path under `extension/`, as JSON (`browser/page-scripts.ts unpackExtension`). Null off the binary — the
 *  manifest and the checkout answer there. */
export const built: { readonly version: string | null; readonly at: string | null; readonly extension: string | null; /** A room holder's frozen bundle (scale step 3): the checkout it was built from; null anywhere else. */ readonly bundle: string | null } = {
  version: typeof BRIEFY_VERSION === 'string' ? BRIEFY_VERSION : null,
  at: typeof BRIEFY_BUILT === 'string' ? BRIEFY_BUILT : null,
  extension: typeof BRIEFY_EXTENSION === 'string' ? BRIEFY_EXTENSION : null,
  bundle: typeof BRIEFY_BUNDLE === 'string' ? BRIEFY_BUNDLE : null,
};
