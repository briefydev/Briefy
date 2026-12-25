// Bun's parser for JSON with comments, declared to exactly what `jsonc.ts` uses
// of it. `eslint.config.js` lists the files allowed to reach for `Bun`. Bun provides the global at runtime; tsc only ever sees this, as `bun-yaml.d.ts` is for the YAML parser.
declare namespace Bun {
  const JSONC: { parse(input: string): unknown };
}
