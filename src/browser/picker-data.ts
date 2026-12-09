// The picker's training data (2026-09-24): the plans `/learn decisions on` kept (`learn.ts`), turned into what a small
// local model is fine-tuned on — one example per step: the goal, the page, the steps so far and the screen's elements
// as the prompt, the step taken as the completion. MLX's LoRA trainer reads it as it is (`{"prompt", "completion"}`
// lines in train.jsonl and valid.jsonl; `mlx_lm.lora --train --mask-prompt` learns the completion alone).
import { z } from 'zod';

/** A kept plan as the decisions file has it: its steps are only ever written back out, so read as objects with a verb. */
const kept = z.object({ goal: z.string(), where: z.string(), tree: z.string(), steps: z.array(z.looseObject({ step: z.string() })) });
type Kept = z.infer<typeof kept>;
type Step = Kept['steps'][number];
export type Example = { readonly prompt: string; readonly completion: string };

/** The one-in-N examples held out for validation. */
const VALID_EVERY = 10;

/** One kept plan, as a line of the decisions file reads it — or null for a line that is not one. */
const keptOf = (line: string): Kept | null => {
  try {
    const r = kept.safeParse(JSON.parse(line));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
};

const promptOf = (k: Kept, before: readonly Step[]): string =>
  [`Goal: ${k.goal}`, `Page: ${k.where}`, 'Done so far:', ...(before.length === 0 ? ['(nothing)'] : before.map((s) => `- ${JSON.stringify(s)}`)), 'Elements:', k.tree, 'Next step:'].join('\n');

/** Every kept plan's steps as examples, in order. */
export const examplesOf = (lines: readonly string[]): readonly Example[] =>
  lines.flatMap((line) => {
    const k = keptOf(line);
    return k === null ? [] : k.steps.map((s, i) => ({ prompt: promptOf(k, k.steps.slice(0, i)), completion: JSON.stringify(s) }));
  });

/** The examples split: every `VALID_EVERY`-th held out. */
export const splitOf = (all: readonly Example[]): { readonly train: readonly Example[]; readonly valid: readonly Example[] } => ({
  train: all.filter((_, i) => i % VALID_EVERY !== VALID_EVERY - 1),
  valid: all.filter((_, i) => i % VALID_EVERY === VALID_EVERY - 1),
});
