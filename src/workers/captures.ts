// The capture oracle's recordings (rooms P2, task row 6; the rooms reference's "Capture oracle"): a vendor CLI's own
// output as its room saw it, one file per CLI version beside the older transcript, cut into steps where its screen
// settled so the screen can be compared at each. Recorded by E159 (`room-capture.ts`) and replayed in every check
// (`evals/e159/oracle.test.ts`), so a version that draws differently is caught on the day it is installed.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const DIR = new URL('./transcripts/', import.meta.url);
const SUFFIX = '.json';

const captureSchema = z.object({
  cli: z.string(),
  version: z.string(),
  recorded: z.string(),
  size: z.object({ cols: z.number().int().positive(), rows: z.number().int().positive() }),
  steps: z.array(z.object({ after: z.string(), bytes: z.string() })),
});

/** One CLI version's recording: what it wrote at its start, then after each key, each until its screen settled. */
export type Capture = z.infer<typeof captureSchema>;
export type Step = Capture['steps'][number];

const fileOf = (cli: string, version: string): URL => new URL(`${cli}-${version}${SUFFIX}`, DIR);

/** Every capture kept, by name. */
export const captures = (): readonly Capture[] =>
  readdirSync(DIR)
    .filter((name) => name.endsWith(SUFFIX))
    .sort()
    .map((name) => captureSchema.parse(JSON.parse(readFileSync(new URL(name, DIR), 'utf8'))));

/** The capture written where the checks replay it; returns the file. */
export const keep = (c: Capture): string => {
  const file = fileOf(c.cli, c.version);
  writeFileSync(file, `${JSON.stringify(c, null, 1)}\n`);
  return fileURLToPath(file);
};
