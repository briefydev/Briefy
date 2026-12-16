// The capture oracle's recordings (rooms P2, task row 6; the rooms reference's "Capture oracle"): a vendor CLI's own
// output as its room saw it, one file per CLI version beside the older transcript, cut into steps where its screen
// settled so the screen can be compared at each. Recorded by E159, retired 2026-12-16, and replayed in every
// check (`room-terminal.test.ts`).
import { readdirSync, readFileSync } from 'node:fs';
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

/** Every capture kept, by name. */
export const captures = (): readonly Capture[] =>
  readdirSync(DIR)
    .filter((name) => name.endsWith(SUFFIX))
    .sort()
    .map((name) => captureSchema.parse(JSON.parse(readFileSync(new URL(name, DIR), 'utf8'))));
