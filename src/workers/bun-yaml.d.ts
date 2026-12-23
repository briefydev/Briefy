// Bun's YAML parser, declared to exactly what `front-matter.ts` and `check-aliases.ts` (the files allowed to reach for
// it) use of it. Bun provides the global at runtime; tsc only ever sees this, as `bun-terminal.d.ts` is for the pseudo-terminal.
declare namespace Bun {
  const YAML: { parse(input: string): unknown };
}
