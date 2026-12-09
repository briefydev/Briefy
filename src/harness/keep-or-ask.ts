// **What a person on GitHub taught is the dial's to keep** (plan step 2a, 2026-09-26). Two paths learn from somebody
// on GitHub: a fix that answered a reviewer on Briefy's own PR (`pr-fix.ts`), and a teammate's reply in a thread
// Briefy's review started (`pr-talk.ts`). The first put its lesson to the owner on every dial but full-auto; the second
// kept it at once, so one teammate's sentence steered every later review of the repo before the owner had read it. One
// rule for both: full-auto keeps it — the owner put Briefy in the chair — and every other dial asks first.
import type { Result } from '../core/result.js';
import type { Asker } from './ask.js';

const YES = 'y';
const CHOICES: readonly string[] = [YES, 'n'];

export type KeepDeps = { readonly auto: () => boolean; readonly asker: Pick<Asker, 'ask'> };

/** What was kept, in words; null where the owner said no. `taskId` puts the card on the task it came from. */
export const keepOrAsk = async (d: KeepDeps, card: { readonly question: string; readonly taskId?: string }, keep: () => Promise<Result<string, string>>): Promise<string | null> => {
  if (!d.auto()) {
    const answer = await d.asker.ask(card.question, CHOICES, { ...(card.taskId === undefined ? {} : { taskId: card.taskId }), kind: 'question' });
    if (answer.trim().toLowerCase() !== YES) return null;
  }
  const kept = await keep();
  return kept.ok ? kept.value : `could not keep it: ${kept.error}`;
};
