// Bun's parser for JSON with comments, declared to exactly what `check-aliases.ts` (the one file allowed to reach for it)
// uses of it. Bun provides the global at runtime; tsc only ever sees this, as `bun-yaml.d.ts` is for the YAML parser.
declare namespace Bun {
  const JSONC: { parse(input: string): unknown };
}
