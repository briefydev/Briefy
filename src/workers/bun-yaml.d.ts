// Bun's YAML parser, declared to exactly what `front-matter.ts` (the one file allowed to reach for it) uses of it. Bun
// provides the global at runtime; tsc only ever sees this, as `bun-terminal.d.ts` is for the pseudo-terminal.
declare namespace Bun {
  const YAML: { parse(input: string): unknown };
}
