// Bun's reading of a version range, declared to exactly what `version-asked.ts` (the one file allowed to reach for it)
// uses of it. Bun provides the global at runtime; tsc only ever sees this, as `bun-yaml.d.ts` is for the YAML parser.
declare namespace Bun {
  const semver: { satisfies(version: string, range: string): boolean };
}
