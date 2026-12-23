// Bun's import scanner, declared to exactly what `check-loads.ts` (the one file allowed to reach for it) uses of it.
// Bun provides the global at runtime; tsc only ever sees this, as `bun-yaml.d.ts` is for the YAML parser.
declare namespace Bun {
  class Transpiler {
    constructor(options: { readonly loader: 'ts' | 'tsx' | 'jsx' });
    scanImports(code: string): readonly { readonly path: string }[];
  }
}
