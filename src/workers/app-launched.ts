/** The app named by a simulator, emulator or Expo launch line; null for unrelated output. */
const LAUNCHES: readonly RegExp[] = [
  /\bsimctl\s+launch\s+(?:--[\w-]+(?:=\S+)?\s+)*\S+\s+([a-z][\w-]*(?:\.[\w-]+)+)/iu,
  /\bOpening on [^(\n]+\(([a-z][\w-]*(?:\.[\w-]+)+)\)/iu,
  /\bam\s+start\b[^\n]*?-n\s+([a-z][\w-]*(?:\.[\w-]+)+)\//iu,
  /\bmonkey\s+-p\s+([a-z][\w-]*(?:\.[\w-]+)+)/iu,
];

export const appLaunched = (lines: readonly string[]): string | null => {
  for (const line of lines) {
    for (const re of LAUNCHES) {
      const app = re.exec(line)?.[1];
      if (app !== undefined) return app;
    }
  }
  return null;
};
