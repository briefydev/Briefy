// **An agent's switch, as its box draws it while it runs** (task row 122; the owner, 2026-10-10: "if it takes some time
// while switching, think how we can show somethng like progressbar"). A switch to Codex on a home of its own waited about
// four seconds on Codex alone before the chat was drawn (measured that day), and the box said `switching #N to Codex…`
// for all of it. Now it says the step the switch is on — read off the agent's row, where the daemon says each one
// (`core/words.ts switchingRow`) — with the living star, how long it has taken, and a bar over the steps that moves on
// through each one, quickly at first and slower the longer the step lasts, never past it. Before the daemon's first step
// the CLI is being checked. The box closes once the CLI is up (`engine/switch-form.ts following`).
import { SWITCH_STEPS, switchStepOf } from '../../core/words.js';
import { ageDue, clockDue, STEP_MS } from '../paint/living.js';
import { movingStar, sweptWord } from '../paint/moving.js';
import { gaugeLine } from '../paint/meters.js';
import { c, type Cell } from '../paint/model.js';
import type { NewPick } from '../new-form.js';
import { INDENT } from './dialog.js';

/** How far into its step the bar goes, and how fast: most of the way in a step's first seconds, never all of it. */
const CREEP = 0.85;
const CREEP_MS = 1500;
const MS_PER_S = 1000;
const NARROWEST = 10;
/** The bar's widest: the eye reads a fill, not a ruler. */
const WIDEST = 48;
/** The box's margin, each side of the bar. */
const SIDES = 2;

/** The step the switch is on — its number among all of them, the check before the daemon's first counted — and its words. */
const stepOn = (line: string, to: string): { readonly done: number; readonly of: number; readonly words: string } => {
  const step = switchStepOf(line);
  return step === null ? { done: 0, of: SWITCH_STEPS + 1, words: `checking ${to}` } : { done: step.n, of: step.of + 1, words: step.step };
};

/** The two rows: the step with the living star and the time taken, then the bar, `room` columns wide. `now` negative: motion
 *  is off, and the star and the words stand still. */
export const switchSteps = (o: { readonly line: string; readonly stepped: NewPick['stepped']; readonly to: string; readonly now: number; readonly still: boolean; readonly room: number }): readonly (readonly Cell[])[] => {
  const { done, of, words } = stepOn(o.line, o.to);
  const since = Math.max(0, o.now - (o.stepped?.at ?? o.now));
  const fraction = Math.min(1, (done + CREEP * (1 - Math.exp(-since / CREEP_MS))) / of);
  const { lit, rest } = gaugeLine(fraction, Math.min(WIDEST, Math.max(NARROWEST, o.room - INDENT * SIDES)));
  const taken = `${((o.now - (o.stepped?.asked ?? o.now)) / MS_PER_S).toFixed(1)}s`;
  const pad = c('plain', ' '.repeat(INDENT));
  // Still, the bar and the time taken move on each wall second (task 496); moving, they are planned again each living
  // step, the star and the light drawn between (`paint/moving.ts`).
  if (o.still) ageDue(o.now + 1);
  else clockDue(o.now + STEP_MS);
  const said = [pad, movingStar('accent', { now: o.now, alive: !o.still }), c('plain', ' '), c('t2', words), c('t4', `  ${taken}`)];
  return [sweptWord(said, words, { now: o.now, alive: !o.still }), [pad, c('accent', lit), c('t4', rest)]];
};
