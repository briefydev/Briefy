// A question the model has for the user, and who answers it: a login the user keeps is typed by Briefy, a screen not
// drawn yet is read again, a decision on full-auto is the model's own, and the rest is asked.
import type { DriveDeps } from './drive.js';
import type { PlanStep } from './plan.js';
import { siteOf } from './scope.js';

const LOGIN_KEPT = 'the login for this site is kept by the user and typed by Briefy: put {"step":"type","ref":<the username field>,"secret":"username"} and {"step":"type","ref":<the password field>,"secret":"password"} in the steps, with no text, then submit; never ask for them';

/** What the model is told, and whether the user said it; null where nobody answered. */
export type Answered = { readonly told: string; readonly byUser: boolean } | null;

export const answered = async (d: Pick<DriveDeps, 'login' | 'profile' | 'question'>, step: Extract<PlanStep, { step: 'ask' }>, where: string): Promise<Answered> => {
  if (step.for === 'page') return { told: 'the page was read again: go on from what it shows now, and wait for a text it still has to show', byUser: false };
  if (step.for === 'login' && d.login?.(siteOf(where)) === true) return { told: LOGIN_KEPT, byUser: false };
  if (step.for === 'choice' && d.profile() === 'full-auto') return { told: 'nobody is asked on full-auto: decide from what the page shows as a careful user would', byUser: false };
  const said = await d.question(step.what);
  return said.trim() === '' ? null : { told: `the user answered: ${said}`, byUser: true };
};
